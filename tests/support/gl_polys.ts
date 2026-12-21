// What the renderer built from GLPoly polygons before the WorldDesc's rows:
// DrawGLPoly's triangle list, merged groups, a liquid's warp polygons and a
// sky's fan. The render tests check the descriptor's geometry against them.

import * as THREE from "three";
import { type GLPoly, VERTEXSIZE } from "../../src/sim/model/types_brush.ts";
import { type Model } from "../../src/sim/model/types.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";
import {
  rFillLightStyles,
  rFillPolyArrays,
  rFillWarpArrays,
} from "../../src/render/frontend/world_desc.ts";
import { glSubdivideSurface } from "../../src/render/frontend/warp.ts";
import { rLightStylesAttribute } from "../../src/render/lightmap.ts";

// drawGLPoly
//
// Draws a polygon. In Three.js, we build BufferGeometry from the GLPoly
// vertex data and add it to the scene.

/** @see WinQuake/gl_rsurf.c DrawGLPoly */
export function drawGLPoly(
  p: GLPoly | null,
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

// _mergeGLPolys
//
// Merges multiple GLPoly into a single BufferGeometry. Used to batch
// brush entity surfaces that share the same material into one draw call.

export function _mergeGLPolys(
  model: Model,
  surfaces: number[],
  polys: (GLPoly | null)[],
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

    rFillLightStyles(
      model.surfaces!,
      surfaces[p],
      lmStyles,
      triOffset * 3,
      numTriangles * 3,
    );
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

/** A liquid's warp polygons: position, the unwarped s/t and, lit, uv1. */
export function waterSurfaceGeometry(
  model: Model,
  surf: number,
  lit: boolean,
): THREE.BufferGeometry {
  const polys = glSubdivideSurface(model, surf)!;
  let count = 0;
  for (let p: GLPoly | null = polys; p !== null; p = p.next) {
    count += (p.numverts - 2) * 3;
  }
  const position = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const lmUv = new Float32Array(count * 2);
  rFillWarpArrays(model, surf, polys, position, uv, lmUv);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (lit) {
    const styles = new Uint8Array(count * 4);
    rFillLightStyles(model.surfaces!, surf, styles, 0, count);
    geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUv, 2));
    geometry.setAttribute("lmStyles", rLightStylesAttribute(styles));
  }
  return geometry;
}

/** The positions EmitSkyPolys draws, each polygon a fan, as a triangle list. */
export function skyPolyTriangles(polys: GLPoly | null): number[] {
  const out: number[] = [];
  const vertex = (p: GLPoly, i: number) => {
    out.push(...p.verts.subarray(i * VERTEXSIZE, i * VERTEXSIZE + 3));
  };
  for (let p = polys; p !== null; p = p.next) {
    for (let i = 2; i < p.numverts; i++) {
      vertex(p, 0);
      vertex(p, i - 1);
      vertex(p, i);
    }
  }
  return out;
}
