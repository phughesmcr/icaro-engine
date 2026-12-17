/**
 * Sound caching: WAV loading, and decoding of compressed sounds.
 *
 * Origin: WinQuake/snd_mem.c; QuakeSpasm Quake/snd_mem.c; QuakeSpasm Quake/snd_wave.c; Ironwail Quake/snd_mem.c; Ironwail Quake/snd_wave.c; Quakespasm-Spiked Quake/snd_mem.c
 *
 * @module
 */

import { conPrintf } from "../console/console.ts";
import {
  comEnsureFile,
  comFileUnfetched,
  comLoadFile,
  comReleaseFile,
} from "../fs/game_files.ts";
import type { AudioOutput } from "../platform/ports/audio_device.ts";
import {
  loadas8bit,
  type Sfx,
  type SfxCache,
  SND_SPEED,
  type WavInfo,
} from "./channels.ts";

// Bytes past the end of the file read as 0. Not a DataView, which would throw.

/** @see WinQuake/snd_mem.c GetLittleShort */
function getLittleShort(wav: Uint8Array, ofs: number): number {
  return ((wav[ofs] | (wav[ofs + 1] << 8)) << 16) >> 16;
}

/** @see WinQuake/snd_mem.c GetLittleLong */
function getLittleLong(wav: Uint8Array, ofs: number): number {
  return wav[ofs] | (wav[ofs + 1] << 8) | (wav[ofs + 2] << 16) |
    (wav[ofs + 3] << 24);
}

/** Whether the four characters of name are at ofs */
function hasTag(wav: Uint8Array, ofs: number, name: string): boolean {
  for (let i = 0; i < 4; i++) {
    if (wav[ofs + i] !== name.charCodeAt(i)) return false;
  }
  return true;
}

/** The offset of the chunk after the one at ofs */
function nextChunk(wav: Uint8Array, ofs: number): number {
  return ofs + 8 + ((getLittleLong(wav, ofs + 4) + 1) & ~1);
}

/**
 * The offset of the first chunk called name, from the chunk at ofs on, or -1.
 * QuakeSpasm/Ironwail snd_mem.c: a chunk whose header or data runs past the end
 * of the file counts as missing. id's reads on past the end.
 * @see WinQuake/snd_mem.c FindChunk
 */
function findChunk(wav: Uint8Array, ofs: number, name: string): number {
  // need at least 8 bytes for a chunk
  while (ofs + 8 < wav.length) {
    const length = getLittleLong(wav, ofs + 4);
    if (length < 0 || length > wav.length - (ofs + 8)) return -1;
    if (hasTag(wav, ofs, name)) return ofs;
    ofs = nextChunk(wav, ofs);
  }
  return -1;
}

/** @see WinQuake/snd_mem.c GetWavinfo */
export function getWavInfo(name: string, wav: Uint8Array): WavInfo {
  const info: WavInfo = {
    rate: 0,
    width: 0,
    channels: 0,
    loopstart: 0,
    samples: 0,
    dataofs: 0,
  };

  const riff = findChunk(wav, 0, "RIFF");
  if (riff < 0 || !hasTag(wav, riff + 8, "WAVE")) {
    conPrintf("Missing RIFF/WAVE chunks\n");
    return info;
  }

  const chunks = riff + 12;

  const fmt = findChunk(wav, chunks, "fmt ");
  if (fmt < 0) {
    conPrintf("Missing fmt chunk\n");
    return info;
  }

  if (getLittleShort(wav, fmt + 8) !== 1) {
    conPrintf("Microsoft PCM format only\n");
    return info;
  }

  info.channels = getLittleShort(wav, fmt + 10);
  info.rate = getLittleLong(wav, fmt + 12);
  const bits = getLittleShort(wav, fmt + 22);
  if (bits !== 8 && bits !== 16) {
    return info; // Ironwail: width stays 0, S_LoadSound refuses it
  }
  info.width = bits / 8;

  info.loopstart = -1;
  const cue = findChunk(wav, chunks, "cue ");
  // a cue chunk the file ends in the middle of can't loop; C reads on past it
  if (cue >= 0 && cue + 36 <= wav.length) {
    info.loopstart = getLittleLong(wav, cue + 32);

    // if the next chunk is a LIST chunk, look for a cue length marker
    const list = findChunk(wav, nextChunk(wav, cue), "LIST");
    if (list >= 0 && hasTag(wav, list + 28, "mark")) {
      // this is not a proper parse, but it works with cooledit...
      info.samples = info.loopstart + getLittleLong(wav, list + 24); // samples in loop
    }
  }

  const data = findChunk(wav, chunks, "data");
  if (data < 0) {
    conPrintf("Missing data chunk\n");
    return info;
  }

  const samples = Math.floor(getLittleLong(wav, data + 4) / info.width);

  if (info.samples !== 0) {
    // id, QuakeSpasm and Ironwail Sys_Error. Deviation: as FTEQW, print and
    // load the sound; like the loop start check below, it plays unlooped.
    if (samples < info.samples) {
      conPrintf("Sound %s has a bad loop length\n", name);
      info.loopstart = -1;
      info.samples = samples;
    }
  } else {
    info.samples = samples;
  }

  // QuakeSpasm/Ironwail: a cue point at or past the end can't loop
  if (info.loopstart >= info.samples) {
    conPrintf("%s has loop start >= end\n", name);
    info.loopstart = -1;
    info.samples = samples;
  }

  info.dataofs = data + 8;

  return info;
}

/**
 * The lowest sample rate loaded, so a sound grows at most about 11 times when
 * resampled. Real sounds use 8000 Hz and up.
 */
const MIN_WAV_RATE = 1000;

/**
 * Resamples or decimates a WAV file's samples to SND_SPEED, merging stereo to
 * mono.
 * @see Quakespasm-Spiked Quake/snd_mem.c ResampleSfx
 * @see WinQuake/snd_mem.c ResampleSfx
 */
function resampleSfx(info: WavInfo, wav: Uint8Array): SfxCache {
  const data = wav.subarray(info.dataofs);
  const inwidth = info.width;
  const width = loadas8bit.value !== 0 ? 1 : inwidth;
  const stepscale = info.rate / SND_SPEED; // this is usually 0.5, 1, or 2
  const channels = info.channels;
  const frames = Math.floor(info.samples / channels);
  const outcount = Math.floor(frames / stepscale);
  const out = new Uint8Array(outcount * width);

  if (stepscale === 1 && inwidth === 1 && channels === 1) {
    // fast special case - keep as unsigned 8-bit
    out.set(data.subarray(0, outcount));
  } else {
    // general case
    let samplefrac = 0;
    const fracstep = Math.floor(stepscale * 256);

    for (let i = 0; i < outcount; i++) {
      const srcsample = samplefrac >> 8;
      samplefrac += fracstep;

      let sample = 0;
      for (let c = 0; c < channels; c++) {
        const at = srcsample * channels + c;
        sample += inwidth === 2 ?
          getLittleShort(data, at * 2) :
          (data[at] - 128) << 8;
      }
      sample = Math.trunc(sample / channels);

      if (width === 2) {
        out[i * 2] = sample & 0xff;
        out[i * 2 + 1] = (sample >> 8) & 0xff;
      } else {
        out[i] = (sample >> 8) + 128;
      }
    }
  }

  return {
    length: outcount,
    loopstart: info.loopstart !== -1 ?
      Math.floor(info.loopstart / stepscale) :
      -1,
    width,
    data: out,
    clip: null,
  };
}

// Names the browser's codecs decode, where C's S_CodecOpenStreamExt would
const DECODED_EXTENSIONS: readonly string[] = [
  ".ogg",
  ".opus",
  ".mp3",
  ".flac",
];

const decoding = new WeakSet<Sfx>();

/** Whether `s` is being read or decoded, so sLoadSound's null isn't final. */
export function sSoundLoading(s: Sfx): boolean {
  return decoding.has(s);
}

/** What decodes those, or null for a host with no sound output */
let decoder: AudioOutput | null = null;

/** Installs the host's AudioOutput as the decoder, or null for none */
export function sSetDecoder(output: AudioOutput | null): void {
  decoder = output;
}

/** The mean of the decoded channels, as the cache holds samples. No loop. */
function cacheDecoded(channels: readonly Float32Array[]): SfxCache {
  const width = loadas8bit.value !== 0 ? 1 : 2;
  const length = channels.length > 0 ? channels[0].length : 0;
  const data = new Uint8Array(length * width);

  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const samples of channels) sum += samples[i];
    const sample = Math.max(
      -32768,
      Math.min(32767, Math.round((sum / channels.length) * 32768)),
    );
    if (width === 2) {
      data[i * 2] = sample & 0xff;
      data[i * 2 + 1] = (sample >> 8) & 0xff;
    } else {
      data[i] = (sample >> 8) + 128;
    }
  }

  return { length, loopstart: -1, width, data, clip: null };
}

/**
 * Fills s.cache once the browser has decoded the file.
 *
 * Deliberate deviation: C decodes before S_LoadSound returns. The browser
 * decodes asynchronously, so a sound started before it's done is skipped (a
 * static one waits: sStaticSound); precaching (sPrecacheSound) decodes ahead.
 */
async function decodeSfx(
  output: AudioOutput,
  s: Sfx,
  file: Uint8Array,
): Promise<void> {
  decoding.add(s);
  try {
    s.cache = cacheDecoded(await output.decode(file, SND_SPEED));
  } catch {
    conPrintf("Couldn't load sound/%s\n", s.name);
  } finally {
    decoding.delete(s);
  }
}

// A sound first wanted outside a map's precache: skipped, as one still
// decoding is, until its file is read. A failed read isn't tried again, and
// leaves the sound as loading.
async function fetchSfx(s: Sfx, path: string): Promise<void> {
  decoding.add(s);
  if (await comEnsureFile(path) === false) return;
  decoding.delete(s);
  sLoadSound(s);
  comReleaseFile(path);
}

/**
 * Loads a sound, unless it already is. Null if it's missing or unreadable.
 * @see WinQuake/snd_mem.c S_LoadSound
 */
export function sLoadSound(s: Sfx): SfxCache | null {
  // see if still in memory
  if (s.cache !== null) {
    return s.cache;
  }

  if (decoding.has(s)) return null;

  const namebuffer = "sound/" + s.name;
  // Quakespasm-Spiked: then the name as it stands, from the game's root
  const file = comLoadFile(namebuffer) ??
    (comFileUnfetched(namebuffer) ? null : comLoadFile(s.name));
  if (file === null) {
    const late = comFileUnfetched(namebuffer) ?
      namebuffer :
      comFileUnfetched(s.name) ?
      s.name :
      null;
    if (late !== null) {
      void fetchSfx(s, late);
      return null;
    }
    conPrintf("Couldn't load %s\n", namebuffer);
    return null;
  }

  const wav = new Uint8Array(file);
  const name = s.name.toLowerCase();
  if (DECODED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    // none without an AudioOutput (headless, a dedicated server), which
    // plays nothing, or where it has no decoder at all (old Safari)
    if (decoder !== null && decoder.decodes) void decodeSfx(decoder, s, wav);
    return null;
  }

  const info = getWavInfo(s.name, wav);

  if (info.channels !== 1 && info.channels !== 2) {
    conPrintf("%s is a stereo sample\n", s.name);
    return null;
  }

  // QuakeSpasm/Ironwail S_LoadSound: refuse what the resampler can't read
  if (info.width !== 1 && info.width !== 2) {
    conPrintf("%s is not 8 or 16 bit\n", s.name);
    return null;
  }

  // Web-only: the references divide by the rate unchecked, which here would
  // throw a RangeError out of resampleSfx's Uint8Array. A rate below
  // MIN_WAV_RATE is refused too: resampling to SND_SPEED multiplies the
  // samples by SND_SPEED / rate, so a 1 Hz header would ask for gigabytes.
  if (info.rate < MIN_WAV_RATE) {
    conPrintf("%s has a bad sample rate\n", s.name);
    return null;
  }

  // <= 0: a negative cue point gives a negative loop end
  const frames = Math.floor(info.samples / info.channels);
  if (Math.floor(frames / (info.rate / SND_SPEED)) <= 0) {
    conPrintf("%s has zero samples\n", s.name);
    return null;
  }

  s.cache = resampleSfx(info, wav);
  return s.cache;
}
