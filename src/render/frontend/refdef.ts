// Origin: WinQuake/render.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_rmain.c
// public interface to refresh functions

import { URL_SAFE } from "../../platform/trust.ts";
import { type CvarDesc, VRect } from "../../platform/vid_state.ts";

// Constants

export const MAXCLIPPLANES = 11;

export const TOP_RANGE = 16; // soldier uniform colors
export const BOTTOM_RANGE = 96;

/**
 * buildSurfaceDisplayList keeps colinear points (frontend/world_desc.ts);
 * startup.ts registers it.
 */
export const gl_keeptjunctions: CvarDesc = {
  name: "gl_keeptjunctions",
  string: "0",
  value: 0,
};

// Deliberate deviation, from QuakeSpasm/Ironwail (gl_rmain.c): not in id's
// Quake. Plain objects, as definitions.ts's cvars are, so importers in an import
// cycle never meet a class in its TDZ; scene_passes.ts rInit registers them.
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
  string: "", // the game's noLerpModels (clHostRegister)
  value: 0,
};
/**
 * Alias models that cast no shadow with r_shadows (QuakeSpasm and Ironwail
 * gl_rmain.c); the default is the game's noShadowModels (clHostRegister).
 */
export const r_noshadow_list: CvarDesc = {
  name: "r_noshadow_list",
  string: "",
  value: 0,
};

// id's cvars the instance fill reads (render/frontend/instances.ts);
// definitions.ts re-exports them. startup.ts rInit registers them.
export const r_drawentities: CvarDesc = {
  name: "r_drawentities",
  string: "1",
  value: 1,
};
export const r_drawviewmodel: CvarDesc = {
  name: "r_drawviewmodel",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const r_shadows: CvarDesc = {
  name: "r_shadows",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

// The player skins' cvars (render/frontend/player_skin.ts); definitions.ts
// re-exports them. startup.ts rInit registers them. gl_max_size also caps
// every upload (definitions.ts glScaledTextureSize).
export const gl_nocolors: CvarDesc = {
  name: "gl_nocolors",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
/**
 * gl_max_size defaults to 0 (no cap) as in QuakeSpasm and Ironwail, not id's
 * 1024, which downsizes larger textures. Deliberate deviation from
 * WinQuake/gl_draw.c.
 * @see QuakeSpasm Quake/gl_texmgr.c gl_max_size
 */
export const gl_max_size: CvarDesc = {
  name: "gl_max_size",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const gl_playermip: CvarDesc = {
  name: "gl_playermip",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

// RefDef -- refresh definition
//
// !!! if this is changed, it must be changed in asm_draw.h too !!!

/** @see WinQuake/render.h refdef_t */
export class RefDef {
  declare vrect: VRect;
  declare vrectScale: number;
  declare aliasvrect: VRect;
  declare vrectright: number;
  declare vrectbottom: number;
  declare aliasvrectright: number;
  declare aliasvrectbottom: number;
  declare vrectrightedge: number;
  declare fvrectx: number;
  declare fvrecty: number;
  /** @see WinQuake/render.h refdef_t.fvrectx_adj */
  declare fvrectxAdj: number;
  /** @see WinQuake/render.h refdef_t.fvrecty_adj */
  declare fvrectyAdj: number;
  /** @see WinQuake/render.h refdef_t.vrect_x_adj_shift20 */
  declare vrectXAdjShift20: number;
  /** @see WinQuake/render.h refdef_t.vrectright_adj_shift20 */
  declare vrectrightAdjShift20: number;
  /** @see WinQuake/render.h refdef_t.fvrectright_adj */
  declare fvrectrightAdj: number;
  /** @see WinQuake/render.h refdef_t.fvrectbottom_adj */
  declare fvrectbottomAdj: number;
  declare fvrectright: number;
  declare fvrectbottom: number;
  declare horizontalFieldOfView: number;
  declare xOrigin: number;
  declare yOrigin: number;
  declare vieworg: Float32Array;
  declare viewangles: Float32Array;
  declare fovX: number;
  declare fovY: number;
  declare ambientlight: number;

  constructor() {
    this.vrect = new VRect(); // subwindow in video for refresh
    this.vrectScale = 1; // backing pixels per virtual 2D coordinate
    this.aliasvrect = new VRect(); // scaled Alias version
    this.vrectright = 0;
    this.vrectbottom = 0; // right & bottom screen coords
    this.aliasvrectright = 0;
    this.aliasvrectbottom = 0; // scaled Alias versions
    this.vrectrightedge = 0; // rightmost right edge we care about
    this.fvrectx = 0;
    this.fvrecty = 0; // for floating-point compares
    this.fvrectxAdj = 0;
    this.fvrectyAdj = 0; // left and top edges, for clamping
    this.vrectXAdjShift20 = 0; // (vrect.x + 0.5 - epsilon) << 20
    this.vrectrightAdjShift20 = 0; // (vrectright + 0.5 - epsilon) << 20
    this.fvrectrightAdj = 0;
    this.fvrectbottomAdj = 0; // right and bottom edges, for clamping
    this.fvrectright = 0; // rightmost edge, for Alias clamping
    this.fvrectbottom = 0; // bottommost edge, for Alias clamping
    this.horizontalFieldOfView = 0; // at Z = 1.0, this many X is visible
    // 2.0 = 90 degrees
    this.xOrigin = 0; // should probably always be 0.5
    this.yOrigin = 0; // between be around 0.3 to 0.5

    this.vieworg = new Float32Array(3);
    this.viewangles = new Float32Array(3);

    this.fovX = 0;
    this.fovY = 0;

    this.ambientlight = 0;
  }
}

// Globals

/** @see QuakeSpasm Quake/gl_rmain.c r_refdef */
export const rRefdef = new RefDef();

// Registered by SCR_Init (GLQuake never registered it; QuakeSpasm does in
// gl_rmisc.c R_Init). QuakeSpasm and Ironwail default to 1; only Ironwail
// archives it. 0 keeps GLQuake's unwarped view. 1 is Ironwail's screen warp
// (screen_warp.ts), above 1 its FOV wobble, QuakeSpasm's only mode
// (view_setup.ts viewSetup). Quake Info Pool's bug list #143 asks for the
// warp by default. Deviation: QuakeSpasm's 1 is the FOV wobble, which is 2
// here. Registered by the client, not the renderer, so a host with no
// renderer still accepts cfgs that set it
// (docs/design/engine-interfaces.md 4.5).
export const r_waterwarp: CvarDesc = {
  name: "r_waterwarp",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

/** gl_rmain.c: every luxel full bright. view_setup.ts holds it at 0 in multiplayer. */
export const r_fullbright: CvarDesc = {
  name: "r_fullbright",
  string: "0",
  value: 0,
};

/** gl_rmain.c: 1 draws no views (view_setup.ts viewRefused). */
export const r_norefresh: CvarDesc = {
  name: "r_norefresh",
  string: "0",
  value: 0,
};

// Ironwail registers it in SCR_Init, as SCR_Init does here.
export const cl_gun_fovscale: CvarDesc = {
  name: "cl_gun_fovscale",
  string: "1",
  value: 1,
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
/** @see QuakeSpasm Quake/gl_rmain.c r_origin */
export const rOrigin = new Float32Array(3);
export const vpn = new Float32Array(3); // view plane normal (forward)
export const vright = new Float32Array(3); // view right vector
export const vup = new Float32Array(3); // view up vector

// The light cvars and style values the front-end's lighting reads
// (dynamic_light.ts, lightmap.ts), moved from definitions.ts, which re-exports them.

/** @see WinQuake/gl_rmain.c d_lightstylevalue */
export const dLightStyleValue = new Int32Array(256);

export const r_dynamic: CvarDesc = {
  name: "r_dynamic",
  string: "1",
  value: 1,
  archive: true, // QuakeSpasm gl_rmain.c (CVAR_ARCHIVE)
  flags: URL_SAFE,
};

export const r_novis: CvarDesc = {
  name: "r_novis",
  string: "0",
  value: 0,
  archive: true,
};

/**
 * Below 1, the mirror texture's surfaces reflect (world_fill.ts mirrorGate).
 */
export const r_mirroralpha: CvarDesc = {
  name: "r_mirroralpha",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};

/**
 * 0 is GLQuake's unsorted path. The surfaces are batched either way; what is
 * left of it is that its view has no mirror.
 */
export const gl_texsort: CvarDesc = {
  name: "gl_texsort",
  string: "1",
  value: 1,
};

/**
 * r_litwater (QuakeSpasm/Ironwail gl_rmain.c): when the map has lit water
 * (Model haslitwater), its lightmapped liquid faces are drawn with their
 * lightmaps, as Ironwail's WORLDSHADER_WATER does: the texture coordinates
 * warp, the lightmap's don't. With 0, or on a map whose liquids are all
 * TEX_SPECIAL, they are drawn fullbright as before.
 */
export const r_litwater: CvarDesc = {
  name: "r_litwater",
  string: "1",
  value: 1,
};

/**
 * Light entities from the map's BSPX light grid, when it has one.
 * @see Quakespasm-Spiked Quake/gl_model.c mod_lightgrid
 */
export const mod_lightgrid: CvarDesc = {
  name: "mod_lightgrid",
  string: "1",
  value: 1,
};

/** A face this near the viewer's plane is on neither side (glquake.h). */
export const BACKFACE_EPSILON = 0.01;

/**
 * 0 (the default, as in QuakeSpasm; Ironwail has no such cvar) adds dynamic
 * lights to the lightmaps. 1 draws GLQuake's additive coronas instead
 * (dynamic_light.ts rRenderDlights) and leaves the world unlit, as GLQuake, whose
 * default is 1, does. Archived as in QuakeSpasm.
 */
export const gl_flashblend: CvarDesc = {
  name: "gl_flashblend",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
/**
 * FitzQuake's overbright lighting (QuakeSpasm gl_rmain.c, registered in
 * gl_rmisc.c R_Init). gl_overbright stores lightmaps at half scale, so light
 * above GLQuake's 128-sample clamp survives, and doubles them in the world
 * shader (frontend/lightmap.ts, lightmap.ts). gl_overbright_models doubles alias model light
 * (scene_passes.ts rSetupAliasLighting, mesh.ts). Both default to 1 and are
 * archived, as in QuakeSpasm; 0 gives GLQuake's lighting. Ironwail keeps only
 * gl_overbright_models and always overbrights the world.
 */
export const gl_overbright: CvarDesc = {
  name: "gl_overbright",
  string: "1",
  value: 1,
  archive: true,
};
