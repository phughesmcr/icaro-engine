// apps/headless/dev/{cvars,commands,files}.ts: the read-only inspection tools, on
// Icaro's base and synthetic data. The search path can't be unmounted, so one
// test mounts the base, and cvars and commands use names of their own.

import {
  assert,
  assertExists,
  assertJson,
} from "../../../../tests/support/assert.ts";
import { TD_MountBase } from "../../../../tests/support/test_data.ts";
import * as commands from "../../dev/commands.ts";
import * as cvars from "../../dev/cvars.ts";
import * as files from "../../dev/files.ts";
import {
  cbufAddServerText,
  cbufAddText,
  cbufExecute,
  cbufInit,
  cbufIsEmpty,
  cmdAddCommand,
  cmdExecuteString,
  cmdInit,
} from "../../../../src/console/cmd.ts";
import { srcCommand } from "../../../../src/console/cmd_state.ts";
import {
  cvarCreate,
  cvarRegisterVariable,
  cvarRestoreServerChanges,
  cvarSet,
  cvarSetTransient,
} from "../../../../src/console/cvar.ts";
import { cvarStorageKey } from "../../../../src/console/cvar_registry.ts";
import {
  comAddGameDirectory,
  comAddPack,
  comAddVirtualFile,
  comFileExists,
  comGetLooseFileBasePaths,
  comLoadFile,
  comLoadPackFile,
  comMounts,
  comSetLooseFileBasePaths,
} from "../../../../src/fs/game_files.ts";
import type { Pack } from "../../../../src/fs/pak_format.ts";
import { comArgsState } from "../../../../src/console/args_state.ts";
import {
  CLIENT_OK,
  SERVER_OK,
  URL_SAFE,
} from "../../../../src/platform/trust.ts";

/** A dev result must reach a session unchanged (it crosses as JSON) */
function resultJson<T>(result: T): T {
  assertJson(JSON.parse(JSON.stringify(result)), result, "not plain JSON");
  return result;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

Deno.test("dev cvars: default and trust flags match the registration", () => {
  cvarRegisterVariable({
    name: "devtest_a",
    string: "1",
    value: 1,
    archive: false,
    flags: SERVER_OK | URL_SAFE,
  });
  cvarRegisterVariable({ name: "devtest_b", string: "x", value: 0 });
  cvarSet("devtest_a", "2");
  assert(cvarCreate("devtest_set", "5") !== null, "not created");

  assertJson(resultJson(cvars.get("devtest_a")), {
    name: "devtest_a",
    registered: true,
    value: "2",
    number: 2,
    default: "1",
    archive: false,
    server: false,
    userDefined: false,
    source: "code",
    trust: ["SERVER_OK", "URL_SAFE"],
  }, "devtest_a");

  const b = resultJson(cvars.get("devtest_b"));
  assertJson([b.archive, b.server, b.trust], [false, false, []], "devtest_b");

  const made = resultJson(cvars.get("devtest_set"));
  assertJson([made.registered, made.userDefined], [false, true], "set cvar");

  assertJson(
    resultJson(cvars.get("devtest_none")),
    { name: "devtest_none", registered: false },
    "absent",
  );
  assertJson(
    resultJson(cvars.find("devtest_*")).map((v) => v.name),
    ["devtest_a", "devtest_b", "devtest_set"],
    "pattern",
  );
  assertJson(cvars.find("devtest_?").length, 2, "one character");
  assertJson(cvars.find("devtest_").length, 0, "whole name");
});

const source = (name: string) => cvars.get(name).source;

/** Runs the command buffer dry */
function drain() {
  while (!cbufIsEmpty()) cbufExecute();
}

Deno.test("dev cvars: source is code, a saved setting or a URL", () => {
  const key = cvarStorageKey(null, "devsrc_saved");
  try {
    localStorage.setItem(key, "7");
    cvarRegisterVariable({
      name: "devsrc_saved",
      string: "1",
      value: 1,
      archive: true,
    });
    cvarRegisterVariable({
      name: "devsrc_url",
      string: "1",
      value: 1,
      flags: URL_SAFE,
    });
    assertJson(source("devsrc_saved"), "stored", "saved setting");
    assertJson(source("devsrc_url"), "code", "registered");

    cvarSetTransient("devsrc_url", "2");
    assertJson(source("devsrc_url"), "url", "URL");

    // the engine's, the game's, QuakeC's cvar_set, the menu's
    cvarSet("devsrc_url", "3");
    assertJson(source("devsrc_url"), "code", "a call");
  } finally {
    localStorage.removeItem(key);
  }
});

Deno.test("dev cvars: source is the console for every cvar command", () => {
  cbufInit();
  cmdInit();
  cvarRegisterVariable({ name: "devsrc_cmd", string: "0", value: 0 });
  cvarRegisterVariable({
    name: "devsrc_arch",
    string: "0",
    value: 0,
    archive: true,
  });
  try {
    for (
      const command of [
        "devsrc_cmd 1",
        "set devsrc_cmd 2",
        "seta devsrc_cmd 2",
        "toggle devsrc_cmd",
        "inc devsrc_cmd",
        "inc devsrc_cmd 2",
        "cycle devsrc_cmd 1 2",
        "cycleback devsrc_cmd 1 2",
        "reset devsrc_cmd",
        "resetall",
        "alias devsrc_a devsrc_cmd 4; devsrc_a",
      ]
    ) {
      cvarSet("devsrc_cmd", "0");
      cbufAddText(command + "\n");
      drain();
      assertJson(source("devsrc_cmd"), "console", command);
    }

    cvarSet("devsrc_arch", "1");
    cbufAddText("resetcfg\n");
    drain();
    assertJson(source("devsrc_arch"), "console", "resetcfg");

    // a set by code while another command runs, as a map's QuakeC does
    cmdAddCommand("devsrc_code", () => cvarSet("devsrc_cmd", "5"));
    cbufAddText("devsrc_code\n");
    drain();
    assertJson(source("devsrc_cmd"), "code", "code under a command");
  } finally {
    // resetall and resetcfg save the archived cvars they reset
    localStorage.removeItem(cvarStorageKey(null, "devsrc_arch"));
  }
});

Deno.test("dev cvars: source is the file exec read the command from", () => {
  cbufInit();
  cmdInit();
  for (const name of ["a", "b", "c", "d", "e"]) {
    cvarRegisterVariable({
      name: "devsrc_file_" + name,
      string: "0",
      value: 0,
    });
  }
  const add = (name: string, text: string) =>
    comAddVirtualFile(name, new TextEncoder().encode(text));
  // no newline at the end; an alias, a nested exec and a command after it
  add(
    "devsrc_outer.cfg",
    "devsrc_file_a 1; devsrc_file_b 1\n" +
      'alias devsrc_al "devsrc_file_c 1"\ndevsrc_al\n' +
      "exec devsrc_inner.cfg\ndevsrc_file_e 1",
  );
  add("devsrc_inner.cfg", "devsrc_file_d 1");

  cbufAddText("exec DevSrc_Outer.cfg\ndevsrc_file_after 1\n");
  cvarRegisterVariable({ name: "devsrc_file_after", string: "0", value: 0 });
  drain();

  assertJson(
    ["a", "b", "c", "d", "e", "after"].map((n) => source("devsrc_file_" + n)),
    [
      "devsrc_outer.cfg",
      "devsrc_outer.cfg",
      "devsrc_outer.cfg",
      "devsrc_inner.cfg",
      "devsrc_outer.cfg",
      "console",
    ],
    "sources",
  );
});

Deno.test("dev cvars: source is console for the command line's +cvar", () => {
  cbufInit();
  cmdInit();
  cvarRegisterVariable({ name: "devsrc_argv", string: "0", value: 0 });
  comAddVirtualFile(
    "devsrc_rc.cfg",
    new TextEncoder().encode("stuffcmds\n"),
  );
  const { comArgc, comArgv } = comArgsState;
  try {
    comArgsState.comArgv = ["quake", "+devsrc_argv", "1"];
    comArgsState.comArgc = 3;
    cbufAddText("exec devsrc_rc.cfg\n");
    drain();
    assertJson(cvars.get("devsrc_argv").value, "1", "set");
    assertJson(source("devsrc_argv"), "console", "not the file's");
  } finally {
    comArgsState.comArgc = comArgc;
    comArgsState.comArgv = comArgv;
  }
});

Deno.test("dev cvars: a server's source lasts until its value does", () => {
  cbufInit();
  cmdInit();
  cvarRegisterVariable({
    name: "devsrc_server",
    string: "0",
    value: 0,
    flags: SERVER_OK,
  });
  try {
    cbufAddText("devsrc_server 1\n");
    drain();
    // two commands on one line are both the server's
    cbufAddServerText("devsrc_server 2; devsrc_server 3\n");
    drain();
    assertJson(cvars.get("devsrc_server").value, "3", "set");
    assertJson(source("devsrc_server"), "stuffcmd", "server");
    cbufAddServerText("toggle devsrc_server\n");
    drain();
    assertJson(source("devsrc_server"), "stuffcmd", "server's command");
  } finally {
    cvarRestoreServerChanges();
  }
  assertJson(cvars.get("devsrc_server").value, "1", "restored");
  assertJson(source("devsrc_server"), "console", "restored source");
});

Deno.test("dev commands: commands and aliases with their trust flags", () => {
  cbufInit();
  cmdInit();
  cmdAddCommand("devtest_cmd", () => {}, SERVER_OK | CLIENT_OK);
  cmdAddCommand("devtest_plain", () => {});
  cmdExecuteString("alias devtest_alias echo hi", srcCommand);

  assertJson(resultJson(commands.get("DevTest_Cmd")), {
    name: "DevTest_Cmd",
    command: { name: "devtest_cmd", trust: ["SERVER_OK", "CLIENT_OK"] },
    alias: null,
    serverMayRun: true,
  }, "command");

  const alias = resultJson(commands.get("devtest_alias"));
  assertJson(alias.command, null, "no command");
  assertJson(alias.alias?.trust, [], "alias trust");
  assert(alias.alias?.value.startsWith("echo hi"), "alias value");
  assertJson(alias.serverMayRun, false, "a server never runs an alias");

  const found = resultJson(commands.find("devtest_*"));
  assertJson(
    found.commands.map((c) => [c.name, c.trust.length]),
    [["devtest_cmd", 2], ["devtest_plain", 0]],
    "commands",
  );
  assertJson(
    found.aliases.map((a) => a.name),
    ["devtest_alias"],
    "aliases",
  );
});

Deno.test("dev files: places, winner, size and hash, without writing", async () => {
  const base = await TD_MountBase();
  const loosePaths = comGetLooseFileBasePaths();
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-inspect-" });
  try {
    await Deno.mkdir(dir + "/mod");
    await Deno.mkdir(dir + "/id1");
    const progs = new TextEncoder().encode("a mod's loose progs.dat");
    const cfg = new TextEncoder().encode("echo loose\n");
    await Deno.writeFile(dir + "/mod/progs.dat", progs);
    await Deno.writeFile(dir + "/id1/quake.rc", cfg);
    const loose = [dir + "/mod/", dir + "/id1/"];
    comSetLooseFileBasePaths(loose);

    // a loose progs.dat the base pak's hides, never loaded
    const found = resultJson(await files.find("progs.dat"));
    assertJson(found.places.map((p) => p.kind), ["pak", "loose"], "kinds");
    assertJson(found.winner, 0, "the pak wins");
    const upper = await files.find("PROGS.DAT");
    assertJson(upper.places[0].sha256, found.places[0].sha256, "pak case");
    assertJson(found.places[0].where, base.filename, "pak named");
    assertJson(found.places[1].where, loose[0] + "progs.dat", "loose named");
    assertJson(found.places[1].size, progs.length, "loose size");
    assertJson(found.places[1].sha256, await sha256(progs), "loose hash");
    const packed = comLoadFile("progs.dat");
    assertExists(packed, "the pak's progs.dat");
    const bytes = new Uint8Array(packed);
    assertJson(found.places[0].size, bytes.length, "pak size");
    assertJson(found.places[0].sha256, await sha256(bytes), "pak hash");
    assert(!comMounts().loaded.has("progs.dat"), "find loaded a file");

    // a loose quake.rc, preloaded as configs are, behind the base pak's
    comAddVirtualFile("quake.rc", cfg);
    const config = resultJson(await files.find("quake.rc"));
    assertJson(
      config.places.map((p) => p.kind),
      ["pak", "loaded", "loose"],
      "kinds",
    );
    assertJson(config.places[2].where, loose[1] + "quake.rc", "disk copy");
    assertJson(config.winner, 0, "the pak wins");
    assert(comFileExists("quake.rc") > 0, "the engine reads the pak's");

    // only loose: the engine doesn't find it until something loads it
    await Deno.writeFile(dir + "/mod/devtest.txt", cfg);
    const unloaded = resultJson(await files.find("devtest.txt"));
    assertJson(unloaded.winner, null, "nothing found yet");
    assertJson(unloaded.places.map((p) => p.kind), ["loose"], "kinds");
    assertJson(comFileExists("devtest.txt"), -1, "still not loaded");
    comAddVirtualFile("devtest.txt", cfg);
    const loaded = await files.find("devtest.txt");
    assertJson(loaded.winner, 0, "loaded wins");
    assertJson(loaded.places[0].kind, "loaded", "kind");

    assertJson((await files.find("devtest.none")).places, [], "absent");

    // a pak added later is searched first
    const later = Dev_SyntheticPak("quake.rc", cfg);
    comAddPack(later);
    const two = await files.find("quake.rc");
    assertJson(
      two.places.slice(0, 2).map((
        p,
      ) => [p.where, p.sha256 === config.places[0].sha256]),
      [["later.pak", false], [base.filename, true]],
      "search order",
    );

    const path = resultJson(files.searchPath());
    assertJson(
      path.paks.map((p) => p.where),
      ["later.pak", base.filename],
      "paks",
    );
    assertJson(path.loose, loose, "loose paths");
    assert(path.loaded.includes("quake.rc"), "loaded names");

    // a game directory's loose file comes before its own pak (Quakespasm-
    // Spiked comFindFile); the last test here, as the mount stays
    await Deno.mkdir(dir + "/game");
    await Deno.writeFile(
      dir + "/game/pak0.pak",
      Dev_SyntheticPakBytes("devgame.txt", cfg),
    );
    await Deno.writeFile(dir + "/game/devgame.txt", progs);
    assertJson(await comAddGameDirectory(dir + "/game"), 1, "game mounted");
    const game = resultJson(await files.find("devgame.txt"));
    assertJson(
      game.places.map((p) => [p.kind, p.where]),
      [
        ["loose", dir + "/game/devgame.txt"],
        ["pak", dir + "/game/pak0.pak"],
      ],
      "the directory, then its pak",
    );
    assertJson(game.winner, 0, "the loose file wins");
    assertJson(
      game.places[0].path_id,
      game.places[1].path_id,
      "the directory's path_id",
    );
    assertJson(
      resultJson(files.searchPath()).order.slice(0, 2),
      [
        { where: dir + "/game/", path_id: game.places[0].path_id },
        { where: dir + "/game/pak0.pak", path_id: game.places[0].path_id },
      ],
      "the directory above its pak",
    );
  } finally {
    comSetLooseFileBasePaths(loosePaths);
    await Deno.remove(dir, { recursive: true });
  }
});

/** A pak named later.pak holding one file */
function Dev_SyntheticPak(name: string, data: Uint8Array): Pack {
  return comLoadPackFile(
    "later.pak",
    Dev_SyntheticPakBytes(name, data).buffer,
  );
}

/** The bytes of a pak holding one file */
function Dev_SyntheticPakBytes(
  name: string,
  data: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(12 + data.length + 64);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, 12 + data.length, true);
  view.setInt32(8, 64, true);
  bytes.set(data, 12);
  bytes.set(new TextEncoder().encode(name), 12 + data.length);
  view.setInt32(12 + data.length + 56, 12, true);
  view.setInt32(12 + data.length + 60, data.length, true);
  return bytes;
}
