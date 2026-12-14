// Origin: FTEQW engine/client/snd_dma.c; FTEQW engine/client/pr_clcmd.c
/**
 * The audio a client program queues (`queueaudio`), checked and made stereo
 * here and played by the device (AudioStreamOut; in the browser an
 * AudioWorklet into the master gain, platform/browser/audio/web_audio_stream.ts),
 * and the time still queued (`getqueuedaudiotime`).
 *
 * Deviations from FTEQW (S_RawAudio, S_RawAudioQueued): there is one stream,
 * where FTEQW has one each for the program and the menu; at most
 * `STREAM_MAX_SECONDS` can be queued, where FTEQW's queue grows with what is
 * sent (what does not fit is dropped and the call returns 0); and without
 * AudioWorklet (an insecure origin, an old browser) the audio is dropped, as
 * the browser cannot play it.
 *
 * @module
 */

import { sOutputDevice } from "./output.ts";

/** Seconds that may wait in the queue; more is dropped (a deviation) */
export const STREAM_MAX_SECONDS = 10;
/** The most frames one call takes (as many as a minute of CD audio) */
export const STREAM_MAX_FRAMES = 1 << 22;
/** The lowest and highest rates a program may queue at */
const STREAM_MIN_HZ = 1;
const STREAM_MAX_HZ = 768000;

/** What `queueaudio` returns */
export const QUEUEAUDIO_OK = 1;
/** a full queue (a deviation: FTEQW's has no limit) */
export const QUEUEAUDIO_FULL = 0;
/** a bad rate, channel count or frame count */
export const QUEUEAUDIO_BADARGS = -1;
/** an unsupported sample type */
export const QUEUEAUDIO_BADTYPE = -2;

/** The sample types a program may name, as FTEQW's PF_cl_queueaudio has them */
export const STREAM_U8 = 8;
export const STREAM_S8 = -8;
export const STREAM_S16 = -16;
export const STREAM_F32 = 256 | 32;

/** Bytes in one sample of a type, or 0 for a type that isn't supported */
export function sStreamSampleBytes(type: number): number {
  switch (type) {
    case STREAM_U8:
    case STREAM_S8:
      return 1;
    case STREAM_S16:
      return 2;
    case STREAM_F32:
      return 4;
    default:
      return 0;
  }
}

/**
 * Reads frames of interleaved samples of a type into stereo floats (a mono
 * sample goes to both sides). Little-endian, as FTEQW reads QuakeC memory on
 * every platform it runs on.
 */
export function sStreamConvert(
  type: number,
  bytes: Uint8Array,
  frames: number,
  channels: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(frames * 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = sStreamSampleBytes(type);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < 2; c++) {
      const at = (i * channels + (c < channels ? c : 0)) * width;
      let v: number;
      switch (type) {
        case STREAM_U8:
          v = (bytes[at] - 128) / 128;
          break;
        case STREAM_S8:
          v = view.getInt8(at) / 128;
          break;
        case STREAM_S16:
          v = view.getInt16(at, true) / 32768;
          break;
        default: {
          v = view.getFloat32(at, true);
          // not a number, or out of range: a speaker must not take it
          if (!(v >= -1)) v = v < -1 ? -1 : 0;
          else if (v > 1) v = 1;
        }
      }
      out[i * 2 + c] = v;
    }
  }
  return out;
}

/**
 * Seconds queued and not yet played: what getqueuedaudiotime returns. The
 * worklet's last report is moved on by the context's clock since it was made.
 * @see FTEQW engine/client/snd_dma.c S_RawAudioQueued
 */
export function sStreamQueued(): number {
  const device = sOutputDevice();
  return device !== null ? device.stream.queued() : 0;
}

/**
 * Queues frames of audio: what queueaudio does with the bytes it read.
 * Returns QUEUEAUDIO_OK, or one of the codes above.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_queueaudio
 * @see FTEQW engine/client/snd_dma.c S_RawAudio
 */
export function sStreamQueue(
  hz: number,
  channels: number,
  type: number,
  bytes: Uint8Array,
  frames: number,
): number {
  if (
    !(hz >= STREAM_MIN_HZ && hz <= STREAM_MAX_HZ) ||
    (channels !== 1 && channels !== 2) ||
    !(frames > 0 && frames <= STREAM_MAX_FRAMES)
  ) {
    return QUEUEAUDIO_BADARGS;
  }
  if (sStreamSampleBytes(type) === 0) return QUEUEAUDIO_BADTYPE;

  const device = sOutputDevice();
  if (device === null) return QUEUEAUDIO_OK; // no sound: played to no one
  if (!device.stream.open()) return QUEUEAUDIO_OK;

  const seconds = frames / hz;
  if (sStreamQueued() + seconds > STREAM_MAX_SECONDS) return QUEUEAUDIO_FULL;

  device.stream.queue(sStreamConvert(type, bytes, frames, channels), hz);
  return QUEUEAUDIO_OK;
}

/** Drops what is queued and stops the stream (a program unloading) */
export function sStreamStop(): void {
  const device = sOutputDevice();
  if (device !== null) device.stream.stop();
}
