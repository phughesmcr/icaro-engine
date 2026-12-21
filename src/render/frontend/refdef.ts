// Origin: WinQuake/render.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_rmain.c
// public interface to refresh functions

import { URL_SAFE } from "../../platform/trust.ts";
import { VRect } from "../../platform/vid_state.ts";
import type { CvarDesc } from "../../platform/cvar_desc.ts";

// Constants

export const MAXCLIPPLANES = 11;

export const TOP_RANGE = 16; // soldier uniform colors
export const BOTTOM_RANGE = 96;

/**
 * buildSurfaceDisplayList keeps colinear points (frontend/world_desc.ts);
 * frontInit registers it.
 */
export const gl_keeptjunctions: CvarDesc = {
  name: "gl_keeptjunctions",
  string: "0",
  value: 0,
};

// Deliberate deviation, from QuakeSpasm/Ironwail (gl_rmain.c): not in id's
// Quake. Plain objects, as definitions.ts's cvars are, so importers in an import
// cycle never meet a class in its TDZ; startup.ts frontInit registers them.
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

// id's cvars the instance fill reads (render/frontend/instances.ts).
// startup.ts frontInit registers them.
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

// The player skins' cvars (render/frontend/player_skin.ts).
// startup.ts frontInit registers them. gl_max_size, which they also read,
// is in shared/cvars.ts.
export const gl_nocolors: CvarDesc = {
  name: "gl_nocolors",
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
  /** How much fovY was widened for an upright view (scrViewWiden), else 1 */
  declare viewWiden: number;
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
    this.viewWiden = 1;

    this.ambientlight = 0;
  }
}

// Globals

/** @see QuakeSpasm Quake/gl_rmain.c r_refdef */
export const rRefdef = new RefDef();

/** gl_rmain.c: 1 draws no views (view_setup.ts viewRefused). */
export const r_drawworld: CvarDesc = {
  name: "r_drawworld",
  string: "1",
  value: 1,
};
export const r_norefresh: CvarDesc = {
  name: "r_norefresh",
  string: "0",
  value: 0,
};

// view origin
/** @see QuakeSpasm Quake/gl_rmain.c r_origin */
export const rOrigin = new Float32Array(3);
export const vpn = new Float32Array(3); // view plane normal (forward)
export const vright = new Float32Array(3); // view right vector
export const vup = new Float32Array(3); // view up vector

// The light cvars and style values the front-end's lighting reads
// (dynamic_light.ts, lightmap.ts), moved from definitions.ts, which re-exports them.

export const r_dynamic: CvarDesc = {
  name: "r_dynamic",
  string: "1",
  value: 1,
  archive: true, // QuakeSpasm gl_rmain.c (CVAR_ARCHIVE)
  flags: URL_SAFE,
};

/** The side of a water polygon's grid (warp.ts subdividePolygon). */
export const gl_subdivide_size: CvarDesc = {
  name: "gl_subdivide_size",
  string: "128",
  value: 128,
  archive: true,
};

/**
 * How liquids warp. 0 draws the wave of QuakeSpasm Quake/gl_warp.c
 * R_UpdateWarpTextures for each pixel, as Ironwail's gl_shaders.h does; 1
 * warps at the corners of gl_subdivide_size's polygons (DrawWaterPoly).
 */
export const r_oldwater: CvarDesc = {
  name: "r_oldwater",
  string: "0",
  value: 0,
  archive: true,
};

export const r_novis: CvarDesc = {
  name: "r_novis",
  string: "0",
  value: 0,
  archive: true,
};

/**
 * Sky in one flat colour, the average of the cloud layer's opaque pixels, or
 * the fog colour in fog; no skybox or skyroom either.
 * @see QuakeSpasm Quake/gl_sky.c Sky_DrawSky (Ironwail registers it but never
 * reads it)
 */
export const r_fastsky: CvarDesc = { name: "r_fastsky", string: "0", value: 0 };

/**
 * Scales the speed of a skybox's wind (the skywind commands, sky.ts); 0 stops
 * it.
 * @see Ironwail Quake/gl_sky.c r_skywind
 */
export const r_skywind: CvarDesc = {
  name: "r_skywind",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * The cloud layer's opacity over the scrolling sky (not a skybox).
 * @see QuakeSpasm Quake/gl_sky.c Sky_DrawFaceQuad
 */
export const r_skyalpha: CvarDesc = {
  name: "r_skyalpha",
  string: "1",
  value: 1,
};

/**
 * 0 doesn't draw the surfaces a sky leaf holds; 1 draws them, as GLQuake did.
 * @see QuakeSpasm Quake/r_world.c R_MarkSurfaces
 */
export const r_oldskyleaf: CvarDesc = {
  name: "r_oldskyleaf",
  string: "0",
  value: 0,
};

/** The liquids' opacity (liquid_alpha.ts). */
export const r_wateralpha: CvarDesc = {
  name: "r_wateralpha",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

// Deliberate deviation, from QuakeSpasm (gl_rmain.c): per-liquid alpha.
// 0 means "use r_wateralpha", so the defaults keep GLQuake's look. QS
// registers them in R_Init (gl_rmisc.c); here frontInit (startup.ts) does.

/** Per-liquid lava alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_lavaalpha: CvarDesc = {
  name: "r_lavaalpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

/** Per-liquid slime alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_slimealpha: CvarDesc = {
  name: "r_slimealpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

/** Per-liquid teleporter alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_telealpha: CvarDesc = {
  name: "r_telealpha",
  string: "0",
  value: 0,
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
 * How liquids are drawn (FTEQW engine/client/renderer.c r_waterstyle): 2 or
 * more is refraction, where see-through water and slime (alpha below 1) show
 * what is behind them bent by the waves, from a copy of the view made only
 * while such a liquid is drawn. Anything less is the usual blend. FTEQW's 0
 * (flat colour), 3 (with reflection), 4 and 5 are not made.
 *
 * Deliberate deviations: lava and teleporters keep style 1, as FTEQW's
 * r_lavastyle and r_telestyle (default 1) do, but there is no r_slimestyle,
 * slime follows this. FTEQW refracts a liquid of any opacity and mixes the
 * water's colour in by a fresnel term; here an opaque liquid doesn't refract,
 * and the water's texture is mixed in by its opacity.
 */
export const r_waterstyle: CvarDesc = {
  name: "r_waterstyle",
  string: "1",
  value: 1,
  archive: true,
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

/**
 * 0 (the default, as in QuakeSpasm; Ironwail has no such cvar) adds dynamic
 * lights to the lightmaps. 1 draws GLQuake's additive coronas instead
 * (coronas.ts) and leaves the world unlit, as GLQuake, whose
 * default is 1, does. Archived as in QuakeSpasm.
 */
export const gl_flashblend: CvarDesc = {
  name: "gl_flashblend",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
