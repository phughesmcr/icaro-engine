// Fills the netcode metric rings (src/client/predict/metrics.ts) for tests.

import {
  clPlayermoves,
  clPrederrors,
  clViewcorrections,
  type NetMetricRing,
} from "../../src/client/predict/metrics.ts";

type Sample = readonly [time: number, value: number];
type WriteRecord = (
  data: Float64Array,
  at: number,
  time: number,
  value: number,
) => void;

/** Empties the three rings, then fills each from [time, value] pairs */
export function fillRings(
  errors: readonly Sample[],
  corrections: readonly Sample[],
  moves: readonly Sample[],
): void {
  const fill = (
    ring: NetMetricRing,
    records: readonly Sample[],
    write: WriteRecord,
  ) => {
    ring.total = 0;
    for (const [time, value] of records) {
      write(ring.data, ring.next(), time, value);
    }
  };
  fill(clPrederrors, errors, (data, at, time, value) => {
    // predicted (1, 2, 3), the server's value units away along x
    data.set([0, time, 1, 2, 3, 1 + value, 2, 3], at);
  });
  fill(clViewcorrections, corrections, (data, at, time, value) => {
    data.set([time, value, 1000], at); // the replay's figure isn't summed
  });
  fill(clPlayermoves, moves, (data, at, time, value) => {
    data.set([1, 0, time, 1, value], at);
  });
}

/** The pairs [i, i] for i from 1 to count, newest first */
export function ramp(count: number): Sample[] {
  return Array.from({ length: count }, (_, i) => [count - i, count - i]);
}
