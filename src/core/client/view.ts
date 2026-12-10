// Origin: WinQuake/view.c; QW/client/view.c; QuakeSpasm Quake/view.c; Ironwail Quake/view.c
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
} from "../common/engine_defs.ts";
import { MSG_ReadByte, MSG_ReadCoord } from "../common/common.ts";
import { Cmd_AddCommand, Cmd_Argv } from "../console/cmd.ts";
import {
  Cvar_RegisterVariable,
  Cvar_Set,
  cvar_t,
  Cvar_VariableValue,
} from "../console/cvar.ts";
import {
  anglemod,
  AngleVectors,
  DotProduct,
  M_PI,
  VectorAdd,
  VectorCopy,
  VectorNormalize,
  VectorSubtract,
} from "../common/mathlib.ts";
import type { Vec3Read, Vec3Write } from "../common/mathlib.ts";
import { localServer } from "../host/local_server.ts";
import { r_refdef } from "../draw/render.ts";
import {
  cl,
  cl_entities,
  cls,
  CSHIFT_BONUS,
  CSHIFT_CONTENTS,
  CSHIFT_DAMAGE,
  CSHIFT_POWERUP,
  NUM_CSHIFTS,
} from "./client.ts";
import { cl_forwardspeed, lookspring } from "./cl_shared.ts";
import { Fog_FillFrame } from "../draw/gl_fog.ts";
import { con_state } from "../console/con_state.ts";
import { scr_viewsize } from "../draw/scr_state.ts";
import { game_client_state } from "../game/game_client.ts";
import {
  CL_GetPredictedPlayer,
  CL_GetValidSequence,
  cl_nopred,
  cl_simangles,
  cl_simorg,
  cl_simsmooth,
  cl_simvel,
} from "./cl_pred.ts";
import { PF_NOCLIP } from "../common/protocol_defs.ts";
import { isXRActive } from "../../platform/vid_state.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import { cl_frame, v_blend } from "./cl_frame.ts";
import { cl_state } from "./cl_state.ts";

export { v_blend };

// Lazy-loaded Chase_Update (avoids circular dependency: in_web.ts → view.ts → chase.ts → client.ts)
let _Chase_Update: (() => void) | null = null;

// The view is allowed to move slightly from it's true position for bobbing,
// but if it exceeds 8 pixels linear distance (spherical, not box), the list of
// entities sent from the server may not include everything in the pvs, especially
// when crossing a water boudnary.

const lcd_x = new cvar_t("lcd_x", "0");
const lcd_yaw = new cvar_t("lcd_yaw", "0");

const scr_ofsx = new cvar_t("scr_ofsx", "0", false);
const scr_ofsy = new cvar_t("scr_ofsy", "0", false);
const scr_ofsz = new cvar_t("scr_ofsz", "0", false);

import { cl_rollangle, cl_rollspeed, V_CalcRoll } from "../common/v_roll.ts";
import { host_state, host_timing } from "../host/host_state.ts";
export { cl_rollangle, cl_rollspeed, V_CalcRoll };

// Ironwail view.c and gl_screen.c archive cl_bob, the gl_cshiftpercent cvars,
// cl_rollangle and fov; id and QuakeSpasm do not
const cl_bob = new cvar_t("cl_bob", "0.02", true, false, URL_SAFE);
const cl_bobcycle = new cvar_t("cl_bobcycle", "0.6", false, false, URL_SAFE);
const cl_bobup = new cvar_t("cl_bobup", "0.5", false, false, URL_SAFE);

const v_kicktime = new cvar_t("v_kicktime", "0.5", false, false, URL_SAFE);
const v_kickroll = new cvar_t("v_kickroll", "0.6", false, false, URL_SAFE);
const v_kickpitch = new cvar_t("v_kickpitch", "0.6", false, false, URL_SAFE);

const v_iyaw_cycle = new cvar_t("v_iyaw_cycle", "2", false);
const v_iroll_cycle = new cvar_t("v_iroll_cycle", "0.5", false);
const v_ipitch_cycle = new cvar_t("v_ipitch_cycle", "1", false);
const v_iyaw_level = new cvar_t("v_iyaw_level", "0.3", false);
const v_iroll_level = new cvar_t("v_iroll_level", "0.1", false);
const v_ipitch_level = new cvar_t("v_ipitch_level", "0.3", false);

const v_idlescale = new cvar_t("v_idlescale", "0", false, false, URL_SAFE);

export const crosshair = new cvar_t("crosshair", "0", true, false, URL_SAFE); // view.c: "0", archived
export const cl_crossx = new cvar_t("cl_crossx", "0", false);
export const cl_crossy = new cvar_t("cl_crossy", "0", false);

const gl_cshiftpercent = new cvar_t(
  "gl_cshiftpercent",
  "100",
  true,
  false,
  URL_SAFE,
);
// QuakeSpasm: per-type percentages, applied on top of gl_cshiftpercent
const gl_cshiftpercent_contents = new cvar_t(
  "gl_cshiftpercent_contents",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_damage = new cvar_t(
  "gl_cshiftpercent_damage",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_bonus = new cvar_t(
  "gl_cshiftpercent_bonus",
  "100",
  true,
  false,
  URL_SAFE,
);
const gl_cshiftpercent_powerup = new cvar_t(
  "gl_cshiftpercent_powerup",
  "100",
  true,
  false,
  URL_SAFE,
);
// indexed by CSHIFT_CONTENTS, CSHIFT_DAMAGE, CSHIFT_BONUS, CSHIFT_POWERUP
const cshiftpercent_cvars = [
  gl_cshiftpercent_contents,
  gl_cshiftpercent_damage,
  gl_cshiftpercent_bonus,
  gl_cshiftpercent_powerup,
];

// FitzQuake/Ironwail v_gunkick: 0 no kick, 1 id's kick, 2 kick lerped
// between server updates. Ironwail defaults to 2; 1 keeps id's behaviour.
export const v_gunkick = new cvar_t("v_gunkick", "1", true, false, URL_SAFE); //johnfitz
// QuakeSpasm/Ironwail (from MarkV): 1 keeps id's gun position fudging below.
// Deviation: they default it to 0, which drops the fudge; 1 keeps id's view.
export const r_viewmodel_quake = new cvar_t(
  "r_viewmodel_quake",
  "1",
  true,
  false,
  URL_SAFE,
);

//johnfitz -- copied from cl.punchangle. 0 is current, 1 is previous value.
// Never the same unless the map just loaded. v_punchtime is Ironwail's
// cl.punchtime, kept here because client_state_t lives in client.ts.
const v_punchangles = [new Float32Array(3), new Float32Array(3)];
let v_punchtime = 0;

let v_dmg_time = 0;
let v_dmg_roll = 0;
let v_dmg_pitch = 0;

// r_refdef is imported from render.ts (the canonical source)
// Re-export for backwards compat with modules that import from view.ts
export { r_refdef };

// Cached buffers for V_ParseDamage (Golden Rule #4)
const _damage_from = new Float32Array(3);
const _damage_forward = new Float32Array(3);
const _damage_right = new Float32Array(3);
const _damage_up = new Float32Array(3);

// Cached buffers for V_CalcRefdef (Golden Rule #4)
const _calcrefdef_forward = new Float32Array(3);
const _calcrefdef_right = new Float32Array(3);
const _calcrefdef_up = new Float32Array(3);
const _calcrefdef_angles = new Float32Array(3);
const _calcrefdef_origin = new Float32Array(3);

/**
 * True when the view should follow the QuakeWorld-style predicted state
 * (cl_simorg/cl_simangles/cl_simvel). Those are only written by
 * CL_PredictMove, which doesn't run with a local server or during demo
 * playback; there the view uses cl_entities[cl.viewentity] and cl state,
 * as WinQuake's view.c does.
 */
export function V_UsePrediction(): boolean {
  return (localServer().active === false) && (cls.demoplayback === false) &&
    (cl_nopred.value === 0) && cl_state.cl_prediction_active;
}

// V_CalcBob
let _bobtime = 0;
let _bob = 0;

export function V_CalcBob(): number {
  // Deliberate deviation, from Ironwail (view.c V_CalcBob): id divides by
  // cl_bobcycle, so "cl_bobcycle 0" made the view NaN.
  if (cl_bobcycle.value === 0) { // Avoid divide-by-zero, don't bob
    return 0;
  }

  if (V_UsePrediction() === false) {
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

  // QuakeWorld: when in air, keep returning old bob value
  if (cl_state.cl_simonground === -1) {
    return _bob;
  }

  _bobtime += host_timing.host_frametime;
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
  _bob = Math.sqrt(cl_simvel[0] * cl_simvel[0] + cl_simvel[1] * cl_simvel[1]) *
    cl_bob.value;
  _bob = _bob * 0.3 + _bob * 0.7 * Math.sin(cycle);
  if (_bob > 4) {
    _bob = 4;
  } else if (_bob < -7) {
    _bob = -7;
  }
  return _bob;
}

const v_centermove = new cvar_t("v_centermove", "0.15", false, false, URL_SAFE);
const v_centerspeed = new cvar_t(
  "v_centerspeed",
  "500",
  false,
  false,
  URL_SAFE,
);

export function V_StartPitchDrift(): void {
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
export function V_UpdatePunchAngles(): void {
  const cur = v_punchangles[0];
  if (
    cur[0] !== cl.punchangle[0] || cur[1] !== cl.punchangle[1] ||
    cur[2] !== cl.punchangle[2]
  ) {
    v_punchangles[1].set(cur);
    cur.set(cl.punchangle);
    v_punchtime = cl.time;
  }
}

/** The weapon kick from Ironwail's V_CalcRefdef (johnfitz v_gunkick) */
export function V_AddPunchAngles(angles: Vec3Write): void {
  if (v_gunkick.value === 1) { // original quake kick
    VectorAdd(angles, cl.punchangle, angles);
  } else if (v_gunkick.value === 2) { // lerped kick
    let punchblend = (cl.time - v_punchtime) / 0.1;
    if (punchblend < 0) punchblend = 0;
    if (punchblend > 1) punchblend = 1;

    const prev = v_punchangles[1];
    const cur = v_punchangles[0];
    for (let i = 0; i < 3; i++) {
      angles[i] += prev[i] + (cur[i] - prev[i]) * punchblend;
    }
  }
}

// Ironwail clears these with client_state_t in CL_ClearState
export function V_ResetPunchAngles(): void {
  v_punchangles[0].fill(0);
  v_punchangles[1].fill(0);
  v_punchtime = 0;
}

/**
 * From Ironwail (view.c), called by CL_Disconnect: clear the screen blend and
 * damage kick so they don't linger after a disconnect.
 */
export function V_ResetEffects(): void {
  cshift_empty.percent = 0;
  v_blend.fill(0);
  v_dmg_time = 0;
  v_dmg_roll = 0;
  v_dmg_pitch = 0;
}

export function V_StopPitchDrift(): void {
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
 */
function V_DriftPitch() {
  if (host_state.noclip_anglehack || !cl.onground || cls.demoplayback) {
    cl.driftmove = 0;
    cl.pitchvel = 0;
    return;
  }

  // don't count small mouse motion
  if (cl.nodrift) {
    if (Math.abs(cl.cmd.forwardmove) < cl_forwardspeed.value) {
      cl.driftmove = 0;
    } else {
      cl.driftmove += host_timing.host_frametime;
    }

    // Ironwail: only with lookspring, since freelook stops the drift only
    // while the mouse moves
    if (cl.driftmove > v_centermove.value && lookspring.value !== 0) {
      V_StartPitchDrift();
    }

    return;
  }

  const delta = cl.idealpitch - cl.viewangles[PITCH];

  if (delta === 0) {
    cl.pitchvel = 0;
    return;
  }

  let move = host_timing.host_frametime * cl.pitchvel;
  cl.pitchvel += host_timing.host_frametime * v_centerspeed.value;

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

export const cshift_empty = { destcolor: [130, 80, 50], percent: 0 };
export const cshift_water = { destcolor: [130, 80, 50], percent: 128 };
export const cshift_slime = { destcolor: [0, 25, 5], percent: 150 };
export const cshift_lava = { destcolor: [255, 80, 0], percent: 150 };

export const v_gamma = new cvar_t("gamma", "1", true, false, URL_SAFE);
/** QuakeSpasm gl_vidsdl.c vid_contrast; gl_gamma.ts applies both. */
export const v_contrast = new cvar_t("contrast", "1", true, false, URL_SAFE);

const gammatable = new Uint8Array(256);

function BuildGammaTable(g: number): void {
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

// V_CheckGamma
let _oldgammavalue = 0;

function V_CheckGamma() {
  if (v_gamma.value === _oldgammavalue) {
    return false;
  }
  _oldgammavalue = v_gamma.value;

  BuildGammaTable(v_gamma.value);
  // vid.recalc_refdef = 1;  // force a surface cache flush

  return true;
}

export function V_ParseDamage(): void {
  const armor = MSG_ReadByte();
  const blood = MSG_ReadByte();
  // Use cached buffer to avoid per-call allocations (Golden Rule #4)
  const from = _damage_from;
  for (let i = 0; i < 3; i++) {
    from[i] = MSG_ReadCoord();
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
  // cl_entities[cl.viewentity] (the only valid state without prediction)
  const usePrediction = V_UsePrediction();
  const ent = cl_entities[cl.viewentity];

  VectorSubtract(from, usePrediction ? cl_simorg : ent.origin, from);
  VectorNormalize(from);

  // Use cached buffers to avoid per-call allocations (Golden Rule #4)
  const forward = _damage_forward;
  const right = _damage_right;
  const up = _damage_up;
  AngleVectors(usePrediction ? cl_simangles : ent.angles, forward, right, up);

  let side = DotProduct(from, right);
  v_dmg_roll = count * side * v_kickroll.value;

  side = DotProduct(from, forward);
  v_dmg_pitch = count * side * v_kickpitch.value;

  v_dmg_time = v_kicktime.value;
}

function V_cshift_f() {
  cshift_empty.destcolor[0] = parseInt(Cmd_Argv(1)) || 0;
  cshift_empty.destcolor[1] = parseInt(Cmd_Argv(2)) || 0;
  cshift_empty.destcolor[2] = parseInt(Cmd_Argv(3)) || 0;
  cshift_empty.percent = parseInt(Cmd_Argv(4)) || 0;
}

/** When you run over an item, the server sends this command */
function V_BonusFlash_f() {
  cl.cshifts[CSHIFT_BONUS].destcolor[0] = 215;
  cl.cshifts[CSHIFT_BONUS].destcolor[1] = 186;
  cl.cshifts[CSHIFT_BONUS].destcolor[2] = 69;
  cl.cshifts[CSHIFT_BONUS].percent = 50;
}

// V_SetContentsColor
//
// Underwater, lava, etc each has a color shift
const CONTENTS_EMPTY = -1;
const CONTENTS_SOLID = -2;
const CONTENTS_SLIME = -4;
const CONTENTS_LAVA = -5;
const CONTENTS_SKY = -6;

export function V_SetContentsColor(contents: number): void {
  switch (contents) {
    case CONTENTS_EMPTY:
    case CONTENTS_SOLID:
    // Deviation (FitzQuake/QuakeSpasm): id's C falls to the default case
    // and gives the water tint inside sky brushes. No blend in sky.
    case CONTENTS_SKY: //johnfitz -- no blend in sky
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshift_empty.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshift_empty.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshift_empty.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshift_empty.percent;
      break;
    case CONTENTS_LAVA:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshift_lava.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshift_lava.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshift_lava.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshift_lava.percent;
      break;
    case CONTENTS_SLIME:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshift_slime.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshift_slime.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshift_slime.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshift_slime.percent;
      break;
    default:
      cl.cshifts[CSHIFT_CONTENTS].destcolor[0] = cshift_water.destcolor[0];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[1] = cshift_water.destcolor[1];
      cl.cshifts[CSHIFT_CONTENTS].destcolor[2] = cshift_water.destcolor[2];
      cl.cshifts[CSHIFT_CONTENTS].percent = cshift_water.percent;
  }
}

/**
 * view.c V_CalcPowerupCshift. The item bits' tints are the game's
 * (GameClient.powerupCshift; Quake: cl_game.ts).
 */
function V_CalcPowerupCshift() {
  const client = game_client_state.client;
  if (client !== null) {
    client.powerupCshift(cl.items, cl.cshifts[CSHIFT_POWERUP]);
  } else {
    cl.cshifts[CSHIFT_POWERUP].percent = 0;
  }
}

export function V_CalcBlend(): void {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  for (let j = 0; j < NUM_CSHIFTS; j++) {
    if (gl_cshiftpercent.value === 0) {
      continue;
    }

    let a2 = ((cl.cshifts[j].percent * gl_cshiftpercent.value) / 100.0) / 255.0;
    // QuakeSpasm -- also scale by the specific gl_cshiftpercent_* cvar
    a2 *= cshiftpercent_cvars[j].value / 100.0;

    if (a2 === 0) {
      continue;
    }
    a = a + a2 * (1 - a);
    a2 = a2 / a;
    r = r * (1 - a2) + cl.cshifts[j].destcolor[0] * a2;
    g = g * (1 - a2) + cl.cshifts[j].destcolor[1] * a2;
    b = b * (1 - a2) + cl.cshifts[j].destcolor[2] * a2;
  }

  v_blend[0] = r / 255.0;
  v_blend[1] = g / 255.0;
  v_blend[2] = b / 255.0;
  v_blend[3] = a;
  if (v_blend[3] > 1) {
    v_blend[3] = 1;
  }
  if (v_blend[3] < 0) {
    v_blend[3] = 0;
  }
}

export function V_UpdatePalette(): void {
  V_CalcPowerupCshift();

  let _new = false;

  for (let i = 0; i < NUM_CSHIFTS; i++) {
    if (cl.cshifts[i].percent !== cl.prev_cshifts[i].percent) {
      _new = true;
      cl.prev_cshifts[i].percent = cl.cshifts[i].percent;
    }

    for (let j = 0; j < 3; j++) {
      if (cl.cshifts[i].destcolor[j] !== cl.prev_cshifts[i].destcolor[j]) {
        _new = true;
        cl.prev_cshifts[i].destcolor[j] = cl.cshifts[i].destcolor[j];
      }
    }
  }

  // drop the damage value
  cl.cshifts[CSHIFT_DAMAGE].percent -= host_timing.host_frametime * 150;
  if (cl.cshifts[CSHIFT_DAMAGE].percent <= 0) {
    cl.cshifts[CSHIFT_DAMAGE].percent = 0;
  }

  // drop the bonus value
  cl.cshifts[CSHIFT_BONUS].percent -= host_timing.host_frametime * 100;
  if (cl.cshifts[CSHIFT_BONUS].percent <= 0) {
    cl.cshifts[CSHIFT_BONUS].percent = 0;
  }

  const force = V_CheckGamma();
  if (!_new && !force) {
    return;
  }

  V_CalcBlend();
}

// VIEW RENDERING

function angledelta(a: number): number {
  let result = anglemod(a);
  if (result > 180) {
    result -= 360;
  }
  return result;
}

// CalcGunAngle
let _gun_oldyaw = 0;
let _gun_oldpitch = 0;

function CalcGunAngle() {
  let yaw = r_refdef.viewangles[YAW];
  let pitch = -r_refdef.viewangles[PITCH];

  yaw = angledelta(yaw - r_refdef.viewangles[YAW]) * 0.4;
  if (yaw > 10) {
    yaw = 10;
  }
  if (yaw < -10) {
    yaw = -10;
  }
  pitch = angledelta(-pitch - r_refdef.viewangles[PITCH]) * 0.4;
  if (pitch > 10) {
    pitch = 10;
  }
  if (pitch < -10) {
    pitch = -10;
  }
  const move = host_timing.host_frametime * 20;
  if (yaw > _gun_oldyaw) {
    if (_gun_oldyaw + move < yaw) {
      yaw = _gun_oldyaw + move;
    }
  } else {
    if (_gun_oldyaw - move > yaw) {
      yaw = _gun_oldyaw - move;
    }
  }

  if (pitch > _gun_oldpitch) {
    if (_gun_oldpitch + move < pitch) {
      pitch = _gun_oldpitch + move;
    }
  } else {
    if (_gun_oldpitch - move > pitch) {
      pitch = _gun_oldpitch - move;
    }
  }

  _gun_oldyaw = yaw;
  _gun_oldpitch = pitch;

  cl.viewent.angles[YAW] = r_refdef.viewangles[YAW] + yaw;
  cl.viewent.angles[PITCH] = -(r_refdef.viewangles[PITCH] + pitch);

  cl.viewent.angles[ROLL] -= v_idlescale.value *
    Math.sin(cl.time * v_iroll_cycle.value) * v_iroll_level.value;
  cl.viewent.angles[PITCH] -= v_idlescale.value *
    Math.sin(cl.time * v_ipitch_cycle.value) * v_ipitch_level.value;
  cl.viewent.angles[YAW] -= v_idlescale.value *
    Math.sin(cl.time * v_iyaw_cycle.value) * v_iyaw_level.value;
}

function V_BoundOffsets(playerorg: Vec3Read): void {
  // absolutely bound refresh reletive to entity clipping hull
  // so the view can never be inside a solid wall

  if (r_refdef.vieworg[0] < playerorg[0] - 14) {
    r_refdef.vieworg[0] = playerorg[0] - 14;
  } else if (r_refdef.vieworg[0] > playerorg[0] + 14) {
    r_refdef.vieworg[0] = playerorg[0] + 14;
  }
  if (r_refdef.vieworg[1] < playerorg[1] - 14) {
    r_refdef.vieworg[1] = playerorg[1] - 14;
  } else if (r_refdef.vieworg[1] > playerorg[1] + 14) {
    r_refdef.vieworg[1] = playerorg[1] + 14;
  }
  if (r_refdef.vieworg[2] < playerorg[2] - 22) {
    r_refdef.vieworg[2] = playerorg[2] - 22;
  } else if (r_refdef.vieworg[2] > playerorg[2] + 30) {
    r_refdef.vieworg[2] = playerorg[2] + 30;
  }
}

/** Idle swaying */
function V_AddIdle() {
  r_refdef.viewangles[ROLL] += v_idlescale.value *
    Math.sin(cl.time * v_iroll_cycle.value) * v_iroll_level.value;
  r_refdef.viewangles[PITCH] += v_idlescale.value *
    Math.sin(cl.time * v_ipitch_cycle.value) * v_ipitch_level.value;
  r_refdef.viewangles[YAW] += v_idlescale.value *
    Math.sin(cl.time * v_iyaw_cycle.value) * v_iyaw_level.value;
}

/** Roll is induced by movement and damage */
export function V_CalcViewRoll(): void {
  // In WebXR the headset owns the view orientation: rolling or kicking the
  // rig is a comfort problem, so skip strafe roll, damage kick and the dead
  // roll (the kick timer still runs down).
  const xr = isXRActive();

  // QuakeWorld uses predicted angles and velocity for roll calculation;
  // WinQuake uses cl_entities[cl.viewentity].angles and cl.velocity
  if (xr === false) {
    const side = V_UsePrediction() ?
      V_CalcRoll(cl_simangles, cl_simvel) :
      V_CalcRoll(cl_entities[cl.viewentity].angles, cl.velocity);
    r_refdef.viewangles[ROLL] += side;
  }

  if (v_dmg_time > 0) {
    if (xr === false) {
      r_refdef.viewangles[ROLL] += v_dmg_time / v_kicktime.value * v_dmg_roll;
      r_refdef.viewangles[PITCH] += v_dmg_time / v_kicktime.value * v_dmg_pitch;
    }

    v_dmg_time -= host_timing.host_frametime;
  }

  if (xr === false && cl.stats[STAT_HEALTH] <= 0) {
    r_refdef.viewangles[ROLL] = 80; // dead view angle
    return;
  }
}

export function V_CalcIntermissionRefdef(): void {
  // ent is the player model (visible when out of body)
  // During intermission, the player entity is moved to info_intermission position
  const ent = cl_entities[cl.viewentity];
  // view is the weapon model (only visible from inside body)
  const view = cl.viewent;

  // Use entity origin (server moves player to intermission camera position)
  VectorCopy(ent.origin, r_refdef.vieworg);
  // C uses ent->angles: the server's player angles, which QuakeC sets to the
  // intermission camera's mangle (MOVETYPE_NONE keeps them there).
  // cl.viewangles can't be used: the mouse still moves them.
  // On the NQ entity path ent.angles holds those server angles. On the
  // packet-entity path players carry no angles and V_CalcRefdef rewrites
  // ent.angles from cl.viewangles, so use the angles of the last
  // svc_setangle, which QuakeC sends with the same mangle (fixangle).
  VectorCopy(
    CL_GetValidSequence() === 0 ? ent.angles : cl.setangles,
    r_refdef.viewangles,
  );
  view.model = null;

  // allways idle in intermission (not in WebXR: no swaying the headset view)
  if (isXRActive() === false) {
    const old = v_idlescale.value;
    v_idlescale.value = 1;
    V_AddIdle();
    v_idlescale.value = old;
  }
}

// V_CalcRefdef
let _oldz = 0;

/**
 * True when the view player is in noclip: noclip_anglehack where this
 * process runs the server, else PF_NOCLIP from its last svc_playerinfo.
 */
function V_InNoclip() {
  if (host_state.noclip_anglehack) {
    return true;
  }

  const pplayer = CL_GetPredictedPlayer(cl.viewentity - 1);
  return pplayer !== null && (pplayer.flags & PF_NOCLIP) !== 0;
}

export function V_CalcRefdef(): void {
  V_DriftPitch();

  // ent is the player model (visible when out of body)
  const ent = cl_entities[cl.viewentity];
  // view is the weapon model (only visible from inside body)
  const view = cl.viewent;

  // Use predicted position for local player when running remotely (QuakeWorld-style prediction)
  // Use server-interpolated position when running locally, during demos, or if prediction is disabled
  const usePrediction = V_UsePrediction();
  // a prediction correction decays in the view (Icaro, cl_pred.ts)
  let playerorg = ent.origin;
  if (usePrediction) {
    VectorAdd(cl_simorg, cl_simsmooth, _calcrefdef_origin);
    playerorg = _calcrefdef_origin;
  }
  const xr = isXRActive();

  // transform the view offset by the model's matrix to get the offset from
  // model origin for the view
  ent.angles[YAW] = cl.viewangles[YAW]; // the model should face the view dir
  ent.angles[PITCH] = -cl.viewangles[PITCH]; // the model should face the view dir

  // no view bob in WebXR (comfort)
  const bob = xr ? 0 : V_CalcBob();

  // refresh position
  VectorCopy(playerorg, r_refdef.vieworg);
  r_refdef.vieworg[2] += cl.viewheight + bob;

  // never let it sit exactly on a node line, because a water plane can
  // dissapear when viewed with the eye exactly on it.
  // the server protocol only specifies to 1/16 pixel, so add 1/32 in each axis
  r_refdef.vieworg[0] += 1.0 / 32;
  r_refdef.vieworg[1] += 1.0 / 32;
  r_refdef.vieworg[2] += 1.0 / 32;

  VectorCopy(cl.viewangles, r_refdef.viewangles);
  V_CalcViewRoll();
  if (xr === false) {
    V_AddIdle();
  }

  // offsets - QuakeWorld uses simangles for prediction
  const forward = _calcrefdef_forward;
  const right = _calcrefdef_right;
  const up = _calcrefdef_up;
  if (usePrediction) {
    AngleVectors(cl_simangles, forward, right, up);
  } else {
    // Use entity angles like WinQuake for local play
    const angles = _calcrefdef_angles;
    angles[PITCH] = -ent.angles[PITCH]; // because entity pitches are actually backward
    angles[YAW] = ent.angles[YAW];
    angles[ROLL] = ent.angles[ROLL];
    AngleVectors(angles, forward, right, up);
  }

  for (let i = 0; i < 3; i++) {
    r_refdef.vieworg[i] += scr_ofsx.value * forward[i] +
      scr_ofsy.value * right[i] +
      scr_ofsz.value * up[i];
  }

  V_BoundOffsets(playerorg);

  // set up gun position - QuakeWorld uses simangles for prediction
  if (usePrediction) {
    VectorCopy(cl_simangles, view.angles);
  } else {
    VectorCopy(cl.viewangles, view.angles);
  }

  CalcGunAngle();

  VectorCopy(playerorg, view.origin);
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
  // over the player's think interval (R_SetupAliasFrame)
  if ((ent.lerpflags & LERP_FINISH) !== 0) {
    view.lerpflags |= LERP_FINISH;
    view.lerpfinish = ent.lerpfinish;
  } else {
    view.lerpflags &= ~LERP_FINISH;
  }

  view.model = cl.model_precache[cl.stats[STAT_WEAPON]];
  view.frame = cl.stats[STAT_WEAPONFRAME];
  view.colormap = null; // vid.colormap

  // set up the refresh position (no weapon kick in WebXR)
  if (xr === false) {
    V_AddPunchAngles(r_refdef.viewangles);
  }

  // smooth out stair step ups
  // QuakeWorld uses predicted onground state
  // Deliberate deviation, from FitzQuake/Ironwail (view.c V_CalcRefdef):
  // no smoothing in noclip, where FL_ONGROUND stays set and flying up
  // lagged the view. Ironwail tests noclip_anglehack, which is only set
  // where the server runs, so also check the view player's PF_NOCLIP.
  const onGround = usePrediction ?
    (cl_state.cl_simonground !== -1) :
    cl.onground;
  if (V_InNoclip() === false && onGround && playerorg[2] - _oldz > 0) {
    let steptime = cl.time - cl.oldtime;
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
    r_refdef.vieworg[2] += _oldz - playerorg[2];
    view.origin[2] += _oldz - playerorg[2];
  } else {
    _oldz = playerorg[2];
  }

  if (Cvar_VariableValue("chase_active") !== 0 && _Chase_Update != null) {
    _Chase_Update();
  }
}

/**
 * gl_rmain.c R_DrawViewModel's client-side gates (decision 7): no viewmodel
 * in chase view, while the game's items hide it (Quake: invisibility,
 * GameClient.hidesViewModel), or once dead. The renderer reads the
 * answer from RenderFrame.drawviewmodel.
 */
export function V_DrawViewModel(): boolean {
  const client = game_client_state.client;
  return Cvar_VariableValue("chase_active") === 0 &&
    (client === null || !client.hidesViewModel(cl.items)) &&
    cl.stats[STAT_HEALTH] > 0;
}

/**
 * The player's clipping box goes from (-16 -16 -24) to (16 16 32) from
 * the entity origin, so any view position inside that will be valid
 */
export function V_RenderView(): void {
  if (con_state.con_forcedup) {
    return;
  }

  // don't allow cheats in multiplayer
  if (cl.maxclients > 1) {
    Cvar_Set("scr_ofsx", "0");
    Cvar_Set("scr_ofsy", "0");
    Cvar_Set("scr_ofsz", "0");
  }

  if (cl.intermission !== 0) {
    // intermission / finale rendering
    V_CalcIntermissionRefdef();
  } else {
    if (cl.paused === 0) {
      V_CalcRefdef();
    }
  }

  if (cl_state.cl_renderer === null) return;

  // The renderer reads these from the frame, not from client state
  // (docs/design/engine-interfaces.md 2.1)
  cl_frame.drawviewmodel = V_DrawViewModel();
  cl_frame.v_gamma = v_gamma.value;
  cl_frame.v_contrast = v_contrast.value;
  Fog_FillFrame();

  // gl_rmain.c R_SetupFrame finds the view leaf and calls V_SetContentsColor
  // and V_CalcBlend; through the port the renderer returns the leaf's
  // contents and the client runs them. 0 means R_RenderView will return
  // early (r_norefresh, no world), which left the blend alone before too.
  // Deviation (engine-interfaces 4.5): the two calls now run before
  // R_AnimateLight and the r_framecount increment, not after.
  const contents = cl_state.cl_renderer.beginView(r_refdef.vieworg);
  if (contents !== 0) {
    V_SetContentsColor(contents);
    V_CalcBlend();
  }

  // R_PushDlights then R_RenderView, which returns early on refused frames
  cl_state.cl_renderer.renderView(cl_frame);
}

export function V_Init(): void {
  // SERVER_OK: AD, Copper t_void.qc, Alkaline and progs_dump cshift.qc
  Cmd_AddCommand("v_cshift", V_cshift_f, SERVER_OK);
  // SERVER_OK: quakec items.qc and every mod: bonus flash on pickup
  Cmd_AddCommand("bf", V_BonusFlash_f, SERVER_OK);
  Cmd_AddCommand("centerview", V_StartPitchDrift);

  Cvar_RegisterVariable(lcd_x);
  Cvar_RegisterVariable(lcd_yaw);

  Cvar_RegisterVariable(v_centermove);
  Cvar_RegisterVariable(v_centerspeed);

  Cvar_RegisterVariable(v_iyaw_cycle);
  Cvar_RegisterVariable(v_iroll_cycle);
  Cvar_RegisterVariable(v_ipitch_cycle);
  Cvar_RegisterVariable(v_iyaw_level);
  Cvar_RegisterVariable(v_iroll_level);
  Cvar_RegisterVariable(v_ipitch_level);

  Cvar_RegisterVariable(v_idlescale);
  Cvar_RegisterVariable(gl_cshiftpercent);
  Cvar_RegisterVariable(gl_cshiftpercent_contents); // QuakeSpasm
  Cvar_RegisterVariable(gl_cshiftpercent_damage); // QuakeSpasm
  Cvar_RegisterVariable(gl_cshiftpercent_bonus); // QuakeSpasm
  Cvar_RegisterVariable(gl_cshiftpercent_powerup); // QuakeSpasm

  Cvar_RegisterVariable(scr_ofsx);
  Cvar_RegisterVariable(scr_ofsy);
  Cvar_RegisterVariable(scr_ofsz);
  Cvar_RegisterVariable(cl_rollspeed);
  Cvar_RegisterVariable(cl_rollangle);
  Cvar_RegisterVariable(cl_bob);
  Cvar_RegisterVariable(cl_bobcycle);
  Cvar_RegisterVariable(cl_bobup);

  Cvar_RegisterVariable(v_kicktime);
  Cvar_RegisterVariable(v_kickroll);
  Cvar_RegisterVariable(v_kickpitch);

  Cvar_RegisterVariable(crosshair);
  Cvar_RegisterVariable(v_gunkick); //johnfitz
  Cvar_RegisterVariable(r_viewmodel_quake);
  Cvar_RegisterVariable(cl_crossx);
  Cvar_RegisterVariable(cl_crossy);

  BuildGammaTable(1.0); // no gamma yet
  Cvar_RegisterVariable(v_gamma);
  Cvar_RegisterVariable(v_contrast);

  // Lazy-load Chase_Update to avoid circular dependency
  import("./chase.ts").then((mod) => {
    _Chase_Update = mod.Chase_Update;
  });
}

INPUT_RegisterPort({
  vStopPitchDrift: V_StopPitchDrift,
  noclipAngleHack: () => host_state.noclip_anglehack,
});
