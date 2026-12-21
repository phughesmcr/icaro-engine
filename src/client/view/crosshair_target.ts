// Origin: Icaro
// Which live enemy is under or near the crosshair, from what the client knows.
// It decides nothing about what to do with one (auto_fire.ts).
//
// "Live" is the server's word: a snapshot entity carries a box (PS_BOX) only
// while it is SOLID_BBOX or SOLID_SLIDEBOX, so corpses, downed zombies and
// pickups never show up here, and a player has PF_DEAD. A dying monster stays
// solid for its first death frames: id1's frame names catch those, but not
// LibreQuake's, which are numbered.

import type { TargetRules } from "../../game-api/game_module.ts";
import {
  GAME_DEATHMATCH,
  PF_DEAD,
  PF_GIB,
  PS_BOX,
  PS_BSP,
} from "../../net/protocol/protocol_defs.ts";
import {
  angleVectors,
  M_PI,
  type Vec3Read,
  vectorCopy,
} from "../../sim/mathlib.ts";
import { type AliasHdr } from "../../sim/model/types_alias.ts";
import { mod_alias, type Model } from "../../sim/model/types.ts";
import { playerMaxs, playerMins } from "../../sim/pmove/pmove_state.ts";
import { hullLogHooks, hullRecursiveCheck } from "../../sim/hull.ts";
import { Trace } from "../../sim/trace.ts";
import {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clGetValidSequence,
} from "../predict/prediction.ts";
import { cl, clEntities } from "../session.ts";
import { EntityState } from "../../sim/entity_types.ts";

export interface CrosshairTarget {
  /** clEntities index of the live enemy, 0 for none */
  entity: number;
  /** The ray along the view goes through its box */
  under: boolean;
  /** From the eye: to the box along the view, else to its centre */
  distance: number;
  /** 0 when under, else degrees from the view to the box's centre */
  degreesOff: number;
  /**
   * 0 when under, else degrees from the view to the nearest edge of any live
   * enemy's box (180: none with a clear line), which isn't always `entity`'s
   */
  edgeDegrees: number;
  /** A teammate is on the ray, nearer than any enemy under it */
  friendly: boolean;
}

/** A target with none found, to pass to clCrosshairTarget */
export function crosshairTargetNone(): CrosshairTarget {
  return {
    entity: 0,
    under: false,
    distance: 0,
    degreesOff: 180,
    edgeDegrees: 180,
    friendly: false,
  };
}

const _forward = new Float32Array(3);
const _right = new Float32Array(3);
const _up = new Float32Array(3);
const _centre = new Float32Array(3);
const _point = new Float32Array(3);
const _edge = new Float32Array(3);
const _from = new Float32Array(3);
const _to = new Float32Array(3);
const _trace = new Trace();

// The nearest enemy under the ray, the nearest thing in its way, and the
// enemy nearest to it in angle, during one clCrosshairTarget
let _eye: Vec3Read = _from;
let _underEnt = 0;
let _underDist = 0;
let _blockDist = 0;
let _blockFriend = false;
let _nearEnt = 0;
let _nearDist = 0;
let _nearDegrees = 0;
let _edgeDegrees = 0;

/** Distance along the unit ray to the box, 0 from inside it, -1 for a miss */
function rayBox(
  eye: Vec3Read,
  dir: Vec3Read,
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
): number {
  let near = 0;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = origin[i] + mins[i] - eye[i];
    const hi = origin[i] + maxs[i] - eye[i];
    if (dir[i] === 0) {
      if (lo > 0 || hi < 0) return -1;
      continue;
    }
    const a = lo / dir[i];
    const b = hi / dir[i];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : -1;
}

/** Whether walls, or a door or other brush entity, leave a line to `to` */
function clearLine(eye: Vec3Read, to: Float32Array): boolean {
  const world = cl.worldmodel;
  if (world === null || world.hulls === null) return false;
  if (!hullClear(world, eye, to)) return false;

  const pak = clGetEntityFrame(clGetValidSequence()).packetEntities;
  for (let i = 0; i < pak.numEntities; i++) {
    // a negative skin is a water or ladder volume, which shots pass through
    if ((pak.solid[i] & PS_BSP) === 0 || pak.skin[i] < 0) continue;
    const model = cl.modelPrecache[pak.modelindex[i]];
    if (model === null || model === undefined || model.hulls === null) continue;
    const origin = clEntities[pak.number[i]].origin;
    for (let j = 0; j < 3; j++) {
      _from[j] = eye[j] - origin[j];
      _point[j] = to[j] - origin[j];
    }
    if (!hullClear(model, _from, _point)) return false;
  }
  return true;
}

function hullClear(model: Model, start: Vec3Read, end: Vec3Read): boolean {
  const hull = model.hulls[0];
  _trace.allsolid = false;
  _trace.startsolid = false;
  _trace.fraction = 1;
  vectorCopy(end, _trace.endpos);
  hullRecursiveCheck(
    hull,
    hull.firstclipnode,
    0,
    1,
    start,
    end,
    _trace,
    hullLogHooks,
  );
  return _trace.fraction === 1 && !_trace.startsolid;
}

function isDying(model: Model, frame: number): boolean {
  if (model.type !== mod_alias) return false;
  const hdr = model.cache.data as AliasHdr | null;
  const desc = hdr?.frames[frame];
  return desc !== undefined && desc.name.includes("death");
}

/**
 * The cosine of the angle from the ray to the nearest point of the segment from
 * _edge to _edge plus `size` along `axis`, both from the eye
 */
function segmentCos(axis: number, size: number): number {
  let aa = 0;
  let af = 0;
  for (let i = 0; i < 3; i++) {
    aa += _edge[i] * _edge[i];
    af += _edge[i] * _forward[i];
  }
  const ab = _edge[axis] * size;
  const bb = size * size;
  const bf = _forward[axis] * size;
  // where the angle's derivative along the segment is zero
  const divisor = bf * ab - af * bb;
  let t = divisor !== 0 ? (af * ab - bf * aa) / divisor : 0;
  t = Math.min(Math.max(t, 0), 1);
  return Math.max(
    af / Math.sqrt(aa),
    (af + bf) / Math.sqrt(aa + 2 * ab + bb),
    (af + t * bf) / Math.sqrt(aa + t * (2 * ab + t * bb)),
  );
}

/** Degrees from a ray that misses the box to its outline: over its 12 edges */
function degreesToBox(
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
): number {
  let best = -1;
  for (let axis = 0; axis < 3; axis++) {
    for (let corner = 0; corner < 4; corner++) {
      // the edge's start: the low end along `axis`, a corner of the other two
      for (let i = 0; i < 3; i++) {
        const high = i !== axis && (corner & (i === (axis + 1) % 3 ? 1 : 2));
        _edge[i] = origin[i] + (high ? maxs[i] : mins[i]) - _eye[i];
      }
      best = Math.max(best, segmentCos(axis, maxs[axis] - mins[axis]));
    }
  }
  return Math.acos(Math.min(1, best)) * 180 / M_PI;
}

/** A live enemy's box, against the ray and in angle from it */
function consider(
  entity: number,
  mins: Vec3Read,
  maxs: Vec3Read,
  onRay: number,
): void {
  const origin = clEntities[entity].origin;

  if (onRay >= 0 && (_underEnt === 0 || onRay < _underDist)) {
    for (let i = 0; i < 3; i++) _point[i] = _eye[i] + _forward[i] * onRay;
    vectorCopy(_point, _to);
    if (clearLine(_eye, _to)) {
      _underEnt = entity;
      _underDist = onRay;
    }
  }

  let dot = 0;
  let length = 0;
  for (let i = 0; i < 3; i++) {
    _centre[i] = origin[i] + (mins[i] + maxs[i]) / 2;
    const d = _centre[i] - _eye[i];
    dot += d * _forward[i];
    length += d * d;
  }
  length = Math.sqrt(length);
  const degrees = dot > 0 ?
    Math.acos(Math.min(1, dot / length)) * 180 / M_PI :
    180;
  const edge = onRay >= 0 ? 0 : degreesToBox(origin, mins, maxs);
  const nearer = degrees < _nearDegrees;
  const closer = edge < _edgeDegrees;
  if ((!nearer && !closer) || !clearLine(_eye, _centre)) return;
  if (closer) _edgeDegrees = edge;
  if (!nearer) return;
  _nearEnt = entity;
  _nearDist = length;
  _nearDegrees = degrees;
}

function block(distance: number, friend: boolean): void {
  if (distance < 0 || distance >= _blockDist) return;
  _blockDist = distance;
  _blockFriend = friend;
}

// The entity scanEntities is looking at
const _scanState = new EntityState();

/** The monsters, and anything else solid that stands in the way */
function scanEntities(rules: TargetRules): void {
  const pak = clGetEntityFrame(clGetValidSequence()).packetEntities;
  for (let i = 0; i < pak.numEntities; i++) {
    if ((pak.solid[i] & PS_BOX) === 0) continue;
    const state = pak.load(i, _scanState);
    const model = cl.modelPrecache[state.modelindex];
    if (model === null || model === undefined) continue;
    const onRay = rayBox(
      _eye,
      _forward,
      clEntities[state.number].origin,
      state.mins,
      state.maxs,
    );
    if (
      rules.monsterModels.has(model.name) && !isDying(model, state.frame)
    ) {
      consider(state.number, state.mins, state.maxs, onRay);
    } else {
      block(onRay, false);
    }
  }
}

/**
 * The other players. In deathmatch one of another pants colour is an enemy;
 * the client isn't told teamplay, so the same colour counts as a teammate.
 * An enemy drawn as something else (the ring's eyes) is left out altogether.
 */
function scanPlayers(rules: TargetRules): void {
  const local = cl.playerentity - 1;
  const team = (cl.scores[local]?.colors ?? 0) & 15;
  for (let j = 0; j < cl.maxclients; j++) {
    if (j === local) continue;
    const player = clGetPredictedPlayer(j);
    if (
      player === null || player.serverSequence !== clGetServerSequence() ||
      player.modelindex <= 0 || (player.flags & (PF_DEAD | PF_GIB)) !== 0
    ) {
      continue;
    }
    const onRay = rayBox(
      _eye,
      _forward,
      clEntities[j + 1].origin,
      playerMins,
      playerMaxs,
    );
    const enemy = cl.gametype === GAME_DEATHMATCH &&
      ((cl.scores[j]?.colors ?? 0) & 15) !== team;
    if (!enemy) {
      block(onRay, true);
    } else if (
      cl.modelPrecache[player.modelindex]?.name === rules.playerModel
    ) {
      consider(j + 1, playerMins, playerMaxs, onRay);
    }
  }
}

/**
 * Fills `out` with the live enemy under the view's ray from `eye`, the nearest
 * if more than one, else the one with a clear line nearest to it in angle.
 * `rules` is the game's word on what an enemy is. Allocates nothing.
 */
export function clCrosshairTarget(
  eye: Vec3Read,
  angles: Float32Array,
  rules: TargetRules,
  out: CrosshairTarget,
): void {
  _eye = eye;
  _underEnt = 0;
  _underDist = 0;
  _blockDist = Infinity;
  _blockFriend = false;
  _nearEnt = 0;
  _nearDist = 0;
  _nearDegrees = 180;
  _edgeDegrees = 180;

  const seq = clGetValidSequence();
  if (seq !== 0 && !clGetEntityFrame(seq).invalid) {
    angleVectors(angles, _forward, _right, _up);
    scanEntities(rules);
    scanPlayers(rules);
  }

  const under = _underEnt !== 0 && _underDist < _blockDist;
  out.under = under;
  out.entity = under ? _underEnt : _nearEnt;
  out.distance = under ? _underDist : _nearDist;
  out.degreesOff = under ? 0 : _nearDegrees;
  out.edgeDegrees = under ? 0 : _edgeDegrees;
  out.friendly = _blockFriend && (_underEnt === 0 || _blockDist < _underDist);
}
