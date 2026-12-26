// Origin: WinQuake/view.c; QW/client/view.c; QuakeSpasm Quake/view.c; Ironwail Quake/view.c; Quakespasm-Spiked Quake/view.c
// player eye positioning

import { SERVER_OK, URL_SAFE } from "../../platform/trust.ts";
import {
  LERP_FINISH,
  PITCH,
  ROLL,
  STAT_HEALTH,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
  YAW,
} from "../../sim/limits.ts";
import { msgReadByte, msgReadCoord } from "../../net/msg_read.ts";
import { cmdAddCommand, cmdArgv } from "../../console/cmd.ts";
import {
  cvarRegisterVariable,
  cvarSet,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import {
  anglemod,
  angleVectors,
  dotProduct,
  M_PI,
  vectorAdd,
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import type { Vec3Read, Vec3Write } from "../../sim/mathlib.ts";
import { rRefdef } from "../../render/frontend/refdef.ts";
import {
  cl,
  clEntities,
  cls,
  CSHIFT_BONUS,
  CSHIFT_CONTENTS,
  CSHIFT_DAMAGE,
  CSHIFT_POWERUP,
  NUM_CSHIFTS,
} from "../session.ts";
import { cl_forwardspeed, lookspring } from "../cvars.ts";
import { fogFillFrame } from "../../render/frontend/fog.ts";
import { conState } from "../../console/console_state.ts";
import { scr_viewsize } from "../cvars.ts";
import { gameClientState } from "../../host/game_client.ts";
import {
  cl_nopred,
  clGetPredictedPlayer,
  clGetValidSequence,
  clPortalRoll,
  clServerInStep,
  clSimangles,
  clSimorg,
  clSimsmooth,
  clSimvel,
} from "../predict/prediction.ts";
import { PF_NOCLIP } from "../../net/protocol/protocol_defs.ts";
import { isXRActive } from "../../platform/vid_state.ts";
import { clFrame, vBlend } from "../frame.ts";
import { clState } from "../client_state.ts";
import { chaseUpdate } from "./chase.ts";

// The view is allowed to move slightly from it's true position for bobbing,
// but if it exceeds 8 pixels linear distance (spherical, not box), the list of
// entities sent from the server may not include everything in the pvs, especially
// when crossing a water boudnary.

const lcd_x = new Cvar("lcd_x", "0");
const lcd_yaw = new Cvar("lcd_yaw", "0");

const scr_ofsx = new Cvar("scr_ofsx", "0", false);
const scr_ofsy = new Cvar("scr_ofsy", "0", false);
const scr_ofsz = new Cvar("scr_ofsz", "0", false);

import { cl_rollangle, cl_rollspeed, vCalcRoll } from "../../sim/view_roll.ts";
import { hostState } from "../../host/host_state.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LAVA,
  CONTENTS_SKY,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
} from "../../sim/model/bspfile.ts";

// Ironwail view.c and gl_screen.c archive cl_bob, the gl_cshiftpercent cvars,
// cl_rollangle and fov; id and QuakeSpasm do not
const cl_bob = new Cvar("cl_bob", "0.02", true, false, URL_SAFE);
const cl_bobcycle = new Cvar("cl_bobcycle", "0.6", false, false, URL_SAFE);
const cl_bobup = new Cvar("cl_bobup", "0.5", false, false, URL_SAFE);

const v_kicktime = new Cvar("v_kicktime", "0.5", false, false, URL_SAFE);
const v_kickroll = new Cvar("v_kickroll", "0.6", false, false, URL_SAFE);
const v_kickpitch = new Cvar("v_kickpitch", "0.6", false, false, URL_SAFE);

const v_iyaw_cycle = new Cvar("v_iyaw_cycle", "2", false);
const v_iroll_cycle = new Cvar("v_iroll_cycle", "0.5", false);
const v_ipitch_cycle = new Cvar("v_ipitch_cycle", "1", false);
const v_iyaw_level = new Cvar("v_iyaw_level", "0.3", false);
const v_iroll_level = new Cvar("v_iroll_level", "0.1", false);
const v_ipitch_level = new Cvar("v_ipitch_level", "0.3", false);

const v_idlescale = new Cvar("v_idlescale", "0", false, false, URL_SAFE);

export const crosshair = new Cvar("crosshair", "0", true, false, URL_SAFE); // view.c: "0", archived

const gl_cshiftpercent = new Cvar(
  "gl_cshiftpercent",
  "100",
  true,
  false,
  URL_SAFE,
);
// QuakeSpasm: per-type percentages, applied on top of gl_cshiftpercent
const gl_cshiftpercent_contents = new Cvar(
  "gl_cshiftpercent_contents",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_damage = new Cvar(
  "gl_cshiftpercent_damage",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_bonus = new Cvar(
  "gl_cshiftpercent_bonus",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_powerup = new Cvar(
  "gl_cshiftpercent_powerup",
  "100",
  true,
  false,
  URL_SAFE,
);
// indexed by CSHIFT_CONTENTS, CSHIFT_DAMAGE, CSHIFT_BONUS, CSHIFT_POWERUP
/** @see QuakeSpasm Quake/view.c cshiftpercent_cvars */
const cshiftpercentCvars = [
  gl_cshiftpercent_contents,
  gl_cshiftpercent_damage,
  gl_cshiftpercent_bonus,
  gl_cshiftpercent_powerup,
];

// FitzQuake/Ironwail v_gunkick: 0 no kick, 1 id's kick, 2 kick lerped
// between server updates. Defaults to 2, as Ironwail.
export const v_gunkick = new Cvar("v_gunkick", "2", true, false, URL_SAFE); //johnfitz
// QuakeSpasm/Ironwail (from MarkV): 1 keeps id's gun position fudging below.
// Deviation: they default it to 0, which drops the fudge; 1 keeps id's view.
export const r_viewmodel_quake = new Cvar(
  "r_viewmodel_quake",
  "1",
  true,
  false,
  URL_SAFE,
);

//johnfitz -- copied from cl.punchangle. 0 is current, 1 is previous value.
// Never the same unless the map just loaded. v_punchtime is Ironwail's
// cl.punchtime, kept here because ClientState lives in client.ts.
/** @see QuakeSpasm Quake/view.c v_punchangles */
const vPunchangles = [new Float32Array(3), new Float32Array(3)];
let vPunchtime = 0;

/** @see WinQuake/view.c v_dmg_time */
let vDmgTime = 0;
/** @see WinQuake/view.c v_dmg_roll */
let vDmgRoll = 0;
/** @see WinQuake/view.c v_dmg_pitch */
let vDmgPitch = 0;

// Reused by every vParseDamage
const _damageFrom = new Float32Array(3);
const _damageForward = new Float32Array(3);
const _damageRight = new Float32Array(3);
const _damageUp = new Float32Array(3);
const _damageAngles = new Float32Array(3);

// Reused by vCalcRefdef, which runs every frame
const _calcrefdefForward = new Float32Array(3);
const _calcrefdefRight = new Float32Array(3);
const _calcrefdefUp = new Float32Array(3);
const _calcrefdefAngles = new Float32Array(3);
const _calcrefdefOrigin = new Float32Array(3);

/**
 * True when the view should follow the QuakeWorld-style predicted state
 * (clSimorg/clSimangles/clSimvel). Those are only written by
 * clPredictMove, which doesn't run with a local server in step with the
 * client (clServerInStep) or during demo
 * playback, or with the view on a camera rather than the local player; there
 * the view uses clEntities[cl.viewentity] and cl state, as WinQuake's view.c
 * does.
 */
export function vUsePrediction(): boolean {
  // Icaro (no reference): prediction is of the local player, so a camera
  // set by svc_setview shows its own entity's origin, as WinQuake does
  return (clServerInStep() === false) && (cls.demoplayback === false) &&
    (cl_nopred.value === 0) && clState.clPredictionActive &&
    cl.viewentity === cl.playerentity;
}

// vCalcBob
let _bobtime = 0;
let _bob = 0;

/**
 * @param frametime seconds the predicted player's bob goes on by: 0 for a
 * frame's second view, as FTEQW, which goes by cl.time
 * @see WinQuake/view.c V_CalcBob
 */
export function vCalcBob(frametime: number): number {
  // Deliberate deviation, from Ironwail (view.c V_CalcBob): id divides by
  // cl_bobcycle, so "cl_bobcycle 0" made the view NaN.
  if (cl_bobcycle.value === 0) { // Avoid divide-by-zero, don't bob
    return 0;
  }

  if (vUsePrediction() === false) {
    // WinQuake view.c V_CalcBob: phase from cl.time, server velocity,
    // keeps bobbing while airborne
    let cycle = cl.time -
      ((cl.time / cl_bobcycle.value) | 0) * cl_bobcycle.value;
    cycle /= cl_bobcycle.value;
    if (cycle < cl_bobup.value) {
      cycle = M_PI * cycle / cl_bobup.value;
    } else {
      cycle = M_PI + M_PI * (cycle - cl_bobup.value) / (1.0 - cl_bobup.value);
    }

    // bob is proportional to velocity in the xy plane
    // (don't count Z, or jumping messes it up)
    let bob = Math.sqrt(
      cl.velocity[0] * cl.velocity[0] + cl.velocity[1] * cl.velocity[1],
    ) * cl_bob.value;
    bob = bob * 0.3 + bob * 0.7 * Math.sin(cycle);
    if (bob > 4) {
      bob = 4;
    } else if (bob < -7) {
      bob = -7;
    }
    return bob;
  }

  // QuakeWorld returns 0 here for spectators. NetQuake has no client-side
  // spectator state (cl.spectator was never written), so the check is gone.

  // QuakeWorld: when in air, keep returning old bob value; FTEQW does so
  // while paused too
  if (clState.clSimonground === -1 || cl.paused !== 0) {
    return _bob;
  }

  _bobtime += frametime;
  let cycle = _bobtime -
    ((_bobtime / cl_bobcycle.value) | 0) * cl_bobcycle.value;
  cycle /= cl_bobcycle.value;
  if (cycle < cl_bobup.value) {
    cycle = M_PI * cycle / cl_bobup.value;
  } else {
    cycle = M_PI + M_PI * (cycle - cl_bobup.value) / (1.0 - cl_bobup.value);
  }

  // bob is proportional to SIMULATED velocity in the xy plane
  // (don't count Z, or jumping messes it up)
  // QuakeWorld uses cl.simvel for predicted velocity
  _bob = Math.sqrt(clSimvel[0] * clSimvel[0] + clSimvel[1] * clSimvel[1]) *
    cl_bob.value;
  _bob = _bob * 0.3 + _bob * 0.7 * Math.sin(cycle);
  if (_bob > 4) {
    _bob = 4;
  } else if (_bob < -7) {
    _bob = -7;
  }
  return _bob;
}

const v_centermove = new Cvar("v_centermove", "0.15", false, false, URL_SAFE);
const v_centerspeed = new Cvar(
  "v_centerspeed",
  "500",
  false,
  false,
  URL_SAFE,
);

/** @see WinQuake/view.c V_StartPitchDrift */
export function vStartPitchDrift(): void {
  if (cl.laststop === cl.time) {
    return; // something else is keeping it from drifting
  }

  if (cl.nodrift || cl.pitchvel === 0) {
    cl.pitchvel = v_centerspeed.value;
    cl.nodrift = false;
    cl.driftmove = 0;
  }
}

/**
 * From Ironwail (cl_parse.c CL_ParseClientdata): remember the previous
 * punchangle and when it changed, for v_gunkick 2.
 */
export function vUpdatePunchAngles(): void {
  const cur = vPunchangles[0];
  if (
    cur[0] !== cl.punchangle[0] || cur[1] !== cl.punchangle[1] ||
    cur[2] !== cl.punchangle[2]
  ) {
    vPunchangles[1].set(cur);
    cur.set(cl.punchangle);
    vPunchtime = cl.time;
  }
}

/** The weapon kick from Ironwail's V_CalcRefdef (johnfitz v_gunkick) */
export function vAddPunchAngles(angles: Vec3Write): void {
  if (v_gunkick.value === 1) { // original quake kick
    vectorAdd(angles, cl.punchangle, angles);
  } else if (v_gunkick.value === 2) { // lerped kick
    let punchblend = (cl.time - vPunchtime) / 0.1;
    if (punchblend < 0) punchblend = 0;
    if (punchblend > 1) punchblend = 1;

    const prev = vPunchangles[1];
    const cur = vPunchangles[0];
    for (let i = 0; i < 3; i++) {
      angles[i] += prev[i] + (cur[i] - prev[i]) * punchblend;
    }
  }
}

// Ironwail clears these with client_state_t in CL_ClearState
export function vResetPunchAngles(): void {
  vPunchangles[0].fill(0);
  vPunchangles[1].fill(0);
  vPunchtime = 0;
}

/**
 * From Ironwail (view.c), called by CL_Disconnect: clear the screen blend and
 * damage kick so they don't linger after a disconnect.
 * @see Ironwail Quake/view.c V_ResetEffects
 */
export function vResetEffects(): void {
  cshiftEmpty.percent = 0;
  vBlend.fill(0);
  vDmgTime = 0;
  vDmgRoll = 0;
  vDmgPitch = 0;
}

/** @see WinQuake/view.c V_StopPitchDrift */
export function vStopPitchDrift(): void {
  cl.laststop = cl.time;
  cl.nodrift = true;
  cl.pitchvel = 0;
}

/**
 * Moves the client pitch angle towards cl.idealpitch sent by the server.
 *
 * If the user is adjusting pitch manually, either with lookup/lookdown or
 * klook and keyboard, pitch drifting is constantly stopped. With mlook or
 * freelook, mouse motion stops it.
 *
 * Drifting is enabled when the center view key is hit, mlook is released and
 * lookspring is non 0, or when the player has run forward for v_centermove
 * seconds with lookspring non 0
 * @see WinQuake/view.c V_DriftPitch
 */
function vDriftPitch() {
  if (hostState.noclipAnglehack || !cl.onground || cls.demoplayback) {
    cl.driftmove = 0;
    cl.pitchvel = 0;
    return;
  }

  // don't count small mouse motion
  if (cl.nodrift) {
    if (Math.abs(cl.cmd.forwardmove) < cl_forwardspeed.value) {
      cl.driftmove = 0;
    } else {
      cl.driftmove += hostTiming.hostFrametime;
    }

    // Ironwail: only with lookspring, since freelook stops the drift only
    // while the mouse moves
    if (cl.driftmove > v_centermove.value && lookspring.value !== 0) {
      vStartPitchDrift();
    }

    return;
  }

  const delta = cl.idealpitch - cl.viewangles[PITCH];

  if (delta === 0) {
    cl.pitchvel = 0;
    return;
  }

  let move = hostTiming.hostFrametime * cl.pitchvel;
  cl.pitchvel += hostTiming.hostFrametime * v_centerspeed.value;

  if (delta > 0) {
    if (move > delta) {
      cl.pitchvel = 0;
      move = delta;
    }

    cl.viewangles[PITCH] += move;
  } else if (delta < 0) {
    if (move > -delta) {
      cl.pitchvel = 0;
      move = -delta;
    }

    cl.viewangles[PITCH] -= move;
  }
}

// PALETTE FLASHES

/** @see WinQuake/view.c cshift_empty */
export const cshiftEmpty = { destcolor: [130, 80, 50], percent: 0 };
/** @see WinQuake/view.c cshift_water */
const cshiftWater = { destcolor: [130, 80, 50], percent: 128 };
/** @see WinQuake/view.c cshift_slime */
const cshiftSlime = { destcolor: [0, 25, 5], percent: 150 };
/** @see WinQuake/view.c cshift_lava */
const cshiftLava = { destcolor: [255, 80, 0], percent: 150 };

export const v_gamma = new Cvar("gamma", "1", true, false, URL_SAFE);
/** QuakeSpasm gl_vidsdl.c vid_contrast; gamma.ts applies both. */
export const v_contrast = new Cvar("contrast", "1", true, false, URL_SAFE);

const gammatable = new Uint8Array(256);

/** @see WinQuake/view.c BuildGammaTable */
function buildGammaTable(g: number): void {
  if (g === 1.0) {
    for (let i = 0; i < 256; i++) {
      gammatable[i] = i;
    }
    return;
  }

  for (let i = 0; i < 256; i++) {
    let inf = (255 * Math.pow((i + 0.5) / 255.5, g) + 0.5) | 0;
    if (inf < 0) {
      inf = 0;
    }
    if (inf > 255) {
      inf = 255;
    }
    gammatable[i] = inf;
  }
}

// vCheckGamma
let _oldgammavalue = 0;

/** @see WinQuake/view.c V_CheckGamma */
function vCheckGamma() {
  if (v_gamma.value === _oldgammavalue) {
    return false;
  }
  _oldgammavalue = v_gamma.value;

  buildGammaTable(v_gamma.value);
  // vid.recalcRefdef = 1;  // force a surface cache flush

  return true;
}

/** @see WinQuake/view.c V_ParseDamage */
export function vParseDamage(): void {
  const armor = msgReadByte();
  const blood = msgReadByte();
  const from = _damageFrom;
  for (let i = 0; i < 3; i++) {
    from[i] = msgReadCoord();
  }

  // Quakespasm-Spiked V_ParseDamage: the client program may take the hit
  const csqc = clState.csqcParseDamage;
  if (csqc !== null && csqc(armor, blood, from[0], from[1], from[2]) === true) {
    return;
  }

  let count = blood * 0.5 + armor * 0.5;
  if (count < 10) {
    count = 10;
  }

  cl.faceanimtime = cl.time + 0.2; // put sbar face into pain frame

  cl.cshifts[CSHIFT_DAMAGE].percent += 3 * count;
  if (cl.cshifts[CSHIFT_DAMAGE].percent < 0) {
    cl.cshifts[CSHIFT_DAMAGE].percent = 0;
  }
  if (cl.cshifts[CSHIFT_DAMAGE].percent > 150) {
    cl.cshifts[CSHIFT_DAMAGE].percent = 150;
  }

  if (armor > blood) {
    cl.cshifts[CSHIFT_DAMAGE].destcolor[0] = 200;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[1] = 100;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[2] = 100;
  } else if (armor !== 0) {
    cl.cshifts[CSHIFT_DAMAGE].destcolor[0] = 220;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[1] = 50;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[2] = 50;
  } else {
    cl.cshifts[CSHIFT_DAMAGE].destcolor[0] = 255;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[1] = 0;
    cl.cshifts[CSHIFT_DAMAGE].destcolor[2] = 0;
  }

  // calculate view angle kicks
  // QuakeWorld uses predicted origin and angles; WinQuake uses
  // clEntities[cl.viewentity] (the only valid state without prediction)
  const usePrediction = vUsePrediction();
  const ent = clEntities[cl.viewentity];

  vectorSubtract(from, usePrediction ? clSimorg : ent.origin, from);
  vectorNormalize(from);

  const forward = _damageForward;
  const right = _damageRight;
  const up = _damageUp;
  // The angles of the view the hit is felt in, as FTEQW's simangles, with the
  // pitch and the model's roll as id has them in the model. The model itself
  // has a third of the pitch, and one the view has just moved to (svc_setview)
  // still has its own angles.
  const angles = _damageAngles;
  angles[PITCH] = -cl.viewangles[PITCH];
  angles[YAW] = cl.viewangles[YAW];
  angles[ROLL] = ent.angles[ROLL];
  angleVectors(usePrediction ? clSimangles : angles, forward, right, up);

  let side = dotProduct(from, right);
  vDmgRoll = count * side * v_kickroll.value;

  side = dotProduct(from, forward);
  vDmgPitch = count * side * v_kickpitch.value;

  vDmgTime = v_kicktime.value;
}

/** @see WinQuake/view.c V_cshift_f */
function vCshiftF() {
  cshiftEmpty.destcolor[0] = parseInt(cmdArgv(1)) || 0;
  cshiftEmpty.destcolor[1] = parseInt(cmdArgv(2)) || 0;
  cshiftEmpty.destcolor[2] = parseInt(cmdArgv(3)) || 0;
  cshiftEmpty.percent = parseInt(cmdArgv(4)) || 0;
}

/**
 * When you run over an item, the server sends this command
 * @see WinQuake/view.c V_BonusFlash_f
 */
function vBonusFlashF() {
  cl.cshifts[CSHIFT_BONUS].destcolor[0] = 215;
  cl.cshifts[CSHIFT_BONUS].destcolor[1] = 186;
  cl.cshifts[CSHIFT_BONUS].destcolor[2] = 69;
  cl.cshifts[CSHIFT_BONUS].percent = 50;
}

// vSetContentsColor
//
// Underwater, lava, etc each has a color shift

/** @see WinQuake/view.c V_SetContentsColor */
export function vSetContentsColor(contents: number): void {
  switch (contents) {
    case CONTENTS_EMPTY:
    case CONTENTS_SOLID:
    // Deviation (FitzQuake/QuakeSpasm): id's C falls to the default case
    // and gives the water tint inside sky brushes. No blend in sky.
    case CONTENTS_SKY: //johnfitz -- no blend in sky
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshiftEmpty.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshiftEmpty.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshiftEmpty.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshiftEmpty.percent;
      break;
    case CONTENTS_LAVA:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshiftLava.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshiftLava.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshiftLava.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshiftLava.percent;
      break;
    case CONTENTS_SLIME:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshiftSlime.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshiftSlime.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshiftSlime.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshiftSlime.percent;
      break;
    default:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshiftWater.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshiftWater.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshiftWater.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshiftWater.percent;
  }
}

/**
 * view.c V_CalcPowerupCshift. The item bits' tints are the game's
 * (GameClient.powerupCshift; Quake: client.ts).
 * @see WinQuake/view.c V_CalcPowerupCshift
 */
function vCalcPowerupCshift() {
  const client = gameClientState.client;
  if (client !== null) {
    client.powerupCshift(cl.items, cl.cshifts[CSHIFT_POWERUP]);
  } else {
    cl.cshifts[CSHIFT_POWERUP].percent = 0;
  }
}

/**
 * @see WinQuake/view.c V_CalcBlend
 * @see Ironwail Quake/view.c V_CalcBlend
 */
export function vCalcBlend(): void {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  for (let j = 0; j < NUM_CSHIFTS; j++) {
    if (gl_cshiftpercent.value === 0) {
      continue;
    }

    // QuakeSpasm/Ironwail (johnfitz): only the leaf contents' colour shift
    // during intermission, so a powerup or damage tint doesn't stay over it
    if (cl.intermission !== 0 && j !== CSHIFT_CONTENTS) {
      continue;
    }

    let a2 = ((cl.cshifts[j].percent * gl_cshiftpercent.value) / 100.0) / 255.0;
    // QuakeSpasm -- also scale by the specific gl_cshiftpercent_* cvar
    a2 *= cshiftpercentCvars[j].value / 100.0;

    if (a2 === 0) {
      continue;
    }
    a = a + a2 * (1 - a);
    a2 = a2 / a;
    r = r * (1 - a2) + cl.cshifts[j].destcolor[0] * a2;
    g = g * (1 - a2) + cl.cshifts[j].destcolor[1] * a2;
    b = b * (1 - a2) + cl.cshifts[j].destcolor[2] * a2;
  }

  vBlend[0] = r / 255.0;
  vBlend[1] = g / 255.0;
  vBlend[2] = b / 255.0;
  vBlend[3] = a;
  if (vBlend[3] > 1) {
    vBlend[3] = 1;
  }
  if (vBlend[3] < 0) {
    vBlend[3] = 0;
  }
}

/** @see WinQuake/view.c V_UpdatePalette */
export function vUpdatePalette(): void {
  vCalcPowerupCshift();

  let _new = false;

  for (let i = 0; i < NUM_CSHIFTS; i++) {
    if (cl.cshifts[i].percent !== cl.prevCshifts[i].percent) {
      _new = true;
      cl.prevCshifts[i].percent = cl.cshifts[i].percent;
    }

    for (let j = 0; j < 3; j++) {
      if (cl.cshifts[i].destcolor[j] !== cl.prevCshifts[i].destcolor[j]) {
        _new = true;
        cl.prevCshifts[i].destcolor[j] = cl.cshifts[i].destcolor[j];
      }
    }
  }

  // drop the damage value
  cl.cshifts[CSHIFT_DAMAGE].percent -= hostTiming.hostFrametime * 150;
  if (cl.cshifts[CSHIFT_DAMAGE].percent <= 0) {
    cl.cshifts[CSHIFT_DAMAGE].percent = 0;
  }

  // drop the bonus value
  cl.cshifts[CSHIFT_BONUS].percent -= hostTiming.hostFrametime * 100;
  if (cl.cshifts[CSHIFT_BONUS].percent <= 0) {
    cl.cshifts[CSHIFT_BONUS].percent = 0;
  }

  const force = vCheckGamma();
  if (!_new && !force) {
    return;
  }

  vCalcBlend();
}

// VIEW RENDERING

function angledelta(a: number): number {
  let result = anglemod(a);
  if (result > 180) {
    result -= 360;
  }
  return result;
}

// calcGunAngle
let _gunOldyaw = 0;
let _gunOldpitch = 0;

/** @see WinQuake/view.c CalcGunAngle */
function calcGunAngle() {
  let yaw = rRefdef.viewangles[YAW];
  let pitch = -rRefdef.viewangles[PITCH];

  yaw = angledelta(yaw - rRefdef.viewangles[YAW]) * 0.4;
  if (yaw > 10) {
    yaw = 10;
  }
  if (yaw < -10) {
    yaw = -10;
  }
  pitch = angledelta(-pitch - rRefdef.viewangles[PITCH]) * 0.4;
  if (pitch > 10) {
    pitch = 10;
  }
  if (pitch < -10) {
    pitch = -10;
  }
  const move = hostTiming.hostFrametime * 20;
  if (yaw > _gunOldyaw) {
    if (_gunOldyaw + move < yaw) {
      yaw = _gunOldyaw + move;
    }
  } else {
    if (_gunOldyaw - move > yaw) {
      yaw = _gunOldyaw - move;
    }
  }

  if (pitch > _gunOldpitch) {
    if (_gunOldpitch + move < pitch) {
      pitch = _gunOldpitch + move;
    }
  } else {
    if (_gunOldpitch - move > pitch) {
      pitch = _gunOldpitch - move;
    }
  }

  _gunOldyaw = yaw;
  _gunOldpitch = pitch;

  cl.viewent.angles[YAW] = rRefdef.viewangles[YAW] + yaw;
  cl.viewent.angles[PITCH] = -(rRefdef.viewangles[PITCH] + pitch);

  cl.viewent.angles[ROLL] -= v_idlescale.value *
    Math.sin(cl.time * v_iroll_cycle.value) * v_iroll_level.value;
  cl.viewent.angles[PITCH] -= v_idlescale.value *
    Math.sin(cl.time * v_ipitch_cycle.value) * v_ipitch_level.value;
  cl.viewent.angles[YAW] -= v_idlescale.value *
    Math.sin(cl.time * v_iyaw_cycle.value) * v_iyaw_level.value;
}

/** @see WinQuake/view.c V_BoundOffsets */
function vBoundOffsets(playerorg: Vec3Read): void {
  // absolutely bound refresh reletive to entity clipping hull
  // so the view can never be inside a solid wall

  if (rRefdef.vieworg[0] < playerorg[0] - 14) {
    rRefdef.vieworg[0] = playerorg[0] - 14;
  } else if (rRefdef.vieworg[0] > playerorg[0] + 14) {
    rRefdef.vieworg[0] = playerorg[0] + 14;
  }
  if (rRefdef.vieworg[1] < playerorg[1] - 14) {
    rRefdef.vieworg[1] = playerorg[1] - 14;
  } else if (rRefdef.vieworg[1] > playerorg[1] + 14) {
    rRefdef.vieworg[1] = playerorg[1] + 14;
  }
  if (rRefdef.vieworg[2] < playerorg[2] - 22) {
    rRefdef.vieworg[2] = playerorg[2] - 22;
  } else if (rRefdef.vieworg[2] > playerorg[2] + 30) {
    rRefdef.vieworg[2] = playerorg[2] + 30;
  }
}

/**
 * Idle swaying
 * @see WinQuake/view.c V_AddIdle
 */
function vAddIdle() {
  rRefdef.viewangles[ROLL] += v_idlescale.value *
    Math.sin(cl.time * v_iroll_cycle.value) * v_iroll_level.value;
  rRefdef.viewangles[PITCH] += v_idlescale.value *
    Math.sin(cl.time * v_ipitch_cycle.value) * v_ipitch_level.value;
  rRefdef.viewangles[YAW] += v_idlescale.value *
    Math.sin(cl.time * v_iyaw_cycle.value) * v_iyaw_level.value;
}

/**
 * Roll is induced by movement and damage
 * @param entangles the view entity's angles, with the view's whole pitch
 * @see WinQuake/view.c V_CalcViewRoll
 */
function vCalcViewRoll(entangles: Vec3Read, frametime: number): void {
  // In WebXR the headset owns the view orientation: rolling or kicking the
  // rig is a comfort problem, so skip strafe roll, damage kick and the dead
  // roll (the kick timer still runs down).
  const xr = isXRActive();

  // QuakeWorld uses predicted angles and velocity for roll calculation;
  // WinQuake uses cl_entities[cl.viewentity].angles and cl.velocity
  if (xr === false) {
    const side = vUsePrediction() ?
      vCalcRoll(clSimangles, clSimvel) :
      vCalcRoll(entangles, cl.velocity);
    rRefdef.viewangles[ROLL] += side;
    // a portal crossing's roll, easing back to level (prediction.ts)
    rRefdef.viewangles[ROLL] += clPortalRoll(frametime);
  }

  if (vDmgTime > 0) {
    if (xr === false) {
      rRefdef.viewangles[ROLL] += vDmgTime / v_kicktime.value * vDmgRoll;
      rRefdef.viewangles[PITCH] += vDmgTime / v_kicktime.value * vDmgPitch;
    }

    // each view, so twice in a frame with two, as FTEQW's V_CalcViewRoll
    vDmgTime -= hostTiming.hostFrametime;
  }

  if (xr === false && cl.stats[STAT_HEALTH] <= 0) {
    rRefdef.viewangles[ROLL] = 80; // dead view angle
    return;
  }
}

/** @see WinQuake/view.c V_CalcIntermissionRefdef */
export function vCalcIntermissionRefdef(): void {
  // ent is the player model (visible when out of body)
  // During intermission, the player entity is moved to info_intermission position
  const ent = clEntities[cl.viewentity];
  // view is the weapon model (only visible from inside body)
  const view = cl.viewent;

  // Use entity origin (server moves player to intermission camera position)
  vectorCopy(ent.origin, rRefdef.vieworg);
  // C uses ent->angles: the server's player angles, which QuakeC sets to the
  // intermission camera's mangle (MOVETYPE_NONE keeps them there).
  // cl.viewangles can't be used: the mouse still moves them.
  // On the NQ entity path ent.angles holds those server angles. On the
  // packet-entity path players carry no angles and vCalcRefdef rewrites
  // ent.angles from cl.viewangles, so use the angles of the last
  // svc_setangle, which QuakeC sends with the same mangle (fixangle).
  vectorCopy(
    clGetValidSequence() === 0 ? ent.angles : cl.setangles,
    rRefdef.viewangles,
  );
  view.model = null;

  // allways idle in intermission (not in WebXR: no swaying the headset view)
  if (isXRActive() === false) {
    const old = v_idlescale.value;
    v_idlescale.value = 1;
    vAddIdle();
    v_idlescale.value = old;
  }
}

// vCalcRefdef
let _oldz = 0;
let _refdefFrame = -1; // the hostFramecount of the last view

/**
 * True when the view player is in noclip: noclipAnglehack where this
 * process runs the server, else PF_NOCLIP from its last svc_playerinfo.
 */
function vInNoclip() {
  if (hostState.noclipAnglehack) {
    return true;
  }

  const pplayer = clGetPredictedPlayer(cl.viewentity - 1);
  return pplayer !== null && (pplayer.flags & PF_NOCLIP) !== 0;
}

/** @see WinQuake/view.c V_CalcRefdef */
export function vCalcRefdef(): void {
  // A client program can ask for the view more than once a frame
  // (clearscene). The bob, the stairs, the pitch drift and a portal's roll go
  // on in the first only, or the frame's views would differ; FTEQW moves the
  // bob by cl.time and the stairs in CL_PredictMove. (It has no pitch drift
  // under a client program; Icaro keeps it.)
  const first = hostTiming.hostFramecount !== _refdefFrame;
  // a draw with no time (a frozen dev draw) leaves the step to the frame
  if (hostTiming.hostFrametime > 0) _refdefFrame = hostTiming.hostFramecount;
  const frametime = first ? hostTiming.hostFrametime : 0;
  if (first && cl.paused === 0) vDriftPitch();

  // ent is the player model (visible when out of body)
  const ent = clEntities[cl.viewentity];
  // view is the weapon model (only visible from inside body)
  const view = cl.viewent;

  // Use predicted position for local player when running remotely (QuakeWorld-style prediction)
  // Use server-interpolated position when running locally, during demos, or if prediction is disabled
  const usePrediction = vUsePrediction();
  // a prediction correction decays in the view (Icaro, prediction.ts)
  let playerorg = ent.origin;
  if (usePrediction) {
    vectorAdd(clSimorg, clSimsmooth, _calcrefdefOrigin);
    playerorg = _calcrefdefOrigin;
  }
  const xr = isXRActive();

  // The model faces the view dir, with a third of its pitch, as every other
  // player's. Deliberate deviation, from FTEQW (cl_pred.c CL_PredictMovePNum,
  // cl_ents.c CL_LinkPlayers): id gives it the whole pitch, which leans the
  // body over in the chase camera and in mirrors.
  ent.angles[YAW] = cl.viewangles[YAW];
  ent.angles[PITCH] = -cl.viewangles[PITCH] / 3;

  // the view's own angles with the model's roll, as id has them in the model
  const angles = _calcrefdefAngles;
  angles[PITCH] = -cl.viewangles[PITCH]; // because entity pitches are actually backward
  angles[YAW] = ent.angles[YAW];
  angles[ROLL] = ent.angles[ROLL];

  // no view bob in WebXR (comfort)
  const bob = xr ? 0 : vCalcBob(frametime);

  // refresh position
  vectorCopy(playerorg, rRefdef.vieworg);
  rRefdef.vieworg[2] += cl.viewheight + bob;

  // never let it sit exactly on a node line, because a water plane can
  // dissapear when viewed with the eye exactly on it.
  // the server protocol only specifies to 1/16 pixel, so add 1/32 in each axis
  rRefdef.vieworg[0] += 1.0 / 32;
  rRefdef.vieworg[1] += 1.0 / 32;
  rRefdef.vieworg[2] += 1.0 / 32;

  vectorCopy(cl.viewangles, rRefdef.viewangles);
  vCalcViewRoll(angles, frametime);
  if (xr === false) {
    vAddIdle();
  }

  // offsets - QuakeWorld uses simangles for prediction
  const forward = _calcrefdefForward;
  const right = _calcrefdefRight;
  const up = _calcrefdefUp;
  if (usePrediction) {
    angleVectors(clSimangles, forward, right, up);
  } else {
    // Use entity angles like WinQuake for local play
    angles[PITCH] = cl.viewangles[PITCH];
    angleVectors(angles, forward, right, up);
  }

  for (let i = 0; i < 3; i++) {
    rRefdef.vieworg[i] += scr_ofsx.value * forward[i] +
      scr_ofsy.value * right[i] +
      scr_ofsz.value * up[i];
  }

  vBoundOffsets(playerorg);

  // set up gun position - QuakeWorld uses simangles for prediction
  if (usePrediction) {
    vectorCopy(clSimangles, view.angles);
  } else {
    vectorCopy(cl.viewangles, view.angles);
  }

  calcGunAngle();

  vectorCopy(playerorg, view.origin);
  view.origin[2] += cl.viewheight;

  for (let i = 0; i < 3; i++) {
    view.origin[i] += forward[i] * bob * 0.4;
  }

  view.origin[2] += bob;

  // fudge position around to keep amount of weapon visible
  // roughly equal with different FOV
  // (MarkV, in QuakeSpasm: only while r_viewmodel_quake is set)
  if (r_viewmodel_quake.value !== 0) {
    if (scr_viewsize.value === 110) {
      view.origin[2] += 1;
    } else if (scr_viewsize.value === 100) {
      view.origin[2] += 2;
    } else if (scr_viewsize.value === 90) {
      view.origin[2] += 1;
    } else if (scr_viewsize.value === 80) {
      view.origin[2] += 0.5;
    }
  }

  // QuakeSpasm (also Ironwail) view.c V_CalcRefdef: the gun's frames blend
  // over the player's think interval (rSetupAliasFrame)
  if ((ent.lerpflags & LERP_FINISH) !== 0) {
    view.lerpflags |= LERP_FINISH;
    view.lerpfinish = ent.lerpfinish;
  } else {
    view.lerpflags &= ~LERP_FINISH;
  }

  // Deliberate deviation: a stat is the server's to set (svc_updatestat), and
  // one past the precache list is no model here, where C reads past the end
  view.model = cl.modelPrecache[cl.stats[STAT_WEAPON]] ?? null;
  view.frame = cl.stats[STAT_WEAPONFRAME];
  view.colormap = 0; // vid.colormap

  // set up the refresh position (no weapon kick in WebXR)
  if (xr === false) {
    vAddPunchAngles(rRefdef.viewangles);
  }

  // smooth out stair step ups
  // QuakeWorld uses predicted onground state
  // Deliberate deviation, from FitzQuake/Ironwail (view.c V_CalcRefdef):
  // no smoothing in noclip, where FL_ONGROUND stays set and flying up
  // lagged the view. Ironwail tests noclip_anglehack, which is only set
  // where the server runs, so also check the view player's PF_NOCLIP.
  const onGround = usePrediction ? (clState.clSimonground !== -1) : cl.onground;
  if (vInNoclip() === false && onGround && playerorg[2] - _oldz > 0) {
    let steptime = first ? cl.time - cl.oldtime : 0;
    if (steptime < 0) {
      steptime = 0;
    }

    _oldz += steptime * 80;
    if (_oldz > playerorg[2]) {
      _oldz = playerorg[2];
    }
    if (playerorg[2] - _oldz > 12) {
      _oldz = playerorg[2] - 12;
    }
    rRefdef.vieworg[2] += _oldz - playerorg[2];
    view.origin[2] += _oldz - playerorg[2];
  } else {
    _oldz = playerorg[2];
  }

  if (cvarVariableValue("chase_active") !== 0) {
    chaseUpdate();
  }
}

/**
 * gl_rmain.c R_DrawViewModel's client-side gates: no viewmodel in chase view,
 * while the game's items hide it (Quake: invisibility,
 * GameClient.hidesViewModel), or once dead. The renderer reads the answer from
 * RenderFrame.drawviewmodel.
 */
export function vDrawViewModel(): boolean {
  const client = gameClientState.client;
  return cvarVariableValue("chase_active") === 0 &&
    (client === null || !client.hidesViewModel(cl.items)) &&
    cl.stats[STAT_HEALTH] > 0;
}

/**
 * The view's origin and angles for this frame: the intermission camera, or
 * the player's eye.
 * @param frozen leaves the player's view as it is in rRefdef: id's while the
 * game is paused. CSQC's clearscene never does, since the last view drawn may
 * be a program's own
 * @see WinQuake/view.c V_RenderView
 */
export function vCalcViewRefdef(frozen: boolean): void {
  if (cl.intermission !== 0) {
    // intermission / finale rendering
    vCalcIntermissionRefdef();
  } else {
    if (frozen === false) {
      vCalcRefdef();
    }
  }
}

/**
 * The player's clipping box goes from (-16 -16 -24) to (16 16 32) from
 * the entity origin, so any view position inside that will be valid
 * @see WinQuake/view.c V_RenderView
 */
export function vRenderView(): void {
  if (conState.conForcedUp) {
    return;
  }

  // don't allow cheats in multiplayer
  if (cl.maxclients > 1) {
    cvarSet("scr_ofsx", "0");
    cvarSet("scr_ofsy", "0");
    cvarSet("scr_ofsz", "0");
  }

  vCalcViewRefdef(cl.paused !== 0);

  clFrame.drawworld = true; // gl_screen.c SCR_UpdateScreen: r_refdef.drawworld
  vRenderScene(vDrawViewModel());
}

/**
 * The frame's 3D view from rRefdef and the scene list as they are: the part
 * of vRenderView after vCalcRefdef, which CSQC's renderscene runs too.
 * @param drawviewmodel whether the weapon model is drawn
 * @param target the view is into a render target: the screen's tint, from
 * the view's contents, stays as it was
 * @see WinQuake/view.c V_RenderView
 */
export function vRenderScene(drawviewmodel: boolean, target = false): void {
  if (clState.clRenderer === null) return;

  // The renderer reads these from the frame, not from client state
  clFrame.drawviewmodel = drawviewmodel;
  clFrame.v_gamma = v_gamma.value;
  clFrame.v_contrast = v_contrast.value;
  fogFillFrame();

  // gl_rmain.c R_SetupFrame finds the view leaf and calls V_SetContentsColor
  // and vCalcBlend; through the port the renderer returns the leaf's
  // contents and the client runs them. 0 means the view will return
  // early (r_norefresh, no world), which left the blend alone before too.
  // Deviation: the two calls now run before
  // rAnimateLight and the rFrameCount increment, not after.
  const contents = clState.clRenderer.beginView(rRefdef.vieworg);
  // a view into a render target leaves the screen's tint alone
  if (contents !== 0 && target === false) {
    vSetContentsColor(contents);
    vCalcBlend();
  }

  // rPushDlights then the passes, which return early on refused frames
  clState.clRenderer.renderView(clFrame);
}

/** @see WinQuake/view.c V_Init */
export function vInit(): void {
  // SERVER_OK: AD, Copper t_void.qc, Alkaline and progs_dump cshift.qc
  cmdAddCommand("v_cshift", vCshiftF, SERVER_OK);
  // SERVER_OK: quakec items.qc and every mod: bonus flash on pickup
  cmdAddCommand("bf", vBonusFlashF, SERVER_OK);
  cmdAddCommand("centerview", vStartPitchDrift);

  cvarRegisterVariable(lcd_x);
  cvarRegisterVariable(lcd_yaw);

  cvarRegisterVariable(v_centermove);
  cvarRegisterVariable(v_centerspeed);

  cvarRegisterVariable(v_iyaw_cycle);
  cvarRegisterVariable(v_iroll_cycle);
  cvarRegisterVariable(v_ipitch_cycle);
  cvarRegisterVariable(v_iyaw_level);
  cvarRegisterVariable(v_iroll_level);
  cvarRegisterVariable(v_ipitch_level);

  cvarRegisterVariable(v_idlescale);
  cvarRegisterVariable(gl_cshiftpercent);
  cvarRegisterVariable(gl_cshiftpercent_contents); // QuakeSpasm
  cvarRegisterVariable(gl_cshiftpercent_damage); // QuakeSpasm
  cvarRegisterVariable(gl_cshiftpercent_bonus); // QuakeSpasm
  cvarRegisterVariable(gl_cshiftpercent_powerup); // QuakeSpasm

  cvarRegisterVariable(scr_ofsx);
  cvarRegisterVariable(scr_ofsy);
  cvarRegisterVariable(scr_ofsz);
  cvarRegisterVariable(cl_rollspeed);
  cvarRegisterVariable(cl_rollangle);
  cvarRegisterVariable(cl_bob);
  cvarRegisterVariable(cl_bobcycle);
  cvarRegisterVariable(cl_bobup);

  cvarRegisterVariable(v_kicktime);
  cvarRegisterVariable(v_kickroll);
  cvarRegisterVariable(v_kickpitch);

  cvarRegisterVariable(crosshair);
  cvarRegisterVariable(v_gunkick); //johnfitz
  cvarRegisterVariable(r_viewmodel_quake);

  buildGammaTable(1.0); // no gamma yet
  cvarRegisterVariable(v_gamma);
  cvarRegisterVariable(v_contrast);
}
