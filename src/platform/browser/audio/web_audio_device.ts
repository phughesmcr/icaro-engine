/// <reference lib="dom" />
/**
 * The sound device on the Web Audio API (AudioDevice, audio_device.ts). Each
 * playing voice has an `AudioBufferSourceNode` and a gain for each ear, into
 * a master gain whose value is the volume cvar; Ironwail's underwater filter
 * (an AudioWorklet) sits between it and the output. The music driver
 * (cd_audio.ts) and the client program's stream and reverbs share the context
 * (webAudioNodes).
 *
 * Origin: WinQuake/snd_win.c; Ironwail Quake/snd_mix.c
 *
 * The underwater filter is Ironwail's `snd_mix.c` `S_SetUnderwaterIntensity`;
 * the levels are its `S_UpdateLevels`.
 *
 * @module
 */

import { audioPort } from "../../ports/audio_port.ts";
import type {
  AudioDevice,
  AudioOutput,
  AudioVoice,
  PcmClip,
} from "../../ports/audio_device.ts";
import { createWebAudioStream } from "./web_audio_stream.ts";
import { createWebAudioReverb } from "./web_audio_reverb.ts";

/** The nodes the music, the stream and the reverbs join */
export interface WebAudioNodes {
  readonly context: AudioContext;
  /** every voice plays into this; its gain is the volume cvar */
  readonly masterGain: GainNode;
}

/** Null unless a device is open */
let current: WebAudioNodes | null = null;

/**
 * The open device's context and master gain, or null while sound is off. The
 * object changes when sound restarts, so a holder can tell its nodes are gone.
 */
export function webAudioNodes(): WebAudioNodes | null {
  return current;
}

/** Must match waterfx_worklet.ts (importing it would bundle the worklet) */
const WATERFX_PROCESSOR_NAME = "icaro-snd-waterfx";
/**
 * Ironwail's mix rate (snd_mixspeed's default): the filter's coefficient is per
 * sample at this rate
 */
const WATERFX_MIX_SPEED = 44100;

// Gains are written only while the context runs, and only when they change:
// Chrome queues a suspended context's AudioParam writes, and a hidden room
// host keeps running frames (host_hidden.ts). What wasn't written isn't
// remembered, so the first update after a resume writes it.

/** Smooth ramp time constant (10 ms) to eliminate zipper noise on live updates */
const PARAM_TIME_CONSTANT = 0.01;

function rampParam(param: AudioParam, value: number, now: number): void {
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, now, PARAM_TIME_CONSTANT);
  } else {
    param.value = value;
  }
}

/** A caught error's message, for the console */
function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Safari before 14.1 has only the prefixed constructor */
interface WebkitAudioWindow {
  webkitAudioContext?: typeof AudioContext;
}

// Output level meter: Ironwail snd_mix.c S_UpdateLevels. Ironwail drives
// gamepad rumble from how loud the mix is. The C runs it over the paintbuffer;
// there is no software mixer here, so an AnalyserNode reads what masterGain
// sends out (sound effects only, mixed down to mono). The coefficients are
// per sample, so the envelopes follow the device rate.
const LEVEL_FFT_SIZE = 4096; // ~85 ms at 48 kHz, several frames
const levelSamples = new Float32Array(LEVEL_FFT_SIZE);

class WebAudioDevice implements AudioDevice {
  readonly nodes: WebAudioNodes;
  readonly context: AudioContext;
  readonly masterGain: GainNode;
  readonly voices: readonly WebAudioVoice[];
  readonly stream;
  readonly reverb;
  /** the underwater filter, once its worklet has loaded */
  underwater: { node: AudioWorkletNode; alpha: AudioParam } | null = null;
  /** level meter for gamepad rumble, created on first use (readLevels) */
  analyser: AnalyserNode | null = null;
  /** the master gain's target: the volume cvar */
  gain: number;
  /** what the master gain node was last given */
  writtenGain: number;
  /** Ironwail snd_mix.c underwater.alpha, at its mix rate */
  underwaterAlpha = 1;
  /** block() until unblock() */
  blocked = false;
  levelLastTime = 0;
  /** @see Ironwail Quake/snd_mix.c snd_lofreqlevel */
  loFreqLevel = 0;
  /** @see Ironwail Quake/snd_mix.c snd_hifreqlevel */
  hiFreqLevel = 0;
  /** what voices made from each clip, shared by them */
  readonly buffers = new WeakMap<PcmClip, AudioBuffer>();

  constructor(context: AudioContext, count: number, gain: number) {
    this.context = context;
    this.gain = gain;
    this.masterGain = context.createGain();
    this.masterGain.connect(context.destination);
    this.masterGain.gain.value = gain;
    this.writtenGain = gain;
    this.nodes = { context, masterGain: this.masterGain };
    const voices: WebAudioVoice[] = [];
    for (let i = 0; i < count; i++) voices.push(new WebAudioVoice(this));
    this.voices = voices;
    this.stream = createWebAudioStream(this.nodes);
    this.reverb = createWebAudioReverb(this.nodes);
  }

  get running(): boolean {
    return this.context.state === "running";
  }

  get time(): number {
    return this.context.currentTime;
  }

  get sampleRate(): number {
    return this.context.sampleRate;
  }

  /** The clip's AudioBuffer, made on first use */
  bufferFor(clip: PcmClip): AudioBuffer {
    let buffer = this.buffers.get(clip);
    if (buffer !== undefined) return buffer;
    const samples = clip.samples;
    buffer = this.context.createBuffer(1, samples.length, clip.rate);
    buffer.getChannelData(0).set(samples);
    this.buffers.set(clip, buffer);
    return buffer;
  }

  setMasterGain(gain: number): void {
    this.gain = gain;
    if (!this.running || gain === this.writtenGain) return;
    rampParam(this.masterGain.gain, gain, this.context.currentTime);
    this.writtenGain = gain;
  }

  /** @see Ironwail Quake/snd_mix.c S_SetUnderwaterIntensity */
  setUnderwater(intensity: number): void {
    this.underwaterAlpha = Math.exp(-intensity * Math.log(12));
    this.applyUnderwaterAlpha();
  }

  /**
   * Gives the filter underwater_alpha, rescaled from Ironwail's mix rate to
   * the context's so the cutoff stays the same.
   */
  applyUnderwaterAlpha(): void {
    if (this.underwater === null) return;
    this.underwater.alpha.value = 1 -
      Math.pow(
        1 - this.underwaterAlpha,
        WATERFX_MIX_SPEED / this.context.sampleRate,
      );
  }

  /**
   * Web-only (no C equivalent). iOS leaves the context 'interrupted' after a
   * call, Siri or an alarm without hiding the page, so resume from any state
   * but 'running' or 'closed'. May reject without a user gesture; the next
   * gesture's unlock retries.
   */
  resume(): void {
    if (current !== this.nodes || this.blocked) return;
    const { context } = this;
    if (context.state === "running" || context.state === "closed") return;
    context.resume().catch(() => {});
  }

  unlock(): void {
    this.resume();
  }

  /**
   * The wave-out path silences the device on the first block
   * (waveOutReset); suspending the AudioContext is the Web Audio equivalent.
   * @see WinQuake/snd_win.c S_BlockSound
   */
  block(): void {
    this.blocked = true;
    if (this.context.state !== "closed") {
      this.context.suspend().catch(() => {});
    }
  }

  /** @see WinQuake/snd_win.c S_UnblockSound */
  unblock(): void {
    this.blocked = false;
    // Resume whatever the reported state: suspend() is async, so a page hidden
    // and shown again quickly can still read 'running' here and then go
    // suspended, and iOS reports 'interrupted' after a call or backgrounding.
    if (this.context.state !== "closed") {
      this.context.resume().catch(() => {});
    }
  }

  release(clip: PcmClip): void {
    this.buffers.delete(clip);
  }

  /**
   * Brings the two level envelopes up to date with the audio played since the
   * last call. The levels are 0 while nothing can be heard.
   * @see Ironwail Quake/snd_mix.c S_UpdateLevels
   */
  readLevels(out: Float32Array): void {
    const { context } = this;
    if (context.state !== "running" || this.gain <= 0) {
      // S_ClearFilteredLevels
      this.loFreqLevel = 0;
      this.hiFreqLevel = 0;
    } else if (this.analyser === null) {
      if (typeof context.createAnalyser === "function") {
        this.analyser = context.createAnalyser();
        this.analyser.fftSize = LEVEL_FFT_SIZE;
        (this.underwater?.node ?? this.masterGain).connect(this.analyser);
        this.levelLastTime = context.currentTime;
      }
    } else {
      const now = context.currentTime;
      const count = Math.min(
        LEVEL_FFT_SIZE,
        Math.round((now - this.levelLastTime) * context.sampleRate),
      );
      if (count > 0) { // else no new samples yet
        this.levelLastTime = now;
        this.analyser.getFloatTimeDomainData(levelSamples);

        // The C divides the volume back out, so rumble doesn't follow it
        const scale = 0.5 / this.gain;
        let lo = this.loFreqLevel;
        let hi = this.hiFreqLevel;
        // the newest samples are at the end of the buffer
        for (let i = LEVEL_FFT_SIZE - count; i < LEVEL_FFT_SIZE; i++) {
          // The C sums |left| + |right| of a paintbuffer that S_PaintChannels
          // has halved for headroom, which comes to one unhalved mono sample
          const sample = Math.abs(levelSamples[i]) * scale;
          lo += (sample - lo) * 1e-3;
          hi += (sample - hi) * 1e-2;
        }
        this.loFreqLevel = lo;
        this.hiFreqLevel = hi;
      }
    }
    out[0] = this.loFreqLevel;
    out[1] = this.hiFreqLevel;
  }

  dispose(): void {
    if (current === this.nodes) current = null;
    this.context.close();
  }
}

/**
 * One channel's nodes while it plays: a source and a gain for each ear into a
 * ChannelMerger, as the C mixer scales each side by leftvol and rightvol. (A
 * StereoPannerNode is equal-power, which would play a centred sound 3 dB
 * quieter than Quake does.) WebAudio needs a new source per start.
 */
class WebAudioVoice implements AudioVoice {
  readonly device: WebAudioDevice;
  source: AudioBufferSourceNode | null = null;
  leftGain: GainNode | null = null;
  rightGain: GainNode | null = null;
  left = 0;
  right = 0;
  /** what the gain nodes were last given */
  writtenLeft = 0;
  writtenRight = 0;

  constructor(device: WebAudioDevice) {
    this.device = device;
  }

  get ended(): boolean {
    return this.source === null;
  }

  /** Does nothing until a user gesture has the AudioContext running. */
  play(clip: PcmClip, offset: number): void {
    const { context, masterGain } = this.device;
    if (context.state !== "running") return;
    if (this.source !== null) this.stop();

    try {
      const buffer = this.device.bufferFor(clip);
      const source = context.createBufferSource();
      source.buffer = buffer;

      if (clip.loopStart >= 0) {
        source.loop = true;
        source.loopStart = clip.loopStart / clip.rate;
        source.loopEnd = buffer.length / clip.rate;
      }

      const leftGain = context.createGain();
      const rightGain = context.createGain();
      const merger = context.createChannelMerger(2);
      leftGain.gain.value = this.left;
      rightGain.gain.value = this.right;

      source.connect(leftGain);
      source.connect(rightGain);
      leftGain.connect(merger, 0, 0);
      rightGain.connect(merger, 0, 1);
      merger.connect(masterGain);

      if (!source.loop) {
        source.onended = () => {
          // also sent after stop(), when the voice may have a new source
          if (this.source === source) this.source = null;
        };
      }

      source.start(0, offset < buffer.length ? offset / clip.rate : 0);
      this.source = source;
      this.leftGain = leftGain;
      this.rightGain = rightGain;
      this.writtenLeft = this.left;
      this.writtenRight = this.right;
    } catch (e) {
      audioPort.conDPrintf("Web Audio playback error: %s\n", errorMessage(e));
    }
  }

  stop(): void {
    if (this.source === null) return;
    this.source.stop();
    this.source = null;
  }

  setGain(left: number, right: number): void {
    this.left = left;
    this.right = right;
    if (
      this.source === null || this.leftGain === null ||
      this.rightGain === null || !this.device.running
    ) {
      return;
    }
    const now = this.device.context.currentTime;
    if (left !== this.writtenLeft) {
      rampParam(this.leftGain.gain, left, now);
      this.writtenLeft = left;
    }
    if (right !== this.writtenRight) {
      rampParam(this.rightGain.gain, right, now);
      this.writtenRight = right;
    }
  }
}

/**
 * Web-only (no C equivalent): puts Ironwail's underwater filter, an
 * AudioWorklet (waterfx_worklet.ts), between masterGain and the output.
 * Music doesn't go through masterGain, as Ironwail paints it after the filter.
 * Without AudioWorklet (an insecure origin, an old browser), or if the module
 * doesn't load or its processor fails, sound plays unfiltered.
 */
function loadUnderwaterFilter(device: WebAudioDevice): void {
  const { context, masterGain } = device;
  if (
    context.audioWorklet === undefined ||
    typeof context.audioWorklet.addModule !== "function" ||
    typeof globalThis.AudioWorkletNode !== "function"
  ) {
    return;
  }

  // tools/vite/plugins.ts rewrites this URL to the bundled chunk's
  const url = new URL("./waterfx_worklet.ts", import.meta.url)
    .href;

  context.audioWorklet.addModule(url).then(() => {
    if (current !== device.nodes) return; // shut down while loading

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
    if (device.analyser !== null) node.connect(device.analyser);

    device.underwater = { node, alpha };
    device.applyUnderwaterAlpha();

    // A processor that throws outputs silence from then on: go round it
    node.onprocessorerror = () => {
      if (current !== device.nodes) return; // shut down since
      audioPort.conDPrintf("The underwater sound filter failed\n");
      device.underwater = null;
      node.disconnect();
      masterGain.disconnect();
      masterGain.connect(context.destination);
      if (device.analyser !== null) masterGain.connect(device.analyser);
    };
  }).catch((e) => {
    audioPort.conDPrintf("No underwater sound filter: %s\n", errorMessage(e));
  });
}

/** Opens a device on a new AudioContext. Throws if there is none. */
function openWebAudioDevice(voices: number, gain: number): AudioDevice {
  const win: typeof globalThis & WebkitAudioWindow = window;
  const AudioCtx = win.AudioContext || win.webkitAudioContext;
  const context = new AudioCtx({ latencyHint: "interactive" });
  const device = new WebAudioDevice(context, voices, gain);
  // old webkitAudioContext is not an EventTarget
  if (typeof context.addEventListener === "function") {
    // try to recover when the context leaves 'running' unblocked
    context.addEventListener("statechange", () => device.resume());
  }
  current = device.nodes;
  loadUnderwaterFilter(device);
  return device;
}

/** Decodes with the browser's codecs; an offline context resamples to rate */
async function decodeWebAudio(
  file: Uint8Array,
  rate: number,
): Promise<readonly Float32Array[]> {
  const context = new OfflineAudioContext(1, 1, rate);
  // a copy: decodeAudioData detaches what it is given
  const buffer = await context.decodeAudioData(file.slice().buffer);
  const out: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.push(buffer.getChannelData(c));
  }
  return out;
}

/** The browser's AudioOutput, for compose */
export const webAudioOutput: AudioOutput = Object.freeze({
  open: openWebAudioDevice,
  // read when a sound loads, so a test may plant the global first
  get decodes(): boolean {
    return typeof globalThis.OfflineAudioContext === "function";
  },
  decode: decodeWebAudio,
});
