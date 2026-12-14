// Origin: QW/server/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; FTEQW engine/server/sv_user.c
/**
 * The server's side of the one pmove (docs/design/stage-5-pmove-protocol.md):
 * its own move state, and the physents a pmove step moves against.
 */

import type { Edict } from "../vm/progs.ts";
import {
  createMovevars,
  createPlayerMove,
  MAX_PHYSENTS,
  type Movevars,
  type PlayerMove,
} from "../sim/pmove/pmove.ts";
import type { AreaNode } from "../sim/world_state.ts";
import { AREA_NODES } from "../sim/world_state.ts";
import { MAX_EDICTS } from "../sim/limits.ts";
import { PS_BOX, PS_BSP } from "../net/protocol/protocol_defs.ts";
import type { Link } from "../sim/link.ts";
import { sv, svs } from "./state.ts";
import { svPhysentSolid } from "./entity_delta.ts";
import { sv_maxvelocity } from "./physics.ts";

/** The server's pmove state, owned here and bound for each move */
export const svPmove: PlayerMove = createPlayerMove();
/** The server's movevars, filled for each move (svFillMovevars) */
export const svMovevars: Movevars = createMovevars();

/** An area link with its edict, as world.ts svLinkEdict sets it */
interface AreaLink extends Link {
  _owner?: Edict;
}

// The walk's scratch: the nodes still to visit, and the solid edicts found
const _nodes: AreaNode[] = new Array(AREA_NODES * 2);
const _near: (Edict | null)[] = new Array(MAX_EDICTS).fill(null);
const _mins = new Float32Array(3);
const _maxs = new Float32Array(3);

/**
 * The contents a negative skin gives a brush or box: water, ladder and the
 * like; 0 for a solid. As the client reads the skin byte (prediction.ts
 * skinContents).
 */
function skinContents(skin: number): number {
  return skin < 0 ? skin | 0 : 0;
}

/**
 * Fills state's physents for player's next step of `frametime` seconds: the
 * world as physent 0, then each solid edict near the player, brushes before
 * boxes, up to MAX_PHYSENTS. Near is the player's box grown by 256 units, or
 * by the furthest sv_maxvelocity reaches in the step if that is more. Each
 * physent's info is its edict number. The test of which edicts count is
 * svPhysentSolid, the one the client's prediction gets its solids from, and
 * a dead player is left out, as the client leaves out PF_DEAD.
 * @see QW/server/sv_user.c AddLinksToPmove
 */
export function svBuildPhysents(
  state: PlayerMove,
  player: Edict,
  frametime: number,
): void {
  const world = state.physents[0];
  world.model = sv.worldmodel;
  world.origin.fill(0);
  world.info = 0;
  world.contents = 0;
  state.numphysent = 1;

  const grow = Math.max(256, sv_maxvelocity.value * frametime + 56);
  const absmin = player.v.absmin;
  const absmax = player.v.absmax;
  for (let i = 0; i < 3; i++) {
    _mins[i] = absmin[i] - grow;
    _maxs[i] = absmax[i] + grow;
  }

  // the solid edicts in the area nodes the box overlaps
  let near = 0;
  let top = 0;
  _nodes[top++] = sv.world.areanodes[0];
  while (top > 0) {
    const node = _nodes[--top];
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
  for (let pass = 0; pass < 2; pass++) {
    const want = pass === 0 ? PS_BSP : PS_BOX;
    for (let i = 0; i < near; i++) {
      const ent = _near[i]!;
      if (svPhysentSolid(ent, player) !== want) continue;
      if (ent.index <= svs.maxclients && ent.v.health <= 0) continue;
      if (state.numphysent >= MAX_PHYSENTS) return;
      const pe = state.physents[state.numphysent];
      if (want === PS_BSP) {
        const model = sv.models[ent.v.modelindex | 0];
        if (model == null || model.hulls == null) continue;
        const hull = model.hulls[1];
        if (hull == null || (hull.firstclipnode === 0 && !model.clipbox)) {
          continue;
        }
        pe.model = model;
      } else {
        pe.model = null;
        pe.mins.set(ent.v.mins);
        pe.maxs.set(ent.v.maxs);
      }
      pe.origin.set(ent.v.origin);
      pe.info = ent.index;
      pe.contents = skinContents(ent.v.skin);
      state.numphysent++;
    }
  }
  for (let i = 0; i < near; i++) _near[i] = null;
}
