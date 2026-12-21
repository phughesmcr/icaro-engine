// Origin: Icaro
// What every realm that runs the engine wires, with a server or without.
// wire/server.ts adds the server, wire/page.ts a page's stand-in for it. This
// module imports nothing from server/.

import { modLoaders } from "../sim/model/load.ts";
import { hostCmdInstall, hostServerCmds } from "../host/commands/deps.ts";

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
  comGameDirListed,
  comGameDirPakFile,
  comSetUserFiles,
  comSetUserPaks,
} from "../fs/game_files.ts";
import { localServer, localServerForward } from "../host/local_server.ts";

import { netDefaults, netInstall, type NetPort } from "../net/framing.ts";
import { netQuietConnect } from "../net/dial.ts";
import { comSetHostError } from "../net/sizebuf.ts";
import { netState } from "../net/globals.ts";
import {
  netFreeQSocket,
  netNewQSocket,
  netSecretRefused,
} from "../net/socket_pool.ts";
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
import {
  storageInstall,
  userdataDefaults,
  type UserdataDriver,
  userdataInstall,
} from "../platform/ports/userdata_port.ts";
import { hostConfigKey, hostGameDirs, hostShutdown } from "../host/startup.ts";
import { hostError, hostShutdownServer } from "../host/abort.ts";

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
 * What the VM and the client call up into the host. sizebuf.ts can't import
 * host/abort.ts, so szGetSpace reaches hostError through its own hook.
 */
export function wireHostCalls(): void {
  // Not a call, but every root that runs the engine needs it too
  defaultModelCache.setLoaders(modLoaders);
  comSetHostError(hostError);
  wireWorldCalls();
  bspExternalInstall({ server: localServerName });
  hostCmdInstall({ hostShutdown, hostShutdownServer });
}

/**
 * Fills the engine's ports, with the client's members and this realm's server
 * state (null on a page).
 */
export function wireHostPorts(
  client: ClientPorts,
  local: Pick<typeof netState, "sv" | "svs" | "holdsPlace">,
): void {
  netState.sv = local.sv;
  netState.svs = local.svs;
  netState.holdsPlace = local.holdsPlace;
  netState.forwardToLocalServer = localServerForward;
  netState.localServerActive = () => localServer().active;
  netInstall({
    conPrintf,
    conDPrintf,
    newQSocket: netNewQSocket,
    secretRefused: netSecretRefused,
    freeQSocket: netFreeQSocket,
    quietConnect: netQuietConnect,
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
    invalidateSave: (slot) => hostServerCmds.invalidateSave(slot),
  });
  userdataInstall(client.userdata);
  hostHiddenInstall({
    conPrintf: consolePrintf,
    msgWriteByte,
    msgWriteString,
    svs: local.svs,
    svcPrint: hostHiddenDefaults.svcPrint,
    dynresResetTiming: client.hostHidden.dynresResetTiming,
    dynresState: client.hostHidden.dynresState,
    dynresSteps: client.hostHidden.dynresSteps,
  });
  audioInstall({
    ...client.audio,
    gameDirPakFile: comGameDirPakFile,
    gameDirHasLoose: comGameDirHasLoose,
    gameDirListed: comGameDirListed,
  });
  audioDriverInstall(client.music);
}
