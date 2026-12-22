// Origin: WinQuake/host_cmd.c
// Both realms. The viewthing commands (the server's half is
// server/commands/viewthing.ts), and vibrate.

import { conPrintf } from "../../console/print.ts";
import { cmdArgv } from "../../console/cmd.ts";
import { clientHostState } from "../client_port.ts";
import { localServerLink } from "../local_server.ts";
import { hostServerCmds } from "./deps.ts";
import { mod_alias, type Model } from "../../sim/model/types.ts";
import { modExtradata, modForName } from "../../sim/model/load.ts";
import { comFileUnfetched } from "../../fs/game_files.ts";
import { comFetchThen } from "../../fs/late_files.ts";

/**
 * Runs svViewthingFrame where the server is, then done with the viewthing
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
  const name = cmdArgv(1);
  if (comFileUnfetched(name)) {
    comFetchThen(name, (found) => {
      if (found) viewModel(name);
      else conPrintf("Can't load %s\n", name);
    });
    return;
  }
  viewModel(name);
}

function viewModel(name: string) {
  const m = modForName(name, false);
  if (m === null) {
    conPrintf("Can't load %s\n", name);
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
