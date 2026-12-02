// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Ported from: WinQuake/protocol.h -- communications protocols
// The game half of protocol.h: Quake's temp-entity table (cl_tent.ts) and
// its game profile id. The engine half (protocol versions, svc and clc
// numbers, update bits) is src/core/protocol_defs.ts, re-exported here with
// the entity alpha and scale from src/core/engine_defs.ts for game code and
// tests; engine files import them from core.

export * from "../../core/protocol_defs.ts";

// Entity alpha and scale (owned by engine_defs.ts, re-exported here)
export {
  ENTALPHA_DECODE,
  ENTALPHA_DEFAULT,
  ENTALPHA_ENCODE,
  ENTALPHA_ONE,
  ENTALPHA_TOSAVE,
  ENTALPHA_ZERO,
  ENTSCALE_DECODE,
  ENTSCALE_DEFAULT,
  ENTSCALE_ENCODE,
} from "../../core/engine_defs.ts";

// The game profile the server runs: the id names the message set, not the
// game directory, so rogue, hipnotic and other mods are "quake" too.
export const ICARO_GAME_QUAKE = "quake";

// temp entity events
export const TE_SPIKE = 0;
export const TE_SUPERSPIKE = 1;
export const TE_GUNSHOT = 2;
export const TE_EXPLOSION = 3;
export const TE_TAREXPLOSION = 4;
export const TE_LIGHTNING1 = 5;
export const TE_LIGHTNING2 = 6;
export const TE_WIZSPIKE = 7;
export const TE_KNIGHTSPIKE = 8;
export const TE_LIGHTNING3 = 9;
export const TE_LAVASPLASH = 10;
export const TE_TELEPORT = 11;
export const TE_EXPLOSION2 = 12;
export const TE_BEAM = 13;
