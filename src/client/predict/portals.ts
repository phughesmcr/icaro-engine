// Origin: Icaro; FTEQW engine/client/cl_ents.c; FTEQW engine/server/sv_user.c
/**
 * The portals the client's prediction moves the player through
 * (docs/design/portal-gun.md, stage 3). FTEQW predicts a crossing against
 * its client program's world (cl_ents.c sets `pmove.world = &csqc_world`),
 * whose portals have the program's `camera_transform`. Icaro's client finds
 * them in the packet instead, by the entity contract of the design's stage
 * 4, so a game needs no client program for it:
 *
 * - a portal is an entity drawn with an oriented sprite (SPR_ORIENTED) whose
 *   skin, 1 to 255, is its pair's key; its partner is the other one with
 *   that key in the same packet, and a portal with none cuts no hole (a lone
 *   portal is SOLID_NOT on the server);
 * - `origin` is the hole's centre on the surface, and `angles` face out of it
 *   (angleVectors gives forward, right and up);
 * - the hole is the sprite's width times the entity's scale square (the
 *   server's `.impulse`), and its box reaches 8 units behind the face;
 * - the transform is a half turn about the portal's up: a point at
 *   (f, r, u) in this portal's axes comes out at (-f, -r, u) in the
 *   partner's, as the game's QuakeC `camera_transform` does.
 *
 * @module
 */

import { angleVectors } from "../../sim/mathlib.ts";
import { MAX_PHYSENTS } from "../../sim/pmove/pmove.ts";
import type { PlayerMove } from "../../sim/pmove/pmove.ts";
import { mod_sprite, SPR_ORIENTED } from "../../sim/model/types.ts";
import type { MSprite } from "../../sim/model/types.ts";
import { EntityState } from "../../sim/entity_types.ts";
import type { PacketEntities } from "../../net/protocol/protocol_defs.ts";
import { cl } from "../session.ts";

/** How far behind the surface a portal's box reaches (portal.qc's) */
export const PORTAL_DEPTH = 8;
/** The most portals one packet's are looked through for */
const MAX_PORTALS = 32;

const _number = new Int32Array(MAX_PORTALS);
const _key = new Int32Array(MAX_PORTALS);
const _size = new Float32Array(MAX_PORTALS);
const _origin = new Float32Array(MAX_PORTALS * 3);
const _angles = new Float32Array(MAX_PORTALS * 3);
// forward, right, up of each
const _axes = new Float32Array(MAX_PORTALS * 9);
const _partner = new Int32Array(MAX_PORTALS);
let _count = 0;

const _state = new EntityState();
const _f = new Float32Array(3);
const _r = new Float32Array(3);
const _u = new Float32Array(3);

/**
 * The hole's side for a packet entity that is a portal, or 0: an oriented
 * sprite with a skin of 1 to 255
 */
function portalSize(state: EntityState): number {
  if (state.skin < 1 || state.skin > 255) return 0;
  const model = cl.modelPrecache[state.modelindex];
  if (model == null || model.type !== mod_sprite) return 0;
  const sprite = model.cache.data as MSprite | null;
  if (sprite == null || sprite.type !== SPR_ORIENTED) return 0;
  return sprite.maxwidth * state.scale / 16; // ENTSCALE_DEFAULT is 16
}

/**
 * Adds the paired portals of pak to state's physents, after all the others,
 * up to MAX_PHYSENTS: each a box of the hole, PORTAL_DEPTH deep behind the
 * face, clipped by the player's origin only (pmove.ts portalHull). Its info
 * is its place here, which clPortalTransform reads.
 * @see FTEQW engine/server/sv_user.c AddPortalsToPmove
 */
export function clAddPortals(state: PlayerMove, pak: PacketEntities): void {
  _count = 0;
  for (let i = 0; i < pak.numEntities && _count < MAX_PORTALS; i++) {
    if (pak.modelindex[i] === 0) continue;
    const s = pak.load(i, _state);
    const size = portalSize(s);
    if (!(size > 0)) continue;
    const at = _count++;
    _number[at] = s.number;
    _key[at] = s.skin;
    _size[at] = size;
    for (let j = 0; j < 3; j++) {
      _origin[at * 3 + j] = s.origin[j];
      _angles[at * 3 + j] = s.angles[j];
    }
    angleVectors(s.angles, _f, _r, _u);
    _axes.set(_f, at * 9);
    _axes.set(_r, at * 9 + 3);
    _axes.set(_u, at * 9 + 6);
  }
  for (let a = 0; a < _count; a++) {
    _partner[a] = -1;
    for (let b = 0; b < _count; b++) {
      if (b !== a && _key[b] === _key[a]) {
        _partner[a] = b;
        break;
      }
    }
  }
  for (let a = 0; a < _count && state.numphysent < MAX_PHYSENTS; a++) {
    if (_partner[a] < 0) continue;
    const pe = state.physents[state.numphysent++];
    pe.model = null;
    for (let j = 0; j < 3; j++) {
      pe.origin[j] = _origin[a * 3 + j];
      pe.angles[j] = _angles[a * 3 + j];
    }
    pe.size = _size[a];
    pe.info = a;
    pe.contents = 0;
    pe.isportal = true;
    // the box's corners, from the axes: an axis-aligned box that holds them
    const half = _size[a] / 2;
    for (let j = 0; j < 3; j++) {
      const f = _axes[a * 9 + j];
      const r = _axes[a * 9 + 3 + j];
      const u = _axes[a * 9 + 6 + j];
      const reach = Math.abs(r) * half + Math.abs(u) * half;
      // forward runs 0 to -PORTAL_DEPTH
      const back = -f * PORTAL_DEPTH;
      pe.mins[j] = Math.min(0, back) - reach;
      pe.maxs[j] = Math.max(0, back) + reach;
    }
  }
}

/**
 * pmove's portal transform on the client (pmove.ts PortalTransform): the
 * half turn about up from the portal whose info is `info` to its partner,
 * for the origin and the three directions, in place. False for a portal not
 * in the list or with no partner.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
export function clPortalTransform(
  info: number,
  org: Float32Array,
  _angles: Float32Array,
  a: Float32Array,
  b: Float32Array,
  c: Float32Array,
): boolean {
  if (info < 0 || info >= _count) return false;
  const to = _partner[info];
  if (to < 0) return false;
  const from = info * 9;
  const far = to * 9;
  for (let i = 0; i < 3; i++) org[i] -= _origin[info * 3 + i];
  turn(org, from, far);
  for (let i = 0; i < 3; i++) org[i] += _origin[to * 3 + i];
  turn(a, from, far);
  turn(b, from, far);
  turn(c, from, far);
  return true;
}

/** v from the axes at `from` into the partner's at `far`: (f, r, u) to (-f, -r, u) */
function turn(v: Float32Array, from: number, far: number): void {
  const x = v[0], y = v[1], z = v[2];
  const f = x * _axes[from] + y * _axes[from + 1] + z * _axes[from + 2];
  const r = x * _axes[from + 3] + y * _axes[from + 4] + z * _axes[from + 5];
  const u = x * _axes[from + 6] + y * _axes[from + 7] + z * _axes[from + 8];
  for (let i = 0; i < 3; i++) {
    v[i] = -f * _axes[far + i] - r * _axes[far + 3 + i] +
      u * _axes[far + 6 + i];
  }
}
