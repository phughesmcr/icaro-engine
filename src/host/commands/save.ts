// Origin: WinQuake/host_cmd.c; Ironwail Quake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Both realms. save, load and the server's autosave write: the page halves
// (host*) and the server's (sv*).

import {
  svLoadParticlePrecaches,
  svSaveParticlePrecaches,
} from "../../server/builtins/particles.ts";
import { comGameDirIsValid, urlCfgMapPathIsSafe } from "../../platform/sys.ts";
import {
  storageGetSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageRequestPersistence,
  storageSetSetting,
} from "../../platform/ports/storage_port.ts";
import { ComParser, qAtof } from "../../util/tokenize.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import { MAX_LIGHTSTYLES, SAVEGAME_COMMENT_LENGTH } from "../../sim/limits.ts";
import { prEdictNum, progsDeps } from "../../vm/progs.ts";
import {
  edClearEdict,
  edDestroySlot,
  edParseEdictFromParser,
  edParseGlobalsFromParser,
  edResetEdict,
  edWrite,
  edWriteGlobals,
  nomonsters,
} from "../../vm/edict.ts";
import { cvarSetValue, cvarVariableValue } from "../../console/cvar.ts";
import { cbufAddText, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { svSpawnServer } from "../../server/spawn.ts";
import { NUM_SPAWN_PARMS, sv, svs } from "../../server/state.ts";
import { clientHostState } from "../client_port.ts";
import { svLinkEdict } from "../../server/world.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import { comGameDirArgs } from "../../console/args.ts";
import { comArgsState } from "../../console/args_state.ts";
import { localClient } from "../local_player.ts";
import { localServerForward, localServerLink } from "../local_server.ts";
import { serverSkill } from "../../vm/progs_state.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import {
  AUTOSAVE_SLOT,
  SAVE_STORAGE_PREFIX,
  SAVEGAME_VERSION,
  SAVEGAME_VERSION_KEX,
} from "../../platform/save_names.ts";
import { hostDedicated, hostSpawnInWorker } from "./local_view.ts";
import { hostReconnectF } from "./connect_commands.ts";
import { hostServerCmds, type SaveToLoad } from "./deps.ts";

/** Ironwail host.c Host_CheckAutosave's save folder */
const AUTOSAVE_DIR = "autosave/";

// Web-only (the C writes files): saves live in localStorage, which Safari may
// evict for sites that aren't installed. Ask for persistent storage once, after
// the first user-initiated save, never at boot (some browsers prompt).
function hostRequestPersistentStorage() {
  storageRequestPersistence((granted) =>
    conDPrintf(
      "Persistent storage %s.\n",
      granted === true ? "granted" : "denied",
    )
  );
}

/**
 * Writes a SAVEGAME_COMMENT_LENGTH character comment describing the current game
 * @see WinQuake/host_cmd.c Host_SavegameComment
 */
function hostSavegameComment() {
  // Build comment: levelname padded to 22 chars, then kills:xxx/xxx.
  // QuakeSpasm/Ironwail: fall back to the map name when the level has no
  // message (cl.mapname there; saving needs a local server, so sv.name is
  // the same map), and turn CRs and LFs into spaces: a level name with a
  // newline (autumn_sp) would otherwise break the line-based save file.
  // With no client, cl's zeroed fields. localClient(): the client may run
  // on another thread than this server (docs/design/server-worker.md).
  const local = localClient();
  let text = local.levelName !== "" ? local.levelName : sv.name;
  text = text.substring(0, 22).replace(/[\r\n]/g, " ");
  while (text.length < 22) text += " ";

  const monsters = local.killedMonsters;
  const totalmonsters = local.totalMonsters;
  const kills = "kills:" + String(monsters).padStart(3, " ") +
    "/" + String(totalmonsters).padStart(3, " ");
  text += kills;

  // Pad to SAVEGAME_COMMENT_LENGTH
  while (text.length < SAVEGAME_COMMENT_LENGTH) text += " ";
  text = text.substring(0, SAVEGAME_COMMENT_LENGTH);

  // convert spaces to _ (original C format)
  return text.replace(/ /g, "_");
}

/** save's page half: a server in a Worker saves, else this thread's does. */
export function hostSavegameF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) return;
  if (localServerForward()) return; // web-only: a server in a Worker
  hostServerCmds.savegame(ctx);
}

/** @see WinQuake/host_cmd.c Host_Savegame_f */
export function svSavegameF() {
  const refusal = hostSaveRefusal();
  if (refusal !== null) {
    conPrintf(refusal);
    return;
  }

  if (cmdArgc() < 2) {
    conPrintf("save <savename> : save a game\n");
    return;
  }

  if (cmdArgv(1).indexOf("..") !== -1) {
    conPrintf("Relative pathnames are not allowed.\n");
    return;
  }

  const dead = hostSaveDeadRefusal();
  if (dead !== null) {
    conPrintf(dead);
    return;
  }

  // Ironwail: a second argument of 0 (the autosave's) keeps the messages out
  // of the notify lines. Deviation: the console has no [skipnotify], so they
  // are developer messages instead.
  const name = cmdArgv(1);
  const notify = cmdArgc() < 3 || qAtof(cmdArgv(2)) !== 0;
  const print = notify ? conPrintf : conDPrintf;
  const autosave = name.startsWith(AUTOSAVE_DIR);

  print("Saving game to %s...\n", name);

  if (hostStoreSave(name) === false) {
    conPrintf("ERROR: couldn't save (localStorage full?).\n");
    return;
  }

  if (autosave) hostPruneAutosaves(name);
  sv.lastsave = name;
  print("done.\n");
  // an automatic save is not the user's: some browsers prompt
  if (notify) hostRequestPersistentStorage();
}

/**
 * hostWriteSave, making room if storage is full: an autosave/ save (but
 * name's own) gives way to any other save
 */
function hostStoreSave(name: string): boolean {
  if (hostWriteSave(name)) return true;
  hostPruneAutosaves(name);
  return hostWriteSave(name);
}

// Deviation: browser storage holds a few MB and a save is 100-400 KB, so only
// one autosave/ save is kept, where Ironwail keeps one per map
/** Removes every autosave/ save but keep's (not the "autosave" slot) */
function hostPruneAutosaves(keep: string): void {
  const prefix = SAVE_STORAGE_PREFIX + AUTOSAVE_DIR;
  for (const key of storageListSettingKeys()) {
    if (key.startsWith(prefix) && key !== SAVE_STORAGE_PREFIX + keep) {
      storageRemoveSetting(key);
    }
  }
}

// The refusals hostSavegameF makes before it looks at its arguments: the
// message to print, or null if the game can be saved. hostAutoSave shares them.
function hostSaveRefusal() {
  if (sv.active === false) return "Not playing a local game.\n";

  // Ironwail: a save made with the monsters removed would carry that into
  // the loaded game
  if (sv.nomonsters) return 'Can\'t save when using "nomonsters".\n';

  if (localClient().intermission !== 0) {
    return "Can't save in intermission.\n";
  }

  if (svs.maxclients !== 1) return "Can't save multiplayer games.\n";

  return null;
}

function hostSaveDeadRefusal() {
  for (let i = 0; i < svs.maxclients; i++) {
    if (
      svs.clients[i] != null && svs.clients[i].active &&
      svs.clients[i].edict!.v.health <= 0
    ) {
      return "Can't savegame with a dead player\n";
    }
  }

  return null;
}

// Serializes the game into the slot name. Returns true if it was stored.
function hostWriteSave(name: string): boolean {
  const lines: string[] = [];

  lines.push(String(SAVEGAME_VERSION));
  lines.push(hostSavegameComment());

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    lines.push(String(svs.clients[0].spawnParms[i]));
  }

  lines.push(String(serverSkill.current));
  lines.push(sv.name);
  lines.push(String(sv.time));

  // write the light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    if (sv.lightstyles[i] != null) {
      lines.push(sv.lightstyles[i]!); // checked above
    } else {
      lines.push("m");
    }
  }

  // write globals
  edWriteGlobals(lines);

  // write all edicts
  for (let i = 0; i < sv.numEdicts; i++) {
    edWrite(lines, prEdictNum(i));
  }

  svSaveParticlePrecaches(lines);

  // Store in persistent settings
  const saveData = lines.join("\n") + "\n";

  return storageSetSetting(SAVE_STORAGE_PREFIX + name, saveData);
}

// the server's record of the moment it saved, for the server half
let autosaveSavedName = "";

let autosaveSavedTime = -1;

/** The game in memory is the live one: the next hostAutoSaveServer writes */
export function hostAutosaveForget(): void {
  autosaveSavedName = "";
  autosaveSavedTime = -1;
}

/**
 * hostAutoSave's server half, also run by a server in a Worker: "written"
 * when it saved the game into the autosave slot, "same" when the slot
 * already holds this moment (visibilitychange and pagehide both fire), null
 * when the game can't be saved.
 */
export function hostAutoSaveServer(): "written" | "same" | null {
  if (sv.active !== true || svs.clients.length === 0) {
    return null;
  }
  if (svs.clients[0].active !== true || svs.clients[0].spawned !== true) {
    return null;
  }

  if (hostSaveRefusal() !== null) return null;
  if (hostSaveDeadRefusal() !== null) return null;

  // visibilitychange and pagehide both fire: don't write the same moment twice
  if (sv.name === autosaveSavedName && sv.time === autosaveSavedTime) {
    return "same";
  }

  if (hostStoreSave(AUTOSAVE_SLOT) !== true) return null;
  hostRequestPersistentStorage();
  // if that took the room of the save death would load, load this newer one
  if (
    sv.lastsave.startsWith(AUTOSAVE_DIR) &&
    storageGetSetting(SAVE_STORAGE_PREFIX + sv.lastsave) === null
  ) sv.lastsave = AUTOSAVE_SLOT;

  autosaveSavedName = sv.name;
  autosaveSavedTime = sv.time;
  return "written";
}

export function svAutoloading(): boolean {
  return sv.autoloading;
}

/**
 * Ironwail host_cmd.c Host_InvalidateSave
 * @see Ironwail Quake/host_cmd.c Host_InvalidateSave
 */
export function svInvalidateSave(name: string): void {
  if (sv.lastsave === name) sv.lastsave = "";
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

  // Ironwail: `load <savename> kex` accepts only a rerelease save. Ironwail
  // also looks for one in the base directories; Icaro keeps every save in
  // its own storage, so only the argument is ported.
  const kexonly = cmdArgc() >= 3 && cmdArgv(2).toLowerCase() === "kex";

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

  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const name = cmdArgv(1);

  // web-only: a server in a Worker loads it, and says so
  const link = localServerLink();
  if (link === null) conPrintf("Loading game from %s...\n", name);

  const stored = storageGetSetting(SAVE_STORAGE_PREFIX + name);

  if (stored == null) {
    conPrintf("ERROR: couldn't open.\n");
    hostServerCmds.invalidateSave(name);
    return;
  }

  // Ironwail COM_LoadMallocFile_TextMode_OSPath: a save is read in text
  // mode, so CRLF (the rerelease on Windows writes it) becomes LF
  const saveData = stored.replaceAll("\r\n", "\n");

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
      return;
    }
  } else if (version !== SAVEGAME_VERSION || kexonly) {
    // Ironwail: a Host_Error, except while autoloading (id: Con_Printf), so
    // only an autoload's save is invalidated
    const expected = kexonly ? SAVEGAME_VERSION_KEX : SAVEGAME_VERSION;
    if (hostServerCmds.autoloading()) {
      conPrintf("ERROR: Savegame is version %i, not %i\n", version, expected);
    } else {
      progsDeps.hostError(
        "Savegame is version %i, not %i",
        version,
        expected,
      );
    }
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
  cvarSetValue("skill", loadSkill);

  const mapname = nextLine();
  const time = parseFloat(nextLine()) || 0;

  // If the map file isn't loaded yet, fetch it on demand
  const mapfilename = "maps/" + mapname + ".bsp";
  if (comFindFile(mapfilename) === null) {
    // Not in C (no fetch there): a save can be imported, so its map name is
    // untrusted and checked as a server's would be before it reaches a URL
    if (!urlCfgMapPathIsSafe(mapfilename)) {
      conPrintf("Savegame has a bad map name: %s\n", mapname);
      hostServerCmds.invalidateSave(name);
      return;
    }
    conPrintf("Fetching %s...\n", mapfilename);
    comEnsureFile(mapfilename).then((success) => {
      if (success) {
        // Re-issue the load command (will re-parse save data from localStorage)
        cbufAddText("load " + name + "\n");
      } else {
        conPrintf("Couldn't find map: %s\n", mapname);
      }
    });
    return;
  }

  if (clhost !== null) clhost.clDisconnect();

  if (link !== null) {
    hostSpawnInWorker(link, mapfilename, {
      key: SAVE_STORAGE_PREFIX + name,
      value: saveData,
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
    hostReconnectF();
  }
}

/** load's server half: spawns the save's map and loads its edicts. */
export function svLoadSave(save: SaveToLoad): boolean {
  const { name, mapname, time, spawnParms, lines: allLines } = save;
  let lineIdx = save.lineIdx;

  svSpawnServer(mapname);

  if (sv.active === false) {
    conPrintf("Couldn't load map\n");
    return false;
  }

  sv.paused = true; // pause until all clients connect
  sv.loadgame = true;

  // load the light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    sv.lightstyles[i] = allLines[lineIdx] ?? "";
    lineIdx++;
  }

  // load the edicts out of the savegame file. The rest of the file is
  // parsed as one token stream, as in C, so a } inside a quoted value
  // doesn't end its block.
  const parser = new ComParser(allLines.slice(lineIdx).join("\n"));
  let entnum = -1; // -1 is the globals

  while (parser.next()) {
    if (parser.token.length === 0) break; // end of file
    if (parser.token !== "{") {
      progsDeps.hostError("First token isn't a brace"); // id: Sys_Error; Ironwail's Host_Error
    }

    if (entnum === -1) {
      // parse the global vars
      edParseGlobalsFromParser(parser);
    } else {
      // parse an edict. Ironwail clears one the map spawned, the world
      // too, and unlinks it; id cleared only its fields. One past them is
      // zeroed whole. Either is live in Miski until an empty block frees it
      // (edParseEdictFromParser).
      const ent = prEdictNum(entnum);
      if (entnum < sv.numEdicts) {
        edClearEdict(ent);
      } else {
        edResetEdict(ent);
      }
      edParseEdictFromParser(parser, ent);

      // link it into the bsp tree
      if (ent.free === false) {
        svLinkEdict(sv.world, ent, false);
      }
    }

    entnum++;
  }

  svLoadParticlePrecaches(allLines);

  // Ironwail: clear and unlink the edicts the map spawned past the save's
  // last one, so none is left in the world (id leaves them linked). Past
  // numEdicts no slot is live in Miski.
  for (let i = entnum; i < sv.numEdicts; i++) {
    const ent = prEdictNum(i);
    edClearEdict(ent);
    edDestroySlot(ent);
  }

  sv.numEdicts = entnum;
  sv.time = time;
  sv.autosave.time = time;
  sv.lastsave = name;

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    svs.clients[0].spawnParms[i] = spawnParms[i];
  }

  return true;
}
