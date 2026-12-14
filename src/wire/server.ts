// Origin: Icaro
// The server wiring that every root with a server shares
// (docs/design/stage-2-wiring.md, "Composition roots"). Each app's compose.ts
// calls it and adds its own drivers; tools/bench and tools/room call it
// directly.

import { modLoaders } from "../sim/model/load.ts";
import { pfChangeyaw, pfSpawnFallback } from "../server/builtins/pr_cmds.ts";
import { svParseEffectKey } from "../server/builtins/particles.ts";
import { hostCmdInstall } from "../server/host_cmd.ts";
import { monsterMoveInstall } from "../server/monster_move.ts";
import { playerInstall } from "../server/player.ts";
import {
  svDropClient,
  svMainInstall,
  svReserveSignonSpace,
} from "../server/sv_main.ts";
import { svUnlinkEdict } from "../server/world.ts";
import { edictInstall } from "../vm/edict.ts";
import { progsInstall } from "../vm/progs.ts";
import { defaultModelCache } from "../sim/model/known.ts";
import { svDebugServerHooks } from "../server/sv_main.ts";
import { rSetDebugServerHooks } from "../platform/ports/scene_bind.ts";
import { cbufAddText, cmdAddCommand } from "../console/cmd.ts";
import { conPrintf as consolePrintf } from "../console/console.ts";
import { cvarSet, cvarWriteVariables } from "../console/cvar.ts";
import {
  keyDestMenu,
  keyGetDest,
  keyWriteBindings,
} from "../console/keys/keys.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  comAddVirtualFile,
  comGameDirHasLoose,
  comGameDirPakFile,
  comSetUserFiles,
  comSetUserPaks,
} from "../fs/game_files.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { localServer } from "../host/local_server.ts";
import { serverContext } from "../host/services.ts";
import { netDefaults, netInstall, type NetPort } from "../net/framing.ts";
import {
  netLobbyVerifyError,
  netQuietConnect,
  netSetTransportUnreachable,
  netWebSocketFallbackAvailable,
} from "../net/net_main.ts";
import { comSetHostError, szClear, szWrite } from "../net/sizebuf.ts";
import { netFreeQSocket, netNewQSocket } from "../net/socket_pool.ts";
import {
  audioDefaults,
  type AudioDriver,
  audioDriverInstall,
  audioInstall,
  type AudioSoundPort,
} from "../platform/ports/audio_port.ts";
import {
  hostHiddenDefaults,
  type HostHiddenDynres,
  hostHiddenInstall,
} from "../platform/ports/host_hidden_port.ts";
import { msgWriteByte, msgWriteString } from "../net/msg_io.ts";
import { svs } from "../host/server_defs.ts";
import {
  storageInstall,
  userdataDefaults,
  type UserdataDriver,
  userdataInstall,
} from "../platform/ports/userdata_port.ts";
import {
  hostClearMemory,
  hostConfigKey,
  hostError,
  hostGameDirs,
  hostShutdown,
  hostShutdownServer,
} from "../server/host_frame.ts";

/** The port members and drivers only a realm with a client provides. */
export type ClientPorts =
  & Pick<
    NetPort,
    | "clearReturnOnError"
    | "connectionError"
    | "openMainMenu"
    | "giveUpReconnect"
  >
  & {
    userdata: UserdataDriver;
    hostHidden: HostHiddenDynres;
    audio: AudioSoundPort;
    /** null without a music driver */
    music: AudioDriver | null;
  };

/** For a realm with no client: every client member keeps its default. */
export const noClientPorts: ClientPorts = {
  clearReturnOnError: netDefaults.clearReturnOnError,
  connectionError: netDefaults.connectionError,
  openMainMenu: netDefaults.openMainMenu,
  giveUpReconnect: netDefaults.giveUpReconnect,
  userdata: userdataDefaults,
  hostHidden: hostHiddenDefaults,
  audio: audioDefaults,
  music: null,
};

/**
 * What the VM and server modules call up into the host and the builtins.
 * sizebuf.ts can't import host_frame.ts, so szGetSpace reaches hostError
 * through its own hook. wireServerPorts calls this; tests that run server code
 * without the ports call it too.
 */
export function wireServerCalls(): void {
  comSetHostError(hostError);
  progsInstall({ hostError });
  edictInstall({
    svUnlinkEdict,
    svReserveSignonSpace,
    pfSpawnFallback,
    svParseEffectKey,
  });
  svMainInstall({ hostClearMemory });
  hostCmdInstall({ hostShutdown, hostShutdownServer });
  playerInstall({ svDropClient });
  monsterMoveInstall({ pfChangeyaw });
}

/**
 * Fills the engine's ports that a realm with a server uses. Every root's
 * compose.ts calls it once, with the client's members.
 */
export function wireServerPorts(client: ClientPorts): void {
  // Not ports, but every root that runs the engine needs them too
  defaultModelCache.setLoaders(modLoaders);
  rSetDebugServerHooks(svDebugServerHooks);
  wireServerCalls();
  netInstall({
    conPrintf,
    conDPrintf,
    szClear,
    szWrite,
    newQSocket: netNewQSocket,
    freeQSocket: netFreeQSocket,
    quietConnect: netQuietConnect,
    lobbyVerifyError: netLobbyVerifyError,
    setTransportUnreachable: netSetTransportUnreachable,
    webSocketFallbackAvailable: netWebSocketFallbackAvailable,
    clcDisconnect: netDefaults.clcDisconnect,
    cvarSet,
    getServer: localServer,
    setKeyDestMenu: keyDestMenu,
    clearReturnOnError: client.clearReturnOnError,
    connectionError: client.connectionError,
    openMainMenu: client.openMainMenu,
    giveUpReconnect: client.giveUpReconnect,
  });
  storageInstall({
    comAddVirtualFile,
    comSetUserFiles,
    comSetUserPaks,
    conPrintf: consolePrintf,
    cbufAddText,
    cmdAddCommand,
    getKeyDest: keyGetDest,
    keyWriteBindings,
    cvarWriteVariables,
    configKey: hostConfigKey,
    gameDirs: hostGameDirs,
  });
  userdataInstall(client.userdata);
  hostHiddenInstall({
    conPrintf: consolePrintf,
    msgWriteByte,
    msgWriteString,
    svs,
    svcPrint: hostHiddenDefaults.svcPrint,
    dynresResetTiming: client.hostHidden.dynresResetTiming,
    dynresState: client.hostHidden.dynresState,
    dynresSteps: client.hostHidden.dynresSteps,
  });
  audioInstall({
    ...client.audio,
    gameDirPakFile: comGameDirPakFile,
    gameDirHasLoose: comGameDirHasLoose,
  });
  audioDriverInstall(client.music);
}

/**
 * The whole wiring of a root that sets a server up without hostInit (the room
 * server, tools/bench, tools/room): the ports, and the game module, which
 * hostInit would otherwise give it.
 */
export function wireServer(game: GameModule): void {
  wireServerPorts(noClientPorts);
  serverContext.game = game;
}
