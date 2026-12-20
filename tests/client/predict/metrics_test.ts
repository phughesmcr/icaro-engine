// metrics.ts: the netcode metric rings and the figures netstats prints.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertJson } from "../../support/assert.ts";
import {
  clNetStats,
  clPlayermoves,
} from "../../../src/client/predict/metrics.ts";
import { fillRings, ramp } from "../../support/metric_rings.ts";

Deno.test("netstats gives count, mean, p95 and span of each ring", () => {
  fillRings([], [], []);
  const buffer = clNetStats();
  assertJson([...buffer], new Array(12).fill(0));

  // wrapped: the first 5 moves are overwritten
  const capacity = clPlayermoves.capacity;
  const moves = Array.from(
    { length: capacity + 5 },
    (_, i) => [i, i < 5 ? 1e6 : 2],
  );
  fillRings(ramp(20), [[10, 4]], moves);
  const stats = clNetStats();
  assert(stats === buffer, "no new buffer");
  assertJson([...stats], [
    ...[20, 10.5, 19, 19],
    ...[1, 4, 4, 0],
    ...[capacity, 2, 2, capacity - 1],
  ]);

  // fewer records than last time: nothing is left over from them
  fillRings(ramp(2), [], []);
  assertJson([...clNetStats().slice(0, 4)], [2, 1.5, 2, 1]);
});
