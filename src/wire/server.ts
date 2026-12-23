// Origin: Icaro
// The server wiring that every root with a server shares. Each app's compose.ts
// calls it and adds its own drivers; tools/bench and tools/room call it
// directly.

import {
  pfChangeyaw,
  pfSpawnFallback,
} from "../server/builtins/server_builtins.ts";
import { svParseEffectKey } from "../server/builtins/particles.ts";
import { hostExpectSignon } from "../host/commands/connect_commands.ts";
import { hostServerCmdsInstall } from "../host/commands/deps.ts";
import {
  svActive,
  svColorF,
  svKickF,
  svNameF,
  svPauseF,
  svPingF,
  svRateF,
  svSetpauseF,
  svStatusF,
} from "../server/commands/client.ts";
import {
  svFlyF,
  svGodF,
  svKillF,
  svNoclipF,
  svNotargetF,
  svSetPosF,
} from "../server/commands/cheats.ts";
import { svSay, svTellF } from "../server/commands/chat.ts";
import {
  svChangelevelF,
  svMapName,
  svMapSpawn,
  svReconnect,
  svRestartF,
} from "../server/commands/level.ts";
import {
  svAutoloading,
  svInvalidateSave,
  svLoadSave,
  svSavegameF,
} from "../server/commands/save.ts";
import { svViewthingFrame } from "../server/commands/viewthing.ts";
import { hostState } from "../host/host_state.ts";
import { serverCmdInstall } from "../server/commands/deps.ts";
import { monsterMoveInstall } from "../server/monster_move.ts";
import { playerInstall } from "../server/player.ts";
import { svDropClient } from "../server/client_drop.ts";
import { svServerinfoF } from "../server/serverinfo.ts";
import { svMainInstall } from "../server/server_init.ts";
import { svHoldsPlace } from "../server/signon.ts";
import { svReserveSignonSpace } from "../server/signon_buffer.ts";
import { svUnlinkEdict } from "../sim/world_link.ts";
import { edictInstall } from "../vm/edict.ts";
import { progsInstall, svQcvm } from "../vm/progs.ts";

import {
  localServerCommand,
  localServerInstall,
} from "../host/local_server.ts";
import { localClient } from "../host/local_player.ts";
import { ca_dedicated, clientHostState } from "../host/client_port.ts";

import { localClientInstall, sv, svs } from "../server/state.ts";

import { hostClearMemory } from "../host/startup.ts";
import { hostError } from "../host/abort.ts";
import { hostServerState } from "../host/server_port.ts";
import {
  svAllocClients,
  svHostInit,
  svShutdownServer,
  svToShutdown,
} from "../server/host.ts";
import {
  svAddGameCommands,
  svInitCommands,
} from "../server/commands/register.ts";

import type { GameModule, HostGame } from "../game-api/game_module.ts";
import { type ClientPorts, wireHostCalls, wireHostPorts } from "./host.ts";

// The tools and tests that wire a server take the client ports from here too
export { type ClientPorts, noClientPorts } from "./host.ts";

/** The game a realm with a server started: its whole module. */
function serverModule(game: HostGame): GameModule {
  if (!("commands" in game)) {
    throw new Error(game.manifest.name + " has no server half");
  }
  return game as GameModule;
}

/**
 * What the VM and server modules call up into the host and the builtins.
 * sizebuf.ts can't import host/abort.ts, so szGetSpace reaches hostError
 * through its own hook. wireServerPorts calls this; tests that run server code
 * without the ports call it too.
 */
export function wireServerCalls(): void {
  wireHostCalls();
  progsInstall({ hostError });
  svQcvm.edictTable = sv; // the server VM's edicts are the server's
  localServerInstall({ sv, svs });
  edictInstall({
    svUnlinkEdict,
    svReserveSignonSpace,
    pfSpawnFallback,
    svParseEffectKey,
    localServerCommand,
  });
  svMainInstall({
    hostClearMemory,
    dedicated: () => {
      const host = clientHostState.host;
      return host === null || host.cls.state === ca_dedicated;
    },
    hostExpectSignon,
  });
  hostServerState.server = {
    init: (game) => svHostInit(serverModule(game)),
    allocClients: svAllocClients,
    initCommands: svInitCommands,
    addGameCommands: (game) => svAddGameCommands(serverModule(game)),
    toShutdown: svToShutdown,
    shutdown: svShutdownServer,
  };
  hostServerCmdsInstall({
    active: svActive,
    status: svStatusF,
    name: svNameF,
    pause: svPauseF,
    setpause: svSetpauseF,
    rate: svRateF,
    color: svColorF,
    ping: svPingF,
    serverinfo: svServerinfoF,
    kick: svKickF,
    kill: svKillF,
    god: svGodF,
    notarget: svNotargetF,
    fly: svFlyF,
    noclip: svNoclipF,
    setpos: svSetPosF,
    say: svSay,
    tell: svTellF,
    mapName: svMapName,
    map: svMapSpawn,
    changelevel: svChangelevelF,
    restart: svRestartF,
    reconnect: svReconnect,
    autoloading: svAutoloading,
    invalidateSave: svInvalidateSave,
    savegame: svSavegameF,
    load: svLoadSave,
    viewthing: svViewthingFrame,
  });
  playerInstall({ svDropClient });
  localClientInstall(localClient);
  serverCmdInstall({
    setNoclipAnglehack: (on) => {
      hostState.noclipAnglehack = on;
    },
  });
  monsterMoveInstall({ pfChangeyaw });
}

/**
 * Fills the engine's ports for a realm that runs a server: the server Worker,
 * the room server and the headless tools. Their compose.ts calls it once.
 */
export function wireServerPorts(client: ClientPorts): void {
  wireServerCalls();
  wireHostPorts(client, { sv, svs, holdsPlace: svHoldsPlace });
}
