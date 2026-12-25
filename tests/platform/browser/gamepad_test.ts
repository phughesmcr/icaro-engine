// Gamepads: deadzones and rumble.

import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../../support/assert.ts";
import { webAudioOutput } from "../../../src/platform/browser/audio/web_audio_device.ts";
import { makeInputDom, withInputDom } from "../../support/fake_input_dom.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { inWebPort } = await import(
  "../../../src/platform/ports/in_web_port.ts"
);
const cmd = await import("../../../src/console/cmd.ts");
const cvar = await import("../../../src/console/cvar.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
await import("../../../src/host/startup.ts");
const input = {
  ...await import("../../../src/platform/browser/web_input.ts"),
  ...await import("../../../src/platform/browser/input/keyboard.ts"),
};
const { padNav } = await import("../../../src/platform/browser/pad_nav.ts");
const { cl } = await import("../../../src/client/session.ts");
const { YAW } = await import("../../../src/games/quake/constants.ts");
const snd = await import("../../../src/audio/output.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../src/wire/server.ts"
);
wireServerPorts({ ...noClientPorts, audio: snd.audioOutputPorts });
const { keyStringToKeynum } = await import(
  "../../../src/console/keys/tables.ts"
);
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);

cmd.cbufInit();

cmd.cmdInit();

// The response the tests below measure: each test starts from these, not
// from the defaults (IRONWAIL_JOY_DEFAULTS), so a change of default doesn't
// change every expected number
const JOY_CVARS = {
  joy_sensitivity_yaw: "140",
  joy_sensitivity_pitch: "150",
  joy_deadzone_look: "0.12",
  joy_deadzone_move: "0.15",
  joy_outer_threshold_look: "0",
  joy_outer_threshold_move: "0",
  joy_exponent: "1",
  joy_exponent_move: "1",
};

interface FakePad {
  id?: string;
  mapping?: string;
  index: number;
  connected: boolean;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
}

const pad: FakePad = {
  index: 0,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
};

// Runs one inMove with the sticks at the given axes; returns the move and
// the yaw change (cl_yawspeed 140, hostFrametime 1, gp_look_yaw 1)
function poll(axes: number[]) {
  pad.axes = axes;
  const move = { forwardmove: 0, sidemove: 0, upmove: 0 };
  cl.viewangles[YAW] = 0;
  input.inMove(move);
  return {
    forward: move.forwardmove,
    side: move.sidemove,
    yaw: cl.viewangles[YAW],
  };
}

const { cl_alwaysrun } = await import("../../../src/client/input.ts");

/** The cvar `name`, which must be registered */
function findCvar(name: string) {
  const v = cvar.cvarFindVar(name);
  if (v === null) throw new Error(`${name} not registered`);
  return v;
}

function withPad(settings: Partial<typeof JOY_CVARS>, fn: () => void) {
  const hadGetGamepads = Object.getOwnPropertyDescriptor(
    navigator,
    "getGamepads",
  );
  Object.defineProperty(navigator, "getGamepads", {
    value: () => [pad],
    configurable: true,
  });
  const oldFrametime = hostTiming.hostFrametime;
  const oldDest = keyState.keyDest;
  const oldYaw = cl.viewangles[YAW];
  const saved: [name: string, value: string][] = [];
  let alwaysrun: number | null = null;

  try {
    keyState.keyDest = keyCodes.key_game;
    hostTiming.hostFrametime = 1;
    for (const [name, value] of Object.entries({ ...JOY_CVARS, ...settings })) {
      saved.push([name, findCvar(name).string]);
      cvar.cvarSet(name, value);
    }
    // the stick walks at cl_forwardspeed: these test its shape, not running
    alwaysrun = cl_alwaysrun.value;
    cl_alwaysrun.value = 0;

    fn();
  } finally {
    for (const [name, value] of saved) cvar.cvarSet(name, value);
    if (alwaysrun !== null) cl_alwaysrun.value = alwaysrun;
    hostTiming.hostFrametime = oldFrametime;
    keyState.keyDest = oldDest;
    cl.viewangles[YAW] = oldYaw;
    if (hadGetGamepads) {
      Object.defineProperty(navigator, "getGamepads", hadGetGamepads);
    } else Reflect.deleteProperty(navigator, "getGamepads");
  }
}

// inInit registers web_input.ts's cvars
withInputDom(input, () => {});

// Ironwail in_sdl.c's defaults
const IRONWAIL_JOY_DEFAULTS = {
  joy_deadzone_look: "0.175",
  joy_deadzone_move: "0.175",
  joy_outer_threshold_look: "0.02",
  joy_outer_threshold_move: "0.02",
  joy_exponent: "2",
  joy_exponent_move: "2",
  joy_sensitivity_yaw: "240",
  joy_sensitivity_pitch: "130",
  joy_deadzone_trigger: "0.2",
};

Deno.test("gamepad cvars are registered with Ironwail's names and defaults", () => {
  for (const [name, value] of Object.entries(IRONWAIL_JOY_DEFAULTS)) {
    const v = cvar.cvarFindVar(name);
    if (v === null) throw new Error(`${name} not registered`);
    if (v.string !== value) {
      throw new Error(`${name} default: expected ${value}, got ${v.string}`);
    }
    if (v.archive !== true) throw new Error(`${name} not archived`);
  }
  // The port's own look scales, on the menu beside them, are saved too
  for (const name of ["gp_look_yaw", "gp_look_pitch"]) {
    const v = cvar.cvarFindVar(name);
    if (v === null) throw new Error(`${name} not registered`);
    if (v.archive !== true) throw new Error(`${name} not archived`);
  }
});

Deno.test("the pinned deadzone gives the per-axis response on a single axis", () => {
  withPad({}, () => {
    assertNear(
      poll([0, -0.1, 0, 0]).forward,
      0,
      1e-4,
      "inside the move deadzone",
    );
    // linear: ( 0.5 - 0.15 ) / 0.85 of cl_forwardspeed 200
    assertNear(
      poll([0, -0.5, 0, 0]).forward,
      200 * 0.35 / 0.85,
      1e-4,
      "half forward",
    );
    assertNear(poll([0, -1, 0, 0]).forward, 200, 1e-4, "full forward");
    // look: ( 0.5 - 0.12 ) / 0.88 of cl_yawspeed 140 per second
    assertNear(
      poll([0, 0, 0.5, 0]).yaw,
      -140 * 0.38 / 0.88,
      1e-4,
      "half right look",
    );
  });
});

Deno.test("the deadzone is radial: a diagonal inside it is ignored, a full diagonal is clamped to 1", () => {
  withPad({}, () => {
    // each axis 0.1 (inside 0.15) and the magnitude 0.141 too
    const small = poll([0.1, -0.1, 0, 0]);
    assertNear(small.forward, 0, 1e-4, "small diagonal: no forward");
    assertNear(small.side, 0, 1e-4, "small diagonal: no side");

    // a square-gate corner (1, 1) has magnitude 1.41: clamped to 1
    const corner = poll([1, -1, 0, 0]);
    assertNear(corner.forward, 200 * Math.SQRT1_2, 1e-4, "corner forward");
    // one speed both ways (QuakeSpasm IN_JoyMove), not cl_sidespeed
    assertNear(corner.side, 200 * Math.SQRT1_2, 1e-4, "corner side");
  });
});

Deno.test("joy_outer_threshold and joy_exponent shape the response", () => {
  withPad({
    joy_deadzone_move: "0.2",
    joy_outer_threshold_move: "0.2",
    joy_exponent_move: "2",
  }, () => {
    // ( 0.5 - 0.2 ) / ( 1 - 0.2 - 0.2 ) = 0.5, squared = 0.25
    assertNear(
      poll([0, -0.5, 0, 0]).forward,
      200 * 0.25,
      1e-4,
      "eased half push",
    );
    // 0.8 reaches the outer threshold: full scale
    assertNear(poll([0, -0.8, 0, 0]).forward, 200, 1e-4, "outer threshold");
  });

  withPad({
    joy_deadzone_look: "0.2",
    joy_outer_threshold_look: "0.2",
    joy_exponent: "2",
  }, () => {
    // the look stick has its own threshold and exponent
    assertNear(poll([0, 0, 0.5, 0]).yaw, -140 * 0.25, 1e-4, "eased half look");
    assertNear(
      poll([0, -0.5, 0, 0]).forward,
      200 * 0.35 / 0.85,
      1e-4,
      "move stick unchanged",
    );
  });

  withPad({ joy_deadzone_move: "-0.1" }, () => {
    // a negative deadzone must not turn a centred stick into NaN
    const idle = poll([0, 0, 0, 0]);
    assertNear(
      idle.forward,
      0,
      1e-4,
      "centred stick, negative deadzone: forward",
    );
    assertNear(idle.side, 0, 1e-4, "centred stick, negative deadzone: side");
  });

  withPad({ joy_deadzone_look: "0.5", joy_outer_threshold_look: "0.5" }, () => {
    // no room between the two: past the deadzone is full scale, not NaN
    assertNear(
      poll([0, 0, 0.6, 0]).yaw,
      -140,
      1e-4,
      "deadzone meets outer threshold",
    );
  });
});

// A fake context whose analyser always reads a signal of `amplitude`
class FakeContext {
  static last: FakeContext | null = null;

  state = "running";
  sampleRate = 44100;
  currentTime = 1;
  amplitude = 0;
  destination = {};

  constructor() {
    FakeContext.last = this;
  }

  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }

  createAnalyser() {
    return {
      fftSize: 2048,
      getFloatTimeDomainData: (out: Float32Array) => {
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

interface Effect {
  type: string;
  duration: number;
  strongMagnitude: number;
  weakMagnitude: number;
}

const effects: Effect[] = [];

let resets = 0;

const pad_rumble = {
  index: 0,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  vibrationActuator: {
    playEffect(type: string, params: Omit<Effect, "type">) {
      effects.push({ type, ...params });
      return Promise.resolve("complete");
    },
    reset() {
      resets++;
      return Promise.resolve("complete");
    },
  },
};

// the page, kept for its handlers and for those that read document
const page = makeInputDom();

/** The input handlers inInit registered on the page for `type`. */
function handlersFor(type: string) {
  return [page.document, page.window, page.body].flatMap((target) =>
    target.listeners.get(type) ?? []
  );
}

cmd.cbufInit();

cmd.cmdInit();

// inInit registers web_input.ts's cvars and lets inCommands run; do it once,
// with no inShutdown
withInputDom(input, () => {}, { dom: page, shutdown: false });

let connected = true;

// One monotonic clock for all the tests, as performance.now is
let clock = 1000;

// Runs fn with sound started on the fake context and the fake pad connected
function withPadAndSound(
  fn: (
    ctx: FakeContext,
    frame: () => void,
    step: (ms: number) => void,
  ) => void,
) {
  const oldPads = Object.getOwnPropertyDescriptor(navigator, "getGamepads");
  const oldDest = keyState.keyDest;
  const oldNow = performance.now;

  using _window = stubGlobal("window", {
    AudioContext: FakeContext,
    devicePixelRatio: 1,
    innerWidth: 640,
    innerHeight: 480,
    addEventListener() {},
    removeEventListener() {},
  });
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => connected ? [pad_rumble] : [],
  });
  performance.now = () => clock;

  let savedVolume: string | null = null;
  try {
    snd.sSetOutput(webAudioOutput);
    snd.sInit();
    // a saved volume (localStorage outlives a test run) must not decide this
    savedVolume = findCvar("volume").string;
    cvar.cvarSet("volume", "0.7");
    keyState.keyDest = keyCodes.key_game;
    const ctx = FakeContext.last;
    assertExists(ctx, "sound started on the fake context");
    // one frame: 60 ms of audio and wall clock
    const frame = () => {
      clock += 60;
      ctx.currentTime += 0.06;
      input.inCommands();
    };
    // an unplugged pad forgets it was the last device used
    connected = false;
    input.inCommands();
    connected = true;
    effects.length = 0;
    resets = 0;
    fn(ctx, frame, (ms) => {
      clock += ms;
      ctx.currentTime += ms / 1000;
      input.inCommands();
    });
  } finally {
    input.inClearAllStates();
    pad_rumble.axes = [0, 0, 0, 0];
    if (savedVolume !== null) cvar.cvarSet("volume", savedVolume);
    snd.sShutdown();
    performance.now = oldNow;
    keyState.keyDest = oldDest;
    if (oldPads) Object.defineProperty(navigator, "getGamepads", oldPads);
    else Reflect.deleteProperty(navigator, "getGamepads");
  }
}

// A stick push makes the pad the last device used
function useStick() {
  pad_rumble.axes = [0, -1, 0, 0];
  input.inMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
  pad_rumble.axes = [0, 0, 0, 0];
}

Deno.test("the level meter follows the output and divides the volume out", () => {
  withPadAndSound((ctx) => {
    const volume = findCvar("volume");
    const saved = volume.string;
    try {
      cvar.cvarSet("volume", "0.5");
      snd.sUpdateLevels(); // creates the analyser
      ctx.amplitude = 0.2;
      for (let i = 0; i < 20; i++) {
        ctx.currentTime += 0.05;
        snd.sUpdateLevels();
      }

      // Ironwail's level, |mono| * 0.5 / volume, once the envelopes settle
      const lo = snd.sGetLoFreqLevel();
      const hi = snd.sGetHiFreqLevel();
      assert(Math.abs(lo - 0.2) < 0.01, `lo ${lo}`);
      assert(Math.abs(hi - 0.2) < 0.01, `hi ${hi}`);

      ctx.state = "suspended";
      snd.sUpdateLevels();
      assert(snd.sGetLoFreqLevel() === 0, "silent context reads 0");
    } finally {
      cvar.cvarSet("volume", saved);
    }
  });
});

Deno.test("the two envelopes rise at the C's rates", () => {
  withPadAndSound((ctx) => {
    snd.sUpdateLevels(); // creates the analyser
    ctx.amplitude = 0.5;
    ctx.currentTime += 200 / ctx.sampleRate;
    snd.sUpdateLevels();

    // the level is 0.5 * 0.5 / 0.7; 200 samples of each filter from 0
    const target = 0.25 / 0.7;
    const lo = target * (1 - Math.pow(1 - 1e-3, 200));
    const hi = target * (1 - Math.pow(1 - 1e-2, 200));
    assert(Math.abs(snd.sGetLoFreqLevel() - lo) < 1e-4, "low envelope");
    assert(Math.abs(snd.sGetHiFreqLevel() - hi) < 1e-4, "high envelope");
  });
});

Deno.test("part-loud sound follows Ironwail's curve on each motor", () => {
  withPadAndSound((ctx, frame) => {
    ctx.amplitude = 0.35; // level 0.35 * 0.5 / 0.7 = 0.25
    useStick();
    for (let i = 0; i < 10; i++) frame();
    const e = effects.at(-1);
    assertExists(e, "no rumble");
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
  using _document = stubGlobal("document", page.document);
  const others = ["keydown", "keyup", "mouseup", "wheel", "pointerdown"];
  for (const type of others) {
    withPadAndSound((ctx, frame) => {
      ctx.amplitude = 0.7;
      useStick();
      for (let i = 0; i < 10; i++) frame();
      assert(effects.length > 0, "no rumble");
      const handlers = handlersFor(type);
      assert(handlers.length > 0, `no ${type} handler`);
      for (const handler of handlers) handler(event);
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
    for (const handler of handlersFor("mousemove")) {
      handler({ movementX: 5, movementY: 0, pointerType: "mouse" });
    }
    const count = effects.length;
    frame();
    assert(effects.length === count + 1, "mouse movement stopped the rumble");
  });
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
    assertExists(e, "no rumble");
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
    const rumble = findCvar("joy_rumble");
    const saved = rumble.string;
    try {
      ctx.amplitude = 0.7;
      useStick();
      for (let i = 0; i < 10; i++) frame();
      assert(effects.length > 0, "no rumble");

      input.inClearAllStates();
      assert(resets === 1, "clearing states must reset the actuator");

      cvar.cvarSet("joy_rumble", "0");
      const count = effects.length;
      for (let i = 0; i < 5; i++) frame();
      assert(effects.length === count, "rumbled with joy_rumble 0");
    } finally {
      cvar.cvarSet("joy_rumble", saved);
    }
  });
});

Deno.test("a pad without a vibration actuator is left alone", () => {
  const actuator = pad_rumble.vibrationActuator;
  Reflect.deleteProperty(pad_rumble, "vibrationActuator");
  try {
    withPadAndSound((ctx, frame) => {
      ctx.amplitude = 0.5;
      useStick();
      for (let i = 0; i < 5; i++) frame(); // reading a missing actuator throws
    });
  } finally {
    pad_rumble.vibrationActuator = actuator;
  }
});

Deno.test("while +altmodifier is held a bound pad button sends its _ALT key (Ironwail)", () => {
  const used = ["LSHOULDER", "ABUTTON", "ABUTTON_ALT", "BBUTTON"].map(
    (name) => keyStringToKeynum(name),
  );
  const [modifier, a, aAlt, b] = used;
  const saved = used.map((key) => keyState.keybindings[key]);
  const log: string[] = [];
  for (const name of ["plain", "alt", "b"]) {
    cmd.cmdAddCommand("+t_" + name, () => log.push("+" + name));
    cmd.cmdAddCommand("-t_" + name, () => log.push("-" + name));
  }
  const press = (index: number, down: boolean) => {
    pad.buttons[index] = { pressed: down, value: down ? 1 : 0 };
    log.length = 0;
    input.inCommands();
    cmd.cbufExecute();
    return log.join(" ");
  };
  try {
    withPad({}, () => {
      keyState.keybindings[modifier] = "+altmodifier";
      keyState.keybindings[a] = "+t_plain";
      keyState.keybindings[aAlt] = "+t_alt";
      keyState.keybindings[b] = "+t_b";

      press(4, true); // the left shoulder: +altmodifier
      assertEqual(press(0, true), "+alt", "A sends ABUTTON_ALT");
      assertEqual(press(1, true), "+b", "no B_ALT bind: BBUTTON");
      press(1, false);

      // releasing the modifier first still releases the key that went down
      press(4, false);
      assertEqual(press(0, false), "-alt", "ABUTTON_ALT released");

      assertEqual(press(0, true), "+plain", "A alone");
      press(0, false);
    });
  } finally {
    input.inClearAllStates();
    used.forEach((key, i) => keyState.keybindings[key] = saved[i]);
  }
});

Deno.test("the button after the standard 17 sends TOUCHPAD on Sony pads, else MISC1", () => {
  const used = ["MISC1", "TOUCHPAD", "TOUCHPAD_ALT", "ABUTTON"].map(
    (name) => keyStringToKeynum(name),
  );
  const [misc, touch, touchAlt, modifier] = used;
  const saved = used.map((key) => keyState.keybindings[key]);
  const { id, mapping } = pad;
  const log: string[] = [];
  for (const name of ["misc", "touch", "touchalt"]) {
    cmd.cmdAddCommand("+t_" + name, () => log.push(name));
    cmd.cmdAddCommand("-t_" + name, () => {});
  }
  const press = (index: number, down: boolean) => {
    pad.buttons[index] = { pressed: down, value: down ? 1 : 0 };
    log.length = 0;
    input.inCommands();
    cmd.cbufExecute();
    return log.join(" ");
  };
  const tap = (index: number) => {
    const sent = press(index, true);
    press(index, false);
    return sent;
  };
  try {
    withPad({}, () => {
      keyState.keybindings[misc] = "+t_misc";
      keyState.keybindings[touch] = "+t_touch";
      keyState.keybindings[touchAlt] = "+t_touchalt";
      keyState.keybindings[modifier] = "+altmodifier";
      pad.mapping = "standard";
      pad.id = "Xbox (STANDARD GAMEPAD Vendor: 045e Product: 0b13)";
      assertEqual(tap(17), "misc", "Share");
      pad.id = "DualSense (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)";
      assertEqual(tap(17), "touch", "touchpad click");
      press(0, true);
      assertEqual(tap(17), "touchalt", "with +altmodifier");
      press(0, false);
      pad.mapping = "";
      assertEqual(tap(17), "", "unknown layout");
    });
  } finally {
    input.inClearAllStates();
    Object.assign(pad, { id, mapping });
    delete pad.buttons[17];
    used.forEach((key, i) => keyState.keybindings[key] = saved[i]);
  }
});

Deno.test("a bound d-pad direction sends DPAD_*, an unbound one its arrow key", () => {
  const used = [
    "DPAD_UP",
    "DPAD_UP_ALT",
    "UPARROW",
    "DOWNARROW",
    "ABUTTON",
  ].map((name) => keyStringToKeynum(name));
  const [dpadUp, dpadUpAlt, up, down, modifier] = used;
  const saved = used.map((key) => keyState.keybindings[key]);
  const log: string[] = [];
  for (const name of ["dpad", "dpadalt", "up", "down"]) {
    cmd.cmdAddCommand("+d_" + name, () => log.push(name));
    cmd.cmdAddCommand("-d_" + name, () => {});
  }
  const press = (index: number, isDown: boolean) => {
    pad.buttons[index] = { pressed: isDown, value: isDown ? 1 : 0 };
    log.length = 0;
    input.inCommands();
    cmd.cbufExecute();
    return log.join(" ");
  };
  const tap = (index: number) => {
    const sent = press(index, true);
    press(index, false);
    return sent;
  };
  try {
    withPad({}, () => {
      keyState.keybindings[dpadUp] = "";
      keyState.keybindings[dpadUpAlt] = "";
      keyState.keybindings[up] = "+d_up";
      keyState.keybindings[down] = "+d_down";
      keyState.keybindings[modifier] = "+altmodifier";
      assertEqual(tap(12), "up", "unbound");
      keyState.keybindings[dpadUp] = "+d_dpad";
      assertEqual(tap(12), "dpad", "bound");
      assertEqual(tap(13), "down", "the others keep their arrows");
      keyState.keybindings[dpadUpAlt] = "+d_dpadalt";
      press(0, true);
      assertEqual(tap(12), "dpadalt", "with +altmodifier");
      press(0, false);
    });
  } finally {
    input.inClearAllStates();
    used.forEach((key, i) => keyState.keybindings[key] = saved[i]);
  }
});

Deno.test("while the keys menu waits for a key, a pad button sends its own", () => {
  const { menuBindGrab, keyEvent } = inWebPort;
  const sent: number[] = [];
  const tap = (index: number) => {
    sent.length = 0;
    for (const isDown of [true, false]) {
      pad.buttons[index] = { pressed: isDown, value: isDown ? 1 : 0 };
      input.inCommands();
    }
    return sent.join();
  };
  const name = (key: string) => String(keyStringToKeynum(key));
  try {
    withPad({}, () => {
      inWebPort.keyEvent = (key, down) => down && sent.push(key);
      keyState.keyDest = keyCodes.key_menu;
      assertEqual(tap(0), name("ENTER"), "A moves the menu");
      inWebPort.menuBindGrab = () => true;
      assertEqual(tap(0), name("ABUTTON"), "A");
      assertEqual(tap(12), name("DPAD_UP"), "d-pad");
      assertEqual(tap(10), name("LTHUMB"), "stick click");
      assertEqual(tap(9), name("ESCAPE"), "Start still cancels");
    });
  } finally {
    Object.assign(inWebPort, { menuBindGrab, keyEvent });
    input.inClearAllStates();
  }
});

Deno.test("while the page has the pad the game gets nothing, nor what is held as it ends", () => {
  const { keyEvent } = inWebPort;
  const sent: string[] = [];
  const press = (index: number, isDown: boolean) =>
    pad.buttons[index] = { pressed: isDown, value: isDown ? 1 : 0 };
  const frame = () => {
    sent.length = 0;
    input.inCommands();
    return sent.join(" ");
  };
  const [enter, escape] = ["ENTER", "ESCAPE"].map((k) => keyStringToKeynum(k));
  let taken = 0;
  try {
    withPad({}, () => {
      inWebPort.keyEvent = (key, down) => sent.push((down ? "+" : "-") + key);
      keyState.keyDest = keyCodes.key_menu;
      press(0, true);
      assertEqual(frame(), "+" + enter, "A opens the panel");

      padNav.take = (gp) => {
        assertEqual(gp, pad, "the pad");
        taken++;
      };
      assertEqual(frame(), "-" + enter, "let go for the game");
      press(0, false);
      press(13, true);
      press(1, true);
      assertEqual(frame(), "", "the D-pad and B");
      assertEqual(taken, 2, "once a frame");
      keyState.keyDest = keyCodes.key_game;
      assertEqual(poll([0, -1, 1, 0]).forward, 0, "nor the sticks");
      keyState.keyDest = keyCodes.key_menu;

      // closed with B and the D-pad held, and A down since the last poll
      padNav.take = null;
      press(0, true);
      assertEqual(frame(), "", "held as it closes");
      assertEqual(frame(), "", "still held");
      for (const index of [0, 1, 13]) press(index, false);
      assertEqual(frame(), "", "let go");
      press(1, true);
      assertEqual(frame(), "+" + escape, "the next press is the game's");
    });
  } finally {
    padNav.take = null;
    inWebPort.keyEvent = keyEvent;
    for (const index of [0, 1, 13]) press(index, false);
    pad.axes = [0, 0, 0, 0];
    input.inClearAllStates();
  }
});

Deno.test("a button held as the states are cleared sends its key up, then nothing until it is pressed again", () => {
  const { keyEvent } = inWebPort;
  const { mapping } = pad;
  const sent: string[] = [];
  const press = (index: number, isDown: boolean) =>
    pad.buttons[index] = { pressed: isDown, value: isDown ? 1 : 0 };
  const frame = () => {
    sent.length = 0;
    input.inCommands();
    return sent.join(" ");
  };
  // A to the right stick's click, the D-pad and the button after the standard 17
  const indices = [...Array(16).keys(), 17];
  try {
    withPad({}, () => {
      inWebPort.keyEvent = (key, down) => sent.push((down ? "+" : "-") + key);
      pad.mapping = "standard";
      for (const index of indices) {
        keyState.keyDest = keyCodes.key_game;
        press(index, true);
        const down = frame();
        assert(/^\+\d+$/.test(down), `button ${index} sends a key: ${down}`);

        sent.length = 0;
        input.inClearAllStates();
        assert(sent.includes(down.replace("+", "-")), `${index}: key up`);

        assertEqual(frame(), "", `${index}: still held`);
        // Start opened the menu, which cleared the states
        keyState.keyDest = keyCodes.key_menu;
        assertEqual(frame(), "", `${index}: held in the menu`);
        // cleared again while held off (blur, then the page is hidden)
        input.inClearAllStates();
        assertEqual(frame(), "", `${index}: after a second clear`);
        keyState.keyDest = keyCodes.key_game;
        press(index, false);
        assertEqual(frame(), "", `${index}: let go`);

        press(index, true);
        assertEqual(frame(), down, `${index}: the next press`);
        press(index, false);
        assertEqual(frame(), down.replace("+", "-"), `${index}: its release`);
      }
    });
  } finally {
    inWebPort.keyEvent = keyEvent;
    pad.mapping = mapping;
    for (const index of indices) press(index, false);
    delete pad.buttons[17];
    input.inCommands();
  }
});

Deno.test("joy_sensitivity_yaw sets the look speed, joy_swapmovelook swaps the sticks", () => {
  const sens = cvar.cvarFindVar("joy_sensitivity_yaw");
  const swap = cvar.cvarFindVar("joy_swapmovelook");
  if (sens === null || swap === null) throw new Error("cvars not registered");
  assertEqual(sens.string, "240", "Ironwail's look speed");
  assertEqual(swap.string, "0", "default sticks");

  const oldSens = sens.string;
  const oldSwap = swap.string;
  try {
    withPad({}, () => {
      cvar.cvarSet("joy_sensitivity_yaw", "240");
      assertNear(poll([0, 0, 1, 0]).yaw, -240, 1e-4, "joy_sensitivity_yaw 240");

      cvar.cvarSet("joy_sensitivity_yaw", "140");
      cvar.cvarSet("joy_swapmovelook", "1");
      assertNear(poll([0, 0, 0, -1]).forward, 200, 1e-4, "right stick moves");
      assertNear(poll([1, 0, 0, 0]).yaw, -140, 1e-4, "left stick looks");
    });
  } finally {
    cvar.cvarSet("joy_sensitivity_yaw", oldSens);
    cvar.cvarSet("joy_swapmovelook", oldSwap);
  }
});

Deno.test("joy_invert flips the look stick's pitch", async () => {
  const { PITCH } = await import("../../../src/games/quake/constants.ts");
  const invert = cvar.cvarFindVar("joy_invert");
  if (invert === null) throw new Error("joy_invert not registered");
  assertEqual(invert.string, "0", "default");

  const oldInvert = invert.string;
  const oldPitch = cl.viewangles[PITCH];
  try {
    withPad({}, () => {
      cl.viewangles[PITCH] = 0;
      poll([0, 0, 0, 0.5]); // short of cl_minpitch / cl_maxpitch
      const normal = cl.viewangles[PITCH];
      assert(normal !== 0, "the stick pitched the view");

      cvar.cvarSet("joy_invert", "1");
      cl.viewangles[PITCH] = 0;
      poll([0, 0, 0, 0.5]); // short of cl_minpitch / cl_maxpitch
      assertNear(cl.viewangles[PITCH], -normal, 1e-4, "inverted pitch");
    });
  } finally {
    cvar.cvarSet("joy_invert", oldInvert);
    cl.viewangles[PITCH] = oldPitch;
  }
});

Deno.test("the left stick moves at one speed: +speed XOR cl_alwaysrun runs at the server's maxspeed", async () => {
  const { clientMovevars } = await import(
    "../../../src/client/predict/movevars.ts"
  );
  const { inSpeed, cl_alwaysrun } = await import(
    "../../../src/client/input.ts"
  );
  const { cl_forwardspeed } = await import("../../../src/client/cvars.ts");
  const old = [
    clientMovevars.maxspeed,
    inSpeed.state,
    cl_alwaysrun.value,
    cl_forwardspeed.value,
  ];
  try {
    withPad({}, () => {
      clientMovevars.maxspeed = 320;
      // Browser defaults before (400, off) and after (200, on) the change
      for (const [fwd, always] of [[200, 0], [200, 1], [400, 0], [400, 1]]) {
        cl_forwardspeed.value = fwd;
        cl_alwaysrun.value = always;
        for (const held of [0, 1]) {
          inSpeed.state = held;
          const running = (held === 1) !== (always === 1);
          const want = running ? 320 : fwd;
          const tag =
            ` (cl_forwardspeed ${fwd}, alwaysrun ${always}, +speed ${held})`;
          const m = poll([1, -1, 0, 0]);
          assertNear(m.forward, want * Math.SQRT1_2, 1e-3, "forward" + tag);
          assertNear(m.side, want * Math.SQRT1_2, 1e-3, "side" + tag);
        }
      }

      // The server's maxspeed isn't known yet: run at the key's multiple
      clientMovevars.maxspeed = 0;
      cl_forwardspeed.value = 200;
      cl_alwaysrun.value = 1;
      inSpeed.state = 0;
      assertNear(poll([0, -1, 0, 0]).forward, 400, 1e-3, "maxspeed 0");
    });
  } finally {
    [clientMovevars.maxspeed, inSpeed.state, cl_alwaysrun.value] = old;
    cl_forwardspeed.value = old[3];
  }
});

Deno.test("sticks and the mouse turn nothing in a paused game or outside it", () => {
  withPad({}, () => {
    const oldPaused = cl.paused;
    const oldDest = keyState.keyDest;
    try {
      assertNear(poll([0, 0, 1, 0]).yaw, -140, 1e-4, "turns in game");

      cl.paused = 1;
      const held = poll([1, -1, 1, 0]);
      assertNear(held.yaw, 0, 1e-6, "paused: no turn");
      assertNear(held.forward, 0, 1e-6, "paused: no move");
      cl.paused = 0;

      for (const dest of [keyCodes.key_message, keyCodes.key_console]) {
        keyState.keyDest = dest;
        assertNear(poll([0, 0, 1, 0]).yaw, 0, 1e-6, "keyDest " + dest);
      }
    } finally {
      cl.paused = oldPaused;
      keyState.keyDest = oldDest;
    }
  });
});
