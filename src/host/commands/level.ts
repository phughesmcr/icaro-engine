// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c
// Both realms. map, changelevel and restart: the page halves (host*) and the
// server's (sv*).

import { key_game } from "../../platform/key_codes.ts";
import { conPrintf } from "../../console/print.ts";
import { progsDeps } from "../../vm/progs.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import {
  cbufAddText,
  cbufExecute,
  cmdArgc,
  cmdArgv,
  cmdExecuteString,
} from "../../console/cmd.ts";
import { svSaveSpawnparms } from "../../server/client_drop.ts";
import { svSpawnServer } from "../../server/spawn.ts";
import { sv, svs } from "../../server/state.ts";
import { ca_connected, clientHostState } from "../client_port.ts";
import { keyModalActive } from "../../console/keys/keys.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import { localClient } from "../local_player.ts";
import { localServerForward, localServerLink } from "../local_server.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { gameClientState } from "../game_client.ts";
import { type AskLoadLastSave, hostCmdDeps, hostServerCmds } from "./deps.ts";
import {
  hostDedicated,
  hostDemoPlayback,
  hostPageAutosave,
  hostSpawnInWorker,
  scrBeginLoadingPlaque,
} from "./local_view.ts";
import { hostClientMapName } from "./console_info.ts";

// Ironwail host_cmd.c (registered in sv_main.c there): whether restarting a
// level loads the last save. 0 never, 1 asks, 2 when the player is dead,
// 3 or more always.
export const sv_autoload = new Cvar("sv_autoload", "2", true);

/** `map` with no name on a dedicated server. */
export function svMapName(): void {
  if (sv.active) {
    conPrintf("Current map: %s\n", sv.name);
  } else {
    conPrintf("Server not active\n");
  }
}

/** `map`'s spawn: false if the server didn't start. */
export function svMapSpawn(name: string): boolean {
  svs.serverflags = 0; // haven't completed an episode yet

  svSpawnServer(name);

  return sv.active;
}

/** @see WinQuake/host_cmd.c Host_Map_f */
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

// Web-only: the level whose map the last changelevel failed to fetch, for the
// command it queues to raise the error
let changelevelMissing: string | null = null;

// Web-only: how a changelevel fetches a map this thread lacks
let changelevelFetch: (filename: string) => Promise<boolean> = comEnsureFile;

/**
 * Web-only: replaces how changelevel fetches a missing map (null: this
 * thread's comEnsureFile). A server in a Worker also has the page fetch it,
 * whose client loads the map from its own files when it reconnects.
 */
export function hostSetChangelevelFetch(
  fetch: ((filename: string) => Promise<boolean>) | null,
): void {
  changelevelFetch = fetch !== null ? fetch : comEnsureFile;
}

/**
 * Loads sv.lastsave. False if the load failed: its svSpawnServer is what
 * clears sv.autoloading.
 */
function svLoadLastSave(): boolean {
  sv.autoloading = true;
  conPrintf("Autoloading...\n");
  cbufAddText('load "' + sv.lastsave + '"\n');
  cbufExecute();

  if (sv.autoloading === true) {
    sv.autoloading = false;
    conPrintf("Autoload failed!\n");
    return false;
  }

  return true;
}

/**
 * Ironwail host_cmd.c Host_AutoLoad. True if the caller (restart, or
 * changelevel to the same map) has nothing left to do. command is the
 * caller's command line: deviation, scrModalMessage can't block here, so
 * with sv_autoload 1 the game runs on behind the prompt, and "no" clears
 * lastsave and queues the command again.
 * @see Ironwail Quake/host_cmd.c Host_AutoLoad
 */
function svAutoLoad(command: string, ask: AskLoadLastSave): boolean {
  if (
    sv_autoload.value === 0 || sv.lastsave === "" || svs.maxclients !== 1 ||
    localClient().intermission !== 0
  ) return false;

  if (sv_autoload.value < 2) {
    // with no screen to ask on, yes, as C's dedicated SCR_ModalMessage
    const spawncount = svs.spawncount;
    const asked = ask(function (yes) {
      // a game that has moved on meanwhile is left alone
      if (sv.active === false || svs.spawncount !== spawncount) return;
      if (yes === true && svLoadLastSave()) return;
      sv.lastsave = "";
      cbufAddText(command + "\n");
    });
    if (asked === true) return true;
  } else if (sv_autoload.value < 3) {
    const player = svs.clients[0].edict;
    if (player !== null && player.v.health > 0) return false;
  }

  return svLoadLastSave();
}

/** @see WinQuake/host_cmd.c Host_Changelevel_f */
export function svChangelevelF(
  demoPlayback: boolean,
  ask: AskLoadLastSave,
) {
  if (cmdArgc() !== 2) {
    conPrintf("changelevel <levelname> : continue game on a new level\n");
    return;
  }

  if (!sv.active || demoPlayback) {
    conPrintf("Only the server may changelevel\n");
    return;
  }

  const level = cmdArgv(1);
  const filename = "maps/" + level + ".bsp";
  const missing = changelevelMissing === level;
  changelevelMissing = null;

  // If the map file isn't loaded yet, fetch it on demand
  if (comFindFile(filename) === null) {
    // QuakeSpasm/Ironwail (host_cmd.c Host_Changelevel_f): a map that isn't
    // there is a Host_Error, raised before anything else; WinQuake has no
    // check. Deviation: only a failed fetch shows it's missing, so the server
    // runs on until then, and the fetch queues the command again. hostError
    // must come from a command, where the frame catches what it throws.
    if (missing === true) {
      progsDeps.hostError("cannot find map %s", filename);
    }

    const from = sv.name;
    conPrintf("Fetching %s...\n", filename);
    const done = (success: boolean) => {
      if (success === false) {
        // A game that has ended or moved on meanwhile is left alone
        if (sv.active === false || sv.name !== from) {
          conPrintf("Couldn't find map: %s\n", level);
          return;
        }

        changelevelMissing = level;
      }

      cbufAddText("changelevel " + level + "\n");
    };
    changelevelFetch(filename).then(done, () => done(false));
    return;
  }

  // Ironwail: a change to the current map is a restart
  if (
    sv.name === level &&
    svAutoLoad("changelevel " + level, ask)
  ) return;

  svSaveSpawnparms();
  svSpawnServer(level);
  // Note: svSpawnServer handles client reconnection internally via svSendReconnect
  // which runs hostReconnectF at once. We do NOT call clEstablishConnection
  // here because the client is already connected - it just needs new signon messages.
}

/**
 * Restarts the current server for a dead player
 * @see WinQuake/host_cmd.c Host_Restart_f
 */
export function svRestartF(ctx: CmdExecutionContext, ask: AskLoadLastSave) {
  if (!sv.active) {
    return;
  }

  if (ctx.source !== srcCommand) {
    return;
  }

  if (svAutoLoad("restart", ask)) return;

  // must copy out, because it gets cleared in svSpawnServer.
  // svSpawnServer keeps the clients connected, so each client's
  // spawnParms (the inventory it entered the level with) survive.
  const mapname = sv.name;
  svSpawnServer(mapname);
}

// The page halves (docs/design/stage-4-separate-realms.md, PR 4b)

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
