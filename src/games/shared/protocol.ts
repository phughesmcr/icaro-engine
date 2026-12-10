// Origin: WinQuake/protocol.h
// communications protocols
// The game half of protocol.h: the temp-entity table (cl_tent.ts) and the id of
// the message set it belongs to. The engine half (protocol versions, svc and clc
// numbers, update bits) is src/core/common/protocol_defs.ts, re-exported here with
// the entity alpha and scale from src/core/common/engine_defs.ts for game code and
// tests; engine files import them from core.

export * from "../../core/common/protocol_defs.ts";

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
} from "../../core/common/engine_defs.ts";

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
// Temp entities of Nehahra, FTE and DarkPlaces that the client reads, as
// Quakespasm-Spiked does (protocol.h)
export const TENEH_EXPLOSION3 = 16; // [coord3] origin [coord3] colour
export const TENEH_LIGHTNING4 = 17; // [string] model, then a beam
export const TEFTE_EXPLOSION_SPRITE = 20;
export const TEFTE_GUNSHOT_COUNT = 21;
export const TEDP_BLOOD = 50;
export const TEDP_SPARK = 51;
export const TEDP_BLOODSHOWER = 52;
export const TEDP_EXPLOSIONRGB = 53;
export const TEDP_PARTICLECUBE = 54;
export const TEDP_PARTICLERAIN = 55;
export const TEDP_PARTICLESNOW = 56;
export const TEDP_GUNSHOTQUAD = 57;
export const TEDP_SPIKEQUAD = 58;
export const TEDP_SUPERSPIKEQUAD = 59;
export const TEDP_EXPLOSIONQUAD = 70;
export const TEDP_SMALLFLASH = 72;
export const TEDP_CUSTOMFLASH = 73;
export const TEDP_FLAMEJET = 74;
export const TEDP_PLASMABURN = 75;
