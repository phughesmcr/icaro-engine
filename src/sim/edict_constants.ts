// Origin: WinQuake/server.h; Ironwail Quake/server.h
// The values of server_t's state and of an edict's movetype, deadflag,
// damage, flags, effects and spawn flags.

// Server state enum

export const ss_loading = 0;
export const ss_active = 1;

// edict->movetype values

export const MOVETYPE_NONE = 0; // never moves
export const MOVETYPE_ANGLENOCLIP = 1;
export const MOVETYPE_ANGLECLIP = 2;
export const MOVETYPE_WALK = 3; // gravity
export const MOVETYPE_STEP = 4; // gravity, special edge handling
export const MOVETYPE_FLY = 5;
export const MOVETYPE_TOSS = 6; // gravity
export const MOVETYPE_PUSH = 7; // no clip to world, push and crush
export const MOVETYPE_NOCLIP = 8;
export const MOVETYPE_FLYMISSILE = 9; // extra size to monsters
export const MOVETYPE_BOUNCE = 10;
export const MOVETYPE_BOUNCEMISSILE = 11; // QUAKE2
export const MOVETYPE_FOLLOW = 12; // QUAKE2 - stuck to aiment entity

/** An edict's movetype, one of the MOVETYPE_ values */
type MoveType =
  | typeof MOVETYPE_NONE
  | typeof MOVETYPE_ANGLENOCLIP
  | typeof MOVETYPE_ANGLECLIP
  | typeof MOVETYPE_WALK
  | typeof MOVETYPE_STEP
  | typeof MOVETYPE_FLY
  | typeof MOVETYPE_TOSS
  | typeof MOVETYPE_PUSH
  | typeof MOVETYPE_NOCLIP
  | typeof MOVETYPE_FLYMISSILE
  | typeof MOVETYPE_BOUNCE
  | typeof MOVETYPE_BOUNCEMISSILE
  | typeof MOVETYPE_FOLLOW;

/**
 * C's (int)ent->v.movetype, a QuakeC float, as a movetype_t, or -1 for a
 * value that names none (C's switches send it to their default).
 */
export function svMoveType(movetype: number): MoveType | -1 {
  const m = movetype | 0;
  if (m < MOVETYPE_NONE || m > MOVETYPE_FOLLOW) return -1;
  return m as MoveType;
}

// edict->deadflag values

export const DEAD_NO = 0;
export const DEAD_DYING = 1;
export const DEAD_DEAD = 2;

export const DAMAGE_NO = 0;
export const DAMAGE_YES = 1;
export const DAMAGE_AIM = 2;

// edict->flags

export const FL_FLY = 1;
export const FL_SWIM = 2;
export const FL_CONVEYOR = 4;
export const FL_CLIENT = 8;
export const FL_INWATER = 16;
export const FL_MONSTER = 32;
export const FL_GODMODE = 64;
export const FL_NOTARGET = 128;
export const FL_ITEM = 256;
export const FL_ONGROUND = 512;
export const FL_PARTIALGROUND = 1024; // not all corners are valid
export const FL_WATERJUMP = 2048; // player jumping out of water
export const FL_JUMPRELEASED = 4096; // for jump debouncing

// entity effects (server.h's other four are in types.ts, from gl_model.h)

export const EF_QEX_QUADLIGHT = 16; // 2021 rerelease (Ironwail server.h)
export const EF_QEX_PENTALIGHT = 32; // 2021 rerelease
export const EF_QEX_CANDLELIGHT = 64; // 2021 rerelease

// spawn flags

export const SPAWNFLAG_NOT_EASY = 256;
export const SPAWNFLAG_NOT_MEDIUM = 512;
export const SPAWNFLAG_NOT_HARD = 1024;
export const SPAWNFLAG_NOT_DEATHMATCH = 2048;
