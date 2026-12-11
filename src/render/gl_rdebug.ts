// Origin: Ironwail Quake/gl_rmain.c
// johnfitz's debug views: rShowTris, rShowBoundingBoxes, rEmitWireBox and
// rEmitWirePoint.
//
// r_showtris draws every triangle of the 3D view as white lines; 1 shows
// them through walls, 2 only where visible. r_showbboxes draws the local
// server's entity boxes (the physics boxes, not the renderer's cull boxes).
// Both are single-player only, as in Ironwail: with cl.maxclients above 1
// they would show players and monsters through walls.
//
// Deliberate deviations from Ironwail:
// - r_showtris draws the whole Three.js scene again with one override
//   material, so model interpolation (r_lerpmodels), the water vertex warp
//   and the sky's shaders are left out of the lines; Ironwail draws each
//   model with its own pipeline in line mode. WebGL has no polygon offset
//   for lines, so mode 2 moves the lines a little towards the camera instead.
// - r_showbboxes leaves out Ironwail's later additions: the focused box
//   under the crosshair and its links (r_showbboxes_links, _targets), the
//   filters (r_showbboxes_think, _health, r_showbboxes_filter) and
//   r_showfields. In mode 2 an entity with no leafs is shown, where Ironwail
//   tests its box against the PVS.

import * as THREE from "three";
import { LineBasicNodeMaterial } from "three/webgpu";
import { r_drawentities } from "./glquake.ts";
import { rCullBox } from "./gl_frustum.ts";
import { MAX_ENT_LEAFS } from "../core/progs/progs.ts";
import { mod_alias, mod_brush, mod_sprite } from "../core/model/mod_types.ts";
import { glCreateShowTrisMaterial } from "./gl_materials.ts";
import type { ShowTrisMaterial } from "./gl_materials.ts";
import type { DebugEdict } from "../core/draw/render_port.ts";
import { vid_state } from "../platform/vid_state.ts";
import { r_bound } from "../core/draw/r_bind.ts";

/** Ironwail r_showtris (gl_rmain.c): 0 off, 1 through walls, 2 visible only */
export const r_showtris = { name: "r_showtris", string: "0", value: 0 };

/**
 * Ironwail r_showbboxes (gl_rmain.c): 0 off, 1 every entity in view, 2 only
 * those in the player's PVS; a negative value draws the boxes white.
 */
export const r_showbboxes = { name: "r_showbboxes", string: "0", value: 0 };

/** Ironwail R_ShowTris: whether r_showtris draws this frame. */
export function rShowTrisMode(value: number, maxclients: number): 0 | 1 | 2 {
  if (value < 1 || value > 2 || maxclients > 1) return 0;
  return value === 1 ? 1 : 2;
}

/**
 * Ironwail R_ShowBoundingBoxes: the box colour, as its little-endian RGBA
 * uint32 (red in the low byte). modeltype is the edict's model type, or -1.
 */
export function rBBoxColor(
  showbboxes: number,
  modeltype: number,
  health: number,
): number {
  if (showbboxes > 0) {
    if (health > 0) return 0x7f0000ff;
    if (modeltype === mod_brush) return 0x7fff8080;
    if (modeltype === mod_alias) return 0x7f408080;
    if (modeltype === mod_sprite) return 0x7f4040ff;
    return 0x7f800080;
  }
  if (showbboxes < 0) return 0x7fffffff;
  return 0x5f7f7f7f;
}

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
 * the scene again in white lines.
 * @see Ironwail Quake/gl_rmain.c R_ShowTris
 */
export function rShowTris(
  scene: THREE.Scene | null,
  camera: THREE.Camera | null,
): void {
  const cl = r_bound.r_frame;
  const mode = rShowTrisMode(
    r_showtris.value,
    cl !== null ? cl.maxclients : 0,
  );
  if (
    mode === 0 || vid_state.renderer === null || scene === null ||
    camera === null
  ) {
    return;
  }
  if (_trisMaterial === null) _trisMaterial = rTrisCreate();

  const background = scene.background;
  scene.background = null;
  scene.overrideMaterial = _trisMaterial[mode - 1];
  vid_state.renderer.render(scene, camera);
  scene.overrideMaterial = null;
  scene.background = background;
}

// r_showbboxes: one line list, refilled each frame. Grows (and only then
// allocates) when a map has more boxes in view than it holds.
const BOX_VERTS = 24; // 12 edges
let _bboxScene: THREE.Scene | null = null;
let _bboxLines: THREE.LineSegments | null = null;
let _bboxPositions = new Float32Array(0);
let _bboxColors = new Float32Array(0);
let _bboxCapacity = 0; // boxes
let _bboxVerts = 0;
const _bboxMins = new Float32Array(3);
const _bboxMaxs = new Float32Array(3);
const _bboxOrg = new Float32Array(3);

// sRGB byte to linear: Three converts the line colours back on output
const _srgbToLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  _srgbToLinear[i] = s <= 0.04045 ?
    s / 12.92 :
    Math.pow((s + 0.055) / 1.055, 2.4);
}

function rBBoxAlloc(boxes: number): void {
  _bboxCapacity = boxes;
  _bboxPositions = new Float32Array(boxes * BOX_VERTS * 3);
  _bboxColors = new Float32Array(boxes * BOX_VERTS * 4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(_bboxPositions, 3).setUsage(
      THREE.DynamicDrawUsage,
    ),
  );
  geometry.setAttribute(
    "color",
    new THREE.BufferAttribute(_bboxColors, 4).setUsage(THREE.DynamicDrawUsage),
  );
  if (_bboxLines === null) {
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
    _bboxLines = new THREE.LineSegments(geometry, material);
    _bboxLines.frustumCulled = false;
    _bboxScene = new THREE.Scene();
    _bboxScene.add(_bboxLines);
  } else {
    _bboxLines.geometry.dispose();
    _bboxLines.geometry = geometry;
  }
}

/** @see Ironwail Quake/gl_rmain.c R_EmitLine */
function rEmitLine(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  color: number,
): void {
  const p = _bboxVerts * 3;
  _bboxPositions[p] = ax;
  _bboxPositions[p + 1] = ay;
  _bboxPositions[p + 2] = az;
  _bboxPositions[p + 3] = bx;
  _bboxPositions[p + 4] = by;
  _bboxPositions[p + 5] = bz;
  const r = _srgbToLinear[color & 0xff];
  const g = _srgbToLinear[(color >>> 8) & 0xff];
  const b = _srgbToLinear[(color >>> 16) & 0xff];
  const a = ((color >>> 24) & 0xff) / 255;
  const c = _bboxVerts * 4;
  for (let i = 0; i < 8; i += 4) {
    _bboxColors[c + i] = r;
    _bboxColors[c + i + 1] = g;
    _bboxColors[c + i + 2] = b;
    _bboxColors[c + i + 3] = a;
  }
  _bboxVerts += 2;
}

/**
 * Ironwail R_EmitWirePoint: a 16-unit cross for a point entity.
 * @see Ironwail Quake/gl_rmain.c R_EmitWirePoint
 */
function rEmitWirePoint(org: Float32Array, color: number): void {
  const x = org[0];
  const y = org[1];
  const z = org[2];
  rEmitLine(x - 8, y, z, x + 8, y, z, color);
  rEmitLine(x, y - 8, z, x, y + 8, z, color);
  rEmitLine(x, y, z - 8, x, y, z + 8, color);
}

// Ironwail boxidx: corner i has x = i & 1 ? mins : maxs, y = i & 2, z = i & 4
const BOXIDX = [
  0,
  1,
  0,
  2,
  0,
  4,
  1,
  3,
  1,
  5,
  2,
  3,
  2,
  6,
  3,
  7,
  4,
  5,
  4,
  6,
  5,
  7,
  6,
  7,
];
const _boxCorners = new Float32Array(24);

/**
 * Ironwail R_EmitWireBox: the 12 edges of an axis-aligned box.
 * @see Ironwail Quake/gl_rmain.c R_EmitWireBox
 */
function rEmitWireBox(
  mins: Float32Array,
  maxs: Float32Array,
  color: number,
): void {
  for (let i = 0; i < 8; i++) {
    _boxCorners[i * 3] = (i & 1) !== 0 ? mins[0] : maxs[0];
    _boxCorners[i * 3 + 1] = (i & 2) !== 0 ? mins[1] : maxs[1];
    _boxCorners[i * 3 + 2] = (i & 4) !== 0 ? mins[2] : maxs[2];
  }
  for (let i = 0; i < BOXIDX.length; i += 2) {
    const a = BOXIDX[i] * 3;
    const b = BOXIDX[i + 1] * 3;
    rEmitLine(
      _boxCorners[a],
      _boxCorners[a + 1],
      _boxCorners[a + 2],
      _boxCorners[b],
      _boxCorners[b + 1],
      _boxCorners[b + 2],
      color,
    );
  }
}

function rEdictInPVS(ed: DebugEdict, pvs: Uint8Array): boolean {
  if (ed.numLeafs === 0 || ed.numLeafs >= MAX_ENT_LEAFS) return true;
  for (let i = 0; i < ed.numLeafs; i++) {
    const leafnum = ed.leafnums[i];
    if ((pvs[leafnum >> 3] & (1 << (leafnum & 7))) !== 0) return true;
  }
  return false;
}

/**
 * Ironwail R_ShowBoundingBoxes, called by R_RenderView once the scene is
 * drawn: the local server's entity boxes, over everything.
 * @see Ironwail Quake/gl_rmain.c R_ShowBoundingBoxes
 */
export function rShowBoundingBoxes(camera: THREE.Camera | null): void {
  const cl = r_bound.r_frame;
  // the local server, through the DebugServerView sv_main.ts registers
  const sv = r_bound.r_debugserver;
  const mode = Math.abs(Math.trunc(r_showbboxes.value));
  if (
    mode === 0 || (cl !== null && cl.maxclients > 1) ||
    r_drawentities.value === 0 ||
    sv === null || sv.active() !== true ||
    vid_state.renderer === null || camera === null
  ) {
    return;
  }
  if (_bboxLines === null) rBBoxAlloc(256);

  let pvs: Uint8Array | null = null;
  const svPlayer = sv.player();
  if (mode >= 2 && svPlayer !== null) {
    for (let i = 0; i < 3; i++) {
      _bboxOrg[i] = svPlayer.v.origin[i] + svPlayer.v.view_ofs[i];
    }
    pvs = sv.fatPVS(_bboxOrg);
  }

  _bboxVerts = 0;
  const numEdicts = sv.numEdicts();
  for (let e = 1; e < numEdicts; e++) {
    const ed = sv.edict(e);
    if (ed === svPlayer || ed.free === true) continue;

    const v = ed.v;
    const point = v.mins[0] === v.maxs[0] && v.mins[1] === v.maxs[1] &&
      v.mins[2] === v.maxs[2];
    // point entities are culled as a 16-unit box
    const extend = point ? 8 : 0;
    for (let j = 0; j < 3; j++) {
      _bboxMins[j] = v.origin[j] + v.mins[j] - extend;
      _bboxMaxs[j] = v.origin[j] + v.maxs[j] + extend;
    }
    if (rCullBox(_bboxMins, _bboxMaxs)) continue;
    if (pvs !== null && rEdictInPVS(ed, pvs) === false) continue;

    if (_bboxVerts + BOX_VERTS > _bboxCapacity * BOX_VERTS) {
      // keep what is filled so far
      const positions = _bboxPositions;
      const colors = _bboxColors;
      rBBoxAlloc(_bboxCapacity * 2);
      _bboxPositions.set(positions);
      _bboxColors.set(colors);
    }

    const modelindex = v.modelindex | 0;
    const model = sv.model(modelindex);
    const color = rBBoxColor(
      r_showbboxes.value,
      model !== null && model !== undefined ? model.type : -1,
      v.health,
    );

    if (point) {
      rEmitWirePoint(v.origin, color);
    } else {
      for (let j = 0; j < 3; j++) {
        _bboxMins[j] = v.origin[j] + v.mins[j];
        _bboxMaxs[j] = v.origin[j] + v.maxs[j];
      }
      rEmitWireBox(_bboxMins, _bboxMaxs, color);
    }
  }

  if (_bboxVerts === 0) return;
  const geometry = _bboxLines!.geometry; // rBBoxAlloc above set it
  geometry.setDrawRange(0, _bboxVerts);
  geometry.attributes.position.needsUpdate = true;
  geometry.attributes.color.needsUpdate = true;
  vid_state.renderer.render(_bboxScene, camera);
}
