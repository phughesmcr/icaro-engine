// Origin: WinQuake/sv_main.c
// Looking up a precached model, and the models and sounds precached after
// loading (Quakespasm-Spiked's, DP_SV_PRECACHEANYTIME).

import { comHostError } from "../net/sizebuf.ts";
import {
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_SOUNDS,
  MAX_SV_LIGHTSTYLES,
} from "../sim/limits.ts";
import {
  msgWriteByte,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_write.ts";
import { svcdp_precache } from "../net/protocol/protocol_defs.ts";
import { sv, svServer } from "./state.ts";
import type { Client } from "./state.ts";
import { comFileUnfetched } from "../fs/game_files.ts";
import { comFetchThen } from "../fs/late_files.ts";
import { modForName } from "../sim/model/load.ts";
import { modSetmodelBox } from "../sim/model/setmodel_box.ts";
import type { Model } from "../sim/model/types.ts";
import type { Edict } from "../vm/edict_mem.ts";
import { svLinkEdict } from "../sim/world.ts";
import { vec3Origin, vectorCopy } from "../sim/mathlib.ts";
import {
  svLoadParticlePrecache,
  svParticleSaveLines,
} from "./builtins/particles.ts";
import { conWarning } from "../console/print.ts";
import {
  prStrbufClear,
  prStrbufLoad,
  prStrbufSave,
} from "../vm/string_buffer.ts";
import { prThreadsClear, prThreadsLoad, prThreadsSave } from "../vm/thread.ts";

/** @see WinQuake/sv_main.c SV_ModelIndex */
export function svModelIndex(name: string): number {
  if (!name || name.length === 0) {
    return 0;
  }

  for (let i = 0; i < MAX_MODELS && sv.modelPrecache[i] != null; i++) {
    if (sv.modelPrecache[i] === name) {
      return i;
    }
  }

  // Deviation: Host_Error, not Sys_Error: a mod caused it (a weaponmodel it
  // never precached), and it ends the game, not the engine
  return comHostError("SV_ModelIndex: model " + name + " not precached");
}

/** svcdp_precache's kinds, in bits 14 and 15 of its code */
export const PRECACHE_MODEL = 0;
export const PRECACHE_SOUND = 2 << 14;

/**
 * Records a model or sound precached after loading, for the clients: those
 * playing are written it with the next frame (datagram.ts), one signing on
 * at prespawn, over as many messages as it takes.
 * Deviation: Quakespasm-Spiked writes it to sv.reliable_datagram, which
 * can't hold it once a frame's messages fill it, and writes a model's
 * code with 0x8000, which its own client reads as a sound.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_sv_precache_model
 */
export function svLatePrecache(
  kind: number,
  index: number,
  name: string,
): void {
  const sv = svServer();
  sv.latePrecache.push({ code: kind | index, name });
}

/**
 * Writes the client the late precaches that fit its message, from
 * `client.lateidx` on. True once all are written.
 */
export function svSendLatePrecaches(client: Client): boolean {
  const { latePrecache } = svServer();
  const msg = client.message;
  for (; client.lateidx < latePrecache.length; client.lateidx++) {
    const { code, name } = latePrecache[client.lateidx];
    if (msg.cursize + name.length + 4 > msg.maxsize) return false;
    msgWriteByte(msg, svcdp_precache);
    msgWriteShort(msg, code);
    msgWriteString(msg, name);
  }
  return true;
}

/** The name or light style at an index, or null if there is none a savegame can hold */
function numbered(names: readonly (string | null)[], i: number): string | null {
  const name = names[i];
  return name === null || name === undefined || name.length === 0 ||
      /["\n]|\*\//.test(name) ?
    null :
    name;
}

/** Opens QSS's extended savegame, a comment to engines that don't read it */
export const SAVE_BLOCK = "// QuakeSpasm extended savegame";

/**
 * The savegame lines that keep the light styles past the 64 fixed lines and
 * the numbered names: models, sounds and the lines the particle effects give
 * (entity fields and QC globals hold the numbers). None when there are none.
 * A model or sound that a spawn function precaches is written too, as
 * Quakespasm-Spiked does, so one precached later keeps its number.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Savegame_f sv.model_precache
 */
export function svSaveExtended(lines: string[]): void {
  const block: string[] = [];
  for (let i = MAX_LIGHTSTYLES; i < MAX_SV_LIGHTSTYLES; i++) {
    const style = numbered(sv.lightstyles, i);
    if (style !== null) block.push(`sv.lightstyles ${i} "${style}"`);
  }
  for (let i = 1; i < MAX_MODELS; i++) {
    const name = numbered(sv.modelPrecache, i);
    // a brush model of the world's (*1) comes with the map
    if (name !== null && name[0] !== "*") {
      block.push(`sv.model_precache ${i} "${name}"`);
    }
  }
  for (let i = 1; i < MAX_SOUNDS; i++) {
    const name = numbered(sv.soundPrecache, i);
    if (name !== null) block.push(`sv.sound_precache ${i} "${name}"`);
  }
  block.push(...svParticleSaveLines());
  prStrbufSave(block);
  prThreadsSave(block);
  if (block.length > 0) {
    // one at a time: a spread of this many lines overflows the call stack
    lines.push("/*", SAVE_BLOCK);
    for (let i = 0; i < block.length; i++) lines.push(block[i]);
    lines.push("*/");
  }
}

/**
 * Restores the light styles and the names a savegame's block numbers, from the
 * last block in it. Stops at the first line it doesn't know.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Loadgame_f
 */
export function svLoadExtended(lines: readonly string[]): void {
  const start = lines.lastIndexOf(SAVE_BLOCK);
  if (start < 0) return;
  for (const line of lines.slice(start + 1)) {
    const ls = /^sv\.lightstyles (\d+) "([^"]*)"/.exec(line);
    if (ls !== null) {
      const style = Number(ls[1]);
      if (style < MAX_SV_LIGHTSTYLES) sv.lightstyles[style] = ls[2];
      continue;
    }
    const m = /^sv\.(model|sound|particle)_precache (\d+) "([^"]*)"/.exec(line);
    if (m === null) break;
    const index = Number(m[2]);
    if (m[1] === "particle") svLoadParticlePrecache(index, m[3]);
    else svRestorePrecache(m[1], index, m[3]);
  }
}

/**
 * Empties what a loaded game replaces: the buffers, hash tables and waiting
 * threads the new level's spawn functions made. Before svLoadProgramState.
 */
export function svClearProgramState(): void {
  prStrbufClear();
  prThreadsClear();
}

/**
 * Restores the server program's string buffers, hash tables (table 0
 * included) and waiting threads from the last block of a savegame, after
 * svClearProgramState. A line of the block that is not theirs is no concern
 * of theirs. The block's lines are told apart from its end: a string in them
 * is quoted and escaped (vm/save_text.ts), so none is "*" + "/" or the header.
 * `numEdicts` is the count of the save's edicts.
 */
export function svLoadProgramState(
  lines: readonly string[],
  numEdicts: number,
): void {
  const start = lines.lastIndexOf(SAVE_BLOCK);
  if (start < 0) return;
  let end = lines.indexOf("*/", start);
  if (end < 0) end = lines.length;
  const block = lines.slice(start + 1, end).filter((l) => l.startsWith("qc."));
  if (block.length === 0) return;
  prStrbufLoad(block, numEdicts);
  prThreadsLoad(block, numEdicts);
}

/**
 * An edict's box from its model, as setmodel sets it: a brush model's clip
 * box, an alias model's +/-16 or its real bounds (modSetmodelBox), nothing
 * without a model.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_sv_setmodel
 */
export function svSetModelBounds(e: Edict, mod: Model | null): void {
  if (mod !== null) {
    modSetmodelBox(mod, e.v.mins, e.v.maxs, e.v.size);
  } else {
    vectorCopy(vec3Origin, e.v.mins);
    vectorCopy(vec3Origin, e.v.maxs);
    vectorCopy(vec3Origin, e.v.size);
  }
}

/** Edicts whose setmodel ran while their model was missing, and no setsize since. */
const boundsPending = new Map<Edict, number>();

/**
 * Records that setmodel ran on `e` with model `index` missing; 0 clears the
 * mark (a setsize, or a setmodel with a model that is there).
 */
export function svMarkBoundsPending(e: Edict, index: number): void {
  if (index !== 0) boundsPending.set(e, index);
  else boundsPending.delete(e);
}

/**
 * Which level's models are being loaded. Not svs.spawncount, which a level
 * raises only once its entities, and what they precache, have loaded.
 */
let loadingLevel = 0;

/** Drops every mark: a loaded game's entities have their saved boxes. */
export function svDropBoundsMarks(): void {
  boundsPending.clear();
}

/**
 * Drops every mark, and every fetch still going: a new level's entities and
 * models are not the last one's.
 */
export function svClearBoundsPending(): void {
  loadingLevel++;
  svDropBoundsMarks();
}

/**
 * Loads a model into `sv.models[index]`. A file this thread has yet to fetch
 * (a model that a lazily opened pak holds, in a browser) neither waits for it
 * nor ends the map: the model is null, as one that isn't found, until the
 * fetch is done, and then the entities that setmodel gave it, and that no
 * setsize has since sized, get the model's box. `required` is the world's: a failed load is an
 * error.
 */
export function svLoadModel(index: number, name: string, required: boolean) {
  const sv = svServer();
  sv.models[index] = null;
  if (required === false && comFileUnfetched(name)) {
    const level = loadingLevel;
    comFetchThen(name, (found) => {
      if (loadingLevel !== level) return; // the new level cleared its marks
      // every mark for this index ends here, fetched or not; one whose
      // edict was freed (or reused) since is dropped unused
      const mod = found === true && sv.modelPrecache[index] === name ?
        modForName(name, false) :
        null;
      if (mod !== null) sv.models[index] = mod;
      else if (sv.modelPrecache[index] === name) {
        conWarning("Mod_LoadModel: " + name + " not found\n");
      }
      for (const [e, marked] of boundsPending) {
        if (marked !== index) continue;
        boundsPending.delete(e);
        if (mod === null || e.free || e.v.modelindex !== index) continue;
        svSetModelBounds(e, mod);
        svLinkEdict(sv.world, e, false);
      }
    });
    return;
  }
  sv.models[index] = modForName(name, required);
  if (sv.models[index] === null) {
    conWarning("Mod_LoadModel: " + name + " not found\n");
  }
}

/**
 * Puts a name from a savegame in the precache table, where the map's spawn
 * functions have not put it: a model or sound precached after loading.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Loadgame_f sv.model_precache
 */
export function svRestorePrecache(
  kind: string,
  index: number,
  name: string,
): void {
  const sv = svServer();
  // Not in Quakespasm-Spiked, which looks "" up: no save has one, so the line
  // is damaged
  if (name === "") {
    conWarning(`savegame names no ${kind} at ${index}\n`);
    return;
  }
  if (kind === "model" && index >= 1 && index < MAX_MODELS) {
    if (sv.modelPrecache[index] === name) return;
    sv.modelPrecache[index] = name;
    svLoadModel(index, name, false);
  } else if (kind === "sound" && index >= 1 && index < MAX_SOUNDS) {
    sv.soundPrecache[index] = name;
  }
}
