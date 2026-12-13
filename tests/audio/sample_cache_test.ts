// sample_cache.ts: the formats sLoadSound takes.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { addFakePack, makeWav } from "../support/fake_audio.ts";

const { sLoadSound } = await import("../../src/audio/sample_cache.ts");

// two 8-bit frames: left +10 and right +30, then both -20
const stereo = makeWav(4);
new DataView(stereo.buffer).setUint16(22, 2, true);
stereo.set([138, 158, 108, 108], 44);

addFakePack([
  { name: "sound/mem/stereo.wav", data: stereo },
  { name: "mem/root.wav", data: makeWav(8) },
  { name: "sound/mem/song.ogg", data: new Uint8Array([1, 2, 3]) },
]);

const sfx = (name) => ({ name, cache: null });

Deno.test("a stereo WAV is merged to mono (QSS)", () => {
  const sc = sLoadSound(sfx("mem/stereo.wav"));
  assertEqual(sc.length, 2, "frames");
  assertEqual([...sc.data].join(), "148,108", "the mean of each frame");
});

Deno.test("a sound not under sound/ is read from the game's root (QSS)", () => {
  assert(sLoadSound(sfx("mem/root.wav")) !== null, "loaded");
});

Deno.test("a compressed sound is cached once the browser has decoded it", async () => {
  const old = globalThis.OfflineAudioContext;
  const decoded = Promise.withResolvers();
  let decodes = 0;
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      decodes++;
      return decoded.promise;
    }
  };
  try {
    const song = sfx("mem/song.ogg");
    assertEqual(sLoadSound(song), null, "decoding");
    assertEqual(sLoadSound(song), null, "still");
    assertEqual(decodes, 1, "decoded once");
    decoded.resolve({
      length: 2,
      numberOfChannels: 2,
      getChannelData: (c) => new Float32Array([c === 0 ? 0.5 : 0, -2]),
    });
    await decoded.promise;
    await Promise.resolve();
    const sc = sLoadSound(song);
    assertEqual(sc.loopstart, -1, "no loop");
    const view = new DataView(sc.data.buffer);
    assertEqual(view.getInt16(0, true), 8192, "mean");
    assertEqual(view.getInt16(2, true), -32768, "clamped");
  } finally {
    globalThis.OfflineAudioContext = old;
  }
});
