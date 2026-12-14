// host_maxfps: renderer/network isolation timing (host.ts) and the partial
// command prediction runs between ticks (prediction.ts)
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "../../src/sim/model/bspfile.ts";
import { cl, cls } from "../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../src/host/client_port.ts";
import { clState } from "../../src/client/client_state.ts";
import {
  _hostFilterTime,
  _hostNetFrame,
  HOST_NETTICK_SLACK,
  hostFrame,
  hostNetTickTime,
  hostSetWorkerTicker,
} from "../../src/host/frame.ts";
import { host_maxfps } from "../../src/sim/rules_cvars.ts";
import { HOST_NETINTERVAL, hostTiming } from "../../src/sim/frame_clock.ts";
import { hostWorkerFrame } from "../../src/server/server_frame.ts";
import {
  cl_yawspeed,
  clAccumulateCmd,
  inMlook,
  inRight,
  inStrafe,
} from "../../src/client/input.ts";
import { freelook } from "../../src/client/cvars.ts";
import {
  clAcknowledgeCommand,
  clInitPrediction,
  clPredictMove,
  clResetPrediction,
  clSetServerState,
  clSimorg,
  clStoreCommand,
} from "../../src/client/predict/prediction.ts";
// connection.ts registers the input port; the client's lower modules no longer
// import it (clHostRegister does)
import { clSendCmd } from "../../src/client/connection.ts";
import { TC_BindClientHost } from "../support/client_host_bind.ts";

const I = HOST_NETINTERVAL;

// Deterministic frame times: 1/hz, plus or minus up to jitter seconds
function frameTimes(hz, jitter, seconds) {
  let seed = 12345;
  const out = [];
  const frames = Math.round(hz * seconds);
  for (let f = 0; f < frames; f++) {
    seed = (seed * 16807) % 2147483647;
    out.push(1 / hz + (seed / 2147483647 * 2 - 1) * jitter);
  }

  return out;
}

// Runs the network tick the way host.ts _Host_NetFrame does
function runTicks(times) {
  let accum = 0;
  let total = 0;
  let ticked = 0;
  const ticks = [];
  for (const dt of times) {
    total += dt;
    accum += dt;
    const tick = hostNetTickTime(accum, I);
    if (tick > 0) {
      accum -= tick;
      ticked += tick;
    }

    ticks.push(tick);
    if (accum < -HOST_NETTICK_SLACK - 1e-12 || accum > I + 1e-12) {
      throw new Error(`carry ${accum} outside [-slack, interval]`);
    }
  }

  return { ticks, accum, total, ticked };
}

Deno.test("Host_NetTickTime keeps a 72 Hz tick without drift at common display rates", () => {
  const cases = [
    [72, 0],
    [72, 0.0002],
    [75, 0],
    [90, 0],
    [90, 0.0005],
    [120, 0],
    [144, 0],
    [144, 0.0005],
    [160, 0],
    [240, 0],
  ];
  for (const [hz, jitter] of cases) {
    const seconds = 10;
    const r = runTicks(frameTimes(hz, jitter, seconds));
    const label = `${hz} Hz +-${jitter * 1000} ms`;

    // no drift: every bit of frame time is ticked or still carried
    assertNear(r.ticked + r.accum, r.total, 1e-9, `${label} time`);

    // 72 ticks a second, at most one per frame
    const count = r.ticks.filter((t) => t > 0).length;
    if (Math.abs(count - 72 * seconds) > 1) {
      throw new Error(`${label}: ${count} ticks in ${seconds} s`);
    }

    // each tick is one interval, apart from a catch-up after jitter
    for (const t of r.ticks) {
      if (t > 0 && (t < I || t > I + 2 * jitter + 1e-12)) {
        throw new Error(`${label}: tick of ${t * 1000} ms`);
      }
    }
  }
});

Deno.test("Host_NetTickTime ticks every frame below 72 Hz, one frame time each", () => {
  const r = runTicks(frameTimes(60, 0, 10));
  if (r.ticks.some((t) => t === 0)) {
    throw new Error("a 60 Hz frame ran no tick");
  }
  assertNear(r.ticked + r.accum, r.total, 1e-9, "60 Hz time");
  // after the carry fills up, each tick is the whole frame
  for (const t of r.ticks.slice(10)) {
    assertNear(t, 1 / 60, 1e-9, "60 Hz tick");
  }
});

Deno.test("Host_NetTickTime takes a hitch in one tick, then goes back to the interval", () => {
  const times = frameTimes(144, 0, 1);
  times[50] = 0.2; // the most _Host_NetFrame adds in one frame
  const r = runTicks(times);
  assertNear(r.ticked + r.accum, r.total, 1e-9, "hitch time");
  // all but one interval of the time so far runs in the hitch's tick
  const carried = runTicks(times.slice(0, 50)).accum;
  assertNear(r.ticks[50], carried + 0.2 - I, 1e-9, "hitch tick");
  for (const t of r.ticks.slice(52)) {
    if (t !== 0 && Math.abs(t - I) > 1e-12) {
      throw new Error(`tick of ${t * 1000} ms after the hitch`);
    }
  }
});

function withMaxfps(value, fn) {
  const oldString = host_maxfps.string;
  const oldValue = host_maxfps.value;
  try {
    host_maxfps.string = String(value);
    host_maxfps.value = value;
    fn();
  } finally {
    host_maxfps.string = oldString;
    host_maxfps.value = oldValue;
    _hostFilterTime(1); // back to the default's isolation state
  }
}

Deno.test("_Host_FilterTime at host_maxfps 72 (a saved WinQuake value) matches WinQuake frame for frame", () => {
  withMaxfps(72, () => {
    _hostFilterTime(1); // a frame always runs: realtime and oldrealtime agree
    let realtime = 0;
    let oldrealtime = 0;
    for (const hz of [60, 72, 90, 120, 144]) {
      for (const dt of frameTimes(hz, 0.0003, 2)) {
        realtime += dt;
        const expected = realtime - oldrealtime >= 1.0 / 72.0;
        if (expected) {
          oldrealtime = realtime;
        }
        const ran = _hostFilterTime(dt);
        if (ran !== expected) {
          throw new Error(`${hz} Hz: frame ran ${ran}, WinQuake ${expected}`);
        }
        if (hostTiming.hostNetinterval !== 0) {
          throw new Error("isolation turned on at host_maxfps 72");
        }
      }
    }
  });
});

Deno.test("the default host_maxfps draws every display frame and ticks the game at 72 Hz", () => {
  // Ironwail's default; QuakeSpasm's 72 skipped frames on 90/120/165 Hz
  // displays. The Cvar's string is the default until a config sets it.
  if (host_maxfps.string !== "250") {
    throw new Error(`default host_maxfps is ${host_maxfps.string}`);
  }
  withMaxfps(250, () => {
    for (const hz of [60, 72, 90, 120, 144, 165, 240]) {
      _hostFilterTime(1);
      _hostNetFrame(); // settle the carry after the long frame
      if (hostTiming.hostNetinterval !== I) {
        throw new Error(`${hz} Hz: isolation is off`);
      }
      const seconds = 10;
      const times = frameTimes(hz, 0.0003, seconds);
      let frames = 0;
      let ticks = 0;
      let ticked = 0;
      for (const dt of times) {
        if (_hostFilterTime(dt) !== true) continue;
        frames++;
        const before = hostTiming.hostNetaccum;
        _hostNetFrame();
        const tick = before + dt - hostTiming.hostNetaccum;
        if (tick > 1e-9) {
          ticks++;
          ticked += hostTiming.hostNetframetime;
          assertNear(
            hostTiming.hostNetframetime,
            tick,
            1e-9,
            `${hz} Hz tick length`,
          );
          // at 72 Hz or faster each tick is one 1/72 s server frame, give or
          // take the jitter a catch-up tick absorbs
          if (
            hz >= 72 && Math.abs(hostTiming.hostNetframetime - I) > 0.0007
          ) {
            throw new Error(
              `${hz} Hz: tick of ${hostTiming.hostNetframetime * 1000} ms`,
            );
          }
        }
      }
      if (frames !== times.length) {
        throw new Error(`${hz} Hz: drew ${frames} of ${times.length} frames`);
      }
      // the game runs in real time: 72 ticks a second at 72 Hz or faster, one
      // per frame below it
      const expectedTicks = Math.min(hz, 72) * seconds;
      if (Math.abs(ticks - expectedTicks) > 2) {
        throw new Error(`${hz} Hz: ${ticks} ticks in ${seconds} s`);
      }
      const total = times.reduce((a, b) => a + b, 0);
      assertNear(ticked, total, I + 0.002, `${hz} Hz game time`);
    }
  });
});

Deno.test("a saved host_maxfps of 72 or below keeps the single loop", () => {
  for (const saved of [72, 60, 30]) {
    withMaxfps(saved, () => {
      _hostFilterTime(1);
      if (hostTiming.hostNetinterval !== 0) {
        throw new Error(`host_maxfps ${saved} isolated`);
      }
    });
  }
});

Deno.test("_Host_FilterTime renders up to host_maxfps once isolated", () => {
  for (
    const [maxfps, hz, expected] of [
      [0, 144, 144],
      [250, 144, 144],
      [144, 144, 144],
      [100, 144, 100],
      [120, 240, 120],
    ]
  ) {
    withMaxfps(maxfps, () => {
      _hostFilterTime(1);
      if (hostTiming.hostNetinterval !== I) {
        throw new Error(`host_maxfps ${maxfps} did not isolate`);
      }
      let frames = 0;
      for (const dt of frameTimes(hz, 0.0003, 10)) {
        if (_hostFilterTime(dt)) {
          frames++;
        }
      }
      if (Math.abs(frames / 10 - expected) > 1) {
        throw new Error(
          `host_maxfps ${maxfps} at ${hz} Hz: ${
            frames / 10
          } fps, expected ${expected}`,
        );
      }
    });
  }
});

Deno.test("_Host_NetFrame sends one interval per tick and caps a hitch at 0.1", () => {
  withMaxfps(0, () => {
    _hostFilterTime(1);
    _hostNetFrame(); // a 1 s frame: one capped tick, carry back to an interval
    // host_timescale_test.ts counts the ticks at 144 Hz
    let ticks = 0;
    for (const dt of frameTimes(144, 0, 1)) {
      _hostFilterTime(dt);
      const before = hostTiming.hostNetaccum;
      const renderframetime = hostTiming.hostFrametime;
      _hostNetFrame();
      if (hostTiming.hostNetaccum < before) {
        ticks++;
        assertNear(hostTiming.hostNetframetime, I, 1e-12, "tick length");
      }

      if (hostTiming.hostFrametime !== renderframetime) {
        throw new Error("host_frametime changed by the network frame");
      }
    }
    if (ticks === 0) throw new Error("no tick in a second");

    _hostFilterTime(0.25); // a hitch: Ironwail adds at most 0.2
    _hostNetFrame();
    assertNear(hostTiming.hostNetframetime, 0.1, 0, "hitch tick");
    if (hostTiming.hostNetaccum > I + 1e-12) {
      throw new Error(`carry ${hostTiming.hostNetaccum} after the hitch`);
    }
  });
});

// Holds +right for one second of 144 Hz frames and returns the yaw turned
function turnFor(mlook) {
  const oldState = cls.state;
  const oldSignon = cls.signon;
  const oldMoves = cl.movemessages;
  const oldCmd = cl.cmd;
  const oldYaw = cl.viewangles[1];
  const oldRight = inRight.state;
  const oldMlook = inMlook.state;
  const oldFreelook = freelook.value;
  // _Host_NetFrame sends and accumulates commands through the ClientHost
  const unbind = TC_BindClientHost({
    sendCmd: clSendCmd,
    accumulateCmd: clAccumulateCmd,
  });
  try {
    cls.state = ca_connected;
    cls.signon = SIGNONS;
    inRight.state = 1;
    inMlook.state = mlook ? 1 : 0;
    freelook.value = mlook ? 1 : 0;
    cl.viewangles[1] = 0;
    let turned = 0;
    let elapsed = 0;
    _hostFilterTime(1);
    for (const dt of frameTimes(144, 0, 1)) {
      _hostFilterTime(dt);
      elapsed += hostTiming.hostFrametime;
      const yaw = cl.viewangles[1];
      cl.movemessages = 0; // clSendMove drops the first two: nothing is sent
      _hostNetFrame();
      let d = yaw - cl.viewangles[1];
      if (d < 0) d += 360;
      turned += d;
    }

    return { turned, elapsed };
  } finally {
    cls.state = oldState;
    cls.signon = oldSignon;
    cl.movemessages = oldMoves;
    cl.cmd = oldCmd;
    cl.viewangles[1] = oldYaw;
    inRight.state = oldRight;
    inMlook.state = oldMlook;
    freelook.value = oldFreelook;
    unbind();
  }
}

Deno.test("isolated frames turn the view at cl_yawspeed with or without +mlook", () => {
  withMaxfps(0, () => {
    for (const mlook of [true, false]) {
      const { turned, elapsed } = turnFor(mlook);
      // the last frames' turn may wait for a tick that hasn't run yet
      assertNear(
        turned,
        cl_yawspeed.value * elapsed,
        cl_yawspeed.value * I * 1.1,
        `yaw turned with mlook ${mlook}`,
      );
    }
  });
});

Deno.test("CL_AccumulateCmd turns the view only while the mouse turns it", () => {
  const oldState = cls.state;
  const oldSignon = cls.signon;
  const oldYaw = cl.viewangles[1];
  const oldRight = inRight.state;
  const oldStrafe = inStrafe.state;
  const oldMlook = inMlook.state;
  try {
    cls.state = ca_connected;
    cls.signon = SIGNONS;
    inRight.state = 1;
    inMlook.state = 1;
    cl.viewangles[1] = 90;
    if (clAccumulateCmd() !== true || !(cl.viewangles[1] < 90)) {
      throw new Error(`+mlook frame did not turn: yaw ${cl.viewangles[1]}`);
    }

    // +strafe: the mouse moves the player, so wait for clSendCmd
    inStrafe.state = 1;
    cl.viewangles[1] = 90;
    if (clAccumulateCmd() !== false || cl.viewangles[1] !== 90) {
      throw new Error("+strafe frame turned the view");
    }
  } finally {
    cls.state = oldState;
    cls.signon = oldSignon;
    cl.viewangles[1] = oldYaw;
    inRight.state = oldRight;
    inStrafe.state = oldStrafe;
    inMlook.state = oldMlook;
  }
});

// Floor with its top at z = 0 (hull 1: origin z >= 24)
function floorHull(z) {
  return {
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [{
      planenum: 0,
      children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
    }],
    planes: [{
      type: 2,
      dist: z,
      normal: new Float32Array([0, 0, 1]),
      signbits: 0,
    }],
  };
}

function forwardCmd(msec) {
  return {
    msec,
    angles: new Float32Array(3),
    forwardmove: 200,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
  };
}

let initialised = false;

function withIsolatedPrediction(fn) {
  if (initialised === false) {
    initialised = true;
    clInitPrediction();
  }

  const oldWorld = cl.worldmodel;
  const oldView = cl.viewentity;
  const oldHealth = cl.stats[0];
  const oldAngles = cl.viewangles.slice();
  try {
    clResetPrediction();
    cl.worldmodel = {
      name: "maps/test.bsp",
      hulls: [floorHull(0), floorHull(24)],
    };
    cl.viewentity = 1;
    cl.stats[0] = 100; // STAT_HEALTH
    cl.viewangles.fill(0);
    hostTiming.hostNetinterval = I;
    fn();
  } finally {
    hostTiming.hostNetinterval = 0;
    hostTiming.hostNetaccum = 0;
    clResetPrediction();
    cl.worldmodel = oldWorld;
    cl.viewentity = oldView;
    cl.stats[0] = oldHealth;
    cl.viewangles.set(oldAngles);
  }
}

// Acknowledged state on the floor, then n commands moving forward
function setupCommands(n) {
  clSetServerState(new Float32Array([0, 0, 24]), new Float32Array(3), true);
  clStoreCommand(forwardCmd(0), -2); // sequence 0, the acknowledged one
  for (let i = 0; i < n; i++) {
    clStoreCommand(forwardCmd(I * 1000), -1 + i * 0.001);
  }
}

function predictAt(accum) {
  hostTiming.hostNetaccum = accum;
  clPredictMove();
  return clSimorg[0];
}

Deno.test("isolated prediction moves the view between ticks and runs on into the next command", () => {
  withIsolatedPrediction(() => {
    setupCommands(4);

    // between ticks the view moves forward with the untimed time
    let last = -Infinity;
    for (let k = 0; k <= 8; k++) {
      const x = predictAt(I * k / 8);
      if (x <= last && k > 0) {
        throw new Error(`view went back between ticks: ${last} then ${x}`);
      }
      last = x;
    }

    // no time to predict: the newest command's state
    const atTick = predictAt(0);
    const fullTick = predictAt(I);
    if (!(fullTick > atTick)) {
      throw new Error(`partial move did not move: ${atTick} -> ${fullTick}`);
    }

    // the next tick sends one interval with the same input; the view right
    // after it is where the partial move had it just before
    clStoreCommand(forwardCmd(I * 1000), 0.5);
    const afterTick = predictAt(0);
    assertNear(afterTick, fullTick, 1e-3, "view across the tick");
  });
});

Deno.test("isolated prediction runs on from the server state once every command is acknowledged", () => {
  withIsolatedPrediction(() => {
    setupCommands(1);
    clAcknowledgeCommand(1); // the newest command; nothing left to predict
    clSetServerState(
      new Float32Array([0, 0, 24]),
      new Float32Array([100, 0, 0]),
      true,
    );
    const atAck = predictAt(0);
    const later = predictAt(I / 2);
    assertNear(atAck, 0, 0, "view on the acknowledged state");
    if (!(later > atAck)) {
      throw new Error(
        `view froze after the acknowledgement: ${atAck} -> ${later}`,
      );
    }
  });
});

Deno.test("isolated prediction leaves the view alone before any command is stored", () => {
  withIsolatedPrediction(() => {
    clSetServerState(
      new Float32Array([0, 0, 24]),
      new Float32Array([100, 0, 0]),
      true,
    );
    predictAt(I / 2);
    if (clState.clPredictionActive !== false || clSimorg[0] !== 0) {
      throw new Error(
        `predicted from an unused frame: active ${clState.clPredictionActive}, x ${
          clSimorg[0]
        }`,
      );
    }
  });
});

Deno.test("prediction ignores host_netaccum while isolation is off", () => {
  withIsolatedPrediction(() => {
    setupCommands(4);
    hostTiming.hostNetinterval = 0;
    const a = predictAt(0);
    const b = predictAt(I / 2);
    assertNear(b, a, 0, "single loop view");
  });
});

Deno.test("a server Worker's page posts one tick per network tick, with its frame time", () => {
  const ticks = [];
  hostSetWorkerTicker((frametime) => ticks.push(frametime));
  try {
    withMaxfps(0, () => {
      hostFrame(1); // a 1 s frame: one capped tick
      ticks.length = 0;
      for (const dt of frameTimes(144, 0, 1)) hostFrame(dt);
    });
    if (Math.abs(ticks.length - 72) > 1) {
      throw new Error(`${ticks.length} ticks in a second at 144 Hz`);
    }
    for (const t of ticks) assertNear(t, I, 1e-9, "tick length");

    ticks.length = 0;
    withMaxfps(72, () => {
      for (const dt of frameTimes(60, 0, 1)) hostFrame(dt);
    });
    if (Math.abs(ticks.length - 60) > 1) {
      throw new Error(`${ticks.length} ticks at 60 Hz in the single loop`);
    }
    for (const t of ticks) assertNear(t, 1 / 60, 1e-9, "frame time");
  } finally {
    hostSetWorkerTicker(null);
  }
});

Deno.test("Host_WorkerFrame advances the Worker's clocks by the page's frame time", () => {
  const realtime = hostTiming.realtime;
  const hostTime = hostTiming.hostTime;
  assertEqual(hostWorkerFrame(I), true, "ran");
  assertNear(hostTiming.hostFrametime, I, 0, "frame time");
  assertNear(hostTiming.realtime - realtime, I, 1e-12, "realtime");
  assertNear(hostTiming.hostTime - hostTime, I, 1e-12, "host_time");
});
