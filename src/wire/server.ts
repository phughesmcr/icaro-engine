// Origin: Icaro
// The server wiring that every root with a server shares
// (docs/design/stage-2-wiring.md, "Composition roots"). Each app's compose.ts
// calls it and adds its own drivers; tools/bench and tools/room call it
// directly.

import { modLoaders } from "../sim/model/load.ts";
import {
  pfChangeyaw,
  pfSpawnFallback,
} from "../server/builtins/server_builtins.ts";
import { svParseEffectKey } from "../server/builtins/particles.ts";
import {
  hostCmdInstall,
  hostServerCmdsInstall,
} from "../host/commands/deps.ts";
import {
  svActive,
  svColorF,
  svKickF,
  svNameF,
  svPauseF,
  svPingF,
  svRateF,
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
  svRestartF,
} from "../server/commands/level.ts";
import {
  svAutoloading,
  svInvalidateSave,
  svLoadSave,
  svSavegameF,
} from "../server/commands/save.ts";
import { hostViewthingFrame } from "../host/commands/model_viewer.ts";
import { hostState } from "../host/host_state.ts";
import { serverCmdInstall } from "../server/commands/deps.ts";
import { monsterMoveInstall } from "../server/monster_move.ts";
import { playerInstall } from "../server/player.ts";
import { serverFrameInstall } from "../server/server_frame.ts";
import { autosaveInstall, hostCheckAutosave } from "../server/autosave.ts";
import { svDropClient } from "../server/client_drop.ts";
import { svMainInstall } from "../server/server_init.ts";
import { svReserveSignonSpace } from "../server/signon_buffer.ts";
import { svUnlinkEdict } from "../sim/world.ts";
import { edictInstall } from "../vm/edict.ts";
import { progsInstall } from "../vm/progs.ts";
import { defaultModelCache } from "../sim/model/known.ts";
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
import {
  localServer,
  localServerCommand,
  localServerInstall,
} from "../host/local_server.ts";
import { localClient } from "../host/local_player.ts";
import { ca_dedicated, clientHostState } from "../host/client_port.ts";
import { netDefaults, netInstall, type NetPort } from "../net/framing.ts";
import { netLobbyVerifyError } from "../net/rooms.ts";
import {
  netQuietConnect,
  netSetTransportUnreachable,
  netWebSocketFallbackAvailable,
} from "../net/dial.ts";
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
import { msgWriteByte, msgWriteString } from "../net/msg_write.ts";
import { sv, svs } from "../server/state.ts";
import {
  storageInstall,
  userdataDefaults,
  type UserdataDriver,
  userdataInstall,
} from "../platform/ports/userdata_port.ts";
import {
  hostClearMemory,
  hostConfigKey,
  hostGameDirs,
  hostShutdown,
} from "../host/startup.ts";
import { hostError, hostShutdownServer } from "../host/abort.ts";
import { hostServerState } from "../host/server_port.ts";
import {
  svAllocClients,
  svHostInit,
  svShutdownServer,
} from "../server/host.ts";
import {
  svAddGameCommands,
  svInitCommands,
} from "../server/commands/register.ts";
import { bspExternalInstall } from "../sim/model/bsp_external.ts";
import { wireWorldCalls } from "./world.ts";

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

/** The local server's map name, whichever view is installed */
const localServerName = {
  get name(): string {
    return localServer().name;
  },
};

/**
 * What the VM and server modules call up into the host and the builtins.
 * sizebuf.ts can't import host/abort.ts, so szGetSpace reaches hostError
 * through its own hook. wireServerPorts calls this; tests that run server code
 * without the ports call it too.
 */
export function wireServerCalls(): void {
  comSetHostError(hostError);
  wireWorldCalls();
  progsInstall({ sv, svs, hostError });
  localServerInstall({ sv, svs });
  bspExternalInstall({ server: localServerName });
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
  });
  hostCmdInstall({ hostShutdown, hostShutdownServer });
  hostServerState.server = {
    init: svHostInit,
    allocClients: svAllocClients,
    initCommands: svInitCommands,
    addGameCommands: svAddGameCommands,
    active: svActive,
    shutdown: svShutdownServer,
  };
  hostServerCmdsInstall({
    active: svActive,
    status: svStatusF,
    name: svNameF,
    pause: svPauseF,
    rate: svRateF,
    color: svColorF,
    ping: svPingF,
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
    autoloading: svAutoloading,
    invalidateSave: svInvalidateSave,
    savegame: svSavegameF,
    load: svLoadSave,
    viewthing: hostViewthingFrame,
  });
  playerInstall({ svDropClient, localClient });
  serverFrameInstall({ localClient, checkAutosave: hostCheckAutosave });
  autosaveInstall({ localClient });
  serverCmdInstall({
    localClient,
    setNoclipAnglehack: (on) => {
      hostState.noclipAnglehack = on;
    },
  });
  monsterMoveInstall({ pfChangeyaw });
}

/**
 * Fills the engine's ports that a realm with a server uses. Every root's
 * compose.ts calls it once, with the client's members.
 */
export function wireServerPorts(client: ClientPorts): void {
  // Not ports, but every root that runs the engine needs them too
  defaultModelCache.setLoaders(modLoaders);
  wireServerCalls();
  netInstall({
    sv,
    svs,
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
