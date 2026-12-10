// The room's fixed-tick clock (src/core/host/room_clock.ts), which the
// dedicated server's loop runs on.

import { assertEqual } from "../../support/assert.js";
import {
  Room_ClockStart,
  ROOM_MAX_CATCHUP,
  Room_NextTickIn,
  ROOM_TICK_DEFAULT,
  Room_TickLength,
  Room_TicksDue,
} from "../../../src/core/host/room_clock.ts";

Deno.test("the room ticks a fixed step as wall time accrues", () => {
  const step = 1 / 60;
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 100, step);
  assertEqual(Room_TicksDue(clock, 100, step), 1, "the first tick is due");
  assertEqual(Room_TicksDue(clock, 100.01, step), 0, "early");
  assertEqual(
    Math.round(Room_NextTickIn(clock, 100.01) * 1e6),
    Math.round((step - 0.01) * 1e6),
    "the wait for the next",
  );
  assertEqual(Room_TicksDue(clock, 100 + 1.5 * step, step), 1, "one due");
  assertEqual(Room_TicksDue(clock, 100 + 3.2 * step, step), 2, "two due");

  // a second of wakes, each a little late: 60 ticks, and none dropped
  let ticks = 0;
  for (let t = 100 + 4 * step; t < 101 + 4 * step - 1e-9; t += step) {
    ticks += Room_TicksDue(clock, t + 0.001, step);
  }
  assertEqual(ticks, 60, "ticks in a second");
  assertEqual(clock.dropped, 0, "dropped");
});

Deno.test("a room that falls behind runs at most 0.1 s of ticks and drops the rest", () => {
  const step = 1 / 60;
  const most = Math.round(ROOM_MAX_CATCHUP / step);
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 0, step);
  Room_TicksDue(clock, 0, step);

  // a one-second stall
  assertEqual(Room_TicksDue(clock, 1, step), most, "capped");
  assertEqual(clock.dropped, 60 - most, "the rest dropped");
  // it doesn't owe them afterwards: the next tick is one step on
  assertEqual(Room_TicksDue(clock, 1 + step / 2, step), 0, "nothing owed");
  assertEqual(Room_TicksDue(clock, 1 + step, step), 1, "back on time");

  // 20 Hz rounds the cap to whole ticks too
  Room_ClockStart(clock, 0, 0.05);
  assertEqual(Room_TicksDue(clock, 1, 0.05), 2, "0.1 s at 20 Hz");
});

Deno.test("sys_ticrate sets the tick, 0.001 to 0.1 s, and a change restarts the clock", () => {
  assertEqual(Room_TickLength(0.05), 0.05);
  assertEqual(Room_TickLength(1 / 60), 1 / 60);
  for (const bad of [0, -1, 0.5, NaN]) {
    assertEqual(Room_TickLength(bad), ROOM_TICK_DEFAULT, String(bad));
  }
  assertEqual(ROOM_TICK_DEFAULT, 1 / 60);

  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 0, 1 / 60);
  Room_TicksDue(clock, 0, 1 / 60);
  const dropped = clock.dropped;
  assertEqual(Room_TicksDue(clock, 0.001, 0.05), 1, "a tick at once");
  assertEqual(clock.step, 0.05, "the new step");
  assertEqual(Room_TicksDue(clock, 0.04, 0.05), 0, "then 50 ms apart");
  assertEqual(Room_TicksDue(clock, 0.052, 0.05), 1, "the next");
  assertEqual(clock.dropped, dropped, "nothing dropped");
});
