// Isolated ConsoleSystem dependency-injection tests.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import { ca_connected } from "../../src/host/client_port.ts";
import { createKeyState } from "../../src/console/keys/key_state.ts";
import {
  createKeyTables,
  keyLineString,
} from "../../src/console/keys/tables.ts";
import { ConsoleSystem } from "../../src/console/console_system.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { USER_FILE_PREFIX } from "../../src/console/console_host.ts";

function writeEditLine(lines, state, text) {
  const row = lines[state.editLine];
  row[0] = 93; // ']'
  for (let i = 0; i < text.length; i++) {
    row[1 + i] = text.charCodeAt(i);
  }
  row[1 + text.length] = 0;
  state.keyLinePos = 1 + text.length;
}

Deno.test("ConsoleSystem: injected adapters wire storage, exec, stuffcmds, clientHost, gameClient, keys, and file listing", () => {
  const settings = new Map([["quake_cvar_mod1/iso_saved", "7"]]);
  const downloads = [];
  const clientCalls = [];
  const msg = new SizeBuf();
  msg.alloc(256);

  const keyState = createKeyState();
  const keyTables = createKeyTables();
  keyTables.keybindings[119] = "+forward";

  const sys = new ConsoleSystem({
    cvarStorage: {
      hasSettings: () => true,
      getSetting: (k) => settings.get(k) ?? null,
      setSetting: (k, v) => {
        settings.set(k, v);
        return true;
      },
      gameDirs: () => ["mod1"],
    },
    loadFileAsString: (path) => path === "test.cfg" ? "iso_saved 42\n" : null,
    getClientHost: () => ({
      cls: { state: ca_connected, demoplayback: false, message: msg },
    }),
    comArgs: {
      comArgc: 3,
      comArgv: ["quake", "+echo", "from_cli"],
    },
    keyState,
    keyLines: keyTables.keyLines,
    keyBindings: keyTables.keybindings,
    getGameClient: () => ({
      menuMain: () => clientCalls.push("menuMain"),
      endLoadingPlaque: () => clientCalls.push("endLoadingPlaque"),
      updateScreen: () => clientCalls.push("updateScreen"),
    }),
    listFiles: (dir, ext) =>
      dir === "maps" && ext === "bsp" ? ["e1m1", "e1m2"] : [],
    setSetting: (k, v) => {
      settings.set(k, v);
      return true;
    },
  });

  sys.con.init({
    cls: { state: ca_connected, signon: 0 },
    downloadTextFile: (name, text) => downloads.push({ name, text }),
  });
  sys.cmds.init();

  const savedVar = new Cvar("iso_saved", "1", true);
  sys.cvars.registerVariable(savedVar);
  assertEqual(
    savedVar.string,
    "7",
    "loaded archived cvar from injected storage",
  );
  assertEqual(savedVar.source, "stored", "source marked stored");

  sys.cmds.cbuf.addText("exec test.cfg\n");
  sys.cmds.cbufExecute();
  assertEqual(savedVar.string, "42", "exec ran script from loadFileAsString");
  assertEqual(
    settings.get("quake_cvar_mod1/iso_saved"),
    "42",
    "archived cvar persisted via injected cvarStorage",
  );

  sys.cmds.cbuf.addText("stuffcmds\n");
  sys.cmds.cbufExecute();
  assertEqual(
    sys.con.buffer.dumpText(sys.con.state).includes("from_cli"),
    true,
    "stuffcmds ran injected comArgs",
  );

  sys.cmds.executeString("cmd status");
  assertEqual(
    msg.cursize > 0,
    true,
    "forwardToServer wrote to injected clientHost",
  );

  writeEditLine(keyTables.keyLines, keyState, "map e1");
  sys.con.tabComplete();
  assertEqual(
    keyLineString(keyTables.keyLines[keyState.editLine], 1),
    "map e1m",
    "tabComplete queried injected listFiles",
  );

  sys.con.dump();
  assertEqual(
    settings.has(`${USER_FILE_PREFIX}condump.txt`),
    true,
    "condump wrote via injected setSetting",
  );
  assertEqual(downloads.length, 1, "downloadTextFile called");
  assertEqual(
    clientCalls.includes("updateScreen"),
    true,
    "updateScreen called on injected gameClient",
  );
});
