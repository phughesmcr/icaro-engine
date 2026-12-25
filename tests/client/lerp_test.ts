// lerp.ts: the render time of other players and packet entities.

import { assert, assertNear } from "../support/assert.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import {
  cl_interp_ratio,
  clLerpAddSnapshot,
  clLerpFrac,
  clLerpFromSequence,
  clLerpPlayer,
  clLerpRecordPlayer,
  clLerpReset,
  clLerpTime,
  clLerpToSequence,
  clLerpUpdate,
} from "../../src/client/lerp.ts";

const TICK = 1 / 60;
const SPEED = 320;
const NOANGLES = [0, 0, 0];

/**
 * A 60 Hz server whose snapshots put player 1 at SPEED * time on x, seen by
 * a client drawing at `fps` whose snapshots each arrive `delay(n)` seconds
 * after they are sent; returns each frame's realtime, render time and drawn x
 */
function play(fps: number, seconds: number, delay: (n: number) => number) {
  const { realtime, hostFrametime } = hostTiming;
  const frames = [];
  try {
    clLerpReset();
    const arrivals = [];
    for (let n = 1; n * TICK < seconds; n++) {
      arrivals.push({ n, at: n * TICK + 0.05 + delay(n) });
    }
    arrivals.sort((a, b) => a.at - b.at);
    const origin = new Float32Array(3);
    const angles = new Float32Array(3);
    let next = 0;
    for (let f = 1; f * (1 / fps) < seconds; f++) {
      hostTiming.hostFrametime = 1 / fps;
      hostTiming.realtime = f / fps;
      while (next < arrivals.length && arrivals[next].at <= f / fps) {
        const { n } = arrivals[next++];
        clLerpRecordPlayer(n, 1, [SPEED * n * TICK, 0, 0], NOANGLES, false);
        clLerpAddSnapshot(n, n * TICK);
      }
      if (clLerpUpdate(true) === false) continue;
      assert(clLerpPlayer(1, origin, angles), "player not drawn");
      frames.push({ real: f / fps, time: clLerpTime(), x: origin[0] });
    }
  } finally {
    hostTiming.realtime = realtime;
    hostTiming.hostFrametime = hostFrametime;
    clLerpReset();
  }
  return frames;
}

/** Each frame's step over what even motion would show, after the first second */
function ratios(frames: ReturnType<typeof play>, fps: number) {
  const out = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].real < 1) continue;
    out.push((frames[i].x - frames[i - 1].x) / (SPEED / fps));
  }
  return out;
}

Deno.test("a player is drawn where its snapshots put it at the render time", () => {
  for (const frame of play(66, 3, () => 0)) {
    assertNear(frame.x, SPEED * frame.time, 0.05, "at " + frame.time);
  }
});

Deno.test("a 66 fps client draws a 60 Hz player evenly through arrival jitter", () => {
  // up to 20 ms late, so two snapshots often arrive in one frame
  const late = (n: number) => ((n * 7919) % 20) / 1000;
  const steps = ratios(play(66, 4, late), 66);
  const min = Math.min(...steps);
  const max = Math.max(...steps);
  assert(min > 0.85 && max < 1.15, "steps " + min + " to " + max);
});

Deno.test("a 30 fps client draws a 60 Hz player evenly", () => {
  const steps = ratios(play(30, 4, () => 0), 30);
  const min = Math.min(...steps);
  const max = Math.max(...steps);
  assert(min > 0.9 && max < 1.1, "steps " + min + " to " + max);
});

Deno.test("the render time stays cl_interp_ratio snapshots behind the newest", () => {
  const frames = play(66, 3, () => 0);
  const last = frames[frames.length - 1];
  // the newest snapshot then is the server's time less the 50 ms trip
  const behind = last.real - 0.05 - last.time;
  assertNear(behind, cl_interp_ratio.value * TICK, 0.006, "behind");
});

Deno.test("the render time never passes the newest snapshot", () => {
  const { realtime, hostFrametime } = hostTiming;
  try {
    clLerpReset();
    hostTiming.hostFrametime = 0.015;
    for (let n = 1; n <= 30; n++) {
      hostTiming.realtime = n * TICK;
      clLerpRecordPlayer(n, 1, [n, 0, 0], NOANGLES, false);
      clLerpAddSnapshot(n, n * TICK);
      clLerpUpdate(true);
    }
    // the snapshots stop
    for (let f = 0; f < 20; f++) {
      hostTiming.realtime += 0.015;
      clLerpUpdate(true);
      assert(clLerpTime() <= 30 * TICK, "past the newest");
    }
    assert(clLerpFromSequence() === 30, "from " + clLerpFromSequence());
    assert(clLerpToSequence() === 30, "to " + clLerpToSequence());
    assert(clLerpFrac() === 1, "frac");
  } finally {
    hostTiming.realtime = realtime;
    hostTiming.hostFrametime = hostFrametime;
    clLerpReset();
  }
});

Deno.test("a player that teleported or came into view is not lerped into", () => {
  const { realtime, hostFrametime } = hostTiming;
  const origin = new Float32Array(3);
  const angles = new Float32Array(3);
  try {
    for (const [x2, snapped] of [[500, false], [10, true]] as const) {
      clLerpReset();
      hostTiming.realtime = 0;
      clLerpRecordPlayer(1, 1, [0, 0, 0], NOANGLES, false);
      clLerpAddSnapshot(1, TICK);
      hostTiming.realtime = TICK;
      clLerpRecordPlayer(2, 1, [x2, 0, 0], NOANGLES, snapped);
      clLerpAddSnapshot(2, 2 * TICK);
      // a render time half way between them
      hostTiming.realtime = 2 * TICK;
      clLerpUpdate(true);
      assert(clLerpFromSequence() === 1, "from " + clLerpFromSequence());
      assertNear(clLerpFrac(), 0.5, 1e-6, "between snapshots");
      clLerpPlayer(1, origin, angles);
      assert(origin[0] === x2, "lerped into " + x2 + ": " + origin[0]);
    }
  } finally {
    hostTiming.realtime = realtime;
    hostTiming.hostFrametime = hostFrametime;
    clLerpReset();
  }
});

Deno.test("a player absent at the render time isn't drawn from it, and cl_interp_ratio 0 turns it off", () => {
  const { realtime } = hostTiming;
  const origin = new Float32Array(3);
  const angles = new Float32Array(3);
  try {
    clLerpReset();
    hostTiming.realtime = 0;
    clLerpAddSnapshot(1, TICK);
    hostTiming.realtime = TICK;
    clLerpAddSnapshot(2, 2 * TICK);
    hostTiming.realtime = 2 * TICK;
    clLerpRecordPlayer(3, 1, [5, 0, 0], NOANGLES, true);
    clLerpAddSnapshot(3, 3 * TICK);
    clLerpUpdate(true);
    assert(clLerpToSequence() === 2, "to " + clLerpToSequence());
    assert(clLerpPlayer(1, origin, angles) === false, "drawn before it came");

    assert(clLerpUpdate(false) === false, "on when not enabled");
    assert(clLerpFromSequence() === -1, "left a bracket");
    cl_interp_ratio.value = 0;
    assert(clLerpUpdate(true) === false, "on with cl_interp_ratio 0");
  } finally {
    cl_interp_ratio.value = 1.5;
    hostTiming.realtime = realtime;
    clLerpReset();
  }
});

Deno.test("a server clock that goes back (a new level) starts the clock again", () => {
  const { realtime } = hostTiming;
  try {
    clLerpReset();
    hostTiming.realtime = 10;
    clLerpAddSnapshot(100, 50);
    clLerpAddSnapshot(101, 50 + TICK);
    clLerpAddSnapshot(102, 1); // the new level's first
    clLerpUpdate(true);
    assert(clLerpToSequence() === 102, "to " + clLerpToSequence());
    assert(clLerpTime() <= 1, "render time " + clLerpTime());
  } finally {
    hostTiming.realtime = realtime;
    clLerpReset();
  }
});
