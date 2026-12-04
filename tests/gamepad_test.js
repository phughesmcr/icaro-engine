// Gamepads: deadzones and rumble.
import { assert } from "./assert.js";
import { host_timing } from "../src/core/host_state.ts";
import { key_state } from "../src/core/key_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const cmd = await import("../src/core/cmd.ts");
const cvar = await import("../src/core/cvar.ts");
const keys = await import("../src/core/keys.ts");
await import("../src/core/host.ts");
const input = await import("../src/platform/browser/in_web.ts");
const { cl } = await import("../src/core/client/client.ts");
const { YAW } = await import("../src/games/quake/quakedef.ts");
const snd = await import("../src/core/snd_dma.ts");

// Tests for the gamepad stick response: Ironwail's radial deadzone with an
// outer threshold and easing exponent (joy_deadzone_*, joy_outer_threshold_*,
// joy_exponent, joy_exponent_move), driven through IN_Move.
function assertNear(actual, expected, message) {
  if (Math.abs(actual - expected) > 1e-4) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

cmd.Cbuf_Init();

cmd.Cmd_Init();

const JOY_CVARS = {
  joy_deadzone_look: "0.12",
  joy_deadzone_move: "0.15",
  joy_outer_threshold_look: "0",
  joy_outer_threshold_move: "0",
  joy_exponent: "1",
  joy_exponent_move: "1",
};

const pad = {
  index: 0,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
};

// Runs one IN_Move with the sticks at the given axes; returns the move and
// the yaw change (cl_yawspeed 140, host_frametime 1, gp_look_yaw 1)
function poll(axes) {
  pad.axes = axes;
  const move = { forwardmove: 0, sidemove: 0, upmove: 0 };
  cl.viewangles[YAW] = 0;
  input.IN_Move(move);
  return {
    forward: move.forwardmove,
    side: move.sidemove,
    yaw: cl.viewangles[YAW],
  };
}

function withPad(settings, fn) {
  const hadGetGamepads = Object.getOwnPropertyDescriptor(
    navigator,
    "getGamepads",
  );
  Object.defineProperty(navigator, "getGamepads", {
    value: () => [pad],
    configurable: true,
  });
  const oldFrametime = host_timing.host_frametime;
  const oldDest = key_state.key_dest;
  const oldYaw = cl.viewangles[YAW];
  const saved = {};

  try {
    key_state.key_dest = keys.key_game;
    host_timing.host_frametime = 1;
    for (const name of Object.keys(JOY_CVARS)) {
      saved[name] = cvar.Cvar_FindVar(name).string;
      cvar.Cvar_Set(name, settings[name] ?? JOY_CVARS[name]);
    }

    fn();
  } finally {
    for (const name of Object.keys(saved)) cvar.Cvar_Set(name, saved[name]);
    host_timing.host_frametime = oldFrametime;
    key_state.key_dest = oldDest;
    cl.viewangles[YAW] = oldYaw;
    if (hadGetGamepads) {
      Object.defineProperty(navigator, "getGamepads", hadGetGamepads);
    } else delete navigator.getGamepads;
  }
}

// IN_Init registers in_web.ts's cvars. Run it once against a minimal fake
// DOM (as in in_web_input_test.js), then put the globals back.
function makeElement(tag) {
  return {
    tagName: tag,
    style: {},
    children: [],
    textContent: "",
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 640, height: 480 };
    },
  };
}

{
  const saved = {};
  for (const name of ["document", "window", "matchMedia"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }

  const doc = makeElement("DOCUMENT");
  const body = makeElement("BODY");
  doc.body = body;
  doc.pointerLockElement = null;
  doc.visibilityState = "visible";
  doc.fullscreenElement = null;
  doc.createElement = (tag) => makeElement(tag.toUpperCase());
  const win = makeElement("WINDOW");
  win.innerWidth = 640;
  win.innerHeight = 480;

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: doc,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: win,
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: (q) => ({ matches: q === "(any-pointer: fine)" }),
  });

  try {
    input.IN_Init(body);
    input.IN_Shutdown();
  } finally {
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  }
}

Deno.test("gamepad cvars are registered with Ironwail's names and the old feel as default", () => {
  for (const [name, value] of Object.entries(JOY_CVARS)) {
    const v = cvar.Cvar_FindVar(name);
    if (v === null) throw new Error(`${name} not registered`);
    if (v.string !== value) {
      throw new Error(`${name} default: expected ${value}, got ${v.string}`);
    }
    if (v.archive !== true) throw new Error(`${name} not archived`);
  }
});

Deno.test("the default deadzone matches the old per-axis response on a single axis", () => {
  withPad({}, () => {
    assertNear(poll([0, -0.1, 0, 0]).forward, 0, "inside the move deadzone");
    // old: ( 0.5 - 0.15 ) / 0.85 of cl_forwardspeed 200
    assertNear(
      poll([0, -0.5, 0, 0]).forward,
      200 * 0.35 / 0.85,
      "half forward",
    );
    assertNear(poll([0, -1, 0, 0]).forward, 200, "full forward");
    // look: ( 0.5 - 0.12 ) / 0.88 of cl_yawspeed 140 per second
    assertNear(poll([0, 0, 0.5, 0]).yaw, -140 * 0.38 / 0.88, "half right look");
  });
});

Deno.test("the deadzone is radial: a diagonal inside it is ignored, a full diagonal is clamped to 1", () => {
  withPad({}, () => {
    // each axis 0.1 (inside 0.15) and the magnitude 0.141 too
    const small = poll([0.1, -0.1, 0, 0]);
    assertNear(small.forward, 0, "small diagonal: no forward");
    assertNear(small.side, 0, "small diagonal: no side");

    // a square-gate corner (1, 1) has magnitude 1.41: clamped to 1
    const corner = poll([1, -1, 0, 0]);
    assertNear(corner.forward, 200 * Math.SQRT1_2, "corner forward");
    assertNear(corner.side, 350 * Math.SQRT1_2, "corner side");
  });
});

Deno.test("joy_outer_threshold and joy_exponent shape the response", () => {
  withPad({
    joy_deadzone_move: "0.2",
    joy_outer_threshold_move: "0.2",
    joy_exponent_move: "2",
  }, () => {
    // ( 0.5 - 0.2 ) / ( 1 - 0.2 - 0.2 ) = 0.5, squared = 0.25
    assertNear(poll([0, -0.5, 0, 0]).forward, 200 * 0.25, "eased half push");
    // 0.8 reaches the outer threshold: full scale
    assertNear(poll([0, -0.8, 0, 0]).forward, 200, "outer threshold");
  });

  withPad({
    joy_deadzone_look: "0.2",
    joy_outer_threshold_look: "0.2",
    joy_exponent: "2",
  }, () => {
    // the look stick has its own threshold and exponent
    assertNear(poll([0, 0, 0.5, 0]).yaw, -140 * 0.25, "eased half look");
    assertNear(
      poll([0, -0.5, 0, 0]).forward,
      200 * 0.35 / 0.85,
      "move stick unchanged",
    );
  });

  withPad({ joy_deadzone_move: "-0.1" }, () => {
    // a negative deadzone must not turn a centred stick into NaN
    const idle = poll([0, 0, 0, 0]);
    assertNear(idle.forward, 0, "centred stick, negative deadzone: forward");
    assertNear(idle.side, 0, "centred stick, negative deadzone: side");
  });

  withPad({ joy_deadzone_look: "0.5", joy_outer_threshold_look: "0.5" }, () => {
    // no room between the two: past the deadzone is full scale, not NaN
    assertNear(
      poll([0, 0, 0.6, 0]).yaw,
      -140,
      "deadzone meets outer threshold",
    );
  });
});

// A fake context whose analyser always reads a signal of `amplitude`
class FakeContext {
  static last = null;

  constructor() {
    this.state = "running";
    this.sampleRate = 44100;
    this.currentTime = 1;
    this.amplitude = 0;
    this.destination = {};
    FakeContext.last = this;
  }

  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }

  createAnalyser() {
    return {
      fftSize: 2048,
      getFloatTimeDomainData: (out) => {
        for (let i = 0; i < out.length; i++) {
          out[i] = i % 2 === 0 ? this.amplitude : -this.amplitude;
        }
      },
    };
  }

  addEventListener() {}
  resume() {
    return Promise.resolve();
  }
  suspend() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

const effects = [];

let resets = 0;

const pad_rumble = {
  index: 0,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  vibrationActuator: {
    playEffect(type, params) {
      effects.push({ type, ...params });
      return Promise.resolve("complete");
    },
    reset() {
      resets++;
      return Promise.resolve("complete");
    },
  },
};

// the input handlers IN_Init registers, by event type
const handlers = {};

function makeElementRumble(tag) {
  return {
    tagName: tag,
    style: {},
    children: [],
    textContent: "",
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      (handlers[type] ??= []).push(fn);
    },
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 640, height: 480 };
    },
  };
}

cmd.Cbuf_Init();

cmd.Cmd_Init();

// the fake page, kept for the handlers that read document
let fakeDocument = null;

// IN_Init registers in_web.ts's cvars and lets IN_Commands run; do it once
// against a fake DOM
{
  const saved = {};
  for (const name of ["document", "window", "matchMedia"]) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }

  const doc = makeElementRumble("DOCUMENT");
  doc.body = makeElementRumble("BODY");
  doc.pointerLockElement = null;
  doc.visibilityState = "visible";
  doc.fullscreenElement = null;
  doc.createElement = (tag) => makeElementRumble(tag.toUpperCase());
  fakeDocument = doc;
  const win = makeElementRumble("WINDOW");
  win.innerWidth = 640;
  win.innerHeight = 480;
  const fakes = {
    document: doc,
    window: win,
    matchMedia: (q) => ({ matches: q === "(any-pointer: fine)" }),
  };
  for (const name in fakes) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: fakes[name],
    });
  }

  try {
    input.IN_Init(doc.body);
  } finally {
    for (const name in saved) {
      if (saved[name] === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, saved[name]);
    }
  }
}

let connected = true;

// One monotonic clock for all the tests, as performance.now is
let clock = 1000;

// Runs fn with sound started on the fake context and the fake pad connected
function withPadAndSound(fn) {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldPads = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  const oldDest = key_state.key_dest;
  const oldNow = performance.now;

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      AudioContext: FakeContext,
      devicePixelRatio: 1,
      innerWidth: 640,
      innerHeight: 480,
      addEventListener() {},
      removeEventListener() {},
    },
  });
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => connected ? [pad_rumble] : [],
  });
  performance.now = () => clock;

  let savedVolume = null;
  try {
    snd.S_Init();
    // a saved volume (localStorage outlives a test run) must not decide this
    const volume = cvar.Cvar_FindVar("volume");
    savedVolume = volume.string;
    cvar.Cvar_Set("volume", "0.7");
    key_state.key_dest = keys.key_game;
    const ctx = FakeContext.last;
    // one frame: 60 ms of audio and wall clock
    const frame = () => {
      clock += 60;
      ctx.currentTime += 0.06;
      input.IN_Commands();
    };
    // an unplugged pad forgets it was the last device used
    connected = false;
    input.IN_Move({ forwardmove: 0, sidemove: 0, upmove: 0 });
    connected = true;
    effects.length = 0;
    resets = 0;
    fn(ctx, frame, (ms) => {
      clock += ms;
      ctx.currentTime += ms / 1000;
      input.IN_Commands();
    });
  } finally {
    input.IN_ClearAllStates();
    pad_rumble.axes = [0, 0, 0, 0];
    if (savedVolume !== null) cvar.Cvar_Set("volume", savedVolume);
    snd.S_Shutdown();
    performance.now = oldNow;
    key_state.key_dest = oldDest;
    if (oldPads) Object.defineProperty(navigator, "getGamepads", oldPads);
    else delete navigator.getGamepads;
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
  }
}

// A stick push makes the pad the last device used
function useStick() {
  pad_rumble.axes = [0, -1, 0, 0];
  input.IN_Move({ forwardmove: 0, sidemove: 0, upmove: 0 });
  pad_rumble.axes = [0, 0, 0, 0];
}

Deno.test("joy_rumble is registered with Ironwail's default", () => {
  const v = cvar.Cvar_FindVar("joy_rumble");
  assert(v !== null, "joy_rumble not registered");
  assert(v.string === "0.3", `default ${v.string}`);
  assert(v.archive === true, "not archived");
});

Deno.test("the level meter follows the output and divides the volume out", () => {
  withPadAndSound((ctx) => {
    const volume = cvar.Cvar_FindVar("volume");
    const saved = volume.string;
    try {
      cvar.Cvar_Set("volume", "0.5");
      snd.S_UpdateLevels(); // creates the analyser
      ctx.amplitude = 0.2;
      for (let i = 0; i < 20; i++) {
        ctx.currentTime += 0.05;
        snd.S_UpdateLevels();
      }

      // Ironwail's level, |mono| * 0.5 / volume, once the envelopes settle
      const lo = snd.S_GetLoFreqLevel();
      const hi = snd.S_GetHiFreqLevel();
      assert(Math.abs(lo - 0.2) < 0.01, `lo ${lo}`);
      assert(Math.abs(hi - 0.2) < 0.01, `hi ${hi}`);

      ctx.state = "suspended";
      snd.S_UpdateLevels();
      assert(snd.S_GetLoFreqLevel() === 0, "silent context reads 0");
    } finally {
      cvar.Cvar_Set("volume", saved);
    }
  });
});

Deno.test("the two envelopes rise at the C's rates", () => {
  withPadAndSound((ctx) => {
    snd.S_UpdateLevels(); // creates the analyser
    ctx.amplitude = 0.5;
    ctx.currentTime += 200 / ctx.sampleRate;
    snd.S_UpdateLevels();

    // the level is 0.5 * 0.5 / 0.7; 200 samples of each filter from 0
    const target = 0.25 / 0.7;
    const lo = target * (1 - Math.pow(1 - 1e-3, 200));
    const hi = target * (1 - Math.pow(1 - 1e-2, 200));
    assert(Math.abs(snd.S_GetLoFreqLevel() - lo) < 1e-4, "low envelope");
    assert(Math.abs(snd.S_GetHiFreqLevel() - hi) < 1e-4, "high envelope");
  });
});

Deno.test("part-loud sound follows Ironwail's curve on each motor", () => {
  withPadAndSound((ctx, frame) => {
    ctx.amplitude = 0.35; // level 0.35 * 0.5 / 0.7 = 0.25
    useStick();
    for (let i = 0; i < 10; i++) frame();
    const e = effects.at(-1);
    const strong = 0.3 * (0.25 - 0.067) / (0.45 - 0.067);
    const weak = 0.3 * Math.pow((0.25 - 0.061) / (0.45 - 0.061), 2);
    assert(Math.abs(e.strongMagnitude - strong) < 1e-4, "strong motor");
    assert(Math.abs(e.weakMagnitude - weak) < 1e-4, "weak motor");
  });
});

Deno.test("effects are sent at most every 50 ms", () => {
  withPadAndSound((ctx, frame, step) => {
    ctx.amplitude = 0.7;
    useStick();
    for (let i = 0; i < 10; i++) frame();
    effects.length = 0;
    for (let i = 0; i < 20; i++) step(10);
    assert(effects.length === 4, `${effects.length} effects in 200 ms`);
  });
});

Deno.test("keys, mouse buttons, the wheel and touches take over from the pad", () => {
  const event = {
    code: "F24",
    key: "F24",
    button: 1,
    deltaY: 0,
    pointerType: "touch",
    target: null,
    preventDefault() {},
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: fakeDocument,
  });
  try {
    const others = ["keydown", "keyup", "mouseup", "wheel", "pointerdown"];
    for (const type of others) {
      withPadAndSound((ctx, frame) => {
        ctx.amplitude = 0.7;
        useStick();
        for (let i = 0; i < 10; i++) frame();
        assert(effects.length > 0, "no rumble");
        assert(handlers[type] !== undefined, `no ${type} handler`);
        for (const handler of handlers[type]) handler(event);
        const count = effects.length;
        for (let i = 0; i < 5; i++) frame();
        assert(effects.length === count, `still rumbling after ${type}`);
      });
    }

    // as in Ironwail, moving the mouse doesn't
    withPadAndSound((ctx, frame) => {
      ctx.amplitude = 0.7;
      useStick();
      for (let i = 0; i < 10; i++) frame();
      for (const handler of handlers.mousemove) {
        handler({ movementX: 5, movementY: 0, pointerType: "mouse" });
      }
      const count = effects.length;
      frame();
      assert(effects.length === count + 1, "mouse movement stopped the rumble");
    });
  } finally {
    if (oldDocument) {
      Object.defineProperty(globalThis, "document", oldDocument);
    } else delete globalThis.document;
  }
});

Deno.test("loud sound rumbles the pad once it is the last device used", () => {
  withPadAndSound((ctx, frame) => {
    ctx.amplitude = 0.7;
    for (let i = 0; i < 10; i++) frame();
    assert(effects.length === 0, "an untouched pad must not rumble");

    useStick();
    for (let i = 0; i < 10; i++) frame();
    assert(effects.length > 0, "no rumble");
    const e = effects.at(-1);
    assert(e.type === "dual-rumble", e.type);
    assert(e.duration === 100, `duration ${e.duration}`);
    // full level, scaled by joy_rumble 0.3
    assert(Math.abs(e.strongMagnitude - 0.3) < 1e-6, `${e.strongMagnitude}`);
    assert(Math.abs(e.weakMagnitude - 0.3) < 1e-6, `${e.weakMagnitude}`);

    // going quiet stops the effect, once
    ctx.amplitude = 0;
    for (let i = 0; i < 40; i++) frame();
    const count = effects.length;
    const stopped = resets;
    frame();
    assert(effects.length === count, "still rumbling in silence");
    assert(stopped === 1 && resets === 1, `resets ${resets}`);
  });
});

Deno.test("joy_rumble 0 and clearing the input states stop the rumble", () => {
  withPadAndSound((ctx, frame) => {
    const rumble = cvar.Cvar_FindVar("joy_rumble");
    const saved = rumble.string;
    try {
      ctx.amplitude = 0.7;
      useStick();
      for (let i = 0; i < 10; i++) frame();
      assert(effects.length > 0, "no rumble");

      input.IN_ClearAllStates();
      assert(resets === 1, "clearing states must reset the actuator");

      cvar.Cvar_Set("joy_rumble", "0");
      const count = effects.length;
      for (let i = 0; i < 5; i++) frame();
      assert(effects.length === count, "rumbled with joy_rumble 0");
    } finally {
      cvar.Cvar_Set("joy_rumble", saved);
    }
  });
});

Deno.test("a pad without a vibration actuator is left alone", () => {
  const actuator = pad_rumble.vibrationActuator;
  delete pad_rumble.vibrationActuator;
  try {
    withPadAndSound((ctx, frame) => {
      ctx.amplitude = 0.5;
      useStick();
      for (let i = 0; i < 5; i++) frame();
    });
  } finally {
    pad_rumble.vibrationActuator = actuator;
  }
});
