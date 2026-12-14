// Origin: Icaro
// The server's part of view.ts: it moves the player, where the server runs.

import { hostState } from "../../../src/host/host_state.ts";
import { sv, svs } from "../../../src/server/state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_NOCLIP,
} from "../../../src/sim/edict_constants.ts";
import { svLinkEdict, svPointContents } from "../../../src/server/world.ts";
import { devCheckWrite } from "./guard.ts";

/** Puts the player in noclip at origin, facing angles; null leaves either */
export function devPlace(
  origin: number[] | null,
  angles: number[] | null,
): void {
  devCheckWrite("view set");
  // every active client is the loopback one (devCheckWrite)
  const client = svs.clients?.find((c) => c.active === true) ?? null;
  if (client === null || client.edict === null) {
    throw new Error("view set: no player (load a map)");
  }

  // as setpos does (server/commands/cheats.ts), and nothing left to move or shake the view
  const edict = client.edict;
  const v = edict.v;
  hostState.noclipAnglehack = true;
  v.movetype = MOVETYPE_NOCLIP;
  v.flags = v.flags & ~FL_ONGROUND;
  for (let i = 0; i < 3; i++) {
    v.velocity[i] = 0;
    v.punchangle[i] = 0;
    if (origin !== null) v.origin[i] = origin[i];
    if (angles !== null) {
      v.angles[i] = angles[i];
      v.v_angle[i] = angles[i];
    }
  }
  if (angles !== null) v.fixangle = 1;
  svLinkEdict(sv.world, edict, false);
}

/** The contents of the server's world at a point */
export function devContents(point: number[]): number {
  return svPointContents(sv.world, new Float32Array(point));
}
