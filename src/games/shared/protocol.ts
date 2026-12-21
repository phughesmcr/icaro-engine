// Origin: WinQuake/protocol.h
// communications protocols
// The game half of protocol.h: the temp-entity table (temp_entities.ts) and the id of
// the message set it belongs to. The engine half (protocol versions, svc and clc
// numbers, update bits) is src/net/protocol/protocol_defs.ts, re-exported here with
// the entity alpha and scale from src/sim/limits.ts for game code and
// tests; engine files import them from core.

export * from "../../net/protocol/protocol_defs.ts";

// Entity alpha and scale (owned by limits.ts, re-exported here)
export {
  ENTALPHA_DEFAULT,
  ENTALPHA_ONE,
  ENTALPHA_ZERO,
  entAlphaDecode,
  entAlphaEncode,
  entAlphaToSave,
  ENTSCALE_DEFAULT,
  entScaleDecode,
  entScaleEncode,
} from "../../sim/limits.ts";

// The game profile the server runs: the id names the message set, not the
// game directory, so rogue, hipnotic and other mods are "quake" too.
export const ICARO_GAME_QUAKE = "quake";

// The temp entity events the engine's builtins send are in protocol_defs.ts
// Temp entities of Nehahra, FTE and DarkPlaces that the client reads, as
// Quakespasm-Spiked does (protocol.h)
export const TENEH_EXPLOSION3 = 16; // [coord3] origin [coord3] colour
export const TENEH_LIGHTNING4 = 17; // [string] model, then a beam
export const TEFTE_EXPLOSION_SPRITE = 20;
export const TEFTE_GUNSHOT_COUNT = 21;
export const TEDP_BLOOD = 50;
export const TEDP_GUNSHOTQUAD = 57;
export const TEDP_SPIKEQUAD = 58;
export const TEDP_SUPERSPIKEQUAD = 59;
export const TEDP_EXPLOSIONQUAD = 70;
export const TEDP_FLAMEJET = 74;
export const TEDP_PLASMABURN = 75;
