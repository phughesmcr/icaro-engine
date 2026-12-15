// Origin: FTEQW engine/client/snd_dma.c; FTEQW engine/client/pr_clcmd.c
// Icaro: the queue behind a client program's queueaudio (src/audio/stream.ts).
// FTEQW's S_RawAudio resamples what a program queues into its mixer's
// buffer. Here there is no mixer, so this AudioWorklet holds the queued
// chunks and resamples them to the context's rate as it plays them.
//
// Each chunk is interleaved stereo floats at its own rate. Chunks of one rate
// follow each other without a seam (the first frame of one feeds the
// interpolation of the one before); a change of rate, or a gap, starts the
// stream afresh. The processor reports how many seconds it has played, so the page
// can say how much is still queued (getqueuedaudiotime).
//
// Loaded with audioWorklet.addModule, so it imports nothing.

/** The AudioWorkletGlobalScope's globals, absent outside a worklet */
const scope = globalThis as unknown as {
  registerProcessor?: (name: string, processor: unknown) => void;
  AudioWorkletProcessor?: new () => {
    port: {
      postMessage: (message: unknown) => void;
      onmessage: ((e: { data: unknown }) => void) | null;
    };
  };
  currentTime?: number;
  sampleRate?: number;
};

export const STREAM_PROCESSOR_NAME = "icaro-snd-stream";

/** One queued piece of audio: interleaved stereo floats at `hz` */
export interface StreamChunk {
  readonly data: Float32Array;
  readonly hz: number;
}

/** What the processor carries from one block to the next */
export interface StreamState {
  readonly chunks: StreamChunk[];
  /** frames into chunks[0] */
  pos: number;
  /** seconds of audio played so far, as the chunks' own rates count them */
  played: number;
}

/** A state with nothing queued */
export function sNewStreamState(): StreamState {
  return {
    chunks: [],
    pos: 0,
    played: 0,
  };
}

/**
 * Plays count frames of the queue into left and right (adding to nothing:
 * they are overwritten, with silence where the queue runs dry), resampling
 * linearly from each chunk's rate to sampleRate. Returns true while chunks
 * remain.
 */
export function sMixStream(
  state: StreamState,
  left: Float32Array,
  right: Float32Array,
  count: number,
  sampleRate: number,
): boolean {
  const chunks = state.chunks;
  for (let i = 0; i < count; i++) {
    if (chunks.length === 0) {
      // a gap: what comes next starts afresh
      state.pos = 0;
      left.fill(0, i, count);
      right.fill(0, i, count);
      return false;
    }

    const chunk = chunks[0];
    const data = chunk.data;
    const frames = data.length >> 1;
    const p = state.pos;
    const index = Math.floor(p);
    const frac = p - index;

    // the frame at index and the one after it
    const aL = data[index * 2];
    const aR = data[index * 2 + 1];
    let bL: number, bR: number;
    if (index + 1 < frames) {
      bL = data[index * 2 + 2];
      bR = data[index * 2 + 3];
    } else if (chunks.length > 1 && chunks[1].hz === chunk.hz) {
      bL = chunks[1].data[0];
      bR = chunks[1].data[1];
    } else {
      bL = aL;
      bR = aR;
    }
    left[i] = aL + (bL - aL) * frac;
    right[i] = aR + (bR - aR) * frac;

    state.pos = p + chunk.hz / sampleRate;
    state.played += 1 / sampleRate;
    if (state.pos >= frames) {
      const overshoot = state.pos - frames;
      chunks.shift();
      // the same stream goes on from where it was; another starts at its top
      state.pos = chunks.length > 0 && chunks[0].hz === chunk.hz ?
        overshoot :
        0;
    }
  }
  return chunks.length > 0;
}

if (
  typeof scope.registerProcessor === "function" &&
  typeof scope.AudioWorkletProcessor === "function"
) {
  scope.registerProcessor(
    STREAM_PROCESSOR_NAME,
    class extends scope.AudioWorkletProcessor {
      state = sNewStreamState();
      blocks = 0;
      wasPlaying = false;

      constructor() {
        super();
        this.port.onmessage = (e) => {
          const m = e.data as {
            chunk?: StreamChunk;
            clear?: boolean;
          };
          if (m.clear === true) {
            this.state.chunks.length = 0;
          } else if (m.chunk !== undefined) {
            this.state.chunks.push(m.chunk);
          }
        };
      }

      process(_inputs: unknown, outputs: Float32Array[][]): boolean {
        const output = outputs[0];
        const left = output[0];
        const right = output.length > 1 ? output[1] : output[0];
        const playing = sMixStream(
          this.state,
          left,
          right,
          left.length,
          scope.sampleRate ?? 48000,
        );
        // told to the page every few blocks, and when the queue runs dry
        if (
          (this.blocks++ & 7) === 0 || (this.wasPlaying && !playing)
        ) {
          this.port.postMessage({
            played: this.state.played,
            time: scope.currentTime ?? 0,
            playing,
          });
        }
        this.wasPlaying = playing;
        return true;
      }
    },
  );
}
