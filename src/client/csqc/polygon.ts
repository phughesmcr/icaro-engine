// Origin: FTEQW engine/client/pr_csqc.c; FTEQW engine/client/pr_menu.c; Quakespasm-Spiked Quake/pr_ext.c
/**
 * CSQC's polygons, lines and turned pictures: `R_BeginPolygon`,
 * `R_PolygonVertex`, `R_EndPolygon` and `R_EndPolygonRibbon`, `drawline`,
 * `drawrotpic`, `drawrotsubpic` and `drawrotpic_dp`, and the optional `drawflag`
 * argument of the other drawing builtins.
 *
 * A 2D polygon is appended to the 2D command list at once; a 3D one joins the
 * scene's polygons (src/render/frontend/scene_poly.ts), which `clearscene` empties and
 * `renderscene` draws. Quakespasm-Spiked has the 2D form only; this is FTEQW's
 * (docs/design/csqc-full-design.md, "2D builtins and polygons").
 *
 * Deviations from FTEQW, each noted where it is: texture coordinates are held
 * to 0..1 (the picture is a rectangle of an atlas page), a polygon of fewer
 * than three vertices draws nothing (FTE draws two as a line), `drawline`
 * takes its width in the program's pixels and is a line of that width (FTE
 * ignores it; DarkPlaces thickens along an axis), a DarkPlaces program's guess
 * between 2D and 3D waits for PR 28, and only the additive and modulate blends
 * of FTE's `DRAWFLAG_*` are drawn.
 *
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { vectorLength } from "../../sim/mathlib.ts";
import {
  D2D_BLEND_ADD,
  D2D_BLEND_ALPHA,
  D2D_BLEND_MODULATE,
} from "../../platform/ports/draw_flags.ts";
import {
  drawCachePicQC,
  drawLineEx,
  drawPackColor,
  drawPolygonEx,
  drawRotPicEx,
  drawSetBlend,
} from "../../ui/draw.ts";
import { PICFLAG_AUTO } from "../../platform/ports/draw_flags.ts";
import type { GLPic } from "../../platform/ports/render_port.ts";
import { scenePolyAddFan } from "../../render/frontend/scene_poly.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
  OFS_PARM7,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  prGlobalFloat,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
} from "../../vm/progs.ts";
import { type Builtin, qcvm } from "../../vm/progs_state.ts";
import { csqcView } from "./view.ts";

/** FTE's `DRAWFLAG_*` (pr_common.h) */
export const DRAWFLAG_ADDITIVE = 1;
export const DRAWFLAG_MODULATE = 2;
/** A polygon is 2D when the flags have this and `is2d` is not passed */
export const DRAWFLAG_2D = 1 << 2;
/** A polygon is drawn from both sides */
export const DRAWFLAG_TWOSIDED = 0x400;

/** Vertices one polygon holds (QSS's `polygon_verts` has 256) */
export const MAX_POLY_VERTS = 256;

// The polygon in the making: x, y, z, s, t a vertex, and its colour
const polyVerts = new Float32Array(MAX_POLY_VERTS * 5);
const polyColors = new Uint32Array(MAX_POLY_VERTS);
// the four corners of a ribbon's quad
const quadVerts = new Float32Array(4 * 5);
const quadColors = new Uint32Array(4);

const poly = {
  /** `R_BeginPolygon` was called and `R_EndPolygon` has not ended it */
  active: false,
  pic: null as GLPic | null,
  /** the name was not empty and no picture is called that: draw nothing */
  missing: false,
  is2d: false,
  blend: D2D_BLEND_ALPHA,
  twoSided: false,
  count: 0,
  warned: false,
};

/** Forgets a polygon begun and not ended (`clearscene`, unloading) */
export function csqcPolyClear(): void {
  poly.active = false;
  poly.pic = null;
  poly.count = 0;
}

/** The blend of FTE's flags (`flags & 3`): only 1 and 2 are drawn */
function flagBlend(flags: number): number {
  const mode = flags & 3;
  return mode === DRAWFLAG_ADDITIVE ?
    D2D_BLEND_ADD :
    mode === DRAWFLAG_MODULATE ?
    D2D_BLEND_MODULATE :
    D2D_BLEND_ALPHA;
}

/**
 * R_BeginPolygon #306 (shader, flags, is2d)
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonBegin
 */
function pfClR_BeginPolygon(): void {
  const name = prGlobalString(OFS_PARM0);
  const flags = qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) | 0 : 0;
  poly.is2d = qcvm.prArgc > 2 ?
    prGlobalFloat(OFS_PARM2) !== 0 :
    (flags & DRAWFLAG_2D) !== 0;
  poly.blend = flagBlend(flags);
  poly.twoSided = (flags & DRAWFLAG_TWOSIDED) !== 0;
  poly.pic = name === "" ? null : drawCachePicQC(name, PICFLAG_AUTO);
  poly.missing = name !== "" && poly.pic === null;
  poly.count = 0;
  poly.active = true;
}

/**
 * R_PolygonVertex #307 (origin, texcoords, rgb, alpha)
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonVertex
 */
function pfClR_PolygonVertex(): void {
  if (poly.active === false) return;
  if (poly.count >= MAX_POLY_VERTS) {
    if (poly.warned === false) {
      poly.warned = true;
      conPrintf(
        "R_PolygonVertex: a polygon holds %d vertices\n",
        MAX_POLY_VERTS,
      );
    }
    return;
  }
  const org = prGlobalVector(OFS_PARM0);
  const st = prGlobalVector(OFS_PARM1);
  const at = poly.count * 5;
  polyVerts[at] = org[0];
  polyVerts[at + 1] = org[1];
  polyVerts[at + 2] = org[2];
  polyVerts[at + 3] = st[0];
  polyVerts[at + 4] = st[1];
  polyColors[poly.count] = drawPackColor(
    prGlobalVector(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
  poly.count++;
}

/**
 * R_EndPolygon #308: draws the vertices since R_BeginPolygon as a fan. The
 * vertices go as 2D (x and y) or into the scene.
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonEnd
 */
function pfClR_EndPolygon(): void {
  if (poly.active === false) return;
  const n = poly.count;
  poly.count = 0;
  if (poly.missing || n < 3) return;

  if (poly.is2d) {
    // x, y, s, t a vertex
    for (let i = 0; i < n; i++) {
      polyVerts[i * 4] = polyVerts[i * 5];
      polyVerts[i * 4 + 1] = polyVerts[i * 5 + 1];
      polyVerts[i * 4 + 2] = polyVerts[i * 5 + 3];
      polyVerts[i * 4 + 3] = polyVerts[i * 5 + 4];
    }
    drawPolygonEx(poly.pic, polyVerts, polyColors, n, poly.blend);
    return;
  }

  scenePolyAddFan(
    poly.pic === null ? null : poly.pic.image ?? null,
    polyVerts,
    polyColors,
    n,
    poly.blend,
    poly.twoSided,
  );
}

const _tang = new Float32Array(3);
const _dir = new Float32Array(3);
const _eye = new Float32Array(3);

/** out = a x b, normalised (a zero vector stays zero) */
function crossNormalized(a: Float32Array, b: Float32Array, out: Float32Array) {
  out[0] = a[1] * b[2] - a[2] * b[1];
  out[1] = a[2] * b[0] - a[0] * b[2];
  out[2] = a[0] * b[1] - a[1] * b[0];
  const len = vectorLength(out);
  if (len > 0) {
    out[0] /= len;
    out[1] /= len;
    out[2] /= len;
  }
}

function normalize3(v: Float32Array): void {
  const len = vectorLength(v);
  if (len > 0) {
    v[0] /= len;
    v[1] /= len;
    v[2] /= len;
  }
}

/**
 * R_EndPolygonRibbon (width, stsep): the vertices since R_BeginPolygon are a
 * line, drawn as a strip that faces the view. Width is half the strip's, in
 * world units; the strip's far edge takes the texture coordinates of the
 * line's plus stsep (FTE gives the first row the separation).
 * Deviation: 3D only, a ribbon begun as 2D draws nothing. It is always drawn
 * from both sides: which face looks at the view depends on the line's
 * direction.
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonEndRibbon
 */
function pfClR_EndPolygonRibbon(): void {
  if (poly.active === false) return;
  const n = poly.count;
  poly.count = 0;
  if (poly.missing || n < 2 || poly.is2d) return;

  const width = prGlobalFloat(OFS_PARM0);
  const sep = prGlobalVector(OFS_PARM1);
  const eyeX = csqcView.origin[0];
  const eyeY = csqcView.origin[1];
  const eyeZ = csqcView.origin[2];

  // each vertex's two edges of the strip: A is at +tang, B at -tang. The
  // quads of a strip share them, so they are made as the loop goes.
  for (let i = 0; i < n; i++) {
    const a = i === 0 ? 0 : i - 1;
    const b = i === n - 1 ? n - 1 : i + 1;
    _dir[0] = polyVerts[b * 5] - polyVerts[a * 5];
    _dir[1] = polyVerts[b * 5 + 1] - polyVerts[a * 5 + 1];
    _dir[2] = polyVerts[b * 5 + 2] - polyVerts[a * 5 + 2];
    normalize3(_dir);
    _eye[0] = polyVerts[i * 5] - eyeX;
    _eye[1] = polyVerts[i * 5 + 1] - eyeY;
    _eye[2] = polyVerts[i * 5 + 2] - eyeZ;
    normalize3(_eye);
    crossNormalized(_dir, _eye, _tang);

    // corners of this vertex's two edges, kept as the strip's next quad needs
    // them: quadVerts holds A[i-1], A[i], B[i], B[i-1]
    if (i > 0) {
      // A[i-1] and B[i-1] are in slots 0 and 3 already
      writeCorner(1, i, width, sep[0], sep[1], _tang);
      writeCorner(2, i, -width, 0, 0, _tang);
      scenePolyAddFan(
        poly.pic === null ? null : poly.pic.image ?? null,
        quadVerts,
        quadColors,
        4,
        poly.blend,
        true,
      );
    }
    // this vertex's edges become the next quad's first
    writeCorner(0, i, width, sep[0], sep[1], _tang);
    writeCorner(3, i, -width, 0, 0, _tang);
  }
}

/** Corner k of the strip's quad: vertex i moved by side times tang */
function writeCorner(
  k: number,
  i: number,
  side: number,
  ds: number,
  dt: number,
  tang: Float32Array,
): void {
  const at = k * 5;
  const from = i * 5;
  quadVerts[at] = polyVerts[from] + side * tang[0];
  quadVerts[at + 1] = polyVerts[from + 1] + side * tang[1];
  quadVerts[at + 2] = polyVerts[from + 2] + side * tang[2];
  quadVerts[at + 3] = polyVerts[from + 3] + ds;
  quadVerts[at + 4] = polyVerts[from + 4] + dt;
  quadColors[k] = polyColors[i];
}

/**
 * drawline #315 (width, pos1, pos2, rgb, alpha, flags)
 * @see FTEQW engine/client/pr_menu.c PF_CL_drawline
 */
function pfClDrawline(): void {
  const from = prGlobalVector(OFS_PARM1);
  const to = prGlobalVector(OFS_PARM2);
  drawLineEx(
    from[0],
    from[1],
    to[0],
    to[1],
    prGlobalFloat(OFS_PARM0),
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
    qcvm.prArgc > 5 ? flagBlend(prGlobalFloat(OFS_PARM5) | 0) : D2D_BLEND_ALPHA,
  );
}

/** A pic by name, or null */
function csqcRotPic(parm: number): GLPic | null {
  return drawCachePicQC(prGlobalString(parm), PICFLAG_AUTO);
}

/**
 * drawrotpic (pivot, mins, maxs, pic, rgb, alpha, angle, flag): the whole
 * pic in the rectangle from mins to maxs about the pivot, turned by angle
 * degrees.
 * @see FTEQW engine/client/pr_menu.c PF_CL_drawrotpic
 */
function pfClDrawrotpic(): void {
  const pivot = prGlobalVector(OFS_PARM0);
  const mins = prGlobalVector(OFS_PARM1);
  const maxs = prGlobalVector(OFS_PARM2);
  drawRotPicEx(
    csqcRotPic(OFS_PARM3),
    0,
    0,
    1,
    1,
    pivot[0],
    pivot[1],
    mins[0],
    mins[1],
    maxs[0],
    maxs[1],
    prGlobalFloat(OFS_PARM6),
    prGlobalVector(OFS_PARM4),
    prGlobalFloat(OFS_PARM5),
    qcvm.prArgc > 7 ? flagBlend(prGlobalFloat(OFS_PARM7) | 0) : D2D_BLEND_ALPHA,
  );
  prSetGlobalFloat(OFS_RETURN, 1);
}

/**
 * drawrotsubpic (pivot, mins, maxs, pic, srcpos, srcsize, rgb, alphaangleflag):
 * drawrotpic of the part of the pic at srcpos of size srcsize (fractions of
 * it); the last vector holds the alpha, the angle and the flag.
 * @see FTEQW engine/client/pr_menu.c PF_CL_drawrotsubpic
 */
function pfClDrawrotsubpic(): void {
  const pivot = prGlobalVector(OFS_PARM0);
  const mins = prGlobalVector(OFS_PARM1);
  const maxs = prGlobalVector(OFS_PARM2);
  const srcpos = prGlobalVector(OFS_PARM4);
  const srcsize = prGlobalVector(OFS_PARM5);
  const aaf = prGlobalVector(OFS_PARM7);
  drawRotPicEx(
    csqcRotPic(OFS_PARM3),
    srcpos[0],
    srcpos[1],
    srcsize[0],
    srcsize[1],
    pivot[0],
    pivot[1],
    mins[0],
    mins[1],
    maxs[0],
    maxs[1],
    aaf[1],
    prGlobalVector(OFS_PARM6),
    aaf[0],
    flagBlend(aaf[2] | 0),
  );
  prSetGlobalFloat(OFS_RETURN, 1);
}

/**
 * drawrotpic_dp #329 (pivot, pic, size, org, angle, rgb, alpha, flag):
 * DarkPlaces' form. The pic's top left is org from the pivot, and the angle
 * turns the other way from drawrotpic's (DarkPlaces' `DrawQ_RotPic`).
 * Deviation: FTEQW's #329 adds org and turns the same way as drawrotpic.
 * @see DarkPlaces clvm_cmds.c VM_drawrotpic
 */
function pfClDrawrotpicDp(): void {
  const pivot = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  const org = prGlobalVector(OFS_PARM3);
  drawRotPicEx(
    csqcRotPic(OFS_PARM1),
    0,
    0,
    1,
    1,
    pivot[0],
    pivot[1],
    -org[0],
    -org[1],
    size[0] - org[0],
    size[1] - org[1],
    -prGlobalFloat(OFS_PARM4),
    prGlobalVector(OFS_PARM5),
    prGlobalFloat(OFS_PARM6),
    qcvm.prArgc > 7 ? flagBlend(prGlobalFloat(OFS_PARM7) | 0) : D2D_BLEND_ALPHA,
  );
  prSetGlobalFloat(OFS_RETURN, 1);
}

/**
 * A drawing builtin with FTE's optional drawflag argument: when the call has
 * argc arguments or more, parm holds the flag, and the additive blend (the
 * only one FTE's `PF_SelectDPDrawFlag` draws) is on for the call.
 * @see FTEQW engine/client/pr_menu.c PF_SelectDPDrawFlag
 */
export function csqcDrawFlagged(
  func: Builtin,
  argc: number,
  parm: number,
): Builtin {
  return () => {
    if (qcvm.prArgc < argc) {
      func();
      return;
    }
    drawSetBlend(
      ((prGlobalFloat(parm) | 0) & 3) === DRAWFLAG_ADDITIVE ?
        D2D_BLEND_ADD :
        D2D_BLEND_ALPHA,
    );
    try {
      func();
    } finally {
      drawSetBlend(D2D_BLEND_ALPHA);
    }
  };
}

/** The rows of the client's builtin table (number 0: bound by name) */
export const csqcPolyRows: [string, Builtin, number][] = [
  ["R_BeginPolygon", pfClR_BeginPolygon, 306],
  ["R_PolygonVertex", pfClR_PolygonVertex, 307],
  ["R_EndPolygon", pfClR_EndPolygon, 308],
  ["R_EndPolygonRibbon", pfClR_EndPolygonRibbon, 0],
  ["drawline", pfClDrawline, 315],
  ["drawrotpic_dp", pfClDrawrotpicDp, 329],
  ["drawrotpic", pfClDrawrotpic, 0],
  ["drawrotsubpic", pfClDrawrotsubpic, 0],
];
