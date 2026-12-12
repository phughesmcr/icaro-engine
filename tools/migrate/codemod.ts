// Origin: Icaro
//
// Rewrites imports for tools/migrate/path_map.json. --dry-run extracts
// `git archive HEAD` into a temp directory, applies the map there, and runs
// `deno check` on the app entries and src/. The working tree is not modified
// and the copy is not kept.
//
//   deno run --allow-read --allow-write --allow-env --allow-run=git,tar,deno --allow-net tools/migrate/codemod.ts --dry-run

import { dirname, join } from "node:path";
import { type Node, Project, type StringLiteral, SyntaxKind } from "ts-morph";
import { committedMap, type PathRow } from "./path_map.ts";

export interface RewriteResult {
  text: string;
  /** Import, export, import() and declare-module specifiers whose text changed. */
  specifiers: number;
}

/** `from` → `to` for rows that move. A shared `to` (the lobby module) keeps the last writer; callers skip the duplicate body. */
export function destinationMap(rows: PathRow[]): Map<string, string> {
  const dest = new Map<string, string>();
  for (const row of rows) {
    if (row.to === null) continue;
    dest.set(row.from, row.to);
  }
  return dest;
}

function resolveSpec(from: string, spec: string): string | null {
  if (spec.startsWith("./") === false && spec.startsWith("../") === false) {
    return null;
  }
  const parts = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}

function relativeSpec(fromFile: string, toFile: string): string {
  const fromParts = fromFile.split("/").slice(0, -1);
  const toParts = toFile.split("/");
  let shared = 0;
  while (
    shared < fromParts.length && shared < toParts.length &&
    fromParts[shared] === toParts[shared]
  ) {
    shared++;
  }
  const rel = [
    ...new Array<string>(fromParts.length - shared).fill(".."),
    ...toParts.slice(shared),
  ].join("/");
  if (rel.startsWith(".")) return rel;
  return "./" + rel;
}

/**
 * The specifier to write, or null when it should stay.
 * A repo path (`src/...`) stays a repo path. A relative specifier is rewritten
 * from the file's new directory to the target's new path.
 */
export function retarget(
  oldFile: string,
  spec: string,
  dest: Map<string, string>,
): string | null {
  if (dest.has(spec)) {
    const to = dest.get(spec);
    if (to === undefined || to === spec) return null;
    return to;
  }
  const resolved = resolveSpec(oldFile, spec);
  if (resolved === null || dest.has(resolved) === false) return null;
  const to = dest.get(resolved);
  if (to === undefined) return null;
  const moved = dest.get(oldFile);
  const newFrom = moved === undefined ? oldFile : moved;
  const next = relativeSpec(newFrom, to);
  if (next === spec) return null;
  return next;
}

function isSpecifier(node: Node): boolean {
  const parent = node.getParent();
  if (parent === undefined) return false;
  const kind = parent.getKind();
  if (
    kind === SyntaxKind.ImportDeclaration ||
    kind === SyntaxKind.ExportDeclaration ||
    kind === SyntaxKind.ModuleDeclaration ||
    kind === SyntaxKind.ExternalModuleReference
  ) {
    return true;
  }
  if (kind === SyntaxKind.CallExpression) {
    const call = parent.asKindOrThrow(SyntaxKind.CallExpression);
    return call.getExpression().getKind() === SyntaxKind.ImportKeyword;
  }
  return false;
}

/** Rewrites module specifiers, including `declare module "..."`, and path strings. */
export function rewriteSource(
  oldPath: string,
  text: string,
  rows: PathRow[],
): RewriteResult {
  const dest = destinationMap(rows);
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
  });
  const source = project.createSourceFile(oldPath, text, { overwrite: true });
  const nodes = [
    ...source.getDescendantsOfKind(SyntaxKind.StringLiteral),
    ...source.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
  ];
  let specifiers = 0;
  for (const node of nodes) {
    const literal = node as StringLiteral;
    const current = literal.getLiteralValue();
    const next = retarget(oldPath, current, dest);
    if (next === null) continue;
    if (isSpecifier(literal)) specifiers++;
    literal.setLiteralValue(next);
  }
  return { text: source.getFullText(), specifiers };
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Quoted specifiers and bare path tokens, for JSON, the Dockerfile and config. */
export function rewritePlain(
  oldFile: string,
  text: string,
  rows: PathRow[],
): string {
  const dest = destinationMap(rows);
  let out = text.replace(
    /(['"`])([^'"`\n]+)\1/g,
    (full, quote: string, spec: string) => {
      const next = retarget(oldFile, spec, dest);
      if (next === null) return full;
      return quote + next + quote;
    },
  );
  const paths = [...dest.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of paths) {
    const re = new RegExp(
      "(?<![A-Za-z0-9_./-])" + escapeRe(from) + "(?![A-Za-z0-9_./-])",
      "g",
    );
    out = out.replace(re, to);
  }
  if (oldFile === "deno.json") {
    const pkg = dest.get("server/deno.json");
    if (pkg !== undefined) {
      const dir = pkg.slice(0, pkg.lastIndexOf("/"));
      out = out.replace('"./server"', `"./${dir}"`);
    }
  }
  return out;
}

const SOURCE = /\.(ts|tsx|js|mjs|cjs|jsx)$/;
const BINARY =
  /\.(png|jpe?g|gif|webp|wasm|pak|lmp|dat|wav|ogg|mp3|ico|woff2?|zip|gz|dem|glyphs)$/;

/** The browser copy is merged into lobby.ts; its body is not written. */
const SKIP_BODY = new Set(["src/platform/browser/net/lobby_types.ts"]);

async function filesUnder(root: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(join(root, dir))) {
    const rel = dir === "" ? entry.name : dir + "/" + entry.name;
    if (entry.isDirectory) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      out.push(...await filesUnder(root, rel));
      continue;
    }
    if (entry.isFile) out.push(rel);
  }
  return out;
}

async function applyTo(root: string, rows: PathRow[]): Promise<number> {
  let specifiers = 0;
  const files = await filesUnder(root, "");
  for (const rel of files) {
    if (BINARY.test(rel)) continue;
    const abs = join(root, rel);
    let text: string;
    try {
      text = await Deno.readTextFile(abs);
    } catch {
      // Not UTF-8. The move still copies the bytes.
      continue;
    }
    if (SOURCE.test(rel)) {
      try {
        const out = rewriteSource(rel, text, rows);
        specifiers += out.specifiers;
        if (out.text !== text) await Deno.writeTextFile(abs, out.text);
        continue;
      } catch {
        // A file ts-morph will not parse still gets path tokens rewritten.
      }
    }
    const plain = rewritePlain(rel, text, rows);
    if (plain !== text) await Deno.writeTextFile(abs, plain);
  }

  const blobs = new Map<string, Uint8Array>();
  for (const row of rows) {
    if (row.to === null || SKIP_BODY.has(row.from)) continue;
    blobs.set(row.to, await Deno.readFile(join(root, row.from)));
  }
  for (const row of rows) {
    if (row.to === null || row.to === row.from) continue;
    try {
      await Deno.remove(join(root, row.from));
    } catch {
      // Two rows can name one destination; the second remove finds nothing.
    }
  }
  for (const [to, bytes] of blobs) {
    const abs = join(root, to);
    await Deno.mkdir(dirname(abs), { recursive: true });
    await Deno.writeFile(abs, bytes);
  }
  return specifiers;
}

function countErrors(text: string, ok: boolean): number {
  if (ok) return 0;
  const found = text.match(/Found (\d+) errors?/);
  if (found !== null) return Number(found[1]);
  const lines = text.match(/^error:/gm);
  if (lines !== null) return lines.length;
  const ts = text.match(/\[ERROR\]/g);
  if (ts !== null) return ts.length;
  return 1;
}

async function sourceFiles(root: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(join(root, dir))) {
    const rel = dir + "/" + entry.name;
    if (entry.isDirectory) {
      out.push(...await sourceFiles(root, rel));
      continue;
    }
    if (entry.isFile && SOURCE.test(entry.name)) out.push(rel);
  }
  return out;
}

/**
 * Applies the committed map to a `git archive` of HEAD and type-checks it.
 * Returns the specifier count and the `deno check` error count.
 */
export async function dryRun(repo: string): Promise<{
  specifiers: number;
  errors: number;
  output: string;
}> {
  const tmp = await Deno.makeTempDir({ prefix: "icaro-path-map-" });
  const tree = join(tmp, "tree");
  try {
    await Deno.mkdir(tree);
    const tar = join(tmp, "tree.tar");
    const archive = new Deno.Command("git", {
      args: ["-C", repo, "archive", "--format=tar", "-o", tar, "HEAD"],
      stdout: "piped",
      stderr: "piped",
    });
    const archived = archive.outputSync();
    if (archived.success === false) {
      throw new Error(new TextDecoder().decode(archived.stderr));
    }
    const extract = new Deno.Command("tar", {
      args: ["-xf", tar, "-C", tree],
      stdout: "piped",
      stderr: "piped",
    });
    const extracted = extract.outputSync();
    if (extracted.success === false) {
      throw new Error(new TextDecoder().decode(extracted.stderr));
    }
    const rows = committedMap();
    const specifiers = await applyTo(tree, rows);
    const src = await sourceFiles(tree, "src");
    const entries = [
      "apps/web/main.ts",
      "apps/headless/host.ts",
      "apps/room-server/game_server.ts",
      "apps/lobby/lobby_server.ts",
      "apps/web/server_worker.ts",
    ];
    const check = new Deno.Command("deno", {
      args: ["check", "--no-lock", ...entries, ...src],
      cwd: tree,
      stdout: "piped",
      stderr: "piped",
    });
    const checked = await check.output();
    const output = new TextDecoder().decode(checked.stdout) +
      new TextDecoder().decode(checked.stderr);
    return {
      specifiers,
      errors: countErrors(output, checked.success),
      output,
    };
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
}

async function main(): Promise<void> {
  if (Deno.args.includes("--dry-run") === false) {
    console.log("pass --dry-run to apply the map to a git archive copy");
    return;
  }
  const result = await dryRun(Deno.cwd());
  console.log(`specifiers: ${result.specifiers}`);
  console.log(`deno check errors: ${result.errors}`);
  if (result.errors > 0) {
    const lines = result.output.split("\n");
    console.log(lines.slice(0, 80).join("\n"));
  }
}

if (import.meta.main) await main();
