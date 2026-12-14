// host/ and server/commands/level.ts: map and the level change. changelevel to a map that
// isn't there raises hostError before anything else, as QuakeSpasm and
// Ironwail's Host_Changelevel_f do. That test boots the whole engine and takes
// the print capture with it, so it stays last.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { TD_MountBase, TD_WithBasePak } from "../../support/test_data.ts";
import "../../support/host_commands_client.ts";
import { output } from "../../support/host_commands.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const { gameClientState } = await import("../../../src/host/game_client.ts");
const pr_edict = await import("../../../src/vm/edict.ts");
const server_init = await import("../../../src/server/server_init.ts");
const spawn = await import("../../../src/server/spawn.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const server = await import("../../../src/server/state.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const { headlessFrame, headlessInit, headlessMap } = await import(
  "../../../apps/headless/host.ts"
);
const { contentGame } = await import("../../../src/games/client_registry.ts");
const { cls } = await import("../../../src/client/session.ts");
const { ca_disconnected } = await import("../../../src/host/client_port.ts");
const { conSetPrintFunctions } = await import("../../../src/console/print.ts");
const { cbufAddText } = await import("../../../src/console/cmd.ts");
const { sv } = await import("../../../src/server/state.ts");
const { GD_BASE_MAPS } = await import(
  "../../../src/platform/deno/game_data.ts"
);
const { sprintf } = await import("../../../src/console/sprintf.ts");

Deno.test("map with no argument prints usage instead of starting a server (Ironwail)", () => {
  const oldState = client.cls.state;
  try {
    client.cls.state = client_host.ca_disconnected;
    assertEqual(
      output(() => cmd.cmdExecuteString("map", cmd_state.srcCommand)),
      "map <levelname>: start a new server\n",
      "usage",
    );
  } finally {
    client.cls.state = oldState;
  }
});

Deno.test("map with no argument on a dedicated server says what runs (Ironwail)", () => {
  const oldState = client.cls.state;
  const { active, name } = server.sv;
  try {
    client.cls.state = client_host.ca_dedicated;
    const said = () =>
      output(() => cmd.cmdExecuteString("map", cmd_state.srcCommand));
    server.sv.active = false;
    assertEqual(said(), "Server not active\n", "no server");
    server.sv.active = true;
    server.sv.name = "start";
    assertEqual(said(), "Current map: start\n", "the server's map");
  } finally {
    client.cls.state = oldState;
    Object.assign(server.sv, { active, name });
  }
});

Deno.test("a level change asks for the loading plaque while still signed on (sv_main.c SV_SendReconnect)", async () => {
  const old = { state: client.cls.state, signon: client.cls.signon };
  const oldClient = gameClientState.client;
  const plaques = [];
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated;
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      server_init.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    client.cls.state = client_host.ca_connected;
    client.cls.signon = 4;
    gameClientState.client = {
      beginLoadingPlaque: () => plaques.push(client.cls.signon),
    };
    output(() => spawn.svSpawnServer("start"));
    assertEqual(JSON.stringify(plaques), "[4]", "asked during the spawn");
  } finally {
    gameClientState.client = oldClient;
    client.cls.state = old.state;
    client.cls.signon = old.signon;
    server.sv.active = false;
  }
});

Deno.test("changelevel: a missing map ends the game with Host_Error", async () => {
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, { pak, menuPorts: null })
  );
  await headlessMap(GD_BASE_MAPS.hub);

  let output = "";
  conSetPrintFunctions(
    (fmt, ...args) => output += sprintf(fmt, ...args),
    () => {},
  );
  try {
    cbufAddText("changelevel nosuchmap\n");
    // The browser build looks for the file first, so the error takes frames
    for (let i = 0; i < 500 && sv.active; i++) {
      headlessFrame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 10; i++) headlessFrame();
  } finally {
    conSetPrintFunctions(null, null);
  }

  assert(sv.active === false, "server still running");
  assert(cls.state === ca_disconnected, "client still connected");
  assert(
    output.includes("Host_Error: cannot find map maps/nosuchmap.bsp"),
    "output: " + output,
  );
  assert(output.split("Fetching ").length === 2, "fetched once: " + output);

  // A new game starts normally afterwards
  await headlessMap(GD_BASE_MAPS.hub);
  assert(sv.active === true, "no new game");
});
