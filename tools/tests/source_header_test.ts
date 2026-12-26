// The `icaro-src/origin-header` and `icaro-src/see-cite` lint rules.

import { assertEquals } from "@std/assert";
import plugin from "../lint/source_header.ts";

/** The message of each report on source, linted as a file at filename. */
function reported(
  source: string,
  filename = repoPath("src/sim/sample.ts"),
): string[] {
  return Deno.lint.runPlugin(plugin, filename, source).map((d) => d.message);
}

/** The path of file, relative to the repository root. */
function repoPath(file: string): string {
  return decodeURIComponent(new URL("../../" + file, import.meta.url).pathname);
}

const ICARO = "// Origin: Icaro\n";

Deno.test("an Origin line in the first 15 lines passes", () => {
  assertEquals(reported(ICARO), []);
  assertEquals(
    reported("/**\n * Ported.\n *\n * Origin: WinQuake/sv_phys.c\n */\n"),
    [],
  );
  assertEquals(
    reported(
      "// Origin: Icaro; WinQuake/net_main.c; Ironwail Quake/host.c; " +
        "FTEQW engine/client/pr_csqc.c\n",
    ),
    [],
  );
});

Deno.test("a missing, late or malformed Origin line is reported", () => {
  assertEquals(reported("export const x = 1;\n"), ["No Origin line"]);
  assertEquals(reported("\n".repeat(15) + ICARO), [
    "The Origin line is on line 16",
  ]);
  assertEquals(reported("// Origin: sv_phys.c\n").length, 1);
  assertEquals(reported("// Origin: Ironwail\n").length, 1);
  assertEquals(reported("// Origin: ironwail Quake/host.c\n"), [
    "Origin: write Ironwail, not ironwail",
  ]);
});

Deno.test("only files under src/ need an Origin line", () => {
  assertEquals(reported("export {};\n", repoPath("tools/x.js")), []);
  assertEquals(reported("export {};\n", repoPath("tests/sim/x_test.ts")), []);
  assertEquals(reported("export {};\n", repoPath("apps/web/src/main.ts")), []);
});

Deno.test("an @see of a reference engine gives the path and the C name", () => {
  const see = (cite: string) => reported(`${ICARO}/** @see ${cite} */\n`);
  assertEquals(see("WinQuake/sv_phys.c SV_Physics_Toss"), []);
  assertEquals(see("QW/client/pmove.c PM_PlayerMove"), []);
  assertEquals(see("Ironwail Quake/cl_main.c CL_Init"), []);
  assertEquals(
    see("FTEQW engine/client/p_script.c part_type_t.stainonimpact"),
    [],
  );
  assertEquals(see("csqcRows in program.ts"), []);
  assertEquals(see("WinQuake/sv_phys.c"), [
    "@see WinQuake/sv_phys.c needs the C name after the path",
  ]);
  assertEquals(see("FTEQW"), [
    "@see FTEQW needs the source path, then the C name",
  ]);
  assertEquals(see("Ironwail Quake/gl_model.h"), [
    "@see Ironwail Quake/gl_model.h needs the C name after the path",
  ]);
  assertEquals(see("darkplaces sv_main.c SV_DropClient"), [
    "write DarkPlaces, not darkplaces",
  ]);
});
