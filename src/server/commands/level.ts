// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c
// Server. map, changelevel and restart.

import { conPrintf } from "../../console/print.ts";
import { progsDeps } from "../../vm/progs.ts";
import {
  cbufAddText,
  cbufExecute,
  cmdArgc,
  cmdArgv,
} from "../../console/cmd.ts";
import { svClientDisconnect, svSaveSpawnparms } from "../client_drop.ts";
import { svSendServerinfo } from "../signon.ts";
import { svSpawnServer } from "../spawn.ts";
import { sv, svs } from "../state.ts";
import { szClear } from "../../net/sizebuf.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import type { AskLoadLastSave } from "../../sim/saved_game.ts";
import { serverCmdDeps } from "./deps.ts";
import { sv_autoload } from "../../sim/server_cvars.ts";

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
    serverCmdDeps.localClient().intermission !== 0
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

/**
 * `reconnect` in a local game: this server's own client leaves and joins
 * again, on the same connection, with the inventory it entered the level
 * with. One that isn't in the game yet has a level on its way already: the
 * server's own "reconnect" at a level change ends here.
 */
export function svReconnect(): void {
  if (!sv.active) return;
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (!client.active || !client.spawned) continue;
    if (client.netconnection?.address !== "LOCAL") continue;

    // hostSpawnF leaves a loaded game's player as it is
    if (!sv.loadgame) svClientDisconnect(client);
    szClear(client.message);
    svSendServerinfo(client);
  }
}

// The page halves (docs/design/stage-4-separate-realms.md, PR 4b)
