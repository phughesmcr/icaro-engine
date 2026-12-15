// Origin: WinQuake/glquake.h; WinQuake/gl_draw.c; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_rmain.c; Ironwail Quake/r_alias.c
// The cvars that both halves of the renderer read: the front-end (frontend/)
// and the three.js backend, which may not import each other. A cvar that only
// one half reads belongs to that half.

import { URL_SAFE } from "../../platform/trust.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";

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

/**
 * FitzQuake's overbright lighting (QuakeSpasm gl_rmain.c, registered in
 * gl_rmisc.c R_Init). gl_overbright stores lightmaps at half scale, so light
 * above GLQuake's 128-sample clamp survives, and doubles them in the world
 * shader (frontend/lightmap.ts, lightmap.ts). gl_overbright_models doubles alias model light
 * (frontend/alias_light.ts rSetupAliasLighting, mesh.ts). Both default to 1 and are
 * archived, as in QuakeSpasm; 0 gives GLQuake's lighting. Ironwail keeps only
 * gl_overbright_models and always overbrights the world.
 */
export const gl_overbright: CvarDesc = {
  name: "gl_overbright",
  string: "1",
  value: 1,
  archive: true,
};

/** FitzQuake's gl_overbright_models (gl_overbright has the doc for both). */
export const gl_overbright_models: CvarDesc = {
  name: "gl_overbright_models",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * 0 lights the palette's fullbright colours (224 up) like any other, drops
 * external glow images and turns off the flames' full light. 1 by default and
 * archived, as in QuakeSpasm and Ironwail.
 *
 * @see QuakeSpasm Quake/gl_rmain.c gl_fullbrights
 */
export const gl_fullbrights: CvarDesc = {
  name: "gl_fullbrights",
  string: "1",
  value: 1,
  archive: true,
};

/** gl_rmain.c: every luxel full bright. view_setup.ts holds it at 0 in multiplayer. */
export const r_fullbright: CvarDesc = {
  name: "r_fullbright",
  string: "0",
  value: 0,
};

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

/**
 * Caps every upload (definitions.ts glScaledTextureSize) and the player skins
 * (frontend/player_skin.ts). Defaults to 0 (no cap) as in QuakeSpasm and Ironwail, not id's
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

/**
 * r_pos 1 prints the view's position and angles every frame, instead of
 * r_speeds' line (QuakeSpasm and Ironwail gl_rmain.c).
 * @see Ironwail Quake/gl_rmain.c r_pos
 */
export const r_pos: CvarDesc = { name: "r_pos", string: "0", value: 0 };

/**
 * Below 1, the mirror texture's surfaces reflect (frontend/world_fill.ts mirrorGate), and the
 * backend draws them over the reflection at it.
 */
export const r_mirroralpha: CvarDesc = {
  name: "r_mirroralpha",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
