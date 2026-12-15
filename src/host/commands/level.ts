// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c
// Page. map, changelevel and restart (the server's part is
// server/commands/level.ts).

import { key_game } from "../../platform/key_codes.ts";
import { conPrintf } from "../../console/print.ts";
import {
  cbufAddText,
  cmdArgc,
  cmdArgv,
  cmdExecuteString,
} from "../../console/cmd.ts";
import { ca_connected, clientHostState } from "../client_port.ts";
import { keyModalActive } from "../../console/keys/keys.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import { localServerForward, localServerLink } from "../local_server.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { gameClientState } from "../game_client.ts";
import { hostCmdDeps, hostServerCmds } from "./deps.ts";
import {
  hostDedicated,
  hostDemoPlayback,
  hostPageAutosave,
  hostSpawnInWorker,
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
} from "./local_view.ts";
import { hostClientMapName } from "./console_info.ts";

/**
 * @see WinQuake/host_cmd.c Host_Map_f
 * @see QuakeSpasm Quake/host_cmd.c Host_Map_f
 * @see Ironwail Quake/host_cmd.c Host_Map_f
 */
export function hostMapF(ctx: CmdExecutionContext) {
  // Ironwail: with no map name, say what is running instead of starting a
  // server for an empty name
  const clhost = clientHostState.host;
  if (cmdArgc() < 2) {
    if (hostDedicated()) {
      hostServerCmds.mapName();
    } else if (clhost!.cls.state === ca_connected) {
      conPrintf(
        "Current map: %s ( %s )\n",
        clhost!.cl.levelname,
        hostClientMapName(clhost!.cl),
      );
    } else {
      conPrintf("map <levelname>: start a new server\n");
    }

    return;
  }

  if (ctx.source !== srcCommand) {
    return;
  }

  let name = cmdArgv(1);
  // remove (any) trailing ".bsp" from mapname -- S.A. (QuakeSpasm/Ironwail)
  const bsp = name.indexOf(".bsp");
  if (bsp !== -1 && bsp + 4 === name.length) {
    name = name.substring(0, bsp);
  }

  // web-only: a client's local server is its Worker (a dedicated server
  // spawns here)
  if (hostDedicated() === false && localServerLink() === null) {
    conPrintf("map: no local server (its Worker isn't running)\n");
    scrEndLoadingPlaque(); // a menu began it
    return;
  }

  const filename = "maps/" + name + ".bsp";

  // If the map file isn't loaded yet, fetch it on demand
  if (comFindFile(filename) === null) {
    conPrintf("Fetching %s...\n", filename);
    comEnsureFile(filename).then((success) => {
      if (success) {
        // Re-issue the map command now that the file is cached
        cbufAddText("map " + name + "\n");
      } else {
        conPrintf("Couldn't find map: %s\n", name);
      }
    });
    return;
  }

  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const autosave = hostPageAutosave();
  if (autosave !== null) autosave.autosaveConsume(); // web-only: a new game replaces the autosave's game (autosave.ts)

  if (clhost !== null) clhost.clDisconnect();
  hostCmdDeps.hostShutdownServer(false);

  keyState.keyDest = key_game; // remove console or menu
  scrBeginLoadingPlaque();

  if (clhost !== null) {
    const cls = clhost.cls;
    cls.mapstring = "";
    for (let i = 0; i < cmdArgc(); i++) {
      cls.mapstring += cmdArgv(i) + " ";
    }

    cls.mapstring += "\n";
  }

  const link = localServerLink();
  if (link !== null && clhost !== null) {
    const cls = clhost.cls;
    cls.spawnparms = "";
    for (let i = 2; i < cmdArgc(); i++) {
      cls.spawnparms += cmdArgv(i) + " ";
    }
    hostSpawnInWorker(link, filename, null);
    return;
  }

  if (hostServerCmds.map(name) === false) return;

  if (hostDedicated() === false) {
    const cls = clhost!.cls;
    cls.spawnparms = "";

    for (let i = 2; i < cmdArgc(); i++) {
      cls.spawnparms += cmdArgv(i) + " ";
    }

    cmdExecuteString("connect local", srcCommand);
  }
}

/** svAutoLoad's prompt, on the game client's screen. */
function hostAskLoadLastSave(answer: (yes: boolean) => void): boolean {
  const client = gameClientState.client;
  if (client === null) return false;
  // the dead player's progs can queue restart again while we ask
  if (!keyModalActive()) client.modalMessage("Load last save? (y/n)", answer);
  return true;
}

/** @see WinQuake/host_cmd.c Host_Changelevel_f */
export function hostChangelevelF() {
  if (localServerForward()) return; // web-only: a server in a Worker
  hostServerCmds.changelevel(hostDemoPlayback(), hostAskLoadLastSave);
}

/**
 * Restarts the current server for a dead player
 * @see WinQuake/host_cmd.c Host_Restart_f
 */
export function hostRestartF(ctx: CmdExecutionContext) {
  const demoPlayback = hostDemoPlayback();
  if (demoPlayback === false && localServerForward()) return; // web-only
  if (demoPlayback) return;
  hostServerCmds.restart(ctx, hostAskLoadLastSave);
}
