// Origin: WinQuake/world.h
// The result of a move through the world, which the server's and the CSQC
// world queries fill, and the move types they take.

import type { Edict } from "../vm/edict_mem.ts";

/** @see WinQuake/world.h plane_t */
export class Plane {
  declare normal: Float32Array;
  declare dist: number;

  constructor() {
    this.normal = new Float32Array(3);
    this.dist = 0;
  }
}

/** @see WinQuake/world.h trace_t */
export class Trace {
  declare allsolid: boolean;
  declare startsolid: boolean;
  declare inopen: boolean;
  declare inwater: boolean;
  declare fraction: number;
  declare endpos: Float32Array;
  declare plane: Plane;
  declare ent: Edict | null;

  constructor() {
    this.allsolid = false; // if true, plane is not valid
    this.startsolid = false; // if true, the initial point was in a solid area
    this.inopen = false;
    this.inwater = false;
    this.fraction = 1.0; // time completed, 1.0 = didn't hit anything
    this.endpos = new Float32Array(3); // final position
    this.plane = new Plane(); // surface normal at impact
    this.ent = null; // entity the surface is on
  }
}

// Move types for svMoveInto
export const MOVE_NORMAL = 0;
export const MOVE_NOMONSTERS = 1;
export const MOVE_MISSILE = 2;
