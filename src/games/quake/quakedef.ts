// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Ported from: WinQuake/quakedef.h -- primary header for client
// The game half of quakedef.h: Quake's default game directory and item bits
// (IT_*, RIT_*, HIT_*). The engine half (limits, the stats layout,
// quakeparms_t) is src/core/engine_defs.ts; packet_entities_t is in
// src/core/protocol_defs.ts. Both are re-exported here for game code and
// tests; engine files import them from core.

export {
  DATAGRAM_MTU,
  entity_state_t,
  GLQUAKE_VERSION,
  MAX_CL_STATS,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_EDICTS,
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_OSPATH,
  MAX_QPATH,
  MAX_SCOREBOARD,
  MAX_SCOREBOARDNAME,
  MAX_SOUNDS,
  MAX_STYLESTRING,
  MIN_EDICTS,
  ON_EPSILON,
  PITCH,
  quakeparms_t,
  ROLL,
  SAVEGAME_COMMENT_LENGTH,
  SOUND_CHANNELS,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_FRAGS,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_NAILS,
  STAT_PING,
  STAT_ROCKETS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
  VERSION,
  YAW,
} from "../../core/engine_defs.ts";
export { packet_entities_t } from "../../core/protocol_defs.ts";

export const GAMENAME = "id1"; // directory to look in by default

// stock defines

export const IT_SHOTGUN = 1;
export const IT_SUPER_SHOTGUN = 2;
export const IT_NAILGUN = 4;
export const IT_SUPER_NAILGUN = 8;
export const IT_GRENADE_LAUNCHER = 16;
export const IT_ROCKET_LAUNCHER = 32;
export const IT_LIGHTNING = 64;
export const IT_SUPER_LIGHTNING = 128;
export const IT_SHELLS = 256;
export const IT_NAILS = 512;
export const IT_ROCKETS = 1024;
export const IT_CELLS = 2048;
export const IT_AXE = 4096;
export const IT_ARMOR1 = 8192;
export const IT_ARMOR2 = 16384;
export const IT_ARMOR3 = 32768;
export const IT_SUPERHEALTH = 65536;
export const IT_KEY1 = 131072;
export const IT_KEY2 = 262144;
export const IT_INVISIBILITY = 524288;
export const IT_INVULNERABILITY = 1048576;
export const IT_SUIT = 2097152;
export const IT_QUAD = 4194304;
export const IT_SIGIL1 = 1 << 28;
export const IT_SIGIL2 = 1 << 29;
export const IT_SIGIL3 = 1 << 30;
export const IT_SIGIL4 = 1 << 31;

//rogue changed and added defines

export const RIT_SHELLS = 128;
export const RIT_NAILS = 256;
export const RIT_ROCKETS = 512;
export const RIT_CELLS = 1024;
export const RIT_AXE = 2048;
export const RIT_LAVA_NAILGUN = 4096;
export const RIT_LAVA_SUPER_NAILGUN = 8192;
export const RIT_MULTI_GRENADE = 16384;
export const RIT_MULTI_ROCKET = 32768;
export const RIT_PLASMA_GUN = 65536;
export const RIT_ARMOR1 = 8388608;
export const RIT_ARMOR2 = 16777216;
export const RIT_ARMOR3 = 33554432;
export const RIT_LAVA_NAILS = 67108864;
export const RIT_PLASMA_AMMO = 134217728;
export const RIT_MULTI_ROCKETS = 268435456;
export const RIT_SHIELD = 536870912;
export const RIT_ANTIGRAV = 1073741824;
export const RIT_SUPERHEALTH = 2147483648;

//MED 01/04/97 added hipnotic defines
//hipnotic added defines
export const HIT_PROXIMITY_GUN_BIT = 16;
export const HIT_MJOLNIR_BIT = 7;
export const HIT_LASER_CANNON_BIT = 23;
export const HIT_PROXIMITY_GUN = 1 << HIT_PROXIMITY_GUN_BIT;
export const HIT_MJOLNIR = 1 << HIT_MJOLNIR_BIT;
export const HIT_LASER_CANNON = 1 << HIT_LASER_CANNON_BIT;
export const HIT_WETSUIT = 1 << (23 + 2);
export const HIT_EMPATHY_SHIELDS = 1 << (23 + 3);
