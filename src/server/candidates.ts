// Origin: Icaro; Quakespasm-Spiked Quake/sv_main.c
// The entities that can be sent, and their .customizeentityforclient.

import { OFS_RETURN } from "../vm/opcodes.ts";
import { sv, svs } from "./state.ts";
import { prExtfields } from "../vm/edict.ts";
import { type Edict, prEdictNum, prEdictToProg } from "../vm/progs.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prGlobalStruct, qcvm } from "../vm/progs_state.ts";

/**
 * Not in C. PR_GetString( ofs ) === '' without building the string: the
 * offset is outside the strings in use, or the first byte is the terminator.
 */
function svStringIsEmpty(ofs: number): boolean {
  return ofs < 0 || ofs >= qcvm.prStringsSize ||
    qcvm.prStringsData[ofs] === 0;
}

// svBuildEntityCandidates
//
// Not in C. The entities SV_WriteEntitiesToClient can send, in order: not a
// player, with a model, or with a .customizeentityforclient that may give it
// one. That doesn't depend on the client, so
// svSendClientMessages builds the list once for all of them. Nothing it reads
// changes while the messages are built, except when svDropClient or a
// .customizeentityforclient runs QuakeC; they then clear svEcValid so the
// list is rebuilt for the clients after it.
export const svEcEnts: Edict[] = [];

export const svEcNums: number[] = [];

export let svEcCount = 0;

export let svEcValid = false;

export function svSetEcValid(valid: boolean): void {
  svEcValid = valid;
}

/**
 * Empties the list for a new map. Not in C: its entries past svEcCount would
 * keep the last map's edicts, and with them its whole field block. Every send
 * rebuilds the list before reading it.
 */
export function svClearEntityCandidates(): void {
  svEcEnts.length = 0;
  svEcNums.length = 0;
  svEcCount = 0;
  svEcValid = false;
}

export function svBuildEntityCandidates() {
  let n = 0;

  // skip player entities (handled by svc_playerinfo), start after maxclients
  for (let e = svs.maxclients + 1; e < sv.numEdicts; e++) {
    const ent = prEdictNum(e);

    // ignore ents without visible models
    if (svHasNoModel(ent) && svCustomizer(ent) === 0) {
      continue;
    }

    svEcEnts[n] = ent;
    svEcNums[n] = e;
    n++;
  }

  svEcCount = n;
}

export function svHasNoModel(ent: Edict): boolean {
  return ent.v.modelindex === 0 || svStringIsEmpty(ent.v.model);
}

// the entity's .customizeentityforclient function, or 0
export function svCustomizer(ent: Edict): number {
  const ofs = prExtfields.customizeentityforclient;
  return ofs < 0 || ent.free ? 0 : ent._fieldAccessor.getInt32(ofs);
}

/**
 * Runs an entity's .customizeentityforclient, with self the entity and other
 * the viewing player, to let QuakeC change how it looks to them. False when
 * it returns 0: they don't get the entity.
 * Quakespasm-Spiked sv_main.c SV_WriteEntitiesToClient
 */
export function svCustomizeEntity(func: number, ent: Edict, clent: Edict) {
  const globals = prGlobalStruct();
  const saveSelf = globals.self;
  const saveOther = globals.other;
  globals.self = prEdictToProg(ent);
  globals.other = prEdictToProg(clent);
  prExecuteProgram(func);
  const shown = qcvm.prGlobalsFloat![OFS_RETURN] !== 0;
  globals.self = saveSelf;
  globals.other = saveOther;
  svEcValid = false; // it may have changed any entity
  return shown && ent.free === false;
}
