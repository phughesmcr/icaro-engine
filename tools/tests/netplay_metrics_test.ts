// The netplay harness's own sums (tools/netplay/metrics.ts): the input probe
// and how far other players move on screen per frame.
import {
  drawn_steps,
  netplay_input_probe,
  netplay_median,
  type netplay_run_client_t,
  type netplay_sample_t,
  netplay_stable,
  snapshot_gaps,
} from "../netplay/metrics.ts";
import { assert, assertEqual } from "../../tests/support/assert.ts";

Deno.test("the input probe cycles impulse, tap, impulse, hold and counts what took effect", () => {
  const probe = netplay_input_probe({ every: 1 }, 4);
  const frame = (time: number, weapon: number, z: number) =>
    probe.frame(time, weapon, z);

  assertEqual(frame(0, 1, 0).join(), "impulse 1", "shotgun out: ask the axe");
  frame(0.5, 0, 0); // the axe: protocol 15 sends 0 for it
  assertEqual(frame(1, 0, 0).join(), "+jump 32,-jump 32", "a tap");
  frame(1.5, 0, 20); // rose
  assertEqual(frame(2, 0, 0).join(), "impulse 2", "axe out: ask the shotgun");
  // this one is lost: the weapon never changes
  assertEqual(frame(3, 0, 0).join(), "+jump 32", "a held jump");
  assertEqual(frame(3.2, 0, 4).join(), "-jump 32", "released after 100 ms");
  frame(3.5, 0, 9);
  assertEqual(frame(4, 0, 0).length, 0, "no time left for another");

  const { impulse, tap, hold, effects } = probe.result();
  assertEqual(impulse.sent + "/" + impulse.arrived, "2/1", "impulses");
  assertEqual(tap.sent + "/" + tap.arrived, "1/1", "taps");
  assertEqual(hold.sent + "/" + hold.arrived, "1/1", "holds");
  assertEqual(effects.join(), "0.5,0.5,-1,0.5", "time to effect");
});

/** A player at 320 units/s, snapshots every 50 ms, seen by 100 frames/s */
function samples(drawn_at_snapshot: boolean): netplay_sample_t[] {
  return Array.from({ length: 100 }, (_, frame) => {
    const time = frame / 100;
    const shot = Math.floor(frame / 5) * 0.05;
    return {
      frame,
      time,
      serverTime: 10 + shot,
      drawn: [320 * (drawn_at_snapshot ? shot : time), 0, 0],
      server: [320 * shot, 0, 0],
      speed: 320,
    };
  });
}

Deno.test("a player drawn on its snapshots steps, and one frame behind them is even", () => {
  const { extrapolated, interpolated } = drawn_steps([samples(true)], 0.05);
  assertEqual(extrapolated.count, 99);
  assert(Math.abs(extrapolated.ideal - 3.2) < 1e-6, "ideal per frame");
  assert(Math.abs(extrapolated.p95 - 16) < 1e-6, "a whole snapshot at once");
  assert(extrapolated.stalled > 0.7, "still between snapshots");
  assert(
    interpolated.p95 < 3.3,
    "interpolated p95 " + interpolated.p95,
  );
  assert(interpolated.stalled < 0.1, "stalled " + interpolated.stalled);
});

Deno.test("slow players and teleports are not counted", () => {
  const still = samples(false).map((s) => ({ ...s, speed: 50 }));
  assertEqual(drawn_steps([still], 0.05).extrapolated.count, 0);
  const jumped = samples(false).slice(0, 2);
  jumped[1] = { ...jumped[1], server: [500, 0, 0] };
  assertEqual(drawn_steps([jumped], 0.05).extrapolated.count, 0);
});

Deno.test("the longest snapshot gap counts the window's ends", () => {
  const inside = snapshot_gaps([0.05, 0.1, 0.35, 0.4], 0.45);
  assertEqual(inside.count, 4, "snapshots");
  assertEqual(inside.maxGapMs, 250, "between two snapshots");
  assertEqual(snapshot_gaps([0.05, 0.1], 1).maxGapMs, 900, "at the end");
  assertEqual(snapshot_gaps([], 2).maxGapMs, 2000, "none at all");
});

const client = (
  name: string,
  mean: number,
  extra: Partial<netplay_run_client_t["predictionError"]> = {},
): netplay_run_client_t => ({
  name,
  health: 100,
  predictionError: {
    count: 100,
    mean,
    p50: mean / 2,
    p95: mean * 2,
    max: mean * 10,
    dropped: 0,
    ...extra,
  },
});

Deno.test("netplay_stable takes the median of per-run figures, so one bad run doesn't move it", () => {
  const runs = [0.2, 0.25, 0.3, 14, 0.22].map((m) => [client("a", m)]);
  const [a] = netplay_stable(runs);
  assertEqual(a.runs, 5, "runs counted");
  assertEqual(a.mean.median, 0.25, "median");
  assertEqual(a.mean.min, 0.2, "min");
  assertEqual(a.mean.max, 14, "max");
  assertEqual(a.p95.median, 0.5, "p95 median");
});

Deno.test("netplay_stable skips runs where a client died, had no acks or lost records, per slot", () => {
  const runs = [
    [client("a", 1), client("b", 5)],
    [client("a", 3, { dropped: 2 }), client("b", 7)],
    [client("a", 2), client("b", 9, { count: 0 })],
    [{ ...client("a", 99), health: 0 }, client("b", 6)],
  ];
  const [a, b] = netplay_stable(runs);
  assertEqual(
    a.runs + "/" + a.mean.median,
    "2/1.5",
    "a: runs 0 and 2 (died or overwritten skipped)",
  );
  assertEqual(b.runs + "/" + b.mean.median, "3/6", "b: no-ack run skipped");
  assertEqual(netplay_stable([]).length, 0, "no runs");
  assertEqual(netplay_median([]), 0, "empty median");
  assertEqual(netplay_median([3, 1, 2, 10]), 2.5, "even median");
});
