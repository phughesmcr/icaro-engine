// cvar_registry.ts: the values a server, a URL parameter or r_bench puts over
// the player's.

import { assertEquals } from "@std/assert";
import { ConsoleSystem } from "../../src/console/console_system.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { SERVER_OK, URL_SAFE } from "../../src/platform/trust.ts";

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

function stacked(): {
  sys: ConsoleSystem;
  cvar: Cvar;
  stored: Map<string, string>;
} {
  const stored = new Map<string, string>();
  const sys = new ConsoleSystem({
    printf: () => {},
    dprintf: () => {},
    cvarStorage: {
      hasSettings: () => true,
      getSetting: (key) => stored.get(key) ?? null,
      setSetting: (key, value) => (stored.set(key, value), true),
      gameDirs: () => [],
      base: () => "",
    },
  });
  const cvar = new Cvar("r_x", "1", true, false, SERVER_OK | URL_SAFE);
  sys.cvars.registerVariable(cvar);
  return { sys, cvar, stored };
}

Deno.test("a URL value, then a server's: neither is saved, and each comes back in turn", () => {
  const { sys, cvar, stored } = stacked();
  const cvars = sys.cvars;
  cvars.set("r_x", "5", { fromServer: false, source: "config.cfg" });
  const saved = [...stored.entries()];
  cvars.setTransient("r_x", "9");
  assertEquals(cvar.string, "9");
  assertEquals(cvar.source, "url");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');

  cvars.set("r_x", "3", { fromServer: true });
  assertEquals(cvar.string, "3");
  assertEquals(cvar.source, "stuffcmd");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');

  cvars.restoreServerChanges();
  assertEquals(cvar.string, "9");
  assertEquals(cvar.source, "url");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');

  // the player's own write ends the URL's value
  cvars.set("r_x", "7", { fromServer: false });
  assertEquals(cvars.writeVariables(), 'r_x "7"\n');
  cvars.restoreServerChanges();
  assertEquals(cvar.string, "7");
  assertEquals(saved.length, 1);
  assertEquals(stored.get([...stored.keys()][0]), "7");
});

Deno.test("a server's value, then r_bench's: the player's is saved and each comes back in turn", () => {
  const { sys, cvar, stored } = stacked();
  const cvars = sys.cvars;
  cvars.set("r_x", "5", { fromServer: false });
  cvars.set("r_x", "3", { fromServer: true });
  cvars.setTemporary("r_x", "0");
  assertEquals(cvar.string, "0");
  assertEquals(cvars.holdsTemporary("r_x"), true);
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');

  cvars.restoreTemporary("r_x");
  assertEquals(cvar.string, "3");
  assertEquals(cvars.holdsTemporary("r_x"), false);
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');

  cvars.restoreServerChanges();
  assertEquals(cvar.string, "5");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');
  assertEquals([...stored.values()], ["5"]);
});

Deno.test("a temporary value is never saved, and any other write ends it", () => {
  const { sys, cvar, stored } = stacked();
  const cvars = sys.cvars;
  cvars.set("r_x", "5", { fromServer: false });
  cvars.setTemporary("r_x", "0");
  cvars.setTemporary("r_x", "2"); // the value to put back stays the player's
  assertEquals(cvar.string, "2");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');
  assertEquals([...stored.values()], ["5"]);

  cvars.set("r_x", "6", { fromServer: false });
  assertEquals(cvars.holdsTemporary("r_x"), false);
  assertEquals(cvars.writeVariables(), 'r_x "6"\n');
  cvars.restoreTemporary("r_x");
  assertEquals(cvar.string, "6");

  // a server's write ends it too, and the player's value is what it replaced
  cvars.setTemporary("r_x", "0");
  cvars.set("r_x", "4", { fromServer: true });
  assertEquals(cvars.holdsTemporary("r_x"), false);
  assertEquals(cvars.writeVariables(), 'r_x "6"\n');
  cvars.restoreServerChanges();
  assertEquals(cvar.string, "6");

  // so does a change to the cvar's default
  cvars.setTemporary("r_x", "0");
  cvars.resetVariable("r_x", { fromServer: false });
  assertEquals(cvars.holdsTemporary("r_x"), false);
  assertEquals(cvar.string, "1");
  assertEquals(cvars.writeVariables(), 'r_x "1"\n');
});

Deno.test("a temporary value over a URL's: the player's is saved, and restoring puts the URL's back", () => {
  const { sys, cvar } = stacked();
  const cvars = sys.cvars;
  cvars.set("r_x", "5", { fromServer: false });
  cvars.setTransient("r_x", "9");
  cvars.setTemporary("r_x", "0");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');
  cvars.restoreTemporary("r_x");
  assertEquals(cvar.string, "9");
  assertEquals(cvar.source, "url");
  assertEquals(cvars.writeVariables(), 'r_x "5"\n');
});

Deno.test("reset clears every overlay", () => {
  const { sys, cvar } = stacked();
  const cvars = sys.cvars;
  cvars.set("r_x", "5", { fromServer: false });
  cvars.setTransient("r_x", "9");
  cvars.setTemporary("r_x", "0");
  cvars.reset();
  assertEquals(cvars.holdsTemporary("r_x"), false);
  assertEquals(cvars.writeVariables(), 'r_x "0"\n');
  cvars.restoreServerChanges();
  assertEquals(cvar.string, "0");
});
