// Origin: Icaro
//
// Applies tools/migrate/path_map.json to a checkout: rewrites specifiers and
// path strings (rewrite.ts), adapts the config the map cannot express
// (layer_graph.js, deno.json, patches.ts), moves the files and formats them.
// --dry-run does that in a temporary git worktree of HEAD, commits it there,
// and runs `deno check` over every source folder and `deno task ci`, so the
// applied tree can be compared with this one. --keep leaves the worktree.
//
//   deno run -A tools/migrate/codemod.ts --dry-run [--keep]
//
// Of the SPLITS in graph.ts it applies the two of common.ts (barrel.ts); the
// map moves every other file whole.

import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { barrelHomes, emptyBarrel, splitBarrel } from "./barrel.ts";
import { SPLITS } from "./graph.ts";
import type { PathRow } from "./path_map.ts";
import { PATCHES } from "./patches.ts";
import {
  createMover,
  type Mover,
  rewrite,
  rewriteDoc,
  type TextKind,
} from "./rewrite.ts";

const SOURCE = /\.(ts|tsx|js|mjs|cjs|jsx)$/;
const CONFIG =
  /(^|\/)(\.gitignore|\.gitattributes|launch\.json|wrangler\.jsonc)$/;
/**
 * Not rewritten: this tool and its tests (old paths are their data), prose,
 * third-party and test data, the QuakeC (progs.sha256 covers it) and
 * generated files.
 */
const UNTOUCHED = [
  /^tools\/migrate\//,
  /^tools\/tests\/(path_map|codemod)_test\.js$/,
  /^docs\//,
  /\.md$/,
  /^web\/static\//,
  /(^|\/)fixtures\//,
  /^base\/qc\//,
  /^deno\.lock$/,
  /^tools\/layer_baseline\.txt$/,
];
/** One-shot tooling: the apply step removes it with its tests. */
const ONE_SHOT = [
  /^tools\/migrate\//,
  /^tools\/tests\/(path_map|codemod)_test\.js$/,
];
/** Documents whose paths move too. The others record the move, or are old. */
const DOCS = /^docs\/.*\.md$/;
const DOCS_AS_WRITTEN =
  /^docs\/(archive\/|design\/structure-(review-2026-12|migration-plan)\.md$)/;
/** What `deno check` covers, before and after. */
export const CHECK_BEFORE = [
  "src",
  "server",
  "lobby",
  "web",
  "gamedata",
  "base",
  "tests",
  "tools",
];
export const CHECK_AFTER = ["src", "apps", "content", "tests", "tools"];

/** The archived spike imports "spike-dep", which nothing declares. */
const CHECK_SKIP = "tools/archive/webrtc_spike/";

/** CHECK_AFTER with tools/ listed by file, to leave CHECK_SKIP out. */
function checkTargets(root: string): string[] {
  const tools = run(root, "git", ["ls-files", "tools"]).split("\n").filter(
    (f) => /\.(ts|js|mjs)$/.test(f) && f.startsWith(CHECK_SKIP) === false,
  );
  return [...CHECK_AFTER.filter((dir) => dir !== "tools"), ...tools];
}

function run(cwd: string, cmd: string, args: string[]): string {
  const done = new Deno.Command(cmd, {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).outputSync();
  if (done.success === false) {
    throw new Error(
      `${cmd} ${args.join(" ")}\n` + new TextDecoder().decode(done.stderr),
    );
  }
  return new TextDecoder().decode(done.stdout);
}

function trackedFiles(root: string): string[] {
  return run(root, "git", ["ls-files", "-z"]).split("\0").filter(Boolean);
}

// --- tools/layer_graph.js --------------------------------------------------

const NEW_SRC_DIR_LAYERS: [string, string][] = [
  ["src/platform/browser/", "browser"],
  ["src/platform/deno/", "deno"],
  ["src/platform/", "platform"],
  ["src/render/", "render"],
  ["src/games/", "game"],
  // one row per folder, not "src/", so that a stray file stays unassigned
  ["src/core/", "core"],
  ["src/app/", "app"],
  ["src/sim/", "core"],
  ["src/vm/", "core"],
  ["src/game-api/", "core"],
  ["src/server/", "core"],
  ["src/client/", "core"],
  ["src/host/", "core"],
  ["src/fx/", "core"],
  ["src/fs/", "core"],
  ["src/console/", "core"],
  ["src/ui/", "core"],
  ["src/audio/", "core"],
  ["src/net/", "core"],
  ["src/util/", "core"],
  ["apps/", "app"],
];

function replaceBlock(
  text: string,
  start: string,
  end: string,
  next: string,
): string {
  const i = text.indexOf(start);
  const j = text.indexOf(end, i);
  if (i === -1 || j === -1) throw new Error("layer_graph.js: no " + start);
  return text.slice(0, i) + next + text.slice(j + end.length);
}

/**
 * The layer table for the new tree: every file keeps the layer it has today.
 * A row is written only where the new folder would say something else.
 * Stage 1 replaces the table with folder rules.
 */
async function layerGraph(
  root: string,
  text: string,
  files: string[],
  mover: Mover,
): Promise<string> {
  const url = pathToFileURL(join(root, "tools/layer_graph.js")).href;
  const old = await import(url);
  const analysed = files.filter((f) =>
    /^(src|server|gamedata|lobby)\//.test(f) && /\.(js|ts)$/.test(f) &&
    !/^(gamedata|lobby|server)\/tests\/|^lobby\/worker\//.test(f)
  );
  const rows: string[] = [];
  for (const f of analysed) {
    const to = mover.file(f);
    if (to.startsWith("src/") === false && to.startsWith("apps/") === false) {
      continue;
    }
    const layer: string = old.LAYERS[f] ?? old.deriveSrcLayer(f);
    const derived = NEW_SRC_DIR_LAYERS.find(([p]) => to.startsWith(p))?.[1];
    if (layer !== derived) rows.push(`  "${to}": "${layer}",`);
  }
  let out = replaceBlock(
    text,
    "export const LAYERS = {",
    "\n};",
    "export const LAYERS = {\n" + rows.sort().join("\n") + "\n};",
  );
  out = replaceBlock(
    out,
    "const SRC_DIR_LAYERS = [",
    "\n];",
    "const SRC_DIR_LAYERS = [\n" +
      NEW_SRC_DIR_LAYERS.map(([p, l]) => `  ["${p}", "${l}"],`).join("\n") +
      "\n];",
  );
  return out;
}

// --- deno.json -------------------------------------------------------------

/** `deno task check`'s globs, expanded, moved and grouped again. */
function checkTask(command: string, files: string[], mover: Mover): string {
  const words = command.split(" ");
  const flags = words.slice(0, 3);
  const chosen = new Set<string>();
  for (const word of words.slice(3)) {
    const glob = word.match(/^(.*)\/\*\.(ts|js)$/);
    const matched = glob === null ?
      [word] :
      files.filter((f) => dirname(f) === glob[1] && f.endsWith("." + glob[2]));
    for (const f of matched) {
      if (ONE_SHOT.some((re) => re.test(f)) === false) {
        chosen.add(mover.file(f));
      }
    }
  }
  const all = files.filter((f) => !ONE_SHOT.some((re) => re.test(f)))
    .map((f) => mover.file(f));
  const out = new Set<string>();
  for (const f of chosen) {
    const ext = f.slice(f.lastIndexOf("."));
    const beside = all.filter((g) =>
      dirname(g) === dirname(f) && g.endsWith(ext)
    );
    const whole = beside.length > 1 && beside.every((g) => chosen.has(g));
    out.add(whole ? `${dirname(f)}/*${ext}` : f);
  }
  return [...flags, ...[...out].sort()].join(" ");
}

function denoJson(text: string, files: string[], mover: Mover): string {
  const config = JSON.parse(text);
  const entry = (value: string): string => {
    const not = value.startsWith("!") ? "!" : "";
    const path = value.slice(not.length);
    if (path.startsWith("*")) return value;
    const bare = path.replace(/^\.\//, "").replace(/\/$/, "");
    return not + (path.startsWith("./") ? "./" : "") + mover.path(bare) +
      (path.endsWith("/") ? "/" : "");
  };
  // this tool's own entries go with it
  const list = (values: string[]) => [
    ...new Set(
      values.filter((v) => !ONE_SHOT.some((re) => re.test(v))).map(entry),
    ),
  ];
  const command = (value: string) =>
    rewrite("deno.json", value, "config", mover).text;

  config.workspace = list(config.workspace);
  config.exclude = list(config.exclude);
  // the MCP tests left server/tests/ for their own folder
  config.test.include = list([
    ...config.test.include,
    "apps/headless/tests/",
  ]);
  config.lint.include = list([
    ...config.lint.include,
    "apps/headless/",
    "apps/web/",
    mover.file("gamedata/fetch_data.js"),
  ]);
  // published builds, kept byte for byte, that leave web/static/
  const vendor = "web/static/vendor/";
  config.lint.exclude = list([...config.lint.exclude, vendor]);
  config.fmt.exclude = list([...config.fmt.exclude, vendor]);
  delete config.imports["ts-morph"];
  for (const [name, value] of Object.entries(config.imports)) {
    config.imports[name] = command(value as string);
  }
  // src/ keeps the engine; the page's own modules move out to apps/web/src/,
  // and the agent it imports to apps/headless/agent/
  const inputs = (values: string[]) => [
    ...new Set(
      values.flatMap((value) =>
        value === "src/**" ?
          [value, "apps/web/src/**", "apps/headless/agent/**"] :
          [entry(value)]
      ),
    ),
  ];
  for (const [name, task] of Object.entries(config.tasks)) {
    if (typeof task !== "string") {
      const cache = task as { files?: string[]; output?: string[] };
      if (cache.files !== undefined) cache.files = inputs(cache.files);
      if (cache.output !== undefined) cache.output = inputs(cache.output);
    }
    if (name === "check") {
      const check = task as { command: string };
      check.command = checkTask(check.command, files, mover);
    } else if (typeof task === "string") {
      config.tasks[name] = command(task);
    } else {
      const full = task as { command?: string; description?: string };
      if (full.command !== undefined) full.command = command(full.command);
      if (full.description !== undefined) {
        full.description = command(full.description);
      }
    }
  }
  for (const permission of Object.values(config.permissions)) {
    const sets = permission as Record<string, unknown>;
    for (const [name, value] of Object.entries(sets)) {
      if ((name === "read" || name === "run") && Array.isArray(value)) {
        // only the map's own tests ran git
        const kept = name === "run" ? value.filter((v) => v !== "git") : value;
        sets[name] = kept.map(command);
      }
    }
  }
  return JSON.stringify(config, null, 2) + "\n";
}

// --- apply -----------------------------------------------------------------

export interface ApplyResult {
  files: number;
  moved: number;
  specifiers: number;
  /** Changed strings and path tokens, `file: before -> after`. */
  others: string[];
  /** Files that took names from common.ts's barrel. */
  barrel: number;
  /** Paths in the documents left as written, `file: path`. */
  docsLeft: string[];
}

function patch(path: string, text: string): string {
  let out = text;
  for (const p of PATCHES) {
    if (p.file !== path) continue;
    const found = out.split(p.find).length - 1;
    if (found !== (p.count ?? 1)) {
      throw new Error(
        `patch of ${path}: ${found} of ${JSON.stringify(p.find)}`,
      );
    }
    out = out.replaceAll(p.find, () => p.replace);
  }
  return out;
}

/**
 * The lockfile names each workspace member by its folder, and the room image
 * installs with --frozen-lockfile. Only those keys change.
 */
function lockMembers(text: string, mover: Mover): string {
  const members = Object.keys(JSON.parse(text).workspace?.members ?? {});
  const at = text.indexOf('"members": {');
  let tail = text.slice(at);
  for (const name of members) {
    tail = tail.replace(`"${name}": {`, () => `"${mover.path(name)}": {`);
  }
  return at === -1 ? text : text.slice(0, at) + tail;
}

/** Applies `rows` to the git checkout at `root`. */
export async function applyMap(
  root: string,
  rows: PathRow[],
): Promise<ApplyResult> {
  const files = trackedFiles(root);
  const mover = createMover(files, rows);
  const result: ApplyResult = {
    files: 0,
    moved: 0,
    specifiers: 0,
    others: [],
    barrel: 0,
    docsLeft: [],
  };
  const tracked = new Set(files);
  const split = new Set(SPLITS.map((s) => s.from));

  const writes = new Map<string, string>();
  for (const path of files) {
    // an untouched file takes its patches and nothing else
    const untouched = UNTOUCHED.some((re) => re.test(path));
    const doc = DOCS.test(path) && !DOCS_AS_WRITTEN.test(path);
    if (untouched && !doc && PATCHES.every((p) => p.file !== path)) continue;
    const bytes = await Deno.readFile(join(root, path));
    if (bytes.includes(0)) continue;
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    let out: string;
    if (doc) {
      const done = rewriteDoc(text, mover, tracked, split);
      result.docsLeft.push(...done.left.map((left) => `${path}: ${left}`));
      out = done.text;
    } else if (untouched) {
      out = text;
    } else if (path === "deno.json") {
      out = denoJson(text, files, mover);
    } else {
      const kind: TextKind = CONFIG.test(path) || path.endsWith("/deno.json") ?
        "config" :
        SOURCE.test(path) ?
        "source" :
        "text";
      const done = rewrite(path, text, kind, mover);
      result.specifiers += done.specifiers;
      result.others.push(...done.others.map((line) => `${path}: ${line}`));
      out = done.text;
      if (path === "tools/layer_graph.js") {
        out = await layerGraph(root, out, files, mover);
      }
    }
    out = patch(path, out);
    if (out !== text) writes.set(path, out);
  }
  if (files.includes("deno.lock")) {
    const lock = await Deno.readTextFile(join(root, "deno.lock"));
    const out = lockMembers(lock, mover);
    if (out !== lock) writes.set("deno.lock", out);
  }
  for (const [path, text] of writes) {
    await Deno.writeTextFile(join(root, path), text);
  }
  result.files = writes.size;

  // Renames keep the file mode. Two passes: a target may be another's source.
  const staging = join(root, ".path-map-staging");
  await Deno.mkdir(staging);
  const moving = files.filter((f) => mover.file(f) !== f);
  for (const [i, from] of moving.entries()) {
    await Deno.rename(join(root, from), join(staging, String(i)));
  }
  for (const [i, from] of moving.entries()) {
    const to = join(root, mover.file(from));
    await Deno.mkdir(dirname(to), { recursive: true });
    await Deno.rename(join(staging, String(i)), to);
  }
  await Deno.remove(staging);
  result.moved = moving.length;

  for (const path of files) {
    if (ONE_SHOT.some((re) => re.test(path))) {
      await Deno.remove(join(root, path));
    }
  }
  // old folders, now empty
  const dirs = new Set<string>();
  for (const path of files) {
    for (let d = dirname(path); d !== "."; d = dirname(d)) dirs.add(d);
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      await Deno.remove(join(root, dir));
    } catch (error) {
      if (
        !(error instanceof Deno.errors.NotFound) &&
        !/not empty/i.test((error as Error).message)
      ) throw error;
    }
  }

  result.barrel = await removeBarrel(root, files, mover);
  // prunes what only this tool imported from the lockfile
  if (files.includes("deno.lock")) {
    run(root, "deno", ["install", "--quiet"]);
  }

  run(root, "git", ["add", "-A"]);
  const format = run(root, "git", [
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=AMR",
    "-z",
  ]).split("\0").filter((f) => /\.(ts|js|json|jsonc|md)$/.test(f));
  run(root, "deno", ["fmt", "--quiet", "--permit-no-files", ...format]);
  run(root, "git", ["add", "-A"]);
  return result;
}

/**
 * Points the barrel's importers at the declaring modules and empties it.
 * Returns how many files changed.
 */
async function removeBarrel(
  root: string,
  files: string[],
  mover: Mover,
): Promise<number> {
  const old = "src/core/common/common.ts";
  if (!files.includes(old)) return 0;
  const barrel = mover.file(old);
  const source = await Deno.readTextFile(join(root, barrel));
  const homes = barrelHomes(barrel, source);
  homes.set("comParse", mover.file("src/core/common/parse.ts"));
  const own = new Set(["comInit", "comCheckRegistered"]);
  const name = barrel.slice(barrel.lastIndexOf("/") + 1);
  let changed = 0;
  for (const from of files) {
    const path = mover.file(from);
    if (
      path === barrel || !SOURCE.test(path) ||
      ONE_SHOT.some((re) => re.test(path))
    ) continue;
    const text = await Deno.readTextFile(join(root, path));
    if (!text.includes(name)) continue;
    const out = splitBarrel(path, text, barrel, homes, own);
    if (out === text) continue;
    await Deno.writeTextFile(join(root, path), out);
    changed++;
  }
  await Deno.writeTextFile(join(root, barrel), emptyBarrel(barrel, source));
  return changed;
}

// --- dry run ---------------------------------------------------------------

interface Step {
  ok: boolean;
  output: string;
}

async function step(
  cwd: string,
  cmd: string,
  args: string[],
): Promise<Step> {
  const done = await new Deno.Command(cmd, {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();
  return {
    ok: done.success,
    output: decoder.decode(done.stdout) + decoder.decode(done.stderr),
  };
}

function report(name: string, done: Step, log: string): void {
  const errors = done.output.match(/Found (\d+) errors?/)?.[1] ??
    (done.ok ? "0" : "see the log");
  const tests = done.output.match(/\|\s*(\d+ passed[^(\n]*)/)?.[1];
  console.log(
    `${name}: ${done.ok ? "ok" : "FAILED"}` +
      (tests === undefined ? `, ${errors} errors` : `, ${tests.trim()}`) +
      ` (${log})`,
  );
}

async function dryRun(repo: string, keep: boolean): Promise<boolean> {
  const tmp = await Deno.makeTempDir({ prefix: "icaro-path-map-" });
  const tree = join(tmp, "tree");
  run(repo, "git", ["worktree", "add", "--quiet", "--detach", tree, "HEAD"]);
  console.log(`worktree: ${tree}`);
  let ok = true;
  try {
    const { committedMap } = await import("./path_map.ts");
    const result = await applyMap(tree, committedMap());
    await Deno.writeTextFile(
      join(tmp, "rewrites.txt"),
      result.others.join("\n") + "\n",
    );
    console.log(
      `moved ${result.moved} files, changed ${result.files}, ` +
        `${result.specifiers} specifiers, ${result.others.length} other ` +
        `paths (${join(tmp, "rewrites.txt")})`,
    );
    await Deno.writeTextFile(
      join(tmp, "docs-left.txt"),
      result.docsLeft.join("\n") + "\n",
    );
    console.log(
      `barrel: ${result.barrel} importers; docs: ${result.docsLeft.length} ` +
        `paths left (${join(tmp, "docs-left.txt")})`,
    );
    run(tree, "git", [
      "commit",
      "--quiet",
      "-m",
      "Apply the path map",
    ]);
    const steps: [string, string[]][] = [
      ["check", ["check", "--no-lock", ...checkTargets(tree)]],
      ["ci", ["task", "ci"]],
    ];
    for (const [name, args] of steps) {
      const done = await step(tree, "deno", args);
      const log = join(tmp, name + ".log");
      await Deno.writeTextFile(log, done.output);
      report(name, done, log);
      ok &&= done.ok;
    }
  } finally {
    if (keep === false) {
      // no --force: a tree the tests left files in stays, to be looked at
      try {
        run(repo, "git", ["worktree", "remove", tree]);
      } catch {
        // don't let this hide why the run failed, such as a refused signature
        console.log(`left the worktree: ${tree}`);
      }
    }
  }
  return ok;
}

if (import.meta.main) {
  if (Deno.args.includes("--dry-run") === false) {
    console.log("usage: codemod.ts --dry-run [--keep]");
    Deno.exit(2);
  }
  const ok = await dryRun(Deno.cwd(), Deno.args.includes("--keep"));
  if (ok === false) Deno.exit(1);
}
