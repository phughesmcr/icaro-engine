// cvar_registry.ts: the values a server, a URL parameter or r_bench puts over
// the player's.

import { assertEquals } from "@std/assert";
import { ConsoleSystem } from "../../src/console/console_system.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { SERVER_OK } from "../../src/platform/trust.ts";

function skyfog(): { sys: ConsoleSystem; cvar: Cvar } {
  const sys = new ConsoleSystem({ printf: () => {}, dprintf: () => {} });
  const cvar = new Cvar("r_skyfog", "0.5", true, false, SERVER_OK);
  sys.cvars.registerVariable(cvar);
  return { sys, cvar };
}

Deno.test("a disconnect during r_bench ends the temporary value and keeps the player's", () => {
  const { sys, cvar } = skyfog();
  const cvars = sys.cvars;
  cvars.set("r_skyfog", "0.7", { fromServer: false });
  cvars.set("r_skyfog", "0.2", { fromServer: true });
  cvars.setTemporary("r_skyfog", "0");
  assertEquals(cvars.holdsTemporary("r_skyfog"), true);

  cvars.restoreServerChanges();
  assertEquals(cvar.string, "0.7");
  assertEquals(cvars.holdsTemporary("r_skyfog"), false);

  // r_bench's own restore finds nothing to put back
  cvars.restoreTemporary("r_skyfog");
  assertEquals(cvar.string, "0.7");
  assertEquals(cvars.writeVariables(), 'r_skyfog "0.7"\n');
});
