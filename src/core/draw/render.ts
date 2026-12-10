// Origin: WinQuake/render.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_rmain.c
// public interface to refresh functions

import { URL_SAFE } from "../../platform/trust.ts";
import {
  dlight_t,
  efrag_t,
  entity_t,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
} from "../common/engine_defs.ts";
import { type CvarDesc, vrect_t } from "../../platform/vid_state.ts";

export {
  dlight_t,
  efrag_t,
  entity_t,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
};

// Constants

export const MAXCLIPPLANES = 11;

export const TOP_RANGE = 16; // soldier uniform colors
export const BOTTOM_RANGE = 96;

// Deliberate deviation, from QuakeSpasm/Ironwail (gl_rmain.c): not in id's
// Quake. Plain objects, as glquake.ts's cvars are, so importers in an import
// cycle never meet a class in its TDZ; gl_rmain.ts R_Init registers them.
// QS and Ironwail default r_lerpmodels and r_lerpmove to 1 (Ironwail
// archives them); here they default to 0, so the game looks as id's does
// until a player turns them on.
//   r_lerpmodels 1: blend alias-model animation frames, except models in
//                   r_nolerp_list; 2: blend those too, and don't stop for
//                   muzzle flashes.
//   r_lerpmove 1:   blend MOVETYPE_STEP entities (monsters) between the
//                   positions the server sends every think (0.1 s).
export const r_lerpmodels: CvarDesc = {
  name: "r_lerpmodels",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const r_lerpmove: CvarDesc = {
  name: "r_lerpmove",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const r_nolerp_list: CvarDesc = {
  name: "r_nolerp_list",
  string: "", // the game's noLerpModels (CL_Host_Register)
  value: 0,
};

// refdef_t -- refresh definition
//
// !!! if this is changed, it must be changed in asm_draw.h too !!!

export class refdef_t {
  declare vrect: vrect_t;
  declare vrectScale: number;
  declare aliasvrect: vrect_t;
  declare vrectright: number;
  declare vrectbottom: number;
  declare aliasvrectright: number;
  declare aliasvrectbottom: number;
  declare vrectrightedge: number;
  declare fvrectx: number;
  declare fvrecty: number;
  declare fvrectx_adj: number;
  declare fvrecty_adj: number;
  declare vrect_x_adj_shift20: number;
  declare vrectright_adj_shift20: number;
  declare fvrectright_adj: number;
  declare fvrectbottom_adj: number;
  declare fvrectright: number;
  declare fvrectbottom: number;
  declare horizontalFieldOfView: number;
  declare xOrigin: number;
  declare yOrigin: number;
  declare vieworg: Float32Array;
  declare viewangles: Float32Array;
  declare fov_x: number;
  declare fov_y: number;
  declare ambientlight: number;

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

// Registered by SCR_Init (GLQuake never registered it; Ironwail does in
// gl_rmisc.c R_Init). Fitz, QS and Ironwail default to 1 and archive it; 0
// keeps GLQuake's unwarped view. Deviation: registered by the client, not
// the renderer, so a host with no renderer still accepts cfgs that set it
// (docs/design/engine-interfaces.md 4.5).
export const r_waterwarp: CvarDesc = {
  name: "r_waterwarp",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

// Ironwail registers it in SCR_Init, as SCR_Init does here.
export const cl_gun_fovscale: CvarDesc = {
  name: "cl_gun_fovscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

// Ironwail gl_screen.c: view model offsets, right, up and forward
export const cl_gun_x: CvarDesc = {
  name: "cl_gun_x",
  string: "0",
  value: 0,
  archive: true,
};

export const cl_gun_y: CvarDesc = {
  name: "cl_gun_y",
  string: "0",
  value: 0,
  archive: true,
};

export const cl_gun_z: CvarDesc = {
  name: "cl_gun_z",
  string: "0",
  value: 0,
  archive: true,
};

// view origin
export const r_origin = new Float32Array(3);
export const vpn = new Float32Array(3); // view plane normal (forward)
export const vright = new Float32Array(3); // view right vector
export const vup = new Float32Array(3); // view up vector

// R_AddEfrags and R_RemoveEfrags implemented in gl_refrag.ts
export { R_AddEfrags, R_RemoveEfrags, R_StoreEfrags } from "./gl_refrag.ts";
