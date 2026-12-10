// Isolated ConsoleSystem dependency-injection tests.
import { assertEqual } from "../../support/assert.js";
import {
  key_console,
  key_game,
  key_message,
} from "../../../src/platform/ports/input_port.ts";
import { Storage_RegisterSettings } from "../../../src/platform/ports/storage_port.ts";
import { com_args_state } from "../../../src/core/common/com_args_state.ts";
import { SizeBuf } from "../../../src/core/common/sizebuf.ts";
import { ca_connected } from "../../../src/core/host/client_host.ts";
import { game_client_state } from "../../../src/core/game/game_client.ts";
import { createKeyState, key_state } from "../../../src/core/keys/key_state.ts";
import {
  createKeyTables,
  key_lines,
  Key_LineString,
} from "../../../src/core/keys/key_tables.ts";
import { ConsoleSystem } from "../../../src/core/console/console_system.ts";
import { cvar_t } from "../../../src/core/console/cvar_registry.ts";
import { USER_FILE_PREFIX } from "../../../src/core/console/console_host.ts";

function writeEditLine(lines, state, text) {
  const row = lines[state.edit_line];
  row[0] = 93; // ']'
  for (let i = 0; i < text.length; i++) {
    row[1 + i] = text.charCodeAt(i);
  }
  row[1 + text.length] = 0;
  state.key_linepos = 1 + text.length;
}

Deno.test("ConsoleSystem: isolated instance never reads or writes global storage_port", () => {
  let reads = 0;
  let writes = 0;
  const spyBackend = {
    get(_key) {
      reads++;
      return "999";
    },
    set(_key, _value) {
      writes++;
    },
    remove() {},
    keys() {
      return [];
    },
  };

  Storage_RegisterSettings(spyBackend);
  try {
    const sys = new ConsoleSystem();
    sys.con.init();
    sys.cmds.init();

    const archived = new cvar_t("iso_archived", "1", true);
    sys.cvars.registerVariable(archived);
    assertEqual(
      archived.string,
      "1",
      "archived cvar does not load from global storage_port",
    );
    assertEqual(archived.source, "code", "source remains code");

    sys.cvars.set("iso_archived", "2");
    assertEqual(archived.string, "2", "cvar updated in memory");

    sys.con.printf("hello isolated buffer\n");
    sys.con.dump();

    assertEqual(reads, 0, "global storage_port never read");
    assertEqual(writes, 0, "global storage_port never written");
    assertEqual(
      sys.con.buffer.dumpText(sys.con.state).includes(
        "ERROR: couldn't open file condump.txt.",
      ),
      true,
      "dump reports failure cleanly when setSetting is unconfigured",
    );
  } finally {
    Storage_RegisterSettings(null);
  }
});

Deno.test("ConsoleSystem: isolated instance never reads or writes global key_state, key_lines, com_args_state, or game_client_state", () => {
  const savedDest = key_state.key_dest;
  const savedTeam = key_state.team_message;
  const savedLinePos = key_state.key_linepos;
  const savedEditLine = key_state.edit_line;
  const savedRow = key_lines[savedEditLine].slice();
  const savedArgc = com_args_state.com_argc;
  const savedArgv = com_args_state.com_argv;
  const savedClient = game_client_state.client;

  let globalClientCalls = 0;
  try {
    key_state.key_dest = key_game;
    key_state.team_message = false;
    writeEditLine(key_lines, key_state, "global_prompt");
    com_args_state.com_argc = 3;
    com_args_state.com_argv = ["quake", "+echo", "global_arg"];
    game_client_state.client = {
      menuMain: () => globalClientCalls++,
      endLoadingPlaque: () => globalClientCalls++,
      updateScreen: () => globalClientCalls++,
    };

    const sys = new ConsoleSystem();
    sys.con.init({ cls: { state: ca_connected, signon: 0 } });
    sys.cmds.init();
    sys.cmds.addCommand("iso_alpha", () => {});

    // Toggle console, chat modes, tab complete, and stuffcmds on isolated system
    sys.con.toggleConsole();
    assertEqual(sys.con.keyState.key_dest, key_console, "isolated opened");
    assertEqual(key_state.key_dest, key_game, "global key_dest untouched");

    writeEditLine(sys.con.keyLines, sys.con.keyState, "iso_a");
    sys.con.tabComplete();
    assertEqual(
      Key_LineString(sys.con.keyLines[sys.con.keyState.edit_line], 1),
      "iso_alpha ",
      "isolated tabComplete mutated only isolated keyLines",
    );
    assertEqual(
      Key_LineString(key_lines[key_state.edit_line], 1),
      "global_prompt",
      "global key_lines untouched",
    );

    sys.con.toggleConsole();
    assertEqual(sys.con.keyState.key_dest, key_game, "isolated closed");

    sys.con.messageMode2();
    assertEqual(sys.con.keyState.key_dest, key_message, "isolated chat mode");
    assertEqual(sys.con.keyState.team_message, true, "isolated team chat");
    assertEqual(
      key_state.key_dest,
      key_game,
      "global key_dest still untouched",
    );
    assertEqual(key_state.team_message, false, "global team_message untouched");

    // stuffcmds reads injected comArgs (empty by default), not global com_args_state
    sys.cmds.executeString("stuffcmds");
    assertEqual(sys.cmds.cbuf.isEmpty(), true, "global com_args_state ignored");

    // printf while signon != SIGNONS does not touch global game_client_state
    sys.con.printf("signon message\n");
    assertEqual(globalClientCalls, 0, "global game_client_state untouched");
  } finally {
    key_state.key_dest = savedDest;
    key_state.team_message = savedTeam;
    key_state.key_linepos = savedLinePos;
    key_state.edit_line = savedEditLine;
    key_lines[savedEditLine].set(savedRow);
    com_args_state.com_argc = savedArgc;
    com_args_state.com_argv = savedArgv;
    game_client_state.client = savedClient;
  }
});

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
      com_argc: 3,
      com_argv: ["quake", "+echo", "from_cli"],
    },
    keyState,
    keyLines: keyTables.key_lines,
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

  const savedVar = new cvar_t("iso_saved", "1", true);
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

  writeEditLine(keyTables.key_lines, keyState, "map e1");
  sys.con.tabComplete();
  assertEqual(
    Key_LineString(keyTables.key_lines[keyState.edit_line], 1),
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
