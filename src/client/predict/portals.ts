// Origin: Icaro; FTEQW engine/client/cl_ents.c; FTEQW engine/server/sv_user.c; FTEQW engine/common/pmove.c
/**
 * The portals the client's prediction moves the player through
 * (docs/wiki/netplay.md). FTEQW predicts a crossing against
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
import { MAX_PHYSENTS } from "../../sim/pmove/pmove_state.ts";
import type { PlayerMove } from "../../sim/pmove/pmove_state.ts";
import { mod_sprite } from "../../sim/model/types.ts";
import { SPR_ORIENTED } from "../../sim/model/types_sprite.ts";
import type { MSprite } from "../../sim/model/types_sprite.ts";
import { EntityState } from "../../sim/entity_types.ts";
import {
  newPortalTransform,
  portalKey,
  portalTransformDir,
  portalTransformPoint,
  portalTransformSet,
} from "../../sim/portal_pair.ts";
import type { PortalTransform } from "../../sim/portal_pair.ts";
import type { PacketEntities } from "../../net/protocol/packet_entities.ts";
import { cl } from "../session.ts";

/** How far behind the surface a portal's box reaches (portal.qc's) */
export const PORTAL_DEPTH = 8;
/** The most portals one packet's are looked through for */
const MAX_PORTALS = 32;

const _key = new Int32Array(MAX_PORTALS);
const _size = new Float32Array(MAX_PORTALS);
const _origin: Float32Array[] = [];
const _angles: Float32Array[] = [];
// through each portal to its partner
const _transform: PortalTransform[] = [];
for (let i = 0; i < MAX_PORTALS; i++) {
  _origin.push(new Float32Array(3));
  _angles.push(new Float32Array(3));
  _transform.push(newPortalTransform());
}
const _partner = new Int32Array(MAX_PORTALS);
let _count = 0;

const _state = new EntityState();
const _f = new Float32Array(3);
const _r = new Float32Array(3);
const _u = new Float32Array(3);

/**
 * The sprite of a packet entity that is a portal, or null: an oriented
 * sprite with a pair key in its skin (portal_pair.ts portalKey)
 */
function portalSprite(modelindex: number, skin: number): MSprite | null {
  if (portalKey(skin) === 0) return null;
  const model = cl.modelPrecache[modelindex];
  if (model === undefined || model === null || model.type !== mod_sprite) {
    return null;
  }
  const sprite = model.cache.data as MSprite | null | undefined;
  if (sprite === undefined || sprite === null) return null;
  return sprite.type === SPR_ORIENTED ? sprite : null;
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
    const sprite = portalSprite(pak.modelindex[i], pak.skin[i]);
    if (sprite === null) continue;
    const s = pak.load(i, _state);
    const size = sprite.maxwidth * s.scale / 16; // ENTSCALE_DEFAULT is 16
    if (!(size > 0)) continue;
    const at = _count++;
    _key[at] = portalKey(s.skin);
    _size[at] = size;
    _origin[at].set(s.origin);
    _angles[at].set(s.angles);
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
    const to = _partner[a];
    if (to < 0) continue;
    portalTransformSet(
      _transform[a],
      _origin[a],
      _angles[a],
      _origin[to],
      _angles[to],
    );
    const pe = state.physents[state.numphysent++];
    pe.model = null;
    pe.origin.set(_origin[a]);
    pe.angles.set(_angles[a]);
    pe.size = _size[a];
    pe.info = a;
    pe.contents = 0;
    pe.isportal = true;
    // the box's corners, from the axes: an axis-aligned box that holds them
    angleVectors(_angles[a], _f, _r, _u);
    const half = _size[a] / 2;
    for (let j = 0; j < 3; j++) {
      const reach = Math.abs(_r[j]) * half + Math.abs(_u[j]) * half;
      // forward runs 0 to -PORTAL_DEPTH
      const back = -_f[j] * PORTAL_DEPTH;
      pe.mins[j] = Math.min(0, back) - reach;
      pe.maxs[j] = Math.max(0, back) + reach;
    }
  }
}

/**
 * pmove's portal transform on the client (pmove.ts PortalTransformFn): the
 * half turn about up from the portal whose info is `info` to its partner
 * (portal_pair.ts), for the origin and the three directions, in place. False
 * for a portal not in the list or with no partner.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
export function clPortalTransform(
  info: number,
  org: Float32Array,
  _view: Float32Array,
  a: Float32Array,
  b: Float32Array,
  c: Float32Array,
): boolean {
  if (info < 0 || info >= _count || _partner[info] < 0) return false;
  const m = _transform[info];
  portalTransformPoint(org, m, org);
  portalTransformDir(a, m, a);
  portalTransformDir(b, m, b);
  portalTransformDir(c, m, c);
  return true;
}
