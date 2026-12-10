/// <reference lib="dom" />
/**
 * The sound system, on the Web Audio API. Where C mixes, each playing channel
 * has an `AudioBufferSourceNode` and a gain for each ear (`ChannelVoice`).
 *
 * Origin: WinQuake/snd_dma.c; WinQuake/sound.h; WinQuake/snd_win.c; Ironwail Quake/snd_dma.c; Ironwail Quake/snd_mix.c; Quakespasm-Spiked Quake/snd_dma.c
 *
 * The underwater filter (`snd_waterfx`) is Ironwail's: `snd_dma.c`
 * `S_UnderwaterIntensityForContents` and `snd_mix.c` `S_SetUnderwaterIntensity`.
 *
 * @module
 */

import { MAX_SOUNDS } from "../common/engine_defs.ts";
import { URL_SAFE } from "../../platform/trust.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_SetValue,
} from "../console/cvar.ts";
import {
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_Exists,
} from "../console/cmd.ts";
import { Con_DPrintf, Con_Printf } from "../console/console.ts";
import { Q_atof } from "../common/common.ts";
import { COM_GetLooseFileBasePaths } from "../pak/pak.ts";
import { UMX_FindMusic } from "./snd_umx.ts";
import {
  AUDIO_RegisterPort,
  type SoundCallbacks,
} from "../../platform/ports/audio_port.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import {
  bgmvolume,
  type channel_t,
  channels,
  type ChannelVoice,
  loadas8bit,
  MAX_CHANNELS,
  MAX_DYNAMIC_CHANNELS,
  type sfx_t,
  type sfxcache_t,
  SND_SPEED,
  sound_nominal_clip_dist,
  volume,
} from "./sound.ts";
import { S_LoadSound } from "./snd_mem.ts";
import { vec3_origin } from "../common/mathlib.ts";
import { Mod_PointInLeaf } from "../model/model.ts";
import {
  AMBIENT_SKY,
  AMBIENT_WATER,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  NUM_AMBIENTS,
} from "../model/bspfile.ts";
import type { SoundListener } from "../draw/render_port.ts";

export interface sound_state_t {
  /** the channels in use: ambients, dynamics, then statics (S_StaticSound) */
  total_channels: number;
  /**
   * the play clock in SND_SPEED sample frames; the port takes it from the
   * AudioContext clock (S_UpdatePaintedtime), as it has no mixer
   */
  paintedtime: number;
  /** S_BlockSound / S_UnblockSound nesting count; > 0 while suspended */
  snd_blocked: number;
}

/** The sound globals of snd_dma.c and sound.h that more than one module reads. */
export const sound_state: sound_state_t = {
  total_channels: 0,
  paintedtime: 0,
  snd_blocked: 0,
};

/** What S_Init starts and S_Shutdown closes */
interface SoundOutput {
  readonly context: AudioContext;
  /** every channel plays into this; its gain is the volume cvar */
  readonly masterGain: GainNode;
  /** the underwater filter, once its worklet has loaded */
  underwater: { node: AudioWorkletNode; alpha: AudioParam } | null;
  /** level meter for gamepad rumble, created on first use (S_UpdateLevels) */
  analyser: AnalyserNode | null;
}

/** Null unless sound has started: C's sound_started */
let output: SoundOutput | null = null;

// Quakespasm-Spiked; WinQuake has 512, QuakeSpasm and Ironwail 1024
const MAX_SFX = MAX_SOUNDS;
/** The sounds by name, in the order they were first named (soundlist) */
const known_sfx = new Map<string, sfx_t>();

const ambient_sfx: (sfx_t | null)[] = new Array<sfx_t | null>(NUM_AMBIENTS)
  .fill(null);
/** Counts S_Update calls, stands in for C's unmixed ch->pos == 0 */
let updateFrame = 0;

const listener_origin = new Float32Array(3);
const listener_right = new Float32Array(3);

/**
 * The client's SoundListener (docs/design/engine-interfaces.md 2.4): the view
 * entity, the world for ambient sounds and host_frametime. Null until bound.
 */
let listener: SoundListener | null = null;
/** The music driver's (cd_audio.ts), null until it starts */
let soundCallbacks: SoundCallbacks | null = null;

const nosound = { name: "nosound", string: "0", value: 0 };
const precache = { name: "precache", string: "1", value: 1 };
const ambient_level = {
  name: "ambient_level",
  string: "0.3",
  value: 0.3,
  flags: URL_SAFE,
};
const ambient_fade = {
  name: "ambient_fade",
  string: "100",
  value: 100,
  flags: URL_SAFE,
};
// snd_dma.c S_ExtraUpdate mixed during a load. Nothing here does, so the cvar
// has no effect; it stays registered because configs set it.
const snd_noextraupdate = { name: "snd_noextraupdate", string: "0", value: 0 };
// How far ahead C's mixer painted. Web Audio mixes, so it has no effect either.
/** @see WinQuake/snd_dma.c _snd_mixahead */
const snd_mixahead = {
  name: "_snd_mixahead",
  string: "0.1",
  value: 0.1,
  archive: true,
};
const snd_show = { name: "snd_show", string: "0", value: 0 };
// Ironwail snd_dma.c: scales the underwater filter, 0 (off) to 2
const snd_waterfx = {
  name: "snd_waterfx",
  string: "1",
  value: 1,
  archive: true,
};

// The name snd_waterfx_worklet.ts registers. Not imported from there: that
// would put the worklet's module in the engine's bundle too.
const WATERFX_PROCESSOR_NAME = "icaro-snd-waterfx";
// Ironwail's mix rate (snd_mixspeed's default): its filter coefficient is per
// sample at this rate
const WATERFX_MIX_SPEED = 44100;
// Ironwail snd_mix.c's underwater struct
let underwater_intensity = 0;
let underwater_alpha = 1;

/** Safari before 14.1 has only the prefixed constructor */
interface WebkitAudioWindow {
  webkitAudioContext?: typeof AudioContext;
}

export function S_Init(): void {
  Con_Printf("\nSound Initialization\n");

  Cvar_RegisterVariable(nosound);
  Cvar_RegisterVariable(volume);
  Cvar_RegisterVariable(precache);
  Cvar_RegisterVariable(loadas8bit);
  Cvar_RegisterVariable(bgmvolume);
  Cvar_RegisterVariable(ambient_level);
  Cvar_RegisterVariable(ambient_fade);
  Cvar_RegisterVariable(snd_noextraupdate);
  Cvar_RegisterVariable(snd_mixahead);
  Cvar_RegisterVariable(snd_show);
  Cvar_RegisterVariable(snd_waterfx);

  Cmd_AddCommand("play", S_Play);
  Cmd_AddCommand("play2", S_Play);
  Cmd_AddCommand("playvol", S_PlayVol);
  Cmd_AddCommand("stopsound", S_StopAllSounds);
  Cmd_AddCommand("soundlist", S_SoundList);
  Cmd_AddCommand("soundinfo", S_SoundInfo_f);

  if (nosound.value !== 0) {
    Con_Printf("Sound disabled via nosound cvar\n");
    return;
  }

  // Initialize Web Audio API
  try {
    const win: typeof globalThis & WebkitAudioWindow = window;
    const AudioCtx = win.AudioContext || win.webkitAudioContext;
    const context = new AudioCtx({ latencyHint: "interactive" });
    // old webkitAudioContext is not an EventTarget
    if (typeof context.addEventListener === "function") {
      // try to recover when the context leaves 'running' unblocked
      context.addEventListener("statechange", S_ResumeContext);
    }
    const masterGain = context.createGain();
    masterGain.connect(context.destination);
    masterGain.gain.value = volume.value;

    const out: SoundOutput = {
      context,
      masterGain,
      underwater: null,
      analyser: null,
    };
    S_LoadUnderwaterFilter(out);

    // started while the page is hidden: stay blocked (S_BlockSound)
    if (sound_state.snd_blocked > 0) context.suspend();

    output = out;
    Con_Printf("Web Audio API initialized (%d Hz)\n", context.sampleRate);
  } catch (e) {
    Con_Printf("Failed to initialize Web Audio API: %s\n", S_ErrorMessage(e));
    return;
  }

  sound_state.total_channels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  Con_Printf("Sound sampling rate: %d\n", SND_SPEED);

  ambient_sfx[AMBIENT_WATER] = S_PrecacheSound("ambience/water1.wav");
  ambient_sfx[AMBIENT_SKY] = S_PrecacheSound("ambience/wind2.wav");
}

export function S_Shutdown(): void {
  if (output === null) {
    return;
  }

  output.context.close();
  output = null;

  underwater_intensity = 0;
  underwater_alpha = 1;
  S_ClearFilteredLevels();
  known_sfx.clear();
}

/**
 * Web-only (no C equivalent): puts Ironwail's underwater filter, an
 * AudioWorklet (snd_waterfx_worklet.ts), between masterGain and the output.
 * Music doesn't go through masterGain, as Ironwail paints it after the filter.
 * Without AudioWorklet (an insecure origin, an old browser), or if the module
 * doesn't load or its processor fails, sound plays unfiltered.
 */
function S_LoadUnderwaterFilter(out: SoundOutput): void {
  const { context, masterGain } = out;
  if (
    context.audioWorklet === undefined ||
    typeof context.audioWorklet.addModule !== "function" ||
    typeof globalThis.AudioWorkletNode !== "function"
  ) {
    return;
  }

  // vite.config.ts rewrites this URL to the bundled chunk's
  const url = new URL("./snd_waterfx_worklet.ts", import.meta.url).href;

  context.audioWorklet.addModule(url).then(() => {
    if (output !== out) return; // shut down while loading

    const node = new globalThis.AudioWorkletNode(
      context,
      WATERFX_PROCESSOR_NAME,
      {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
      },
    );
    const alpha = node.parameters.get("alpha");
    if (alpha === undefined) return;

    node.connect(context.destination);
    masterGain.disconnect();
    masterGain.connect(node);
    // Ironwail's S_UpdateLevels runs on the filtered mix
    if (out.analyser !== null) node.connect(out.analyser);

    out.underwater = { node, alpha };
    S_ApplyUnderwaterAlpha();

    // A processor that throws outputs silence from then on: go round it
    node.onprocessorerror = () => {
      if (output !== out) return; // shut down since
      Con_DPrintf("The underwater sound filter failed\n");
      out.underwater = null;
      node.disconnect();
      masterGain.disconnect();
      masterGain.connect(context.destination);
      if (out.analyser !== null) masterGain.connect(out.analyser);
    };
  }).catch((e) => {
    Con_DPrintf("No underwater sound filter: %s\n", S_ErrorMessage(e));
  });
}

/**
 * Web-only: gives the filter underwater_alpha, rescaled from Ironwail's mix
 * rate to the context's so the cutoff stays the same.
 */
function S_ApplyUnderwaterAlpha(): void {
  if (output === null || output.underwater === null) return;

  output.underwater.alpha.value = 1 -
    Math.pow(
      1 - underwater_alpha,
      WATERFX_MIX_SPEED / output.context.sampleRate,
    );
}

/** Ironwail snd_dma.c S_UnderwaterIntensityForContents */
export function S_UnderwaterIntensityForContents(contents: number): number {
  switch (contents) {
    case CONTENTS_WATER:
    case CONTENTS_SLIME:
    case CONTENTS_LAVA:
      return 1;
    default:
      return 0;
  }
}

/**
 * Ironwail snd_mix.c S_SetUnderwaterIntensity: moves the filter's intensity
 * toward target (scaled by snd_waterfx) at 4 a second.
 */
export function S_SetUnderwaterIntensity(target: number): void {
  const host_frametime = listener !== null ? listener.frametime : 0;
  const last = underwater_intensity;

  target *= Math.min(Math.max(snd_waterfx.value, 0), 2);
  if (underwater_intensity < target) {
    underwater_intensity = Math.min(
      underwater_intensity + host_frametime * 4,
      target,
    );
  } else if (underwater_intensity > target) {
    underwater_intensity = Math.max(
      underwater_intensity - host_frametime * 4,
      target,
    );
  }

  if (underwater_intensity === last) return;
  underwater_alpha = Math.exp(-underwater_intensity * Math.log(12));
  S_ApplyUnderwaterAlpha();
}

/** The filter's current intensity, 0 (dry) to 2 */
export function S_GetUnderwaterIntensity(): number {
  return underwater_intensity;
}

/**
 * Binds the client's SoundListener (2.4), or null to unbind (tests).
 * CL_Host_Register injects it; a host with no client leaves it null.
 */
export function S_SetListener(to: SoundListener | null): void {
  listener = to;
}

/**
 * Binds the music driver's callbacks (audio_port.setSoundCallbacks), or null to
 * unbind (tests).
 */
export function S_SetCallbacks(callbacks: SoundCallbacks | null): void {
  soundCallbacks = callbacks;
}

/**
 * Web-only (no C equivalent). iOS leaves the context 'interrupted' after a
 * call, Siri or an alarm without hiding the page, so resume from any state
 * but 'running' or 'closed'. May reject without a user gesture; the next
 * gesture's S_UnlockAudio retries.
 */
function S_ResumeContext(): void {
  if (output === null || sound_state.snd_blocked > 0) return;
  const { context } = output;
  if (context.state === "running" || context.state === "closed") return;

  context.resume().catch(() => {});
}

/**
 * Called from user gesture handlers (mouse/keyboard/touch) to unlock the AudioContext.
 * Web Audio API requires a user gesture before audio can play.
 */
export function S_UnlockAudio(): void {
  // A blocked (hidden) page stays silent until S_UnblockSound.
  if (sound_state.snd_blocked > 0) return;

  S_ResumeContext();
  soundCallbacks?.onUnlockAudio();
}

/**
 * Ported from snd_win.c. The wave-out path counts blocks and silences the
 * device on the first (waveOutReset); suspending the AudioContext is the
 * Web Audio equivalent. Nothing is mixed while hidden anyway: the frame
 * loop runs on requestAnimationFrame, which the browser pauses.
 */
export function S_BlockSound(): void {
  sound_state.snd_blocked++;
  if (sound_state.snd_blocked !== 1) return;

  if (output !== null && output.context.state !== "closed") {
    output.context.suspend().catch(() => {});
  }
  soundCallbacks?.onBlockSound();
}

export function S_UnblockSound(): void {
  sound_state.snd_blocked--;
  if (sound_state.snd_blocked > 0) return;

  // Resume whatever the reported state: suspend() is async, so a page hidden
  // and shown again quickly can still read 'running' here and then go
  // suspended, and iOS reports 'interrupted' after a call or backgrounding.
  if (output !== null && output.context.state !== "closed") {
    output.context.resume().catch(() => {});
  }
  soundCallbacks?.onUnblockSound();
}

// Output level meter: Ironwail snd_mix.c S_UpdateLevels. Ironwail drives
// gamepad rumble from how loud the mix is. The C runs it over the paintbuffer;
// there is no software mixer here, so an AnalyserNode reads what masterGain
// sends out (sound effects only, mixed down to mono). The coefficients are
// per sample, so the envelopes follow the device rate.
const LEVEL_FFT_SIZE = 4096; // ~85 ms at 48 kHz, several frames
const levelSamples = new Float32Array(LEVEL_FFT_SIZE);
let levelLastTime = 0;
let snd_lofreqlevel = 0;
let snd_hifreqlevel = 0;

/**
 * Brings the two level envelopes up to date with the audio played since the
 * last call. The levels are 0 while nothing can be heard.
 */
export function S_UpdateLevels(): void {
  if (
    output === null || output.context.state !== "running" || volume.value <= 0
  ) {
    S_ClearFilteredLevels();
    return;
  }

  const { context, analyser } = output;
  if (analyser === null) {
    if (typeof context.createAnalyser !== "function") return;
    output.analyser = context.createAnalyser();
    output.analyser.fftSize = LEVEL_FFT_SIZE;
    (output.underwater?.node ?? output.masterGain).connect(output.analyser);
    levelLastTime = context.currentTime;
    return;
  }

  const now = context.currentTime;
  const count = Math.min(
    LEVEL_FFT_SIZE,
    Math.round((now - levelLastTime) * context.sampleRate),
  );
  if (count <= 0) return; // no new samples yet
  levelLastTime = now;

  analyser.getFloatTimeDomainData(levelSamples);

  // The C divides the volume back out, so rumble doesn't follow it
  const scale = 0.5 / volume.value;
  // the newest samples are at the end of the buffer
  for (let i = LEVEL_FFT_SIZE - count; i < LEVEL_FFT_SIZE; i++) {
    // The C sums |left| + |right| of a paintbuffer that S_PaintChannels has
    // halved for headroom, which comes to one unhalved mono sample here
    const sample = Math.abs(levelSamples[i]) * scale;
    snd_lofreqlevel += (sample - snd_lofreqlevel) * 1e-3;
    snd_hifreqlevel += (sample - snd_hifreqlevel) * 1e-2;
  }
}

export function S_GetLoFreqLevel(): number {
  return snd_lofreqlevel;
}

export function S_GetHiFreqLevel(): number {
  return snd_hifreqlevel;
}

function S_ClearFilteredLevels(): void {
  snd_lofreqlevel = 0;
  snd_hifreqlevel = 0;
}

// The references end the game with Sys_Error for all three refusals
function S_FindName(name: string): sfx_t | null {
  if (name.length === 0) {
    Con_Printf("S_FindName: NULL name\n");
    return null;
  }

  if (name.length >= 64) { // MAX_QPATH
    Con_Printf("Sound name too long: %s\n", name);
    return null;
  }

  const known = known_sfx.get(name);
  if (known !== undefined) {
    return known;
  }

  if (known_sfx.size >= MAX_SFX) {
    Con_Printf("S_FindName: out of sfx_t\n");
    return null;
  }

  const sfx: sfx_t = { name, cache: null };
  known_sfx.set(name, sfx);
  return sfx;
}

export function S_PrecacheSound(name: string): sfx_t | null {
  if (output === null || nosound.value !== 0) {
    return null;
  }

  const sfx = S_FindName(name);

  // cache it in
  if (sfx !== null && precache.value !== 0) {
    S_LoadSound(sfx);
  }

  return sfx;
}

/** Picks a channel based on priorities, empty slots, number of channels */
function SND_PickChannel(
  entnum: number,
  entchannel: number,
): channel_t | null {
  // Check for replacement sound, or find the best one to replace
  let first_to_die: channel_t | null = null;
  let life_left = 0x7fffffff;
  const paintedtime = sound_state.paintedtime;
  const viewentity = listener !== null ? listener.viewentity : 0;

  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];

    // channel 0 never overrides
    if (
      entchannel !== 0 &&
      ch.entnum === entnum &&
      (ch.entchannel === entchannel || entchannel === -1)
    ) {
      // allways override sound from same entity
      first_to_die = ch;
      break;
    }

    // In C the mixer clears sfx when a sound runs out. Here a channel with no
    // voice is silent, so treat it as finished: not protected, and end = 0 so
    // it wins like an empty one.
    const playing = ch.sfx !== null && ch.voice !== null;

    // don't let monster sounds override player sounds
    if (ch.entnum === viewentity && entnum !== viewentity && playing) {
      continue;
    }

    const end = playing ? ch.end : 0;
    if (end - paintedtime < life_left) {
      life_left = end - paintedtime;
      first_to_die = ch;
    }
  }

  if (first_to_die === null) {
    if (snd_show.value !== 0) {
      console.log("SND_PickChannel: no free channel!");
    }

    return null;
  }

  first_to_die.sfx = null;
  S_StopVoice(first_to_die);

  return first_to_die;
}

function SND_Spatialize(ch: channel_t): void {
  // anything coming from the view entity will always be full volume
  if (listener !== null && ch.entnum === listener.viewentity) {
    ch.leftvol = ch.master_vol;
    ch.rightvol = ch.master_vol;
    return;
  }

  // calculate stereo separation and distance attenuation
  const source = ch.origin;
  let source_vec_0 = source[0] - listener_origin[0];
  let source_vec_1 = source[1] - listener_origin[1];
  let source_vec_2 = source[2] - listener_origin[2];

  // VectorNormalize: get length then normalize
  let dist = Math.sqrt(
    source_vec_0 * source_vec_0 + source_vec_1 * source_vec_1 +
      source_vec_2 * source_vec_2,
  );
  if (dist > 0) {
    source_vec_0 /= dist;
    source_vec_1 /= dist;
    source_vec_2 /= dist;
  }

  dist *= ch.dist_mult;

  // dot product with normalized source vector gives [-1, 1]
  const dot = listener_right[0] * source_vec_0 +
    listener_right[1] * source_vec_1 + listener_right[2] * source_vec_2;

  const rscale = 1.0 + dot;
  const lscale = 1.0 - dot;

  // add in distance effect
  let scale = (1.0 - dist) * rscale;
  ch.rightvol = Math.floor(ch.master_vol * scale);
  if (ch.rightvol < 0) ch.rightvol = 0;

  scale = (1.0 - dist) * lscale;
  ch.leftvol = Math.floor(ch.master_vol * scale);
  if (ch.leftvol < 0) ch.leftvol = 0;
}

export function S_StartSound(
  entnum: number,
  entchannel: number,
  sfx: sfx_t | null,
  origin: ArrayLike<number>,
  fvol: number,
  attenuation: number,
): void {
  if (output === null || sfx === null || nosound.value !== 0) {
    return;
  }

  const vol = Math.floor(fvol * 255);

  // pick a channel to play on
  const target_chan = SND_PickChannel(entnum, entchannel);
  if (target_chan === null) {
    return;
  }

  // spatialize
  target_chan.origin[0] = origin[0];
  target_chan.origin[1] = origin[1];
  target_chan.origin[2] = origin[2];
  target_chan.dist_mult = attenuation / sound_nominal_clip_dist;
  target_chan.master_vol = vol;
  target_chan.entnum = entnum;
  target_chan.entchannel = entchannel;

  SND_Spatialize(target_chan);

  if (target_chan.leftvol === 0 && target_chan.rightvol === 0) {
    return; // not audible at all
  }

  // new channel
  const sc = S_LoadSound(sfx);
  if (sc === null) {
    return; // couldn't load the sound's data
  }

  target_chan.sfx = sfx;
  target_chan.pos = 0;
  target_chan.end = sound_state.paintedtime + sc.length;
  target_chan.startframe = updateFrame;

  // if an identical sound has also been started this frame, offset the pos
  // a bit to keep it from just making the first one louder.
  // C tests !check->pos (not mixed yet); with no mixer, startframe says
  // the channel was started since the last S_Update.
  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const check = channels[i];
    if (check === target_chan) {
      continue;
    }

    if (check.sfx === sfx && check.startframe === updateFrame) {
      // QuakeSpasm/Ironwail (LordHavoc) skip: id's clamp against
      // target_chan->end let the skip run past the end of short sounds
      const skip = Math.floor(
        Math.random() * Math.min(Math.floor(0.1 * SND_SPEED), sc.length),
      ); // rand() % skip
      target_chan.pos += skip;
      target_chan.end -= skip;
      break;
    }
  }

  S_StartVoice(target_chan, sc);
}

export function S_StopSound(entnum: number, entchannel: number): void {
  // C's loop too, so it misses the last NUM_AMBIENTS dynamic channels
  for (let i = 0; i < MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];
    if (ch.entnum === entnum && ch.entchannel === entchannel) {
      ch.end = 0;
      ch.sfx = null;
      S_StopVoice(ch);
      return;
    }
  }
}

export function S_StopAllSounds(): void {
  if (output === null) {
    return;
  }

  sound_state.total_channels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  for (const ch of channels) {
    S_StopVoice(ch);

    // Q_memset(channels, 0, MAX_CHANNELS * sizeof(channel_t))
    ch.sfx = null;
    ch.leftvol = 0;
    ch.rightvol = 0;
    ch.end = 0;
    ch.pos = 0;
    ch.entnum = 0;
    ch.entchannel = 0;
    ch.origin.fill(0);
    ch.dist_mult = 0;
    ch.master_vol = 0;
    ch.startframe = -1;
  }
}

/**
 * Updates the volumes of ambient sounds (water, wind, etc.) based on the
 * leaf the listener is in.
 */
function S_UpdateAmbientSounds(): void {
  // calc ambient sound levels
  if (listener === null || listener.worldmodel === null) {
    // C: no ambients (or underwater filter) when disconnected
    S_SetUnderwaterIntensity(0);
    return;
  }

  const leaf = Mod_PointInLeaf(listener_origin, listener.worldmodel);
  // Ironwail: cl.forceunderwater (//v_water) filters in any leaf
  S_SetUnderwaterIntensity(
    listener.forceunderwater ?
      1 :
      S_UnderwaterIntensityForContents(leaf.contents),
  );
  if (ambient_level.value === 0) {
    // Clear all ambient channels. The C mixer skips a channel without sfx;
    // here the looping Web Audio source has to be stopped as well, or it
    // keeps playing at its last gain. master_vol is kept, as in C, so the
    // fade carries on from it, and the loop below restarts the source.
    for (let i = 0; i < NUM_AMBIENTS; i++) {
      channels[i].sfx = null;
      S_StopVoice(channels[i]);
    }

    return;
  }

  const fade = listener.frametime * ambient_fade.value;

  for (let i = 0; i < NUM_AMBIENTS; i++) {
    const chan = channels[i];
    chan.sfx = ambient_sfx[i];

    // Skip if no sound precached for this ambient type
    if (chan.sfx === null) {
      continue;
    }

    let vol = ambient_level.value * leaf.ambient_sound_level[i];
    if (vol < 8) {
      vol = 0;
    }

    // don't adjust volume too fast
    if (chan.master_vol < vol) {
      chan.master_vol = Math.min(chan.master_vol + fade, vol);
    } else if (chan.master_vol > vol) {
      chan.master_vol = Math.max(chan.master_vol - fade, vol);
    }

    chan.leftvol = chan.rightvol = chan.master_vol;
    S_UpdateLoopingVoice(chan, chan.sfx);
  }
}

export function S_Update(
  origin: ArrayLike<number>,
  _forward: ArrayLike<number>,
  right: ArrayLike<number>,
  _up: ArrayLike<number>,
): void {
  if (output === null || nosound.value !== 0) {
    return;
  }

  // Sounds started before this point count as mixed (see S_StartSound)
  updateFrame++;

  listener_origin[0] = origin[0];
  listener_origin[1] = origin[1];
  listener_origin[2] = origin[2];

  listener_right[0] = right[0];
  listener_right[1] = right[1];
  listener_right[2] = right[2];

  // Update general area ambient sound sources
  S_UpdateAmbientSounds();

  // advance the play clock (S_Update_ -> GetSoundtime / S_PaintChannels)
  S_UpdatePaintedtime(output.context.currentTime);

  // Update master volume smoothly to avoid zipper noise
  S_RampParam(
    output.masterGain.gain,
    volume.value,
    output.context.currentTime,
  );

  let combine: channel_t | null = null;
  // nothing below adds or clears channels (S_StaticSound, S_StopAllSounds)
  const total_channels = sound_state.total_channels;

  // update spatialization for static and dynamic sounds
  // (ambients are handled by S_UpdateAmbientSounds)
  for (let i = NUM_AMBIENTS; i < total_channels; i++) {
    const ch = channels[i];

    if (ch.sfx === null) {
      continue;
    }
    SND_Spatialize(ch); // respatialize channel
    if (ch.leftvol === 0 && ch.rightvol === 0) {
      continue;
    }

    // try to combine static sounds with a previous channel of the same
    // sound effect so we don't mix five torches every frame

    if (i >= MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS) {
      // see if it can just use the last one
      if (combine !== null && combine.sfx === ch.sfx) {
        combine.leftvol += ch.leftvol;
        combine.rightvol += ch.rightvol;
        ch.leftvol = ch.rightvol = 0;
        continue;
      }

      // search for one
      let j: number;
      for (j = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS; j < i; j++) {
        if (channels[j].sfx === ch.sfx) {
          break;
        }
      }
      combine = channels[j];

      // mirrors the C: j stops at i, so it never reaches total_channels
      // and an unmatched channel becomes the next combine target itself
      if (j === total_channels) {
        combine = null;
      } else {
        if (combine !== ch) {
          combine.leftvol += ch.leftvol;
          combine.rightvol += ch.rightvol;
          ch.leftvol = ch.rightvol = 0;
        }

        continue;
      }
    }
  }

  // Web-only: the port has no mixer (S_Update_ / S_PaintChannels), so
  // start or update each channel's WebAudio nodes from the volumes above,
  // after combining has moved volume onto earlier channels. Summed volumes
  // over 255 are clamped by SND_ChannelGain, as the C mixer clamps them.
  for (let i = NUM_AMBIENTS; i < total_channels; i++) {
    const ch = channels[i];

    if (ch.sfx === null) {
      continue;
    }

    if (i >= NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS) {
      S_UpdateLoopingVoice(ch, ch.sfx);
    } else {
      S_UpdateVoice(ch);
    }
  }
}

/**
 * The port has no mixer, so paintedtime (in SND_SPEED sample frames, the same
 * units as sfxcache_t.length after ResampleSfx) is taken from the AudioContext
 * clock. Looping channels get their end pushed on, as S_PaintChannels does when
 * it wraps a sound back to loopstart.
 */
function S_UpdatePaintedtime(currentTime: number): void {
  const paintedtime = Math.floor(currentTime * SND_SPEED);
  sound_state.paintedtime = paintedtime;

  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];
    if (ch.sfx === null || ch.voice === null || ch.end > paintedtime) {
      continue;
    }

    const sc = ch.sfx.cache;
    if (sc === null || sc.loopstart < 0 || sc.length <= sc.loopstart) {
      continue;
    }

    // ch->pos = sc->loopstart; ch->end = ltime + sc->length - ch->pos;
    const looplen = sc.length - sc.loopstart;
    ch.end += Math.ceil((paintedtime - ch.end + 1) / looplen) * looplen;
  }
}

/** Play a sound at full volume, no attenuation */
export function S_LocalSound(name: string): void {
  if (output === null || nosound.value !== 0) {
    return;
  }

  const sfx = S_PrecacheSound(name);
  if (sfx === null) {
    Con_Printf("S_LocalSound: can't cache %s\n", name);
    return;
  }

  S_StartSound(
    listener !== null ? listener.viewentity : 0,
    -1,
    sfx,
    vec3_origin,
    1,
    1,
  );
}

export function S_StaticSound(
  sfx: sfx_t | null,
  origin: ArrayLike<number>,
  vol: number,
  attenuation: number,
): void {
  if (sfx === null || output === null) {
    return;
  }

  if (sound_state.total_channels >= MAX_CHANNELS) {
    Con_Printf("total_channels == MAX_CHANNELS\n");
    return;
  }

  const ss = channels[sound_state.total_channels];
  sound_state.total_channels++;

  const sc = S_LoadSound(sfx);
  if (sc === null) {
    return;
  }

  if (sc.loopstart < 0) {
    Con_Printf("Sound %s not looped\n", sfx.name);
    return;
  }

  ss.sfx = sfx;
  ss.origin[0] = origin[0];
  ss.origin[1] = origin[1];
  ss.origin[2] = origin[2];
  ss.master_vol = vol;
  ss.dist_mult = (attenuation / 64) / sound_nominal_clip_dist;
  ss.entnum = -1; // -1 = static world sound, not from any entity
  ss.entchannel = 0;

  ss.end = sound_state.paintedtime + sc.length;

  SND_Spatialize(ss);

  // S_Update starts it once it can be heard
}

let s_play_hash = 345; // static int hash=345; in S_Play
let s_playvol_hash = 543; // static int hash=543; in S_PlayVol

/**
 * `play`, and `play2`, which is heard at full volume anywhere.
 * @see Quakespasm-Spiked Quake/snd_dma.c S_Play
 */
function S_Play(): void {
  const attenuation = Cmd_Argv(0).toLowerCase() === "play2" ? 0 : 1;
  for (let i = 1; i < Cmd_Argc(); i++) {
    let name = Cmd_Argv(i);
    if (name.indexOf(".") === -1) {
      name += ".wav";
    }

    const sfx = S_PrecacheSound(name);
    S_StartSound(s_play_hash++, 0, sfx, listener_origin, 1.0, attenuation);
  }
}

function S_PlayVol(): void {
  for (let i = 1; i < Cmd_Argc(); i += 2) {
    let name = Cmd_Argv(i);
    if (name.indexOf(".") === -1) {
      name += ".wav";
    }

    const sfx = S_PrecacheSound(name);
    const vol = Q_atof(Cmd_Argv(i + 1));
    S_StartSound(s_playvol_hash++, 0, sfx, listener_origin, vol, 1.0);
  }
}

function S_SoundList(): void {
  let total = 0;

  for (const { name, cache } of known_sfx.values()) {
    if (cache === null) continue;

    const size = cache.length * cache.width;
    total += size;

    Con_Printf("%s : %d (%s)\n", name, size, cache.loopstart >= 0 ? "L" : " ");
  }

  Con_Printf("Total resident: %d\n", total);
}

function S_SoundInfo_f(): void {
  if (output === null) {
    Con_Printf("sound system not started\n");
    return;
  }

  // shm->samplebits, channels and speed
  Con_Printf("%d bit, %s, %d Hz\n", 16, "stereo", SND_SPEED);
}

// Smooth ramp time constant (10 ms) to eliminate zipper noise on live updates
const SND_PARAM_TIME_CONSTANT = 0.01;

function S_RampParam(param: AudioParam, value: number, now: number): void {
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, now, SND_PARAM_TIME_CONSTANT);
  } else {
    param.value = value;
  }
}

/** A caught error's message, for the console */
function S_ErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The sound's AudioBuffer, made on first use and shared by its channels */
function S_GetAudioBuffer(context: AudioContext, sc: sfxcache_t): AudioBuffer {
  if (sc.audioBuffer !== null) return sc.audioBuffer;

  const audioBuffer = context.createBuffer(1, sc.length, SND_SPEED);
  const samples = audioBuffer.getChannelData(0);

  if (sc.width === 1) {
    for (let i = 0; i < sc.length; i++) {
      samples[i] = (sc.data[i] - 128) / 128.0;
    }
  } else {
    const view = new DataView(sc.data.buffer, sc.data.byteOffset);
    for (let i = 0; i < sc.length; i++) {
      samples[i] = view.getInt16(i * 2, true) / 32768.0;
    }
  }

  sc.audioBuffer = audioBuffer;
  return audioBuffer;
}

/**
 * Plays sc on a channel, from chan.pos at its current volumes. Does nothing
 * until a user gesture has the AudioContext running.
 */
function S_StartVoice(chan: channel_t, sc: sfxcache_t): void {
  if (output === null || output.context.state !== "running") {
    return;
  }

  const { context, masterGain } = output;

  try {
    const source = context.createBufferSource();
    source.buffer = S_GetAudioBuffer(context, sc);

    if (sc.loopstart >= 0) {
      source.loop = true;
      source.loopStart = sc.loopstart / SND_SPEED;
      source.loopEnd = sc.length / SND_SPEED;
    }

    // One gain per ear into a ChannelMerger, as the C mixer scales each side
    // by leftvol and rightvol. (A StereoPannerNode is equal-power, which would
    // play a centred sound 3 dB quieter than Quake does.) masterGain applies
    // the volume cvar.
    const leftGain = context.createGain();
    const rightGain = context.createGain();
    const merger = context.createChannelMerger(2);
    leftGain.gain.value = SND_ChannelGain(chan.leftvol);
    rightGain.gain.value = SND_ChannelGain(chan.rightvol);

    source.connect(leftGain);
    source.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(masterGain);

    const voice: ChannelVoice = { source, leftGain, rightGain };

    if (!source.loop) {
      source.onended = () => {
        // also sent after stop(), when the channel may have a new voice
        if (chan.voice === voice) {
          chan.voice = null;
          chan.sfx = null;
          chan.end = 0;
        }
      };
    }

    // S_StartSound may have offset the start (identical sounds this frame)
    source.start(0, chan.pos < sc.length ? chan.pos / SND_SPEED : 0);
    chan.voice = voice;
  } catch (e) {
    Con_DPrintf("Web Audio playback error: %s\n", S_ErrorMessage(e));
  }
}

/**
 * Per-side channel gain. SND_PaintChannelFrom8/16 clamp leftvol and rightvol
 * to 255 independently before scaling the sample.
 */
function SND_ChannelGain(vol: number): number {
  return Math.min(Math.max(vol, 0), 255) / 255;
}

/** Moves a playing channel's gains to its current volumes */
function S_UpdateVoice(chan: channel_t): void {
  if (output === null || chan.voice === null) {
    return;
  }

  const { leftGain, rightGain } = chan.voice;
  const now = output.context.currentTime;
  S_RampParam(leftGain.gain, SND_ChannelGain(chan.leftvol), now);
  S_RampParam(rightGain.gain, SND_ChannelGain(chan.rightvol), now);
}

/**
 * For ambient and static channels: starts the sound once it can be heard. From
 * then on it plays at gain 0 when out of range, rather than making new nodes
 * each time it comes back.
 */
function S_UpdateLoopingVoice(chan: channel_t, sfx: sfx_t): void {
  if (chan.voice !== null) {
    S_UpdateVoice(chan);
  } else if (chan.leftvol > 0 || chan.rightvol > 0) {
    const sc = S_LoadSound(sfx);
    if (sc !== null) S_StartVoice(chan, sc);
  }
}

function S_StopVoice(chan: channel_t): void {
  if (chan.voice === null) return;

  chan.voice.source.stop();
  chan.voice = null;
}

function S_GetAudioContext(): AudioContext | null {
  return output !== null ? output.context : null;
}

AUDIO_RegisterPort({
  conPrintf: Con_Printf,
  conDPrintf: Con_DPrintf,
  cmdAddCommand: Cmd_AddCommand,
  cmdArgc: Cmd_Argc,
  cmdArgv: Cmd_Argv,
  cmdExists: Cmd_Exists,
  cvarFindVar: Cvar_FindVar,
  cvarRegisterVariable: Cvar_RegisterVariable,
  cvarSetValue: Cvar_SetValue,
  getLooseFileBasePaths: COM_GetLooseFileBasePaths,
  bgmvolume: bgmvolume,
  getAudioContext: S_GetAudioContext,
  setSoundCallbacks: S_SetCallbacks,
  updateLevels: S_UpdateLevels,
  getHiFreqLevel: S_GetHiFreqLevel,
  getLoFreqLevel: S_GetLoFreqLevel,
  umxFindMusic: UMX_FindMusic,
});

INPUT_RegisterPort({
  sBlockSound: S_BlockSound,
  sUnblockSound: S_UnblockSound,
  sUnlockAudio: S_UnlockAudio,
});
