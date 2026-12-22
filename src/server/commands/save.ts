// Origin: WinQuake/host_cmd.c; Ironwail Quake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Server. save, load and the server's autosave write.

import {
  svLoadParticlePrecaches,
  svSaveParticlePrecaches,
} from "../builtins/particles.ts";
import {
  storageGetSetting,
  storageRequestPersistence,
} from "../../platform/ports/storage_port.ts";
import { ComParser, qAtof } from "../../util/tokenize.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import {
  MAX_LIGHTSTYLES,
  MAX_SV_LIGHTSTYLES,
  SAVEGAME_COMMENT_LENGTH,
} from "../../sim/limits.ts";
import { prEdictNum } from "../../vm/edict_mem.ts";
import { prGlobalStruct, progsDeps, serverSkill } from "../../vm/progs.ts";
import { edClearEdict } from "../../vm/edict.ts";
import {
  edParseEdictFromParser,
  edParseGlobalsFromParser,
  edWrite,
  edWriteGlobals,
} from "../../vm/edict_text.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { svSpawnServer } from "../spawn.ts";
import { localClientPort, NUM_SPAWN_PARMS, sv, svs } from "../state.ts";
import { svLinkEdict } from "../../sim/world.ts";
import {
  AUTOSAVE_DIR,
  AUTOSAVE_SLOT,
  SAVEGAME_VERSION,
  saveKey,
} from "../../platform/save_names.ts";
import { saveEncode, saveStore } from "../../platform/save_store.ts";
import type { SaveToLoad } from "../../sim/saved_game.ts";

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
  // With no client, cl's zeroed fields. localClientPort: the client may run
  // on another thread than this server.
  const local = localClientPort.localClient();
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

  print("Saving game to %s...\n", name);

  if (hostWriteSave(name) === false) {
    conPrintf("ERROR: couldn't save (localStorage full?).\n");
    return;
  }

  lastsaveBefore = sv.lastsave;
  sv.lastsave = name;
  print("done.\n");
  // an automatic save is not the user's: some browsers prompt
  if (notify) hostRequestPersistentStorage();
}

// The refusals hostSavegameF makes before it looks at its arguments: the
// message to print, or null if the game can be saved. hostAutoSave shares them.
function hostSaveRefusal() {
  if (sv.active === false) return "Not playing a local game.\n";

  // Ironwail: a save made with the monsters removed would carry that into
  // the loaded game
  if (sv.nomonsters) return 'Can\'t save when using "nomonsters".\n';

  if (
    localClientPort.localClient().intermission !== 0 ||
    svs.clients[0].hold.rejoinIntermission !== 0 // not at the client yet
  ) {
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

// Serializes the game into the slot name. Returns true if it was stored (in a
// Worker, whose page stores it, always: svSaveNotStored hears if it wasn't).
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

  // styles past the 64 lines, in the extended block as Quakespasm-Spiked
  const extraStyles: string[] = [];
  for (let i = MAX_LIGHTSTYLES; i < MAX_SV_LIGHTSTYLES; i++) {
    const style = sv.lightstyles[i];
    // a pattern that would end the string or the comment is not stored
    if (!style || /["\n]|\*\//.test(style)) continue;
    extraStyles.push(`sv.lightstyles ${i} "${style}"`);
  }
  svSaveParticlePrecaches(lines, extraStyles);

  // Store in persistent settings
  const saveData = lines.join("\n") + "\n";

  return saveStore(name, saveEncode(saveData)).stored;
}

// the moment the autosave slot holds: which game (svs.spawncount, as a loaded
// save or a restart can reach the same sv.time) and its time
let autosaveSavedSpawn = 0;

let autosaveSavedTime = -1;

// sv.lastsave before the last `save`, for svSaveNotStored
let lastsaveBefore = "";

/**
 * hostAutoSave's server half, run by the server's Worker: "written"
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
  if (svs.spawncount === autosaveSavedSpawn && sv.time === autosaveSavedTime) {
    return "same";
  }

  if (hostWriteSave(AUTOSAVE_SLOT) !== true) return null;
  hostRequestPersistentStorage();
  // if that took the room of the save death would load, load this newer one
  if (
    sv.lastsave.startsWith(AUTOSAVE_DIR) &&
    storageGetSetting(saveKey(sv.lastsave)) === null
  ) sv.lastsave = AUTOSAVE_SLOT;

  autosaveSavedSpawn = svs.spawncount;
  autosaveSavedTime = sv.time;
  return "written";
}

/**
 * The page, whose storage is full, couldn't store the save name: the next
 * hide saves again, and death loads the save before it.
 */
export function svSaveNotStored(name: string): void {
  if (name === AUTOSAVE_SLOT) autosaveSavedTime = -1;
  else if (sv.lastsave === name) sv.lastsave = lastsaveBefore;
}

/**
 * The page removed the saves names to store the save by: if death would have
 * loaded one of them, it loads this newer one.
 */
export function svSavesPruned(names: readonly string[], by: string): void {
  if (names.includes(sv.lastsave)) sv.lastsave = by;
}

export function svAutoloading(): boolean {
  return sv.autoloading;
}

/**
 * Ironwail host_cmd.c Host_InvalidateSave. The save refused a load or was
 * deleted: the next hide writes the autosave slot again.
 * @see Ironwail Quake/host_cmd.c Host_InvalidateSave
 */
export function svInvalidateSave(name: string): void {
  if (name === AUTOSAVE_SLOT) autosaveSavedTime = -1;
  if (sv.lastsave === name) sv.lastsave = "";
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
  // the styles past them are in the extended block (svLoadParticlePrecaches)
  for (let i = MAX_LIGHTSTYLES; i < MAX_SV_LIGHTSTYLES; i++) {
    sv.lightstyles[i] = null;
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
      // zeroed whole.
      const ent = prEdictNum(entnum);
      if (entnum < sv.numEdicts) {
        edClearEdict(ent);
      } else {
        ent.reset();
      }
      edParseEdictFromParser(parser, ent);

      // link it into the bsp tree
      if (ent.free === false) {
        svLinkEdict(sv.world, ent, false);
      }
    }

    entnum++;
  }

  // Quakespasm-Spiked host_cmd.c Host_Loadgame_f: svs.serverflags is what the
  // next spawn copies over the global, so a `restart` keeps the runes. id,
  // QuakeSpasm and Ironwail leave it as the game before had it.
  svs.serverflags = prGlobalStruct().serverflags;

  svLoadParticlePrecaches(allLines);

  // Ironwail: clear and unlink the edicts the map spawned past the save's
  // last one, so none is left in the world (id leaves them linked).
  for (let i = entnum; i < sv.numEdicts; i++) {
    edClearEdict(prEdictNum(i));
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
