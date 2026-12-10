// src/app/dev/{cvars,commands,files}.ts: the read-only inspection tools, on
// Icaro's base and synthetic data. The search path can't be unmounted, so one
// test mounts the base, and cvars and commands use names of their own.

import { assert, assertJson } from "../../support/assert.js";
import { TD_MountBase } from "../../support/test_data.js";
import * as commands from "../../../src/app/dev/commands.ts";
import * as cvars from "../../../src/app/dev/cvars.ts";
import * as files from "../../../src/app/dev/files.ts";
import {
  Cbuf_AddServerText,
  Cbuf_AddText,
  Cbuf_Execute,
  Cbuf_Init,
  Cbuf_IsEmpty,
  Cmd_AddCommand,
  Cmd_ExecuteString,
  Cmd_Init,
  src_command,
} from "../../../src/core/console/cmd.ts";
import {
  Cvar_Create,
  Cvar_RegisterVariable,
  Cvar_RestoreServerChanges,
  Cvar_Set,
  Cvar_SetTransient,
} from "../../../src/core/console/cvar.ts";
import { Cvar_StorageKey } from "../../../src/core/console/cvar_registry.ts";
import {
  COM_AddGameDirectory,
  COM_AddPack,
  COM_AddVirtualFile,
  COM_FileExists,
  COM_GetLooseFileBasePaths,
  COM_LoadFile,
  COM_LoadPackFile,
  COM_Mounts,
  COM_SetLooseFileBasePaths,
} from "../../../src/core/pak/pak.ts";
import { com_args_state } from "../../../src/core/common/com_args_state.ts";
import { CLIENT_OK, SERVER_OK, URL_SAFE } from "../../../src/platform/trust.ts";

/** A dev result must reach a session unchanged (it crosses as JSON) */
function resultJson(result) {
  assertJson(JSON.parse(JSON.stringify(result)), result, "not plain JSON");
  return result;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

Deno.test("dev cvars: default and trust flags match the registration", () => {
  Cvar_RegisterVariable({
    name: "devtest_a",
    string: "1",
    archive: false,
    flags: SERVER_OK | URL_SAFE,
  });
  Cvar_RegisterVariable({ name: "devtest_b", string: "x" });
  Cvar_Set("devtest_a", "2");
  assert(Cvar_Create("devtest_set", "5") !== null, "not created");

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

const source = (name) => cvars.get(name).source;

/** Runs the command buffer dry */
function drain() {
  while (!Cbuf_IsEmpty()) Cbuf_Execute();
}

Deno.test("dev cvars: source is code, a saved setting or a URL", () => {
  const key = Cvar_StorageKey(null, "devsrc_saved");
  try {
    localStorage.setItem(key, "7");
    Cvar_RegisterVariable({
      name: "devsrc_saved",
      string: "1",
      archive: true,
    });
    Cvar_RegisterVariable({ name: "devsrc_url", string: "1", flags: URL_SAFE });
    assertJson(source("devsrc_saved"), "stored", "saved setting");
    assertJson(source("devsrc_url"), "code", "registered");

    Cvar_SetTransient("devsrc_url", "2");
    assertJson(source("devsrc_url"), "url", "URL");

    // the engine's, the game's, QuakeC's cvar_set, the menu's
    Cvar_Set("devsrc_url", "3");
    assertJson(source("devsrc_url"), "code", "a call");
  } finally {
    localStorage.removeItem(key);
  }
});

Deno.test("dev cvars: source is the console for every cvar command", () => {
  Cbuf_Init();
  Cmd_Init();
  Cvar_RegisterVariable({ name: "devsrc_cmd", string: "0" });
  Cvar_RegisterVariable({ name: "devsrc_arch", string: "0", archive: true });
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
      Cvar_Set("devsrc_cmd", "0");
      Cbuf_AddText(command + "\n");
      drain();
      assertJson(source("devsrc_cmd"), "console", command);
    }

    Cvar_Set("devsrc_arch", "1");
    Cbuf_AddText("resetcfg\n");
    drain();
    assertJson(source("devsrc_arch"), "console", "resetcfg");

    // a set by code while another command runs, as a map's QuakeC does
    Cmd_AddCommand("devsrc_code", () => Cvar_Set("devsrc_cmd", "5"));
    Cbuf_AddText("devsrc_code\n");
    drain();
    assertJson(source("devsrc_cmd"), "code", "code under a command");
  } finally {
    // resetall and resetcfg save the archived cvars they reset
    localStorage.removeItem(Cvar_StorageKey(null, "devsrc_arch"));
  }
});

Deno.test("dev cvars: source is the file exec read the command from", () => {
  Cbuf_Init();
  Cmd_Init();
  for (const name of ["a", "b", "c", "d", "e"]) {
    Cvar_RegisterVariable({ name: "devsrc_file_" + name, string: "0" });
  }
  const add = (name, text) =>
    COM_AddVirtualFile(name, new TextEncoder().encode(text));
  // no newline at the end; an alias, a nested exec and a command after it
  add(
    "devsrc_outer.cfg",
    "devsrc_file_a 1; devsrc_file_b 1\n" +
      'alias devsrc_al "devsrc_file_c 1"\ndevsrc_al\n' +
      "exec devsrc_inner.cfg\ndevsrc_file_e 1",
  );
  add("devsrc_inner.cfg", "devsrc_file_d 1");

  Cbuf_AddText("exec DevSrc_Outer.cfg\ndevsrc_file_after 1\n");
  Cvar_RegisterVariable({ name: "devsrc_file_after", string: "0" });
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
  Cbuf_Init();
  Cmd_Init();
  Cvar_RegisterVariable({ name: "devsrc_argv", string: "0" });
  COM_AddVirtualFile(
    "devsrc_rc.cfg",
    new TextEncoder().encode("stuffcmds\n"),
  );
  const { com_argc, com_argv } = com_args_state;
  try {
    com_args_state.com_argv = ["quake", "+devsrc_argv", "1"];
    com_args_state.com_argc = 3;
    Cbuf_AddText("exec devsrc_rc.cfg\n");
    drain();
    assertJson(cvars.get("devsrc_argv").value, "1", "set");
    assertJson(source("devsrc_argv"), "console", "not the file's");
  } finally {
    com_args_state.com_argc = com_argc;
    com_args_state.com_argv = com_argv;
  }
});

Deno.test("dev cvars: a server's source lasts until its value does", () => {
  Cbuf_Init();
  Cmd_Init();
  Cvar_RegisterVariable({
    name: "devsrc_server",
    string: "0",
    flags: SERVER_OK,
  });
  try {
    Cbuf_AddText("devsrc_server 1\n");
    drain();
    // two commands on one line are both the server's
    Cbuf_AddServerText("devsrc_server 2; devsrc_server 3\n");
    drain();
    assertJson(cvars.get("devsrc_server").value, "3", "set");
    assertJson(source("devsrc_server"), "stuffcmd", "server");
    Cbuf_AddServerText("toggle devsrc_server\n");
    drain();
    assertJson(source("devsrc_server"), "stuffcmd", "server's command");
  } finally {
    Cvar_RestoreServerChanges();
  }
  assertJson(cvars.get("devsrc_server").value, "1", "restored");
  assertJson(source("devsrc_server"), "console", "restored source");
});

Deno.test("dev commands: commands and aliases with their trust flags", () => {
  Cbuf_Init();
  Cmd_Init();
  Cmd_AddCommand("devtest_cmd", () => {}, SERVER_OK | CLIENT_OK);
  Cmd_AddCommand("devtest_plain", () => {});
  Cmd_ExecuteString("alias devtest_alias echo hi", src_command);

  assertJson(resultJson(commands.get("DevTest_Cmd")), {
    name: "DevTest_Cmd",
    command: { name: "devtest_cmd", trust: ["SERVER_OK", "CLIENT_OK"] },
    alias: null,
    serverMayRun: true,
  }, "command");

  const alias = resultJson(commands.get("devtest_alias"));
  assertJson(alias.command, null, "no command");
  assertJson(alias.alias.trust, [], "alias trust");
  assert(alias.alias.value.startsWith("echo hi"), "alias value");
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
  const loosePaths = COM_GetLooseFileBasePaths();
  const dir = await Deno.makeTempDir({ prefix: "icaro-dev-inspect-" });
  try {
    await Deno.mkdir(dir + "/mod");
    await Deno.mkdir(dir + "/id1");
    const progs = new TextEncoder().encode("a mod's loose progs.dat");
    const cfg = new TextEncoder().encode("echo loose\n");
    await Deno.writeFile(dir + "/mod/progs.dat", progs);
    await Deno.writeFile(dir + "/id1/quake.rc", cfg);
    const loose = [dir + "/mod/", dir + "/id1/"];
    COM_SetLooseFileBasePaths(loose);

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
    const bytes = new Uint8Array(COM_LoadFile("progs.dat"));
    assertJson(found.places[0].size, bytes.length, "pak size");
    assertJson(found.places[0].sha256, await sha256(bytes), "pak hash");
    assert(!COM_Mounts().loaded.has("progs.dat"), "find loaded a file");

    // a loose quake.rc, preloaded as configs are, behind the base pak's
    COM_AddVirtualFile("quake.rc", cfg);
    const config = resultJson(await files.find("quake.rc"));
    assertJson(
      config.places.map((p) => p.kind),
      ["pak", "loaded", "loose"],
      "kinds",
    );
    assertJson(config.places[2].where, loose[1] + "quake.rc", "disk copy");
    assertJson(config.winner, 0, "the pak wins");
    assert(COM_FileExists("quake.rc") > 0, "the engine reads the pak's");

    // only loose: the engine doesn't find it until something loads it
    await Deno.writeFile(dir + "/mod/devtest.txt", cfg);
    const unloaded = resultJson(await files.find("devtest.txt"));
    assertJson(unloaded.winner, null, "nothing found yet");
    assertJson(unloaded.places.map((p) => p.kind), ["loose"], "kinds");
    assertJson(COM_FileExists("devtest.txt"), -1, "still not loaded");
    COM_AddVirtualFile("devtest.txt", cfg);
    const loaded = await files.find("devtest.txt");
    assertJson(loaded.winner, 0, "loaded wins");
    assertJson(loaded.places[0].kind, "loaded", "kind");

    assertJson((await files.find("devtest.none")).places, [], "absent");

    // a pak added later is searched first
    const later = Dev_SyntheticPak("quake.rc", cfg);
    COM_AddPack(later);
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
    // Spiked COM_FindFile); the last test here, as the mount stays
    await Deno.mkdir(dir + "/game");
    await Deno.writeFile(
      dir + "/game/pak0.pak",
      Dev_SyntheticPakBytes("devgame.txt", cfg),
    );
    await Deno.writeFile(dir + "/game/devgame.txt", progs);
    assertJson(await COM_AddGameDirectory(dir + "/game"), 1, "game mounted");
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
    COM_SetLooseFileBasePaths(loosePaths);
    await Deno.remove(dir, { recursive: true });
  }
});

/** A pak named later.pak holding one file */
function Dev_SyntheticPak(name, data) {
  return COM_LoadPackFile(
    "later.pak",
    Dev_SyntheticPakBytes(name, data).buffer,
  );
}

/** The bytes of a pak holding one file */
function Dev_SyntheticPakBytes(name, data) {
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
