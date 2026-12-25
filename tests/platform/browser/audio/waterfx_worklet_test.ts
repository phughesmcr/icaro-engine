// Tests for the underwater sound filter, ported from Ironwail: snd_dma.c
// S_UnderwaterIntensityForContents, snd_mix.c S_SetUnderwaterIntensity and
// sUnderwaterFilter (run here in an AudioWorklet, waterfx_worklet.ts).

import {
  assertEqual,
  assertExists,
  assertNear,
} from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import type { SoundListener } from "../../../../src/audio/sound_listener.ts";
import { webAudioOutput } from "../../../../src/platform/browser/audio/web_audio_device.ts";
import { makeBrushModel } from "../../../support/brush_model.ts";
const cmd = await import("../../../../src/console/cmd.ts");
const cvar = await import("../../../../src/console/cvar.ts");
const bsp = await import("../../../../src/sim/model/bspfile.ts");
const snd_dma = await import("../../../../src/audio/output.ts");
const worklet = await import(
  "../../../../src/platform/browser/audio/waterfx_worklet.ts"
);
const { cl } = await import("../../../../src/client/session.ts");
const { cls } = await import("../../../../src/client/session.ts");
const { ca_connected, ca_disconnected } = await import(
  "../../../../src/host/client_port.ts"
);
const { clListener } = await import("../../../../src/client/frame.ts");
const cl_main = await import("../../../../src/client/connection.ts");
const { clParseStuffText } = await import(
  "../../../../src/client/net/parse/stufftext.ts"
);
await import("../../../support/client_calls.ts");

cmd.cbufInit();
cmd.cmdInit();

const zero = new Float32Array(3);
const world = makeBrushModel({ root: { contents: bsp.CONTENTS_EMPTY } });

/** Puts the world's one leaf in `contents` */
function setContents(contents: number): void {
  assertExists(world.leafs);
  world.leafs.contents[1] = contents;
}

/** A listener a test can move */
type TestListener = {
  -readonly [K in keyof SoundListener]: SoundListener[K];
};

// Runs fn with a listener in a one-leaf world, from a dry filter
function withListener(fn: (listener: TestListener) => void): void {
  const listener: TestListener = {
    origin: zero,
    forward: zero,
    right: zero,
    up: zero,
    viewentity: 0,
    worldmodel: world,
    frametime: 1,
    forceunderwater: false,
  };
  snd_dma.sSetListener(listener);
  try {
    snd_dma.sSetUnderwaterIntensity(0);
    fn(listener);
  } finally {
    listener.frametime = 1;
    snd_dma.sSetUnderwaterIntensity(0);
    snd_dma.sSetListener(null);
    setContents(bsp.CONTENTS_EMPTY);
  }
}

class FakeNode {
  readonly outputs: unknown[] = [];

  connect(node: unknown) {
    this.outputs.push(node);
  }
  disconnect() {
    this.outputs.length = 0;
  }
}

class FakeGain extends FakeNode {
  readonly gain = { value: 1 };
}

const contexts: FakeAudioContext[] = [];

class FakeAudioContext {
  readonly state = "running";
  readonly sampleRate = 48000;
  readonly destination = {};
  readonly currentTime = 0;
  readonly gains: FakeGain[] = [];
  /** the URLs of the worklet modules added */
  readonly modules: string[] = [];
  readonly audioWorklet = {
    addModule: (url: string) => {
      this.modules.push(url);
      return Promise.resolve();
    },
  };
  /** the underwater filter's node, once the module has loaded */
  filter: FakeAudioWorkletNode | null = null;

  constructor() {
    contexts.push(this);
  }
  createGain() {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createChannelMerger() {
    return new FakeNode();
  }
  suspend() {
    return Promise.resolve();
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

class FakeAudioWorkletNode extends FakeNode {
  readonly name: string;
  readonly alpha = { value: 1 };
  readonly parameters = new Map([["alpha", this.alpha]]);
  onprocessorerror: (() => void) | null = null;

  constructor(context: FakeAudioContext, name: string) {
    super();
    this.name = name;
    context.filter = this;
  }
}

// Runs fn with sound started on a fake context with an AudioWorklet
async function withSound(
  fn: (ctx: FakeAudioContext, filter: FakeAudioWorkletNode) => void,
): Promise<void> {
  using _window = stubGlobal("window", { AudioContext: FakeAudioContext });
  using _node = stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    // the module's promise chain
    await new Promise((resolve) => setTimeout(resolve, 0));
    const ctx = contexts.at(-1);
    assertExists(ctx, "a context was made");
    assertExists(ctx.filter, "the filter was made");
    fn(ctx, ctx.filter);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
  }
}

// the cvar's value on the context's rate: the same cutoff as Ironwail's
// 44100 Hz mix
function contextAlpha(intensity: number): number {
  return 1 - Math.pow(1 - Math.pow(12, -intensity), 44100 / 48000);
}

Deno.test("underwater intensity per contents", () => {
  const cases = [
    [bsp.CONTENTS_EMPTY, 0],
    [bsp.CONTENTS_SOLID, 0],
    [bsp.CONTENTS_SKY, 0],
    [bsp.CONTENTS_WATER, 1],
    [bsp.CONTENTS_SLIME, 1],
    [bsp.CONTENTS_LAVA, 1],
  ];
  for (const [contents, intensity] of cases) {
    assertEqual(
      snd_dma.sUnderwaterIntensityForContents(contents),
      intensity,
      `contents ${contents}`,
    );
  }
});

Deno.test("underwater intensity ramps at 4 a second, scaled by snd_waterfx", async () => {
  await withSound((_ctx, { alpha }) => {
    const old = cvar.cvarVariableString("snd_waterfx");
    assertEqual(old, "1", "snd_waterfx default");
    assertEqual(
      cvar.cvarFindVar("snd_waterfx")?.archive,
      true,
      "snd_waterfx archived",
    );
    try {
      withListener((listener) => {
        listener.frametime = 0.1;

        for (const expected of [0.4, 0.8, 1, 1]) {
          snd_dma.sSetUnderwaterIntensity(1);
          assertNear(snd_dma.sGetUnderwaterIntensity(), expected, 1e-9, "up");
          assertNear(
            alpha.value,
            contextAlpha(expected),
            1e-9,
            "alpha going up",
          );
        }
        for (const expected of [0.6, 0.2, 0, 0]) {
          snd_dma.sSetUnderwaterIntensity(0);
          assertNear(
            snd_dma.sGetUnderwaterIntensity(),
            expected,
            1e-9,
            "down",
          );
        }
        assertEqual(alpha.value, 1, "dry again");

        listener.frametime = 1;
        // clamped to 0..2
        for (
          const [value, expected] of [["0.5", 0.5], ["5", 2], [
            "-1",
            0,
          ]] as const
        ) {
          cvar.cvarSet("snd_waterfx", value);
          snd_dma.sSetUnderwaterIntensity(1);
          assertNear(
            snd_dma.sGetUnderwaterIntensity(),
            expected,
            1e-9,
            `snd_waterfx ${value}`,
          );
        }
      });
    } finally {
      cvar.cvarSet("snd_waterfx", old);
    }
  });
});

Deno.test("S_Update filters while the listener's leaf is a liquid", async () => {
  await withSound(() => {
    const oldLevel = cvar.cvarVariableString("ambient_level");
    try {
      withListener((listener) => {
        const update = () => snd_dma.sUpdate(zero, zero, zero, zero);

        setContents(bsp.CONTENTS_WATER);
        update();
        assertEqual(snd_dma.sGetUnderwaterIntensity(), 1, "under water");

        setContents(bsp.CONTENTS_EMPTY);
        update();
        assertEqual(snd_dma.sGetUnderwaterIntensity(), 0, "out of it");

        // the filter doesn't depend on the ambient sounds
        cvar.cvarSet("ambient_level", "0");
        setContents(bsp.CONTENTS_LAVA);
        update();
        assertEqual(snd_dma.sGetUnderwaterIntensity(), 1, "ambient_level 0");

        listener.worldmodel = null;
        update();
        assertEqual(snd_dma.sGetUnderwaterIntensity(), 0, "no world");
      });
    } finally {
      cvar.cvarSet("ambient_level", oldLevel);
    }
  });
});

Deno.test("S_Update filters in any leaf while the server forces it", async () => {
  await withSound(() => {
    withListener((listener) => {
      const update = () => snd_dma.sUpdate(zero, zero, zero, zero);

      listener.forceunderwater = true;
      update();
      assertEqual(snd_dma.sGetUnderwaterIntensity(), 1, "forced, dry leaf");

      listener.forceunderwater = false;
      update();
      assertEqual(snd_dma.sGetUnderwaterIntensity(), 0, "force cleared");

      // disconnected: no world, no filter
      listener.forceunderwater = true;
      listener.worldmodel = null;
      update();
      assertEqual(snd_dma.sGetUnderwaterIntensity(), 0, "no world");
    });
  });
});

Deno.test('"//v_water" sets and clears cl.forceunderwater', () => {
  const old = cl.forceunderwater;
  try {
    const stuff = (text: string, expected: boolean, message: string) => {
      clParseStuffText(text);
      assertEqual(cl.forceunderwater, expected, message);
      assertEqual(clListener.forceunderwater, expected, message + " (sound)");
    };
    cl.forceunderwater = false;
    stuff("//v_water 1\n", true, "set");
    stuff("//v_water\n", true, "no argument leaves it");
    stuff("//v_water 0\n", false, "cleared");
    // a line split over two svc_stufftexts, any case, any nonzero number
    stuff("//V_WATER ", false, "not a whole line yet");
    stuff("2\n", true, "split line");
    stuff("//v_water off\n", false, "atoi of a word is 0");

    cl.forceunderwater = true;
    cl_main.clClearState();
    assertEqual(cl.forceunderwater, false, "cleared with the client state");
  } finally {
    cl.forceunderwater = old;
  }
});

Deno.test("the client's listener has no world unless connected", () => {
  const oldState = cls.state;
  const oldWorld = cl.worldmodel;
  try {
    cl.worldmodel = world;
    cls.state = ca_connected;
    assertEqual(clListener.worldmodel, world, "connected");
    cls.state = ca_disconnected;
    assertEqual(clListener.worldmodel, null, "disconnected");
  } finally {
    cls.state = oldState;
    cl.worldmodel = oldWorld;
  }
});

Deno.test("the filter sits between the sound effects and the output", async () => {
  await withSound((ctx, filter) => {
    assertEqual(ctx.modules.length, 1, "module loaded");
    assertEqual(
      ctx.modules[0].endsWith("/src/platform/browser/audio/waterfx_worklet.ts"),
      true,
      "module URL",
    );
    assertEqual(filter.name, worklet.WATERFX_PROCESSOR_NAME, "processor");
    const master = ctx.gains[0];
    assertEqual(master.outputs.length, 1, "one output from masterGain");
    assertEqual(master.outputs[0], filter, "into the filter");
    assertEqual(filter.outputs[0], ctx.destination, "then out");
  });
});

Deno.test("a filter that fails is taken out, so sound effects stay audible", async () => {
  await withSound((ctx, filter) => {
    const master = ctx.gains[0];
    assertExists(filter.onprocessorerror);
    filter.onprocessorerror();
    assertEqual(master.outputs.length, 1, "one way out");
    assertEqual(master.outputs[0], ctx.destination, "straight to the output");
    assertEqual(filter.outputs.length, 0, "the filter is disconnected");

    withListener(() => snd_dma.sSetUnderwaterIntensity(1));
    assertEqual(filter.alpha.value, 1, "and left alone");
  });
});

Deno.test("S_UnderwaterFilter is Ironwail's one-pole low-pass", () => {
  const alpha = 1 / 12;
  const accum = new Float64Array(2);
  const input = new Float32Array([1, 1, -0.5, 0.25]);
  const output = new Float32Array(4);

  let a = 0;
  worklet.sUnderwaterFilter(accum, 0, input, output, 4, alpha);
  for (let i = 0; i < 4; i++) {
    a += alpha * (input[i] - a);
    assertEqual(output[i], Math.fround(a), `sample ${i}`);
  }
  assertEqual(accum[0], a, "carried over");
  assertEqual(accum[1], 0, "the other side");

  // nothing playing: the tail rings out
  worklet.sUnderwaterFilter(accum, 0, null, output, 4, alpha);
  assertEqual(output[0], Math.fround(a + alpha * (0 - a)), "tail");

  // zero intensity: untouched, and accum follows the last sample
  worklet.sUnderwaterFilter(accum, 0, input, output, 4, 1);
  for (let i = 0; i < 4; i++) assertEqual(output[i], input[i], "dry");
  assertEqual(accum[0], 0.25, "accum follows");
});
