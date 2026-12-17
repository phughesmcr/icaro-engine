// Origin: WinQuake/host_cmd.c; Ironwail Quake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Page. save and load (the server's part is server/commands/save.ts).

import { comGameDirIsValid, urlCfgMapPathIsSafe } from "../../platform/sys.ts";
import { storageGetSetting } from "../../platform/ports/storage_port.ts";
import { conPrintf, conWarning } from "../../console/print.ts";
import { nomonsters } from "../../vm/edict.ts";
import { cvarSetValue, cvarVariableValue } from "../../console/cvar.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { NUM_SPAWN_PARMS } from "../../sim/limits.ts";
import { clientHostState } from "../client_port.ts";
import { comFindFile } from "../../fs/game_files.ts";
import { comGameDirArgs } from "../../console/args.ts";
import { comArgsState } from "../../console/args_state.ts";
import { localServerForward, localServerLink } from "../local_server.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import {
  SAVE_STORAGE_PREFIX,
  SAVEGAME_VERSION,
  SAVEGAME_VERSION_KEX,
} from "../../platform/save_names.ts";
import { saveDecode } from "../../platform/save_store.ts";
import {
  hostDedicated,
  hostFetchMap,
  hostSpawnInWorker,
  scrEndLoadingPlaque,
} from "./local_view.ts";
import { hostExpectSignon } from "./connect_commands.ts";
import { hostServerCmds } from "./deps.ts";

/** save's page half: a server in a Worker saves, else this thread's does. */
export function hostSavegameF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) return;
  if (localServerForward()) return; // web-only: a server in a Worker
  hostServerCmds.savegame(ctx);
}

/**
 * Whether a 2021 rerelease save's game directory line names the games
 * running here: Ironwail compares it with com_gamenames, the directories
 * after id1 joined by ";", or "id1" when there are none. Directory names are
 * matched without regard to case, as Icaro's game directories are.
 * @see Ironwail Quake/host_cmd.c Host_Loadgame_f
 */
function hostSaveGameIsRunning(game: string): boolean {
  const running = comGameDirArgs(comArgsState.comArgv).join(";") || "id1";
  return game.toLowerCase() === running.toLowerCase();
}

/**
 * Also loads the 2021 rerelease's version 6 saves, as Ironwail does.
 * @see WinQuake/host_cmd.c Host_Loadgame_f
 * @see Ironwail Quake/host_cmd.c Host_Loadgame_f
 */
export function hostLoadgameF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) return;

  if (cmdArgc() < 2) {
    conPrintf("load <savename> : load a game\n");
    return;
  }

  // web-only: a client's local server is its Worker (a dedicated server, as the
  // Worker is, loads here)
  if (hostDedicated() === false && localServerLink() === null) {
    conPrintf("load: no local server (its Worker isn't running)\n");
    scrEndLoadingPlaque(); // a menu or the continue prompt began it
    return;
  }

  // Ironwail: `load <savename> kex` accepts only a rerelease save. Ironwail
  // also looks for one in the base directories; Icaro keeps every save in
  // its own storage, so only the argument is ported.
  const kexonly = cmdArgc() >= 3 && cmdArgv(2).toLowerCase() === "kex";

  const clhost = clientHostState.host;

  const name = cmdArgv(1);

  // web-only: a server in a Worker loads it, and says so
  const link = localServerLink();
  if (link === null) conPrintf("Loading game from %s...\n", name);

  const stored = storageGetSetting(SAVE_STORAGE_PREFIX + name);

  const text = stored === null ? null : saveDecode(stored);
  if (stored === null || text === null) {
    // a menu or the continue prompt began it, and lists a slot that won't
    // decode. Ending it clears the notify lines, so it ends first
    scrEndLoadingPlaque();
    conPrintf("ERROR: couldn't open.\n");
    hostServerCmds.invalidateSave(name);
    return;
  }

  // Ironwail COM_LoadMallocFile_TextMode_OSPath: a save is read in text
  // mode, so CRLF (the rerelease on Windows writes it) becomes LF
  const saveData = text.replaceAll("\r\n", "\n");

  // Parse the save file line by line
  const allLines = saveData.split("\n");
  let lineIdx = 0;

  function nextLine() {
    if (lineIdx < allLines.length) return allLines[lineIdx++];
    return "";
  }

  const version = parseInt(nextLine());
  if (version === SAVEGAME_VERSION_KEX) {
    // Ironwail COM_ParseStringNewline: the game is the line's first word
    const game = nextLine().trim().split(/\s/, 1)[0];
    if (hostSaveGameIsRunning(game) === false) {
      // Deliberate deviation from Ironwail, which switches to an installed
      // game (COM_SwitchGame) and goes on loading: Icaro switches games by
      // reloading the page (hostGameF), which would drop this load, so it
      // says how to switch instead. The name comes from a file and is
      // checked before it is printed as a command.
      if (comGameDirIsValid(game) === false && game !== "id1") {
        conPrintf('ERROR: mod "%s" is not installed.\n', game);
      } else {
        conPrintf(
          'Savegame is for game "%s": switch with "game %s", then load it\n',
          game,
          game,
        );
      }
      scrEndLoadingPlaque();
      return;
    }
  } else if (version !== SAVEGAME_VERSION || kexonly) {
    // Deviation: Ironwail makes this a Host_Error, which ends the running
    // game, except while autoloading (id: Con_Printf)
    const expected = kexonly ? SAVEGAME_VERSION_KEX : SAVEGAME_VERSION;
    scrEndLoadingPlaque();
    conPrintf("ERROR: Savegame is version %i, not %i\n", version, expected);
    hostServerCmds.invalidateSave(name);
    return;
  }

  nextLine(); // skip comment

  const spawnParms = new Float32Array(NUM_SPAWN_PARMS);
  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    spawnParms[i] = parseFloat(nextLine()) || 0;
  }

  // this silliness is so we can load 1.06 save files, which have float skill values
  const tfloat = parseFloat(nextLine()) || 0;
  const loadSkill = (tfloat + 0.1) | 0;

  const mapname = nextLine();
  const time = parseFloat(nextLine()) || 0;

  const mapfilename = "maps/" + mapname + ".bsp";
  const mapFound = comFindFile(mapfilename) !== null;
  // Not in C (no fetch there): a save can be imported, so its map name is
  // untrusted and checked as a server's would be before it reaches a URL
  if (!mapFound && !urlCfgMapPathIsSafe(mapfilename)) {
    scrEndLoadingPlaque();
    conPrintf("Savegame has a bad map name: %s\n", mapname);
    hostServerCmds.invalidateSave(name);
    return;
  }

  // Deviation: these change only once the save is known to be usable (id,
  // QuakeSpasm and Ironwail change them first), so a refused load leaves the
  // game as it was.
  cvarSetValue("skill", loadSkill);

  // Ironwail host_cmd.c Host_Loadgame_f: the loaded game should keep its
  // monsters.
  if (nomonsters.value !== 0) {
    conWarning('"%s" disabled automatically.\n', nomonsters.name);
    cvarSetValue(nomonsters.name, 0);
  }

  // id's #ifdef QUAKE2 block reset these too; QuakeSpasm and Ironwail dropped
  // it, so a save loaded after a coop or deathmatch game kept the game mode.
  // Saves are single-player (Host_Savegame_f needs maxclients 1), so Icaro
  // resets all three.
  for (const name of ["deathmatch", "coop", "teamplay"]) {
    if (cvarVariableValue(name) !== 0) cvarSetValue(name, 0);
  }

  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  // web-only: before the fetch, so that no retry joins a server during it
  if (clhost !== null) clhost.clCancelReconnect();

  // If the map file isn't loaded yet, fetch it on demand
  if (!mapFound) {
    // the load parses the save again
    hostFetchMap(mapfilename, mapname, "load " + name);
    return;
  }

  if (clhost !== null) clhost.clDisconnect();

  if (link !== null) {
    hostSpawnInWorker(link, mapfilename, {
      key: SAVE_STORAGE_PREFIX + name,
      value: stored,
    });
    return;
  }

  if (
    hostServerCmds.load({
      name,
      mapname,
      time,
      spawnParms,
      lines: allLines,
      lineIdx,
    }) === false
  ) return;

  if (hostDedicated() === false) {
    clhost!.clEstablishConnection("local");
    hostExpectSignon();
  }
}
