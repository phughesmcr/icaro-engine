// Origin: WinQuake/gl_rsurf.c; WinQuake/gl_warp.c
// R_TextureAnimation
//
// Split out of gl_rsurf.ts: texture animation and the frame clock that the
// world, water, sky and brush entity code share (R_WarpTime is gl_warp.c's
// realtime; see its comment).

import * as THREE from "three";
import { Sys_Error } from "../platform/sys.ts";
import { glUpdateWorldMaterialTextures } from "./gl_materials.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import type { texture_t } from "../core/model/mod_types.ts";

/**
 * rWarpTime: the clock for water turbulence and the sky scroll. id uses
 * realtime, so both keep moving while the game is paused. Deliberate deviation
 * (QuakeSpasm/Ironwail): use cl.time, which stops with the game. The underwater
 * vertex warp stays on realtime as in id; QuakeSpasm and Ironwail don't
 * have it.
 */
export function rWarpTime(): number {
  return r_bound.r_frame !== null ? r_bound.r_frame.time : 0;
}

/**
 * The frame clock the per-surface readers share: [0] cl.time, [1] realtime.
 * The RenderFrame clock getters return doubles, so every read allocated a heap
 * number (about 15 KB a frame on lqdm4); rDrawWorld, rDrawBrushModel and
 * rDrawWaterSurfaces read it once each through rReadFrameClock, and
 * rTextureAnimationFrame and rDrawTurbSurface read this scratch. A typed
 * array element read does not allocate; a module `let` double would.
 */
export const rClock = new Float64Array(2);

/** Reads the frame clock into rClock: once per frame entry, never per surface. */
export function rReadFrameClock(): void {
  const frame = r_bound.r_frame;
  if (frame !== null) {
    rClock[0] = frame.time;
    rClock[1] = frame.realtime;
  } else {
    rClock[0] = 0;
    rClock[1] = 0;
  }
}

export function rWaterWarpTime(time: number): number {
  const period = Math.PI * 2;
  const t = time % period;
  return t < 0 ? t + period : t;
}

/**
 * The maps rUpdateAnimatedMaterial swaps on a material that is not a world
 * material.
 */
type AnimatedMaterial = THREE.Material & {
  map?: THREE.Texture | null;
  emissive?: THREE.Color;
  emissiveMap?: THREE.Texture | null;
};

/**
 * rTextureAnimation: the texture for the time and the entity's frame. Takes
 * the frame, as QuakeSpasm's and Ironwail's `R_TextureAnimation (base,
 * frame)` do, where WinQuake read currententity.
 * @see WinQuake/gl_rsurf.c R_TextureAnimation
 */
export function rTextureAnimation(
  base: texture_t,
  entityFrame: number,
): texture_t {
  rReadFrameClock();
  return rTextureAnimationFrame(base, entityFrame);
}

/**
 * rTextureAnimation on the clock rReadFrameClock last read: the per-surface
 * and per-frame loops call this, after one read for the whole frame.
 */
export function rTextureAnimationFrame(
  base: texture_t,
  entityFrame: number,
): texture_t {
  let count;

  if (entityFrame != null && entityFrame !== 0) {
    if (base.alternate_anims != null) {
      base = base.alternate_anims;
    }
  }

  if (base.anim_total === 0) {
    return base;
  }

  // rClock[0] is 0 until a frame is bound
  const reletive = ((rClock[0] * 10) | 0) % base.anim_total;

  count = 0;
  while (base.anim_min > reletive || base.anim_max <= reletive) {
    base = base.anim_next!; // null is the broken cycle below
    if (base == null) {
      Sys_Error("R_TextureAnimation: broken cycle");
    }
    if (++count > 100) {
      Sys_Error("R_TextureAnimation: infinite cycle");
    }
  }

  return base;
}

export function rUpdateAnimatedMaterial(
  material: AnimatedMaterial,
  baseTexture: texture_t,
  entityFrame = 0,
): boolean {
  rReadFrameClock();
  return rUpdateAnimatedMaterialFrame(material, baseTexture, entityFrame);
}

/** rUpdateAnimatedMaterial on the clock rReadFrameClock last read. */
export function rUpdateAnimatedMaterialFrame(
  material: AnimatedMaterial,
  baseTexture: texture_t,
  entityFrame: number,
): boolean {
  const animatedTexture = rTextureAnimationFrame(baseTexture, entityFrame);
  const diffuse =
    animatedTexture != null && animatedTexture.gl_texture != null ?
      animatedTexture.gl_texture :
      baseTexture.gl_texture;

  if (material.userData?.quakeWorld !== undefined) {
    const fullbright = diffuse != null && diffuse._fullbright != null ?
      diffuse._fullbright :
      null;
    return glUpdateWorldMaterialTextures(material, diffuse, fullbright);
  }

  const hadMap = material.map != null;
  const hasMap = diffuse != null;
  const supportsEmissive = material.emissive != null;
  const fullbright =
    supportsEmissive && diffuse != null && diffuse._fullbright != null ?
      diffuse._fullbright :
      null;
  const oldFullbright = supportsEmissive && material.emissiveMap != null ?
    material.emissiveMap :
    null;

  if (material.map === diffuse && oldFullbright === fullbright) {
    return false;
  }

  material.map = diffuse;
  if (hadMap !== hasMap) {
    material.needsUpdate = true;
  }

  if (supportsEmissive) {
    const hadFullbright = oldFullbright != null;
    const hasFullbright = fullbright != null;
    material.emissiveMap = fullbright;
    // supportsEmissive: emissive is set
    if (hasFullbright) {
      material.emissive!.setRGB(1, 1, 1);
    } else {
      material.emissive!.setRGB(0, 0, 0);
    }

    if (hadFullbright !== hasFullbright) {
      material.needsUpdate = true;
    }
  }

  return true;
}
