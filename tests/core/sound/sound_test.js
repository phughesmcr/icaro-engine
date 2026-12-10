// Sound with a fake AudioContext set up for the whole file (snd_dma.ts,
// snd_mem.ts): the cache rate (pitch), channel limits and ambient silencing.

import { assertEqual } from "../../support/assert.js";
import { addFakePack, makeWav, withSound } from "../../support/fake_audio.js";
const cmd = await import("../../../src/core/console/cmd.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
import { sound_state } from "../../../src/core/sound/snd_dma.ts";
const sound = await import("../../../src/core/sound/sound.ts");
const { AMBIENT_WATER, NUM_AMBIENTS } = await import(
  "../../../src/core/model/bspfile.ts"
);
const snd_dma = await import("../../../src/core/sound/snd_dma.ts");
const snd_mem = await import("../../../src/core/sound/snd_mem.ts");
const { cl } = await import("../../../src/core/client/client.ts");

cmd.Cbuf_Init();
cmd.Cmd_Init();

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
    const sfx11 = snd_dma.S_PrecacheSound("test/tone11.wav");
    const sc11 = snd_mem.S_LoadSound(sfx11);
    assertEqual(sc11.length, 1000, "11 kHz length");
    for (let i = 0; i < 1000; i++) {
      if (sc11.data[i] !== (i & 0xff)) {
        throw new Error(`11 kHz sample ${i} changed: ${sc11.data[i]}`);
      }
    }

    // 22 kHz source: C decimates by exactly 2
    const sc22 = snd_mem.S_LoadSound(
      snd_dma.S_PrecacheSound("test/tone22.wav"),
    );
    assertEqual(sc22.length, 500, "22 kHz decimated length");
    assertEqual(sc22.data[1], 2, "22 kHz takes every other sample");

    // the AudioBuffer is built at the cache rate; Web Audio resamples it,
    // so 1000 samples last 1000 / 11025 s on a 48 kHz device
    snd_dma.S_StartSound(cl.viewentity, 1, sfx11, new Float32Array(3), 1, 1);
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
      sound_state.total_channels,
      NUM_AMBIENTS + D,
      "statics start after the dynamic channels",
    );

    // more static sounds than WinQuake's 116 slots all get a channel
    const sfx = snd_dma.S_PrecacheSound("ambience/water1.wav");
    const origin = new Float32Array(3);
    for (let i = 0; i < 200; i++) {
      snd_dma.S_StaticSound(sfx, origin, 255, 1);
    }
    assertEqual(
      sound_state.total_channels,
      NUM_AMBIENTS + D + 200,
      "statics kept",
    );

    // one more entity's sound than there are channels steals one
    const tone = snd_dma.S_PrecacheSound("test/tone11.wav");
    for (let e = 1; e <= D + 1; e++) {
      snd_dma.S_StartSound(100 + e, 1, tone, origin, 1, 0);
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
  const oldLevel = cvar.Cvar_VariableString("ambient_level");
  const leaf = {
    contents: -1,
    ambient_sound_level: new Uint8Array([255, 0, 0, 0]),
  };
  const v = new Float32Array(3);
  // the client's SoundListener (cl_frame.ts), with a one-leaf world
  snd_dma.S_SetListener({
    origin: v,
    forward: v,
    right: v,
    up: v,
    viewentity: 0,
    worldmodel: { nodes: [leaf] },
    frametime: 1,
  });

  try {
    withSound((ctx) => {
      // S_Init precached ambience/water1.wav and wind2.wav
      const water = sound.channels[AMBIENT_WATER];

      snd_dma.S_Update(v, v, v, v);
      assertEqual(ctx.playing.length, 1, "water ambient started");
      const first = ctx.playing[0];
      assertEqual(first.loop, true, "loops");
      assertEqual(
        first.loopEnd,
        400 / 11025,
        "loop end in seconds at the cache rate",
      );
      const level = water.master_vol;
      assertEqual(Math.round(level), 77, "faded up to ambient_level * 255");

      cvar.Cvar_Set("ambient_level", "0");
      snd_dma.S_Update(v, v, v, v);
      assertEqual(first.stopped, true, "looping source stopped");
      assertEqual(water.sfx, null, "sfx cleared as in C");
      assertEqual(water.master_vol, level, "master_vol kept as in C");

      cvar.Cvar_Set("ambient_level", "0.3");
      snd_dma.S_Update(v, v, v, v);
      assertEqual(ctx.playing.length, 1, "water ambient restarted");
      assertEqual(
        ctx.playing[0].ears.left,
        level / 255,
        "restarts at its old level",
      );
    });
  } finally {
    cvar.Cvar_Set("ambient_level", oldLevel);
    snd_dma.S_SetListener(null);
  }
});
