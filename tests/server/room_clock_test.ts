// The room's fixed-tick clock (src/server/room_clock.ts), which the
// dedicated server's loop runs on.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import {
  ROOM_MAX_CATCHUP,
  ROOM_TICK_DEFAULT,
  roomClockStart,
  roomNextTickIn,
  roomTickLength,
  roomTicksDue,
} from "../../src/server/room_clock.ts";

Deno.test("the room ticks a fixed step as wall time accrues", () => {
  const step = 1 / 60;
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  roomClockStart(clock, 100, step);
  assertEqual(roomTicksDue(clock, 100, step), 1, "the first tick is due");
  assertEqual(roomTicksDue(clock, 100.01, step), 0, "early");
  assertEqual(
    Math.round(roomNextTickIn(clock, 100.01) * 1e6),
    Math.round((step - 0.01) * 1e6),
    "the wait for the next",
  );
  assertEqual(roomTicksDue(clock, 100 + 1.5 * step, step), 1, "one due");
  assertEqual(roomTicksDue(clock, 100 + 3.2 * step, step), 2, "two due");

  // a second of wakes, each a little late: 60 ticks, and none dropped
  let ticks = 0;
  for (let t = 100 + 4 * step; t < 101 + 4 * step - 1e-9; t += step) {
    ticks += roomTicksDue(clock, t + 0.001, step);
  }
  assertEqual(ticks, 60, "ticks in a second");
  assertEqual(clock.dropped, 0, "dropped");
});

Deno.test("a room that falls behind runs at most 0.1 s of ticks and drops the rest", () => {
  const step = 1 / 60;
  const most = Math.round(ROOM_MAX_CATCHUP / step);
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  roomClockStart(clock, 0, step);
  roomTicksDue(clock, 0, step);

  // a one-second stall
  assertEqual(roomTicksDue(clock, 1, step), most, "capped");
  assertEqual(clock.dropped, 60 - most, "the rest dropped");
  // it doesn't owe them afterwards: the next tick is one step on
  assertEqual(roomTicksDue(clock, 1 + step / 2, step), 0, "nothing owed");
  assertEqual(roomTicksDue(clock, 1 + step, step), 1, "back on time");

  // 20 Hz rounds the cap to whole ticks too
  roomClockStart(clock, 0, 0.05);
  assertEqual(roomTicksDue(clock, 1, 0.05), 2, "0.1 s at 20 Hz");
});

Deno.test("sys_ticrate sets the tick, 0.001 to 0.1 s, and a change restarts the clock", () => {
  assertEqual(roomTickLength(0.05), 0.05);
  assertEqual(roomTickLength(1 / 60), 1 / 60);
  for (const bad of [0, -1, 0.5, NaN]) {
    assertEqual(roomTickLength(bad), ROOM_TICK_DEFAULT, String(bad));
  }
  assertEqual(ROOM_TICK_DEFAULT, 1 / 60);

  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  roomClockStart(clock, 0, 1 / 60);
  roomTicksDue(clock, 0, 1 / 60);
  const dropped = clock.dropped;
  assertEqual(roomTicksDue(clock, 0.001, 0.05), 1, "a tick at once");
  assertEqual(clock.step, 0.05, "the new step");
  assertEqual(roomTicksDue(clock, 0.04, 0.05), 0, "then 50 ms apart");
  assertEqual(roomTicksDue(clock, 0.052, 0.05), 1, "the next");
  assertEqual(clock.dropped, dropped, "nothing dropped");
});
