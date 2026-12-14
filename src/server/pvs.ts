// Origin: WinQuake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/sv_main.c
// The visibility a client is sent entities from, skyroom included.

import type { MLeaf, MNode, Model } from "../sim/model/types.ts";
import { qAtof } from "../util/tokenize.ts";
import { parseWorldspawn } from "../sim/worldspawn.ts";
import { sv } from "./state.ts";
import { dotProduct, type Vec3Read } from "../sim/mathlib.ts";
import { modLeafPVS } from "../sim/model/known.ts";
import { CONTENTS_SOLID } from "../sim/model/bspfile.ts";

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
 * Recursively accumulates PVS bits from leafs within 8 units of the point.
 * @see WinQuake/sv_main.c SV_AddToFatPVS
 */
function svAddToFatPVS(org: Vec3Read, node: MNode | MLeaf): void {
  while (true) {
    // if this is a leaf, accumulate the pvs bits
    if (node.contents < 0) {
      if (node.contents !== CONTENTS_SOLID) {
        const pvs = modLeafPVS(node as MLeaf, sv.worldmodel!);
        for (let i = 0; i < fatbytes; i++) {
          fatpvs[i] |= pvs[i];
        }
      }

      return;
    }

    const plane = (node as MNode).plane!;
    const d = dotProduct(org, plane.normal) - plane.dist;

    if (d > 8) {
      node = (node as MNode).children[0]!;
    } else if (d < -8) {
      node = (node as MNode).children[1]!;
    } else {
      // go down both sides
      svAddToFatPVS(org, (node as MNode).children[0]!);
      node = (node as MNode).children[1]!;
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
 * the entities in it are sent.
 *
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
export function svAddSkyRoomToPVS(org: Vec3Read): void {
  const room = sv.skyroomPos;
  if (room === null) return;
  for (let i = 0; i < 3; i++) _skyroomOrg[i] = room[i] + room[3] * org[i];
  svAddToFatPVS(_skyroomOrg, sv.worldmodel!.nodes![0]);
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
  svAddToFatPVS(org, sv.worldmodel!.nodes![0]);
  return fatpvs;
}
