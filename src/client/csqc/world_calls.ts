// Origin: Icaro
// The world queries CSQC's entities run, the server's own (server/world.ts and
// sv_phys.ts) on the client's WorldState. client/ may not import server/, so
// src/wire/client_calls.ts fills this record.

import type { svCheckVelocity } from "../../server/sv_phys.ts";
import type {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svPointContents,
  svTouchLinks,
} from "../../server/world.ts";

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

function unwired(name: string): never {
  throw new Error(`${name}: CSQC's world calls are not wired`);
}

export const csqcWorldCalls: CsqcWorld = {
  svClearWorld: () => unwired("svClearWorld"),
  svLinkEdict: () => unwired("svLinkEdict"),
  svMoveInto: () => unwired("svMoveInto"),
  svPointContents: () => unwired("svPointContents"),
  svTouchLinks: () => unwired("svTouchLinks"),
  svCheckVelocity: () => unwired("svCheckVelocity"),
  sv_maxvelocity: {
    get value(): number {
      return unwired("sv_maxvelocity");
    },
  },
};

/** Fills csqcWorldCalls; the wiring calls it (src/wire/client_calls.ts). */
export function csqcWorldInstall(calls: CsqcWorld): void {
  Object.assign(csqcWorldCalls, calls);
}
