// Origin: WinQuake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/sv_main.c
// The visibility a client is sent entities from, skyroom included.

import type { Model } from "../sim/model/types.ts";
import { qAtof } from "../util/tokenize.ts";
import { parseWorldspawn } from "../sim/worldspawn.ts";
import { sv } from "./state.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import { modLeafPVS } from "../sim/model/known.ts";
import { CONTENTS_SOLID } from "../sim/model/bspfile.ts";
import { MAX_EDICTS, SOLID_PORTAL } from "../sim/limits.ts";
import { portalExitPoint, portalKey } from "../sim/portal_pair.ts";
import { prExtfields } from "../vm/edict.ts";
import { MAX_ATTACH_DEPTH } from "../sim/attach.ts";
import { type Edict, MAX_ENT_LEAFS, prProgToEdict } from "../vm/edict_mem.ts";
import type { Link } from "../sim/link.ts";

// PVS culling state (from WinQuake/sv_main.c)
// The PVS must include a small area around the client to allow head bobbing
// or other small motion on the client side.
// C sizes fatpvs from a fixed MAX_MAP_LEAFS. Like Ironwail, the port sizes it
// from the world model's leaf count instead (svAllocFatPVS at map load), so
// a map with more leafs than any fixed limit still gets a full PVS.
let fatbytes = 0;

let fatpvs = new Uint8Array(0);

/**
 * Not in C. Grows fatpvs to hold the PVS of the given world model; it never
 * shrinks, so it allocates only when a map has more leafs than any before it.
 */
export function svAllocFatPVS(worldmodel: Model): void {
  const bytes = (worldmodel.numleafs + 31) >> 3;
  if (bytes > fatpvs.length) {
    fatpvs = new Uint8Array(bytes);
  }
}

// The PVS must include a small area around the client to allow head bobbing
// or other small motion on the client side. Otherwise, a bob might cause an
// entity that should be visible to not show up, especially when the bob
// crosses a waterline.

/**
 * Recursively accumulates PVS bits from the leafs of `node` (a child number:
 * `~leaf` when negative) within 8 units of the point.
 * @see WinQuake/sv_main.c SV_AddToFatPVS
 */
function svAddToFatPVS(org: Vec3Read, model: Model, node: number): void {
  const { normal, dist, children } = model.nodes!; // a world has nodes and leafs
  while (node >= 0) {
    const n = node * 3;
    const d = org[0] * normal[n] + org[1] * normal[n + 1] +
      org[2] * normal[n + 2] - dist[node];

    if (d > 8) {
      node = children[node * 2];
    } else if (d < -8) {
      node = children[node * 2 + 1];
    } else {
      // go down both sides
      svAddToFatPVS(org, model, children[node * 2]);
      node = children[node * 2 + 1];
    }
  }

  // this is a leaf, so accumulate the pvs bits
  if (model.leafs!.contents[~node] !== CONTENTS_SOLID) {
    const pvs = modLeafPVS(~node, model);
    for (let i = 0; i < fatbytes; i++) {
      fatpvs[i] |= pvs[i];
    }
  }
}

/**
 * The map's skyroom for the server: worldspawn "skyroom" or "_skyroom",
 * "x y z paralax" (the rest is the renderer's), or null.
 *
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SetupSkyRoom
 */
export function svParseSkyRoom(
  entities: string | null | undefined,
): Float32Array | null {
  let room: Float32Array | null = null;
  parseWorldspawn(entities, (key, value) => {
    if (key !== "skyroom") return;
    const args = value.trim().split(/\s+/);
    room = new Float32Array(4);
    for (let i = 0; i < 4 && i < args.length; i++) room[i] = qAtof(args[i]);
  });
  return room;
}

const _skyroomOrg = new Float32Array(3);

/**
 * Adds what the skyroom's camera sees to the PVS svFatPVS(org) returned, so
 * the entities in it are sent. As in QSS and FTEQW the camera moves with the
 * viewer, by the skyroom's parallax. FTEQW's server (sv_ents.c) adds only the
 * room's fixed point, and so can leave out what the moved camera sees.
 *
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
export function svAddSkyRoomToPVS(org: Vec3Read): void {
  const room = sv.skyroomPos;
  if (room === null) return;
  for (let i = 0; i < 3; i++) _skyroomOrg[i] = room[i] + room[3] * org[i];
  svAddToFatPVS(_skyroomOrg, sv.worldmodel!, 0);
}

/**
 * Calculates a PVS that is the inclusive or of all leafs within 8 pixels of the
 * given point.
 * @see WinQuake/sv_main.c SV_FatPVS
 */
export function svFatPVS(org: Vec3Read): Uint8Array {
  svAllocFatPVS(sv.worldmodel!); // no-op unless the map is new and bigger
  fatbytes = (sv.worldmodel!.numleafs + 31) >> 3;
  fatpvs.fill(0, 0, fatbytes);
  svAddToFatPVS(org, sv.worldmodel!, 0);
  return fatpvs;
}

/** Link with the edict svLinkEdict sets on it (EDICT_FROM_AREA) */
interface AreaLink extends Link {
  _owner?: Edict;
}

// the portals svAddPortalsToPVS found in the client's PVS, before it added any
const _portalsSeen: (Edict | null)[] = [];
const _portalExit = new Float32Array(3);

/**
 * Whether ent touches a leaf of pvs (svWriteEntitiesToClient's test). C skips
 * an entity that touches MAX_ENT_LEAFS leafs and none in the PVS, where
 * svFindTouchedLeafs stopped counting and the visible leaf may be one it never
 * recorded. Like Ironwail (ericw), those are always sent. numLeafs never
 * exceeds MAX_ENT_LEAFS (sim/world.ts).
 */
export function svTouchesPVS(ent: Edict, pvs: Uint8Array): boolean {
  // an attached entity is in the PVS of the entity it is attached to: its own
  // origin is an offset from that one's, near 0 0 0 (Quakespasm-Spiked
  // sv_main.c SV_WriteEntitiesToClient)
  ent = svAttachRoot(ent);
  for (let i = 0; i < ent.numLeafs; i++) {
    const leafnum = ent.leafnums[i];
    if (pvs[leafnum >> 3] & (1 << (leafnum & 7))) return true;
  }
  return ent.numLeafs === MAX_ENT_LEAFS;
}

/** The `.tag_entity` number of ent, 0 for none or a progs without it */
export function svTagEntity(ent: Edict): number {
  const at = prExtfields.tag_entity;
  return at >= 0 ? ent._fieldAccessor.getInt32(at) : 0;
}

/**
 * The entity at the top of ent's chain of attachments: ent itself when it
 * isn't attached, or when its parent isn't an edict.
 */
export function svAttachRoot(ent: Edict): Edict {
  if (prExtfields.tag_entity < 0) return ent;
  for (let depth = 0; depth < MAX_ATTACH_DEPTH; depth++) {
    const num = svTagEntity(ent);
    if (num <= 0) return ent;
    const parent = prProgToEdict(num);
    if (parent === undefined || parent === ent) return ent;
    ent = parent;
  }
  return ent;
}

/**
 * Whether .nodrawtoclient or .drawonlytoclient keeps ent from the client
 * `viewer` (an entity number), as both the packet entities and the CSQC
 * entities honour them.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
export function svNoDrawToClient(ent: Edict, viewer: number): boolean {
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  if (
    fields.nodrawtoclient >= 0 &&
    accessor.getInt32(fields.nodrawtoclient) === viewer
  ) return true;
  if (fields.drawonlytoclient >= 0) {
    const only = accessor.getInt32(fields.drawonlytoclient);
    if (only !== 0 && only !== viewer) return true;
  }
  return false;
}

/**
 * Adds to the PVS svFatPVS returned what the far side of each portal in it
 * shows: the PVS from PORTAL_EXIT units in front of its partner, as the
 * client's portal view takes it (render/frontend/portal_views.ts), so the
 * entities seen through it are sent. One level: a portal seen only through
 * another adds nothing. Nothing is done while no portal is open.
 *
 * Deviation: FTE says `camera_transform` opens the PVS, but its server never
 * calls it there. This finds the partner by the pair's key
 * (sim/portal_pair.ts) and runs no QuakeC.
 */
export function svAddPortalsToPVS(pvs: Uint8Array): void {
  const list = sv.world.portalEdicts;
  if (list.next === list) return;
  let seen = 0;
  for (let l: AreaLink = list.next; l !== list; l = l.next) {
    const ent = l._owner;
    if (ent === undefined || ent.free || ent.v.solid !== SOLID_PORTAL) {
      continue;
    }
    if (portalKey(ent.v.skin) === 0 || !svTouchesPVS(ent, pvs)) continue;
    if (seen < MAX_EDICTS) _portalsSeen[seen++] = ent;
  }
  for (let i = 0; i < seen; i++) {
    const ent = _portalsSeen[i]!;
    _portalsSeen[i] = null;
    const key = portalKey(ent.v.skin);
    for (let l: AreaLink = list.next; l !== list; l = l.next) {
      const other = l._owner;
      if (
        other === undefined || other === ent || other.free ||
        other.v.solid !== SOLID_PORTAL || portalKey(other.v.skin) !== key
      ) {
        continue;
      }
      portalExitPoint(_portalExit, other.v.origin, other.v.angles);
      svAddToFatPVS(_portalExit, sv.worldmodel!, 0);
      break;
    }
  }
}
