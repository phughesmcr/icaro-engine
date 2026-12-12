import { assertEqual } from "../../tests/support/assert.js";

// ts-morph reads process.env while its module loads. The suite does not grant
// that, so this test runs the check in a child deno that does.
const CHECK = `
import { assert } from "./tests/support/assert.js";
import { destinationMap, retarget, rewriteSource } from "./tools/migrate/codemod.ts";
import { committedMap } from "./tools/migrate/path_map.ts";

const rows = committedMap();
const dest = destinationMap(rows);
const old = "src/render/glquake.ts";
const spec = "../core/draw/render_port.ts";
const next = retarget(old, spec, dest);
assert(next !== null, "render_port specifier retargets");
const text = [
  'declare module "' + spec + '" {',
  "  interface X {}",
  "}",
  'import type { T } from "' + spec + '";',
  'const p = "src/core/draw/render_port.ts";',
  "",
].join("\\n");
const out = rewriteSource(old, text, rows);
assert(out.text.includes('declare module "' + next + '"'), out.text);
assert(out.text.includes('from "' + next + '"'), out.text);
assert(out.text.includes(spec) === false, out.text);
assert(out.specifiers >= 2, String(out.specifiers));
const port = dest.get("src/core/draw/render_port.ts");
assert(port !== undefined, "render_port row");
assert(out.text.includes('"' + port + '"'), out.text);
`;

Deno.test("codemod rewrites declare module augmentations", async () => {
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
