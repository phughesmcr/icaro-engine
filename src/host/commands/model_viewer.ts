// Origin: WinQuake/host_cmd.c
// Both realms. The viewthing commands (the server's half is
// hostViewthingFrame), and vibrate.

import { conPrintf } from "../../console/print.ts";
import { prEdictNum, prGetString } from "../../vm/progs.ts";
import { cmdArgv } from "../../console/cmd.ts";
import { sv } from "../../server/state.ts";
import { clientHostState } from "../client_port.ts";
import { localServerLink } from "../local_server.ts";
import { hostServerCmds } from "./deps.ts";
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

/**
 * The server's half of the view* commands: steps the viewthing's frame by
 * value, or sets it to value, held to its model's frames (numframes, by model
 * index, from the models the page has: viewmodel swaps them there). Null with
 * no viewthing on the map.
 * @see WinQuake/host_cmd.c Host_Viewframe_f, Host_Viewnext_f, Host_Viewprev_f
 */
export function hostViewthingFrame(
  step: boolean,
  value: number,
  numframes: readonly number[],
): { modelindex: number; frame: number } | null {
  const e = findViewthing();
  if (e === null) return null;

  const modelindex = Math.trunc(e.v.modelindex);
  const count = numframes[modelindex] ?? 0;
  let f = step ? e.v.frame + value : value;
  if (step && value < 0) {
    if (f < 0) f = 0;
  } else if (count > 0 && f >= count) {
    f = count - 1;
  }
  e.v.frame = f;
  return { modelindex, frame: f };
}

/**
 * Runs hostViewthingFrame where the server is, then done with the viewthing
 * and the client's model for it.
 */
function viewthing(
  step: boolean,
  value: number,
  done: (
    modelPrecache: (Model | null)[],
    modelindex: number,
    frame: number,
  ) => void,
): void {
  const clhost = clientHostState.host;
  if (clhost === null) return; // no client: nothing to show

  const modelPrecache = clhost.cl.modelPrecache;
  const numframes = Array.from(modelPrecache, (m) => m?.numframes ?? 0);
  const apply = (thing: { modelindex: number; frame: number } | null) => {
    if (thing !== null) done(modelPrecache, thing.modelindex, thing.frame);
  };
  const link = localServerLink();
  if (link !== null) link.viewthing(step, value, numframes, apply);
  else apply(hostServerCmds.viewthing(step, value, numframes));
}

/** @see WinQuake/host_cmd.c Host_Viewmodel_f */
export function hostViewmodelF() {
  // loaded first, unlike C: the viewthing may be in a Worker
  const m = modForName(cmdArgv(1), false);
  if (m === null) {
    conPrintf("Can't load %s\n", cmdArgv(1));
    return;
  }

  viewthing(false, 0, (modelPrecache, modelindex) => {
    modelPrecache[modelindex] = m;
  });
}

/** @see WinQuake/host_cmd.c Host_Viewframe_f */
export function hostViewframeF() {
  viewthing(false, parseInt(cmdArgv(1), 10) || 0, () => {}); // atoi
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
  // C reads past the array. The frame can be outside it: viewframe takes a
  // negative one, and with the server in a Worker it can be the old model's
  if (pframedesc === undefined) {
    conPrintf("No frame %i\n", frame);
    return;
  }
  // always true: m.type is mod_alias, so hdr is an AliasHdr (this narrows
  // the type)
  if (!("name" in pframedesc)) return;

  conPrintf("frame %i: %s\n", frame, pframedesc.name);
}

function printViewthingFrame(
  modelPrecache: (Model | null)[],
  modelindex: number,
  frame: number,
): void {
  const m = modelPrecache[modelindex];
  if (m !== null) printFrameName(m, frame);
}

/** @see WinQuake/host_cmd.c Host_Viewnext_f */
export function hostViewnextF() {
  viewthing(true, 1, printViewthingFrame);
}

/** @see WinQuake/host_cmd.c Host_Viewprev_f */
export function hostViewprevF() {
  viewthing(true, -1, printViewthingFrame);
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
