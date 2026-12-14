// Origin: Icaro
/**
 * Hitscan lag compensation. A PROTOCOL_ICARO revision 6 move carries the
 * time its frame drew other players at (lerp.ts `clLerpTime`, on the
 * server's clock). While the move runs (player.ts `svRunCmd`), a
 * `traceline` or `aim` that ignores the player who sent it finds the other
 * players where that frame drew them, from a history of where the server
 * sent them each tick, so a shot that was on target on screen hits.
 *
 * Only those traces are rewound: movement, missiles and every other trace
 * see the players where they are. Each player keeps its current solid and
 * size, so one dead now isn't hit. The rewind is at most `SV_ANTILAG_MAX`
 * back, never past the newest tick sent, and none for a move with no time
 * (a listen host's own player, `cl_nolerp`, moves the server fills in).
 *
 * FTEQW and MVDSV call theirs `sv_antilag`; FTEQW's 2 rewinds every trace
 * the player's QuakeC makes, as this does, so Quake's own progs.dat need no
 * change.
 *
 * @module
 */

import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { MAX_SERVER_CLIENTS } from "../sim/engine_defs.ts";
import {
  CL_INTERP_RATIO_MAX,
  PE_UPDATE_BACKUP,
  PE_UPDATE_MASK,
} from "../net/protocol/protocol_defs.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import type { Edict } from "../vm/progs.ts";
import { type Client, sv, svs } from "../host/server_defs.ts";
import { svMoveInto, svMoveLaggedInto } from "./world.ts";
import { MOVE_NOMONSTERS, type Trace } from "../sim/trace.ts";

/** 0 turns lag compensation off */
export const sv_antilag = new Cvar("sv_antilag", "1");

/** A move's view time when it has none: nothing is rewound */
export const ANTILAG_NONE = -1;

/** The furthest back a shot is taken, in seconds */
export const SV_ANTILAG_MAX = 0.5;

/**
 * Seconds a move's view time may be behind the window its acknowledged
 * snapshot allows (svAntilagClampViewtime): the client steers its render
 * time towards the target by at most a tenth of each frame, and the
 * acknowledgement the server has is the one before the move's packet's.
 */
const ANTILAG_SLACK = 0.1;

/** Snapshots whose send times give the interval between them */
const ANTILAG_INTERVAL_FRAMES = 8;

/** Ticks kept: a power of two, 1 s at 60 Hz */
const ANTILAG_TICKS = 64;
const ANTILAG_MASK = ANTILAG_TICKS - 1;

// The history, by tick count: each tick's time, and each player's origin as
// sent then, if it was
const _tickTime = new Float64Array(ANTILAG_TICKS);
const _present = new Uint8Array(ANTILAG_TICKS * MAX_SERVER_CLIENTS);
const _origin = new Float32Array(ANTILAG_TICKS * MAX_SERVER_CLIENTS * 3);
/** The newest tick recorded, counting from 0, and how many are kept */
let _newest = -1;
let _count = 0;

// The move being run
let _shooter: Edict | null = null;
let _time = 0;
let _prepared = false;
let _players = 0;
/** Each player's origin at _time, by player number less one */
const _lagged: Float32Array[] = [];
for (let i = 0; i < MAX_SERVER_CLIENTS; i++) _lagged.push(new Float32Array(3));

export function svAntilagInit(): void {
  cvarRegisterVariable(sv_antilag);
}

/** Forgets the history (a new level: sv.time starts again) */
export function svAntilagClear(): void {
  _newest = -1;
  _count = 0;
  _shooter = null;
}

/**
 * Starts recording the tick at time, which the snapshots about to be sent
 * carry (svc_time). A time before the last one's starts the history again.
 */
export function svAntilagRecordTick(time: number): void {
  if (_count > 0) {
    const last = _tickTime[_newest & ANTILAG_MASK];
    if (time < last) svAntilagClear();
    else if (time === last) _newest--; // the same tick again: record it anew
  }
  _newest++;
  if (_count < ANTILAG_TICKS) _count++;
  const slot = _newest & ANTILAG_MASK;
  _tickTime[slot] = time;
  _present.fill(0, slot * MAX_SERVER_CLIENTS, (slot + 1) * MAX_SERVER_CLIENTS);
}

/**
 * Records where player n (from 0) was sent this tick (sv_main.ts
 * svWritePlayersToClient's origin for other players)
 */
export function svAntilagRecordPlayer(n: number, origin: Vec3Read): void {
  if (_count === 0 || n < 0 || n >= MAX_SERVER_CLIENTS) return;
  const i = (_newest & ANTILAG_MASK) * MAX_SERVER_CLIENTS + n;
  _present[i] = 1;
  _origin[i * 3] = origin[0];
  _origin[i * 3 + 1] = origin[1];
  _origin[i * 3 + 2] = origin[2];
}

/**
 * Records the newest snapshot client says it has (its clc_delta), for
 * svAntilagClampViewtime: when it was sent, and the mean interval between the
 * snapshots sent before it. A sequence too old to look up keeps the last one.
 */
export function svAntilagNoteAck(client: Client, sequence: number): void {
  const age = ((client.outgoingSequence & 255) - (sequence & 255)) & 255;
  if (age === 0 || age + ANTILAG_INTERVAL_FRAMES >= PE_UPDATE_BACKUP - 1) {
    return;
  }
  const sent = client.frames[sequence & PE_UPDATE_MASK].senttime;
  const before = client.frames[
    (sequence - ANTILAG_INTERVAL_FRAMES) & PE_UPDATE_MASK
  ].senttime;
  const interval = (sent - before) / ANTILAG_INTERVAL_FRAMES;
  client.antilagAckTime = sent;
  client.antilagInterval = interval > 0 ? interval : 0;
}

/**
 * The view time a move's shots are rewound to: viewtime, but not further
 * back than the client draws other players behind the newest snapshot it
 * has acknowledged (CL_INTERP_RATIO_MAX intervals and one more, and
 * ANTILAG_SLACK). A client can't pick an older moment within SV_ANTILAG_MAX
 * to shoot a player where it was then. Without an acknowledgement, or
 * without a view time, it is viewtime.
 *
 * Not in FTEQW or MVDSV: MVDSV takes the acknowledged frame's time, plus a
 * step, as the view time and doesn't read one from the client.
 */
export function svAntilagClampViewtime(
  client: Client,
  viewtime: number,
): number {
  if (!(viewtime >= 0) || client.antilagAckTime < 0) return viewtime;
  const earliest = client.antilagAckTime -
    (CL_INTERP_RATIO_MAX + 1) * client.antilagInterval - ANTILAG_SLACK;
  return viewtime < earliest ? earliest : viewtime;
}

/**
 * Rewinds traces that ignore ent to viewtime until svAntilagEnd. A
 * viewtime that isn't a time (ANTILAG_NONE, NaN) rewinds nothing.
 */
export function svAntilagBegin(ent: Edict, viewtime: number): void {
  _shooter = null;
  if (sv_antilag.value === 0 || !(viewtime >= 0) || _count === 0) return;
  _shooter = ent;
  _time = viewtime;
  _prepared = false;
}

export function svAntilagEnd(): void {
  _shooter = null;
}

/** Whether traces that ignore ent are rewound now */
export function svAntilagActive(ent: Edict | null): boolean {
  return _shooter !== null && ent === _shooter;
}

/**
 * Works out each player's origin at the view time, lerped between the ticks
 * either side as lerp.ts clLerpPlayer does: not over 100 units on an
 * axis, and where it is now if it wasn't sent at the tick after.
 */
function svAntilagPrepare(): void {
  let time = _time;
  const newestTime = _tickTime[_newest & ANTILAG_MASK];
  if (time > newestTime) time = newestTime;
  if (time < sv.time - SV_ANTILAG_MAX) time = sv.time - SV_ANTILAG_MAX;

  // the newest tick at or before the time, and the one after it
  let to = _newest;
  let from = to;
  for (let k = 1; k < _count; k++) {
    if (_tickTime[from & ANTILAG_MASK] <= time) break;
    to = from;
    from = _newest - k;
  }
  const t0 = _tickTime[from & ANTILAG_MASK];
  const t1 = _tickTime[to & ANTILAG_MASK];
  let frac = 1;
  if (from !== to && t1 > t0) {
    const f = (time - t0) / (t1 - t0);
    frac = f < 0 ? 0 : f > 1 ? 1 : f;
  }

  const players = svs.maxclients < MAX_SERVER_CLIENTS ?
    svs.maxclients :
    MAX_SERVER_CLIENTS;
  const edicts = sv.edicts!;
  const a0 = (from & ANTILAG_MASK) * MAX_SERVER_CLIENTS;
  const b0 = (to & ANTILAG_MASK) * MAX_SERVER_CLIENTS;
  for (let n = 0; n < players; n++) {
    const out = _lagged[n];
    const ent = edicts[n + 1];
    if (_present[b0 + n] === 0) {
      if (ent !== undefined) {
        out[0] = ent.v.origin[0];
        out[1] = ent.v.origin[1];
        out[2] = ent.v.origin[2];
      }
      continue;
    }
    const a = (a0 + n) * 3;
    const b = (b0 + n) * 3;
    let f = _present[a0 + n] === 0 ? 1 : frac;
    for (let i = 0; i < 3; i++) {
      const d = _origin[b + i] - _origin[a + i];
      if (d > 100 || d < -100) f = 1;
    }
    for (let i = 0; i < 3; i++) {
      out[i] = _origin[a + i] + f * (_origin[b + i] - _origin[a + i]);
    }
  }
  _players = players;
  _prepared = true;
}

/**
 * svMoveInto, with the other players where the shooter saw them when
 * passedict is the shooter and the trace hits monsters (svAntilagBegin)
 */
export function svAntilagMoveInto(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
): Trace {
  if (
    _shooter === null || passedict !== _shooter || type === MOVE_NOMONSTERS
  ) {
    return svMoveInto(sv.world, start, mins, maxs, end, type, passedict, trace);
  }
  if (_prepared === false) svAntilagPrepare();
  return svMoveLaggedInto(
    sv.world,
    start,
    mins,
    maxs,
    end,
    type,
    passedict,
    trace,
    _lagged,
    _players,
  );
}

/**
 * Where ent is for a trace that ignores passedict: rewound if it is a player
 * and svAntilagMoveInto would rewind that trace, else its origin
 */
export function svAntilagOrigin(
  ent: Edict,
  passedict: Edict | null,
): Vec3Read {
  if (_shooter === null || passedict !== _shooter) return ent.v.origin;
  const n = ent.index;
  if (n < 1 || n > MAX_SERVER_CLIENTS || n > svs.maxclients) {
    return ent.v.origin;
  }
  if (_prepared === false) svAntilagPrepare();
  return _lagged[n - 1];
}
