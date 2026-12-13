import { assertEqual } from "../../tests/support/assert.js";

// ts-morph reads process.env while its module loads. The suite does not grant
// that, so this test runs the check in a child deno that does.
const CHECK = `
import { assertEqual } from "./tests/support/assert.js";
const assertEquals = (a, b) => assertEqual(JSON.stringify(a), JSON.stringify(b), JSON.stringify(a));
import { createMover, rewrite } from "./tools/migrate/rewrite.ts";

const files = [
  "base/gen/gfx.js",
  "base/qc/progs.dat",
  "server/game_server.ts",
  "server/room_config.ts",
  "src/core/draw/render_port.ts",
  "src/render/glquake.ts",
  "tests/a_test.js",
  "tools/formats/wad.js",
];
const move = (from, to) => ({ from, to, reason: "" });
const mover = createMover(files, [
  move("base/gen/gfx.js", "content/base/gen/gfx.js"),
  move("base/qc/progs.dat", "content/base/qc/progs.dat"),
  move("server/game_server.ts", "apps/room-server/game_server.ts"),
  move("server/room_config.ts", "src/platform/deno/room_config.ts"),
  move("src/core/draw/render_port.ts", "src/platform/ports/render_port.ts"),
]);
const source = (path, ...lines) =>
  rewrite(path, lines.join("\\n"), "source", mover).text.split("\\n");

// a moved file's import of a file that stays
assertEquals(
  source("base/gen/gfx.js", 'import "../../tools/formats/wad.js";'),
  ['import "../../../tools/formats/wad.js";'],
);
// augmentations, type imports, JSDoc and bare paths
const port = "../platform/ports/render_port.ts";
assertEquals(
  source(
    "src/render/glquake.ts",
    'declare module "../core/draw/render_port.ts" {}',
    'type T = import("../core/draw/render_port.ts").T;',
    '/** @type {import("../core/draw/render_port.ts").T} */',
    "// see src/core/draw/render_port.ts.",
  ),
  [
    'declare module "' + port + '" {}',
    'type T = import("' + port + '").T;',
    '/** @type {import("' + port + '").T} */',
    "// see src/platform/ports/render_port.ts.",
  ],
);
// folders, the repository root, and strings that name nothing tracked
assertEquals(
  source(
    "server/game_server.ts",
    'new URL("../base", import.meta.url);',
    'new URL("../", import.meta.url);',
    'new URL("./game_server.ts", import.meta.url);',
    'check("../escape", "./cert.pem", "..", "maps/start.bsp");',
  ),
  [
    'new URL("../../content/base", import.meta.url);',
    'new URL("../../", import.meta.url);',
    'new URL("./game_server.ts", import.meta.url);',
    'check("../escape", "./cert.pem", "..", "maps/start.bsp");',
  ],
);
// config: untracked files and patterns under a folder that splits
assertEquals(
  rewrite(
    ".gitignore",
    "web/dist/\\nserver/cert.pem\\nbase/** -text\\n",
    "config",
    mover,
  ).text,
  "apps/web/dist/\\napps/room-server/cert.pem\\ncontent/base/** -text\\n",
);
`;

Deno.test("codemod rewrites specifiers, path strings and config", async () => {
  const cmd = new Deno.Command("deno", {
    args: [
      "eval",
      "--allow-read",
      "--allow-env",
      "--no-check",
      "--quiet",
      CHECK,
    ],
    stdout: "piped",
    stderr: "piped",
  });
  const done = await cmd.output();
  const err = new TextDecoder().decode(done.stderr);
  const out = new TextDecoder().decode(done.stdout);
  assertEqual(done.code, 0, err === "" ? out : err);
});
