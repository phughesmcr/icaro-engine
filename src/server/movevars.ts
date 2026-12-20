// Origin: Icaro
// The movevars the server sends clients and steps its own pmove by.

import {
  NQFIX_MAXVELOCITY_LENGTH,
  sv_gameplayfix_maxvelocitylength,
  sv_gravity,
  sv_maxvelocity,
} from "../sim/phys_cvars.ts";
import type { Movevars } from "../sim/pmove/pmove_state.ts";
import {
  pm_bunnyspeedcap,
  sv_accelerate,
  sv_edgefriction,
  sv_friction,
  sv_maxspeed,
  sv_predict_waterdrag,
  sv_stopspeed,
  sv_waterfriction,
} from "../sim/server_cvars.ts";
import { svPmoveLevel } from "./pmove_driver.ts";

/** id1 WaterMove's drag per water level, for the client's pmove */
const WATERDRAG = 0.8;

/** The water drag clients predict: WATERDRAG or 0 (sv_predict_waterdrag) */
export function svPredictedWaterdrag(): number {
  const set = sv_predict_waterdrag.value;
  if (set < 0) return svPmoveLevel.waterdrag ? WATERDRAG : 0;
  return set !== 0 ? WATERDRAG : 0;
}

// Fixes for bugs on Quake Info Pool's list (quake-info-pool.net/q1/bugs.htm).
// The ones that old content doesn't depend on are always on: a player on a
// monster or box is grounded, a crease keeps the speed of a slide, and a toss
// that crosses the waterline splashes. The ones that change fast launches or
// strafe-jumping are cvars, off by default. The cvars that change player
// movement are also in _movevars (the mask svMovefixMask builds), so
// pmove.ts's NetQuake prediction agrees.

/**
 * The movement fixes that are on, as the NQFIX_* mask _movevars sends:
 * sv_gameplayfix_maxvelocitylength if set
 */
export function svMovefixMask(): number {
  return sv_gameplayfix_maxvelocitylength.value !== 0 ?
    NQFIX_MAXVELOCITY_LENGTH :
    0;
}

/**
 * Fills vars with the server's movevars, as _movevars sends them and the
 * server's own pmove steps move by (pmove_driver.ts): one source for both
 * sides. entgravity is 1 here; a pmove step sets the player's own.
 * altnoclip is left 0 (client_think.ts's sv_altnoclip, for the NQ arms only):
 * svWriteMovevars sets it.
 */
export function svFillMovevars(vars: Movevars): Movevars {
  vars.gravity = sv_gravity.value;
  vars.stopspeed = sv_stopspeed.value;
  vars.maxspeed = sv_maxspeed.value;
  vars.spectatormaxspeed = 500; // no cvar in NQ
  vars.accelerate = sv_accelerate.value;
  vars.airaccelerate = 0.7; // no cvar in NQ
  vars.wateraccelerate = 10; // no cvar in NQ
  vars.friction = sv_friction.value;
  vars.waterfriction = sv_waterfriction.value;
  vars.entgravity = 1.0;
  vars.edgefriction = sv_edgefriction.value;
  vars.maxvelocity = sv_maxvelocity.value;
  vars.altnoclip = 0;
  vars.gameplayfix = svMovefixMask();
  vars.bunnyspeedcap = pm_bunnyspeedcap.value;
  vars.waterdrag = 0; // the server's QuakeC drags; only the client predicts it
  return vars;
}
