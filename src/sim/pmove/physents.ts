// Origin: QW/server/sv_user.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/sv_user.c
/**
 * The physents a pmove step moves against, from a world's solid edicts: one
 * build for the server's steps and #347, and for CSQC's #347 on the client's
 * own world.
 */

import type { Edict } from "../../vm/edict_mem.ts";
import { MAX_PHYSENTS, type PlayerMove } from "./pmove_state.ts";
import type { AreaNode, World } from "../world_state.ts";
import { AREA_NODES } from "../world_state.ts";
import {
  MAX_EDICTS,
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_PORTAL,
  SOLID_SLIDEBOX,
} from "../limits.ts";
import { PS_BOX, PS_BSP } from "../../net/protocol/protocol_defs.ts";
import type { Link } from "../link.ts";
import { mod_brush } from "../model/types.ts";
import type { Vec3Read } from "../mathlib.ts";

/** An area link with its edict, as world.ts svLinkEdict sets it */
interface AreaLink extends Link {
  _owner?: Edict;
}

// The walk's scratch: the nodes still to visit, and the solid edicts found
const _nodes: (AreaNode | null)[] = new Array(AREA_NODES * 2).fill(null);
const _near: (Edict | null)[] = new Array(MAX_EDICTS).fill(null);
const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);

/**
 * What ent is to clent's move: PS_BSP for a solid brush, PS_BOX for a solid
 * box, 0 for neither. As svClipToLinks when clent moves: points never
 * interact, nor clent's own missiles, nor its owner. The server sends it as
 * the entity's solidity (entity_delta.ts svSetStateSolid), so the client's
 * prediction collides with what the server's step does.
 * @see WinQuake/world.c SV_ClipToLinks
 */
export function physentSolid(ent: Edict, clent: Edict): number {
  const s = ent.v.solid;
  // an edict's prog value is its number (edict_mem.ts prEdictToProg), which needs
  // no VM: the server's state tests send it with none wired
  const self = clent.index;
  if (
    (s === SOLID_BSP || s === SOLID_BBOX || s === SOLID_SLIDEBOX) &&
    ent.v.size[0] !== 0 && // points never interact
    ent.v.owner !== self && // don't clip against own missiles
    !(clent.v.owner !== 0 && clent.v.owner === ent.index) // or owner
  ) {
    return s === SOLID_BSP ? PS_BSP : PS_BOX;
  }
  return 0;
}

/**
 * The contents a negative skin gives a brush or box: water, ladder and the
 * like; 0 for a solid. As the client reads the skin byte (prediction.ts
 * skinContents).
 */
function skinContents(skin: number): number {
  return skin < 0 ? skin | 0 : 0;
}

/**
 * Adds to state's physents each solid edict of world near player, brushes
 * before boxes, up to MAX_PHYSENTS. Near is the box absmin..absmax grown by
 * 256 units, or by the furthest maxvelocity reaches in a step of `frametime`
 * seconds if that is more. The test of which edicts count is physentSolid,
 * and a dead player (an edict numbered up to `maxclients`) is left out, as
 * the client leaves out PF_DEAD. Each physent's info is its edict number
 * times `infoSign`, so a caller can tell the edicts of two worlds apart.
 * Then, for a state with a portalTransform, the world's portals (pmAddPortals).
 *
 * Deviation: Quakespasm-Spiked's World_AreaAddEntsToPmove adds the edicts as
 * the area nodes give them, points included, in a box grown by 256 units.
 * Here CSQC's #347 has the server's filter and order, so the program's own
 * missiles of no size don't block it either.
 * @see QW/server/sv_user.c AddLinksToPmove
 * @see Quakespasm-Spiked Quake/world.c World_AreaAddEntsToPmove
 */
export function pmAddWorldPhysents(
  state: PlayerMove,
  world: World,
  player: Edict,
  absmin: Vec3Read,
  absmax: Vec3Read,
  frametime: number,
  maxvelocity: number,
  maxclients: number,
  infoSign: number,
): void {
  const grow = Math.max(256, maxvelocity * frametime + 56);
  for (let i = 0; i < 3; i++) {
    _mins[i] = absmin[i] - grow;
    _maxs[i] = absmax[i] + grow;
  }

  // the solid edicts in the area nodes the box overlaps
  let near = 0;
  let top = 0;
  _nodes[top++] = world.areanodes[0];
  while (top > 0) {
    const node = _nodes[--top]!;
    for (
      let l: AreaLink = node.solidEdicts.next;
      l !== node.solidEdicts;
      l = l.next
    ) {
      const touch = l._owner;
      if (touch === undefined || touch === player || touch.free) continue;
      const tmin = touch.v.absmin;
      const tmax = touch.v.absmax;
      if (
        _mins[0] > tmax[0] || _mins[1] > tmax[1] || _mins[2] > tmax[2] ||
        _maxs[0] < tmin[0] || _maxs[1] < tmin[1] || _maxs[2] < tmin[2]
      ) {
        continue;
      }
      if (near < _near.length) _near[near++] = touch;
    }
    if (node.axis === -1) continue;
    if (_maxs[node.axis] > node.dist) _nodes[top++] = node.children[0]!;
    if (_mins[node.axis] < node.dist) _nodes[top++] = node.children[1]!;
  }

  // brushes first, then boxes, as the client adds them
  for (let pass = 0; pass < 2 && state.numphysent < MAX_PHYSENTS; pass++) {
    const want = pass === 0 ? PS_BSP : PS_BOX;
    for (let i = 0; i < near; i++) {
      const ent = _near[i]!;
      if (physentSolid(ent, player) !== want) continue;
      if (ent.index <= maxclients && ent.v.health <= 0) continue;
      if (state.numphysent >= MAX_PHYSENTS) break;
      const pe = state.physents[state.numphysent];
      if (want === PS_BSP) {
        const model = world.source.model(ent.v.modelindex | 0) ?? null;
        if (model === null || model.hulls.length < 2) continue;
        const hull = model.hulls[1];
        if (hull.firstclipnode === 0 && !model.clipbox) continue;
        pe.model = model;
      } else {
        pe.model = null;
        pe.mins.set(ent.v.mins);
        pe.maxs.set(ent.v.maxs);
      }
      pe.origin.set(ent.v.origin);
      pe.info = infoSign * ent.index;
      pe.contents = skinContents(ent.v.skin);
      pe.isportal = false;
      state.numphysent++;
    }
  }
  // a node or edict left here would keep the last map's whole entity block
  _nodes.fill(null);
  for (let i = 0; i < near; i++) _near[i] = null;
  if (state.portalTransform !== null) {
    pmAddPortals(state, world, player, infoSign);
  }
}

/**
 * Adds world's SOLID_PORTAL edicts to state's physents, after all the others
 * (pmove cuts their holes only out of the world, and clips them last), up to
 * MAX_PHYSENTS. Every portal is added, however far: the one a player comes
 * out of is far from the one they went in. As the server's traces, a portal
 * of no size, or one player owns or that owns player, is left out (world.ts
 * svClipToPortals).
 * @see FTEQW engine/server/sv_user.c AddPortalsToPmove
 */
function pmAddPortals(
  state: PlayerMove,
  world: World,
  player: Edict,
  infoSign: number,
): void {
  const list = world.portalEdicts;
  const self = player.index;
  for (
    let l: AreaLink = list.next;
    l !== list && state.numphysent < MAX_PHYSENTS;
    l = l.next
  ) {
    const ent = l._owner;
    if (ent === undefined || ent === player || ent.free) continue;
    const v = ent.v;
    if (v.solid !== SOLID_PORTAL || v.size[0] === 0) continue;
    if (
      v.owner === self || (player.v.owner !== 0 && player.v.owner === ent.index)
    ) {
      continue;
    }
    const pe = state.physents[state.numphysent];
    const model = world.source.model(v.modelindex | 0) ?? null;
    if (model !== null && model.type === mod_brush && model.hulls.length > 0) {
      pe.model = model; // its point hull: clipped by the origin
    } else {
      pe.model = null;
      pe.mins.set(v.mins);
      pe.maxs.set(v.maxs);
    }
    pe.origin.set(v.origin);
    pe.angles.set(v.angles);
    pe.size = v.impulse;
    pe.info = infoSign * ent.index;
    pe.contents = 0;
    pe.isportal = true;
    state.numphysent++;
  }
}
