import { assert, assertEqual } from "../support/assert.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { headlessInit } from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { cbufAddText, cbufExecute } from "../../src/console/cmd.ts";
import { conDebugPort } from "../../src/platform/ports/condebug_port.ts";
import { cvarFindVar } from "../../src/console/cvar.ts";
import { SAVE_STORAGE_PREFIX } from "../../src/platform/save_names.ts";
import {
  storageRemoveSetting,
  storageSetSetting,
} from "../../src/platform/ports/storage_port.ts";
import {
  localServer,
  setLocalServerLink,
} from "../../src/host/local_server.ts";

// A page's host with no server Worker: what a failed or stopped one leaves
await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, { pak, menuPorts: null })
);

/** Runs a console line, quietly; what it printed to the console. */
function run(line: string): string {
  let printed = "";
  const log = console.log;
  const sink = conDebugPort.sink;
  console.log = () => {};
  conDebugPort.sink = (text) => printed += text;
  try {
    cbufAddText(line + "\n");
    cbufExecute();
  } finally {
    conDebugPort.sink = sink;
    console.log = log;
  }
  return printed;
}

Deno.test("a page registers the server's cvars, with the game's sounds", () => {
  for (const name of ["sv_gravity", "sv_friction", "sv_autoload", "sv_aim"]) {
    assert(cvarFindVar(name) !== null, name);
  }
  assertEqual(cvarFindVar("sv_sound_land")!.string, "", "the base has none");
});

Deno.test("a page with no Worker reads as an idle single-player host", () => {
  assertEqual(localServer().active, false, "active");
  assertEqual(localServer().maxClients, 1, "maxClients");
  assertEqual(localServer().maxClientsLimit, 4, "maxClientsLimit");
});

Deno.test("with no local server, every command with a server half still runs", () => {
  // A save of another version reaches invalidateSave, a good one reaches load
  storageSetSetting(SAVE_STORAGE_PREFIX + "bad", "nonsense");
  storageSetSetting(
    SAVE_STORAGE_PREFIX + "good",
    "5\nc\n" + "0\n".repeat(16) + "1\ne1m1\n0\n",
  );
  const lines = [
    "status",
    "name tester",
    "pause",
    "say hi",
    "say_team hi",
    "tell tester hi",
    "color 1",
    "rate 2000",
    "kill",
    "god",
    "notarget",
    "fly",
    "noclip",
    "setpos 0 0 0",
    "ping",
    "kick tester",
    "give s 1",
    "map",
    "map start",
    "changelevel",
    "changelevel start",
    "restart",
    "reconnect",
    "save x",
    "load missing",
    "load good",
    "viewmodel progs/none.mdl",
    "viewframe 1",
    "viewnext",
    "viewprev",
    "enablecsqc",
    "disablecsqc",
    "edict 1",
    "edicts",
    "edictcount",
    "profile",
    "maxplayers 2",
  ];
  try {
    for (const line of lines) run(line);
    for (const line of ["sv_protocol", "floodprot", "floodprotmsg x"]) {
      assert(run(line).includes("no local server"), line);
    }
    for (const name of ["spawn", "begin", "prespawn"]) {
      assert(run(name).includes("not valid from the console"), name);
    }
    assert(run("viewnext").includes("No viewthing on map"), "viewnext");
    assert(run("save x").includes("Not playing a local game."), "save");
    assert(
      run("changelevel start").includes("Only the server may changelevel"),
      "changelevel",
    );
  } finally {
    storageRemoveSetting(SAVE_STORAGE_PREFIX + "bad");
    storageRemoveSetting(SAVE_STORAGE_PREFIX + "good");
  }
});

Deno.test("a page forwards the server's console commands to its Worker", () => {
  const sent: string[] = [];
  setLocalServerLink(null, {
    command: (text: string) => sent.push(text),
  } as never);
  try {
    run("sv_protocol 999");
    run("floodprot 4 1 1");
    run("floodprotmsg quiet");
  } finally {
    setLocalServerLink(null, null);
  }
  assertEqual(
    sent.join("|"),
    '"sv_protocol" "999"|"floodprot" "4" "1" "1"|"floodprotmsg" "quiet"',
    "sent",
  );
});
