// Origin: WinQuake/gl_warp.c; WinQuake/gl_warp_sin.h; QuakeSpasm Quake/gl_warp.c; QuakeSpasm Quake/gl_sky.c; QuakeSpasm Quake/gl_model.c
// sky and water polygons

import { comHostError } from "../../net/sizebuf.ts";
import { gl_subdivide_size } from "./refdef.ts";
import { GLPoly, VERTEXSIZE } from "../../sim/model/types_brush.ts";
import { surfaceVertex } from "../../sim/model/types.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import { FLT_MAX } from "../../sim/mathlib.ts";
import type { Model } from "../../sim/model/types.ts";

export const skytexturenum = 0;

// the polygons made so far of the face being cut, and where in warpVecs its S
// vector, then its T vector, start (gl_warp.c warpface)
let warpPolys: GLPoly | null = null;
let warpVecs: Float32Array = new Float32Array(8);
let warpVec = 0;

// speed up sin calculations - Ed
// Ported from gl_warp_sin.h
// A table kept in rows: deno fmt would give each entry its own line
// deno-fmt-ignore
export const turbsin = new Float32Array( [
	0, 0.19633, 0.392541, 0.588517, 0.784137, 0.979285, 1.17384, 1.3677,
	1.56072, 1.75281, 1.94384, 2.1337, 2.32228, 2.50945, 2.69512, 2.87916,
	3.06147, 3.24193, 3.42044, 3.59689, 3.77117, 3.94319, 4.11282, 4.27998,
	4.44456, 4.60647, 4.76559, 4.92185, 5.07515, 5.22538, 5.37247, 5.51632,
	5.65685, 5.79398, 5.92761, 6.05767, 6.18408, 6.30677, 6.42566, 6.54068,
	6.65176, 6.75883, 6.86183, 6.9607, 7.05537, 7.14579, 7.23191, 7.31368,
	7.39104, 7.46394, 7.53235, 7.59623, 7.65552, 7.71021, 7.76025, 7.80562,
	7.84628, 7.88222, 7.91341, 7.93984, 7.96148, 7.97832, 7.99036, 7.99759,
	8, 7.99759, 7.99036, 7.97832, 7.96148, 7.93984, 7.91341, 7.88222,
	7.84628, 7.80562, 7.76025, 7.71021, 7.65552, 7.59623, 7.53235, 7.46394,
	7.39104, 7.31368, 7.23191, 7.14579, 7.05537, 6.9607, 6.86183, 6.75883,
	6.65176, 6.54068, 6.42566, 6.30677, 6.18408, 6.05767, 5.92761, 5.79398,
	5.65685, 5.51632, 5.37247, 5.22538, 5.07515, 4.92185, 4.76559, 4.60647,
	4.44456, 4.27998, 4.11282, 3.94319, 3.77117, 3.59689, 3.42044, 3.24193,
	3.06147, 2.87916, 2.69512, 2.50945, 2.32228, 2.1337, 1.94384, 1.75281,
	1.56072, 1.3677, 1.17384, 0.979285, 0.784137, 0.588517, 0.392541, 0.19633,
	0, - 0.19633, - 0.392541, - 0.588517, - 0.784137, - 0.979285, - 1.17384, - 1.3677,
	- 1.56072, - 1.75281, - 1.94384, - 2.1337, - 2.32228, - 2.50945, - 2.69512, - 2.87916,
	- 3.06147, - 3.24193, - 3.42044, - 3.59689, - 3.77117, - 3.94319, - 4.11282, - 4.27998,
	- 4.44456, - 4.60647, - 4.76559, - 4.92185, - 5.07515, - 5.22538, - 5.37247, - 5.51632,
	- 5.65685, - 5.79398, - 5.92761, - 6.05767, - 6.18408, - 6.30677, - 6.42566, - 6.54068,
	- 6.65176, - 6.75883, - 6.86183, - 6.9607, - 7.05537, - 7.14579, - 7.23191, - 7.31368,
	- 7.39104, - 7.46394, - 7.53235, - 7.59623, - 7.65552, - 7.71021, - 7.76025, - 7.80562,
	- 7.84628, - 7.88222, - 7.91341, - 7.93984, - 7.96148, - 7.97832, - 7.99036, - 7.99759,
	- 8, - 7.99759, - 7.99036, - 7.97832, - 7.96148, - 7.93984, - 7.91341, - 7.88222,
	- 7.84628, - 7.80562, - 7.76025, - 7.71021, - 7.65552, - 7.59623, - 7.53235, - 7.46394,
	- 7.39104, - 7.31368, - 7.23191, - 7.14579, - 7.05537, - 6.9607, - 6.86183, - 6.75883,
	- 6.65176, - 6.54068, - 6.42566, - 6.30677, - 6.18408, - 6.05767, - 5.92761, - 5.79398,
	- 5.65685, - 5.51632, - 5.37247, - 5.22538, - 5.07515, - 4.92185, - 4.76559, - 4.60647,
	- 4.44456, - 4.27998, - 4.11282, - 3.94319, - 3.77117, - 3.59689, - 3.42044, - 3.24193,
	- 3.06147, - 2.87916, - 2.69512, - 2.50945, - 2.32228, - 2.1337, - 1.94384, - 1.75281,
	- 1.56072, - 1.3677, - 1.17384, - 0.979285, - 0.784137, - 0.588517, - 0.392541, - 0.19633,
] );

/** @see WinQuake/gl_warp.c BoundPoly */
export function boundPoly(
  numverts: number,
  verts: Float32Array,
  mins: Float32Array,
  maxs: Float32Array,
): void {
  // id's gl_warp.c starts at +/-9999, which gives wrong bounds for any
  // vertex beyond 9999 units. QuakeSpasm starts at FLT_MAX instead.
  mins[0] = mins[1] = mins[2] = FLT_MAX;
  maxs[0] = maxs[1] = maxs[2] = -FLT_MAX;

  let vIdx = 0;
  for (let i = 0; i < numverts; i++) {
    for (let j = 0; j < 3; j++, vIdx++) {
      if (verts[vIdx] < mins[j]) {
        mins[j] = verts[vIdx];
      }
      if (verts[vIdx] > maxs[j]) {
        maxs[j] = verts[vIdx];
      }
    }
  }
}

// subdividePolygon
const subdivideMins = new Float32Array(3);
const subdivideMaxs = new Float32Array(3);
const subdivideDist = new Float32Array(65);

/** @see WinQuake/gl_warp.c SubdividePolygon */
function subdividePolygon(numverts: number, verts: Float32Array): void {
  if (numverts > 60) {
    // a cut can leave a piece one vertex longer than its face, so a face
    // of 60 edges can get here (Mod_LoadFaces refuses more)
    comHostError("GL_SubdivideSurface: numverts = " + numverts);
  }

  // the scratch is dead before the recursive calls below
  const mins = subdivideMins;
  const maxs = subdivideMaxs;
  boundPoly(numverts, verts, mins, maxs);

  for (let i = 0; i < 3; i++) {
    let m = (mins[i] + maxs[i]) * 0.5;
    m = gl_subdivide_size.value * Math.floor(m / gl_subdivide_size.value + 0.5);
    if (maxs[i] - m < 8) {
      continue;
    }
    if (m - mins[i] < 8) {
      continue;
    }

    // cut it
    const dist = subdivideDist;
    for (let j = 0; j < numverts; j++) {
      dist[j] = verts[j * 3 + i] - m;
    }

    // wrap cases
    dist[numverts] = dist[0];
    // copy first vert to end
    const wrapIdx = numverts * 3;
    verts[wrapIdx] = verts[0];
    verts[wrapIdx + 1] = verts[1];
    verts[wrapIdx + 2] = verts[2];

    const front: number[] = []; // flat array of vec3
    const back: number[] = [];
    let f = 0, b = 0;

    for (let j = 0; j < numverts; j++) {
      const vOff = j * 3;
      if (dist[j] >= 0) {
        front.push(verts[vOff], verts[vOff + 1], verts[vOff + 2]);
        f++;
      }

      if (dist[j] <= 0) {
        back.push(verts[vOff], verts[vOff + 1], verts[vOff + 2]);
        b++;
      }

      if (dist[j] === 0 || dist[j + 1] === 0) {
        continue;
      }
      if ((dist[j] > 0) !== (dist[j + 1] > 0)) {
        // clip point
        const frac = dist[j] / (dist[j] - dist[j + 1]);
        for (let k = 0; k < 3; k++) {
          const clipVal = verts[vOff + k] +
            frac * (verts[vOff + 3 + k] - verts[vOff + k]);
          front.push(clipVal);
          back.push(clipVal);
        }

        f++;
        b++;
      }
    }

    // Allocate extra room for the wrap vertex
    const frontArr = new Float32Array((f + 1) * 3);
    for (let fi = 0; fi < f * 3; fi++) frontArr[fi] = front[fi];
    const backArr = new Float32Array((b + 1) * 3);
    for (let bi = 0; bi < b * 3; bi++) backArr[bi] = back[bi];
    subdividePolygon(f, frontArr);
    subdividePolygon(b, backArr);
    return;
  }

  // No more subdivision needed - create a polygon
  warpMakePoly(numverts, verts);
}

/** Adds a polygon of `verts` (numverts vec3s) to warpPolys, with its s and t. */
function warpMakePoly(numverts: number, verts: Float32Array): void {
  const poly = warpPolys = new GLPoly(numverts, warpPolys);
  const vecs = warpVecs, u = warpVec, v = u + 4;
  for (let i = 0; i < numverts; i++) {
    const x = verts[i * 3], y = verts[i * 3 + 1], z = verts[i * 3 + 2];
    const o = i * VERTEXSIZE;
    poly.verts[o] = x;
    poly.verts[o + 1] = y;
    poly.verts[o + 2] = z;
    poly.verts[o + 3] = x * vecs[u] + y * vecs[u + 1] + z * vecs[u + 2];
    poly.verts[o + 4] = x * vecs[v] + y * vecs[v + 1] + z * vecs[v + 2];
  }
}

/** The polygons made since the last call. */
function warpTakePolys(): GLPoly | null {
  const polys = warpPolys;
  warpPolys = null;
  return polys;
}

/**
 * Breaks surface `surf` up along axial 64 unit
 * boundaries so that turbulent and sky warps
 * can be done reasonably.
 * @see WinQuake/gl_warp.c GL_SubdivideSurface
 */
export function glSubdivideSurface(model: Model, surf: number): GLPoly | null {
  const verts = warpFaceVerts(model, surf);
  subdividePolygon(model.surfaces!.numedges[surf], verts);
  return warpTakePolys();
}

/**
 * One polygon for the whole face, uncut: a sky face, which the shader draws
 * per pixel, so the seams of gl_subdivide_size have nothing to do.
 * @see QuakeSpasm Quake/gl_model.c Mod_PolyForUnlitSurface
 */
export function glPolyForUnlitSurface(
  model: Model,
  surf: number,
): GLPoly | null {
  const verts = warpFaceVerts(model, surf);
  warpMakePoly(model.surfaces!.numedges[surf], verts);
  return warpTakePolys();
}

/**
 * The face's edges as a polygon, numedges vec3s with room for a wrap vertex;
 * the next polygons take its texture vectors.
 */
function warpFaceVerts(model: Model, surf: number): Float32Array {
  // C reads loadmodel and its tables unchecked: a model with surfaces has them
  const { numedges, texinfo } = model.surfaces!;
  const vertexes = model.vertexes!;
  warpVecs = model.texinfo!.vecs;
  warpVec = texinfo[surf] * 8;
  const n = numedges[surf];
  const arr = new Float32Array((n + 1) * 3);
  for (let i = 0; i < n; i++) {
    const v = surfaceVertex(model, surf, i, 1);
    for (let j = 0; j < 3; j++) arr[i * 3 + j] = vertexes[v + j];
  }
  return arr;
}

/** What rInitSky reads of the sky miptex (model_upload.ts builds it). */
interface SkyMiptex {
  data: Uint8Array;
  offsets: ArrayLike<number>;
  width?: number;
  height?: number;
  name?: string;
  /** A Quake 64 sky: the layers are the top and bottom halves. */
  quake64?: boolean;
}

/** The sky's two layers, RGBA, both `width` by `height`. */
interface SkyLayers {
  width: number;
  height: number;
  solid: Uint8Array;
  alpha: Uint8Array;
  /**
   * r_fastsky's colour, 0..1: the average of the front layer's opaque pixels,
   * all of them on a Quake 64 sky (QuakeSpasm Sky_LoadTexture's skyflatcolor).
   */
  flat: [number, number, number];
}

/**
 * A sky texture is 256*128, with the right side being a masked overlay.
 * Returns two layers (solid sky and alpha sky) of the sky texture's pixels,
 * which model_upload.ts uploads.
 *
 * Deliberate deviation, from QuakeSpasm's Sky_LoadTexture (gl_sky.c): id
 * hard-codes 128*128 layers with a 256 stride, so a sky of any other size is
 * read wrongly (or past its end). Each layer here is width/2 by height, with a
 * warning for sizes other than 256*128. A texture too small to split gives no
 * sky (null). mt.width and mt.height default to 256 and 128 when the caller
 * doesn't pass them.
 *
 * A Quake 64 sky (QuakeSpasm Sky_LoadTextureQ64) is 32x64: the front layer on
 * top, drawn at alpha 128 all over, and the opaque back layer below it.
 * @see WinQuake/gl_warp.c R_InitSky
 */
export function rInitSky(
  mt: SkyMiptex,
  d8to24table: Uint32Array,
): SkyLayers | null {
  const src = mt.data;
  const srcOffset = mt.offsets[0];
  const width = mt.width !== undefined ? mt.width : 256;
  const height = mt.height !== undefined ? mt.height : 128;

  const quake64 = mt.quake64 === true;

  if (!quake64 && (width !== 256 || height !== 128)) {
    const name = mt.name !== undefined ? mt.name : "";
    conPrintf(
      "Sky texture " + name + " is " + width + " x " + height +
        ", expected 256 x 128\n",
    );
    if (width < 2 || height < 1) {
      return null;
    }
  }

  if (quake64 && (width !== 32 || height !== 64)) {
    const name = mt.name !== undefined ? mt.name : "";
    conDPrintf(
      "Q64 sky texture " + name + " is " + width + " x " + height +
        ", expected 32 x 64\n",
    );
    if (width < 1 || height < 2) return null;
  }

  // each layer's size, and where the back layer starts in the source
  const halfwidth = quake64 ? width : width >> 1;
  const rows = quake64 ? height >> 1 : height;
  const back = quake64 ? width * rows : halfwidth;
  const texels = halfwidth * rows;

  // make an average value for the back to avoid
  // a fringe on the top level
  const trans = new Uint32Array(texels);
  let r = 0, g = 0, b = 0;

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < halfwidth; j++) {
      const p = src[srcOffset + i * width + j + back];
      const rgba = d8to24table[p];
      trans[(i * halfwidth) + j] = rgba;
      r += rgba & 0xff;
      g += (rgba >> 8) & 0xff;
      b += (rgba >> 16) & 0xff;
    }
  }

  const transpix = ((r / texels) | 0) |
    (((g / texels) | 0) << 8) |
    (((b / texels) | 0) << 16) |
    0; // alpha = 0

  // Create solid sky texture data (RGBA)
  const solidData = new Uint8Array(texels * 4);
  for (let i = 0; i < texels; i++) {
    const rgba = trans[i];
    solidData[i * 4] = rgba & 0xff;
    solidData[i * 4 + 1] = (rgba >> 8) & 0xff;
    solidData[i * 4 + 2] = (rgba >> 16) & 0xff;
    solidData[i * 4 + 3] = 255;
  }

  // Build alpha sky layer
  let flatR = 0;
  let flatG = 0;
  let flatB = 0;
  let count = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < halfwidth; j++) {
      const p = src[srcOffset + i * width + j];
      if (quake64) {
        trans[(i * halfwidth) + j] = (d8to24table[p] & 0xffffff) |
          (128 << 24);
      } else if (p === 0) {
        trans[(i * halfwidth) + j] = transpix;
      } else {
        trans[(i * halfwidth) + j] = d8to24table[p];
      }
      if (quake64 || p !== 0) {
        const rgba = d8to24table[p];
        flatR += rgba & 0xff;
        flatG += (rgba >> 8) & 0xff;
        flatB += (rgba >> 16) & 0xff;
        count++;
      }
    }
  }

  const alphaData = new Uint8Array(texels * 4);
  for (let i = 0; i < texels; i++) {
    const rgba = trans[i];
    alphaData[i * 4] = rgba & 0xff;
    alphaData[i * 4 + 1] = (rgba >> 8) & 0xff;
    alphaData[i * 4 + 2] = (rgba >> 16) & 0xff;
    alphaData[i * 4 + 3] = (rgba >> 24) & 0xff;
  }

  return {
    width: halfwidth,
    height: rows,
    solid: solidData,
    alpha: alphaData,
    // Deviation: QuakeSpasm divides by 0 with no opaque pixel; black here
    flat: count === 0 ? [0, 0, 0] : [
      flatR / (count * 255),
      flatG / (count * 255),
      flatB / (count * 255),
    ],
  };
}
