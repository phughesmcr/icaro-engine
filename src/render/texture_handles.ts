// Origin: Icaro
// The three.js backend's texture handles (docs/design/stage-6-contracts.md,
// SceneResources). Core holds a texture as a number; this table maps it to
// the three.js texture, whose _fullbright is the handle's fullbright layer.
// Handles count up and are never reused: a slot is nulled when its handle is
// disposed, so a late external image for a freed handle finds null and is
// dropped. A map holds a few thousand textures, so the table grows by that
// much per level, in pointers.

import { glUnregisterTexture, type QuakeTexture } from "./definitions.ts";

const table: (QuakeTexture | null)[] = [];

/** Gives `texture` (and its fullbright layer) a new handle. */
export function rTextureAdd(texture: QuakeTexture): number {
  table.push(texture);
  return table.length - 1;
}

/** The texture behind `handle`, or null for -1, a freed or an unknown handle. */
export function rTexture(handle: number): QuakeTexture | null {
  if (handle < 0 || handle >= table.length) return null;
  return table[handle];
}

/** The fullbright layer of `handle`, or null if it has none. */
export function rTextureFullbright(handle: number): QuakeTexture | null {
  const texture = rTexture(handle);
  if (texture === null) return null;
  const fullbright = texture._fullbright;
  return fullbright === undefined ? null : fullbright;
}

/**
 * Frees `handle`'s texture and fullbright layer: unregisters them from the
 * texture-mode list and disposes their GPU memory. A second call, or -1, does
 * nothing.
 */
export function rTextureDispose(handle: number): void {
  const texture = rTexture(handle);
  if (texture === null) return;
  table[handle] = null;
  release(texture);
}

/**
 * Puts `texture` behind `handle` in place of its texture, which is freed as
 * rTextureDispose frees it: the handle stays, a material holding the old
 * texture finds a new one at the next draw. For a freed or unknown handle the
 * new texture is freed instead. Returns whether it was put there.
 */
export function rTextureReplace(
  handle: number,
  texture: QuakeTexture,
): boolean {
  const old = rTexture(handle);
  if (old === null) {
    release(texture);
    return false;
  }
  table[handle] = texture;
  if (old !== texture) release(old);
  return true;
}

function release(texture: QuakeTexture): void {
  const fullbright = texture._fullbright;
  if (fullbright !== undefined && fullbright !== null) {
    glUnregisterTexture(fullbright);
    fullbright.dispose();
  }
  texture._fullbright = null;
  glUnregisterTexture(texture);
  texture.dispose();
}

/** How many handles have been given out (tests). */
export function rTextureCount(): number {
  return table.length;
}
