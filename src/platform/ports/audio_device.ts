/**
 * The sound output port (docs/design/stage-6-contracts.md, Audio). The mixer
 * (src/audio/) picks channels and works out each ear's gain from the
 * SoundListener; the device plays what it is told and never sees the listener.
 * The browser's device is WebAudio (platform/browser/audio/web_audio_device.ts).
 * A host that passes no AudioOutput (headless, the dedicated server) has no
 * sound, and no decoder.
 *
 * Origin: Icaro
 * @module
 */

/** A sound's samples, as the device is given them. Not the DOM's AudioBuffer. */
export interface PcmClip {
  /** mono, -1 to 1 */
  readonly samples: Float32Array;
  readonly rate: number;
  /** Sample to loop from, or -1 (Sfx loopstart). */
  readonly loopStart: number;
}

/** One channel's playback. A looping clip plays until stop(). */
export interface AudioVoice {
  /** Starts clip offset samples in, at the voice's current gains. */
  play(clip: PcmClip, offset: number): void;
  stop(): void;
  /** Each ear's gain, 0 to 1. Moves smoothly while a clip plays. */
  setGain(left: number, right: number): void;
  /** True while nothing plays: never started, stopped, or the clip ran out. */
  readonly ended: boolean;
}

/** A client program's queued audio (`queueaudio`), mixed into the master gain */
export interface AudioStreamOut {
  /** Starts the stream if it isn't. False if it can't play (audio dropped). */
  open(): boolean;
  /** Seconds queued and not yet played */
  queued(): number;
  /** Queues interleaved stereo frames at hz, and takes data's buffer. */
  queue(data: Float32Array<ArrayBuffer>, hz: number): void;
  /** Drops what is queued and stops the stream */
  stop(): void;
}

/** Makes the left and right impulse responses of reverb properties at a rate */
export type ReverbImpulse = (
  props: Float32Array,
  rate: number,
) => [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];

/** A client program's reverbs (`setup_reverb`), beside the master gain */
export interface AudioReverbOut {
  /**
   * Fades to slot's reverb, or to none for slot 0. The response is made with
   * impulse(props, rate) when the slot has none of this version yet. Called
   * every frame.
   */
  select(
    slot: number,
    version: number,
    props: Float32Array,
    impulse: ReverbImpulse,
  ): void;
  /** Takes every reverb out of the graph */
  clear(): void;
}

export interface AudioDevice {
  /** False until a user gesture has the device running. */
  readonly running: boolean;
  /** The output clock, in seconds; it stops while the device is suspended. */
  readonly time: number;
  /** The device's own rate, in Hz */
  readonly sampleRate: number;
  /** One per channel, made with the device. */
  readonly voices: readonly AudioVoice[];
  /** The volume cvar; moves smoothly. */
  setMasterGain(gain: number): void;
  /** 0 (off) to 2, Ironwail's underwater filter. Music bypasses it. */
  setUnderwater(intensity: number): void;
  /** Inside a user gesture: resumes the device, unless it is blocked */
  unlock(): void;
  /** Suspends the device (a hidden page) */
  block(): void;
  unblock(): void;
  /** Releases what was cached for a clip the sound cache dropped. */
  release(clip: PcmClip): void;
  /**
   * Low and high band levels, for gamepad rumble: out[0] and out[1], 0 while
   * nothing can be heard.
   * @see Ironwail Quake/snd_mix.c S_UpdateLevels
   */
  readLevels(out: Float32Array): void;
  readonly stream: AudioStreamOut;
  readonly reverb: AudioReverbOut;
  dispose(): void;
}

/** What a host with sound passes: opens the device, and decodes files. */
export interface AudioOutput {
  /** A device of voices, with its master gain at gain. Throws if it can't. */
  open(voices: number, gain: number): AudioDevice;
  /**
   * False where the host can't decode compressed sounds at all (a browser
   * without OfflineAudioContext, Safari before 14.1): they are skipped
   * without a message, as each would fail.
   */
  readonly decodes: boolean;
  /**
   * Decodes an .ogg, .opus, .mp3 or .flac file to one array per channel at
   * rate. Rejects if the format isn't supported.
   */
  decode(file: Uint8Array, rate: number): Promise<readonly Float32Array[]>;
}
