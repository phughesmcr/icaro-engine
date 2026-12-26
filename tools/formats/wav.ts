// Writes a WAV file the way the engine reads one (web-only tooling): 8-bit
// unsigned mono PCM, a "fmt " chunk, an optional "cue" chunk with one cue point
// for a looping sound, then the "data" chunk. src/audio/sample_cache.ts getWavInfo
// (id's snd_mem.c, QuakeSpasm's and Ironwail's changes) reads the loop start
// from the cue point's sample offset, 32 bytes into the cue chunk, and the
// samples from the data chunk; a sound with no cue chunk plays once.

/** Clip rate of every sound in the base */
export const WAV_RATE = 11025;

/**
 * samples: unsigned 8-bit mono samples; loopstart: the sample
 * the sound loops back to, or -1 for a sound that plays once. Returns the
 * file's bytes.
 */
export function Wav_Write(
  samples: Uint8Array,
  loopstart = -1,
  rate = WAV_RATE,
): Uint8Array<ArrayBuffer> {
  if (Number.isInteger(loopstart) === false || loopstart < -1) {
    throw new Error("Wav_Write: bad loop start " + loopstart);
  }
  if (loopstart >= samples.length) {
    throw new Error("Wav_Write: loop start is past the end");
  }
  const cue = loopstart >= 0;
  const cueSize = cue ? 8 + 4 + 24 : 0;
  const total = 12 + (8 + 16) + cueSize + 8 + samples.length +
    (samples.length & 1);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let p = 0;
  const tag = (s: string): void => {
    for (let i = 0; i < 4; i++) out[p++] = s.charCodeAt(i);
  };
  const u32 = (v: number): void => {
    view.setUint32(p, v, true);
    p += 4;
  };
  const u16 = (v: number): void => {
    view.setUint16(p, v, true);
    p += 2;
  };

  tag("RIFF");
  u32(total - 8);
  tag("WAVE");

  tag("fmt ");
  u32(16);
  u16(1); // PCM
  u16(1); // mono
  u32(rate);
  u32(rate); // bytes per second: one byte a sample
  u16(1); // block align
  u16(8); // bits

  if (cue) {
    tag("cue ");
    u32(4 + 24);
    u32(1); // one cue point
    u32(1); // id
    u32(loopstart); // position
    tag("data"); // the chunk the point is in
    u32(0); // chunk start
    u32(0); // block start
    u32(loopstart); // sample offset: the one the engine reads
  }

  tag("data");
  u32(samples.length);
  out.set(samples, p);
  // RIFF chunks are padded to an even length; the pad byte is already zero
  return out;
}
