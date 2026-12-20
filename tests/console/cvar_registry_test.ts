// cvar_registry.ts: the values a server, a URL parameter or r_bench puts over
// the player's.

import { assertEquals } from "@std/assert";
import { Cvar } from "../../src/console/cvar_registry.ts";
import {
  cvarHoldsTemporary,
  cvarRegisterVariable,
  cvarReset,
  cvarRestoreServerChanges,
  cvarRestoreTemporary,
  cvarSet,
  cvarSetTemporary,
  cvarSetTransient,
  cvarWriteVariables,
} from "../../src/console/cvar.ts";
import { storageRegisterSettings } from "../../src/platform/ports/storage_port.ts";
import { SERVER_OK, URL_SAFE } from "../../src/platform/trust.ts";
import { resetConsole } from "../support/console.ts";

// A test on a reset console whose settings go to `stored`, which it returns
function consoleTest(
  name: string,
  fn: (stored: Map<string, string>) => void,
): void {
  Deno.test(name, () => {
    resetConsole();
    const stored = new Map<string, string>();
    storageRegisterSettings({
      get: (key) => stored.get(key) ?? null,
      set: (key, value) => void stored.set(key, value),
      remove: (key) => void stored.delete(key),
      keys: () => [...stored.keys()],
    });
    try {
      fn(stored);
    } finally {
      storageRegisterSettings(null);
      resetConsole();
    }
  });
}

function skyfog(): Cvar {
  const cvar = new Cvar("r_skyfog", "0.5", true, false, SERVER_OK);
  cvarRegisterVariable(cvar);
  return cvar;
}

consoleTest(
  "a disconnect during r_bench ends the temporary value and keeps the player's",
  () => {
    const cvar = skyfog();
    cvarSet("r_skyfog", "0.7", { fromServer: false });
    cvarSet("r_skyfog", "0.2", { fromServer: true });
    cvarSetTemporary("r_skyfog", "0");
    assertEquals(cvarHoldsTemporary("r_skyfog"), true);

    cvarRestoreServerChanges();
    assertEquals(cvar.string, "0.7");
    assertEquals(cvarHoldsTemporary("r_skyfog"), false);

    // r_bench's own restore finds nothing to put back
    cvarRestoreTemporary("r_skyfog");
    assertEquals(cvar.string, "0.7");
    assertEquals(cvarWriteVariables(), 'r_skyfog "0.7"\n');
  },
);

function stacked(): Cvar {
  const cvar = new Cvar("r_x", "1", true, false, SERVER_OK | URL_SAFE);
  cvarRegisterVariable(cvar);
  return cvar;
}

consoleTest(
  "a URL value, then a server's: neither is saved, and each comes back in turn",
  (stored) => {
    const cvar = stacked();
    cvarSet("r_x", "5", { fromServer: false, source: "config.cfg" });
    const saved = [...stored.entries()];
    cvarSetTransient("r_x", "9");
    assertEquals(cvar.string, "9");
    assertEquals(cvar.source, "url");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');

    cvarSet("r_x", "3", { fromServer: true });
    assertEquals(cvar.string, "3");
    assertEquals(cvar.source, "stuffcmd");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');

    cvarRestoreServerChanges();
    assertEquals(cvar.string, "9");
    assertEquals(cvar.source, "url");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');

    // the player's own write ends the URL's value
    cvarSet("r_x", "7", { fromServer: false });
    assertEquals(cvarWriteVariables(), 'r_x "7"\n');
    cvarRestoreServerChanges();
    assertEquals(cvar.string, "7");
    assertEquals(saved.length, 1);
    assertEquals(stored.get([...stored.keys()][0]), "7");
  },
);

consoleTest(
  "a server's value, then r_bench's: the player's is saved and each comes back in turn",
  (stored) => {
    const cvar = stacked();
    cvarSet("r_x", "5", { fromServer: false });
    cvarSet("r_x", "3", { fromServer: true });
    cvarSetTemporary("r_x", "0");
    assertEquals(cvar.string, "0");
    assertEquals(cvarHoldsTemporary("r_x"), true);
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');

    cvarRestoreTemporary("r_x");
    assertEquals(cvar.string, "3");
    assertEquals(cvarHoldsTemporary("r_x"), false);
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');

    cvarRestoreServerChanges();
    assertEquals(cvar.string, "5");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');
    assertEquals([...stored.values()], ["5"]);
  },
);

consoleTest(
  "a temporary value is never saved, and any other write ends it",
  (stored) => {
    const cvar = stacked();
    cvarSet("r_x", "5", { fromServer: false });
    cvarSetTemporary("r_x", "0");
    cvarSetTemporary("r_x", "2"); // the value to put back stays the player's
    assertEquals(cvar.string, "2");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');
    assertEquals([...stored.values()], ["5"]);

    cvarSet("r_x", "6", { fromServer: false });
    assertEquals(cvarHoldsTemporary("r_x"), false);
    assertEquals(cvarWriteVariables(), 'r_x "6"\n');
    cvarRestoreTemporary("r_x");
    assertEquals(cvar.string, "6");

    // a server's write ends it too, and the player's value is what it replaced
    cvarSetTemporary("r_x", "0");
    cvarSet("r_x", "4", { fromServer: true });
    assertEquals(cvarHoldsTemporary("r_x"), false);
    assertEquals(cvarWriteVariables(), 'r_x "6"\n');
    cvarRestoreServerChanges();
    assertEquals(cvar.string, "6");

    // so does a change to the cvar's default
    cvarSetTemporary("r_x", "0");
    cvarReset("r_x", { fromServer: false });
    assertEquals(cvarHoldsTemporary("r_x"), false);
    assertEquals(cvar.string, "1");
    assertEquals(cvarWriteVariables(), 'r_x "1"\n');
  },
);

consoleTest(
  "a temporary value over a URL's: the player's is saved, and restoring puts the URL's back",
  () => {
    const cvar = stacked();
    cvarSet("r_x", "5", { fromServer: false });
    cvarSetTransient("r_x", "9");
    cvarSetTemporary("r_x", "0");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');
    cvarRestoreTemporary("r_x");
    assertEquals(cvar.string, "9");
    assertEquals(cvar.source, "url");
    assertEquals(cvarWriteVariables(), 'r_x "5"\n');
  },
);
