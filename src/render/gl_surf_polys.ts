// Origin: WinQuake/gl_rsurf.c; Ironwail Quake/r_brush.c
// DrawGLPoly and DrawGLWaterPoly (gl_rsurf.c); the lmStyles attributes are
// Ironwail's GL_FillSurfaceLightmap (r_brush.c).
//
// Split out of gl_rsurf.ts: BufferGeometry from glpoly_t vertices.

import * as THREE from "three";
import { MAXLIGHTMAPS } from "../core/model/bspfile.ts";
import {
  glpoly_t,
  type msurface_t,
  VERTEXSIZE,
} from "../core/model/mod_types.ts";
import type { Vec3Read } from "../core/common/mathlib.ts";

// drawGLPoly
//
// Draws a polygon. In Three.js, we build BufferGeometry from the glpoly_t
// vertex data and add it to the scene.

/** @see WinQuake/gl_rsurf.c DrawGLPoly */
export function drawGLPoly(
  p: glpoly_t | null,
  planeNormal: Vec3Read | null,
): THREE.BufferGeometry | undefined {
  if (!p || p.numverts < 3) return;

  const numTriangles = p.numverts - 2;

  // One buffer for the four attribute arrays: a big map builds tens of
  // thousands of these, and one allocation costs less than four.
  const slab = new ArrayBuffer(numTriangles * 30 * 4);
  const positions = new Float32Array(slab, 0, numTriangles * 9);
  const normals = new Float32Array(slab, numTriangles * 36, numTriangles * 9);
  const uvs = new Float32Array(slab, numTriangles * 72, numTriangles * 6);
  const lmUvs = new Float32Array(slab, numTriangles * 96, numTriangles * 6);

  // Use plane normal for flat shading (BSP surfaces are planar)
  rFillPolyArrays(
    p,
    planeNormal ? planeNormal[0] : 0,
    planeNormal ? planeNormal[1] : 0,
    planeNormal ? planeNormal[2] : 1,
    positions,
    normals,
    uvs,
    lmUvs,
  );

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUvs, 2));

  return geometry;
}

/**
 * Writes drawGLPoly's non-indexed triangle list for p (numverts >= 3) into
 * the four attribute arrays, which hold at least (numverts - 2) * 3 vertices.
 * (nx, ny, nz) is the flat-shading normal.
 */
export function rFillPolyArrays(
  p: glpoly_t,
  nx: number,
  ny: number,
  nz: number,
  positions: THREE.TypedArray,
  normals: THREE.TypedArray,
  uvs: THREE.TypedArray,
  lmUvs: THREE.TypedArray,
): void {
  // glpoly_t stores verts as flat array: [x,y,z,s,t,ls,lt] per vertex
  // (buildSurfaceDisplayList's; only gl_warp.ts builds per-vertex ones)
  const verts = p.verts as Float32Array;
  const numTriangles = p.numverts - 2;

  for (let i = 0; i < numTriangles; i++) {
    // triangle fan: vertex 0, i+2, i+1 (reversed winding for Three.js CCW front faces)
    const i0 = 0;
    const i1 = i + 2;
    const i2 = i + 1;

    // position (x, y, z)
    positions[i * 9 + 0] = verts[i0 * VERTEXSIZE + 0];
    positions[i * 9 + 1] = verts[i0 * VERTEXSIZE + 1];
    positions[i * 9 + 2] = verts[i0 * VERTEXSIZE + 2];

    positions[i * 9 + 3] = verts[i1 * VERTEXSIZE + 0];
    positions[i * 9 + 4] = verts[i1 * VERTEXSIZE + 1];
    positions[i * 9 + 5] = verts[i1 * VERTEXSIZE + 2];

    positions[i * 9 + 6] = verts[i2 * VERTEXSIZE + 0];
    positions[i * 9 + 7] = verts[i2 * VERTEXSIZE + 1];
    positions[i * 9 + 8] = verts[i2 * VERTEXSIZE + 2];

    // normals (same for all vertices - flat shading)
    normals[i * 9 + 0] = nx;
    normals[i * 9 + 1] = ny;
    normals[i * 9 + 2] = nz;

    normals[i * 9 + 3] = nx;
    normals[i * 9 + 4] = ny;
    normals[i * 9 + 5] = nz;

    normals[i * 9 + 6] = nx;
    normals[i * 9 + 7] = ny;
    normals[i * 9 + 8] = nz;

    // texture UVs (s, t) at offsets 3, 4
    uvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 3];
    uvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 4];

    uvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 3];
    uvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 4];

    uvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 3];
    uvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 4];

    // lightmap UVs (ls, lt) at offsets 5, 6
    lmUvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 6];
  }
}

// _mergeGLPolys
//
// Merges multiple glpoly_t into a single BufferGeometry. Used to batch
// brush entity surfaces that share the same material into one draw call.

export function _mergeGLPolys(
  surfaces: msurface_t[],
  polys: (glpoly_t | null)[],
  planeNormals: (Vec3Read | null)[],
): THREE.BufferGeometry | null {
  // Count total triangles across all polys
  let totalTriangles = 0;
  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    if (poly != null && poly.numverts >= 3) {
      totalTriangles += poly.numverts - 2;
    }
  }

  if (totalTriangles === 0) return null;

  const positions = new Float32Array(totalTriangles * 9);
  const normals = new Float32Array(totalTriangles * 9);
  const uvs = new Float32Array(totalTriangles * 6);
  const lmUvs = new Float32Array(totalTriangles * 6);
  const lmStyles = new Uint8Array(totalTriangles * 12);

  let triOffset = 0;

  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    if (poly == null || poly.numverts < 3) continue;

    const planeNormal = planeNormals[p];
    const nx = planeNormal != null ? planeNormal[0] : 0;
    const ny = planeNormal != null ? planeNormal[1] : 0;
    const nz = planeNormal != null ? planeNormal[2] : 1;

    const numverts = poly.numverts;
    // buildSurfaceDisplayList's flat array (see rFillPolyArrays)
    const verts = poly.verts as Float32Array;
    const numTriangles = numverts - 2;

    for (let i = 0; i < numTriangles; i++) {
      const i0 = 0;
      const i1 = i + 2;
      const i2 = i + 1;

      const posBase = (triOffset + i) * 9;
      const uvBase = (triOffset + i) * 6;

      positions[posBase + 0] = verts[i0 * VERTEXSIZE + 0];
      positions[posBase + 1] = verts[i0 * VERTEXSIZE + 1];
      positions[posBase + 2] = verts[i0 * VERTEXSIZE + 2];

      positions[posBase + 3] = verts[i1 * VERTEXSIZE + 0];
      positions[posBase + 4] = verts[i1 * VERTEXSIZE + 1];
      positions[posBase + 5] = verts[i1 * VERTEXSIZE + 2];

      positions[posBase + 6] = verts[i2 * VERTEXSIZE + 0];
      positions[posBase + 7] = verts[i2 * VERTEXSIZE + 1];
      positions[posBase + 8] = verts[i2 * VERTEXSIZE + 2];

      normals[posBase + 0] = nx;
      normals[posBase + 1] = ny;
      normals[posBase + 2] = nz;

      normals[posBase + 3] = nx;
      normals[posBase + 4] = ny;
      normals[posBase + 5] = nz;

      normals[posBase + 6] = nx;
      normals[posBase + 7] = ny;
      normals[posBase + 8] = nz;

      uvs[uvBase + 0] = verts[i0 * VERTEXSIZE + 3];
      uvs[uvBase + 1] = verts[i0 * VERTEXSIZE + 4];

      uvs[uvBase + 2] = verts[i1 * VERTEXSIZE + 3];
      uvs[uvBase + 3] = verts[i1 * VERTEXSIZE + 4];

      uvs[uvBase + 4] = verts[i2 * VERTEXSIZE + 3];
      uvs[uvBase + 5] = verts[i2 * VERTEXSIZE + 4];

      lmUvs[uvBase + 0] = verts[i0 * VERTEXSIZE + 5];
      lmUvs[uvBase + 1] = verts[i0 * VERTEXSIZE + 6];

      lmUvs[uvBase + 2] = verts[i1 * VERTEXSIZE + 5];
      lmUvs[uvBase + 3] = verts[i1 * VERTEXSIZE + 6];

      lmUvs[uvBase + 4] = verts[i2 * VERTEXSIZE + 5];
      lmUvs[uvBase + 5] = verts[i2 * VERTEXSIZE + 6];
    }

    rFillLightStyles(surfaces[p], lmStyles, triOffset * 3, numTriangles * 3);
    triOffset += numTriangles;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUvs, 2));
  geometry.setAttribute("lmStyles", rLightStylesAttribute(lmStyles));

  return geometry;
}

// drawGLWaterPoly
//
// Warp the vertex coordinates. GLQuake recomputes the moved vertices on the
// CPU every frame. The port builds the world once, so this returns the same
// static geometry as drawGLPoly, and rBuildWorldMeshes gives it a material
// that does the warp in its vertex shader (R_PatchWaterWarpVertexShader). The lightmap UVs ride
// along, which covers DrawGLWaterPolyLightmap too.

/** @see WinQuake/gl_rsurf.c DrawGLWaterPoly */
export function drawGLWaterPoly(
  p: glpoly_t | null,
  planeNormal: Vec3Read | null,
): THREE.BufferGeometry | undefined {
  return drawGLPoly(p, planeNormal);
}

/**
 * The surface's four style bytes, for count vertices from first of a lmStyles
 * attribute: 255 from the first 255 on.
 */
export function rFillLightStyles(
  surf: msurface_t,
  out: THREE.TypedArray,
  first: number,
  count: number,
): void {
  let end = false;
  for (let k = 0; k < MAXLIGHTMAPS; k++) {
    const style: number = end ? 255 : surf.styles[k];
    end = style === 255;
    for (let v = first; v < first + count; v++) out[v * 4 + k] = style;
  }
}

/** An lmStyles attribute: the bytes arrive in the shader over 255. */
export function rLightStylesAttribute(
  array: Uint8Array,
): THREE.BufferAttribute {
  return new THREE.BufferAttribute(array, 4, true);
}
