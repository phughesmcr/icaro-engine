// sample_cache.ts: the formats sLoadSound takes.

import type { Sfx } from "../../src/audio/channels.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../support/assert.ts";
import { addFakePack, makeWav } from "../support/fake_audio.ts";

const { sLoadSound, sSetDecoder } = await import(
  "../../src/audio/sample_cache.ts"
);

// two 8-bit frames: left +10 and right +30, then both -20
const stereo = makeWav(4);
new DataView(stereo.buffer).setUint16(22, 2, true);
stereo.set([138, 158, 108, 108], 44);

addFakePack([
  { name: "sound/mem/stereo.wav", data: stereo },
  { name: "mem/root.wav", data: makeWav(8) },
  { name: "sound/mem/song.ogg", data: new Uint8Array([1, 2, 3]) },
]);

const sfx = (name: string): Sfx => ({ name, cache: null });

Deno.test("a stereo WAV is merged to mono (QSS)", () => {
  const sc = sLoadSound(sfx("mem/stereo.wav"));
  assertExists(sc);
  assertEqual(sc.length, 2, "frames");
  assertEqual([...sc.data].join(), "148,108", "the mean of each frame");
});

Deno.test("a sound not under sound/ is read from the game's root (QSS)", () => {
  assert(sLoadSound(sfx("mem/root.wav")) !== null, "loaded");
});

Deno.test("a compressed sound is cached once the output has decoded it", async () => {
  const decoded = Promise.withResolvers<Float32Array[]>();
  const decodes: [bytes: number, rate: number][] = [];
  sSetDecoder({
    open: () => {
      throw new Error("not opened here");
    },
    decodes: true,
    decode: (file, rate) => {
      decodes.push([file.length, rate]);
      return decoded.promise;
    },
  });
  try {
    const song = sfx("mem/song.ogg");
    assertEqual(sLoadSound(song), null, "decoding");
    assertEqual(sLoadSound(song), null, "still");
    assertJson(decodes, [[3, 11025]], "decoded once, at the cache rate");
    decoded.resolve([new Float32Array([0.5, -2]), new Float32Array([0, -2])]);
    await decoded.promise;
    await Promise.resolve();
    const sc = sLoadSound(song);
    assertExists(sc);
    assertEqual(sc.loopstart, -1, "no loop");
    const view = new DataView(sc.data.buffer);
    assertEqual(view.getInt16(0, true), 8192, "mean");
    assertEqual(view.getInt16(2, true), -32768, "clamped");
  } finally {
    sSetDecoder(null);
  }
});

Deno.test("with no sound output a compressed sound is not decoded", () => {
  sSetDecoder(null);
  const song = sfx("mem/song.ogg");
  assertEqual(sLoadSound(song), null, "not loaded");
  assertEqual(sLoadSound(song), null, "nor decoding");
  assertEqual(song.cache, null, "no cache");
});

Deno.test("an output that can't decode skips compressed sounds", () => {
  let decodes = 0;
  sSetDecoder({
    open: () => {
      throw new Error("not opened here");
    },
    decodes: false,
    decode: () => {
      decodes++;
      return Promise.reject(new Error("no OfflineAudioContext"));
    },
  });
  try {
    const song = sfx("mem/song.ogg");
    assertEqual(sLoadSound(song), null, "not loaded");
    assertEqual(decodes, 0, 'not tried, so no "Couldn\'t load"');
  } finally {
    sSetDecoder(null);
  }
});
