// Origin: WinQuake/gl_rsurf.c
// R_TextureAnimation, and the view's material table it fills: each world
// material's current frame and its alternate frame (`+a`, for an entity frame
// that isn't 0), as texture handles (docs/design/stage-6-contracts.md, Tables
// written each view).

import type { MaterialFrames } from "../../platform/ports/scene_port.ts";
import { sysError } from "../../platform/sys.ts";
import type { Texture } from "../../sim/model/types.ts";
import {
  worldDescAnimated,
  worldDescMaterial,
  worldDescNumMaterials,
} from "./world_desc.ts";

/**
 * rTextureAnimation: the texture for the time and the entity's frame. Takes
 * the frame, as QuakeSpasm's and Ironwail's `R_TextureAnimation (base,
 * frame)` do, where WinQuake read currententity, and the time in tenths of a
 * second (`(int)(cl.time*10)`), so the caller reads the clock once.
 * @see WinQuake/gl_rsurf.c R_TextureAnimation
 */
export function textureAnimation(
  base: Texture,
  entityFrame: number,
  tenths: number,
): Texture {
  if (entityFrame != null && entityFrame !== 0) {
    if (base.alternateAnims != null) {
      base = base.alternateAnims;
    }
  }

  if (base.animTotal === 0) {
    return base;
  }

  const reletive = tenths % base.animTotal;

  let count = 0;
  while (base.animMin > reletive || base.animMax <= reletive) {
    base = base.animNext!; // null is the broken cycle below
    if (base == null) {
      sysError("R_TextureAnimation: broken cycle");
    }
    if (++count > 100) {
      sysError("R_TextureAnimation: infinite cycle");
    }
  }

  return base;
}

/** The time in tenths of a second that textureAnimation takes. */
export function textureAnimationTenths(time: number): number {
  return (time * 10) | 0;
}

/** Material m's two frames at `tenths`. */
function materialFramesWrite(
  frames: MaterialFrames,
  m: number,
  tenths: number,
): void {
  const base = worldDescMaterial(m);
  frames.texture[m] = textureAnimation(base, 0, tenths).glTexture;
  frames.alternate[m] = textureAnimation(base, 1, tenths).glTexture;
}

/**
 * Writes every material of the descriptor worldDescBuild last built
 * (SceneResources.loadWorld, which sized `frames` for them): the ones that
 * don't animate keep these until the next load.
 */
export function materialFramesLoad(
  frames: MaterialFrames,
  tenths: number,
): void {
  const count = worldDescNumMaterials();
  for (let m = 0; m < count; m++) materialFramesWrite(frames, m, tenths);
}

/**
 * Once a view: rewrites the materials that animate (worldDescAnimated) for
 * the time. No allocation.
 */
export function materialFramesFill(
  frames: MaterialFrames,
  tenths: number,
): void {
  const animated = worldDescAnimated();
  for (let a = 0; a < animated.length; a++) {
    materialFramesWrite(frames, animated[a], tenths);
  }
}
