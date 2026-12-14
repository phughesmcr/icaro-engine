// Origin: WinQuake/sv_main.c
// Looking up a precached model.

import { sysError } from "../platform/sys.ts";
import { MAX_MODELS } from "../sim/engine_defs.ts";
import { sv } from "./state.ts";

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

  sysError("SV_ModelIndex: model " + name + " not precached");
  return 0;
}
