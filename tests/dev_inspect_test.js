// src/app/dev/{cvars,commands,files}.ts: the read-only inspection tools, on
// Icaro's base and synthetic data. The search path can't be unmounted, so one
// test mounts the base, and cvars and commands use names of their own.

import { TD_MountBase } from "./test_data.js";
import * as commands from "../src/app/dev/commands.ts";
import * as cvars from "../src/app/dev/cvars.ts";
import * as files from "../src/app/dev/files.ts";
import {
  Cbuf_Init,
  Cmd_AddCommand,
  Cmd_ExecuteString,
  Cmd_Init,
  src_command,
} from "../src/core/cmd.ts";
import {
  Cvar_Create,
  Cvar_RegisterVariable,
  Cvar_Set,
} from "../src/core/cvar.ts";
import {
  COM_AddPack,
  COM_AddVirtualFile,
  COM_FileExists,
  COM_GetLooseFileBasePaths,
  COM_LoadFile,
  COM_LoadPackFile,
  COM_Mounts,
  COM_SetLooseFileBasePaths,
} from "../src/core/pak.ts";
import { CLIENT_OK, SERVER_OK, URL_SAFE } from "../src/platform/trust.ts";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEquals(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: ${a} !== ${e}`);
}

/** A dev result must reach a session unchanged (it crosses as JSON) */
function assertJson(result) {
  assertEquals(JSON.parse(JSON.stringify(result)), result, "not plain JSON");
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

  assertEquals(assertJson(cvars.get("devtest_a")), {
    name: "devtest_a",
    registered: true,
    value: "2",
    number: 2,
    default: "1",
    archive: false,
    server: false,
    userDefined: false,
    trust: ["SERVER_OK", "URL_SAFE"],
  }, "devtest_a");

  const b = assertJson(cvars.get("devtest_b"));
  assertEquals([b.archive, b.server, b.trust], [false, false, []], "devtest_b");

  const made = assertJson(cvars.get("devtest_set"));
  assertEquals([made.registered, made.userDefined], [false, true], "set cvar");

  assertEquals(
    assertJson(cvars.get("devtest_none")),
    { name: "devtest_none", registered: false },
    "absent",
  );
  assertEquals(
    assertJson(cvars.find("devtest_*")).map((v) => v.name),
    ["devtest_a", "devtest_b", "devtest_set"],
    "pattern",
  );
  assertEquals(cvars.find("devtest_?").length, 2, "one character");
  assertEquals(cvars.find("devtest_").length, 0, "whole name");
});

Deno.test("dev commands: commands and aliases with their trust flags", () => {
  Cbuf_Init();
  Cmd_Init();
  Cmd_AddCommand("devtest_cmd", () => {}, SERVER_OK | CLIENT_OK);
  Cmd_AddCommand("devtest_plain", () => {});
  Cmd_ExecuteString("alias devtest_alias echo hi", src_command);

  assertEquals(assertJson(commands.get("DevTest_Cmd")), {
    name: "DevTest_Cmd",
    command: { name: "devtest_cmd", trust: ["SERVER_OK", "CLIENT_OK"] },
    alias: null,
    serverMayRun: true,
  }, "command");

  const alias = assertJson(commands.get("devtest_alias"));
  assertEquals(alias.command, null, "no command");
  assertEquals(alias.alias.trust, [], "alias trust");
  assert(alias.alias.value.startsWith("echo hi"), "alias value");
  assertEquals(alias.serverMayRun, false, "a server never runs an alias");

  const found = assertJson(commands.find("devtest_*"));
  assertEquals(
    found.commands.map((c) => [c.name, c.trust.length]),
    [["devtest_cmd", 2], ["devtest_plain", 0]],
    "commands",
  );
  assertEquals(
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
    const found = assertJson(await files.find("progs.dat"));
    assertEquals(found.places.map((p) => p.kind), ["pak", "loose"], "kinds");
    assertEquals(found.winner, 0, "the pak wins");
    const upper = await files.find("PROGS.DAT");
    assertEquals(upper.places[0].sha256, found.places[0].sha256, "pak case");
    assertEquals(found.places[0].where, base.filename, "pak named");
    assertEquals(found.places[1].where, loose[0] + "progs.dat", "loose named");
    assertEquals(found.places[1].size, progs.length, "loose size");
    assertEquals(found.places[1].sha256, await sha256(progs), "loose hash");
    const bytes = new Uint8Array(COM_LoadFile("progs.dat"));
    assertEquals(found.places[0].size, bytes.length, "pak size");
    assertEquals(found.places[0].sha256, await sha256(bytes), "pak hash");
    assert(!COM_Mounts().loaded.has("progs.dat"), "find loaded a file");

    // a loose quake.rc, preloaded as configs are, behind the base pak's
    COM_AddVirtualFile("quake.rc", cfg);
    const config = assertJson(await files.find("quake.rc"));
    assertEquals(
      config.places.map((p) => p.kind),
      ["pak", "loaded", "loose"],
      "kinds",
    );
    assertEquals(config.places[2].where, loose[1] + "quake.rc", "disk copy");
    assertEquals(config.winner, 0, "the pak wins");
    assert(COM_FileExists("quake.rc") > 0, "the engine reads the pak's");

    // only loose: the engine doesn't find it until something loads it
    await Deno.writeFile(dir + "/mod/devtest.txt", cfg);
    const unloaded = assertJson(await files.find("devtest.txt"));
    assertEquals(unloaded.winner, null, "nothing found yet");
    assertEquals(unloaded.places.map((p) => p.kind), ["loose"], "kinds");
    assertEquals(COM_FileExists("devtest.txt"), -1, "still not loaded");
    COM_AddVirtualFile("devtest.txt", cfg);
    const loaded = await files.find("devtest.txt");
    assertEquals(loaded.winner, 0, "loaded wins");
    assertEquals(loaded.places[0].kind, "loaded", "kind");

    assertEquals((await files.find("devtest.none")).places, [], "absent");

    // a pak added later is searched first
    const later = Dev_SyntheticPak("quake.rc", cfg);
    COM_AddPack(later);
    const two = await files.find("quake.rc");
    assertEquals(
      two.places.slice(0, 2).map((
        p,
      ) => [p.where, p.sha256 === config.places[0].sha256]),
      [["later.pak", false], [base.filename, true]],
      "search order",
    );

    const path = assertJson(files.searchPath());
    assertEquals(
      path.paks.map((p) => p.where),
      ["later.pak", base.filename],
      "paks",
    );
    assertEquals(path.loose, loose, "loose paths");
    assert(path.loaded.includes("quake.rc"), "loaded names");
  } finally {
    COM_SetLooseFileBasePaths(loosePaths);
    await Deno.remove(dir, { recursive: true });
  }
});

/** A pak named later.pak holding one file */
function Dev_SyntheticPak(name, data) {
  const bytes = new Uint8Array(12 + data.length + 64);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, 12 + data.length, true);
  view.setInt32(8, 64, true);
  bytes.set(data, 12);
  bytes.set(new TextEncoder().encode(name), 12 + data.length);
  view.setInt32(12 + data.length + 56, 12, true);
  view.setInt32(12 + data.length + 60, data.length, true);
  return COM_LoadPackFile("later.pak", bytes.buffer);
}
