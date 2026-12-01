// Ported from: WinQuake/render.h -- public interface to refresh functions

import { URL_SAFE } from "../platform/trust.ts";
import {
  dlight_t,
  efrag_t,
  entity_t,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
  r_scene,
  R_SetDebugServerHooks,
  R_SetScene,
  R_SetViewHooks,
} from "./engine_defs.ts";
import { vrect_t } from "../platform/vid_state.ts";
import { MSG_ReadByte, MSG_ReadChar, MSG_ReadCoord } from "./common.js";
import {
  R_BlobExplosion as _R_BlobExplosion,
  R_EntityParticles as _R_EntityParticles,
  R_LavaSplash as _R_LavaSplash,
  R_ParticleExplosion as _R_ParticleExplosion,
  R_ParticleExplosion2 as _R_ParticleExplosion2,
  R_RocketTrail as _R_RocketTrail,
  R_RunParticleEffect as _R_RunParticleEffect,
  R_TeleportSplash as _R_TeleportSplash,
} from "./r_part.js";

export {
  dlight_t,
  efrag_t,
  entity_t,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
  r_scene,
  R_SetDebugServerHooks,
  R_SetScene,
  R_SetViewHooks,
};

// Constants

export const MAXCLIPPLANES = 11;

export const TOP_RANGE = 16; // soldier uniform colors
export const BOTTOM_RANGE = 96;

// Deliberate deviation, from QuakeSpasm/Ironwail (gl_rmain.c): not in id's
// Quake. Plain objects, as glquake.js's cvars are, so importers in an import
// cycle never meet a class in its TDZ; gl_rmain.js R_Init registers them.
// QS and Ironwail default r_lerpmodels and r_lerpmove to 1 (Ironwail
// archives them); here they default to 0, so the game looks as id's does
// until a player turns them on.
//   r_lerpmodels 1: blend alias-model animation frames, except models in
//                   r_nolerp_list; 2: blend those too, and don't stop for
//                   muzzle flashes.
//   r_lerpmove 1:   blend MOVETYPE_STEP entities (monsters) between the
//                   positions the server sends every think (0.1 s).
export const r_lerpmodels = {
  name: "r_lerpmodels",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const r_lerpmove = {
  name: "r_lerpmove",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const r_nolerp_list = {
  name: "r_nolerp_list",
  string:
    "progs/flame.mdl,progs/flame2.mdl,progs/braztall.mdl,progs/brazshrt.mdl,progs/longtrch.mdl,progs/flame_pyre.mdl,progs/v_saw.mdl,progs/v_xfist.mdl,progs/h2stuff/newfire.mdl",
  value: 0,
};

// refdef_t -- refresh definition
//
// !!! if this is changed, it must be changed in asm_draw.h too !!!

export class refdef_t {
  constructor() {
    this.vrect = new vrect_t(); // subwindow in video for refresh
    this.vrectScale = 1; // backing pixels per virtual 2D coordinate
    this.aliasvrect = new vrect_t(); // scaled Alias version
    this.vrectright = 0;
    this.vrectbottom = 0; // right & bottom screen coords
    this.aliasvrectright = 0;
    this.aliasvrectbottom = 0; // scaled Alias versions
    this.vrectrightedge = 0; // rightmost right edge we care about
    this.fvrectx = 0;
    this.fvrecty = 0; // for floating-point compares
    this.fvrectx_adj = 0;
    this.fvrecty_adj = 0; // left and top edges, for clamping
    this.vrect_x_adj_shift20 = 0; // (vrect.x + 0.5 - epsilon) << 20
    this.vrectright_adj_shift20 = 0; // (vrectright + 0.5 - epsilon) << 20
    this.fvrectright_adj = 0;
    this.fvrectbottom_adj = 0; // right and bottom edges, for clamping
    this.fvrectright = 0; // rightmost edge, for Alias clamping
    this.fvrectbottom = 0; // bottommost edge, for Alias clamping
    this.horizontalFieldOfView = 0; // at Z = 1.0, this many X is visible
    // 2.0 = 90 degrees
    this.xOrigin = 0; // should probably always be 0.5
    this.yOrigin = 0; // between be around 0.3 to 0.5

    this.vieworg = new Float32Array(3);
    this.viewangles = new Float32Array(3);

    this.fov_x = 0;
    this.fov_y = 0;

    this.ambientlight = 0;
  }
}

// Globals

export const r_refdef = new refdef_t();

// view origin
export const r_origin = new Float32Array(3);
export const vpn = new Float32Array(3); // view plane normal (forward)
export const vright = new Float32Array(3); // view right vector
export const vup = new Float32Array(3); // view up vector

// R_AddEfrags and R_RemoveEfrags implemented in gl_refrag.js
export { R_AddEfrags, R_RemoveEfrags, R_StoreEfrags } from "./gl_refrag.js";

// Particle effects, implemented in r_part.js

export function R_ParseParticleEffect() {
  const org = new Float32Array(3);
  const dir = new Float32Array(3);

  for (let i = 0; i < 3; i++) {
    org[i] = MSG_ReadCoord();
  }
  for (let i = 0; i < 3; i++) {
    dir[i] = MSG_ReadChar() * (1.0 / 16);
  }

  const msgcount = MSG_ReadByte();
  const color = MSG_ReadByte();

  let count;
  if (msgcount === 255) {
    count = 1024;
  } else {
    count = msgcount;
  }

  _R_RunParticleEffect(org, dir, color, count);
}

export function R_RunParticleEffect(org, dir, color, count) {
  _R_RunParticleEffect(org, dir, color, count);
}

export function R_RocketTrail(start, end, type) {
  _R_RocketTrail(start, end, type);
}

export function R_EntityParticles(ent) {
  _R_EntityParticles(ent);
}

export function R_BlobExplosion(org) {
  _R_BlobExplosion(org);
}

export function R_ParticleExplosion(org) {
  _R_ParticleExplosion(org);
}

export function R_ParticleExplosion2(org, colorStart, colorLength) {
  _R_ParticleExplosion2(org, colorStart, colorLength);
}

export function R_LavaSplash(org) {
  _R_LavaSplash(org);
}

export function R_TeleportSplash(org) {
  _R_TeleportSplash(org);
}
