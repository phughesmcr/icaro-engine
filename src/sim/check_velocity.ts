// Origin: WinQuake/sv_phys.c
// SV_CheckVelocity, which the server's physics (src/server/physics.ts) and
// CSQC's entities both run.

import { conPrintf } from "../console/print.ts";
import { vectorScale } from "./mathlib.ts";
import {
  sv_gameplayfix_maxvelocitylength,
  sv_maxvelocity,
} from "./phys_cvars.ts";
import { worldDeps } from "./world.ts";
import type { Edict } from "../vm/progs.ts";

/** @see WinQuake/sv_phys.c SV_CheckVelocity */
export function svCheckVelocity(ent: Edict): void {
  const lengthFix = sv_gameplayfix_maxvelocitylength.value !== 0;
  // bound velocity
  for (let i = 0; i < 3; i++) {
    if (Number.isNaN(ent.v.velocity[i])) {
      conPrintf(
        "Got a NaN velocity on %s\n",
        worldDeps.prGetString(ent.v.classname),
      );
      ent.v.velocity[i] = 0;
    }

    if (Number.isNaN(ent.v.origin[i])) {
      conPrintf(
        "Got a NaN origin on %s\n",
        worldDeps.prGetString(ent.v.classname),
      );
      ent.v.origin[i] = 0;
    }

    if (lengthFix) {
      continue;
    }

    if (ent.v.velocity[i] > sv_maxvelocity.value) {
      ent.v.velocity[i] = sv_maxvelocity.value;
    } else if (ent.v.velocity[i] < -sv_maxvelocity.value) {
      ent.v.velocity[i] = -sv_maxvelocity.value;
    }
  }

  if (lengthFix) {
    // Not in id's: bug #31 (sv_gameplayfix_maxvelocitylength). id clamps each
    // component, so a diagonal can reach sv_maxvelocity * sqrt(3) and a low
    // setting bends the direction of a fast entity. Scale the vector instead.
    const v = ent.v.velocity;
    const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (length > sv_maxvelocity.value) {
      vectorScale(v, sv_maxvelocity.value / length, v);
    }
  }
}
