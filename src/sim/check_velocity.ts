// Origin: WinQuake/sv_phys.c
// SV_CheckVelocity, which the server's physics (src/server/physics.ts) and
// CSQC's entities both run, and its clamp, which pmove's step runs too.

import { conPrintf } from "../console/print.ts";
import { vectorScale } from "./mathlib.ts";
import type { Vec3Write } from "./mathlib.ts";
import {
  sv_gameplayfix_maxvelocitylength,
  sv_maxvelocity,
} from "./phys_cvars.ts";
import { worldDeps } from "./world_deps.ts";
import type { Edict } from "../vm/edict_mem.ts";

/**
 * SV_CheckVelocity's clamp, on any velocity and origin: a NaN or infinite
 * component of either becomes 0 (id's IS_NAN is true of both), then the
 * velocity is bound to `maxvelocity`, by component or, with `lengthFix`, by
 * length. Returns the components it cleared: bit i for velocity[i], bit 3 + i
 * for origin[i]. svCheckVelocity and pmove's step both run it.
 * @see WinQuake/sv_phys.c SV_CheckVelocity
 */
export function clampVelocity(
  velocity: Vec3Write,
  origin: Vec3Write,
  maxvelocity: number,
  lengthFix: boolean,
): number {
  let nan = 0;
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(velocity[i])) {
      nan |= 1 << i;
      velocity[i] = 0;
    }

    if (!Number.isFinite(origin[i])) {
      nan |= 8 << i;
      origin[i] = 0;
    }

    if (lengthFix) {
      continue;
    }

    if (velocity[i] > maxvelocity) {
      velocity[i] = maxvelocity;
    } else if (velocity[i] < -maxvelocity) {
      velocity[i] = -maxvelocity;
    }
  }

  if (lengthFix) {
    // Not in id's: bug #31 (sv_gameplayfix_maxvelocitylength). id clamps each
    // component, so a diagonal can reach sv_maxvelocity * sqrt(3) and a low
    // setting bends the direction of a fast entity. Scale the vector instead.
    const length = Math.sqrt(
      velocity[0] * velocity[0] + velocity[1] * velocity[1] +
        velocity[2] * velocity[2],
    );
    if (length > maxvelocity) {
      vectorScale(velocity, maxvelocity / length, velocity);
    }
  }
  return nan;
}

/** @see WinQuake/sv_phys.c SV_CheckVelocity */
export function svCheckVelocity(ent: Edict): void {
  const nan = clampVelocity(
    ent.v.velocity,
    ent.v.origin,
    sv_maxvelocity.value,
    sv_gameplayfix_maxvelocitylength.value !== 0,
  );
  if (nan === 0) return;
  // in id's order: each component's velocity, then its origin
  for (let i = 0; i < 3; i++) {
    if ((nan & (1 << i)) !== 0) {
      conPrintf(
        "Got a NaN velocity on %s\n",
        worldDeps.prGetString(ent.v.classname),
      );
    }
    if ((nan & (8 << i)) !== 0) {
      conPrintf(
        "Got a NaN origin on %s\n",
        worldDeps.prGetString(ent.v.classname),
      );
    }
  }
}
