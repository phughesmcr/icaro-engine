// Origin: Icaro
// Netcode metric rings and the figures netstats prints (Icaro, no reference)

import { keyState } from "../../console/keys/key_state.ts";
import { key_console, key_menu } from "../../platform/key_codes.ts";

/**
 * A history of fixed-size records that never allocates. Record i (counting
 * from 0 since startup) starts at (i % capacity) * stride in data, and the
 * oldest still held is max(0, total - capacity).
 */
export class NetMetricRing {
  declare readonly capacity: number;
  declare readonly stride: number;
  declare readonly data: Float64Array;
  declare total: number;

  constructor(capacity: number, stride: number) {
    this.capacity = capacity;
    this.stride = stride;
    this.data = new Float64Array(capacity * stride);
    this.total = 0;
  }

  /** Counts a new record and returns the offset in data to write it at */
  next(): number {
    return (this.total++ % this.capacity) * this.stride;
  }
}

// Netcode metrics (Icaro, no reference), read by apps/headless/dev/netplay.ts and
// summed up by netstats. Only the view player's and the others' svc_playerinfo feed them, so protocols
// without it record nothing. They are kept across clResetPrediction, so a
// script can read them after a level change or a disconnect.

/**
 * Per acknowledged move: [command sequence, realtime, predicted origin x y z,
 * server origin x y z]
 */
export const clPrederrors = new NetMetricRing(1024, 8);

/**
 * Per snapshot, for each other player also seen in an earlier one: [player
 * number, server sequence, realtime, server sequences since the earlier one,
 * distance between the server origins]
 */
export const clPlayermoves = new NetMetricRing(4096, 5);

/**
 * Per predicted frame: [realtime, how far corrections moved the drawn view,
 * beyond the player's own movement, and how far this frame's replay moved
 * what the last view showed, before smoothing]
 */
export const clViewcorrections = new NetMetricRing(1024, 3);

// netstats (Icaro, no reference): the rings' figures in a build without
// apps/headless/dev/. The rings go on filling behind the console and the menu (the
// view's holds 17 s at 60 fps), so the figures are also taken just before the
// first record written there.

/** Per metric in clNetStats: count, mean, p95, seconds the records span */
export const NETSTATS_STRIDE = 4;
export const NETSTATS_NAMES = [
  "pred error",
  "view corr",
  "remote step",
] as const;
const _netstatsSorted = new Float64Array(clPlayermoves.capacity);
const _netstatsLive = new Float64Array(
  NETSTATS_NAMES.length * NETSTATS_STRIDE,
);
export const _netstatsHeld = new Float64Array(_netstatsLive.length);
let _netstatsHasHeld = false;
/** No record has been written with the console or the menu up */
let _netstatsPlaying = false;

function clNetStatsMenuUp(): boolean {
  return keyState.keyDest === key_console ||
    keyState.keyDest === key_menu;
}

/**
 * One ring's figures into out at at. valueAt is the record's field to sum up,
 * or -1 for the distance from the predicted origin to the server's.
 */
function clNetStat(
  out: Float64Array,
  at: number,
  ring: NetMetricRing,
  timeAt: number,
  valueAt: number,
) {
  const data = ring.data;
  const count = Math.min(ring.total, ring.capacity);
  let sum = 0;
  let oldest = Infinity;
  let newest = -Infinity;
  for (let i = 0; i < count; i++) {
    const r = i * ring.stride;
    const value = valueAt >= 0 ? data[r + valueAt] : Math.hypot(
      data[r + 5] - data[r + 2],
      data[r + 6] - data[r + 3],
      data[r + 7] - data[r + 4],
    );
    _netstatsSorted[i] = value;
    sum += value;
    oldest = Math.min(oldest, data[r + timeAt]);
    newest = Math.max(newest, data[r + timeAt]);
  }

  // unused slots sort to the end
  _netstatsSorted.fill(Infinity, count);
  _netstatsSorted.sort();

  out[at] = count;
  out[at + 1] = count > 0 ? sum / count : 0;
  // nearest rank, as tools/netplay's summaries
  out[at + 2] = count > 0 ? _netstatsSorted[Math.ceil(0.95 * count) - 1] : 0;
  out[at + 3] = count > 0 ? newest - oldest : 0;
}

function clSumNetStats(out: Float64Array) {
  clNetStat(out, 0, clPrederrors, 1, -1);
  clNetStat(out, NETSTATS_STRIDE, clViewcorrections, 0, 1);
  clNetStat(out, 2 * NETSTATS_STRIDE, clPlayermoves, 2, 4);
}

/** Called before each record is written */
export function clWatchNetStats() {
  if (!clNetStatsMenuUp()) {
    _netstatsPlaying = true;
  } else if (_netstatsPlaying) {
    _netstatsPlaying = false;
    _netstatsHasHeld = true;
    clSumNetStats(_netstatsHeld);
  }
}

/**
 * What netstats prints, for prediction error, drawn-view correction and
 * remote-player step in turn: count, mean, p95 and seconds spanned. With the
 * console or the menu up, as they were when it opened. The array is reused.
 */
export function clNetStats(): Float64Array {
  if (clNetStatsMenuUp() && !_netstatsPlaying && _netstatsHasHeld) {
    return _netstatsHeld;
  }

  clSumNetStats(_netstatsLive);
  return _netstatsLive;
}
