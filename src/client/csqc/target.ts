// Origin: FTEQW engine/client/pr_csqc.c
/**
 * The render targets a client program draws scenes into (`VF_RT_DESTCOLOUR0`)
 * and then draws by name as any pic. A target is a picture on a page of its
 * own with no texels (`D2DTexture.target`): the renderer makes the GPU side
 * when a scene first draws into it or a 2D draw first samples it, and drops it
 * when the page is released. The table is fixed and made on first use.
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { d2dCreateTargetImage, d2dReleaseImage } from "../../ui/draw2d.ts";
import type { D2DImage } from "../../platform/ports/render_port.ts";
import { drawSetTargetPic } from "../../ui/draw.ts";
import type { GLPic } from "../../platform/ports/render_port.ts";

/** Targets a program may have at once */
export const CSQC_MAX_TARGETS = 8;
/** The longest side of a target, in texels */
export const CSQC_MAX_TARGET_SIZE = 2048;

/** `VF_RT_*`: the properties that name a texture (FTEQW pr_csqc.c) */
export const VF_RT_SOURCECOLOUR = 209;
export const VF_RT_DEPTH = 210;
export const VF_RT_RIPPLE = 211;
export const VF_RT_DESTCOLOUR0 = 212;
export const VF_RT_DESTCOLOUR7 = 219;
export const VF_ENVMAP = 220;

export interface CsqcTarget {
  readonly name: string;
  /** Replaced, and the old page released, when the size or format changes */
  image: D2DImage;
  readonly pic: GLPic;
  format: number;
  nearest: boolean;
}

const targets: CsqcTarget[] = [];
let _fullWarned = false;

/** The target of this name, or null */
export function csqcTargetFind(name: string): CsqcTarget | null {
  for (let i = 0; i < targets.length; i++) {
    if (targets[i].name === name) return targets[i];
  }
  return null;
}

/**
 * The 4-argument form of `setviewprop(VF_RT_DESTCOLOUR0, name, format, size)`:
 * makes the target, or changes its size or format (a new page, so what it
 * held is gone). format is `VF_RT_*`'s: 1 RGBA8, 2 RGBA16F, 3 RGBA32F, the
 * rest RGBA8 here, and negative for Nearest filtering. Null when the name is
 * empty, the size is not a size, or the table is full.
 * @see FTEQW engine/client/pr_csqc.c CSQC_SetProperty (VF_RT_DESTCOLOUR0)
 */
export function csqcTargetSet(
  name: string,
  format: number,
  width: number,
  height: number,
): CsqcTarget | null {
  if (name === "" || !(width >= 1 && height >= 1)) return null;
  width = Math.min(Math.trunc(width), CSQC_MAX_TARGET_SIZE);
  height = Math.min(Math.trunc(height), CSQC_MAX_TARGET_SIZE);
  const nearest = format < 0;
  const kind = Math.abs(Math.trunc(format));
  const fmt = kind >= 1 && kind <= 3 ? kind : 1;

  const target = csqcTargetFind(name);
  if (target !== null) {
    if (
      target.image.width === width && target.image.height === height &&
      target.format === fmt && target.nearest === nearest
    ) return target;
    d2dReleaseImage(target.image);
    target.image = d2dCreateTargetImage(width, height, fmt, nearest);
    target.pic.width = width;
    target.pic.height = height;
    target.pic.image = target.image;
    target.format = fmt;
    target.nearest = nearest;
    return target;
  }

  if (targets.length >= CSQC_MAX_TARGETS) {
    if (_fullWarned === false) {
      _fullWarned = true;
      conPrintf(
        "setviewprop: only " + CSQC_MAX_TARGETS + " render targets are kept\n",
      );
    }
    return null;
  }
  const image = d2dCreateTargetImage(width, height, fmt, nearest);
  const pic: GLPic = { width, height, image };
  const made: CsqcTarget = { name, image, pic, format: fmt, nearest };
  targets.push(made);
  drawSetTargetPic(name, pic);
  return made;
}

/** Drops every target, when the program unloads */
export function csqcTargetClear(): void {
  for (let i = 0; i < targets.length; i++) {
    d2dReleaseImage(targets[i].image);
    drawSetTargetPic(targets[i].name, null);
  }
  targets.length = 0;
  _fullWarned = false;
}
