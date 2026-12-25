// game_server.ts's own tick runs server_frame.ts's serverFrame: the order of
// a tick's steps, and a paused room's world standing still, as a listen
// server's does.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { comInitArgv } from "../../../src/console/args.ts";
import { locInit } from "../../../src/console/loc.ts";
import {
  cbufAddText,
  cbufInit,
  cmdAddCommand,
  cmdInit,
} from "../../../src/console/cmd.ts";
import { cvarRegisterVariable } from "../../../src/console/cvar.ts";
import { memoryInit } from "../../../src/console/flush_command.ts";
import {
  comAddVirtualFile,
  comEnsureFile,
} from "../../../src/fs/game_files.ts";
import { comFetchThen } from "../../../src/fs/late_files.ts";
import { hostInitCommands } from "../../../src/host/commands/register.ts";
import { icaroGame } from "../../../src/games/icaro/game.ts";
import { modInit, rInitTextures } from "../../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../../src/sim/model/known.ts";
import { campaign, horde, sv_cheats } from "../../../src/sim/rules_cvars.ts";
import { svInit } from "../../../src/server/server_init.ts";
import { svSpawnServer } from "../../../src/server/spawn.ts";
import { Client, sv, svs } from "../../../src/server/state.ts";
import { prInit } from "../../../src/vm/progs_init.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { netState } from "../../../src/net/globals.ts";
import { netDrivers, NetSocket } from "../../../src/net/socket.ts";
import { fakeNetDriver } from "../../../tests/support/fake_net_driver.ts";
import { TD_MountBase } from "../../../tests/support/test_data.ts";
import { required } from "../../../tests/support/required.ts";
import { serverState } from "../../../tests/support/server_state.ts";

const { Room_RunFrame } = await import("../game_server.ts");
await import("../../../tests/support/model_bind.ts");
await import("../../../tests/support/server_calls.ts");

Deno.test("a room tick's order, and a paused room's world", async () => {
  // the room's boot and frame logs
  const realLog = console.log;
  console.log = () => {};
  try {
    await roomTicks();
  } finally {
    console.log = realLog;
  }
});

/** A connected, unspawned client whose driver records sv.time at each use */
function recordingClient(events: string[]): Client {
  const at = (what: "read" | "send") =>
    events.push(what + " " + sv.time.toFixed(1));
  const sock = new NetSocket();
  sock.driver = netDrivers.length;
  sock.lastMessageTime = Infinity; // never timed out
  netDrivers.push(fakeNetDriver({
    initialized: false, // not asked for new connections
    qGetMessage: () => {
      at("read");
      return 0;
    },
    sendUnreliableMessage: () => {
      at("send");
      return 1;
    },
    canSendMessage: () => false,
    close: () => {},
  }));
  const client = svs.clients[0];
  client.active = true;
  client.netconnection = sock;
  client.edict = required(sv.edicts)[1];
  client.lastMessage = -1000; // due the keepalive nop
  return client;
}

async function roomTicks() {
  comInitArgv(["game_server_frame_test"]);
  serverState.game = icaroGame;
  memoryInit();
  cbufInit();
  cmdInit(icaroGame.manifest.defaultCfg);
  hostInitCommands(icaroGame);
  modSetLoadClientAssets(false);
  svs.maxclients = 2;
  svs.maxclientslimit = 2;
  svs.clients = [new Client(), new Client()];
  prInit(icaroGame.progs);
  modInit();
  rInitTextures();
  svInit(icaroGame);
  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);
  await TD_MountBase();
  locInit();
  const map = GD_BASE_MAPS.hub;
  assert(await comEnsureFile("maps/" + map + ".bsp"), "no " + map);
  // before the sv.active check: the command buffer and the net
  let ran = 0;
  let netAtCommand: number | null = null;
  cmdAddCommand("room_probe", () => {
    ran++;
    netAtCommand = netState.netTime;
  });
  cbufAddText("room_probe\n");
  netState.netTime = -1;
  assert(Room_RunFrame(undefined, 0.1) === false, "the frame failed");
  assertEqual(ran, 1, "no server: the command buffer");
  assert(netState.netTime >= 0, "no server: the net wasn't polled");
  assertEqual(netAtCommand, -1, "the command buffer runs before the net");

  // what a fetched file was for: one in memory, so no disk to wait for
  let found: boolean | null = null;
  comAddVirtualFile("late.file", new Uint8Array(1));
  comFetchThen("late.file", (there) => found = there);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assertEqual(found, null, "before the tick");
  Room_RunFrame(undefined, 0.1);
  assertEqual(found, true, "in the tick");

  svSpawnServer(map);

  const tick = () => {
    const before = sv.time;
    assert(Room_RunFrame(undefined, 0.1) === false, "the frame failed");
    return Math.round((sv.time - before) * 1000) / 1000;
  };
  assertEqual(tick(), 0.1, "a running room");
  sv.paused = true;
  assertEqual(tick(), 0, "a paused room");
  sv.paused = false;
  assertEqual(tick(), 0.1, "unpaused");

  // the command buffer runs before the tick
  cmdAddCommand("room_pause", () => sv.paused = true);
  cbufAddText("room_pause\n");
  assertEqual(tick(), 0, "a pause queued for this tick");
  sv.paused = false;

  // clients are read before the world moves, and sent to after
  const events: string[] = [];
  const client = recordingClient(events);
  const before = sv.time;
  tick();
  client.active = false;
  assertEqual(
    events.join(", "),
    "read " + before.toFixed(1) + ", send " + (before + 0.1).toFixed(1),
  );
}
