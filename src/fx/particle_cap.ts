// Origin: Icaro
// The adaptive particle cap (web-only). While frames come slower than they
// should, the scripted particles' limit comes down from what is live, and it
// goes back up as they keep up, so a phone loses some of an effect instead of
// its frame rate. r_part_maxparticles still sizes the pool and is never
// exceeded.
//
// Dynamic resolution's controller (util/dynres.ts), on a state of its own, says when to step: the
// same estimate of the refresh interval, settle time and doubling delay before
// it grows again. Not its judgement at the lowest step, which compares with
// the frames that began the descent: particles can still be building up then.
// While frames stay slow the limit stays at PARTCAP_MIN, whatever the cause.
//
// A step down lowers the limit, which only refuses new particles. If frames
// are still slow at the next one with more than the limit live, those are
// dropped and the limit stays. A step up raises the limit by one step; one
// that fails goes back to the limit that held. With vid_dynres 1 both react to
// the same slow frames.

import { cvarRegisterVariable } from "../console/cvar.ts";
import {
  pscriptParticleCount,
  pscriptSetParticleLimit,
  pscriptTrimParticles,
  r_part_maxparticles,
} from "./particle_script.ts";
import { vidState } from "../platform/vid_state.ts";
import {
  DYNRES_TOUCH_REFRESH,
  dynresNewState,
  dynresSample,
} from "../util/dynres.ts";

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
/** its level counts the steps down not yet undone, 0 with no limit */
const state = dynresNewState();
let limit = Infinity;
/** the limit before the last step up, which a failed one goes back to */
let held = Infinity;

function setLimit(n: number): void {
  limit = n;
  pscriptSetParticleLimit(n);
}

export function partCapInit(): void {
  cvarRegisterVariable(r_part_adaptive);
}

/**
 * Once a frame, with vidDynResFrame's arguments: `hold` (dynresHeld) keeps
 * the full limit, so timedemos draw the same particles every run.
 */
export function partCapFrame(
  maxfps: number,
  hold: boolean,
  now: number,
): void {
  if (vidState.holdAdaptive) {
    state.last = 0;
    return;
  }
  const touch = vidState.touchPrimary === true;
  const mode = r_part_adaptive.value;
  if (hold === true || mode === 0 || (mode === 1 && touch === false)) {
    state.level = 0;
    state.last = 0;
    state.probeAt = 0;
    setLimit(Infinity);
    return;
  }

  const live = pscriptParticleCount();
  // so few particles aren't what slows a frame
  if (state.level === 0 && live <= PARTCAP_MIN) {
    state.slow = 0;
    state.slowFrames = 0;
  }

  const from = state.level;
  // a step up still on trial
  const probing = state.probeAt !== 0;
  const level = dynresSample(
    state,
    now,
    maxfps,
    touch ? DYNRES_TOUCH_REFRESH : 0,
    Infinity, // no lowest step
  );
  if (level === -1) return;

  if (level > from) {
    if (probing) {
      setLimit(held);
    } else if (live > limit) {
      // refusing spawns wasn't enough
      pscriptTrimParticles(limit);
      state.level = from;
    } else {
      const base = limit === Infinity ? live : limit;
      setLimit(Math.max(PARTCAP_MIN, Math.floor(PARTCAP_STEP * base)));
    }
    return;
  }

  held = limit;
  const next = Math.floor(limit / PARTCAP_STEP);
  if (next >= r_part_maxparticles.value) {
    state.level = 0;
    setLimit(Infinity);
  } else {
    state.level = Math.max(1, level);
    setLimit(next);
  }
}
