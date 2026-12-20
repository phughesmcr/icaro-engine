// Origin: WinQuake/host_cmd.c
// Server. The viewthing entity the view* commands step through a model's
// frames.

import { conPrintf } from "../../console/print.ts";
import { prEdictNum } from "../../vm/edict_mem.ts";
import { prGetString } from "../../vm/progs_strings.ts";
import { sv } from "../state.ts";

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
 * The server's half of the view* commands (host/commands/model_viewer.ts): steps the viewthing's frame by
 * value, or sets it to value, held to its model's frames (numframes, by model
 * index, from the models the page has: viewmodel swaps them there). Null with
 * no viewthing on the map.
 * @see WinQuake/host_cmd.c Host_Viewframe_f, Host_Viewnext_f, Host_Viewprev_f
 */
export function svViewthingFrame(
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
