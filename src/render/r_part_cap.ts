// Origin: Icaro
// The adaptive particle cap (web-only). While frames come slower than they
// should, the scripted particles' limit comes down from what is live, and it
// goes back up as they keep up, so a phone loses some of an effect instead of
// its frame rate. r_part_maxparticles still sizes the pool and is never
// exceeded.
//
// It runs vid_dynres.ts's controller on a state of its own: the same estimate
// of the refresh interval, settle time and doubling delay before it grows
// again, and the same judgement at the lowest step: if frames there are no
// faster, particles weren't the cause and the full limit comes back.
//
// A step down first only refuses new particles. If frames are still slow when
// the next one is taken, what the last limit hasn't cleared by then is dropped.
// A step up that fails goes back to the limit that held, not below it.
// With vid_dynres 1 both react to the same slow frames.

import { cvarRegisterVariable } from "../core/console/cvar.ts";
import {
  PScript_ParticleCount,
  PScript_SetParticleLimit,
  PScript_TrimParticles,
} from "../core/client/part_script.ts";
import { vid_state } from "../platform/vid_state.ts";
import {
  DynRes_NewState,
  DynRes_Sample,
  DYNRES_TOUCH_REFRESH,
} from "./vid_dynres.ts";

/**
 * r_part_adaptive: 0 off, 1 on touch-primary devices (the default), 2 on
 * everywhere. Archived.
 */
export const r_part_adaptive = {
  name: "r_part_adaptive",
  string: "1",
  value: 1,
  archive: true,
};

/** The lowest limit: all id's Quake ever had (WinQuake/r_part.c MAX_PARTICLES) */
export const PARTCAP_MIN = 2048;
/** Each step down keeps this share of the particles */
const PARTCAP_STEP = 0.6;
/** Steps down: enough to bring the default pool of 65536 to PARTCAP_MIN */
const PARTCAP_LEVELS = 7;

const state = DynRes_NewState();
/** the limit of each level; level 0 has none */
const limits = new Int32Array(PARTCAP_LEVELS + 1);

export function R_PartCapInit(): void {
  cvarRegisterVariable(r_part_adaptive);
}

/**
 * Once a frame, with VID_DynResFrame's arguments: `hold` (DynRes_Held) keeps
 * the full limit, so timedemos draw the same particles every run.
 */
export function R_PartCapFrame(
  maxfps: number,
  hold: boolean,
  now: number,
): void {
  const touch = vid_state.touch_primary === true;
  const mode = r_part_adaptive.value;
  if (hold === true || mode === 0 || (mode === 1 && touch === false)) {
    state.level = 0;
    state.last = 0;
    state.probeAt = 0;
    PScript_SetParticleLimit(Infinity);
    return;
  }

  // so few particles aren't what slows a frame
  if (state.level === 0 && PScript_ParticleCount() <= PARTCAP_MIN) {
    state.slow = 0;
    state.slowFrames = 0;
  }

  const from = state.level;
  // a step up still on trial
  const probing = state.probeAt !== 0;
  const level = DynRes_Sample(
    state,
    now,
    maxfps,
    touch ? DYNRES_TOUCH_REFRESH : 0,
    PARTCAP_LEVELS,
  );
  if (level === -1) return;
  if (level === 0) {
    PScript_SetParticleLimit(Infinity);
    return;
  }
  if (level > from && probing === false) {
    // from what is live, then from the last limit, whatever is live by now
    let last = PScript_ParticleCount();
    if (from > 0) {
      last = limits[from];
      // refusing spawns wasn't enough
      PScript_TrimParticles(last);
    }
    limits[level] = Math.max(PARTCAP_MIN, Math.floor(PARTCAP_STEP * last));
  }
  PScript_SetParticleLimit(limits[level]);
}
