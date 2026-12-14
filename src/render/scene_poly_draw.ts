// Origin: Icaro
/**
 * Draws the scene's polygons (src/render/frontend/scene_poly.ts), the 3D
 * `R_BeginPolygon` of a client program: a mesh a run, over buffers that are the
 * list's own, in the view's scene. A run is a stretch of triangles with one
 * picture, blend mode and culling.
 *
 * The pictures are the 2D pass's pages (draw2d_pass.ts), so a program's pic is one
 * texture for both. Nothing is allocated per frame once a run's material is
 * made.
 */

import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import {
  SCENE_POLY_MAX_RUNS,
  SCENE_POLY_RUN_INTS,
  scenePolyList,
  SPR_BLEND,
  SPR_COUNT,
  SPR_PAGE,
  SPR_START,
  SPR_TWOSIDED,
} from "./frontend/scene_poly.ts";
import { vidRegisterContextRestoredHook } from "../platform/vid_state.ts";
import { rDraw2DPageTexture } from "./draw2d_pass.ts";
import { glCreateScenePolyMaterial } from "./materials.ts";

interface PolyPass {
  pos: THREE.BufferAttribute;
  uv: THREE.BufferAttribute;
  color: THREE.BufferAttribute;
  /** One range per buffer, reused each frame: [0, what the frame filled] */
  posRange: { start: number; count: number };
  uvRange: { start: number; count: number };
  colorRange: { start: number; count: number };
  meshes: THREE.Mesh[];
  /** The list's serial that was uploaded */
  serial: number;
}

let pass: PolyPass | null = null;

// A material by page (+ 1, so a flat colour is 0), blend and culling
const materials = new Map<number, NodeMaterial>();
// The texture a material was made with, to make it again if the page's changed
const materialTextures = new Map<number, THREE.Texture | null>();

function createPass(): PolyPass {
  const pos = new THREE.BufferAttribute(scenePolyList.pos, 3);
  const uv = new THREE.BufferAttribute(scenePolyList.uv, 2);
  const color = new THREE.BufferAttribute(scenePolyList.color, 4, true);
  pos.setUsage(THREE.DynamicDrawUsage);
  uv.setUsage(THREE.DynamicDrawUsage);
  color.setUsage(THREE.DynamicDrawUsage);
  pass = {
    pos,
    uv,
    color,
    posRange: { start: 0, count: 0 },
    uvRange: { start: 0, count: 0 },
    colorRange: { start: 0, count: 0 },
    meshes: [],
    serial: -1,
  };
  return pass;
}

function runMaterial(
  page: number,
  blend: number,
  twoSided: number,
): NodeMaterial | null {
  const key = ((page + 1) * 4 + blend) * 2 + twoSided;
  const texture = page < 0 ? null : rDraw2DPageTexture(page);
  if (page >= 0 && texture === null) return null; // the page was released
  let material = materials.get(key);
  if (material !== undefined && materialTextures.get(key) !== texture) {
    material.dispose();
    material = undefined;
  }
  if (material === undefined) {
    material = glCreateScenePolyMaterial(texture, blend, twoSided !== 0);
    materials.set(key, material);
    materialTextures.set(key, texture);
  }
  return material;
}

/**
 * Puts the frame's polygons in scene, hidden when the frame has none. Call it
 * once the view's other meshes are in.
 */
export function rDrawScenePolys(scene: THREE.Scene): void {
  const list = scenePolyList;
  if (list.verts === 0 || list.runCount === 0) {
    if (pass !== null) {
      for (let k = 0; k < pass.meshes.length; k++) {
        pass.meshes[k].visible = false;
      }
    }
    return;
  }

  const p = pass === null ? createPass() : pass;
  if (p.serial !== list.serial) {
    p.serial = list.serial;
    upload(p.pos, p.posRange, list.verts * 3);
    upload(p.uv, p.uvRange, list.verts * 2);
    upload(p.color, p.colorRange, list.verts * 4);
  }

  for (let k = 0; k < SCENE_POLY_MAX_RUNS; k++) {
    let mesh: THREE.Mesh | undefined = p.meshes[k];
    if (k >= list.runCount) {
      if (mesh !== undefined) mesh.visible = false;
      continue;
    }
    const o = k * SCENE_POLY_RUN_INTS;
    const material = runMaterial(
      list.runs[o + SPR_PAGE],
      list.runs[o + SPR_BLEND],
      list.runs[o + SPR_TWOSIDED],
    );
    if (material === null) {
      if (mesh !== undefined) mesh.visible = false;
      continue;
    }
    if (mesh === undefined) {
      // a geometry a run, over the same buffers, each with its own range
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", p.pos);
      geometry.setAttribute("uv", p.uv);
      geometry.setAttribute("color", p.color);
      mesh = new THREE.Mesh(geometry);
      mesh.frustumCulled = false;
      // after the world and its entities, in the list's order
      mesh.renderOrder = 1000 + k;
      p.meshes[k] = mesh;
    }
    if (mesh.parent !== scene) scene.add(mesh);
    mesh.material = material;
    mesh.geometry.setDrawRange(
      list.runs[o + SPR_START],
      list.runs[o + SPR_COUNT],
    );
    mesh.visible = true;
  }
}

/** Marks a buffer's first count elements for upload */
function upload(
  attribute: THREE.BufferAttribute,
  range: { start: number; count: number },
  count: number,
): void {
  range.count = count;
  attribute.updateRanges.length = 0;
  attribute.updateRanges.push(range);
  attribute.needsUpdate = true;
}

/** Drops the materials, whose GPU textures went with the context. */
export function rScenePolyContextRestored(): void {
  materials.clear();
  materialTextures.clear();
}

vidRegisterContextRestoredHook(rScenePolyContextRestored);
