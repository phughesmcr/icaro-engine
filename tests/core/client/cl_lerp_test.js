// cl_lerp.ts: the render time of other players and packet entities.
import { assert, assertNear } from "../../support/assert.js";
import { host_timing } from "../../../src/core/host/host_state.ts";
import {
  cl_interp_ratio,
  CL_LerpAddSnapshot,
  CL_LerpFrac,
  CL_LerpFromSequence,
  CL_LerpPlayer,
  CL_LerpRecordPlayer,
  CL_LerpReset,
  CL_LerpTime,
  CL_LerpToSequence,
  CL_LerpUpdate,
} from "../../../src/core/client/cl_lerp.ts";

const TICK = 1 / 60;
const SPEED = 320;
const NOANGLES = [0, 0, 0];

/**
 * A 60 Hz server whose snapshots put player 1 at SPEED * time on x, seen by
 * a client drawing at `fps` whose snapshots each arrive `delay(n)` seconds
 * after they are sent; returns each frame's realtime, render time and drawn x
 */
function play(fps, seconds, delay) {
  const { realtime, host_frametime } = host_timing;
  const frames = [];
  try {
    CL_LerpReset();
    const arrivals = [];
    for (let n = 1; n * TICK < seconds; n++) {
      arrivals.push({ n, at: n * TICK + 0.05 + delay(n) });
    }
    arrivals.sort((a, b) => a.at - b.at);
    const origin = new Float32Array(3);
    const angles = new Float32Array(3);
    let next = 0;
    for (let f = 1; f * (1 / fps) < seconds; f++) {
      host_timing.host_frametime = 1 / fps;
      host_timing.realtime = f / fps;
      while (next < arrivals.length && arrivals[next].at <= f / fps) {
        const { n } = arrivals[next++];
        CL_LerpRecordPlayer(n, 1, [SPEED * n * TICK, 0, 0], NOANGLES, false);
        CL_LerpAddSnapshot(n, n * TICK);
      }
      if (CL_LerpUpdate(true) === false) continue;
      assert(CL_LerpPlayer(1, origin, angles), "player not drawn");
      frames.push({ real: f / fps, time: CL_LerpTime(), x: origin[0] });
    }
  } finally {
    host_timing.realtime = realtime;
    host_timing.host_frametime = host_frametime;
    CL_LerpReset();
  }
  return frames;
}

/** Each frame's step over what even motion would show, after the first second */
function ratios(frames, fps) {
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
  const late = (n) => ((n * 7919) % 20) / 1000;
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
  const { realtime, host_frametime } = host_timing;
  try {
    CL_LerpReset();
    host_timing.host_frametime = 0.015;
    for (let n = 1; n <= 30; n++) {
      host_timing.realtime = n * TICK;
      CL_LerpRecordPlayer(n, 1, [n, 0, 0], NOANGLES, false);
      CL_LerpAddSnapshot(n, n * TICK);
      CL_LerpUpdate(true);
    }
    // the snapshots stop
    for (let f = 0; f < 20; f++) {
      host_timing.realtime += 0.015;
      CL_LerpUpdate(true);
      assert(CL_LerpTime() <= 30 * TICK, "past the newest");
    }
    assert(CL_LerpFromSequence() === 30, "from " + CL_LerpFromSequence());
    assert(CL_LerpToSequence() === 30, "to " + CL_LerpToSequence());
    assert(CL_LerpFrac() === 1, "frac");
  } finally {
    host_timing.realtime = realtime;
    host_timing.host_frametime = host_frametime;
    CL_LerpReset();
  }
});

Deno.test("a player that teleported or came into view is not lerped into", () => {
  const { realtime, host_frametime } = host_timing;
  const origin = new Float32Array(3);
  const angles = new Float32Array(3);
  try {
    for (const [x2, snapped] of [[500, false], [10, true]]) {
      CL_LerpReset();
      host_timing.realtime = 0;
      CL_LerpRecordPlayer(1, 1, [0, 0, 0], NOANGLES, false);
      CL_LerpAddSnapshot(1, TICK);
      host_timing.realtime = TICK;
      CL_LerpRecordPlayer(2, 1, [x2, 0, 0], NOANGLES, snapped);
      CL_LerpAddSnapshot(2, 2 * TICK);
      // a render time half way between them
      host_timing.realtime = 2 * TICK;
      CL_LerpUpdate(true);
      assert(CL_LerpFromSequence() === 1, "from " + CL_LerpFromSequence());
      assertNear(CL_LerpFrac(), 0.5, 1e-6, "between snapshots");
      CL_LerpPlayer(1, origin, angles);
      assert(origin[0] === x2, "lerped into " + x2 + ": " + origin[0]);
    }
  } finally {
    host_timing.realtime = realtime;
    host_timing.host_frametime = host_frametime;
    CL_LerpReset();
  }
});

Deno.test("a player absent at the render time isn't drawn from it, and cl_interp_ratio 0 turns it off", () => {
  const { realtime } = host_timing;
  const origin = new Float32Array(3);
  const angles = new Float32Array(3);
  try {
    CL_LerpReset();
    host_timing.realtime = 0;
    CL_LerpAddSnapshot(1, TICK);
    host_timing.realtime = TICK;
    CL_LerpAddSnapshot(2, 2 * TICK);
    host_timing.realtime = 2 * TICK;
    CL_LerpRecordPlayer(3, 1, [5, 0, 0], NOANGLES, true);
    CL_LerpAddSnapshot(3, 3 * TICK);
    CL_LerpUpdate(true);
    assert(CL_LerpToSequence() === 2, "to " + CL_LerpToSequence());
    assert(CL_LerpPlayer(1, origin, angles) === false, "drawn before it came");

    assert(CL_LerpUpdate(false) === false, "on when not enabled");
    assert(CL_LerpFromSequence() === -1, "left a bracket");
    cl_interp_ratio.value = 0;
    assert(CL_LerpUpdate(true) === false, "on with cl_interp_ratio 0");
  } finally {
    cl_interp_ratio.value = 1.5;
    host_timing.realtime = realtime;
    CL_LerpReset();
  }
});

Deno.test("a server clock that goes back (a new level) starts the clock again", () => {
  const { realtime } = host_timing;
  try {
    CL_LerpReset();
    host_timing.realtime = 10;
    CL_LerpAddSnapshot(100, 50);
    CL_LerpAddSnapshot(101, 50 + TICK);
    CL_LerpAddSnapshot(102, 1); // the new level's first
    CL_LerpUpdate(true);
    assert(CL_LerpToSequence() === 102, "to " + CL_LerpToSequence());
    assert(CL_LerpTime() <= 1, "render time " + CL_LerpTime());
  } finally {
    host_timing.realtime = realtime;
    CL_LerpReset();
  }
});
