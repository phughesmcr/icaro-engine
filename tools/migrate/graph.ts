// Origin: Icaro
//
// The import rules the path map must keep, checked on Deno's own module graph
// (`deno info --json`) with each file at its new path. SPLITS lists the files
// the apply step has to cut, which a whole-file map cannot express.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PathRow } from "./path_map.ts";

export interface Edge {
  from: string;
  to: string;
  /** `import type` and friends: no module is loaded for it. */
  typeOnly: boolean;
}

export interface BadEdge {
  rule: string;
  /** New paths. */
  from: string;
  to: string;
  typeOnly: boolean;
}

/** A file the apply step cuts. `to` says where the named symbols go. */
export interface Split {
  from: string;
  symbols: string[];
  to: string;
}

export const SPLITS: Split[] = [
  {
    from: "src/core/draw/gl_draw.ts",
    symbols: ["GLPic"],
    to: "src/platform/ports/render_port.ts",
  },
  {
    from: "src/core/draw/draw2d.ts",
    symbols: ["D2DTexture"],
    to: "src/platform/ports/render_port.ts",
  },
  {
    from: "lobby/lobby_protocol.ts",
    symbols: ["MAX_FRAME_PAYLOAD", "Lobby_EncodeFrame", "Lobby_DecodeFrame"],
    to: "src/net/protocol/lobby.ts",
  },
  {
    from: "lobby/lobby_protocol.ts",
    symbols: [
      "LOBBY_LIST",
      "LOBBY_JOIN",
      "LOBBY_CREATE",
      "LOBBY_HOST",
      "LOBBY_SIGNAL",
      "LOBBY_HEARTBEAT",
      "LOBBY_RENEW",
      "LOBBY_ROOMS",
      "LOBBY_ERROR",
      "LOBBY_ICE",
      "LOBBY_SIGNAL_RELAY",
      "LOBBY_VERIFY",
    ],
    to:
      "deleted: src/net/protocol/lobby.ts already declares them; importers take them from there",
  },
  {
    from: "src/core/common/common.ts",
    symbols: ["comParse"],
    to: "src/util/tokenize.ts",
  },
  {
    from: "src/core/common/common.ts",
    symbols: ["every `export { ... } from` re-export (the barrel)"],
    to: "deleted: importers take each symbol from the module that declares it",
  },
];

/** Edges the owner's decisions require. */
const ALLOWED: { from: RegExp; to: RegExp; reason: string }[] = [
  {
    from: /^apps\/web\//,
    to: /^apps\/headless\/agent\//,
    reason: "The agent harness is apps/headless/agent/ and the page runs it.",
  },
  {
    from: /^src\/platform\/browser\//,
    to: /^apps\/web\/static\/vendor\//,
    reason: "Vendored third-party modules that the page serves.",
  },
];

const SOURCE = /\.(ts|js|mjs)$/;
const NOT_PRODUCTION = /(^|\/)(tests|static)\//;
const GRAPH_ROOTS = ["src", "server", "lobby", "web", "gamedata"];
const ROOM_SERVER = "server/game_server.ts";

const cache = new Map<string, Edge[]>();

function run(cmd: string, args: string[], cwd: string): string {
  const done = new Deno.Command(cmd, {
    args,
    cwd,
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).outputSync();
  if (done.success === false) {
    throw new Error(
      `${cmd} ${args[0]} failed: ` + new TextDecoder().decode(done.stderr),
    );
  }
  return new TextDecoder().decode(done.stdout);
}

interface InfoModule {
  specifier: string;
  error?: string;
  dependencies?: {
    code?: { specifier?: string };
    type?: { specifier?: string };
  }[];
}

/**
 * Every import between the repository's files, from `deno info` on a module
 * that imports each production source file, so the app entries and anything
 * they miss are both covered.
 */
export function sourceGraph(root: string): Edge[] {
  const cwd = resolve(root);
  const hit = cache.get(cwd);
  if (hit !== undefined) return hit;
  const files = run("git", ["ls-files", "-z", "--", ...GRAPH_ROOTS], cwd)
    .split("\0")
    .filter((f) => SOURCE.test(f) && NOT_PRODUCTION.test(f) === false);
  const base = pathToFileURL(cwd).href + "/";
  const entry = Deno.makeTempFileSync({ suffix: ".ts" });
  let modules: InfoModule[];
  try {
    Deno.writeTextFileSync(
      entry,
      files.map((f) => `import ${JSON.stringify(base + f)};`).join("\n"),
    );
    const out = run("deno", [
      "info",
      "--json",
      "--no-lock",
      "--config",
      cwd + "/deno.json",
      entry,
    ], cwd);
    modules = JSON.parse(out).modules;
  } finally {
    Deno.removeSync(entry);
  }
  const local = (url: string | undefined): string | null =>
    url !== undefined && url.startsWith(base) ? url.slice(base.length) : null;
  const edges: Edge[] = [];
  for (const module of modules) {
    const from = local(module.specifier);
    if (from === null) continue;
    if (module.error !== undefined) {
      throw new Error(`deno info: ${from}: ${module.error}`);
    }
    for (const dep of module.dependencies ?? []) {
      const code = local(dep.code?.specifier);
      const type = local(dep.type?.specifier);
      if (code !== null) edges.push({ from, to: code, typeOnly: false });
      else if (type !== null) edges.push({ from, to: type, typeOnly: true });
    }
  }
  cache.set(cwd, edges);
  return edges;
}

/**
 * Files the room server reaches, old paths: by value imports (what it loads),
 * or with `types`, what its type-check reads too.
 */
function roomServerReaches(edges: Edge[], types: boolean): Set<string> {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.typeOnly && types === false) continue;
    const list = next.get(edge.from);
    if (list === undefined) next.set(edge.from, [edge.to]);
    else list.push(edge.to);
  }
  const seen = new Set([ROOM_SERVER]);
  for (const file of seen) {
    for (const to of next.get(file) ?? []) seen.add(to);
  }
  if (seen.size === 1) throw new Error("the room server imports nothing");
  return seen;
}

const under = (path: string, ...dirs: string[]) =>
  dirs.some((dir) => path.startsWith(dir + "/"));

/** The rule an edge breaks at its new paths, or null. */
function ruleBroken(from: string, to: string, loaded: boolean): string | null {
  if (ALLOWED.some((a) => a.from.test(from) && a.to.test(to))) return null;
  if (
    loaded && under(from, "src/render", "src/ui") === false &&
    (under(to, "src/render", "src/ui") ||
      (under(to, "apps") && under(to, "apps/room-server") === false))
  ) {
    return "the room server loads render/, ui/ or another app";
  }
  if (under(from, "src") && under(to, "apps")) return "src/ imports apps/";
  if (
    under(from, "src/vm", "src/sim", "src/fs") &&
    under(to, "src/server", "src/client")
  ) {
    return "vm/, sim/ or fs/ imports server/ or client/";
  }
  if (
    under(from, "src/server", "apps/room-server") &&
    under(to, "src/render", "src/ui")
  ) {
    return "the server imports render/ or ui/";
  }
  if (
    under(from, "apps") && under(to, "apps") &&
    from.split("/")[1] !== to.split("/")[1]
  ) {
    return "one app imports another";
  }
  return null;
}

/** Edges that break a rule once `rows` is applied, value and type alike. */
export function checkEdges(rows: PathRow[], edges: Edge[]): BadEdge[] {
  const moved = new Map(rows.map((row) => [row.from, row.to]));
  const loaded = roomServerReaches(edges, false);
  const checked = roomServerReaches(edges, true);
  const bad: BadEdge[] = [];
  for (const edge of edges) {
    const from = moved.get(edge.from) ?? edge.from;
    const to = moved.get(edge.to) ?? edge.to;
    const reach = edge.typeOnly ? checked : loaded;
    const rule = ruleBroken(from, to, reach.has(edge.from));
    if (rule === null) continue;
    bad.push({ rule, from, to, typeOnly: edge.typeOnly });
  }
  return bad.sort((a, b) =>
    (a.from + " " + a.to).localeCompare(b.from + " " + b.to)
  );
}
