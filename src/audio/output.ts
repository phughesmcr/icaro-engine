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

import { MAX_SOUNDS } from "../sim/engine_defs.ts";
import { URL_SAFE } from "../platform/trust.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetValue,
} from "../console/cvar.ts";
import { cmdAddCommand, cmdArgc, cmdArgv, cmdExists } from "../console/cmd.ts";
import { conDPrintf, conPrintf } from "../console/console.ts";
import { qAtof } from "../util/tokenize.ts";
import { comCheckParm } from "../console/args.ts";
import { comGetLooseFileBasePaths } from "../fs/game_files.ts";
import { umxFindMusic } from "./umx.ts";
import {
  type AudioSoundPort,
  type SoundCallbacks,
} from "../platform/ports/audio_port.ts";
import { inputRegisterPort } from "../platform/ports/input_port.ts";
import {
  bgmvolume,
  type Channel,
  channels,
  type ChannelVoice,
  loadas8bit,
  MAX_CHANNELS,
  MAX_DYNAMIC_CHANNELS,
  type Sfx,
  type SfxCache,
  SND_SPEED,
  soundNominalClipDist,
  volume,
} from "./channels.ts";
import { sLoadSound } from "./sample_cache.ts";
import { vec3Origin } from "../sim/mathlib.ts";
import { modPointInLeaf } from "../sim/model/load.ts";
import {
  AMBIENT_SKY,
  AMBIENT_WATER,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  NUM_AMBIENTS,
} from "../sim/model/bspfile.ts";
import type { SoundListener } from "../platform/ports/render_port.ts";

interface SoundState {
  /**
   * the channels in use: ambients, dynamics, then statics (sStaticSound)
   * @see WinQuake/snd_dma.c total_channels
   */
  totalChannels: number;
  /**
   * the play clock in SND_SPEED sample frames; the port takes it from the
   * AudioContext clock (sUpdatePaintedtime), as it has no mixer
   */
  paintedtime: number;
  /**
   * sBlockSound / sUnblockSound nesting count; > 0 while suspended
   * @see WinQuake/snd_dma.c snd_blocked
   */
  sndBlocked: number;
}

/** The sound globals of snd_dma.c and sound.h that more than one module reads. */
export const soundState: SoundState = {
  totalChannels: 0,
  paintedtime: 0,
  sndBlocked: 0,
};

/** What sInit starts and sShutdown closes */
interface SoundOutput {
  readonly context: AudioContext;
  /** every channel plays into this; its gain is the volume cvar */
  readonly masterGain: GainNode;
  /** the underwater filter, once its worklet has loaded */
  underwater: { node: AudioWorkletNode; alpha: AudioParam } | null;
  /** level meter for gamepad rumble, created on first use (sUpdateLevels) */
  analyser: AnalyserNode | null;
}

/** Null unless sound has started: C's sound_started */
let output: SoundOutput | null = null;

/** The nodes a client program's audio (stream.ts, reverb.ts) joins */
export interface SoundNodes {
  readonly context: AudioContext;
  /** every channel plays into this; its gain is the volume cvar */
  readonly masterGain: GainNode;
}

/**
 * Web-only: the context and master gain, or null while sound is off. The
 * object changes when sound restarts, so a holder can tell its nodes are gone.
 */
export function sOutputNodes(): SoundNodes | null {
  return output;
}

// Quakespasm-Spiked; WinQuake has 512, QuakeSpasm and Ironwail 1024
const MAX_SFX = MAX_SOUNDS;
/**
 * The sounds by name, in the order they were first named (soundlist)
 * @see WinQuake/snd_dma.c known_sfx
 */
const knownSfx = new Map<string, Sfx>();

/** @see WinQuake/snd_dma.c ambient_sfx */
const ambientSfx: (Sfx | null)[] = new Array<Sfx | null>(NUM_AMBIENTS)
  .fill(null);
/** Counts S_Update calls, stands in for C's unmixed ch->pos == 0 */
let updateFrame = 0;

/** @see WinQuake/snd_dma.c listener_origin */
const listenerOrigin = new Float32Array(3);
/** @see WinQuake/snd_dma.c listener_right */
const listenerRight = new Float32Array(3);

/**
 * The client's SoundListener (docs/design/engine-interfaces.md 2.4): the view
 * entity, the world for ambient sounds and hostFrametime. Null until bound.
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

// The name waterfx_worklet.ts registers. Not imported from there: that
// would put the worklet's module in the engine's bundle too.
const WATERFX_PROCESSOR_NAME = "icaro-snd-waterfx";
// Ironwail's mix rate (snd_mixspeed's default): its filter coefficient is per
// sample at this rate
const WATERFX_MIX_SPEED = 44100;
// Ironwail snd_mix.c's underwater struct
let underwaterIntensity = 0;
let underwaterAlpha = 1;

/** Safari before 14.1 has only the prefixed constructor */
interface WebkitAudioWindow {
  webkitAudioContext?: typeof AudioContext;
}

/** @see WinQuake/snd_dma.c S_Init */
export function sInit(): void {
  conPrintf("\nSound Initialization\n");

  cvarRegisterVariable(nosound);
  cvarRegisterVariable(volume);
  cvarRegisterVariable(precache);
  cvarRegisterVariable(loadas8bit);
  cvarRegisterVariable(bgmvolume);
  cvarRegisterVariable(ambient_level);
  cvarRegisterVariable(ambient_fade);
  cvarRegisterVariable(snd_noextraupdate);
  cvarRegisterVariable(snd_mixahead);
  cvarRegisterVariable(snd_show);
  cvarRegisterVariable(snd_waterfx);

  cmdAddCommand("play", sPlay);
  cmdAddCommand("play2", sPlay);
  cmdAddCommand("playvol", sPlayVol);
  cmdAddCommand("stopsound", sStopAllSounds);
  cmdAddCommand("soundlist", sSoundList);
  cmdAddCommand("soundinfo", sSoundInfoF);

  // WinQuake/snd_dma.c S_Init: -nosound
  if (comCheckParm("-nosound") !== 0) {
    conPrintf("Sound disabled by -nosound\n");
    return;
  }

  if (nosound.value !== 0) {
    conPrintf("Sound disabled via nosound cvar\n");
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
      context.addEventListener("statechange", sResumeContext);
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
    sLoadUnderwaterFilter(out);

    // started while the page is hidden: stay blocked (sBlockSound)
    if (soundState.sndBlocked > 0) context.suspend();

    output = out;
    conPrintf("Web Audio API initialized (%d Hz)\n", context.sampleRate);
  } catch (e) {
    conPrintf("Failed to initialize Web Audio API: %s\n", sErrorMessage(e));
    return;
  }

  soundState.totalChannels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  conPrintf("Sound sampling rate: %d\n", SND_SPEED);

  ambientSfx[AMBIENT_WATER] = sPrecacheSound("ambience/water1.wav");
  ambientSfx[AMBIENT_SKY] = sPrecacheSound("ambience/wind2.wav");
}

/** @see WinQuake/snd_dma.c S_Shutdown */
export function sShutdown(): void {
  if (output === null) {
    return;
  }

  output.context.close();
  output = null;

  underwaterIntensity = 0;
  underwaterAlpha = 1;
  sClearFilteredLevels();
  knownSfx.clear();
}

/**
 * Web-only (no C equivalent): puts Ironwail's underwater filter, an
 * AudioWorklet (waterfx_worklet.ts), between masterGain and the output.
 * Music doesn't go through masterGain, as Ironwail paints it after the filter.
 * Without AudioWorklet (an insecure origin, an old browser), or if the module
 * doesn't load or its processor fails, sound plays unfiltered.
 */
function sLoadUnderwaterFilter(out: SoundOutput): void {
  const { context, masterGain } = out;
  if (
    context.audioWorklet === undefined ||
    typeof context.audioWorklet.addModule !== "function" ||
    typeof globalThis.AudioWorkletNode !== "function"
  ) {
    return;
  }

  // vite.config.ts rewrites this URL to the bundled chunk's
  const url = new URL("./waterfx_worklet.ts", import.meta.url).href;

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
    sApplyUnderwaterAlpha();

    // A processor that throws outputs silence from then on: go round it
    node.onprocessorerror = () => {
      if (output !== out) return; // shut down since
      conDPrintf("The underwater sound filter failed\n");
      out.underwater = null;
      node.disconnect();
      masterGain.disconnect();
      masterGain.connect(context.destination);
      if (out.analyser !== null) masterGain.connect(out.analyser);
    };
  }).catch((e) => {
    conDPrintf("No underwater sound filter: %s\n", sErrorMessage(e));
  });
}

/**
 * Web-only: gives the filter underwater_alpha, rescaled from Ironwail's mix
 * rate to the context's so the cutoff stays the same.
 */
function sApplyUnderwaterAlpha(): void {
  if (output === null || output.underwater === null) return;

  output.underwater.alpha.value = 1 -
    Math.pow(
      1 - underwaterAlpha,
      WATERFX_MIX_SPEED / output.context.sampleRate,
    );
}

/**
 * Ironwail snd_dma.c S_UnderwaterIntensityForContents
 * @see Ironwail Quake/snd_dma.c S_UnderwaterIntensityForContents
 */
export function sUnderwaterIntensityForContents(contents: number): number {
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
 * @see Ironwail Quake/snd_mix.c S_SetUnderwaterIntensity
 */
export function sSetUnderwaterIntensity(target: number): void {
  const hostFrametime = listener !== null ? listener.frametime : 0;
  const last = underwaterIntensity;

  target *= Math.min(Math.max(snd_waterfx.value, 0), 2);
  if (underwaterIntensity < target) {
    underwaterIntensity = Math.min(
      underwaterIntensity + hostFrametime * 4,
      target,
    );
  } else if (underwaterIntensity > target) {
    underwaterIntensity = Math.max(
      underwaterIntensity - hostFrametime * 4,
      target,
    );
  }

  if (underwaterIntensity === last) return;
  underwaterAlpha = Math.exp(-underwaterIntensity * Math.log(12));
  sApplyUnderwaterAlpha();
}

/** The filter's current intensity, 0 (dry) to 2 */
export function sGetUnderwaterIntensity(): number {
  return underwaterIntensity;
}

/**
 * Binds the client's SoundListener (2.4), or null to unbind (tests).
 * clHostRegister injects it; a host with no client leaves it null.
 */
export function sSetListener(to: SoundListener | null): void {
  listener = to;
}

/**
 * Binds the music driver's callbacks (audioPort.setSoundCallbacks), or null to
 * unbind (tests).
 */
export function sSetCallbacks(callbacks: SoundCallbacks | null): void {
  soundCallbacks = callbacks;
}

/**
 * Web-only (no C equivalent). iOS leaves the context 'interrupted' after a
 * call, Siri or an alarm without hiding the page, so resume from any state
 * but 'running' or 'closed'. May reject without a user gesture; the next
 * gesture's sUnlockAudio retries.
 */
function sResumeContext(): void {
  if (output === null || soundState.sndBlocked > 0) return;
  const { context } = output;
  if (context.state === "running" || context.state === "closed") return;

  context.resume().catch(() => {});
}

/**
 * Called from user gesture handlers (mouse/keyboard/touch) to unlock the AudioContext.
 * Web Audio API requires a user gesture before audio can play.
 */
export function sUnlockAudio(): void {
  // A blocked (hidden) page stays silent until sUnblockSound.
  if (soundState.sndBlocked > 0) return;

  sResumeContext();
  soundCallbacks?.onUnlockAudio();
}

/**
 * Ported from snd_win.c. The wave-out path counts blocks and silences the
 * device on the first (waveOutReset); suspending the AudioContext is the
 * Web Audio equivalent. Nothing is mixed while hidden anyway: the frame
 * loop runs on requestAnimationFrame, which the browser pauses.
 * @see WinQuake/snd_win.c S_BlockSound
 */
export function sBlockSound(): void {
  soundState.sndBlocked++;
  if (soundState.sndBlocked !== 1) return;

  if (output !== null && output.context.state !== "closed") {
    output.context.suspend().catch(() => {});
  }
  soundCallbacks?.onBlockSound();
}

/** @see WinQuake/snd_win.c S_UnblockSound */
export function sUnblockSound(): void {
  soundState.sndBlocked--;
  if (soundState.sndBlocked > 0) return;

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
/** @see Ironwail Quake/snd_mix.c snd_lofreqlevel */
let sndLoFreqLevel = 0;
/** @see Ironwail Quake/snd_mix.c snd_hifreqlevel */
let sndHiFreqLevel = 0;

/**
 * Brings the two level envelopes up to date with the audio played since the
 * last call. The levels are 0 while nothing can be heard.
 * @see Ironwail Quake/snd_mix.c S_UpdateLevels
 */
export function sUpdateLevels(): void {
  if (
    output === null || output.context.state !== "running" || volume.value <= 0
  ) {
    sClearFilteredLevels();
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
    sndLoFreqLevel += (sample - sndLoFreqLevel) * 1e-3;
    sndHiFreqLevel += (sample - sndHiFreqLevel) * 1e-2;
  }
}

/** @see Ironwail Quake/snd_mix.c S_GetLoFreqLevel */
export function sGetLoFreqLevel(): number {
  return sndLoFreqLevel;
}

/** @see Ironwail Quake/snd_mix.c S_GetHiFreqLevel */
export function sGetHiFreqLevel(): number {
  return sndHiFreqLevel;
}

/** @see Ironwail Quake/snd_mix.c S_ClearFilteredLevels */
function sClearFilteredLevels(): void {
  sndLoFreqLevel = 0;
  sndHiFreqLevel = 0;
}

// The references end the game with sysError for all three refusals
/** @see WinQuake/snd_dma.c S_FindName */
function sFindName(name: string): Sfx | null {
  if (name.length === 0) {
    conPrintf("S_FindName: NULL name\n");
    return null;
  }

  if (name.length >= 64) { // MAX_QPATH
    conPrintf("Sound name too long: %s\n", name);
    return null;
  }

  const known = knownSfx.get(name);
  if (known !== undefined) {
    return known;
  }

  if (knownSfx.size >= MAX_SFX) {
    conPrintf("S_FindName: out of sfx_t\n");
    return null;
  }

  const sfx: Sfx = { name, cache: null };
  knownSfx.set(name, sfx);
  return sfx;
}

/** @see WinQuake/snd_dma.c S_PrecacheSound */
export function sPrecacheSound(name: string): Sfx | null {
  if (output === null || nosound.value !== 0) {
    return null;
  }

  const sfx = sFindName(name);

  // cache it in
  if (sfx !== null && precache.value !== 0) {
    sLoadSound(sfx);
  }

  return sfx;
}

/**
 * Picks a channel based on priorities, empty slots, number of channels
 * @see WinQuake/snd_dma.c SND_PickChannel
 */
function sndPickChannel(
  entnum: number,
  entchannel: number,
): Channel | null {
  // Check for replacement sound, or find the best one to replace
  let firstToDie: Channel | null = null;
  let lifeLeft = 0x7fffffff;
  const paintedtime = soundState.paintedtime;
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
      firstToDie = ch;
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
    if (end - paintedtime < lifeLeft) {
      lifeLeft = end - paintedtime;
      firstToDie = ch;
    }
  }

  if (firstToDie === null) {
    if (snd_show.value !== 0) {
      console.log("SND_PickChannel: no free channel!");
    }

    return null;
  }

  firstToDie.sfx = null;
  sStopVoice(firstToDie);

  return firstToDie;
}

/** @see WinQuake/snd_dma.c SND_Spatialize */
function sndSpatialize(ch: Channel): void {
  // anything coming from the view entity will always be full volume
  if (listener !== null && ch.entnum === listener.viewentity) {
    ch.leftvol = ch.masterVol;
    ch.rightvol = ch.masterVol;
    return;
  }

  // calculate stereo separation and distance attenuation
  const source = ch.origin;
  let sourceVec0 = source[0] - listenerOrigin[0];
  let sourceVec1 = source[1] - listenerOrigin[1];
  let sourceVec2 = source[2] - listenerOrigin[2];

  // vectorNormalize: get length then normalize
  let dist = Math.sqrt(
    sourceVec0 * sourceVec0 + sourceVec1 * sourceVec1 +
      sourceVec2 * sourceVec2,
  );
  if (dist > 0) {
    sourceVec0 /= dist;
    sourceVec1 /= dist;
    sourceVec2 /= dist;
  }

  dist *= ch.distMult;

  // dot product with normalized source vector gives [-1, 1]
  const dot = listenerRight[0] * sourceVec0 +
    listenerRight[1] * sourceVec1 + listenerRight[2] * sourceVec2;

  const rscale = 1.0 + dot;
  const lscale = 1.0 - dot;

  // add in distance effect
  let scale = (1.0 - dist) * rscale;
  ch.rightvol = Math.floor(ch.masterVol * scale);
  if (ch.rightvol < 0) ch.rightvol = 0;

  scale = (1.0 - dist) * lscale;
  ch.leftvol = Math.floor(ch.masterVol * scale);
  if (ch.leftvol < 0) ch.leftvol = 0;
}

/** @see WinQuake/snd_dma.c S_StartSound */
export function sStartSound(
  entnum: number,
  entchannel: number,
  sfx: Sfx | null,
  origin: ArrayLike<number>,
  fvol: number,
  attenuation: number,
): void {
  if (output === null || sfx === null || nosound.value !== 0) {
    return;
  }

  const vol = Math.floor(fvol * 255);

  // pick a channel to play on
  const targetChan = sndPickChannel(entnum, entchannel);
  if (targetChan === null) {
    return;
  }

  // spatialize
  targetChan.origin[0] = origin[0];
  targetChan.origin[1] = origin[1];
  targetChan.origin[2] = origin[2];
  targetChan.distMult = attenuation / soundNominalClipDist;
  targetChan.masterVol = vol;
  targetChan.entnum = entnum;
  targetChan.entchannel = entchannel;

  sndSpatialize(targetChan);

  if (targetChan.leftvol === 0 && targetChan.rightvol === 0) {
    return; // not audible at all
  }

  // new channel
  const sc = sLoadSound(sfx);
  if (sc === null) {
    return; // couldn't load the sound's data
  }

  targetChan.sfx = sfx;
  targetChan.pos = 0;
  targetChan.end = soundState.paintedtime + sc.length;
  targetChan.startframe = updateFrame;

  // if an identical sound has also been started this frame, offset the pos
  // a bit to keep it from just making the first one louder.
  // C tests !check->pos (not mixed yet); with no mixer, startframe says
  // the channel was started since the last sUpdate.
  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const check = channels[i];
    if (check === targetChan) {
      continue;
    }

    if (check.sfx === sfx && check.startframe === updateFrame) {
      // QuakeSpasm/Ironwail (LordHavoc) skip: id's clamp against
      // target_chan->end let the skip run past the end of short sounds
      const skip = Math.floor(
        Math.random() * Math.min(Math.floor(0.1 * SND_SPEED), sc.length),
      ); // rand() % skip
      targetChan.pos += skip;
      targetChan.end -= skip;
      break;
    }
  }

  sStartVoice(targetChan, sc);
}

/** @see WinQuake/snd_dma.c S_StopSound */
export function sStopSound(entnum: number, entchannel: number): void {
  // C's loop too, so it misses the last NUM_AMBIENTS dynamic channels
  for (let i = 0; i < MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];
    if (ch.entnum === entnum && ch.entchannel === entchannel) {
      ch.end = 0;
      ch.sfx = null;
      sStopVoice(ch);
      return;
    }
  }
}

/** @see WinQuake/snd_dma.c S_StopAllSounds */
export function sStopAllSounds(): void {
  if (output === null) {
    return;
  }

  soundState.totalChannels = MAX_DYNAMIC_CHANNELS + NUM_AMBIENTS;

  for (const ch of channels) {
    sStopVoice(ch);

    // Q_memset(channels, 0, MAX_CHANNELS * sizeof(channel_t))
    ch.sfx = null;
    ch.leftvol = 0;
    ch.rightvol = 0;
    ch.end = 0;
    ch.pos = 0;
    ch.entnum = 0;
    ch.entchannel = 0;
    ch.origin.fill(0);
    ch.distMult = 0;
    ch.masterVol = 0;
    ch.startframe = -1;
  }
}

/**
 * Updates the volumes of ambient sounds (water, wind, etc.) based on the
 * leaf the listener is in.
 * @see WinQuake/snd_dma.c S_UpdateAmbientSounds
 */
function sUpdateAmbientSounds(): void {
  // calc ambient sound levels
  if (listener === null || listener.worldmodel === null) {
    // C: no ambients (or underwater filter) when disconnected
    sSetUnderwaterIntensity(0);
    return;
  }

  const leaf = modPointInLeaf(listenerOrigin, listener.worldmodel);
  // Ironwail: cl.forceunderwater (//v_water) filters in any leaf
  sSetUnderwaterIntensity(
    listener.forceunderwater ?
      1 :
      sUnderwaterIntensityForContents(leaf.contents),
  );
  if (ambient_level.value === 0) {
    // Clear all ambient channels. The C mixer skips a channel without sfx;
    // here the looping Web Audio source has to be stopped as well, or it
    // keeps playing at its last gain. master_vol is kept, as in C, so the
    // fade carries on from it, and the loop below restarts the source.
    for (let i = 0; i < NUM_AMBIENTS; i++) {
      channels[i].sfx = null;
      sStopVoice(channels[i]);
    }

    return;
  }

  const fade = listener.frametime * ambient_fade.value;

  for (let i = 0; i < NUM_AMBIENTS; i++) {
    const chan = channels[i];
    chan.sfx = ambientSfx[i];

    // Skip if no sound precached for this ambient type
    if (chan.sfx === null) {
      continue;
    }

    let vol = ambient_level.value * leaf.ambientSoundLevel[i];
    if (vol < 8) {
      vol = 0;
    }

    // don't adjust volume too fast
    if (chan.masterVol < vol) {
      chan.masterVol = Math.min(chan.masterVol + fade, vol);
    } else if (chan.masterVol > vol) {
      chan.masterVol = Math.max(chan.masterVol - fade, vol);
    }

    chan.leftvol = chan.rightvol = chan.masterVol;
    sUpdateLoopingVoice(chan, chan.sfx);
  }
}

/** @see WinQuake/snd_dma.c S_Update */
export function sUpdate(
  origin: ArrayLike<number>,
  _forward: ArrayLike<number>,
  right: ArrayLike<number>,
  _up: ArrayLike<number>,
): void {
  if (output === null || nosound.value !== 0) {
    return;
  }

  // Sounds started before this point count as mixed (see sStartSound)
  updateFrame++;

  listenerOrigin[0] = origin[0];
  listenerOrigin[1] = origin[1];
  listenerOrigin[2] = origin[2];

  listenerRight[0] = right[0];
  listenerRight[1] = right[1];
  listenerRight[2] = right[2];

  // Update general area ambient sound sources
  sUpdateAmbientSounds();

  // advance the play clock (S_Update_ -> GetSoundtime / S_PaintChannels)
  sUpdatePaintedtime(output.context.currentTime);

  // Update master volume smoothly to avoid zipper noise
  sRampParam(
    output.masterGain.gain,
    volume.value,
    output.context.currentTime,
  );

  let combine: Channel | null = null;
  // nothing below adds or clears channels (sStaticSound, sStopAllSounds)
  const totalChannels = soundState.totalChannels;

  // update spatialization for static and dynamic sounds
  // (ambients are handled by sUpdateAmbientSounds)
  for (let i = NUM_AMBIENTS; i < totalChannels; i++) {
    const ch = channels[i];

    if (ch.sfx === null) {
      continue;
    }
    sndSpatialize(ch); // respatialize channel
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
      if (j === totalChannels) {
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
  for (let i = NUM_AMBIENTS; i < totalChannels; i++) {
    const ch = channels[i];

    if (ch.sfx === null) {
      continue;
    }

    if (i >= NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS) {
      sUpdateLoopingVoice(ch, ch.sfx);
    } else {
      sUpdateVoice(ch);
    }
  }
}

/**
 * The port has no mixer, so paintedtime (in SND_SPEED sample frames, the same
 * units as SfxCache.length after resampleSfx) is taken from the AudioContext
 * clock. Looping channels get their end pushed on, as S_PaintChannels does when
 * it wraps a sound back to loopstart.
 */
function sUpdatePaintedtime(currentTime: number): void {
  const paintedtime = Math.floor(currentTime * SND_SPEED);
  soundState.paintedtime = paintedtime;

  for (let i = NUM_AMBIENTS; i < NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS; i++) {
    const ch = channels[i];
    if (ch.sfx === null || ch.voice === null || ch.end > paintedtime) {
      continue;
    }

    const sc = ch.sfx.cache;
    if (sc === null || sc.loopstart < 0 || sc.length <= sc.loopstart) {
      continue;
    }

    // C sets ch->pos to sc->loopstart and recomputes ch->end; the end here
    // moves on by whole loops instead
    const looplen = sc.length - sc.loopstart;
    ch.end += Math.ceil((paintedtime - ch.end + 1) / looplen) * looplen;
  }
}

/**
 * Play a sound at full volume, no attenuation
 * @see WinQuake/snd_dma.c S_LocalSound
 */
export function sLocalSound(name: string): void {
  if (output === null || nosound.value !== 0) {
    return;
  }

  const sfx = sPrecacheSound(name);
  if (sfx === null) {
    conPrintf("S_LocalSound: can't cache %s\n", name);
    return;
  }

  sStartSound(
    listener !== null ? listener.viewentity : 0,
    -1,
    sfx,
    vec3Origin,
    1,
    1,
  );
}

/** @see WinQuake/snd_dma.c S_StaticSound */
export function sStaticSound(
  sfx: Sfx | null,
  origin: ArrayLike<number>,
  vol: number,
  attenuation: number,
): void {
  if (sfx === null || output === null) {
    return;
  }

  if (soundState.totalChannels >= MAX_CHANNELS) {
    conPrintf("total_channels == MAX_CHANNELS\n");
    return;
  }

  const ss = channels[soundState.totalChannels];
  soundState.totalChannels++;

  const sc = sLoadSound(sfx);
  if (sc === null) {
    return;
  }

  if (sc.loopstart < 0) {
    conPrintf("Sound %s not looped\n", sfx.name);
    return;
  }

  ss.sfx = sfx;
  ss.origin[0] = origin[0];
  ss.origin[1] = origin[1];
  ss.origin[2] = origin[2];
  ss.masterVol = vol;
  ss.distMult = (attenuation / 64) / soundNominalClipDist;
  ss.entnum = -1; // -1 = static world sound, not from any entity
  ss.entchannel = 0;

  ss.end = soundState.paintedtime + sc.length;

  sndSpatialize(ss);

  // sUpdate starts it once it can be heard
}

let sPlayHash = 345; // static int hash=345; in S_Play
let sPlayVolHash = 543; // static int hash=543; in S_PlayVol

/**
 * `play`, and `play2`, which is heard at full volume anywhere.
 * @see Quakespasm-Spiked Quake/snd_dma.c S_Play
 * @see WinQuake/snd_dma.c S_Play
 */
function sPlay(): void {
  const attenuation = cmdArgv(0).toLowerCase() === "play2" ? 0 : 1;
  for (let i = 1; i < cmdArgc(); i++) {
    let name = cmdArgv(i);
    if (name.indexOf(".") === -1) {
      name += ".wav";
    }

    const sfx = sPrecacheSound(name);
    sStartSound(sPlayHash++, 0, sfx, listenerOrigin, 1.0, attenuation);
  }
}

/** @see WinQuake/snd_dma.c S_PlayVol */
function sPlayVol(): void {
  for (let i = 1; i < cmdArgc(); i += 2) {
    let name = cmdArgv(i);
    if (name.indexOf(".") === -1) {
      name += ".wav";
    }

    const sfx = sPrecacheSound(name);
    const vol = qAtof(cmdArgv(i + 1));
    sStartSound(sPlayVolHash++, 0, sfx, listenerOrigin, vol, 1.0);
  }
}

/** @see WinQuake/snd_dma.c S_SoundList */
function sSoundList(): void {
  let total = 0;

  for (const { name, cache } of knownSfx.values()) {
    if (cache === null) continue;

    const size = cache.length * cache.width;
    total += size;

    conPrintf("%s : %d (%s)\n", name, size, cache.loopstart >= 0 ? "L" : " ");
  }

  conPrintf("Total resident: %d\n", total);
}

/** @see WinQuake/snd_dma.c S_SoundInfo_f */
function sSoundInfoF(): void {
  if (output === null) {
    conPrintf("sound system not started\n");
    return;
  }

  // shm->samplebits, channels and speed
  conPrintf("%d bit, %s, %d Hz\n", 16, "stereo", SND_SPEED);
}

// Smooth ramp time constant (10 ms) to eliminate zipper noise on live updates
const SND_PARAM_TIME_CONSTANT = 0.01;

function sRampParam(param: AudioParam, value: number, now: number): void {
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, now, SND_PARAM_TIME_CONSTANT);
  } else {
    param.value = value;
  }
}

/** A caught error's message, for the console */
function sErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The sound's AudioBuffer, made on first use and shared by its channels */
function sGetAudioBuffer(context: AudioContext, sc: SfxCache): AudioBuffer {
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
function sStartVoice(chan: Channel, sc: SfxCache): void {
  if (output === null || output.context.state !== "running") {
    return;
  }

  const { context, masterGain } = output;

  try {
    const source = context.createBufferSource();
    source.buffer = sGetAudioBuffer(context, sc);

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
    leftGain.gain.value = sndChannelGain(chan.leftvol);
    rightGain.gain.value = sndChannelGain(chan.rightvol);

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

    // sStartSound may have offset the start (identical sounds this frame)
    source.start(0, chan.pos < sc.length ? chan.pos / SND_SPEED : 0);
    chan.voice = voice;
  } catch (e) {
    conDPrintf("Web Audio playback error: %s\n", sErrorMessage(e));
  }
}

/**
 * Per-side channel gain. SND_PaintChannelFrom8/16 clamp leftvol and rightvol
 * to 255 independently before scaling the sample.
 */
function sndChannelGain(vol: number): number {
  return Math.min(Math.max(vol, 0), 255) / 255;
}

/** Moves a playing channel's gains to its current volumes */
function sUpdateVoice(chan: Channel): void {
  if (output === null || chan.voice === null) {
    return;
  }

  const { leftGain, rightGain } = chan.voice;
  const now = output.context.currentTime;
  sRampParam(leftGain.gain, sndChannelGain(chan.leftvol), now);
  sRampParam(rightGain.gain, sndChannelGain(chan.rightvol), now);
}

/**
 * For ambient and static channels: starts the sound once it can be heard. From
 * then on it plays at gain 0 when out of range, rather than making new nodes
 * each time it comes back.
 */
function sUpdateLoopingVoice(chan: Channel, sfx: Sfx): void {
  if (chan.voice !== null) {
    sUpdateVoice(chan);
  } else if (chan.leftvol > 0 || chan.rightvol > 0) {
    const sc = sLoadSound(sfx);
    if (sc !== null) sStartVoice(chan, sc);
  }
}

function sStopVoice(chan: Channel): void {
  if (chan.voice === null) return;

  chan.voice.source.stop();
  chan.voice = null;
}

function sGetAudioContext(): AudioContext | null {
  return output !== null ? output.context : null;
}

/** audioPort's members from the sound system, for a root with a client. */
export const audioOutputPorts: AudioSoundPort = {
  conPrintf,
  conDPrintf,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
  cmdExists,
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetValue,
  getLooseFileBasePaths: comGetLooseFileBasePaths,
  bgmvolume: bgmvolume,
  getAudioContext: sGetAudioContext,
  setSoundCallbacks: sSetCallbacks,
  updateLevels: sUpdateLevels,
  getHiFreqLevel: sGetHiFreqLevel,
  getLoFreqLevel: sGetLoFreqLevel,
  umxFindMusic,
};

inputRegisterPort({
  sBlockSound,
  sUnblockSound,
  sUnlockAudio,
});
