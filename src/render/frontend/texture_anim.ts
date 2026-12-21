// Origin: WinQuake/gl_rsurf.c
// R_TextureAnimation: the frame a texture shows (world_materials.ts writes each
// view's).

import { sysError } from "../../platform/sys.ts";
import type { Texture } from "../../sim/model/types_brush.ts";

/**
 * The texture for the time and the entity's frame. Takes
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
  if (entityFrame !== 0) {
    const alternate = base.alternateAnims ?? null;
    if (alternate !== null) base = alternate;
  }

  if (base.animTotal === 0) {
    return base;
  }

  const reletive = tenths % base.animTotal;

  let count = 0;
  while (base.animMin > reletive || base.animMax <= reletive) {
    const next = base.animNext ?? null;
    if (next === null) {
      sysError("R_TextureAnimation: broken cycle");
    }
    base = next;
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
