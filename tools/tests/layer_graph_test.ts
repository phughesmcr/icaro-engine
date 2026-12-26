// The layer rules: no file in src/ or apps/ may break the import direction, and
// platform, core and render code may not hold a Quake name.

import { assert, assertEqual } from "../../tests/support/assert.ts";
import {
  analyse,
  check,
  deriveSrcLayer,
  DUPLICATE_GLOBALS,
  LAYERS,
  violationKey,
} from "../layer_graph.ts";

type Layers = typeof LAYERS;
/** The text of each file of a tree, by path */
type Files = Record<string, string>;

Deno.test("the repository keeps the layer rules", () => {
  const problems = check(analyse());
  if (problems.length > 0) {
    throw new Error(
      `${problems.length} layer problem(s):\n${problems.join("\n")}`,
    );
  }
});

/** Writes files into a new temporary tree; returns its root. */
function makeTree(files: Files): string {
  const root = Deno.makeTempDirSync({ prefix: "layer_graph_test_" });
  for (const [path, text] of Object.entries(files)) {
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir !== "") Deno.mkdirSync(`${root}/${dir}`, { recursive: true });
    Deno.writeTextFileSync(`${root}/${path}`, text);
  }
  return root;
}

const TREE = {
  "server/entry.js": 'import "../src/game.js";\nimport "../src/web.js";\n',
  "src/sys.js": "export const x = 1;\n",
  "src/core.js": 'import { g } from "./game.js";\nimport "./sys.js";\n' +
    'export { w } from "./web.js";\n',
  "src/game.js": 'import { w } from "./web.js";\nimport "./core.js";\n' +
    'import "three";\n' +
    'export const g = 1;\nexport const w2 = () => import("./late.js");\n',
  "src/late.js": 'export * from "./web.js";\n',
  "src/web.js": 'export { x } from "./sys.js";\nexport const w = 1;\n',
  "src/app_only.js": "export const T = 1;\n",
  "server/drv.ts": 'import type { g } from "../src/game.js";\n',
};

const TREE_LAYERS: Layers = {
  "server/entry.js": "app",
  "src/sys.js": "platform",
  "src/core.js": "core",
  "src/game.js": "game",
  "src/late.js": "game",
  "src/web.js": "browser",
  "src/app_only.js": "app",
  "server/drv.ts": "deno",
};

Deno.test("layer graph finds upward and target edges", () => {
  const root = makeTree(TREE);
  try {
    const r = analyse(root, TREE_LAYERS);
    const keys = r.violations.map(violationKey);
    const want = [
      "target src/core.js -> src/web.js",
      "target src/game.js -> src/web.js",
      "target src/late.js -> src/web.js",
      "upward src/core.js -> src/game.js",
    ];
    if (JSON.stringify(keys) !== JSON.stringify(want)) {
      throw new Error(`violations ${JSON.stringify(keys)}`);
    }
    const late = r.violations.find((v) => v.from === "src/late.js");
    if (late === undefined || late.dynamic !== false) {
      throw new Error("re-export should count as a static edge");
    }
    if (!r.edges.some((e) => e.to === "src/late.js" && !e.static)) {
      throw new Error("import() of a string literal should count");
    }
    if (r.edges.some((e) => e.from === "server/drv.ts")) {
      throw new Error("import type should not count");
    }
    if (JSON.stringify(r.three) !== '["src/game.js"]') {
      throw new Error(`three ${JSON.stringify(r.three)}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("layer check fails on a bad import, an unassigned file and a stale row", () => {
  const root = makeTree(TREE);
  try {
    const r = analyse(root, TREE_LAYERS);
    const added = check(r);
    if (
      added.length !== r.violations.length ||
      !added.every((m) => m.startsWith("Import that breaks")) ||
      !added.some((m) => m.includes("upward src/core.js (core) -> src/game.js"))
    ) {
      throw new Error(`added: ${added.join("\n")}`);
    }

    // A file with no layer, and a layer row with no file
    const { "src/late.js": _late, ...known } = TREE_LAYERS;
    const layers: Layers = { ...known, "src/removed.js": "core" };
    const msgs = check(analyse(root, layers));
    if (!msgs.some((m) => m.startsWith("src/late.js has no layer"))) {
      throw new Error(`unassigned: ${msgs.join("\n")}`);
    }
    if (!msgs.some((m) => m.includes("names src/removed.js"))) {
      throw new Error(`stale: ${msgs.join("\n")}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("layer graph derives src/ layers from directory paths for .js and .ts", () => {
  const cases: [string, Layers[string] | null][] = [
    ["src/platform/sys.ts", "platform"],
    ["src/platform/browser/video.ts", "browser"],
    ["src/platform/deno/sys_server.ts", "deno"],
    ["src/core/mathlib.ts", "core"],
    ["src/core/client/gl_fog.ts", "core"],
    ["src/render/scene_passes.ts", "render"],
    ["src/games/quake/host.js", "game"],
    ["src/render/frontend/fog.ts", "core"],
    ["src/ui/menu/main.ts", "game"],
    ["src/ui/canvas.ts", "core"],
    ["apps/headless/agent/api.ts", "core"],
    ["apps/web/src/host_guard.ts", "app"],
    ["src/stray.js", null],
  ];
  for (const [path, want] of cases) {
    const got = deriveSrcLayer(path);
    if (got !== want) {
      throw new Error(`deriveSrcLayer(${path}) = ${got}, want ${want}`);
    }
  }

  const root = makeTree({
    "server/entry.js":
      'import "../src/games/quake/host.js";\nimport "../src/platform/deno/host.ts";\n',
    "src/platform/sys.ts": "export const x: number = 1;\n",
    "src/platform/deno/host.ts": "export const d: number = 1;\n",
    "src/core/mathlib.ts":
      'import { x } from "../platform/sys.ts";\nimport { d } from "../platform/deno/host.ts";\nexport const m = x + d;\n',
    "src/games/quake/host.js":
      'import { m } from "../../core/mathlib.ts";\nexport const h = m;\n',
    "server/srv.ts": "export const s: number = 1;\n",
  });
  try {
    const r = analyse(root, {
      "server/entry.js": "app",
      "server/srv.ts": "deno",
    });
    const keys = r.violations.map(violationKey);
    const want = ["target src/core/mathlib.ts -> src/platform/deno/host.ts"];
    if (JSON.stringify(keys) !== JSON.stringify(want)) {
      throw new Error(`directory-derived violations ${JSON.stringify(keys)}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("layer graph keeps render apart from core, game, platform and server", () => {
  const root = makeTree({
    "server/entry.js": 'import "../src/app/a.js";\n',
    "src/platform/sys.ts": "export const x: number = 1;\n",
    "src/platform/p.js": 'import "../render/r.js";\n',
    "src/platform/browser/web.js": "export const w = 1;\n",
    "src/core/c.js": 'import "../render/r.js";\n',
    "src/core/c2.js": 'import "../platform/sys.ts";\n',
    "src/render/r.js":
      'import "../core/c2.js";\nimport "../platform/sys.ts";\n' +
      'import "../games/quake/g.js";\nimport "../platform/browser/web.js";\n',
    "src/games/quake/g.js": 'import "../../render/r.js";\n',
    "src/app/a.js": 'import "../render/r.js";\n',
    "server/srv.js": 'import "../src/render/r.js";\n',
    "gamedata/gd.js": 'import "../src/render/r.js";\n',
    "gamedata/tests/gd_test.js": 'import "../../src/render/r.js";\n',
  });
  try {
    const res = analyse(root, {
      "server/entry.js": "app",
      "server/srv.js": "app",
      "gamedata/gd.js": "app",
    });
    const keys = res.violations.map(violationKey);
    const want = [
      "across gamedata/gd.js -> src/render/r.js",
      "across server/srv.js -> src/render/r.js",
      "across src/games/quake/g.js -> src/render/r.js",
      "across src/render/r.js -> src/games/quake/g.js",
      "target src/render/r.js -> src/platform/browser/web.js",
      "upward src/core/c.js -> src/render/r.js",
      "upward src/platform/p.js -> src/render/r.js",
    ];
    if (JSON.stringify(keys) !== JSON.stringify(want)) {
      throw new Error(`render violations ${JSON.stringify(keys)}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

/** The Quake names in a tree of files, as "file: name" lines. */
function quakeNamesIn(files: Files): string[] {
  const root = makeTree({ "server/entry.js": "", ...files });
  try {
    return analyse(root, { "server/entry.js": "app" }).quakeNames
      .map((q) => `${q.file}: ${q.name}`);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
}

Deno.test("layer check fails on a Quake name in platform, core and render", () => {
  const root = makeTree({
    "server/entry.js": "",
    "src/platform/p.ts": 'export const d = "hipnotic";\n',
    "src/platform/browser/w.ts": 'export const map = "maps/r1m1.bsp";\n',
    "src/platform/deno/d.ts": 'export const q = "quoth";\n',
    "src/core/a.ts": 'export const m: string = "progs/ogre.mdl";\n',
    "src/render/b.js": "export const hud = (s) => s.items & IT_QUAD;\n",
  });
  try {
    const r = analyse(root, { "server/entry.js": "app" });
    const added = check(r);
    const expected = [
      "src/core/a.ts names progs/ogre.mdl",
      "src/platform/browser/w.ts names maps/r1m1.bsp",
      "src/platform/deno/d.ts names quoth",
      "src/platform/p.ts names hipnotic",
      "src/render/b.js names IT_QUAD",
    ];
    if (
      added.length !== expected.length ||
      expected.some((want, i) => !added[i].includes(want))
    ) {
      throw new Error(`added: ${added.join("\n")}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("layer check finds Quake names in strings, templates, patterns and identifiers", () => {
  const got = quakeNamesIn({
    "src/core/a.ts": 'const list = "progs/flame.mdl,progs/h2/Fire.mdl";\n' +
      "const t = `sound/${x}/dogs/bark.wav`;\n" +
      "const p = /^maps\\/e1m1\\.bsp$/;\n",
    "src/core/b.ts": 'const a = ["-rogue", "mg1"];\n' +
      "if (s.standard_quake || isHipnotic) f(RIT_SHIELD, HIT_MJOLNIR_BIT);\n",
  });
  const want = [
    "src/core/a.ts: dogs/bark.wav",
    "src/core/a.ts: maps/e1m1.bsp",
    "src/core/a.ts: progs/flame.mdl",
    "src/core/a.ts: progs/h2/fire.mdl",
    "src/core/b.ts: HIT_MJOLNIR_BIT",
    "src/core/b.ts: RIT_SHIELD",
    "src/core/b.ts: hipnotic",
    "src/core/b.ts: mg1",
    "src/core/b.ts: rogue",
    "src/core/b.ts: standard_quake",
  ];
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`names ${JSON.stringify(got)}`);
  }
});

Deno.test("a game's folder imports only itself and games/shared/", () => {
  const root = makeTree({
    "server/srv.js": "export const s = 1;\n",
    "src/games/shared/s.ts": 'import "./s2.ts";\nimport "../quake/q.ts";\n',
    "src/games/shared/s2.ts": "export const s = 1;\n",
    "src/games/quake/q.ts":
      'import "./agent/a.ts";\nimport "../shared/s2.ts";\nimport "../icaro/i.ts";\n',
    "src/games/quake/agent/a.ts": 'import "../q.ts";\n',
    "src/games/icaro/i.ts":
      'import "../shared/s2.ts";\nimport "../quake/agent/a.ts";\n',
  });
  try {
    const keys = analyse(root, { "server/srv.js": "app" }).violations
      .map(violationKey);
    const want = [
      "across src/games/icaro/i.ts -> src/games/quake/agent/a.ts",
      "across src/games/quake/q.ts -> src/games/icaro/i.ts",
      "across src/games/shared/s.ts -> src/games/quake/q.ts",
    ];
    if (JSON.stringify(keys) !== JSON.stringify(want)) {
      throw new Error(`game folders: ${JSON.stringify(keys)}`);
    }
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("layer check passes Quake names in comments, games and the engine's own list", () => {
  const got = quakeNamesIn({
    "src/core/comments.ts": "// progs/ogre.mdl, rogue and IT_QUAD\n" +
      "/** progs/ogre.mdl */\nexport const x = 1; /* hipnotic */\n",
    "src/core/kept.ts": 'const a = ["id1", "gfx.wad", "gfx/palette.lmp"];\n',
    "src/core/formats.ts":
      'const a = [".bsp", "maps/", "maps/%s.bsp", "progs.dat", "progue"];\n' +
      "const b = `maps/${a}.bsp`;\nconst c = [HIT_TEST, EXIT_CODE, arrogue];\n",
    "src/core/paths.ts": 'import { x } from "./rogue.ts";\n' +
      'export * from "./rogue.ts";\nconst l = () => import("./rogue.ts");\n',
    "src/games/quake/a.ts": 'const m = "progs/ogre.mdl";\nf(IT_QUAD, rogue);\n',
    "src/app/a.ts": 'const d = "hipnotic";\n',
  });
  if (got.length !== 0) throw new Error(`names ${JSON.stringify(got)}`);
});

Deno.test("main.ts static imports reach only src/games/quake/products.ts in src/games/", () => {
  const r = analyse();
  const adj = new Map<string, string[]>();
  for (const e of r.edges) {
    if (!e.static) continue;
    let list = adj.get(e.from);
    if (list === undefined) {
      list = [];
      adj.set(e.from, list);
    }
    list.push(e.to);
  }
  const seen = new Set(["apps/web/src/main.ts"]);
  const queue = ["apps/web/src/main.ts"];
  for (let cur = queue.pop(); cur !== undefined; cur = queue.pop()) {
    for (const next of adj.get(cur) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  const games = [...seen].filter((f) => f.startsWith("src/games/")).sort();
  const want = ["src/games/quake/products.ts"];
  if (JSON.stringify(games) !== JSON.stringify(want)) {
    throw new Error(
      `main.ts static imports reached ${JSON.stringify(games)}, want ${
        JSON.stringify(want)
      }`,
    );
  }
});

/** check()'s problems for a tree of src/ files, with an allowlist. */
function duplicateProblems(
  files: Files,
  allowed: typeof DUPLICATE_GLOBALS,
): string[] {
  const root = makeTree({ "server/entry.js": "", ...files });
  try {
    const result = analyse(
      root,
      { "server/entry.js": "app" },
    );
    return check(result, allowed).filter((p) =>
      p.includes("DUPLICATE") ||
      p.startsWith("Duplicated")
    );
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
}

const COPIES = {
  "src/core/a.ts": "export const SIZE = 1;\nconst LIMIT = 2;\n" +
    "export let count = 0;\nconst moved = 1;\nconst _scratch = [];\n",
  "src/core/b.ts": "const SIZE = 1;\nconst LIMIT = 2;\nconst count = 0;\n" +
    "const moved = 2;\nconst _scratch = [];\nexport { moved };\n" +
    "function f() {\n  const SIZE = 3;\n}\n",
};

Deno.test("layer check fails on a global exported or SCREAMING_CASE and declared twice", () => {
  const names = duplicateProblems(COPIES, [])
    .map((p) => p.match(/^Duplicated module global (\w+):/)?.[1]);
  assertEqual(names.join(" "), "count LIMIT moved SIZE");
});

Deno.test("layer check passes allowlisted duplicates and fails on a stale entry", () => {
  const files = ["src/core/a.ts", "src/core/b.ts"];
  const all = ["count", "LIMIT", "moved", "SIZE"];
  const allowed = [{ why: "test", names: all, files }];
  assertEqual(duplicateProblems(COPIES, allowed).length, 0);
  const stale = duplicateProblems(COPIES, [
    ...allowed,
    { why: "test", names: ["_scratch"], files: ["src/core/a.ts"] },
  ]);
  assertEqual(stale.length, 1);
  assert(stale[0].includes("lists _scratch in src/core/a.ts"), stale[0]);
});

Deno.test("every file DUPLICATE_GLOBALS names exists", () => {
  const files = new Set(analyse().files);
  const missing = DUPLICATE_GLOBALS.flatMap((e) => e.files)
    .filter((f) => !files.has(f));
  assertEqual(missing.join(" "), "");
});

Deno.test("layer graph refuses a value import to a sub-layer above", () => {
  const root = makeTree({
    "server/entry.js": 'import "../src/sim/a.ts";\n',
    "src/sim/a.ts": 'import { b } from "../vm/b.ts";\n' +
      'import type { C } from "../game-api/c.ts";\nexport const a = b;\n',
    "src/vm/b.ts": 'import "../sim/d.ts";\nexport const b = 1;\n',
    "src/sim/d.ts": "export const d = 1;\n",
    "src/game-api/c.ts": "export type C = number;\n",
    "src/server/e.ts": 'import "../client/f.ts";\n',
    "src/client/f.ts": 'import "../server/e.ts";\n',
  });
  try {
    const layers: Layers = {
      "server/entry.js": "app",
      "src/sim/a.ts": "core",
      "src/sim/d.ts": "core",
      "src/vm/b.ts": "core",
      "src/game-api/c.ts": "core",
      "src/server/e.ts": "core",
      "src/client/f.ts": "core",
    };
    assertEqual(
      analyse(root, layers).violations
        .map((v) => `${v.kind} ${v.from} ${v.to}`).join("\n"),
      "upward src/client/f.ts src/server/e.ts\n" +
        "upward src/server/e.ts src/client/f.ts\n" +
        "upward src/sim/a.ts src/vm/b.ts",
    );
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("only server/, wire/ and the roots import server/, and host/ no types", () => {
  const server = 'import "../server/s.ts";\n';
  const type = 'import type { S } from "../server/t.ts";\n';
  const root = makeTree({
    "server/entry.js": 'import "../src/wire/w.ts";\n',
    "src/server/s.ts": "export const s = 1;\n",
    "src/wire/w.ts": server,
    "src/client/c.ts": server + type,
    "src/fx/f.ts": server,
    "src/host/h.ts": server + type,
    "src/host/both.ts": server + 'import type { s } from "../server/s.ts";\n',
    "src/host/export.ts": 'export type { S } from "../server/t.ts";\n',
    "src/host/query.ts": 'export type Q = import("../server/t.ts").S;\n',
    "src/host/vm.ts": 'import type { V } from "../vm/v.ts";\n',
    "src/vm/v.ts": "export type V = number;\n",
    "src/render/r.ts": server,
    "src/server/t.ts": "export type S = number;\n",
    "src/ui/u.ts": server,
  });
  try {
    const res = analyse(root, { "server/entry.js": "app" });
    assertEqual(
      res.violations.map(violationKey).join("\n"),
      [
        "upward src/client/c.ts -> src/server/s.ts",
        "upward src/fx/f.ts -> src/server/s.ts",
        "upward src/host/both.ts -> src/server/s.ts",
        "upward src/host/export.ts -> src/server/t.ts",
        "upward src/host/h.ts -> src/server/s.ts",
        "upward src/host/h.ts -> src/server/t.ts",
        "upward src/host/query.ts -> src/server/t.ts",
        "upward src/render/r.ts -> src/server/s.ts",
        "upward src/ui/u.ts -> src/server/s.ts",
      ].join("\n"),
      "violations",
    );
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("the renderer's halves keep apart, for type imports too", () => {
  const value = (to: string) => `import "${to}";\n`;
  const type = (to: string) => `import type { T } from "${to}";\n`;
  const root = makeTree({
    "src/sim/model/m.ts": "export type T = number;\n",
    "src/sim/limits.ts": "export type T = number;\n",
    "src/platform/ports/view_port.ts": "export type T = number;\n",
    "src/client/c.ts": "export type T = number;\n",
    "src/fx/particle_type.ts": "export type T = number;\n",
    "src/fx/decal.ts": "export type T = number;\n",
    "src/fx/surface.ts": "export type T = number;\n",
    // The front-end: the map, the client and fx/, but no three.js or backend.
    "src/render/frontend/ok.ts": value("../../sim/model/m.ts") +
      value("../../client/c.ts") + value("../../fx/decal.ts") +
      value("../shared/s.ts"),
    "src/render/frontend/back.ts": value("../scene.ts"),
    "src/render/frontend/back_type.ts": type("../scene.ts"),
    "src/render/frontend/three.ts": value("three"),
    "src/render/frontend/three_type.ts": type("three/webgpu"),
    "src/render/shared/s.ts": "export type T = number;\n",
    "src/render/shared/three.ts": value("three/tsl"),
    "src/render/shared/back.ts": value("../scene.ts"),
    // The backend: three.js and tables.
    "src/render/scene.ts": value("three") + value("./shared/s.ts") +
      value("../sim/limits.ts"),
    "src/render/view.ts": type("../platform/ports/view_port.ts"),
    "src/render/map.ts": value("../sim/model/m.ts"),
    "src/render/map_type.ts": type("../sim/model/m.ts"),
    "src/render/client.ts": value("../client/c.ts"),
    "src/render/front.ts": value("./frontend/ok.ts"),
    "src/render/fx.ts": value("../fx/particle_type.ts"),
    "src/render/materials/sprites.ts": value("../../fx/particle_type.ts"),
    "src/render/particles/p.ts": value("../../fx/decal.ts") +
      value("../../fx/surface.ts") + type("../../client/c.ts"),
  });
  try {
    const res = analyse(root, {});
    assertEqual(
      res.violations.map(violationKey).join("\n"),
      [
        "upward src/render/client.ts -> src/client/c.ts",
        "upward src/render/front.ts -> src/render/frontend/ok.ts",
        "upward src/render/frontend/back_type.ts -> src/render/scene.ts",
        "upward src/render/frontend/back.ts -> src/render/scene.ts",
        "upward src/render/frontend/three_type.ts -> three/webgpu",
        "upward src/render/frontend/three.ts -> three",
        "upward src/render/fx.ts -> src/fx/particle_type.ts",
        "upward src/render/map_type.ts -> src/sim/model/m.ts",
        "upward src/render/map.ts -> src/sim/model/m.ts",
        "upward src/render/particles/p.ts -> src/client/c.ts",
        "upward src/render/particles/p.ts -> src/fx/surface.ts",
        "upward src/render/shared/back.ts -> src/render/scene.ts",
        "upward src/render/shared/three.ts -> three/tsl",
        "upward src/render/view.ts -> src/platform/ports/view_port.ts",
      ].join("\n"),
      "violations",
    );
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});
