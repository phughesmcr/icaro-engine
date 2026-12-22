// Origin: Icaro
// Not in C: revision 21's record of what a snapshot held of its players
// (svc_playerinfo) and the quake profile's client data, which both ends keep for each snapshot so that a later
// one can be a delta from it (docs/wiki/net.md, "Snapshot deltas"). The
// values are the wire's, as the reader turns them back into numbers, so
// that the two ends compare the same thing.

import {
  ENTALPHA_DEFAULT,
  ENTSCALE_DEFAULT,
  MAX_SERVER_CLIENTS,
} from "../../sim/limits.ts";
import { DEFAULT_VIEWHEIGHT } from "./protocol_defs.ts";
import { playerMaxs, playerMins } from "../../sim/pmove/pmove_state.ts";

// A player's delta fields, in svc_playerinfo's order
export const PS_ORIGIN = 0; // three float32s, in the Float32Array view
export const PS_FRAME = 3; // unsigned short
export const PS_ANGLES = 4; // three angle16s, as signed shorts
export const PS_FORWARD = 7; // signed short
export const PS_SIDE = 8;
export const PS_UP = 9;
export const PS_BUTTONS = 10; // byte
export const PS_IMPULSE = 11; // byte
export const PS_VELOCITY = 12; // three signed shorts
export const PS_WEAPONFRAME = 15; // unsigned short
export const PS_EFFECTS = 16; // long
export const PS_MODEL = 17; // unsigned short
export const PS_SKIN = 18; // byte
export const PS_ALPHA = 19; // byte
export const PS_SCALE = 20; // byte
export const PS_LERPFINISH = 21; // unsigned short
export const PS_TRAILEFFECT = 22; // unsigned short
export const PS_EMITEFFECT = 23; // unsigned short
export const PS_COLORMOD = 24; // packed r, g, b bytes (colormodEncode), 0 for none
export const PS_MINS = 25; // three float32s: the player's box
export const PS_MAXS = 28; // three float32s
/** The fields of one player's state */
export const PS_FIELDS = 31;

/**
 * The players of one snapshot: each slot's fields at slot * PS_FIELDS, and
 * which slots the snapshot had. A slot it didn't have is gone, and its delta
 * in a later snapshot is from the default state.
 */
export class SnapshotPlayers {
  declare readonly ints: Int32Array;
  declare readonly floats: Float32Array;
  /** Bit j: slot j is in the snapshot */
  declare present: number;

  constructor() {
    this.ints = new Int32Array(MAX_SERVER_CLIENTS * PS_FIELDS);
    this.floats = new Float32Array(this.ints.buffer);
    this.present = 0;
  }
}

/** Fills slot 0 of `to` with the state a player who wasn't in the base has */
export function psSetDefault(to: SnapshotPlayers, model: number): void {
  to.ints.fill(0, 0, PS_FIELDS);
  to.ints[PS_MODEL] = model;
  to.ints[PS_ALPHA] = ENTALPHA_DEFAULT;
  to.ints[PS_SCALE] = ENTSCALE_DEFAULT;
  for (let i = 0; i < 3; i++) {
    to.floats[PS_MINS + i] = playerMins[i];
    to.floats[PS_MAXS + i] = playerMaxs[i];
  }
}

// The quake profile's client data fields, as the wire carries them
// (GameModule.clientdataFields): the state svc_clientdata's deltas are from
export const CD_VIEWHEIGHT = 0; // char
export const CD_IDEALPITCH = 1; // char
export const CD_PUNCH = 2; // three chars
export const CD_VELOCITY = 5; // three chars of velocity / 16
export const CD_HEALTH = 8; // signed short
export const CD_ITEMS = 9; // long
export const CD_WEAPONFRAME = 10; // unsigned short
export const CD_ARMOR = 11; // unsigned short
export const CD_WEAPON = 12; // unsigned short, the weapon model
export const CD_AMMO = 13; // unsigned short
export const CD_SHELLS = 14; // four unsigned shorts, shells to cells
export const CD_ACTIVEWEAPON = 18; // long, the weapon whole
export const CD_WEAPONALPHA = 19; // byte
/** The quake profile's client data fields */
export const QUAKE_CLIENTDATA_FIELDS = 20;

/** Fills `to` with the quake profile's default client data */
export function cdSetDefault(to: Int32Array): void {
  to.fill(0);
  to[CD_VIEWHEIGHT] = DEFAULT_VIEWHEIGHT;
  to[CD_WEAPONALPHA] = ENTALPHA_DEFAULT;
}

/** A value as a signed char reads it back */
export function wireChar(v: number): number {
  return (v << 24) >> 24;
}

/** A value as a signed short reads it back */
export function wireShort(v: number): number {
  return (v << 16) >> 16;
}
