// Measures the import graph of src/ and apps/ against the layers below.
// Web-only tooling, no C source.
//
// Layers, lowest first: platform, core, then render (the three.js renderer)
// and game (games/) side by side, then app (entry points). A module may
// import its own layer or a lower one, except that render and game may not
// import each other and no file outside src/ may import render: only
// apps/ wire the renderer in, for the browser client. In games/, a folder may
// import only itself and games/shared/, which imports no other. Core, render and game may
// import only target-neutral platform modules; the browser-only and Deno-only
// ones are imported by entry points, which register them. DIR_LAYERS below
// gives each folder its layer, LAYERS the files that differ from their folder,
// and ABOVE the order of the engine's folders inside core. renderBreak() keeps
// the renderer's halves apart: no three.js or backend in the front-end, and no
// map, client or front-end in the backend.
//
// Three kinds of import break the rule, as unique (importer, imported) file
// pairs; static imports, re-exports and string-literal import() count,
// `import type` does not, but for the folders in ABOVE_TYPES:
//   upward  an import from a lower layer to a higher one
//   target  core, render or game importing a browser-only or Deno-only module
//   across  render and game importing each other, a file outside src/
//           importing render, or a game's folder importing another's
//
// Quake's names fail too, as unique (file, name) pairs: a content file,
// a mission pack or an item bit named by code (not comments) in platform, core
// or render. Those belong in
// src/games/quake/. ENGINE_NAMES below lists the ones the engine keeps.
//
// Module globals duplicated across src/ files fail too: a top-level const or let
// whose name another src/ file also declares, when either exports it or it is
// a SCREAMING_CASE constant. Import it from one file instead; DUPLICATE_GLOBALS
// below lists the deliberate copies. A private camelCase name (a module's
// scratch buffer) may repeat.
//
// Usage, from the repository root (tools/tests/layer_graph_test.ts checks the
// same in CI):
//   deno task layers    print each problem and exit 1, or "layers ok"

import { parse } from "@babel/parser";
import type { File, Identifier, Node, StringLiteral } from "@babel/types";

/** The layers, and the rank of each: an import may not go to a higher rank. */
const RANK = {
  browser: 0,
  deno: 0,
  platform: 0,
  core: 1,
  render: 2,
  game: 2,
  app: 3,
} as const;

type Layer = keyof typeof RANK;

type LayerPair = readonly [from: Layer, to: Layer];

/** The files whose layer isn't their folder's, by path. */
type Layers = Readonly<Record<string, Layer>>;

/** One file's imports of another, by any number of statements. */
interface Edge {
  from: string;
  to: string;
  /** false when every import of it is an import() */
  static: boolean;
  names: string[];
}

/** An import that breaks the layer rule. */
interface Violation {
  kind: "upward" | "target" | "across";
  from: string;
  to: string;
  fromLayer: Layer | null;
  /** "npm" for three.js, which is in no layer */
  toLayer: Layer | "npm" | null;
  dynamic: boolean;
  names: string[];
}

/** A module global that several files declare. */
interface DuplicatedGlobal {
  name: string;
  files: string[];
}

/** Module globals that files may each declare, and why. */
interface AllowedDuplicates {
  why: string;
  names: readonly string[];
  files: readonly string[];
}

/** What analyse() read from a tree. */
export interface LayerAnalysis {
  files: string[];
  edges: Edge[];
  /** files no layer is known for */
  unassigned: string[];
  /** files the layers name that don't exist */
  stale: string[];
  violations: Violation[];
  quakeNames: { file: string; name: string }[];
  /** the files that import three.js */
  three: string[];
  duplicates: DuplicatedGlobal[];
}

/**
 * Each folder's layer, as [prefix, layer]; the first prefix that matches wins,
 * so a folder comes before the one that holds it.
 *   browser   platform, browser-only
 *   deno      platform, Deno-only
 *   platform  platform, target-neutral
 *   core      engine core
 *   render    three.js renderer (the Renderer port)
 *   game      game modules (e.g. src/games/quake/)
 *   app       entry points
 */
const DIR_LAYERS: readonly (readonly [prefix: string, layer: Layer])[] = [
  ["src/platform/browser/", "browser"],
  ["src/platform/deno/", "deno"],
  ["src/platform/", "platform"],
  // The half of the renderer that needs no three.js; client/ and ui/ call it.
  ["src/render/frontend/", "core"],
  // What both halves of the renderer read.
  ["src/render/shared/", "core"],
  ["src/render/", "render"],
  ["src/games/", "game"],
  // The menus import the games' content.
  ["src/ui/menu/", "game"],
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
  ["src/core/", "core"],
  ["src/app/", "app"],
  // The wiring the apps' composition roots share.
  ["src/wire/", "app"],
  // The agent harness is engine code, checked like src/.
  ["apps/headless/agent/", "core"],
  ["apps/", "app"],
];

/**
 * The files whose layer isn't their folder's, each group with its reason. Add a
 * row only when a rule in DIR_LAYERS can't say it.
 */
export const LAYERS: Layers = {
  // The room server's socket drivers, held to platform/deno/'s rules.
  "apps/room-server/connection_accept.ts": "deno",
  "apps/room-server/websocket_server.ts": "deno",
  // Page scripts that start without the engine, held to platform/browser/'s
  // rules.
  "apps/web/src/intro.ts": "browser",
  "apps/web/src/launcher.ts": "browser",
  "apps/web/src/page_ui.ts": "browser",
  "apps/web/src/pwa_launch.ts": "browser",
  // Composes the single player Worker, so it wires browser transports in.
  "src/host/server_worker_link.ts": "app",
  // A Worker entry: it imports apps/web/src/server_worker.ts.
  "apps/headless/agent/server_worker_entry.ts": "app",
  "apps/headless/dev/server_worker_entry.ts": "app",
  // Netchan and transport pieces that the platform drivers build on.
  "src/net/channel.ts": "platform",
  "src/net/connect.ts": "platform",
  "src/net/framing.ts": "platform",
  "src/net/message_port.ts": "platform",
  "src/net/resume_secret.ts": "platform",
  // Only the browser transports import the lobby protocol; the engine stays off.
  "src/net/protocol/lobby.ts": "browser",
  // Lists the data packs by name, which only game and app code may.
  "src/platform/deno/game_data.ts": "app",
};

/** Derives a file's layer from its folder (DIR_LAYERS), or null if none. */
export function deriveSrcLayer(path: string): Layer | null {
  for (const [prefix, layer] of DIR_LAYERS) {
    if (path.startsWith(prefix)) return layer;
  }
  return null;
}

/** Layers that core, render and game may not import. */
const TARGET_SPECIFIC: ReadonlySet<Layer> = new Set(["browser", "deno"]);

/** Layers whose importers the target rule applies to. */
const NEUTRAL: ReadonlySet<Layer> = new Set(["core", "render", "game"]);

/** Layers of the same rank that may not import each other: [from, to]. */
const SIBLINGS: readonly LayerPair[] = [["render", "game"], ["game", "render"]];

/** Layers whose code may not name Quake's content. */
const NAME_CHECKED: ReadonlySet<Layer> = new Set([
  "platform",
  "browser",
  "deno",
  "core",
  "render",
]);

const BOOT_FILE = "every game supplies it: the engine loads it at start";
const SCREEN_PIC = "every game supplies it: the engine draws it on any screen";
const ENGINE_SOUND = "every game supplies it: the engine plays it in any game";

/**
 * Names the check finds that the engine keeps, each with its reason. A game is
 * a Quake-format game, so the
 * files that format needs stay. EntVars, GlobalVars, STAT_* and the ammo and
 * weapon fields stay too, but no pattern below matches them.
 */
export const ENGINE_NAMES: Readonly<Record<string, string>> = {
  id1: "the base game directory, whatever game is in it",
  "gfx.wad": BOOT_FILE,
  "gfx/colormap.lmp": BOOT_FILE,
  "gfx/conback.lmp": BOOT_FILE,
  "gfx/palette.lmp": BOOT_FILE,
  "gfx/loading.lmp": SCREEN_PIC,
  "gfx/pause.lmp": SCREEN_PIC,
  "ambience/water1.wav": ENGINE_SOUND,
  "ambience/wind2.wav": ENGINE_SOUND,
  "misc/talk.wav": ENGINE_SOUND,
};

/**
 * A content file's path inside a string. A bare extension (".bsp") and a
 * format's ("maps/%s.bsp") name no file, so they don't match.
 */
const CONTENT_FILE =
  /(?<![\w%-])[\w-]+(?:\/[\w-]+)*\.(?:bsp|lmp|md5anim|md5mesh|mdl|spr|wad|wav)\b/gi;

/** A game directory of Quake's, or the flag that says none of its packs is on. */
const GAME_NAME =
  /(?<![a-z0-9])(?:id1|hipnotic|rogue|quoth|mg1|dopa|standard_quake)(?![a-z0-9])/gi;

/** quakedef.h's item bits, with Rogue's (RIT_) and Hipnotic's (HIT_). */
const ITEM_BIT =
  /^(?:R?IT_[A-Z0-9_]+|HIT_(?:PROXIMITY_GUN|MJOLNIR|LASER_CANNON|WETSUIT|EMPATHY_SHIELDS)(?:_BIT)?)$/;

/** A file's folder under src/games/, or null outside it. */
function gameFolder(path: string): string | null {
  const match = /^src\/games\/([^/]+)\//.exec(path);
  return match !== null ? match[1] : null;
}

/**
 * The sub-layers inside the engine: the folders of src/ that each folder may
 * not import (sim < vm < server|client < ui|fx). server/ and client/ may not
 * import each other, nor ui/ and fx/; ui/ and fx/ may import client/. client/,
 * ui/, fx/, render/ and host/ run on the page, which has no server: only wire/
 * and the roots connect server/. A folder with no row here (net/, console/, fs/
 * and the rest) is not ordered.
 */
const ABOVE: Readonly<Record<string, readonly string[]>> = {
  sim: ["vm", "game-api", "server", "client", "ui", "fx", "host"],
  vm: ["server", "client", "ui", "fx", "host"],
  "game-api": ["server", "client", "ui", "fx", "host"],
  server: ["client", "ui", "fx", "host"],
  client: ["server", "ui", "fx"],
  ui: ["server", "fx"],
  fx: ["server", "ui"],
  render: ["server"],
  host: ["server", "client", "ui", "fx"],
};

/** The folders whose ABOVE row holds for type imports too. */
const ABOVE_TYPES = new Set(["host", "render"]);

/**
 * The fx/ modules that src/render/particles/ and src/render/materials/sprites.ts
 * may import, the backend's one edge into the effects: a scripted particle's or a decal's look
 * is per-effect state, which a table would copy per particle per frame, and
 * the legacy pool sizes the draw's buffers.
 */
const BACKEND_FX = new Set([
  "src/fx/decal.ts",
  "src/fx/particle_script.ts",
  "src/fx/particle_type.ts",
  "src/fx/particles.ts",
]);

/** True for three.js itself or one of its add-ons. */
export function isThree(spec: string): boolean {
  return spec === "three" || spec.startsWith("three/");
}

/**
 * The rule between the renderer's halves an import breaks, as text, or null.
 * The front-end (with what both halves read) turns the map and the client's
 * frame into tables and has no three.js; the backend draws the tables and
 * knows nothing of either.
 */
function renderBreak(from: string, to: string): string | null {
  if (!from.startsWith("src/render/")) return null;
  const isFront = (path: string) =>
    /^src\/render\/(frontend|shared)\//.test(path);
  if (isFront(from)) {
    if (isThree(to)) return "the render front-end may not import three.js";
    return to.startsWith("src/render/") && !isFront(to) ?
      "the render front-end may not import the backend" :
      null;
  }
  for (
    const refused of [
      "src/sim/model/",
      "src/client/",
      "src/render/frontend/",
      "src/platform/ports/view_port.ts",
    ]
  ) {
    if (to.startsWith(refused)) {
      return `the render backend may not import ${refused}`;
    }
  }
  if (!to.startsWith("src/fx/")) return null;
  const draws = from.startsWith("src/render/particles/") ||
    from === "src/render/materials/sprites.ts";
  if (!draws || !BACKEND_FX.has(to)) {
    return "the render backend may import src/fx/ only as BACKEND_FX allows";
  }
  return null;
}

/** A file's folder directly under src/, or null outside it. */
function srcFolder(path: string): string | null {
  const match = /^src\/([^/]+)\//.exec(path);
  return match !== null ? match[1] : null;
}

/** The sub-layer rule an import breaks, as text, or null. */
function subLayerBreak(from: string, to: string): string | null {
  const a = srcFolder(from);
  const b = srcFolder(to);
  if (
    a === null || b === null || !Object.hasOwn(ABOVE, a) ||
    !ABOVE[a].includes(b)
  ) {
    return renderBreak(from, to);
  }
  return `src/${a}/ may not import src/${b}/`;
}

/** True when an import breaks the across rule. */
function isAcross(
  from: string,
  to: string,
  fromLayer: Layer,
  toLayer: Layer,
): boolean {
  if (
    !/^(src|apps\/web\/src|apps\/headless\/dev)\//.test(from) &&
    toLayer === "render"
  ) return true;
  const a = gameFolder(from);
  const b = gameFolder(to);
  if (a !== null && b !== null && a !== b && b !== "shared") return true;
  return SIBLINGS.some(([a, b]) => a === fromLayer && b === toLayer);
}

const DEFAULT_ROOT = decodeURIComponent(
  new URL("../", import.meta.url).pathname,
);

const SOURCE_EXT = /\.(js|ts)$/;

/** Folders beside src/ that are analysed when present. */
const OPTIONAL_DIRS = ["apps", "server", "gamedata", "lobby"];

/** Tests, and the lobby's Cloudflare Worker, which imports no engine code. */
const UNCHECKED_DIRS = [
  "tests/platform/deno",
  "apps/lobby/tests",
  "apps/lobby/worker",
  "apps/room-server/tests",
  "apps/headless/tests",
  "apps/edge",
  "apps/web/static",
  "apps/web/tests",
  "apps/web/sw.js",
];

/**
 * Lists the analysed files under root, as sorted root-relative paths. Skips
 * UNCHECKED_DIRS, and any of OPTIONAL_DIRS a root (an older checkout) lacks.
 */
function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of Deno.readDirSync(`${root}/${dir}`)) {
      const p = `${dir}/${e.name}`;
      if (UNCHECKED_DIRS.includes(p)) continue;
      if (e.isDirectory) walk(p);
      else if (e.isFile && SOURCE_EXT.test(e.name)) out.push(p);
    }
  };
  walk("src");
  for (const e of Deno.readDirSync(root)) {
    if (e.isDirectory && OPTIONAL_DIRS.includes(e.name)) walk(e.name);
  }
  return out.sort();
}

/** Resolves an import specifier to a root-relative path, or null if external. */
function resolveSpec(from: string, spec: string): string | null {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const parts = from.split("/").slice(0, -1);
  for (const s of spec.split("/")) {
    if (s === ".") continue;
    if (s === "..") parts.pop();
    else parts.push(s);
  }
  return parts.join("/");
}

/** The fields of an AST node that hold positions and comments, not code. */
const NOT_CODE: ReadonlySet<string> = new Set([
  "loc",
  "start",
  "end",
  "extra",
  "leadingComments",
  "trailingComments",
  "innerComments",
]);

function isNode(value: object): value is Node {
  return "type" in value && typeof value.type === "string";
}

/** Visits every AST node in a node, or in a list or field of one. */
function walkAst(value: unknown, visit: (node: Node) => void): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) walkAst(item, visit);
    return;
  }
  if (isNode(value)) visit(value);
  for (const [key, field] of Object.entries(value)) {
    if (!NOT_CODE.has(key)) walkAst(field, visit);
  }
}

/** Parses one file's text. */
function parseSource(path: string, text: string): File {
  return parse(text, {
    sourceType: "module",
    plugins: path.endsWith(".ts") ? ["typescript"] : [],
  });
}

/** The name an import or export specifier gives, which may be a string. */
function moduleName(name: Identifier | StringLiteral): string {
  return name.type === "Identifier" ? name.name : name.value;
}

interface Import {
  spec: string;
  kind: "static" | "dynamic";
  names: string[];
}

/** The imports of one parsed file. */
function readImports(ast: File): Import[] {
  const out: Import[] = [];
  for (const n of ast.program.body) {
    if (n.type === "ImportDeclaration") {
      if (n.importKind === "type") continue;
      const names: string[] = [];
      for (const s of n.specifiers) {
        if (s.type === "ImportNamespaceSpecifier") names.push("*");
        else if (s.type === "ImportDefaultSpecifier") names.push("default");
        else if (s.importKind !== "type") names.push(moduleName(s.imported));
      }
      out.push({ spec: n.source.value, kind: "static", names });
    } else if (n.type === "ExportAllDeclaration") {
      if (n.exportKind === "type") continue;
      out.push({ spec: n.source.value, kind: "static", names: ["*"] });
    } else if (
      n.type === "ExportNamedDeclaration" && n.source !== null &&
      n.source !== undefined
    ) {
      if (n.exportKind === "type") continue;
      const names = n.specifiers.map((s) =>
        s.type === "ExportSpecifier" ? moduleName(s.local) : "*"
      );
      out.push({ spec: n.source.value, kind: "static", names });
    }
  }
  walkAst(ast.program, (n) => {
    if (n.type === "ImportExpression") {
      const a = n.source;
      if (a.type === "StringLiteral") {
        out.push({ spec: a.value, kind: "dynamic", names: ["*"] });
      }
    }
  });
  return out;
}

/**
 * The type imports of one parsed file: `import type`, `export type ... from`
 * and `import("...").T`.
 */
function readTypeImports(ast: File): Omit<Import, "kind">[] {
  const out: Omit<Import, "kind">[] = [];
  walkAst(ast.program, (n) => {
    switch (n.type) {
      case "TSImportType":
        out.push({ spec: n.source.value, names: ["*"] });
        break;
      case "ImportDeclaration":
        if (n.importKind !== "type") break;
        out.push({
          spec: n.source.value,
          names: n.specifiers.map((s) =>
            moduleName(s.type === "ImportSpecifier" ? s.imported : s.local)
          ),
        });
        break;
      case "ExportNamedDeclaration":
        if (
          n.exportKind !== "type" || n.source === null || n.source === undefined
        ) break;
        out.push({
          spec: n.source.value,
          names: n.specifiers.map((s) =>
            s.type === "ExportSpecifier" ? moduleName(s.local) : "*"
          ),
        });
        break;
      case "ExportAllDeclaration":
        if (n.exportKind === "type") {
          out.push({ spec: n.source.value, names: [] });
        }
        break;
    }
  });
  return out;
}

/**
 * The Quake names in one parsed file's code, sorted, without ENGINE_NAMES.
 * Comments and import paths don't count.
 */
function readQuakeNames(ast: File): string[] {
  const found = new Set<string>();
  const importPaths = new Set<Node>();
  const addMatches = (text: string, pattern: RegExp) => {
    for (const [name] of text.matchAll(pattern)) {
      const key = name.toLowerCase();
      if (!Object.hasOwn(ENGINE_NAMES, key)) found.add(key);
    }
  };
  const addText = (text: string) => {
    addMatches(text, CONTENT_FILE);
    addMatches(text, GAME_NAME);
  };
  walkAst(ast.program, (n) => {
    switch (n.type) {
      case "ImportDeclaration":
      case "ImportExpression":
      case "ExportAllDeclaration":
      case "ExportNamedDeclaration":
        if (n.source !== null && n.source !== undefined) {
          importPaths.add(n.source);
        }
        break;
      case "StringLiteral":
        if (!importPaths.has(n)) addText(n.value);
        break;
      case "TemplateElement":
        addText(n.value.cooked ?? n.value.raw);
        break;
      case "RegExpLiteral":
        // "\/" and "\." are the characters; other escapes end a name
        addText(
          n.pattern.replace(
            /\\(.)/g,
            (_, c) => c === "/" || c === "." ? c : " ",
          ),
        );
        break;
      case "Identifier":
        if (ITEM_BIT.test(n.name)) found.add(n.name);
        // rogueHud and RogueHud name the pack as rogue_hud does
        addMatches(n.name.replace(/([a-z0-9])([A-Z])/g, "$1_$2"), GAME_NAME);
        break;
    }
  });
  return [...found].sort();
}

/** A violation as one line, which also sorts them. */
export function violationKey(
  v: Pick<Violation, "kind" | "from" | "to">,
): string {
  return `${v.kind} ${v.from} -> ${v.to}`;
}

const IN_WEB =
  "browser input is a layer below core: it reaches core's cvars, " +
  "buttons and constants through its port, under core's names";
const PER_C_FILE =
  "C #defines it in each .c file, and each port keeps its own copy";
const PER_GAME =
  "each game's own content and layout; a game imports no other game";

/**
 * Module globals that stay declared in more than one src/ file, grouped by
 * reason. A file not listed for a name fails the check.
 */
export const DUPLICATE_GLOBALS: readonly AllowedDuplicates[] = [
  {
    why: IN_WEB,
    names: [
      "cl_backspeed",
      "cl_sidespeed",
      "inMlook",
      "inStrafe",
    ],
    files: ["src/client/input.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["cl_movespeedkey"],
    files: [
      "src/client/input.ts",
      "src/platform/browser/input/input_state.ts",
    ],
  },
  {
    why: IN_WEB,
    names: ["freelook", "lookstrafe"],
    files: ["src/client/cvars.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["cl_forwardspeed"],
    files: [
      "src/client/cvars.ts",
      "src/platform/browser/input/input_state.ts",
    ],
  },
  {
    why: IN_WEB,
    names: ["m_forward", "m_pitch", "m_side", "m_yaw"],
    files: ["src/client/connection.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["sensitivity"],
    files: ["src/client/connection.ts", "src/platform/browser/input/mouse.ts"],
  },
  {
    why: IN_WEB,
    names: ["PITCH", "YAW"],
    files: ["src/sim/limits.ts", "src/platform/browser/input/input_state.ts"],
  },
  {
    why:
      "pmove's scratch vectors, which its files share; the CSQC view keeps " +
      "its own",
    names: ["forward", "right", "up"],
    files: ["src/client/csqc/view.ts", "src/sim/pmove/pmove_state.ts"],
  },
  {
    why: PER_C_FILE,
    names: ["MAX_CLIP_PLANES", "STOP_EPSILON"],
    files: ["src/sim/pmove/pmove_slide.ts", "src/sim/nq_phys.ts"],
  },
  {
    why: PER_GAME,
    names: ["PLAYER_MODEL"],
    files: ["src/games/icaro/assets.ts", "src/games/quake/assets.ts"],
  },
  {
    why: PER_GAME,
    names: ["TEXT"],
    files: ["src/games/icaro/agent_game.ts", "src/games/quake/agent_game.ts"],
  },
  {
    why: PER_GAME,
    names: ["defaultCfg"],
    files: ["src/games/icaro/default_cfg.ts", "src/games/quake/default_cfg.ts"],
  },
  {
    why: "importing it would put the worklet's module in the engine's bundle",
    names: ["WATERFX_PROCESSOR_NAME"],
    files: [
      "src/platform/browser/audio/waterfx_worklet.ts",
      "src/platform/browser/audio/web_audio_device.ts",
    ],
  },
  {
    why: "importing it would put the worklet's module in the engine's bundle",
    names: ["STREAM_PROCESSOR_NAME"],
    files: [
      "src/platform/browser/audio/stream_worklet.ts",
      "src/platform/browser/audio/web_audio_stream.ts",
    ],
  },
  {
    why:
      "different values: the client's and server's end markers for entity merges",
    names: ["PE_NUM_END"],
    files: ["src/client/net/parse/entities.ts", "src/server/entity_delta.ts"],
  },
  {
    why: "each file's own view of the UI canvas's size",
    names: ["_vid"],
    files: [
      "src/ui/canvas.ts",
      "src/ui/screen/view_size.ts",
      "src/games/quake/status_bar_common.ts",
      "src/ui/menu/draw.ts",
    ],
  },
  {
    why: "canvas.ts holds the host's override of vid_state.ts's palette",
    names: ["d8to24table"],
    files: ["src/ui/canvas.ts", "src/platform/vid_state.ts"],
  },
  {
    why: "pr_edict.ts reads whichever cvar prSetDeathmatch hands it",
    names: ["deathmatch"],
    files: ["src/vm/edict_text.ts", "src/sim/rules_cvars.ts"],
  },
  {
    why: "CSQC sorts its own scoreboard, apart from the Quake game's bar",
    names: ["fragsort", "scoreboardlines"],
    files: [
      "src/client/csqc/program.ts",
      "src/games/quake/status_bar_common.ts",
    ],
  },
  {
    why: "the planner's own scratch, not the agent's last line of sight",
    names: ["losStart"],
    files: ["apps/headless/agent/text.ts", "apps/headless/agent/walk_plan.ts"],
  },
];

const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;

interface ModuleGlobal {
  name: string;
  exported: boolean;
  /** a const with a SCREAMING_CASE name */
  constant: boolean;
}

/** One parsed file's top-level const and let declarations. */
function readGlobals(ast: File): ModuleGlobal[] {
  const out: ModuleGlobal[] = [];
  const listed = new Set<string>();
  for (const n of ast.program.body) {
    const exported = n.type === "ExportNamedDeclaration";
    if (exported && n.source === null) {
      for (const s of n.specifiers) {
        if (s.type === "ExportSpecifier") listed.add(moduleName(s.local));
      }
    }
    const decl = exported ? n.declaration : n;
    if (decl?.type !== "VariableDeclaration" || decl.declare === true) continue;
    for (const d of decl.declarations) {
      if (d.id.type !== "Identifier") continue;
      out.push({
        name: d.id.name,
        exported,
        constant: decl.kind === "const" && CONSTANT_NAME.test(d.id.name),
      });
    }
  }
  // `export { x };` of a local declaration
  for (const g of out) if (listed.has(g.name)) g.exported = true;
  return out;
}

/**
 * The names declared in more than one file that are exported by one of them or
 * constants in one, sorted by name.
 */
function duplicatedGlobals(
  globals: ReadonlyMap<string, (ModuleGlobal & { file: string })[]>,
): DuplicatedGlobal[] {
  const out: DuplicatedGlobal[] = [];
  for (const [name, list] of globals) {
    if (list.length < 2) continue;
    if (!list.some((g) => g.exported || g.constant)) continue;
    out.push({ name, files: list.map((g) => g.file) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Reads the import graph under root and classifies it with layers. */
export function analyse(
  root = DEFAULT_ROOT,
  layers: Layers = LAYERS,
): LayerAnalysis {
  const files = listFiles(root);
  const known = new Set(files);
  const pairs = new Map<string, Edge>();
  // the type imports an ABOVE_TYPES folder may not make, and the front-end's
  // imports of three.js, by the same keys
  const typePairs = new Map<string, Pick<Edge, "from" | "to" | "names">>();
  const three: string[] = [];
  const quakeNames: LayerAnalysis["quakeNames"] = [];
  const globals = new Map<string, (ModuleGlobal & { file: string })[]>();
  const layerOf = (f: string) =>
    Object.hasOwn(layers, f) ? layers[f] : deriveSrcLayer(f);
  for (const f of files) {
    const ast = parseSource(f, Deno.readTextFileSync(`${root}/${f}`));
    const layer = layerOf(f);
    if (layer !== null && NAME_CHECKED.has(layer)) {
      for (const name of readQuakeNames(ast)) {
        quakeNames.push({ file: f, name });
      }
    }
    if (
      f.startsWith("src/") || f.startsWith("apps/web/src/") ||
      f.startsWith("apps/headless/")
    ) {
      for (const g of readGlobals(ast)) {
        globals.getOrInsertComputed(g.name, () => []).push({ file: f, ...g });
      }
    }
    for (const imp of readImports(ast)) {
      if (isThree(imp.spec)) {
        if (!three.includes(f)) three.push(f);
        if (renderBreak(f, imp.spec) !== null) {
          typePairs.set(`${f}>${imp.spec}`, {
            from: f,
            to: imp.spec,
            names: imp.names,
          });
        }
        continue;
      }
      const to = resolveSpec(f, imp.spec);
      if (to === null || !known.has(to)) continue;
      const k = `${f}>${to}`;
      let e = pairs.get(k);
      if (e === undefined) {
        e = { from: f, to, static: false, names: [] };
        pairs.set(k, e);
      }
      if (imp.kind === "static") e.static = true;
      for (const n of imp.names) if (!e.names.includes(n)) e.names.push(n);
    }
    const folder = srcFolder(f);
    if (folder === null || !ABOVE_TYPES.has(folder)) continue;
    for (const imp of readTypeImports(ast)) {
      const to = isThree(imp.spec) ? imp.spec : resolveSpec(f, imp.spec);
      if (to === null || !(known.has(to) || isThree(to))) continue;
      if (subLayerBreak(f, to) === null) continue;
      typePairs.set(`${f}>${to}`, { from: f, to, names: imp.names });
    }
  }
  const edges = [...pairs.values()];
  const unassigned = files.filter((f) => layerOf(f) === null);
  const stale = Object.keys(layers).filter((f) => !known.has(f)).sort();

  const violations: Violation[] = [];
  for (const e of edges) {
    const a = layerOf(e.from);
    const b = layerOf(e.to);
    if (a === null || b === null) continue;
    const base = {
      from: e.from,
      to: e.to,
      fromLayer: a,
      toLayer: b,
      dynamic: !e.static,
      names: e.names,
    };
    if (RANK[b] > RANK[a] || subLayerBreak(e.from, e.to) !== null) {
      violations.push({ kind: "upward", ...base });
    }
    if (NEUTRAL.has(a) && TARGET_SPECIFIC.has(b)) {
      violations.push({ kind: "target", ...base });
    }
    if (isAcross(e.from, e.to, a, b)) {
      violations.push({ kind: "across", ...base });
    }
  }
  for (const [k, e] of typePairs) {
    if (pairs.has(k)) continue; // a value import of it counts already
    violations.push({
      kind: "upward",
      ...e,
      fromLayer: layerOf(e.from),
      toLayer: isThree(e.to) ? "npm" : layerOf(e.to),
      dynamic: false,
    });
  }
  violations.sort((x, y) => violationKey(x).localeCompare(violationKey(y)));

  return {
    files,
    edges,
    unassigned,
    stale,
    violations,
    quakeNames,
    three: three.sort(),
    duplicates: duplicatedGlobals(globals),
  };
}

function describe(v: Violation): string {
  const names = v.names.length > 8 ?
    `${v.names.slice(0, 8).join(", ")}, ... (${v.names.length})` :
    v.names.join(", ");
  const rule = v.kind === "upward" ? subLayerBreak(v.from, v.to) : null;
  return `${v.kind} ${v.from} (${v.fromLayer}) -> ${v.to} (${v.toLayer})` +
    `${v.dynamic ? " [import()]" : ""}: ${names}` +
    `${rule !== null ? ` (${rule})` : ""}`;
}

/**
 * The problems in an analysis, each a message for the author; empty when the
 * graph keeps every rule. allowed is the duplicated globals to accept, as
 * DUPLICATE_GLOBALS.
 */
export function check(
  result: LayerAnalysis,
  allowed: readonly AllowedDuplicates[] = DUPLICATE_GLOBALS,
): string[] {
  const problems = checkDuplicates(result, allowed);
  for (const f of result.unassigned) {
    problems.push(
      `${f} has no layer. Add its folder to DIR_LAYERS in ` +
        "tools/layer_graph.ts, or, if the file differs from its folder, a row " +
        "with its reason to LAYERS.",
    );
  }
  for (const f of result.stale) {
    problems.push(
      `LAYERS in tools/layer_graph.ts names ${f}, which no longer exists. ` +
        "Remove its row (or rename it if the file moved).",
    );
  }
  for (const v of result.violations) {
    problems.push(
      `Import that breaks the layer rule: ${describe(v)}. Inject a ` +
        "record that the importing module declares and src/wire/ fills, or " +
        "import from a lower layer instead.",
    );
  }
  for (const q of result.quakeNames) {
    problems.push(
      `Quake name in the engine: ${q.file} names ${q.name}. Keep it in ` +
        "src/games/quake/ and have the game module supply it " +
        "(src/game-api/game_module.ts). " +
        "If every game needs it, add it to ENGINE_NAMES in " +
        "tools/layer_graph.ts with the reason.",
    );
  }
  return problems;
}

/**
 * A problem for each duplicated global with a file the allowlist doesn't name,
 * and for each allowlisted file that no longer holds a duplicate.
 */
function checkDuplicates(
  result: LayerAnalysis,
  allowed: readonly AllowedDuplicates[],
): string[] {
  const problems: string[] = [];
  const okFiles = new Map<string, Set<string>>();
  for (const { names, files } of allowed) {
    for (const name of names) {
      const ok = okFiles.getOrInsertComputed(name, () => new Set<string>());
      for (const f of files) ok.add(f);
    }
  }
  const found = new Map(result.duplicates.map((d) => [d.name, d.files]));
  for (const [name, files] of found) {
    if (files.every((f) => okFiles.get(name)?.has(f))) continue;
    problems.push(
      `Duplicated module global ${name}: ${files.join(", ")}. Declare it in ` +
        "one file (for a C constant, the one that stands for its header) and " +
        "import it. If the copies must stay apart, add them to " +
        "DUPLICATE_GLOBALS in tools/layer_graph.ts with the reason.",
    );
  }
  const present = new Set(result.files);
  for (const [name, files] of okFiles) {
    for (const f of files) {
      if (!present.has(f) || found.get(name)?.includes(f)) continue;
      problems.push(
        `DUPLICATE_GLOBALS in tools/layer_graph.ts lists ${name} in ${f}, ` +
          "which no longer duplicates it. Remove it from the list.",
      );
    }
  }
  return problems;
}

if (import.meta.main) {
  const result = analyse();
  const problems = check(result);
  for (const msg of problems) console.error(msg);
  if (problems.length > 0) Deno.exit(1);
  console.log(`layers ok: ${result.files.length} files`);
}
