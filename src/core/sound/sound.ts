/// <reference lib="dom" />
/**
 * Sound types, the channels, and the cvars other modules use.
 * `snd_dma.ts` (`soundState`) has the rest of sound.h's globals.
 *
 * Origin: WinQuake/sound.h
 *
 * @module
 */

import { URL_SAFE } from "../../platform/trust.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";

/**
 * QuakeSpasm/Ironwail's 1024 (WinQuake: 128), so maps with more static sounds
 * than id's 116 slots keep them.
 */
export const MAX_CHANNELS = 1024;
/**
 * 128, as QuakeSpasm, Ironwail and Quakespasm-Spiked ("johnfitz -- was 8"):
 * sndPickChannel steals a channel only once 128 sounds play at once.
 * @see Quakespasm-Spiked Quake/q_sound.h MAX_DYNAMIC_CHANNELS
 */
export const MAX_DYNAMIC_CHANNELS = 128;

/**
 * shm->speed, the rate sounds are cached and played at: WinQuake's snd_win.c
 * sets 11025, and QuakeSpasm/Ironwail cache sounds at sndspeed 11025 too. Each
 * AudioBuffer is created at this rate and Web Audio resamples it to the device
 * rate (often 48000), so pitch is exact. Caching at the device rate instead
 * made resampleSfx's 8.8 fixed-point step inexact (11025/48000) and played
 * 11 kHz sounds about 1.4% slow and flat.
 */
export const SND_SPEED = 11025;

/** @see WinQuake/snd_dma.c sound_nominal_clip_dist */
export const soundNominalClipDist = 1000.0;

/**
 * A sound by name, loaded or not
 * @see WinQuake/sound.h sfx_t
 */
export interface Sfx {
  readonly name: string;
  /** null until sLoadSound has loaded it */
  cache: SfxCache | null;
}

/**
 * A loaded sound: mono, at SND_SPEED
 * @see WinQuake/sound.h sfxcache_t
 */
export interface SfxCache {
  /** in samples */
  readonly length: number;
  /** the sample to loop from, -1 = no looping */
  readonly loopstart: number;
  /** bytes a sample: 1 (unsigned) or 2 (signed, little-endian) */
  readonly width: number;
  readonly data: Uint8Array;
  /** web-only: made from data when the sound first plays */
  audioBuffer: AudioBuffer | null;
}

/** Web-only: the Web Audio nodes a channel plays through, a gain for each ear */
export interface ChannelVoice {
  readonly source: AudioBufferSourceNode;
  readonly leftGain: GainNode;
  readonly rightGain: GainNode;
}

/** @see WinQuake/sound.h channel_t */
export class Channel {
  // `declare`d: emitted class fields start as undefined, which widens V8's
  // field representations.
  declare sfx: Sfx | null;
  /** 0-255 volume */
  declare leftvol: number;
  /** 0-255 volume */
  declare rightvol: number;
  /** end time in global paintsamples */
  declare end: number;
  /** sample position in sfx */
  declare pos: number;
  /** to allow overriding a specific sound */
  declare entnum: number;
  declare entchannel: number;
  /** origin of sound effect */
  declare origin: Float32Array;
  /**
   * distance multiplier (attenuation/clipK)
   * @see WinQuake/sound.h channel_t.dist_mult
   */
  declare distMult: number;
  /**
   * 0-255 master volume
   * @see WinQuake/sound.h channel_t.master_vol
   */
  declare masterVol: number;
  /** web-only: sUpdate count when started, see sStartSound */
  declare startframe: number;
  /** web-only: null unless the channel is playing */
  declare voice: ChannelVoice | null;

  constructor() {
    this.sfx = null;
    this.leftvol = 0;
    this.rightvol = 0;
    this.end = 0;
    this.pos = 0;
    this.entnum = 0;
    this.entchannel = 0;
    this.origin = new Float32Array(3);
    this.distMult = 0;
    this.masterVol = 0;
    this.startframe = -1;
    this.voice = null;
  }
}

/**
 * What getWavInfo reads from a WAV file's chunks
 * @see WinQuake/sound.h wavinfo_t
 */
export interface WavInfo {
  rate: number;
  width: number;
  channels: number;
  loopstart: number;
  samples: number;
  /** chunk starts this many bytes from file start */
  dataofs: number;
}

/** The ambients (NUM_AMBIENTS), MAX_DYNAMIC_CHANNELS dynamics, then statics */
export const channels: Channel[] = [];
for (let i = 0; i < MAX_CHANNELS; i++) {
  channels[i] = new Channel();
}

export const loadas8bit: CvarDesc = {
  name: "loadas8bit",
  string: "0",
  value: 0,
};
export const bgmvolume: CvarDesc = {
  name: "bgmvolume",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
export const volume: CvarDesc = {
  name: "volume",
  string: "0.7",
  value: 0.7,
  archive: true,
  flags: URL_SAFE,
};
