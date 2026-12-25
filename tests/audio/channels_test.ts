// Sound with a fake AudioContext set up for the whole file (output.ts,
// sample_cache.ts): the cache rate (pitch), channel limits and ambient silencing.

import { assertEqual, assertExists } from "../support/assert.ts";
import { addFakePack, makeWav, withSound } from "../support/fake_audio.ts";
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
import { soundState } from "../../src/audio/output.ts";
import { makeBrushModel } from "../support/brush_model.ts";
const sound = await import("../../src/audio/channels.ts");
const { AMBIENT_WATER, NUM_AMBIENTS } = await import(
  "../../src/sim/model/bspfile.ts"
);
const snd_dma = await import("../../src/audio/output.ts");
const snd_mem = await import("../../src/audio/sample_cache.ts");
const { cl } = await import("../../src/client/session.ts");

cmd.cbufInit();
cmd.cmdInit();

addFakePack([
  { name: "sound/test/tone11.wav", data: makeWav(1000) },
  { name: "sound/test/tone22.wav", data: makeWav(1000, { rate: 22050 }) },
  { name: "sound/ambience/water1.wav", data: makeWav(400, { loopstart: 0 }) },
  { name: "sound/ambience/wind2.wav", data: makeWav(400, { loopstart: 0 }) },
]);

// PITCH AND LIMITS

Deno.test("sounds are cached at 11025 Hz whatever the device rate, so pitch is exact", () => {
  withSound((ctx) => {
    // 11 kHz source: kept sample for sample
    const sfx11 = snd_dma.sPrecacheSound("test/tone11.wav");
    assertExists(sfx11);
    const sc11 = snd_mem.sLoadSound(sfx11);
    assertExists(sc11);
    assertEqual(sc11.length, 1000, "11 kHz length");
    for (let i = 0; i < 1000; i++) {
      if (sc11.data[i] !== (i & 0xff)) {
        throw new Error(`11 kHz sample ${i} changed: ${sc11.data[i]}`);
      }
    }

    // 22 kHz source: C decimates by exactly 2
    const sfx22 = snd_dma.sPrecacheSound("test/tone22.wav");
    assertExists(sfx22);
    const sc22 = snd_mem.sLoadSound(sfx22);
    assertExists(sc22);
    assertEqual(sc22.length, 500, "22 kHz decimated length");
    assertEqual(sc22.data[1], 2, "22 kHz takes every other sample");

    // the AudioBuffer is built at the cache rate; Web Audio resamples it,
    // so 1000 samples last 1000 / 11025 s on a 48 kHz device
    snd_dma.sStartSound(cl.viewentity, 1, sfx11, new Float32Array(3), 1, 1);
    assertEqual(ctx.buffers.length, 1, "buffer created");
    assertEqual(ctx.buffers[0].sampleRate, 11025, "buffer rate");
    assertEqual(ctx.buffers[0].length, 1000, "buffer length");
  });
});

Deno.test("channel limits: 128 dynamic channels and 1024 in all, as in QuakeSpasm", () => {
  assertEqual(sound.MAX_DYNAMIC_CHANNELS, 128, "MAX_DYNAMIC_CHANNELS");
  assertEqual(sound.MAX_CHANNELS, 1024, "MAX_CHANNELS");

  const D = sound.MAX_DYNAMIC_CHANNELS;
  withSound(() => {
    assertEqual(
      soundState.totalChannels,
      NUM_AMBIENTS + D,
      "statics start after the dynamic channels",
    );

    // more static sounds than WinQuake's 116 slots all get a channel
    const sfx = snd_dma.sPrecacheSound("ambience/water1.wav");
    const origin = new Float32Array(3);
    for (let i = 0; i < 200; i++) {
      snd_dma.sStaticSound(sfx, origin, 255, 1);
    }
    assertEqual(
      soundState.totalChannels,
      NUM_AMBIENTS + D + 200,
      "statics kept",
    );

    // one more entity's sound than there are channels steals one
    const tone = snd_dma.sPrecacheSound("test/tone11.wav");
    for (let e = 1; e <= D + 1; e++) {
      snd_dma.sStartSound(100 + e, 1, tone, origin, 1, 0);
    }
    let busy = 0;
    for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + D; i++) {
      if (sound.channels[i].sfx !== null) busy++;
    }
    assertEqual(busy, D, "every dynamic channel in use");
    let last = false;
    for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + D; i++) {
      if (sound.channels[i].entnum === 100 + D + 1) last = true;
    }
    assertEqual(last, true, "the last entity's sound has a channel");
  });
});

// AMBIENTS

Deno.test("ambient_level 0 stops the ambient loops, and they come back at their old level", () => {
  const oldLevel = cvar.cvarVariableString("ambient_level");
  const v = new Float32Array(3);
  // the client's SoundListener (frame.ts), with a one-leaf world
  snd_dma.sSetListener({
    origin: v,
    forward: v,
    right: v,
    up: v,
    viewentity: 0,
    worldmodel: makeBrushModel({
      root: { contents: -1, ambientSoundLevel: [255, 0, 0, 0] },
    }),
    frametime: 1,
    forceunderwater: false,
  });

  try {
    withSound((ctx) => {
      // sInit precached ambience/water1.wav and wind2.wav
      const water = sound.channels[AMBIENT_WATER];

      snd_dma.sUpdate(v, v, v, v);
      assertEqual(ctx.playing.length, 1, "water ambient started");
      const first = ctx.playing[0];
      assertEqual(first.loop, true, "loops");
      assertEqual(
        first.loopEnd,
        400 / 11025,
        "loop end in seconds at the cache rate",
      );
      const level = water.masterVol;
      assertEqual(Math.round(level), 77, "faded up to ambient_level * 255");

      cvar.cvarSet("ambient_level", "0");
      snd_dma.sUpdate(v, v, v, v);
      assertEqual(first.stopped, true, "looping source stopped");
      assertEqual(water.sfx, null, "sfx cleared as in C");
      assertEqual(water.masterVol, level, "master_vol kept as in C");

      cvar.cvarSet("ambient_level", "0.3");
      snd_dma.sUpdate(v, v, v, v);
      assertEqual(ctx.playing.length, 1, "water ambient restarted");
      assertEqual(
        ctx.playing[0].ears.left,
        level / 255,
        "restarts at its old level",
      );
    });
  } finally {
    cvar.cvarSet("ambient_level", oldLevel);
    snd_dma.sSetListener(null);
  }
});
