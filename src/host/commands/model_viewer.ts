// Origin: WinQuake/host_cmd.c
// Page. The viewthing commands, and vibrate.

import { conPrintf } from "../../console/print.ts";
import { type Edict, prEdictNum, prGetString } from "../../vm/progs.ts";
import { cmdArgv } from "../../console/cmd.ts";
import { sv } from "../../server/state.ts";
import { clientHostState } from "../client_port.ts";
import { mod_alias, type Model } from "../../sim/model/types.ts";
import { modExtradata, modForName } from "../../sim/model/load.ts";

/**
 * The view* commands step a "viewthing" entity through a model's frames, for
 * modders inspecting a model. They read both the local server's edicts and the
 * client's model_precache, so like C they only work in a local game.
 * @see WinQuake/host_cmd.c FindViewthing
 */
function findViewthing() {
  for (let i = 0; i < sv.numEdicts; i++) {
    const e = prEdictNum(i);
    if (prGetString(e.v.classname) === "viewthing") {
      return e;
    }
  }

  conPrintf("No viewthing on map\n");
  return null;
}

/** @see WinQuake/host_cmd.c Host_Viewmodel_f */
export function hostViewmodelF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }

  const m = modForName(cmdArgv(1), false);
  if (m === null) {
    conPrintf("Can't load %s\n", cmdArgv(1));
    return;
  }

  e.v.frame = 0;
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cl.modelPrecache[Math.trunc(e.v.modelindex)] = m;
}

/** @see WinQuake/host_cmd.c Host_Viewframe_f */
export function hostViewframeF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }
  const m = hostViewthingModel(e)!; // as C reads the empty slot

  let f = parseInt(cmdArgv(1), 10) || 0; // atoi
  if (f >= m.numframes) {
    f = m.numframes - 1;
  }

  e.v.frame = f;
}

// cl.modelPrecache[e.v.modelindex]; null with no client, which the
// commands below dereference as C dereferences the empty slot
function hostViewthingModel(e: Edict): Model | null {
  const clhost = clientHostState.host;
  return clhost !== null ?
    clhost.cl.modelPrecache[Math.trunc(e.v.modelindex)] :
    null;
}

/** @see WinQuake/host_cmd.c PrintFrameName */
function printFrameName(m: Model, frame: number): void {
  // C casts any model's extra data to aliashdr_t and reads garbage for a
  // brush or sprite model; the port's modExtradata would sysError on a
  // brush model instead, so only alias models print a name.
  if (m.type !== mod_alias) {
    return;
  }

  // C's "if (!hdr) return;" is left out: Mod_Extradata returns the data or
  // calls sysError.
  const hdr = modExtradata(m);
  const pframedesc = hdr.frames[frame];
  // always true: m.type is mod_alias, so hdr is an AliasHdr (this narrows
  // the type; a missing frame still throws here, as it did before)
  if (!("name" in pframedesc)) return;

  conPrintf("frame %i: %s\n", frame, pframedesc.name);
}

/** @see WinQuake/host_cmd.c Host_Viewnext_f */
export function hostViewnextF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }
  const m = hostViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame + 1;
  if (e.v.frame >= m.numframes) {
    e.v.frame = m.numframes - 1;
  }

  printFrameName(m, e.v.frame);
}

/** @see WinQuake/host_cmd.c Host_Viewprev_f */
export function hostViewprevF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }

  const m = hostViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame - 1;
  if (e.v.frame < 0) {
    e.v.frame = 0;
  }

  printFrameName(m, e.v.frame);
}

/**
 * Deliberate addition; not in id's Quake or Ironwail. The 2021 re-release's
 * published QuakeC has `stuffcmd (self, "vibrate tactile/....bnvib")` at ten
 * sites in weapons.qc, all commented out, and no shipped progs.dat contains
 * "vibrate". The KEX executable has the command and the paks ship the .bnvib
 * files under tactile/. Registered so a mod that re-enables those lines gets
 * silence instead of "Unknown command"; it ignores its arguments.
 */
export function hostVibrateF() {
}
