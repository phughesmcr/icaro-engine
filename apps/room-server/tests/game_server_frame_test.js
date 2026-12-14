// game_server.ts's own tick runs server_frame.ts's serverFrame, so a paused
// room's world stands still, as a listen server's does.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { comInitArgv } from "../../../src/console/args.ts";
import { locInit } from "../../../src/console/loc.ts";
import { cbufInit, cmdInit } from "../../../src/console/cmd.ts";
import { cvarRegisterVariable } from "../../../src/console/cvar.ts";
import { memoryInit } from "../../../src/console/flush_command.ts";
import { comEnsureFile } from "../../../src/fs/game_files.ts";
import { hostInitCommands } from "../../../src/host/commands/register.ts";
import { icaroGame } from "../../../src/games/icaro/game.ts";
import { modInit, rInitTextures } from "../../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../../src/sim/model/known.ts";
import { campaign, horde, sv_cheats } from "../../../src/sim/rules_cvars.ts";
import { svInit } from "../../../src/server/server_init.ts";
import { svSpawnServer } from "../../../src/server/spawn.ts";
import { Client, sv, svs } from "../../../src/server/state.ts";
import { prInit } from "../../../src/vm/edict.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_MountBase } from "../../../tests/support/test_data.ts";
import { serverState } from "../../../tests/support/server_state.ts";

const { Room_RunFrame } = await import("../game_server.ts");
await import("../../../tests/support/model_bind.ts");
await import("../../../tests/support/server_calls.ts");

Deno.test("a paused room's world stands still", async () => {
  // the room's boot and frame logs
  const realLog = console.log;
  console.log = () => {};
  try {
    await pausedRoom();
  } finally {
    console.log = realLog;
  }
});

async function pausedRoom() {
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
}
