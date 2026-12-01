// Ported from: WinQuake/quakedef.h -- primary header for client

import {
  DATAGRAM_MTU,
  entity_state_t,
  GLQUAKE_VERSION,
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
  MIN_EDICTS,
  ON_EPSILON,
  PITCH,
  ROLL,
  VERSION,
  YAW,
} from "../../core/engine_defs.ts";

export {
  DATAGRAM_MTU,
  entity_state_t,
  GLQUAKE_VERSION,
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
  MIN_EDICTS,
  ON_EPSILON,
  PITCH,
  ROLL,
  VERSION,
  YAW,
};

export const GAMENAME = "id1"; // directory to look in by default

export const SAVEGAME_COMMENT_LENGTH = 39;

export const MAX_STYLESTRING = 64;

// stats are integers communicated to the client by the server
export const MAX_CL_STATS = 32;
export const STAT_HEALTH = 0;
export const STAT_FRAGS = 1;
export const STAT_WEAPON = 2;
export const STAT_AMMO = 3;
export const STAT_ARMOR = 4;
export const STAT_WEAPONFRAME = 5;
export const STAT_SHELLS = 6;
export const STAT_NAILS = 7;
export const STAT_ROCKETS = 8;
export const STAT_CELLS = 9;
export const STAT_ACTIVEWEAPON = 10;
export const STAT_TOTALSECRETS = 11;
export const STAT_TOTALMONSTERS = 12;
export const STAT_SECRETS = 13; // bumped on client side by svc_foundsecret
export const STAT_MONSTERS = 14; // bumped by svc_killedmonster
export const STAT_PING = 15; // client round-trip time in milliseconds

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

export const SOUND_CHANNELS = 8;

// packet_entities_t - QW-style delta compressed entity snapshot
// Ported from: QW/client/protocol.h. QW preallocates MAX_PACKET_ENTITIES
// states; this grows on demand, since the cap is the edict limit and each
// client keeps PE_UPDATE_BACKUP of these on the server.
export class packet_entities_t {
  constructor() {
    this.num_entities = 0;
    this.entities = [];
  }

  // entities[ i ], allocating the states up to it on first use
  state(i) {
    const entities = this.entities;
    while (entities.length <= i) {
      entities.push(new entity_state_t());
    }
    return entities[i];
  }
}

// the host system specifies the base of the directory tree, the
// command line parms passed to the program, and the amount of memory
// available for the program to use

export class quakeparms_t {
  constructor() {
    this.basedir = "";
    this.cachedir = "";
    this.argc = 0;
    this.argv = [];
  }
}
