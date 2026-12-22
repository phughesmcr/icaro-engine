// Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_cmds.c
// The box setmodel gives an entity: a brush model's clip box, an alias model's
// +/-16 as id's, or its real bounds under sv_gameplayfix_setmodelrealbox.
// The server's setmodel and the client QuakeC's share it.

import { sv_gameplayfix_setmodelrealbox } from "../phys_cvars.ts";
import { vectorSubtract } from "../mathlib.ts";
import { mod_alias, mod_brush, type Model } from "./types.ts";

/** id's box for every alias model (Mod_LoadAliasModel: "FIXME: do this right") */
const ALIAS_BOX_MINS = new Float32Array([-16, -16, -16]);
const ALIAS_BOX_MAXS = new Float32Array([16, 16, 16]);

/**
 * Copies the box setmodel gives an entity with `mod` into mins, maxs and size.
 * A brush model gives its clip box (johnfitz, "correct physics cullboxes for
 * bmodels"), and a sprite its size. An alias model, IQM and MD5 included, gives
 * id's +/-16, which a mod written for id's engine counts on when it calls
 * setmodel without setsize; sv_gameplayfix_setmodelrealbox 1 gives its real
 * bounds, as QuakeSpasm and Ironwail do always.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_sv_setmodel
 */
export function modSetmodelBox(
  mod: Model,
  mins: Float32Array,
  maxs: Float32Array,
  size: Float32Array,
): void {
  let boxMins: Float32Array = mod.mins;
  let boxMaxs: Float32Array = mod.maxs;
  if (mod.type === mod_brush) {
    boxMins = mod.clipmins;
    boxMaxs = mod.clipmaxs;
  } else if (
    mod.type === mod_alias && sv_gameplayfix_setmodelrealbox.value === 0
  ) {
    boxMins = ALIAS_BOX_MINS;
    boxMaxs = ALIAS_BOX_MAXS;
  }
  for (let i = 0; i < 3; i++) {
    mins[i] = boxMins[i];
    maxs[i] = boxMaxs[i];
  }
  vectorSubtract(maxs, mins, size);
}
