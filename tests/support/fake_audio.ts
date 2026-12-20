// Web Audio for sound tests: a fake AudioContext that records what output.ts
// plays, and WAV files in a pak in memory.
// @ts-nocheck: converted from JavaScript, not typed yet

import * as snd_dma from "../../src/audio/output.ts";
import { webAudioOutput } from "../../src/platform/browser/audio/web_audio_device.ts";
import { comAddPack } from "../../src/fs/game_files.ts";
import { handPack } from "./hand_pack.ts";

class FakeParam {
  constructor(value) {
    this.value = value;
    /** how many setTargetAtTime calls it has had */
    this.writes = 0;
  }
  setTargetAtTime(value) {
    this.writes++;
    this.value = value;
  }
}

/** A node that remembers its connections, as [node, output, input] */
class FakeNode {
  constructor() {
    this.outputs = [];
  }
  connect(node, output = 0, input = 0) {
    this.outputs.push([node, output, input]);
  }
  disconnect() {
    this.outputs.length = 0;
  }
}

class FakeSource extends FakeNode {
  constructor() {
    super();
    this.buffer = null;
    this.loop = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.onended = null;
    /** the offset start() was given, in seconds; null until then */
    this.offset = null;
    this.stopped = false;
  }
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
  get playing() {
    return this.offset !== null && !this.stopped;
  }
  /** The gain this source reaches each ear with */
  get ears() {
    const ears = [0, 0];
    for (const [gain] of this.outputs) {
      for (const [, , ear] of gain.outputs) ears[ear] += gain.gain.value;
    }
    return { left: ears[0], right: ears[1] };
  }
}

export class FakeAudioContext {
  constructor() {
    this.state = "running";
    this.sampleRate = 48000;
    this.destination = new FakeNode();
    this.currentTime = 0;
    this.buffers = [];
    /** every source made, in order */
    this.sources = [];
  }

  /** The sources that are playing, in the order they started */
  get playing() {
    return this.sources.filter((source) => source.playing);
  }

  addEventListener() {}
  createGain() {
    const node = new FakeNode();
    node.gain = new FakeParam(1);
    return node;
  }
  createChannelMerger() {
    return new FakeNode();
  }
  createBuffer(numberOfChannels, length, sampleRate) {
    const data = new Float32Array(length);
    const channels = [];
    const buffer = {
      numberOfChannels,
      length,
      sampleRate,
      getChannelData: () => data,
      /** what copyToChannel was given, by channel */
      channels,
      copyToChannel: (source, channel) => {
        channels[channel] = Float32Array.from(source);
      },
    };
    this.buffers.push(buffer);
    return buffer;
  }
  /** A convolver, and the ones made so far in `convolvers` */
  createConvolver() {
    const node = new FakeNode();
    node.buffer = null;
    node.normalize = true;
    (this.convolvers ??= []).push(node);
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

/**
 * Runs fn(ctx) with sound started on a FakeAudioContext that has an
 * AudioWorklet, whose nodes (the underwater filter, a program's audio stream)
 * are listed in `ctx.workletNodes`, each with its name and the messages
 * posted to its port. addModule resolves at once; the nodes are there when fn
 * runs.
 */
export async function withWorkletSound(fn, { worklet = true } = {}) {
  const names = ["window", "AudioWorkletNode"];
  const old = names.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]);
  const ctx = new FakeAudioContext();
  ctx.workletNodes = [];
  if (worklet) {
    ctx.audioWorklet = { addModule: () => Promise.resolve() };
    globalThis.AudioWorkletNode = class extends FakeNode {
      constructor(context, name, options) {
        super();
        this.name = name;
        this.options = options;
        this.parameters = new Map([["alpha", { value: 1 }]]);
        /** what was posted, in order */
        this.messages = [];
        this.port = {
          postMessage: (message) => this.messages.push(message),
          onmessage: null,
        };
        context.workletNodes.push(this);
      }
    };
  } else {
    delete globalThis.AudioWorkletNode;
  }
  globalThis.window = {
    AudioContext: function () {
      return ctx;
    },
  };

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fn(ctx);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
    for (const [name, descriptor] of old) {
      if (descriptor !== undefined) {
        Object.defineProperty(globalThis, name, descriptor);
      } else delete globalThis[name];
    }
  }
}

/** Runs fn(ctx) with sound started on a FakeAudioContext, then shuts it down */
export function withSound(fn) {
  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  const ctx = new FakeAudioContext();
  globalThis.window = {
    AudioContext: function () {
      return ctx;
    },
  };

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    fn(ctx);
  } finally {
    snd_dma.sStopAllSounds();
    snd_dma.sShutdown();
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
}

/**
 * A mono PCM WAV whose data bytes count up from 0. loopstart adds the cue chunk
 * getWavInfo reads, and mark (a loop length, needs a cue) the LIST chunk.
 */
export function makeWav(
  samples,
  { rate = 11025, bits = 8, loopstart = -1, mark } = {},
) {
  const width = bits === 16 ? 2 : 1;
  const cue = loopstart >= 0 ? 8 + 28 : 0;
  const list = mark !== undefined ? 8 + 28 : 0;
  const datalen = samples * width;
  const bytes = new Uint8Array(
    12 + 8 + 16 + cue + list + 8 + datalen + (datalen & 1),
  );
  const view = new DataView(bytes.buffer);
  const tag = (ofs, s) => {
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
  if (list > 0) {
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
export function addFakePack(files) {
  let size = 0;
  for (const f of files) size += f.data.length;
  const data = new Uint8Array(size);
  const entries = [];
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
