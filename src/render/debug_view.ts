// Origin: Ironwail Quake/gl_rmain.c
// johnfitz's debug views, drawn over a finished view: rShowTris (r_showtris:
// every triangle of the 3D view as white lines) and rDrawDebugLines
// (r_showbboxes' boxes, from the scene's line list). The front-end decides
// when each is shown and builds the boxes (frontend/debug_view.ts).
//
// Deliberate deviation from Ironwail: r_showtris draws the whole Three.js
// scene again with one override material, so model interpolation
// (r_lerpmodels), the water vertex warp and the sky's shaders are left out of
// the lines; Ironwail draws each model with its own pipeline in line mode.
// WebGL has no polygon offset for lines, so mode 2 moves the lines a little
// towards the camera instead.

import * as THREE from "three";
import { LineBasicNodeMaterial } from "three/webgpu";
import { glCreateShowTrisMaterial } from "./materials.ts";
import type { ShowTrisMaterial } from "./materials.ts";
import type { LineList } from "../platform/ports/scene_port.ts";
import { vidState } from "../platform/vid_state.ts";

// r_showtris. Three.js wireframe doesn't work for BatchedMesh (the world and
// brush models): its line index doesn't follow the batch's draw ranges. So
// unindexed geometry draws filled with only the pixels next to an edge kept
// (via vertexIndex barycentric edges in TSL); indexed geometry (alias models)
// uses ordinary wireframe lines.
// ShowTrisMaterial is a NodeMaterial, whose type lacks the wireframe flag
type TrisMaterial = ShowTrisMaterial & { wireframe: boolean };
let _trisMaterial: TrisMaterial[] | null = null; // [ through walls, depth tested ]

/** Per draw: edge pixels for unindexed geometry, lines for indexed. */
function rTrisBeforeRender(
  this: TrisMaterial,
  _renderer: unknown,
  _scene: unknown,
  _camera: unknown,
  geometry: THREE.BufferGeometry,
): void {
  const edges = geometry.index === null ? 1 : 0;
  this.wireframe = edges === 0;
  if (this.userData.uEdges.value !== edges) {
    this.userData.uEdges.value = edges;
  }
}

function rTrisCreate(): TrisMaterial[] {
  const materials: TrisMaterial[] = [];
  for (let i = 0; i < 2; i++) {
    const material = glCreateShowTrisMaterial(
      i === 1,
      i === 1 ? 0.0005 : 0,
    ) as TrisMaterial;
    material.onBeforeRender = rTrisBeforeRender;
    materials.push(material);
  }
  return materials;
}

/**
 * Ironwail R_ShowTris, called by R_RenderView once the scene is drawn: draws
 * the scene again in white lines. `mode` is view.showTris.
 * @see Ironwail Quake/gl_rmain.c R_ShowTris
 */
export function rShowTris(
  mode: 0 | 1 | 2,
  scene: THREE.Scene,
  camera: THREE.Camera,
): void {
  if (mode === 0 || vidState.renderer === null) return;
  if (_trisMaterial === null) _trisMaterial = rTrisCreate();

  const background = scene.background;
  scene.background = null;
  scene.overrideMaterial = _trisMaterial[mode - 1];
  vidState.renderer.render(scene, camera);
  scene.overrideMaterial = null;
  scene.background = background;
}

// The line list's mesh, over the list's own positions: made again when the
// list grows.
let _lineScene: THREE.Scene | null = null;
let _lineMesh: THREE.LineSegments | null = null;
let _linePositions: Float32Array | null = null;
let _lineColors = new Float32Array(0); // linear, 4 per vertex

// sRGB byte to linear: Three converts the line colours back on output
const _srgbToLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  _srgbToLinear[i] = s <= 0.04045 ?
    s / 12.92 :
    Math.pow((s + 0.055) / 1.055, 2.4);
}

function rLineMesh(t: LineList): THREE.LineSegments {
  if (_lineMesh !== null && _linePositions === t.position) return _lineMesh;

  _linePositions = t.position;
  _lineColors = new Float32Array(t.color.length * 8);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(t.position, 3).setUsage(THREE.DynamicDrawUsage),
  );
  geometry.setAttribute(
    "color",
    new THREE.BufferAttribute(_lineColors, 4).setUsage(THREE.DynamicDrawUsage),
  );
  if (_lineMesh !== null) {
    _lineMesh.geometry.dispose();
    _lineMesh.geometry = geometry;
    return _lineMesh;
  }
  // Ironwail R_FlushDebugGeometry: alpha blended, no depth write, and no
  // depth test for the boxes (R_SetDebugGeometryZTest (false))
  const material = new LineBasicNodeMaterial({
    vertexColors: true,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  _lineMesh = new THREE.LineSegments(geometry, material);
  _lineMesh.frustumCulled = false;
  return _lineMesh;
}

/**
 * Draws the debug lines over everything.
 * @see Ironwail Quake/gl_rmain.c R_FlushDebugGeometry
 */
export function rDrawDebugLines(t: LineList, camera: THREE.Camera): void {
  if (t.count === 0 || vidState.renderer === null) return;

  const mesh = rLineMesh(t);
  for (let i = 0; i < t.count; i++) {
    const color = t.color[i];
    const r = _srgbToLinear[color & 0xff];
    const g = _srgbToLinear[(color >>> 8) & 0xff];
    const b = _srgbToLinear[(color >>> 16) & 0xff];
    const a = (color >>> 24) / 255;
    const c = i * 8;
    for (let v = c; v < c + 8; v += 4) {
      _lineColors[v] = r;
      _lineColors[v + 1] = g;
      _lineColors[v + 2] = b;
      _lineColors[v + 3] = a;
    }
  }
  const geometry = mesh.geometry;
  geometry.setDrawRange(0, t.count * 2);
  geometry.attributes.position.needsUpdate = true;
  geometry.attributes.color.needsUpdate = true;
  if (_lineScene === null) {
    _lineScene = new THREE.Scene();
    _lineScene.add(mesh);
  }
  vidState.renderer.render(_lineScene, camera);
}
