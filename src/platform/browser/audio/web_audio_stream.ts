/// <reference lib="dom" />
/**
 * The device's half of a client program's queued audio (`queueaudio`,
 * src/audio/stream.ts): an AudioWorklet (stream_worklet.ts) into the master
 * gain, and the time still queued. Without AudioWorklet (an insecure origin,
 * an old browser) the audio is dropped, as the browser cannot play it.
 *
 * Origin: Icaro
 * @module
 */

import { audioPort } from "../../ports/audio_port.ts";
import type { AudioStreamOut } from "../../ports/audio_device.ts";
import type { WebAudioNodes } from "./web_audio_device.ts";

/** Must match stream_worklet.ts (importing it would bundle the worklet) */
const STREAM_PROCESSOR_NAME = "icaro-snd-stream";

/** The stream since open(): its worklet node, once the module loaded */
interface Stream {
  node: AudioWorkletNode | null;
  /** false once the module failed to load, or AudioWorklet is missing */
  usable: boolean;
  /** chunks held until the module loads */
  waiting: { data: Float32Array; hz: number }[];
  /** seconds sent since the stream began */
  sent: number;
  /** seconds the worklet last said it had played, and when (context time) */
  played: number;
  playedAt: number;
  /** whether the queue had audio then: if not, the clock since is no time played */
  playing: boolean;
}

/** The stream of one device's nodes */
export function createWebAudioStream(nodes: WebAudioNodes): AudioStreamOut {
  let stream: Stream | null = null;

  /** The stream, a new one if stopped */
  function streamFor(): Stream {
    if (stream !== null) return stream;
    const s: Stream = {
      node: null,
      usable: true,
      waiting: [],
      sent: 0,
      played: 0,
      playedAt: nodes.context.currentTime,
      playing: false,
    };
    stream = s;

    const { context } = nodes;
    if (
      context.audioWorklet === undefined ||
      typeof context.audioWorklet.addModule !== "function" ||
      typeof globalThis.AudioWorkletNode !== "function"
    ) {
      s.usable = false;
      audioPort.conDPrintf("No AudioWorklet: queued audio is dropped\n");
      return s;
    }

    // tools/vite/plugins.ts rewrites this URL to the bundled chunk's
    const url = new URL("../../../audio/stream_worklet.ts", import.meta.url)
      .href;
    context.audioWorklet.addModule(url).then(() => {
      if (stream !== s) return; // stopped while loading
      const node = new globalThis.AudioWorkletNode(
        context,
        STREAM_PROCESSOR_NAME,
        {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        },
      );
      node.port.onmessage = (e: MessageEvent) => {
        const m = e.data as { played: number; time: number; playing: boolean };
        s.played = m.played;
        s.playedAt = m.time;
        s.playing = m.playing;
      };
      node.connect(nodes.masterGain);
      s.node = node;
      for (const c of s.waiting) node.port.postMessage({ chunk: c });
      s.waiting.length = 0;
    }).catch((e) => {
      if (stream === s) s.usable = false;
      s.waiting.length = 0;
      audioPort.conDPrintf(
        "No queued audio: %s\n",
        e instanceof Error ? e.message : e,
      );
    });
    return s;
  }

  return {
    open: () => streamFor().usable,

    /**
     * The worklet's last report, moved on by the context's clock since it was
     * made.
     * @see FTEQW engine/client/snd_dma.c S_RawAudioQueued
     */
    queued: () => {
      if (stream === null) return 0;
      const behind = stream.node === null || !stream.playing ?
        0 :
        nodes.context.currentTime - stream.playedAt;
      const queued = stream.sent - stream.played - (behind > 0 ? behind : 0);
      return queued > 0 ? queued : 0;
    },

    queue: (data, hz) => {
      const s = streamFor();
      if (!s.usable) return;
      const chunk = { data, hz };
      s.sent += data.length / 2 / hz;
      if (s.node !== null) {
        s.node.port.postMessage({ chunk }, [chunk.data.buffer]);
      } else {
        s.waiting.push(chunk);
      }
    },

    stop: () => {
      const s = stream;
      stream = null;
      if (s === null) return;
      s.waiting.length = 0;
      if (s.node !== null) {
        s.node.port.postMessage({ clear: true });
        s.node.disconnect();
        s.node.port.onmessage = null;
      }
    },
  };
}
