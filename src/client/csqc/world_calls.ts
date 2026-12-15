// Origin: Icaro
// The world queries CSQC's entities run, the server's own (sim/world.ts and
// sim/check_velocity.ts) on the client's WorldState. They live in sim/, which
// client/ may import, so this record names them directly.

import { svCheckVelocity } from "../../sim/check_velocity.ts";
import { sv_maxvelocity } from "../../sim/phys_cvars.ts";
import {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svPointContents,
  svTouchLinks,
} from "../../sim/world.ts";

export interface CsqcWorld {
  svClearWorld: typeof svClearWorld;
  svLinkEdict: typeof svLinkEdict;
  svMoveInto: typeof svMoveInto;
  svPointContents: typeof svPointContents;
  svTouchLinks: typeof svTouchLinks;
  svCheckVelocity: typeof svCheckVelocity;
  /** The server's cvar, which bounds a CSQC entity's velocity too */
  sv_maxvelocity: { value: number };
}

export const csqcWorldCalls: CsqcWorld = {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svPointContents,
  svTouchLinks,
  svCheckVelocity,
  sv_maxvelocity,
};
