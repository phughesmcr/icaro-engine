// Measures the import graph of src/ and apps/ against the layers in
// docs/architecture-plan.md ("Target") and, inside the engine,
// docs/design/stage-2-wiring.md ("Back-edges"). The checker began as step 1 of
// docs/archive/architecture-plan-2026-11.md.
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
// Three kinds of violation are counted, as unique (importer, imported) file
// pairs; static imports, re-exports and string-literal import() count,
// `import type` does not, but for the folders in ABOVE_TYPES:
//   upward  an import from a lower layer to a higher one
//   target  core, render or game importing a browser-only or Deno-only module
//   across  render and game importing each other, a file outside src/
//           importing render, or a game's folder importing another's
// Cycles (static imports only) are reported but not ratcheted: the plan
// allows them inside a layer.
//
// Quake's names are counted too, as unique (file, name) pairs: a content file,
// a mission pack or an item bit named by code (not comments) in platform, core
// or render (docs/architecture-plan.md, Phase 10). Those belong in
// src/games/quake/. ENGINE_NAMES below lists the ones the engine keeps.
//
// Module globals duplicated across src/ files fail too: a top-level const or let
// whose name another src/ file also declares, when either exports it or it is
// a SCREAMING_CASE constant. Import it from one file instead; DUPLICATE_GLOBALS
// below lists the deliberate copies. A private camelCase name (a module's
// scratch buffer) may repeat.
//
// tools/tests/layer_graph_test.js fails when a violation or a name appears that
// is not in tools/layer_baseline.txt, when one listed there has gone, when a
// file has no layer, or when a global is duplicated. Each step of the
// plan lowers the baseline.
//
// Usage, from the repository root:
//   deno task layers             report violations, Quake names and cycles
//   deno task layers --check     the test's checks; exits 1 on a problem
//   deno task layers --update    rewrite tools/layer_baseline.txt
//   deno task layers --json      the analysis as JSON
//   deno task layers --origins   totals (Icaro only, and per engine), then
//                                files and lines in src/ by Origin line.
//                                A report: it exits 0 even when a file lacks
//                                one or a source doesn't fit the format.
// --root=<dir> analyses another checkout (needs --allow-read for it).

import { parse } from "@babel/parser";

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
const DIR_LAYERS = [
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
export const LAYERS = {
  // The room server's socket drivers, held to platform/deno/'s rules.
  "apps/room-server/connection_accept.ts": "deno",
  "apps/room-server/websocket_server.ts": "deno",
  "apps/room-server/webtransport_server.ts": "deno",
  // Page scripts that start without the engine, held to platform/browser/'s
  // rules.
  "apps/web/src/intro.ts": "browser",
  "apps/web/src/pwa_launch.ts": "browser",
  "apps/web/src/webmcp.ts": "browser",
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
  // Only the browser transports import the lobby protocol; the engine stays off.
  "src/net/protocol/lobby.ts": "browser",
  // Lists the data packs by name, which only game and app code may.
  "src/platform/deno/game_data.ts": "app",
};

/** Derives a file's layer from its folder (DIR_LAYERS), or null if none. */
export function deriveSrcLayer(path) {
  for (const [prefix, layer] of DIR_LAYERS) {
    if (path.startsWith(prefix)) return layer;
  }
  return null;
}

/** Rank of each layer; an import may not go to a higher rank. */
const RANK = {
  browser: 0,
  deno: 0,
  platform: 0,
  core: 1,
  render: 2,
  game: 2,
  app: 3,
};

/** Layers that core, render and game may not import. */
const TARGET_SPECIFIC = new Set(["browser", "deno"]);

/** Layers whose importers the target rule applies to. */
const NEUTRAL = new Set(["core", "render", "game"]);

/** Layers of the same rank that may not import each other: [from, to]. */
const SIBLINGS = [["render", "game"], ["game", "render"]];

/** Layers whose code may not name Quake's content. */
const NAME_CHECKED = new Set([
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
 * a Quake-format game (docs/architecture-plan.md, Phase 10, decision 1), so the
 * files that format needs stay. EntVars, GlobalVars, STAT_* and the ammo and
 * weapon fields stay too, but no pattern below matches them.
 */
export const ENGINE_NAMES = {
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
function gameFolder(path) {
  const match = /^src\/games\/([^/]+)\//.exec(path);
  return match !== null ? match[1] : null;
}

/**
 * The sub-layers inside the engine: the folders of src/ that each folder may
 * not import (the structure review's sim < vm < server|client < ui|fx). server/
 * and client/ may not import each other, nor ui/ and fx/; ui/ and fx/ may
 * import client/. client/, ui/, fx/, render/ and host/ run on the page, which
 * has no server: only wire/ and the roots connect server/ (stage 4). A folder
 * with no row here (net/, console/, fs/ and the rest) is not ordered.
 */
const ABOVE = {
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
 * The fx/ modules that src/render/particles/ and materials.ts may import, the
 * backend's one edge into the effects: a scripted particle's or a decal's look
 * is per-effect state, which a table would copy per particle per frame, and
 * the legacy pool sizes the draw's buffers (docs/design/stage-6-contracts.md).
 */
const BACKEND_FX = new Set([
  "src/fx/decal.ts",
  "src/fx/particle_script.ts",
  "src/fx/particle_type.ts",
  "src/fx/particles.ts",
]);

/** True for three.js itself or one of its add-ons. */
function isThree(spec) {
  return spec === "three" || spec.startsWith("three/");
}

/**
 * The rule between the renderer's halves an import breaks, as text, or null.
 * The front-end (with what both halves read) turns the map and the client's
 * frame into tables and has no three.js; the backend draws the tables and
 * knows nothing of either (docs/design/stage-6-contracts.md).
 */
function renderBreak(from, to) {
  if (!from.startsWith("src/render/")) return null;
  const isFront = (path) => /^src\/render\/(frontend|shared)\//.test(path);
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
    from === "src/render/materials.ts";
  if (!draws || !BACKEND_FX.has(to)) {
    return "the render backend may import src/fx/ only as BACKEND_FX allows";
  }
  return null;
}

/** A file's folder directly under src/, or null outside it. */
function srcFolder(path) {
  const match = /^src\/([^/]+)\//.exec(path);
  return match !== null ? match[1] : null;
}

/** The sub-layer rule an import breaks, as text, or null. */
function subLayerBreak(from, to) {
  const a = srcFolder(from);
  const b = srcFolder(to);
  if (a === null || !Object.hasOwn(ABOVE, a) || !ABOVE[a].includes(b)) {
    return renderBreak(from, to);
  }
  return `src/${a}/ may not import src/${b}/`;
}

/** True when an import breaks the across rule. */
function isAcross(from, to, fromLayer, toLayer) {
  if (
    !/^(src|apps\/web\/src|apps\/headless\/dev)\//.test(from) &&
    toLayer === "render"
  ) return true;
  const a = gameFolder(from);
  const b = gameFolder(to);
  if (a !== null && b !== null && a !== b && b !== "shared") return true;
  return SIBLINGS.some(([a, b]) => a === fromLayer && b === toLayer);
}

/** The baseline, relative to the root. */
export const BASELINE_FILE = "tools/layer_baseline.txt";

/** The command that rewrites the baseline. */
export const UPDATE_COMMAND = "deno task layers --update";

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
function listFiles(root) {
  const out = [];
  const walk = (dir) => {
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
function resolveSpec(from, spec) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const parts = from.split("/").slice(0, -1);
  for (const s of spec.split("/")) {
    if (s === ".") continue;
    if (s === "..") parts.pop();
    else parts.push(s);
  }
  return parts.join("/");
}

/** Visits every AST node below node, skipping position data. */
function walkAst(node, fn) {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const c of node) walkAst(c, fn);
    return;
  }
  if (typeof node.type === "string") fn(node);
  for (const k in node) {
    if (
      k === "loc" || k === "start" || k === "end" || k === "extra" ||
      k === "leadingComments" || k === "trailingComments" ||
      k === "innerComments"
    ) continue;
    const v = node[k];
    if (v !== null && typeof v === "object") walkAst(v, fn);
  }
}

/** Parses one file's text. */
function parseSource(path, text) {
  return parse(text, {
    sourceType: "module",
    plugins: path.endsWith(".ts") ? ["typescript"] : [],
  });
}

/** The imports of one parsed file: [{ spec, kind, names }]. */
function readImports(ast) {
  const out = [];
  for (const n of ast.program.body) {
    if (n.type === "ImportDeclaration") {
      if (n.importKind === "type") continue;
      const names = n.specifiers.filter((s) => s.importKind !== "type")
        .map((s) =>
          s.type === "ImportSpecifier" ?
            (s.imported.name ?? s.imported.value) :
            s.type === "ImportNamespaceSpecifier" ?
            "*" :
            "default"
        );
      out.push({ spec: n.source.value, kind: "static", names });
    } else if (n.type === "ExportAllDeclaration") {
      if (n.exportKind === "type") continue;
      out.push({ spec: n.source.value, kind: "static", names: ["*"] });
    } else if (n.type === "ExportNamedDeclaration" && n.source !== null) {
      if (n.exportKind === "type") continue;
      const names = n.specifiers.map((s) => s.local.name ?? s.local.value);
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
 * The type imports of one parsed file: [{ spec, names }]. `import type`,
 * `export type ... from` and `import("...").T`.
 */
function readTypeImports(ast) {
  const out = [];
  walkAst(ast.program, (n) => {
    if (n.type === "TSImportType") {
      out.push({ spec: (n.argument ?? n.source).value, names: ["*"] });
    } else if (
      (n.importKind === "type" || n.exportKind === "type") &&
      n.source !== null && n.source !== undefined
    ) {
      const names = (n.specifiers ?? []).map((s) =>
        (s.imported ?? s.local)?.name ?? "*"
      );
      out.push({ spec: n.source.value, names });
    }
  });
  return out;
}

/**
 * The Quake names in one parsed file's code, sorted, without ENGINE_NAMES.
 * Comments and import paths don't count.
 */
function readQuakeNames(ast) {
  const found = new Set();
  const importPaths = new Set();
  const addMatches = (text, pattern) => {
    for (const [name] of text.matchAll(pattern)) {
      const key = name.toLowerCase();
      if (!Object.hasOwn(ENGINE_NAMES, key)) found.add(key);
    }
  };
  const addText = (text) => {
    addMatches(text, CONTENT_FILE);
    addMatches(text, GAME_NAME);
  };
  walkAst(ast.program, (n) => {
    switch (n.type) {
      case "ImportDeclaration":
      case "ImportExpression":
      case "ExportAllDeclaration":
      case "ExportNamedDeclaration":
        importPaths.add(n.source);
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

/** Tarjan's strongly connected components of size > 1, largest first. */
function cyclesOf(nodes, adj) {
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const on = new Set();
  const stack = [];
  const out = [];
  const strong = (v) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    on.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const c = [];
      let w;
      do {
        w = stack.pop();
        on.delete(w);
        c.push(w);
      } while (w !== v);
      if (c.length > 1) out.push(c.sort());
    }
  };
  for (const v of nodes) if (!idx.has(v)) strong(v);
  return out.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

function adjacency(edges) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, new Set());
    adj.get(e.from).add(e.to);
  }
  return adj;
}

/** The baseline line for a violation. */
export function violationKey(v) {
  return `${v.kind} ${v.from} -> ${v.to}`;
}

/** The baseline line for a Quake name. */
export function quakeNameKey(q) {
  return `name ${q.file}: ${q.name}`;
}

const IN_WEB = "web_input.ts is a layer below core: it reaches core's cvars, " +
  "buttons and constants through its port, under core's names";
const PER_C_FILE =
  "C #defines it in each .c file, and each port keeps its own copy";
const PER_GAME =
  "each game's own content and layout; a game imports no other game";

/**
 * Module globals that stay declared in more than one src/ file, grouped by
 * reason. A file not listed for a name fails the check.
 */
export const DUPLICATE_GLOBALS = [
  {
    why: IN_WEB,
    names: [
      "cl_backspeed",
      "cl_movespeedkey",
      "cl_sidespeed",
      "inMlook",
      "inStrafe",
    ],
    files: ["src/client/input.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["cl_forwardspeed", "freelook", "lookstrafe"],
    files: ["src/client/cvars.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["m_forward", "m_pitch", "m_side", "m_yaw", "sensitivity"],
    files: ["src/client/connection.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: IN_WEB,
    names: ["PITCH", "YAW"],
    files: ["src/sim/limits.ts", "src/platform/browser/web_input.ts"],
  },
  {
    why: PER_C_FILE,
    names: ["DIST_EPSILON"],
    files: ["src/sim/pmove/pmove.ts", "src/sim/world.ts"],
  },
  {
    why: PER_C_FILE,
    names: ["MAX_CLIP_PLANES", "STOP_EPSILON"],
    files: ["src/sim/pmove/pmove.ts", "src/sim/nq_phys.ts"],
  },
  {
    why: PER_GAME,
    names: ["LIST_ROW"],
    files: ["src/games/icaro/hud.ts", "src/ui/menu/maps.ts"],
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
    why: "each console registry's own silent default",
    names: ["NOOP_PRINTF"],
    files: [
      "src/console/cmd_system.ts",
      "src/console/tab_complete.ts",
      "src/console/cvar_registry.ts",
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
    files: ["src/vm/edict.ts", "src/sim/rules_cvars.ts"],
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
    why: "nav.ts's own scratch, not the agent's last line of sight",
    names: ["losStart"],
    files: ["apps/headless/agent/text.ts", "apps/headless/agent/walk_grid.ts"],
  },
];

const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * One parsed file's top-level const and let declarations:
 * [{ name, exported, constant }].
 */
function readGlobals(ast) {
  const out = [];
  const listed = new Set();
  for (const n of ast.program.body) {
    const exported = n.type === "ExportNamedDeclaration";
    if (exported && n.source === null) {
      for (const sp of n.specifiers) listed.add(sp.local.name);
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
 * constants in one: [{ name, files }], by name.
 */
function duplicatedGlobals(globals) {
  const out = [];
  for (const [name, list] of globals) {
    if (list.length < 2) continue;
    if (!list.some((g) => g.exported || g.constant)) continue;
    out.push({ name, files: list.map((g) => g.file) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Reads the import graph under root and classifies it with layers.
 * Returns { files, edges, unassigned, stale, violations, quakeNames, cycles,
 * layerCycles, three, duplicates }.
 */
export function analyse(root = DEFAULT_ROOT, layers = LAYERS) {
  const files = listFiles(root);
  const known = new Set(files);
  const pairs = new Map();
  // the type imports an ABOVE_TYPES folder may not make, and the front-end's
  // imports of three.js, by the same keys
  const typePairs = new Map();
  const three = [];
  const quakeNames = [];
  const globals = new Map();
  const layerOf = (f) =>
    Object.hasOwn(layers, f) ? layers[f] : deriveSrcLayer(f);
  for (const f of files) {
    const ast = parseSource(f, Deno.readTextFileSync(`${root}/${f}`));
    if (NAME_CHECKED.has(layerOf(f))) {
      for (const name of readQuakeNames(ast)) {
        quakeNames.push({ file: f, name });
      }
    }
    if (
      f.startsWith("src/") || f.startsWith("apps/web/src/") ||
      f.startsWith("apps/headless/")
    ) {
      for (const g of readGlobals(ast)) {
        if (!globals.has(g.name)) globals.set(g.name, []);
        globals.get(g.name).push({ file: f, ...g });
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
    if (!ABOVE_TYPES.has(srcFolder(f))) continue;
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

  const violations = [];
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

  const staticEdges = edges.filter((e) => e.static);
  const cycles = cyclesOf(files, adjacency(staticEdges));
  const within = staticEdges.filter((e) =>
    layerOf(e.from) !== null && layerOf(e.from) === layerOf(e.to)
  );
  const layerCycles = cyclesOf(files, adjacency(within))
    .map((c) => ({ layer: layerOf(c[0]), files: c }));

  return {
    files,
    edges,
    unassigned,
    stale,
    violations,
    quakeNames,
    cycles,
    layerCycles,
    three: three.sort(),
    duplicates: duplicatedGlobals(globals),
  };
}

/** Parses baseline text into its sorted violation and name lines. */
export function parseBaseline(text) {
  return text.split("\n").map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#")).sort();
}

/** The baseline text for an analysis. */
export function formatBaseline(result) {
  return [
    "# Import edges that break the layer rule today, and Quake names in the code",
    "# of core and render code (tools/layer_graph.js).",
    `# Written by \`${UPDATE_COMMAND}\`; don't edit by hand.`,
    "# tools/tests/layer_graph_test.js fails if one is added to or gone from",
    "# this list; each step of docs/architecture-plan.md lowers it.",
    `# ${describeCounts(result)}`,
    ...result.violations.map(violationKey),
    ...result.quakeNames.map(quakeNameKey),
    "",
  ].join("\n");
}

/** Violation counts: { upward, target, across }. */
export function countByKind(violations) {
  const out = { upward: 0, target: 0, across: 0 };
  for (const v of violations) out[v.kind]++;
  return out;
}

/** An analysis' counts, as the baseline and the command line print them. */
function describeCounts(result) {
  const counts = countByKind(result.violations);
  return `upward ${counts.upward}, target ${counts.target}, ` +
    `across ${counts.across}, names ${result.quakeNames.length}`;
}

function describe(v) {
  const names = v.names.length > 8 ?
    `${v.names.slice(0, 8).join(", ")}, ... (${v.names.length})` :
    v.names.join(", ");
  const rule = v.kind === "upward" ? subLayerBreak(v.from, v.to) : null;
  return `${v.kind} ${v.from} (${v.fromLayer}) -> ${v.to} (${v.toLayer})` +
    `${v.dynamic ? " [import()]" : ""}: ${names}` +
    `${rule !== null ? ` (${rule})` : ""}`;
}

/**
 * Compares an analysis with the baseline text. Returns a list of problems,
 * each a message for the author; empty when the graph matches. allowed is the
 * duplicated globals to accept, as DUPLICATE_GLOBALS.
 */
export function check(result, baselineText, allowed = DUPLICATE_GLOBALS) {
  const problems = checkDuplicates(result, allowed);
  for (const f of result.unassigned) {
    problems.push(
      `${f} has no layer. Add its folder to DIR_LAYERS in ` +
        "tools/layer_graph.js, or, if the file differs from its folder, a row " +
        `with its reason to LAYERS, then run \`${UPDATE_COMMAND}\`.`,
    );
  }
  for (const f of result.stale) {
    problems.push(
      `LAYERS in tools/layer_graph.js names ${f}, which no longer exists. ` +
        "Remove its row (or rename it if the file moved).",
    );
  }
  const base = new Set(parseBaseline(baselineText));
  const now = new Map(result.violations.map((v) => [violationKey(v), v]));
  for (const [k, v] of now) {
    if (base.has(k)) continue;
    problems.push(
      `New import that breaks the layer rule: ${describe(v)}. Inject a ` +
        "record that the importing module declares and src/wire/ fills, or " +
        "import from a lower layer instead; see docs/architecture-plan.md " +
        '("Target") and docs/design/stage-2-wiring.md ("Back-edges"). If it ' +
        "can't be avoided yet, record it " +
        `with \`${UPDATE_COMMAND}\` and say why in the PR.`,
    );
  }
  const names = new Set(result.quakeNames.map(quakeNameKey));
  for (const q of result.quakeNames) {
    if (base.has(quakeNameKey(q))) continue;
    problems.push(
      `New Quake name in the engine: ${q.file} names ${q.name}. Keep it in ` +
        "src/games/quake/ and have the game module supply it " +
        "(src/game-api/game_module.ts); see docs/architecture-plan.md, Phase 10. " +
        "If every game needs it, add it to ENGINE_NAMES in " +
        "tools/layer_graph.js with the reason. If it can't be avoided yet, " +
        `record it with \`${UPDATE_COMMAND}\` and say why in the PR.`,
    );
  }
  for (const k of base) {
    if (now.has(k) || names.has(k)) continue;
    problems.push(
      `${
        k.startsWith("name ") ? "Quake name" : "Violation"
      } gone: ${k}. Lower the baseline: run \`${UPDATE_COMMAND}\` ` +
        `and commit ${BASELINE_FILE}.`,
    );
  }
  return problems;
}

/**
 * A problem for each duplicated global with a file the allowlist doesn't name,
 * and for each allowlisted file that no longer holds a duplicate.
 */
function checkDuplicates(result, allowed) {
  const problems = [];
  const okFiles = new Map();
  for (const { names, files } of allowed) {
    for (const name of names) {
      if (!okFiles.has(name)) okFiles.set(name, new Set());
      for (const f of files) okFiles.get(name).add(f);
    }
  }
  const found = new Map(result.duplicates.map((d) => [d.name, d.files]));
  for (const [name, files] of found) {
    if (files.every((f) => okFiles.get(name)?.has(f))) continue;
    problems.push(
      `Duplicated module global ${name}: ${files.join(", ")}. Declare it in ` +
        "one file (for a C constant, the one that stands for its header) and " +
        "import it. If the copies must stay apart, add them to " +
        "DUPLICATE_GLOBALS in tools/layer_graph.js with the reason.",
    );
  }
  const present = new Set(result.files);
  for (const [name, files] of okFiles) {
    for (const f of files) {
      if (!present.has(f) || found.get(name)?.includes(f)) continue;
      problems.push(
        `DUPLICATE_GLOBALS in tools/layer_graph.js lists ${name} in ${f}, ` +
          "which no longer duplicates it. Remove it from the list.",
      );
    }
  }
  return problems;
}

/** Reads the baseline under root; empty text if there is none. */
export function readBaseline(root = DEFAULT_ROOT) {
  try {
    return Deno.readTextFileSync(`${root}/${BASELINE_FILE}`);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return "";
    throw e;
  }
}

function tally(violations, kind) {
  const m = new Map();
  for (const v of violations) {
    if (v.kind !== kind) continue;
    const k = `${v.fromLayer} -> ${v.toLayer}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`)
    .join(", ");
}

function report(result) {
  const p = (s = "") => console.log(s);
  const counts = countByKind(result.violations);
  const src = result.files.filter((f) => f.startsWith("src/")).length;
  p(`files: ${result.files.length} (src ${src}), import pairs: ${result.edges.length}`);
  if (result.unassigned.length > 0) {
    p(`unassigned (add to DIR_LAYERS): ${result.unassigned.join(" ")}`);
  }
  if (result.stale.length > 0) {
    p(`LAYERS rows with no file: ${result.stale.join(" ")}`);
  }
  p(`upward: ${counts.upward} (${tally(result.violations, "upward")})`);
  p(`target: ${counts.target} (${tally(result.violations, "target")})`);
  p(`across: ${counts.across} (${tally(result.violations, "across")})`);
  const headings = {
    upward: "Upward imports:",
    target:
      "Browser-only or Deno-only modules imported by core, render or game:",
    across:
      "Imports between render and game or between games, or from outside src/ " +
      "into render:",
  };
  for (const kind of ["upward", "target", "across"]) {
    p();
    p(headings[kind]);
    for (const v of result.violations) {
      if (v.kind === kind) p(`  ${describe(v).slice(kind.length + 1)}`);
    }
  }
  p();
  p(`Quake names in platform, core and render: ${result.quakeNames.length}`);
  for (const q of result.quakeNames) p(`  ${q.file}: ${q.name}`);
  p();
  p(`Cycles (static imports): ${
    result.cycles.map((c) => c.length).join(", ") || "none"
  }`);
  for (const c of result.cycles) p(`  ${c.length}: ${c.join(" ")}`);
  p();
  p(
    "Cycles left inside each layer if every violation were cut: " +
      (result.layerCycles.map((c) => `${c.layer} ${c.files.length}`)
        .join(", ") || "none"),
  );
  for (const c of result.layerCycles) {
    p(`  ${c.layer} ${c.files.length}: ${c.files.join(" ")}`);
  }
  p();
  p(`three importers (${result.three.length}): ${result.three.join(" ")}`);
  p();
  p(`Module globals declared in several src/ files: ${result.duplicates.length}`);
  for (const d of result.duplicates) p(`  ${d.name}: ${d.files.join(" ")}`);
}

const ORIGIN_LINE = /^(?:\/\/|\s*\*) Origin: (.*)$/;

/**
 * Every src/ file's Origin line. { entries, missing }.
 * entries: { file, origin, line, lines, folder } in path order.
 * A file whose first 15 lines have no `// Origin:` or JSDoc ` * Origin:` line
 * is missing. Lines is the file's line count. Not a check: missing files are
 * listed, not an error.
 */
export function readOrigins(root = DEFAULT_ROOT) {
  const entries = [];
  const missing = [];
  for (const f of listFiles(root)) {
    if (
      !f.startsWith("src/") && !f.startsWith("apps/web/src/") &&
      !f.startsWith("apps/headless/")
    ) continue;
    const text = Deno.readTextFileSync(`${root}/${f}`);
    const rows = text.split("\n");
    const lines = text.endsWith("\n") ? rows.length - 1 : rows.length;
    let hit = null;
    const stop = Math.min(rows.length, 15);
    for (let i = 0; i < stop; i++) {
      const m = rows[i].match(ORIGIN_LINE);
      if (m !== null) {
        hit = { origin: m[1], line: i + 1 };
        break;
      }
    }
    if (hit === null) {
      missing.push(f);
      continue;
    }
    const slash = f.lastIndexOf("/");
    entries.push({
      file: f,
      origin: hit.origin,
      line: hit.line,
      lines,
      folder: f.slice(0, slash + 1),
    });
  }
  return { entries, missing };
}

/** The engines an Origin source can name, in the order the summary lists them. */
export const ORIGIN_ENGINES = [
  "WinQuake",
  "QW",
  "QuakeSpasm",
  "Ironwail",
  "Quakespasm-Spiked",
  "FTEQW",
];

const PATH = "[\\w.-]+(?:/[\\w.-]+)*";
const SOURCE_FORMATS = [
  ["WinQuake", new RegExp(`^WinQuake/${PATH}$`)],
  ["QW", new RegExp(`^QW/(?:client|server)/${PATH}$`)],
  ["QuakeSpasm", new RegExp(`^QuakeSpasm (?:Quake|Misc)/${PATH}$`)],
  ["Ironwail", new RegExp(`^Ironwail Quake/${PATH}$`)],
  ["Quakespasm-Spiked", new RegExp(`^Quakespasm-Spiked Quake/${PATH}$`)],
  ["FTEQW", new RegExp(`^FTEQW engine/${PATH}$`)],
];

/**
 * The engine an Origin source names, or null when it doesn't fit
 * `<engine> <path in its repository>`: `WinQuake/cmd.c`,
 * `QW/client/pmove.c`, `QuakeSpasm Quake/image.c`, `Ironwail Quake/gl_fog.c`,
 * `Quakespasm-Spiked Quake/cvar.c`, `FTEQW engine/common/common.c`.
 */
export function originEngine(source) {
  for (const [engine, re] of SOURCE_FORMATS) {
    if (re.test(source)) return engine;
  }
  return null;
}

/**
 * Totals over readOrigins' entries: files and lines that are Icaro only, and
 * files and lines citing each engine. A file citing several engines counts
 * under each. unrecognised lists the sources that don't fit originEngine's
 * format, as { file, source }. Not a check.
 */
export function summariseOrigins(entries) {
  const sum = {
    files: entries.length,
    lines: 0,
    icaroOnly: { files: 0, lines: 0 },
    engines: {},
    unrecognised: [],
  };
  for (const name of ORIGIN_ENGINES) sum.engines[name] = { files: 0, lines: 0 };
  for (const e of entries) {
    sum.lines += e.lines;
    const seen = new Set();
    let ported = false;
    for (const part of e.origin.split(";")) {
      const source = part.trim();
      if (source === "Icaro") continue;
      ported = true;
      const engine = originEngine(source);
      if (engine === null) sum.unrecognised.push({ file: e.file, source });
      else seen.add(engine);
    }
    if (!ported) {
      sum.icaroOnly.files++;
      sum.icaroOnly.lines += e.lines;
    }
    for (const engine of seen) {
      sum.engines[engine].files++;
      sum.engines[engine].lines += e.lines;
    }
  }
  return sum;
}

/** Prints totals, then files and lines by origin and folder. Exits 0. */
function reportOrigins(root) {
  const { entries, missing } = readOrigins(root);
  const byOrigin = new Map();
  for (const e of entries) {
    if (!byOrigin.has(e.origin)) byOrigin.set(e.origin, []);
    byOrigin.get(e.origin).push(e);
  }
  const origins = [...byOrigin.keys()].sort((a, b) => {
    if (a === "Icaro") return -1;
    if (b === "Icaro") return 1;
    return a.localeCompare(b);
  });
  const p = (s = "") => console.log(s);
  const sum = summariseOrigins(entries);
  p(`src files: ${entries.length + missing.length}, ${sum.lines} lines`);
  const row = (name, t) =>
    p(
      `  ${name.padEnd(18)}${String(t.files).padStart(4)} files ` +
        `${String(t.lines).padStart(7)} lines`,
    );
  row("Icaro only", sum.icaroOnly);
  for (const name of ORIGIN_ENGINES) row(name, sum.engines[name]);
  p("A file citing several engines counts under each, so the rows overlap.");
  p(`unrecognised sources (${sum.unrecognised.length}):`);
  for (const u of sum.unrecognised) p(`  ${u.file}: ${u.source}`);
  p();
  p("By Origin line:");
  for (const origin of origins) {
    p();
    p(origin);
    const files = byOrigin.get(origin);
    const byFolder = new Map();
    for (const e of files) {
      if (!byFolder.has(e.folder)) byFolder.set(e.folder, []);
      byFolder.get(e.folder).push(e);
    }
    for (const folder of [...byFolder.keys()].sort()) {
      const group = byFolder.get(folder);
      const n = group.reduce((sum, e) => sum + e.lines, 0);
      const word = group.length === 1 ? "file" : "files";
      p(`  ${folder} ${group.length} ${word}, ${n} lines`);
      for (const e of group) {
        p(`    ${e.file}:${e.line} (${e.lines} lines)`);
      }
    }
  }
  p();
  p(`without an Origin line (${missing.length}):`);
  for (const f of missing) p(`  ${f}`);
}

if (import.meta.main) {
  const args = Deno.args;
  const rootArg = args.find((a) => a.startsWith("--root="));
  const root = rootArg !== undefined ? rootArg.slice(7) : DEFAULT_ROOT;
  if (args.includes("--origins")) {
    reportOrigins(root);
  } else {
    const result = analyse(root);
    if (args.includes("--json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (args.includes("--update")) {
      if (result.unassigned.length > 0 || result.stale.length > 0) {
        for (const msg of check(result, formatBaseline(result))) {
          console.error(msg);
        }
        console.error("Baseline not written: fix the layer rules first.");
        Deno.exit(1);
      }
      const before = parseBaseline(readBaseline(root));
      const text = formatBaseline(result);
      Deno.writeTextFileSync(`${root}/${BASELINE_FILE}`, text);
      const after = parseBaseline(text);
      console.log(
        `${BASELINE_FILE}: ${describeCounts(result)} ` +
          `(${after.filter((l) => !before.includes(l)).length} added, ` +
          `${before.filter((l) => !after.includes(l)).length} removed)`,
      );
    } else if (args.includes("--check")) {
      const problems = check(result, readBaseline(root));
      for (const msg of problems) console.error(msg);
      if (problems.length > 0) Deno.exit(1);
      console.log(`layers ok: ${describeCounts(result)}`);
    } else {
      report(result);
    }
  }
}
