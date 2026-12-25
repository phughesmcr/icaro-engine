// Web Audio for sound tests: a fake AudioContext that records what output.ts
// plays, and WAV files in a pak in memory.

import * as snd_dma from "../../src/audio/output.ts";
import { webAudioOutput } from "../../src/platform/browser/audio/web_audio_device.ts";
import { comAddPack } from "../../src/fs/game_files.ts";
import type { StreamChunk } from "../../src/platform/browser/audio/stream_worklet.ts";
import { handPack, type HandPackEntry } from "./hand_pack.ts";
import { stubGlobal } from "./stub_global.ts";

class FakeParam {
  value: number;
  /** how many setTargetAtTime calls it has had */
  writes = 0;

  constructor(value: number) {
    this.value = value;
  }
  setTargetAtTime(value: number) {
    this.writes++;
    this.value = value;
  }
}

/** A node that remembers its connections; `Out` is what the code connects it to */
class FakeNode<Out = unknown> {
  readonly outputs: [node: Out, output: number, input: number][] = [];

  connect(node: Out, output = 0, input = 0) {
    this.outputs.push([node, output, input]);
  }
  disconnect() {
    this.outputs.length = 0;
  }
}

export class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1);
}

class FakeBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  /** what copyToChannel was given, by channel */
  readonly channels: Float32Array[] = [];
  readonly #data: Float32Array;

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.#data = new Float32Array(length);
  }
  getChannelData() {
    return this.#data;
  }
  copyToChannel(source: Float32Array, channel: number) {
    this.channels[channel] = Float32Array.from(source);
  }
}

class FakeConvolver extends FakeNode<FakeGain> {
  buffer: FakeBuffer | null = null;
  normalize = true;
}

class FakeSource extends FakeNode<FakeGain> {
  buffer: FakeBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onended: (() => void) | null = null;
  /** the offset start() was given, in seconds; null until then */
  offset: number | null = null;
  stopped = false;

  start(_when = 0, offset = 0) {
    this.offset = offset;
  }
  stop() {
    this.stopped = true;
  }
  /** Plays to the end, as the browser reports it */
  end() {
    this.stopped = true;
    if (this.onended !== null) this.onended();
  }
  get playing(): boolean {
    return this.offset !== null && !this.stopped;
  }
  /** The gain this source reaches each ear with */
  get ears(): { left: number; right: number } {
    const ears = [0, 0];
    for (const [gain] of this.outputs) {
      for (const [, , ear] of gain.outputs) ears[ear] += gain.gain.value;
    }
    return { left: ears[0], right: ears[1] };
  }
}

/** What the audio stream posts to its worklet */
interface StreamMessage {
  chunk?: StreamChunk;
  clear?: true;
}

/** An AudioWorkletNode of a FakeAudioContext, which lists it */
class FakeWorkletNode extends FakeNode {
  readonly name: string;
  readonly options: AudioWorkletNodeOptions;
  readonly parameters = new Map([["alpha", { value: 1 }]]);
  /** what was posted, in order */
  readonly messages: StreamMessage[] = [];
  readonly port: {
    postMessage(message: StreamMessage): void;
    onmessage: ((e: { data: unknown }) => void) | null;
  } = {
    postMessage: (message) => this.messages.push(message),
    onmessage: null,
  };

  constructor(
    context: FakeAudioContext,
    name: string,
    options: AudioWorkletNodeOptions,
  ) {
    super();
    this.name = name;
    this.options = options;
    context.workletNodes.push(this);
  }
}

export class FakeAudioContext {
  state: AudioContextState = "running";
  readonly sampleRate = 48000;
  readonly destination = new FakeNode();
  currentTime = 0;
  readonly buffers: FakeBuffer[] = [];
  /** every source made, in order */
  readonly sources: FakeSource[] = [];
  /** every convolver made, in order */
  readonly convolvers: FakeConvolver[] = [];
  /** every worklet node made, in order */
  readonly workletNodes: FakeWorkletNode[] = [];
  /** only in withWorkletSound, as a browser may have none */
  audioWorklet?: { addModule(): Promise<void> };

  /** The sources that are playing, in the order they started */
  get playing(): FakeSource[] {
    return this.sources.filter((source) => source.playing);
  }

  addEventListener() {}
  createGain() {
    return new FakeGain();
  }
  createChannelMerger() {
    return new FakeNode();
  }
  createBuffer(numberOfChannels: number, length: number, sampleRate: number) {
    const buffer = new FakeBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }
  createConvolver() {
    const node = new FakeConvolver();
    this.convolvers.push(node);
    return node;
  }
  createBufferSource() {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }

  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}

/** A window whose AudioContext constructor gives `ctx` */
function audioWindow(ctx: FakeAudioContext) {
  return {
    AudioContext: function () {
      return ctx;
    },
  };
}

/**
 * Runs fn(ctx) with sound started on a FakeAudioContext that has an
 * AudioWorklet, whose nodes (the underwater filter, a program's audio stream)
 * are listed in `ctx.workletNodes`, each with its name and the messages
 * posted to its port. addModule resolves at once; the nodes are there when fn
 * runs.
 */
export async function withWorkletSound(
  fn: (ctx: FakeAudioContext) => void | Promise<void>,
  { worklet = true } = {},
): Promise<void> {
  const ctx = new FakeAudioContext();
  if (worklet) ctx.audioWorklet = { addModule: () => Promise.resolve() };
  using _node = stubGlobal(
    "AudioWorkletNode",
    worklet ? FakeWorkletNode : undefined,
  );
  using _window = stubGlobal("window", audioWindow(ctx));

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fn(ctx);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
  }
}

/** Runs fn(ctx) with sound started on a FakeAudioContext, then shuts it down */
export function withSound(fn: (ctx: FakeAudioContext) => void): void {
  const ctx = new FakeAudioContext();
  using _window = stubGlobal("window", audioWindow(ctx));

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    fn(ctx);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
  }
}

/**
 * A mono PCM WAV whose data bytes count up from 0. loopstart adds the cue chunk
 * getWavInfo reads, and mark (a loop length, needs a cue) the LIST chunk.
 */
export function makeWav(
  samples: number,
  { rate = 11025, bits = 8, loopstart = -1, mark }: {
    rate?: number;
    bits?: number;
    loopstart?: number;
    mark?: number;
  } = {},
): Uint8Array<ArrayBuffer> {
  const width = bits === 16 ? 2 : 1;
  const cue = loopstart >= 0 ? 8 + 28 : 0;
  const list = mark !== undefined ? 8 + 28 : 0;
  const datalen = samples * width;
  const bytes = new Uint8Array(
    12 + 8 + 16 + cue + list + 8 + datalen + (datalen & 1),
  );
  const view = new DataView(bytes.buffer);
  const tag = (ofs: number, s: string) => {
    for (let i = 0; i < 4; i++) bytes[ofs + i] = s.charCodeAt(i);
  };

  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  let p = 12;
  tag(p, "fmt ");
  view.setUint32(p + 4, 16, true);
  view.setUint16(p + 8, 1, true); // PCM
  view.setUint16(p + 10, 1, true); // mono
  view.setUint32(p + 12, rate, true);
  view.setUint32(p + 16, rate * width, true);
  view.setUint16(p + 20, width, true);
  view.setUint16(p + 22, bits, true);
  p += 24;
  if (cue > 0) {
    tag(p, "cue ");
    view.setUint32(p + 4, 28, true);
    view.setUint32(p + 8, 1, true);
    view.setUint32(p + 32, loopstart, true); // sampleOffset, read at chunk + 32
    p += cue;
  }
  if (mark !== undefined) {
    tag(p, "LIST");
    view.setUint32(p + 4, 28, true);
    view.setUint32(p + 24, mark, true); // samples in loop, read at chunk + 24
    tag(p + 28, "mark");
    p += list;
  }

  tag(p, "data");
  view.setUint32(p + 4, datalen, true);
  for (let i = 0; i < datalen; i++) bytes[p + 8 + i] = i & 0xff;
  return bytes;
}

/** Mounts a pak in memory holding files, each { name, data } */
export function addFakePack(
  files: readonly { name: string; data: Uint8Array }[],
): void {
  let size = 0;
  for (const f of files) size += f.data.length;
  const data = new Uint8Array(size);
  const entries: HandPackEntry[] = [];
  let pos = 0;
  for (const f of files) {
    data.set(f.data, pos);
    entries.push({ name: f.name, filepos: pos, filelen: f.data.length });
    pos += f.data.length;
  }

  comAddPack(
    handPack({ filename: "test.pak", files: entries, data: data.buffer }),
  );
}
