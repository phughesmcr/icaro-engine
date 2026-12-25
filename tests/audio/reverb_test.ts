// The reverbs a client program sets up (reverb.ts): the properties it
// writes, the impulse responses made from them and the slot that is heard.

import {
  assert,
  assertEqual,
  assertInstanceOf,
  assertJson,
} from "../support/assert.ts";
import { FakeGain, withSound } from "../support/fake_audio.ts";
import { webAudioNodes } from "../../src/platform/browser/audio/web_audio_device.ts";
import {
  REVERB_FLOATS,
  REVERB_MAX_SECONDS,
  REVERB_MAX_SLOTS,
  sReverbAudible,
  sReverbClear,
  sReverbImpulse,
  sReverbParse,
  sReverbPicked,
  sReverbSelect,
  sReverbSetup,
} from "../../src/audio/reverb.ts";

/** The struct's bytes with some fields set: decay time, gain, late gain */
function props({ decay = 1.5, gain = 0.3, late = 1, refl = 0.5 } = {}) {
  const floats = new Float32Array(REVERB_FLOATS);
  floats[0] = 1; // density
  floats[2] = gain;
  floats[5] = decay;
  floats[6] = 1;
  floats[8] = refl;
  floats[9] = 0.01;
  floats[13] = late;
  floats[14] = 0.01;
  return new Uint8Array(floats.buffer);
}

const SIZE = REVERB_FLOATS * 4;

function energy(ir: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += ir[i] * ir[i];
  return sum;
}

Deno.test("properties are read as the struct, short ones with zeros after", () => {
  const full = sReverbParse(props(), SIZE);
  assertEqual(full[5], Math.fround(1.5));
  assertEqual(full[13], 1);

  const short = sReverbParse(props(), 12);
  assertEqual(short[0], 1);
  assertEqual(short[2], Math.fround(0.3));
  assertEqual(short[5], 0);

  // longer than the struct is cut; a NaN is zero; the last field is an int
  const bytes = new Uint8Array(SIZE + 40).fill(0xff);
  const view = new DataView(bytes.buffer);
  view.setFloat32(0, 0.5, true);
  view.setInt32(26 * 4, 1, true);
  const cut = sReverbParse(bytes, bytes.length);
  assertEqual(cut.length, REVERB_FLOATS);
  assertEqual(cut[0], 0.5);
  assertEqual(cut[1], 0);
  assertEqual(cut[26], 1);
});

Deno.test("a reverb with no decay or no gain makes no sound", () => {
  assertEqual(sReverbAudible(sReverbParse(props(), SIZE)), true);
  assertEqual(sReverbAudible(sReverbParse(props({ decay: 0 }), SIZE)), false);
  assertEqual(sReverbAudible(sReverbParse(props({ gain: 0 }), SIZE)), false);
  assertEqual(
    sReverbAudible(sReverbParse(props({ late: 0, refl: 0 }), SIZE)),
    false,
  );
  assertEqual(sReverbAudible(new Float32Array(REVERB_FLOATS)), false);
});

Deno.test("the impulse response is the same every time, decays and is cut", () => {
  const p = sReverbParse(props({ decay: 1.5 }), SIZE);
  const [left, right] = sReverbImpulse(p, 48000);
  const [again] = sReverbImpulse(p, 48000);
  assertJson([...left.subarray(0, 4800)], [...again.subarray(0, 4800)]);
  assert(
    left.some((v, i) => v !== right[i]),
    "both sides the same",
  );
  const n = left.length;
  assert(n <= REVERB_MAX_SECONDS * 48000, "too long");
  assert(
    energy(left, 0, n >> 1) > 4 * energy(left, n >> 1, n),
    "does not die away",
  );
  assertEqual(left[n - 1], 0);

  const long = sReverbParse(props({ decay: 20 }), SIZE);
  assertEqual(
    sReverbImpulse(long, 48000)[0].length,
    REVERB_MAX_SECONDS * 48000,
  );
});

Deno.test("a slot out of range is refused and a setup changes what is heard", () => {
  assertEqual(sReverbSetup(-1, props(), SIZE), false);
  assertEqual(sReverbSetup(REVERB_MAX_SLOTS, props(), SIZE), false);
  assertEqual(sReverbSetup(1.5, props(), SIZE), false);
  assertEqual(sReverbSetup(REVERB_MAX_SLOTS - 1, props(), SIZE), true);
  sReverbClear();
});

Deno.test("the slot a program picks fades in beside the master gain", () => {
  withSound((ctx) => {
    const master = webAudioNodes()?.masterGain;
    assertInstanceOf(master, FakeGain);
    // nothing is set up for slot 7, and 0 is none
    sReverbSelect(0);
    sReverbSelect(7);
    assertEqual(ctx.convolvers.length, 0);
    assertEqual(sReverbPicked(), 0);

    sReverbSetup(7, props(), SIZE);
    sReverbSelect(7);
    assertEqual(sReverbPicked(), 7);
    const first = ctx.convolvers[0];
    assertEqual(first.normalize, false);
    assertEqual(first.buffer?.channels.length, 2);
    assert(master.outputs.some(([node]) => node === first), "not tapped");
    const wet = first.outputs[0][0];
    assertEqual(wet.gain.value, 1);
    assertEqual(wet.outputs[0][0], ctx.destination);

    // picked again every frame: no new convolver
    sReverbSelect(7);
    assertEqual(ctx.convolvers.length, 1);

    // another slot: the first fades out and goes once the fade is over
    sReverbSetup(8, props({ decay: 0.8 }), SIZE);
    sReverbSelect(8);
    assertEqual(ctx.convolvers.length, 2);
    assertEqual(wet.gain.value, 0);
    assertEqual(first.outputs.length, 1);
    ctx.currentTime = 5;
    sReverbSelect(8);
    assertEqual(first.outputs.length, 0);

    // new properties for the slot that is heard: a new response
    sReverbSetup(8, props({ decay: 2.5 }), SIZE);
    sReverbSelect(8);
    assertEqual(ctx.convolvers.length, 3);

    // none: it fades, then the graph is empty
    sReverbSelect(0);
    assertEqual(sReverbPicked(), 0);
    ctx.currentTime = 10;
    sReverbSelect(0);
    assertEqual(ctx.convolvers[2].outputs.length, 0);
    sReverbClear();
  });
});

Deno.test("slot 1 is FTEQW's underwater reverb until a program changes it", () => {
  withSound((ctx) => {
    sReverbSelect(1);
    assertEqual(sReverbPicked(), 1);
    assertEqual(ctx.convolvers.length, 1);
    // cleared by the program's unload: back to the default, graph dropped
    sReverbClear();
    assertEqual(sReverbPicked(), 0);
    assertEqual(ctx.convolvers[0].outputs.length, 0);
    sReverbSetup(1, null, 0);
    sReverbSelect(1);
    assertEqual(sReverbPicked(), 0);
    sReverbClear();
  });
});

Deno.test("with no sound a pick is nothing", () => {
  sReverbSetup(3, props(), SIZE);
  sReverbSelect(3);
  assertEqual(sReverbPicked(), 0);
  sReverbClear();
});
