/// <reference lib="dom" />
// Ported from: WinQuake/sound.h -- client sound i/o definitions

// SOUND CONSTANTS

import { URL_SAFE } from "../platform/trust.ts";
import type { CvarDesc } from "../platform/vid_state.ts";

export const DEFAULT_SOUND_PACKET_VOLUME = 255;
export const DEFAULT_SOUND_PACKET_ATTENUATION = 1.0;

// MAX_CHANNELS is QuakeSpasm/Ironwail's 1024 (WinQuake: 128), so maps with
// more static sounds than id's 116 slots keep them. MAX_DYNAMIC_CHANNELS
// stays at WinQuake's 8: SND_PickChannel's sound stealing between entities is
// part of how vanilla sounds (QuakeSpasm raised it to 128).
export const MAX_CHANNELS = 1024;
export const MAX_DYNAMIC_CHANNELS = 8;
export const NUM_AMBIENTS = 4;

// Ambient sound types (from bspfile.h)
export const AMBIENT_WATER = 0;
export const AMBIENT_SKY = 1;
export const AMBIENT_SLIME = 2;
export const AMBIENT_LAVA = 3;

// SOUND STRUCTURES

// portable_samplepair_t
export class portable_samplepair_t {
  // The fields of these structs are `declare`d: emitted class fields start
  // as undefined, which widens V8's field representations.
  declare left: number;
  declare right: number;

  constructor() {
    this.left = 0;
    this.right = 0;
  }
}

// sfx_t
export class sfx_t {
  /** char name[MAX_QPATH] */
  declare name: string;
  /** cache_user_t -- holds the sfxcache_t once S_LoadSound has loaded it */
  declare cache: sfxcache_t | null;

  constructor() {
    this.name = ""; // char name[MAX_QPATH]
    this.cache = null; // cache_user_t -- will hold sfxcache_t
  }
}

// sfxcache_t
export class sfxcache_t {
  declare length: number;
  declare loopstart: number;
  declare speed: number;
  declare width: number;
  declare stereo: number;
  /** variable sized byte array */
  declare data: Uint8Array | null;
  /** web-only: the AudioBuffer made from data on first play (_playWebAudio) */
  declare _audioBuffer?: AudioBuffer;

  constructor() {
    this.length = 0;
    this.loopstart = 0;
    this.speed = 0;
    this.width = 0;
    this.stereo = 0;
    this.data = null; // variable sized byte array
  }
}

// dma_t
export class dma_t {
  declare gamealive: boolean;
  declare soundalive: boolean;
  declare splitbuffer: boolean;
  declare channels: number;
  /** mono samples in buffer */
  declare samples: number;
  /** don't mix less than this # */
  declare submission_chunk: number;
  /** in mono samples */
  declare samplepos: number;
  declare samplebits: number;
  declare speed: number;
  /** unsigned char * */
  declare buffer: Uint8Array | null;

  constructor() {
    this.gamealive = false;
    this.soundalive = false;
    this.splitbuffer = false;
    this.channels = 0;
    this.samples = 0; // mono samples in buffer
    this.submission_chunk = 0; // don't mix less than this #
    this.samplepos = 0; // in mono samples
    this.samplebits = 0;
    this.speed = 0;
    this.buffer = null; // unsigned char *
  }
}

// channel_t
export class channel_t {
  /** sfx_t * */
  declare sfx: sfx_t | null;
  /** 0-255 volume */
  declare leftvol: number;
  /** 0-255 volume */
  declare rightvol: number;
  /** end time in global paintsamples */
  declare end: number;
  /** sample position in sfx */
  declare pos: number;
  /** where to loop, -1 = no looping */
  declare looping: number;
  /** to allow overriding a specific sound */
  declare entnum: number;
  declare entchannel: number;
  /** origin of sound effect */
  declare origin: Float32Array;
  /** distance multiplier (attenuation/clipK) */
  declare dist_mult: number;
  /** 0-255 master volume */
  declare master_vol: number;
  /** web-only: S_Update count when started, see S_StartSound */
  declare startframe: number;
  // Web-only: the channel's Web Audio nodes while it plays (_playWebAudio).
  // Undefined until the channel first plays, null once stopped.
  declare _audioSource?: AudioBufferSourceNode | null;
  declare _leftGain?: GainNode | null;
  declare _rightGain?: GainNode | null;

  constructor() {
    this.sfx = null; // sfx_t *
    this.leftvol = 0; // 0-255 volume
    this.rightvol = 0; // 0-255 volume
    this.end = 0; // end time in global paintsamples
    this.pos = 0; // sample position in sfx
    this.looping = 0; // where to loop, -1 = no looping
    this.entnum = 0; // to allow overriding a specific sound
    this.entchannel = 0;
    this.origin = new Float32Array(3); // origin of sound effect
    this.dist_mult = 0; // distance multiplier (attenuation/clipK)
    this.master_vol = 0; // 0-255 master volume
    this.startframe = -1; // web-only: S_Update count when started, see S_StartSound
  }
}

// wavinfo_t
export class wavinfo_t {
  declare rate: number;
  declare width: number;
  declare channels: number;
  declare loopstart: number;
  declare samples: number;
  /** chunk starts this many bytes from file start */
  declare dataofs: number;

  constructor() {
    this.rate = 0;
    this.width = 0;
    this.channels = 0;
    this.loopstart = 0;
    this.samples = 0;
    this.dataofs = 0; // chunk starts this many bytes from file start
  }
}

// SOUND GLOBALS

export const channels: channel_t[] = [];
for (let i = 0; i < MAX_CHANNELS; i++) {
  channels[i] = new channel_t();
}

export const fakedma = false;
export const fakedma_updates = 0;

export const listener_origin = new Float32Array(3);
export const listener_forward = new Float32Array(3);
export const listener_right = new Float32Array(3);
export const listener_up = new Float32Array(3);

export const sn = new dma_t();

export const sound_nominal_clip_dist = 1000.0;

// cvars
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

// total_channels, paintedtime, shm, snd_initialized and snd_blocked are the
// fields of sound_state (sound_state.ts).
