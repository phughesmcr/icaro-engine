// Origin: Ironwail Quake/gl_rmain.c
// What johnfitz's debug views show: the boxes of r_showbboxes, as lines in
// Scene.tables.lines, and whether r_showtris draws this view's triangles
// (view.showTris). The backend draws both (../debug_view.ts). Core: nothing
// here imports three.
//
// r_showbboxes draws the local server's entity boxes (the physics boxes, not
// the renderer's cull boxes). Both views are single-player only, as in
// Ironwail: with cl.maxclients above 1 they would show players and monsters
// through walls.
//
// Deliberate deviation from Ironwail: r_showbboxes leaves out its later
// additions: the focused box under the crosshair and its links
// (r_showbboxes_links, _targets), the filters (r_showbboxes_think, _health,
// r_showbboxes_filter) and r_showfields. In mode 2 an entity with no leafs is
// shown, where Ironwail tests its box against the PVS.

import type { LineList, Scene } from "../../platform/ports/scene_port.ts";
import type {
  DebugEdict,
  DebugServerView,
  RenderFrame,
} from "../../platform/ports/view_port.ts";
import { isXRActive } from "../../platform/vid_state.ts";
import { mod_alias, mod_brush, mod_sprite } from "../../sim/model/types.ts";
import { MAX_ENT_LEAFS } from "../../vm/edict_mem.ts";
import { r_drawentities } from "./refdef.ts";
import { rCullBox } from "./view_frustum.ts";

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

const _bboxMins = new Float32Array(3);
const _bboxMaxs = new Float32Array(3);
const _bboxOrg = new Float32Array(3);

/** @see Ironwail Quake/gl_rmain.c R_EmitLine */
function rEmitLine(
  t: LineList,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  color: number,
): void {
  const p = t.count * 6;
  t.position[p] = ax;
  t.position[p + 1] = ay;
  t.position[p + 2] = az;
  t.position[p + 3] = bx;
  t.position[p + 4] = by;
  t.position[p + 5] = bz;
  t.color[t.count] = color;
  t.count++;
}

/**
 * Ironwail R_EmitWirePoint: a 16-unit cross for a point entity.
 * @see Ironwail Quake/gl_rmain.c R_EmitWirePoint
 */
function rEmitWirePoint(t: LineList, org: Float32Array, color: number): void {
  const x = org[0];
  const y = org[1];
  const z = org[2];
  rEmitLine(t, x - 8, y, z, x + 8, y, z, color);
  rEmitLine(t, x, y - 8, z, x, y + 8, z, color);
  rEmitLine(t, x, y, z - 8, x, y, z + 8, color);
}

// Ironwail boxidx: corner i has x = i & 1 ? mins : maxs, y = i & 2, z = i & 4
// deno-fmt-ignore
const BOXIDX = [
  0, 1, 0, 2, 0, 4, 1, 3, 1, 5, 2, 3, 2, 6, 3, 7, 4, 5, 4, 6, 5, 7, 6, 7,
];
const BOX_SEGMENTS = BOXIDX.length / 2;
const _boxCorners = new Float32Array(24);

/**
 * Ironwail R_EmitWireBox: the 12 edges of an axis-aligned box.
 * @see Ironwail Quake/gl_rmain.c R_EmitWireBox
 */
function rEmitWireBox(
  t: LineList,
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
      t,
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
 * Fills the view's debug views, once its frustum is set: the local server's
 * entity boxes with r_showbboxes, none without, and r_showtris's mode. `sv`
 * is the local server, through the DebugServerView the page's compose passes
 * in. Nothing is drawn in WebXR.
 * @see Ironwail Quake/gl_rmain.c R_ShowBoundingBoxes
 */
export function debugViewFill(
  scene: Scene,
  frame: RenderFrame,
  sv: DebugServerView | null,
): void {
  const t = scene.tables.lines;
  t.count = 0;
  scene.tables.view.showTris = isXRActive() ?
    0 :
    rShowTrisMode(r_showtris.value, frame.maxclients);

  const mode = Math.abs(Math.trunc(r_showbboxes.value));
  if (
    mode === 0 || isXRActive() || frame.maxclients > 1 ||
    r_drawentities.value === 0 || sv === null || sv.active() !== true
  ) {
    return;
  }

  let pvs: Uint8Array | null = null;
  const svPlayer = sv.player();
  if (mode >= 2 && svPlayer !== null) {
    for (let i = 0; i < 3; i++) {
      _bboxOrg[i] = svPlayer.v.origin[i] + svPlayer.v.view_ofs[i];
    }
    pvs = sv.fatPVS(_bboxOrg);
  }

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

    const need = t.count + BOX_SEGMENTS;
    if (need > t.color.length) {
      t.reserve(Math.max(256 * BOX_SEGMENTS, need * 2));
    }

    const modelindex = v.modelindex | 0;
    const model = sv.model(modelindex);
    const color = rBBoxColor(
      r_showbboxes.value,
      model !== null && model !== undefined ? model.type : -1,
      v.health,
    );

    if (point) {
      rEmitWirePoint(t, v.origin, color);
    } else {
      for (let j = 0; j < 3; j++) {
        _bboxMins[j] = v.origin[j] + v.mins[j];
        _bboxMaxs[j] = v.origin[j] + v.maxs[j];
      }
      rEmitWireBox(t, _bboxMins, _bboxMaxs, color);
    }
  }
}
