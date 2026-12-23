// Origin: Icaro
/**
 * The render time of other players and packet entities, against a server
 * that sends `PROTOCOL_ICARO` snapshots. Ironwail's `CL_LerpPoint` draws
 * between the last two messages by `cl.time`, which it pulls back to one of
 * them whenever a snapshot is late or two arrive in one frame; at 60 Hz that
 * is most of the jitter there is. Here the client keeps the last
 * `LERP_SNAPSHOTS` snapshots' times and players, estimates the server's clock
 * from when snapshots arrive, and draws at one render time, `cl_interp_ratio`
 * snapshot intervals behind it, between the two snapshots that bracket it.
 * The render time moves on with the frame and is steered to that target by at
 * most `LERP_SLEW` of the frame's length, so it never jumps unless the clock
 * is lost. It never passes the newest snapshot.
 *
 * Lag compensation rewinds other players to this time, `clLerpTime()`: a
 * time on the server's clock (`svc_time`), the same for every entity drawn
 * in the frame. The server sends other players at each tick's time
 * (`client_move.ts` `svPlayerTickOrigin`), so it can find them there.
 *
 * `cl.time` and `clLerpPoint` are left as they are: dlights, animation,
 * demos, the NetQuake protocols and a client in step with its server still
 * use them.
 *
 * @module
 */

import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { MAX_SERVER_CLIENTS } from "../sim/limits.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import { CL_INTERP_RATIO_MAX } from "../net/protocol/protocol_defs.ts";

/** Snapshots kept: a power of two, 0.5 s at 60 Hz */
const LERP_SNAPSHOTS = 32;
const LERP_MASK = LERP_SNAPSHOTS - 1;
/** Player slots kept per snapshot: prediction.ts's MAX_CLIENTS */
export const LERP_PLAYERS = MAX_SERVER_CLIENTS;
/**
 * How far the render time may be steered from the frame's length, as a share
 * of it: 10 % is not seen
 */
const LERP_SLEW = 0.1;
/** A clock further out than this, in seconds, is set again */
const LERP_RESET = 0.25;
/** A gap between snapshots longer than this doesn't count as an interval */
const LERP_MAX_INTERVAL = 0.25;

/** Snapshot intervals the render time is behind the server's clock */
export const cl_interp_ratio = new Cvar("cl_interp_ratio", "1.5");

/** Not drawn at this snapshot */
export const LERP_ABSENT = 0;
/** Drawn, and lerped from the snapshot before */
export const LERP_PRESENT = 1;
/** Drawn, but not lerped into: it came into view or teleported */
export const LERP_SNAPPED = 2;

// The ring, by server sequence. A slot is a snapshot once its time is set
const _seq = new Int32Array(LERP_SNAPSHOTS).fill(-1);
const _time = new Float64Array(LERP_SNAPSHOTS);
const _ready = new Uint8Array(LERP_SNAPSHOTS);
const _playerMask = new Uint8Array(LERP_SNAPSHOTS * LERP_PLAYERS);
// origin then angles, per player per slot
const _playerState = new Float32Array(LERP_SNAPSHOTS * LERP_PLAYERS * 6);

let _newestSeq = -1;
let _newestTime = 0;
/** Mean seconds between snapshots */
let _interval = 0;
/** The server's clock less hostTiming.realtime, when set */
let _offset = 0;
let _clockSet = false;
/** The render time, unclamped, and whether it is running */
let _render = 0;
let _renderSet = false;

/** This frame's: the time drawn at, and the snapshots each side of it */
let _lerpTime = 0;
let _fromSeq = -1;
let _toSeq = -1;
let _frac = 1;

/** Forgets every snapshot and the clock (a new level, a new server) */
export function clLerpReset(): void {
  _seq.fill(-1);
  _ready.fill(0);
  _newestSeq = -1;
  _newestTime = 0;
  _interval = 0;
  _clockSet = false;
  _renderSet = false;
  _fromSeq = -1;
  _toSeq = -1;
  _frac = 1;
}

function claim(seq: number): number {
  const slot = seq & LERP_MASK;
  if (_seq[slot] !== seq) {
    _seq[slot] = seq;
    _ready[slot] = 0;
    _playerMask.fill(
      LERP_ABSENT,
      slot * LERP_PLAYERS,
      (slot + 1) * LERP_PLAYERS,
    );
  }
  return slot;
}

/**
 * Keeps a player's origin and angles in snapshot seq (svc_playerinfo, which
 * comes before the snapshot's packet entities)
 */
export function clLerpRecordPlayer(
  seq: number,
  playernum: number,
  origin: Vec3Read,
  angles: Vec3Read,
  snapped: boolean,
): void {
  if (playernum < 0 || playernum >= LERP_PLAYERS) return;
  const slot = claim(seq);
  const i = slot * LERP_PLAYERS + playernum;
  _playerMask[i] = snapped ? LERP_SNAPPED : LERP_PRESENT;
  const o = i * 6;
  _playerState[o] = origin[0];
  _playerState[o + 1] = origin[1];
  _playerState[o + 2] = origin[2];
  _playerState[o + 3] = angles[0];
  _playerState[o + 4] = angles[1];
  _playerState[o + 5] = angles[2];
}

/**
 * Snapshot seq, of server time `time`, has been parsed (its packet entities):
 * it can be drawn, and it says where the server's clock is
 */
export function clLerpAddSnapshot(seq: number, time: number): void {
  if (_newestSeq >= 0 && time < _newestTime - LERP_RESET) {
    clLerpReset(); // the server's clock went back: a new level
  }
  const slot = claim(seq);
  _time[slot] = time;
  _ready[slot] = 1;

  if (_newestSeq >= 0 && time <= _newestTime) return; // late, or a repeat
  if (_newestSeq >= 0) {
    const gap = time - _newestTime;
    if (gap < LERP_MAX_INTERVAL) {
      _interval = _interval === 0 ? gap : _interval + (gap - _interval) * 0.05;
    }
  }
  _newestSeq = seq;
  _newestTime = time;

  // A snapshot that arrives early says more about the clock than one held
  // up on the way, so the estimate rises faster than it falls
  const sample = time - hostTiming.realtime;
  if (_clockSet === false || Math.abs(sample - _offset) > LERP_RESET) {
    _offset = sample;
    _clockSet = true;
    _renderSet = false;
  } else {
    _offset += (sample - _offset) * (sample > _offset ? 0.1 : 0.02);
  }
}

function usable(seq: number): boolean {
  const slot = seq & LERP_MASK;
  return _seq[slot] === seq && _ready[slot] === 1;
}

/**
 * Moves the render time on by this frame and finds the snapshots each side
 * of it. False, with clLerpFromSequence -1, if not enabled (demos, a listen
 * host, cl_nolerp), there is no clock to draw by or cl_interp_ratio is 0:
 * clLerpPoint's lerp is used instead.
 */
export function clLerpUpdate(enabled: boolean): boolean {
  if (
    enabled === false || _clockSet === false || cl_interp_ratio.value <= 0
  ) {
    _fromSeq = -1;
    return false;
  }
  // capped: the server rewinds shots no further back (antilag.ts)
  const ratio = cl_interp_ratio.value < CL_INTERP_RATIO_MAX ?
    cl_interp_ratio.value :
    CL_INTERP_RATIO_MAX;
  const target = hostTiming.realtime + _offset - ratio * _interval;
  if (_renderSet === false || Math.abs(target - _render) > LERP_RESET) {
    _render = target;
    _renderSet = true;
  } else {
    const dt = hostTiming.hostFrametime;
    _render += dt;
    const step = dt * LERP_SLEW;
    const error = target - _render;
    _render += error > step ? step : error < -step ? -step : error;
  }
  const time = _render < _newestTime ? _render : _newestTime;
  _lerpTime = time;

  // the newest snapshot at or before the render time, and the one after it
  let to = _newestSeq;
  let from = to;
  for (let n = 1; n < LERP_SNAPSHOTS; n++) {
    const seq = _newestSeq - n;
    if (seq < 0) break;
    if (usable(seq) === false) continue;
    if (_time[from & LERP_MASK] <= time) break;
    to = from;
    from = seq;
  }
  const t0 = _time[from & LERP_MASK];
  const t1 = _time[to & LERP_MASK];
  _fromSeq = from;
  _toSeq = to;
  if (from === to || t1 <= t0) {
    _frac = 1;
  } else {
    const f = (time - t0) / (t1 - t0);
    _frac = f < 0 ? 0 : f > 1 ? 1 : f;
  }
  return true;
}

/** The server time this frame draws other players and entities at */
export function clLerpTime(): number {
  return _lerpTime;
}

/** The snapshot before the render time (clLerpUpdate), or -1 */
export function clLerpFromSequence(): number {
  return _fromSeq;
}

/** The snapshot after it, or the same one */
export function clLerpToSequence(): number {
  return _toSeq;
}

/** How far the render time is from the one snapshot to the other */
export function clLerpFrac(): number {
  return _frac;
}

/**
 * A player's origin and angles at the render time, lerped as Ironwail's
 * CL_RelinkEntities does: not into a snapshot it came into view or
 * teleported in, nor over 100 units on an axis. False if it isn't in the
 * snapshot after the render time.
 */
export function clLerpPlayer(
  playernum: number,
  origin: Float32Array,
  angles: Float32Array,
): boolean {
  if (_fromSeq < 0 || playernum < 0 || playernum >= LERP_PLAYERS) {
    return false;
  }
  const to = (_toSeq & LERP_MASK) * LERP_PLAYERS + playernum;
  const toMask = _playerMask[to];
  if (toMask === LERP_ABSENT) return false;
  const from = (_fromSeq & LERP_MASK) * LERP_PLAYERS + playernum;
  let f = _frac;
  if (
    _fromSeq === _toSeq || toMask === LERP_SNAPPED ||
    _playerMask[from] === LERP_ABSENT
  ) {
    f = 1;
  }
  const a = from * 6;
  const b = to * 6;
  for (let i = 0; i < 3; i++) {
    const d = _playerState[b + i] - _playerState[a + i];
    if (d > 100 || d < -100) f = 1;
  }
  for (let i = 0; i < 3; i++) {
    origin[i] = _playerState[a + i] +
      f * (_playerState[b + i] - _playerState[a + i]);
    let d = _playerState[b + 3 + i] - _playerState[a + 3 + i];
    if (d > 180) d -= 360;
    else if (d < -180) d += 360;
    angles[i] = _playerState[a + 3 + i] + f * d;
  }
  return true;
}

export function clLerpInit(): void {
  cvarRegisterVariable(cl_interp_ratio);
}
