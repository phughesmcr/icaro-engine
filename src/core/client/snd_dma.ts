/// <reference lib="dom" />
// Origin: WinQuake/snd_dma.c; WinQuake/snd_win.c; Ironwail Quake/snd_dma.c; Ironwail Quake/snd_mix.c
// main sound system using Web Audio API
// The underwater filter (snd_waterfx) is Ironwail's: snd_dma.c
// S_UnderwaterIntensityForContents and snd_mix.c S_SetUnderwaterIntensity.

import { URL_SAFE } from "../../platform/trust.ts";
import { Cvar_FindVar, Cvar_RegisterVariable, Cvar_SetValue } from "../cvar.ts";
import { Cmd_AddCommand, Cmd_Argc, Cmd_Argv, Cmd_Exists } from "../cmd.ts";
import { Con_DPrintf, Con_Printf } from "../console.ts";
import { COM_CheckParm, Q_atof } from "../common.ts";
import { COM_GetLooseFileBasePaths } from "../pak.ts";
import { UMX_FindMusic } from "./snd_umx.ts";
import {
  AUDIO_RegisterPort,
  type SoundCallbacks,
} from "../../platform/audio_port.ts";
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import {
  bgmvolume,
  type channel_t,
  channels,
  listener_forward,
  listener_origin,
  listener_right,
  listener_up,
  loadas8bit,
  MAX_CHANNELS,
  MAX_DYNAMIC_CHANNELS,
  sfx_t,
  type sfxcache_t,
  sn,
  sound_nominal_clip_dist,
  volume,
} from "./sound.ts";
import { sound_state } from "./sound_state.ts";
import { S_LoadSound } from "./snd_mem.ts";
import { Mod_PointInLeaf } from "../model/model.ts";
import {
  AMBIENT_SKY,
  AMBIENT_WATER,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  NUM_AMBIENTS,
} from "../bspfile.ts";
import type { SoundListener } from "../render_port.ts";

// WEB AUDIO STATE

let audioContext: AudioContext | null = null;
let masterGain: GainNode | null = null;
// Level meter for gamepad rumble, created on first use (S_UpdateLevels)
let levelAnalyser: AnalyserNode | null = null;

// Known sounds cache
const known_sfx: sfx_t[] = [];
let num_sfx = 0;
const MAX_SFX = 1024; // QuakeSpasm/Ironwail; WinQuake has 512

for (let i = 0; i < MAX_SFX; i++) {
  known_sfx[i] = new sfx_t();
}

// vec3_origin for S_LocalSound (avoids allocating per call)
const _vec3_origin = new Float32Array(3);

// Ambient sounds
const ambient_sfx: (sfx_t | null)[] = new Array<sfx_t | null>(NUM_AMBIENTS)
  .fill(null);
let s_updateframe = 0; // counts S_Update calls, stands in for C's unmixed ch->pos == 0
let sound_started = false;
const snd_ambient = true; // whether ambient sounds are enabled

// The client's SoundListener (docs/design/engine-interfaces.md 2.4), bound once by
// S_SetListener: the view entity, the world for ambient sounds and
// host_frametime. Null until bound, as r_scene.cl was null until set.
let _listener: SoundListener | null = null;
// Callback run by S_UnlockAudio inside a user gesture (cd_audio's autoplay retry)
let _onUnlockAudio = () => {};
// Callbacks run when sound is blocked or unblocked (cd_audio pauses an element
// the AudioContext doesn't carry). Web-only: C has no focus handling for CD.
let _onBlockSound = () => {};
let _onUnblockSound = () => {};

// Rate sounds are cached and played at: WinQuake's snd_win.c sets
// shm->speed = 11025, and QuakeSpasm/Ironwail cache sounds at sndspeed 11025
// too. Each AudioBuffer is created at this rate and Web Audio resamples it to
// the device rate (often 48000), so pitch is exact. Caching at the device rate
// instead made ResampleSfx's 8.8 fixed-point step inexact (11025/48000) and
// played 11 kHz sounds about 1.4% slow and flat.
const SND_SPEED = 11025;

// nosound cvar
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
const snd_show = { name: "snd_show", string: "0", value: 0 };
// Ironwail snd_dma.c: scales the underwater filter, 0 (off) to 2
const snd_waterfx = {
  name: "snd_waterfx",
  string: "1",
  value: 1,
  archive: true,
};

// The name snd_waterfx_worklet.js registers. Not imported from there: that
// would put the worklet's module in the engine's bundle too.
const WATERFX_PROCESSOR_NAME = "icaro-snd-waterfx";
// Ironwail's mix rate (snd_mixspeed's default): its filter coefficient is per
// sample at this rate
const WATERFX_MIX_SPEED = 44100;
// Ironwail snd_mix.c's underwater struct
let underwater_intensity = 0;
let underwater_alpha = 1;
// Web-only: the filter's node and its coefficient, once the worklet has loaded
let underwaterNode: AudioWorkletNode | null = null;
let underwaterParam: AudioParam | null = null;

/** Safari before 14.1 has only the prefixed constructor */
interface WebkitAudioWindow {
  webkitAudioContext?: typeof AudioContext;
}

export function S_Init() {
  Con_Printf("\nSound Initialization\n");

  Cvar_RegisterVariable(nosound);
  Cvar_RegisterVariable(volume);
  Cvar_RegisterVariable(precache);
  Cvar_RegisterVariable(loadas8bit);
  Cvar_RegisterVariable(bgmvolume);
  Cvar_RegisterVariable(ambient_level);
  Cvar_RegisterVariable(ambient_fade);
  Cvar_RegisterVariable(snd_noextraupdate);
  Cvar_RegisterVariable(snd_show);
  Cvar_RegisterVariable(snd_waterfx);

  Cmd_AddCommand("play", S_Play);
  Cmd_AddCommand("playvol", S_PlayVol);
  Cmd_AddCommand("stopsound", S_StopAllSoundsC);
  Cmd_AddCommand("soundlist", S_SoundList);
  Cmd_AddCommand("soundinfo", S_SoundInfo_f);

  if (nosound.value) {
    Con_Printf("Sound disabled via nosound cvar\n");
    return;
  }

  // Initialize Web Audio API
  try {
    const win: typeof globalThis & WebkitAudioWindow = window;
    const AudioCtx = win.AudioContext || win.webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: "interactive" });
    audioContext = ctx;
    // old webkitAudioContext is not an EventTarget
    if (typeof ctx.addEventListener === "function") {
      ctx.addEventListener("statechange", S_OnContextStateChange);
    }
    const gain = ctx.createGain();
    masterGain = gain;
    gain.connect(ctx.destination);
    gain.gain.value = volume.value;

    S_LoadUnderwaterFilter(ctx, gain);

    // started while the page is hidden: stay blocked (S_BlockSound)
    if (sound_state.snd_blocked > 0) ctx.suspend();

    sound_started = true;
    sound_state.snd_initialized = true;

    Con_Printf("Web Audio API initialized (%d Hz)\n", ctx.sampleRate);
  } catch (e) {
    Con_Printf("Failed to initialize Web Audio API: %s\n", S_ErrorMessage(e));
    return;
  }

  // Set up DMA-equivalent state
  sn.speed = SND_SPEED;
  sn.samplebits = 16;
  sn.channels = 2;
  sn.samples = 16384;
  sn.samplepos = 0;
  sn.soundalive = true;
  sn.gamealive = true;
  sn.submission_chunk = 1;
  sn.buffer = new Uint8Array(sn.samples * (sn.samplebits / 8));
  sound_state.shm = sn;

  sound_state.total_channels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  Con_Printf("Sound sampling rate: %d\n", sn.speed);

  // The end of C's S_Init. This was in S_Startup, which nothing calls, so the
  // water and wind ambients were never loaded.
  ambient_sfx[AMBIENT_WATER] = S_PrecacheSound("ambience/water1.wav");
  ambient_sfx[AMBIENT_SKY] = S_PrecacheSound("ambience/wind2.wav");
}

export function S_Shutdown() {
  if (!sound_started) {
    return;
  }

  sound_started = false;
  sound_state.snd_initialized = false;

  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }

  masterGain = null;
  levelAnalyser = null;
  underwaterNode = null;
  underwaterParam = null;
  underwater_intensity = 0;
  underwater_alpha = 1;
  S_ClearFilteredLevels();
  num_sfx = 0;
}

/**
 * Web-only (no C equivalent): puts Ironwail's underwater filter, an
 * AudioWorklet (snd_waterfx_worklet.js), between masterGain and the output.
 * Music doesn't go through masterGain, as Ironwail paints it after the filter.
 * Without AudioWorklet (an insecure origin, an old browser), or if the module
 * doesn't load or its processor fails, sound plays unfiltered.
 */
function S_LoadUnderwaterFilter(ctx: AudioContext, gain: GainNode): void {
  if (
    ctx.audioWorklet === undefined ||
    typeof ctx.audioWorklet.addModule !== "function" ||
    typeof globalThis.AudioWorkletNode !== "function"
  ) {
    return;
  }

  // vite.config.ts rewrites this URL to the bundled chunk's
  const url = new URL("./snd_waterfx_worklet.js", import.meta.url).href;

  ctx.audioWorklet.addModule(url).then(() => {
    if (audioContext !== ctx) return; // shut down while loading

    const node = new globalThis.AudioWorkletNode(ctx, WATERFX_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: "explicit",
    });
    const param = node.parameters.get("alpha");
    if (param === undefined) return;

    node.connect(ctx.destination);
    gain.disconnect();
    gain.connect(node);
    // Ironwail's S_UpdateLevels runs on the filtered mix
    if (levelAnalyser !== null) node.connect(levelAnalyser);

    underwaterNode = node;
    underwaterParam = param;
    S_ApplyUnderwaterAlpha();

    // A processor that throws outputs silence from then on: go round it
    node.onprocessorerror = () => {
      if (underwaterNode !== node) return; // shut down since
      Con_DPrintf("The underwater sound filter failed\n");
      underwaterNode = null;
      underwaterParam = null;
      node.disconnect();
      gain.disconnect();
      gain.connect(ctx.destination);
      if (levelAnalyser !== null) gain.connect(levelAnalyser);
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
  if (underwaterParam === null || audioContext === null) return;

  underwaterParam.value = 1 -
    Math.pow(1 - underwater_alpha, WATERFX_MIX_SPEED / audioContext.sampleRate);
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
  const host_frametime = _listener !== null ? _listener.frametime : 0;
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

export function S_Startup() {
  if (!sound_state.snd_initialized) {
    return;
  }

  S_ResumeContext();

  sound_started = true;
}

/**
 * Binds the client's SoundListener (2.4), or null to unbind (tests).
 * CL_Host_Register injects it; a host with no client leaves it null.
 */
export function S_SetListener(listener: SoundListener | null): void {
  _listener = listener;
}

/**
 * The platform audio port's callbacks (audio unlock, block, unblock), which
 * the CD/BGM driver injects through audio_port.setSoundCallbacks.
 */
export function S_SetCallbacks(callbacks: SoundCallbacks): void {
  if (callbacks.onUnlockAudio !== undefined) {
    _onUnlockAudio = callbacks.onUnlockAudio;
  }

  if (callbacks.onBlockSound !== undefined) {
    _onBlockSound = callbacks.onBlockSound;
  }

  if (callbacks.onUnblockSound !== undefined) {
    _onUnblockSound = callbacks.onUnblockSound;
  }
}

/**
 * Web-only (no C equivalent). iOS leaves the context 'interrupted' after a
 * call, Siri or an alarm without hiding the page, so resume from any state
 * but 'running' or 'closed'. May reject without a user gesture; the next
 * gesture's S_UnlockAudio retries.
 */
function S_ResumeContext() {
  if (audioContext === null || sound_state.snd_blocked > 0) return;
  if (audioContext.state === "running" || audioContext.state === "closed") {
    return;
  }

  audioContext.resume().catch(() => {});
}

// Web-only: try to recover when the context leaves 'running' unblocked.
function S_OnContextStateChange() {
  S_ResumeContext();
}

/**
 * Called from user gesture handlers (mouse/keyboard/touch) to unlock the AudioContext.
 * Web Audio API requires a user gesture before audio can play.
 */
export function S_UnlockAudio() {
  // A blocked (hidden) page stays silent until S_UnblockSound.
  S_ResumeContext();

  if (sound_state.snd_blocked <= 0) {
    _onUnlockAudio();
  }
}

/**
 * Ported from snd_win.c. The wave-out path counts blocks and silences the
 * device on the first (waveOutReset); suspending the AudioContext is the
 * Web Audio equivalent. Nothing is mixed while hidden anyway: the frame
 * loop runs on requestAnimationFrame, which the browser pauses.
 */
export function S_BlockSound() {
  sound_state.snd_blocked++;

  if (
    sound_state.snd_blocked === 1 && audioContext !== null &&
    audioContext.state !== "closed"
  ) {
    audioContext.suspend().catch(() => {});
  }

  if (sound_state.snd_blocked === 1) {
    _onBlockSound();
  }
}

export function S_UnblockSound() {
  sound_state.snd_blocked--;

  // Resume whatever the reported state: suspend() is async, so a page hidden
  // and shown again quickly can still read 'running' here and then go
  // suspended, and iOS reports 'interrupted' after a call or backgrounding.
  if (
    sound_state.snd_blocked <= 0 && audioContext !== null &&
    audioContext.state !== "closed"
  ) {
    audioContext.resume().catch(() => {});
  }

  if (sound_state.snd_blocked <= 0) {
    _onUnblockSound();
  }
}

// Output level meter: Ironwail snd_mix.c S_UpdateLevels. Ironwail drives
// gamepad rumble from how loud the mix is. The C runs it over the paintbuffer;
// there is no software mixer here, so an AnalyserNode reads what masterGain
// sends out (sound effects only, mixed down to mono). The coefficients are
// per sample, so the envelopes follow the device rate.
const LEVEL_FFT_SIZE = 4096; // ~85 ms at 48 kHz, several frames
const _levelSamples = new Float32Array(LEVEL_FFT_SIZE);
let levelLastTime = 0;
let snd_lofreqlevel = 0;
let snd_hifreqlevel = 0;

/**
 * Brings the two level envelopes up to date with the audio played since the
 * last call. The levels are 0 while nothing can be heard.
 */
export function S_UpdateLevels() {
  if (
    audioContext === null || masterGain === null ||
    audioContext.state !== "running" || volume.value <= 0
  ) {
    S_ClearFilteredLevels();
    return;
  }

  if (levelAnalyser === null) {
    if (typeof audioContext.createAnalyser !== "function") return;
    levelAnalyser = audioContext.createAnalyser();
    levelAnalyser.fftSize = LEVEL_FFT_SIZE;
    (underwaterNode ?? masterGain).connect(levelAnalyser);
    levelLastTime = audioContext.currentTime;
    return;
  }

  const now = audioContext.currentTime;
  const count = Math.min(
    LEVEL_FFT_SIZE,
    Math.round((now - levelLastTime) * audioContext.sampleRate),
  );
  if (count <= 0) return; // no new samples yet
  levelLastTime = now;

  levelAnalyser.getFloatTimeDomainData(_levelSamples);

  // The C divides the volume back out, so rumble doesn't follow it
  const scale = 0.5 / volume.value;
  // the newest samples are at the end of the buffer
  for (let i = LEVEL_FFT_SIZE - count; i < LEVEL_FFT_SIZE; i++) {
    // The C sums |left| + |right| of a paintbuffer that S_PaintChannels has
    // halved for headroom, which comes to one unhalved mono sample here
    const sample = Math.abs(_levelSamples[i]) * scale;
    snd_lofreqlevel += (sample - snd_lofreqlevel) * 1e-3;
    snd_hifreqlevel += (sample - snd_hifreqlevel) * 1e-2;
  }
}

export function S_GetLoFreqLevel() {
  return snd_lofreqlevel;
}

export function S_GetHiFreqLevel() {
  return snd_hifreqlevel;
}

export function S_ClearFilteredLevels() {
  snd_lofreqlevel = 0;
  snd_hifreqlevel = 0;
}

function S_FindName(name: string): sfx_t | null {
  if (!name || name.length === 0) {
    Con_Printf("S_FindName: NULL name\n");
    return null;
  }

  if (name.length >= 64) { // MAX_QPATH
    Con_Printf("Sound name too long: %s\n", name);
    return null;
  }

  // see if already loaded
  for (let i = 0; i < num_sfx; i++) {
    if (known_sfx[i].name === name) {
      return known_sfx[i];
    }
  }

  if (num_sfx >= MAX_SFX) {
    Con_Printf("S_FindName: out of sfx_t\n");
    return null;
  }

  const sfx = known_sfx[num_sfx];
  sfx.name = name;
  sfx.cache = null;
  num_sfx++;

  return sfx;
}

export function S_PrecacheSound(name: string): sfx_t | null {
  if (!sound_started || nosound.value) {
    return null;
  }

  const sfx = S_FindName(name);

  // cache it in
  if (precache.value) {
    S_LoadSound(sfx);
  }

  return sfx;
}

export function S_TouchSound(name: string): void {
  if (!sound_started || nosound.value) {
    return;
  }

  S_FindName(name);
}

/** Picks a channel based on priorities, empty slots, number of channels */
export function SND_PickChannel(
  entnum: number,
  entchannel: number,
): channel_t | null {
  // Check for replacement sound, or find the best one to replace
  let first_to_die = -1;
  let life_left = 0x7fffffff;
  const paintedtime = sound_state.paintedtime;

  for (
    let ch_idx = NUM_AMBIENTS;
    ch_idx < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS;
    ch_idx++
  ) {
    const ch = channels[ch_idx];

    // channel 0 never overrides
    if (
      entchannel !== 0 &&
      ch.entnum === entnum &&
      (ch.entchannel === entchannel || entchannel === -1)
    ) {
      // allways override sound from same entity
      first_to_die = ch_idx;
      break;
    }

    // In C the mixer clears sfx when a sound runs out. Here a channel whose
    // Web Audio source never started (or has gone) is silent, so treat it
    // as finished: not protected, and end = 0 so it wins like an empty one.
    const playing = ch.sfx != null && ch._audioSource != null;

    // don't let monster sounds override player sounds
    const viewent = _listener !== null ? _listener.viewentity : 0;
    if (ch.entnum === viewent && entnum !== viewent && playing) {
      continue;
    }

    const end = playing ? ch.end : 0;
    if (end - paintedtime < life_left) {
      life_left = end - paintedtime;
      first_to_die = ch_idx;
    }
  }

  if (first_to_die === -1) {
    if (snd_show.value) {
      console.log("SND_PickChannel: no free channel!");
    }

    return null;
  }

  if (channels[first_to_die].sfx) {
    channels[first_to_die].sfx = null;
  }

  // Stop any existing Web Audio source on this channel
  _stopWebAudio(channels[first_to_die]);

  return channels[first_to_die];
}

export function SND_Spatialize(ch: channel_t): void {
  // anything coming from the view entity will always be full volume
  if (_listener !== null && ch.entnum === _listener.viewentity) {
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
  if (!sound_started || !sfx) {
    return;
  }

  if (nosound.value) {
    return;
  }

  const vol = Math.floor(fvol * 255);

  // pick a channel to play on
  const target_chan = SND_PickChannel(entnum, entchannel);
  if (!target_chan) {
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
  if (sc == null) {
    target_chan.sfx = null;
    return; // couldn't load the sound's data
  }

  // Verify the sound data is valid
  if (sc.data == null || sc.length === 0) {
    target_chan.sfx = null;
    return;
  }

  target_chan.sfx = sfx;
  target_chan.pos = 0;
  target_chan.end = sound_state.paintedtime + sc.length;
  target_chan.startframe = s_updateframe;

  // if an identical sound has also been started this frame, offset the pos
  // a bit to keep it from just making the first one louder.
  // C tests !check->pos (not mixed yet); with no mixer, startframe says
  // the channel was started since the last S_Update.
  for (
    let ch_idx = NUM_AMBIENTS;
    ch_idx < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS;
    ch_idx++
  ) {
    const check = channels[ch_idx];
    if (check === target_chan) {
      continue;
    }

    if (check.sfx === sfx && check.startframe === s_updateframe) {
      // QuakeSpasm/Ironwail (LordHavoc) skip: id's clamp against
      // target_chan->end let the skip run past the end of short sounds
      const shm = sound_state.shm; // set by S_Init with sound_started
      let skip = shm !== null ? Math.floor(0.1 * shm.speed) : 0;
      if (skip > sc.length) {
        skip = sc.length;
      }
      if (skip > 0) {
        skip = Math.floor(Math.random() * skip); // rand() % skip
      }
      target_chan.pos += skip;
      target_chan.end -= skip;
      break;
    }
  }

  // Play using Web Audio API
  _playWebAudio(sc, target_chan);
}

export function S_StopSound(entnum: number, entchannel: number): void {
  for (let i = 0; i < MAX_DYNAMIC_CHANNELS; i++) {
    if (
      channels[i].entnum === entnum &&
      channels[i].entchannel === entchannel
    ) {
      channels[i].end = 0;
      channels[i].sfx = null;
      _stopWebAudio(channels[i]);

      return;
    }
  }
}

export function S_StopAllSounds(clear: boolean): void {
  if (!sound_started) {
    return;
  }

  sound_state.total_channels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  for (let i = 0; i < MAX_CHANNELS; i++) {
    // Stop any playing Web Audio source before zeroing
    _stopWebAudio(channels[i]);

    // Q_memset(channels, 0, MAX_CHANNELS * sizeof(channel_t)) -- zero ALL fields
    channels[i].sfx = null;
    channels[i].leftvol = 0;
    channels[i].rightvol = 0;
    channels[i].end = 0;
    channels[i].pos = 0;
    channels[i].looping = 0;
    channels[i].entnum = 0;
    channels[i].entchannel = 0;
    channels[i].origin[0] = 0;
    channels[i].origin[1] = 0;
    channels[i].origin[2] = 0;
    channels[i].dist_mult = 0;
    channels[i].master_vol = 0;
    channels[i].startframe = -1;
  }

  if (clear) {
    S_ClearBuffer();
  }
}

function S_StopAllSoundsC() {
  S_StopAllSounds(true);
}

export function S_ClearBuffer() {
  if (!sound_started || !sound_state.shm) {
    return;
  }

  if (sound_state.shm.buffer) {
    sound_state.shm.buffer.fill(0);
  }
}

/**
 * Updates the volumes of ambient sounds (water, wind, etc.) based on the
 * leaf the listener is in.
 */
function S_UpdateAmbientSounds() {
  if (!snd_ambient) {
    return;
  }

  // calc ambient sound levels
  if (_listener === null || _listener.worldmodel == null) {
    // C: no ambients (or underwater filter) when disconnected
    S_SetUnderwaterIntensity(0);
    return;
  }

  const leaf = Mod_PointInLeaf(listener_origin, _listener.worldmodel);
  // Ironwail: cl.forceunderwater (//v_water) filters in any leaf
  let underwater = 0;
  if (_listener.forceunderwater) {
    underwater = 1;
  } else if (leaf != null) {
    underwater = S_UnderwaterIntensityForContents(leaf.contents);
  }
  S_SetUnderwaterIntensity(underwater);
  if (leaf == null || ambient_level.value === 0) {
    // Clear all ambient channels. The C mixer skips a channel without sfx;
    // here the looping Web Audio source has to be stopped as well, or it
    // keeps playing at its last gain. master_vol is kept, as in C, so the
    // fade carries on from it, and the loop below restarts the source.
    for (
      let ambient_channel = 0;
      ambient_channel < NUM_AMBIENTS;
      ambient_channel++
    ) {
      channels[ambient_channel].sfx = null;
      _stopWebAudio(channels[ambient_channel]);
    }

    return;
  }

  const host_frametime = _listener.frametime;

  for (
    let ambient_channel = 0;
    ambient_channel < NUM_AMBIENTS;
    ambient_channel++
  ) {
    const chan = channels[ambient_channel];
    chan.sfx = ambient_sfx[ambient_channel];

    // Skip if no sound precached for this ambient type
    if (chan.sfx == null) {
      continue;
    }

    // Calculate target volume from leaf's ambient level
    let vol = ambient_level.value * leaf.ambient_sound_level[ambient_channel];
    if (vol < 8) {
      vol = 0;
    }

    // don't adjust volume too fast - smooth fade in/out
    if (chan.master_vol < vol) {
      chan.master_vol += host_frametime * ambient_fade.value;
      if (chan.master_vol > vol) {
        chan.master_vol = vol;
      }
    } else if (chan.master_vol > vol) {
      chan.master_vol -= host_frametime * ambient_fade.value;
      if (chan.master_vol < vol) {
        chan.master_vol = vol;
      }
    }

    // Ambient sounds are omnidirectional - same volume in both ears
    chan.leftvol = chan.master_vol;
    chan.rightvol = chan.master_vol;

    // Handle Web Audio playback for ambient sounds.
    // Keep audio nodes alive and just update gain to avoid
    // creating new nodes every time volume crosses zero.
    if (chan.sfx) {
      if (!chan._audioSource) {
        // No audio nodes yet - start playing if audible
        if (chan.leftvol > 0 || chan.rightvol > 0) {
          const sc = S_LoadSound(chan.sfx);
          if (sc) {
            _playWebAudio(sc, chan);
          }
        }
      } else {
        // Audio nodes exist - just update volume (will go to 0 when inaudible)
        _updateWebAudioSpatial(chan);
      }
    }
  }
}

export function S_Update(
  origin: ArrayLike<number>,
  forward: ArrayLike<number>,
  right: ArrayLike<number>,
  up: ArrayLike<number>,
): void {
  if (!sound_started || nosound.value) {
    return;
  }

  // Sounds started before this point count as mixed (see S_StartSound)
  s_updateframe++;

  listener_origin[0] = origin[0];
  listener_origin[1] = origin[1];
  listener_origin[2] = origin[2];

  listener_forward[0] = forward[0];
  listener_forward[1] = forward[1];
  listener_forward[2] = forward[2];

  listener_right[0] = right[0];
  listener_right[1] = right[1];
  listener_right[2] = right[2];

  listener_up[0] = up[0];
  listener_up[1] = up[1];
  listener_up[2] = up[2];

  // Update general area ambient sound sources
  S_UpdateAmbientSounds();

  // advance the play clock (S_Update_ -> GetSoundtime / S_PaintChannels)
  S_UpdatePaintedtime();

  // Update master volume smoothly to avoid zipper noise
  if (masterGain !== null && audioContext !== null) {
    _setAudioParam(masterGain.gain, volume.value, audioContext.currentTime);
  }

  let combine: channel_t | null = null;
  // nothing below adds or clears channels (S_StaticSound, S_StopAllSounds)
  const total_channels = sound_state.total_channels;

  // update spatialization for static and dynamic sounds
  // (ambients are handled by S_UpdateAmbientSounds)
  for (let i = NUM_AMBIENTS; i < total_channels; i++) {
    const ch = channels[i];

    if (!ch.sfx) {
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

    if (!ch.sfx) {
      continue;
    }

    const isStatic = i >= NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS;
    const isAudible = ch.leftvol > 0 || ch.rightvol > 0;

    if (isStatic) {
      // Static/ambient sounds: keep audio nodes alive, just mute/unmute via gain.
      // This avoids creating new AudioBufferSourceNode + GainNodes + merger
      // every time a sound crosses the audibility boundary (which causes memory leaks
      // and event listener accumulation).
      if (!ch._audioSource) {
        // No audio nodes yet - start playing if audible
        if (isAudible) {
          const sc = S_LoadSound(ch.sfx);
          if (sc) {
            _playWebAudio(sc, ch);
          }
        }
      } else {
        // Audio nodes exist - just update volume/panning
        _updateWebAudioSpatial(ch);
      }
    } else if (ch._audioSource) {
      // Dynamic sounds: just update volume/panning
      _updateWebAudioSpatial(ch);
    }
  }
}

/**
 * The port has no mixer, so paintedtime (in shm->speed sample frames, the same
 * units as sfxcache_t.length after ResampleSfx) is taken from the AudioContext
 * clock. Looping channels get their end pushed on, as S_PaintChannels does when
 * it wraps a sound back to loopstart.
 */
function S_UpdatePaintedtime() {
  if (!audioContext || !sound_state.shm) {
    return;
  }

  const paintedtime = Math.floor(
    audioContext.currentTime * sound_state.shm.speed,
  );
  sound_state.paintedtime = paintedtime;

  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];
    if (!ch.sfx || !ch._audioSource || ch.end > paintedtime) {
      continue;
    }

    const sc = ch.sfx.cache;
    if (sc == null || sc.loopstart < 0 || sc.length - sc.loopstart <= 0) {
      continue;
    }

    // ch->pos = sc->loopstart; ch->end = ltime + sc->length - ch->pos;
    const looplen = sc.length - sc.loopstart;
    ch.end += Math.ceil((paintedtime - ch.end + 1) / looplen) * looplen;
  }
}

/** Play a sound at full volume, no attenuation */
export function S_LocalSound(name: string): void {
  if (!sound_started || nosound.value) {
    return;
  }

  const sfx = S_PrecacheSound(name);
  if (!sfx) {
    Con_Printf("S_LocalSound: can't cache %s\n", name);
    return;
  }

  S_StartSound(
    _listener !== null ? _listener.viewentity : 0,
    -1,
    sfx,
    _vec3_origin,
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
  if (sfx == null || !sound_started) {
    return;
  }

  if (sound_state.total_channels >= MAX_CHANNELS) {
    Con_Printf("total_channels == MAX_CHANNELS\n");
    return;
  }

  const ss = channels[sound_state.total_channels];
  sound_state.total_channels++;

  const sc = S_LoadSound(sfx);
  if (sc == null) {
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

  // Static sounds are not played immediately here. S_Update() manages them
  // each frame, starting/stopping playback based on player distance.
}

export function S_ClearPrecache() {
  // nothing to do in web audio
}

export function S_BeginPrecaching() {
  // nothing to do
}

export function S_EndPrecaching() {
  // nothing to do
}

// S_AmbientOff / S_AmbientOn
export function S_AmbientOff() {
  // stub
}

export function S_AmbientOn() {
  // stub
}

// COMMANDS

let s_play_hash = 345; // static int hash=345; in S_Play
let s_playvol_hash = 543; // static int hash=543; in S_PlayVol

function S_Play() {
  for (let i = 1; i < Cmd_Argc(); i++) {
    let name = Cmd_Argv(i);
    if (name.indexOf(".") === -1) {
      name += ".wav";
    }

    const sfx = S_PrecacheSound(name);
    S_StartSound(s_play_hash++, 0, sfx, listener_origin, 1.0, 1.0);
  }
}

function S_PlayVol() {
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

function S_SoundList() {
  let total = 0;

  for (let i = 0; i < num_sfx; i++) {
    const sfx = known_sfx[i];
    const sc = sfx.cache;
    if (!sc) continue;

    const size = sc.length * sc.width * (sc.stereo + 1);
    total += size;

    let info = "";
    if (sc.loopstart >= 0) info += "L";
    else info += " ";

    Con_Printf("%s : %d (%s)\n", sfx.name, size, info);
  }

  Con_Printf("Total resident: %d\n", total);
}

function S_SoundInfo_f() {
  if (!sound_started || !sound_state.shm) {
    Con_Printf("sound system not started\n");
    return;
  }

  Con_Printf(
    "%d bit, %s, %d Hz\n",
    sound_state.shm.samplebits,
    (sound_state.shm.channels === 2) ? "stereo" : "mono",
    sound_state.shm.speed,
  );
}

// Smooth ramp time constant (10 ms) to eliminate zipper noise on live updates
const SND_PARAM_TIME_CONSTANT = 0.01;

function _setAudioParam(param: AudioParam, value: number, now: number): void {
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

// WEB AUDIO PLAYBACK HELPER

function _playWebAudio(sc: sfxcache_t, chan: channel_t): void {
  // masterGain is set and cleared with audioContext
  if (audioContext === null || masterGain === null || sc.data === null) {
    return;
  }

  // Don't play sounds until AudioContext is running (unlocked by user interaction)
  if (audioContext.state !== "running") {
    return;
  }

  try {
    // Cache AudioBuffer on the sfxcache to avoid recreating it every play
    let audioBuffer = sc._audioBuffer;

    const sampleRate = sc.speed || 11025;
    const numSamples = sc.length;

    if (!audioBuffer) {
      const numChannels = (sc.stereo !== 0) ? 2 : 1;

      audioBuffer = audioContext.createBuffer(
        numChannels,
        numSamples,
        sampleRate,
      );

      const channelData = audioBuffer.getChannelData(0);

      if (sc.width === 1) {
        // 8-bit unsigned
        for (let i = 0; i < numSamples; i++) {
          channelData[i] = (sc.data[i] - 128) / 128.0;
        }
      } else {
        // 16-bit signed
        const view = new DataView(sc.data.buffer, sc.data.byteOffset);
        for (let i = 0; i < numSamples; i++) {
          channelData[i] = view.getInt16(i * 2, true) / 32768.0;
        }
      }

      sc._audioBuffer = audioBuffer;
    }

    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;

    // Looping
    if (sc.loopstart >= 0) {
      source.loop = true;
      source.loopStart = sc.loopstart / sampleRate;
      source.loopEnd = numSamples / sampleRate;
    }

    // Volume & spatialization (masterGain already applies volume.value).
    // One gain per ear into a ChannelMerger, as the C mixer scales each side
    // by leftvol and rightvol. (A StereoPannerNode is equal-power, which would
    // play a centred sound 3 dB quieter than Quake does.)
    const leftGain = audioContext.createGain();
    const rightGain = audioContext.createGain();
    const merger = audioContext.createChannelMerger(2);
    leftGain.gain.value = SND_ChannelGain(chan.leftvol);
    rightGain.gain.value = SND_ChannelGain(chan.rightvol);

    source.connect(leftGain);
    source.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(masterGain);

    chan._audioSource = source;
    chan._leftGain = leftGain;
    chan._rightGain = rightGain;

    // Handle sound completion for non-looping sounds
    if (!source.loop) {
      source.onended = function () {
        // Mark channel as finished
        if (chan._audioSource === source) {
          chan._audioSource = null;
          chan._leftGain = null;
          chan._rightGain = null;
          chan.sfx = null;
          chan.end = 0;
        }
      };
    }

    // S_StartSound may have offset the start (identical sounds this frame)
    if (chan.pos > 0 && chan.pos < numSamples) {
      source.start(0, chan.pos / sampleRate);
    } else {
      source.start();
    }
  } catch (e) {
    Con_DPrintf("Web Audio playback error: %s\n", S_ErrorMessage(e));
  }
}

/**
 * Per-side channel gain. SND_PaintChannelFrom8/16 clamp leftvol and rightvol
 * to 255 independently before scaling the sample.
 */
export function SND_ChannelGain(vol: number): number {
  if (vol > 255) {
    vol = 255;
  }
  if (vol < 0) {
    vol = 0;
  }

  return vol / 255.0;
}

/**
 * Updates the per-ear volumes of a playing sound from its current
 * spatialization using smooth setTargetAtTime transitions to avoid zipper
 * noise.
 */
function _updateWebAudioSpatial(chan: channel_t): void {
  // _playWebAudio sets and _stopWebAudio clears both gains together
  const leftGain = chan._leftGain;
  const rightGain = chan._rightGain;
  if (
    leftGain === null || leftGain === undefined || rightGain === null ||
    rightGain === undefined
  ) {
    return;
  }

  const now = audioContext !== null ? audioContext.currentTime : 0;

  _setAudioParam(leftGain.gain, SND_ChannelGain(chan.leftvol), now);
  _setAudioParam(rightGain.gain, SND_ChannelGain(chan.rightvol), now);
}

/** Stops and drops the Web Audio nodes of a channel */
function _stopWebAudio(chan: channel_t): void {
  if (chan._audioSource) {
    try {
      chan._audioSource.stop();
    } catch { /* ignore */ }
  }

  chan._audioSource = null;
  chan._leftGain = null;
  chan._rightGain = null;
}

/**
 * Returns the Web Audio AudioContext for use by other modules (e.g. cd_audio)
 */
export function S_GetAudioContext(): AudioContext | null {
  return audioContext;
}

export function S_GetMasterGain(): GainNode | null {
  return masterGain;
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
  comCheckParm: COM_CheckParm,
  getLooseFileBasePaths: COM_GetLooseFileBasePaths,
  bgmvolume: bgmvolume,
  getAudioContext: S_GetAudioContext,
  getMasterGain: S_GetMasterGain,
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
