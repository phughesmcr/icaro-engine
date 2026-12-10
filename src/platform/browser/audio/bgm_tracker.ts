/// <reference lib="dom" />
/**
 * Tracker music (mod, s3m, xm, it, and the modules inside a umx) for the
 * background music player in cd_audio.ts. QuakeSpasm streams these through
 * libxmp, mikmod or modplug (snd_xmp.c, snd_mikmod.c, snd_modplug.c) into its
 * raw sample buffer; this port decodes them with libopenmpt and plays the
 * rendered chunks through Web Audio.
 *
 * Origin: Icaro
 *
 * libopenmpt is an Emscripten build (the wasm inlined in one ES module) that
 * is imported only when a tracker file is found, so the page load doesn't
 * pay for it. The import map pins it with an integrity hash (index.html).
 *
 * Rendering runs off the main thread inside an AudioWorkletProcessor
 * (bgm_tracker_worklet.ts) when audioContext.audioWorklet is available, with
 * the main-thread chunk scheduler (BGM_TrackerPlayer) kept as a fallback for
 * non-secure contexts, which have no AudioWorklet.
 * @module
 */

// @ts-types="./libopenmpt.d.ts"
import type { BGM_OpenMPT } from "libopenmpt";

export type { BGM_OpenMPT };

/** Seconds rendered ahead of the audio clock (main-thread fallback) */
const LOOKAHEAD = 4.0;
/** Frames per rendered chunk (about 0.17 s at 48 kHz) */
const CHUNK_FRAMES = 8192;
/** Seconds between asking for a start and the first chunk */
const START_DELAY = 0.05;
/** Chunks rendered per pump at most, so filling the lookahead is spread out */
const MAX_CHUNKS_PER_PUMP = 4;

/**
 * What holds the current music (cd_audio.ts): a tracker module here, or the
 * media element. It starts paused, and resume() starts it.
 */
export interface MusicPlayer {
  resume(): void;
  pause(): void;
  /** Stops the music for good */
  destroy(): void;
  /** music_loop */
  setLoop(loop: boolean): void;
  /** music_jump: carries on from the start of order */
  jump(order: number): void;
  /** Called each frame, to render ahead of the audio clock */
  pump(): void;
}

const WORKLET_PROCESSOR_NAME = "icaro-tracker-processor";

/** What the worklet posts back once it has tried to open a module */
interface BGM_LoadedMessage {
  readonly type: "loaded";
  readonly ok?: boolean;
  readonly loadError?: unknown;
}

const workletModulePromises = new WeakMap<BaseAudioContext, Promise<void>>();

let loadLibrary: () => Promise<BGM_OpenMPT> = defaultLoader;
let libraryPromise: Promise<BGM_OpenMPT> | null = null;
let workletEnabled = true;

function defaultLoader(): Promise<BGM_OpenMPT> {
  return import("libopenmpt").then((m) => m.default());
}

function getWorkletModuleURL(): string {
  return new URL("./bgm_tracker_worklet.ts", import.meta.url).href;
}

/**
 * Tests: sets the function that loads libopenmpt (returns a promise of the
 * Emscripten module), or null for the import map's.
 */
export function BGM_SetTrackerLoader(
  fn: (() => Promise<BGM_OpenMPT>) | null,
): void {
  loadLibrary = fn !== null ? fn : defaultLoader;
  libraryPromise = null;
}

/** Tests: enable or disable the AudioWorklet path (defaults to enabled). */
export function BGM_SetWorkletEnabled(enabled: boolean): void {
  workletEnabled = enabled;
}

/** True when ctx supports AudioWorklet off-thread decoding. */
export function BGM_WorkletSupported(
  ctx: BaseAudioContext | null | undefined,
): boolean {
  return workletEnabled &&
    ctx !== null && ctx !== undefined &&
    ctx.audioWorklet !== undefined && ctx.audioWorklet !== null &&
    typeof ctx.audioWorklet.addModule === "function" &&
    typeof globalThis.AudioWorkletNode === "function";
}

function ensureWorkletModule(ctx: BaseAudioContext): Promise<void> {
  let promise = workletModulePromises.get(ctx);
  if (promise === undefined) {
    promise = Promise.resolve().then(() =>
      ctx.audioWorklet.addModule(getWorkletModuleURL())
    ).catch((err) => {
      workletModulePromises.delete(ctx);
      throw err;
    });
    workletModulePromises.set(ctx, promise);
  }
  return promise;
}

/**
 * Loads libopenmpt once. A failed load (offline, blocked) is forgotten, so a
 * later tracker track tries again.
 */
export function BGM_LoadTracker(): Promise<BGM_OpenMPT> {
  if (libraryPromise === null) {
    libraryPromise = loadLibrary().catch((e) => {
      libraryPromise = null;
      throw e;
    });
  }
  return libraryPromise;
}

/** One rendered chunk and the source playing it */
class Slot {
  declare buffer: AudioBuffer;
  declare source: AudioBufferSourceNode | null;
  declare start: number;
  declare duration: number;
  declare modPos: number;

  constructor(buffer: AudioBuffer) {
    this.buffer = buffer;
    this.source = null;
    this.start = 0; // audio clock time the chunk starts
    this.duration = 0; // seconds
    this.modPos = 0; // module position (seconds) at the chunk's start
  }
}

/**
 * A playing tracker module. Create with BGM_TrackerPlayer.create; the
 * player starts paused, and resume() starts it.
 */
export class BGM_TrackerPlayer implements MusicPlayer {
  declare lib: BGM_OpenMPT;
  declare ctx: BaseAudioContext;
  declare output: AudioNode;
  /** libopenmpt's openmpt_module pointer; 0 once destroyed */
  declare mod: number;
  declare onEnded: (() => void) | null;
  declare rate: number;
  declare paused: boolean;
  declare finished: boolean;
  declare scheduledUntil: number;
  declare leftPtr: number;
  declare rightPtr: number;
  declare heap: Float32Array<ArrayBuffer> | null;
  declare leftView: Float32Array<ArrayBuffer> | null;
  declare rightView: Float32Array<ArrayBuffer> | null;
  declare slots: Slot[];

  constructor(
    lib: BGM_OpenMPT,
    ctx: BaseAudioContext,
    output: AudioNode,
    mod: number,
    loop: boolean,
    onEnded: (() => void) | null,
  ) {
    this.lib = lib;
    this.ctx = ctx;
    this.output = output;
    this.mod = mod;
    this.onEnded = onEnded;
    this.rate = ctx.sampleRate;
    this.paused = true;
    this.finished = false; // libopenmpt returned 0 frames: the song ended
    this.scheduledUntil = 0;

    this.leftPtr = lib._malloc(CHUNK_FRAMES * 4);
    this.rightPtr = lib._malloc(CHUNK_FRAMES * 4);
    this.heap = null;
    this.leftView = null;
    this.rightView = null;

    const count = Math.ceil(LOOKAHEAD * this.rate / CHUNK_FRAMES) +
      MAX_CHUNKS_PER_PUMP;
    this.slots = [];
    for (let i = 0; i < count; i++) {
      this.slots.push(new Slot(ctx.createBuffer(2, CHUNK_FRAMES, this.rate)));
    }

    this.setLoop(loop);
  }

  /**
   * Opens a module from its bytes; null if libopenmpt can't read it.
   * output is the node the music plays through.
   */
  static create(
    lib: BGM_OpenMPT,
    ctx: BaseAudioContext,
    output: AudioNode,
    bytes: Uint8Array,
    loop: boolean,
    onEnded: (() => void) | null,
  ): BGM_TrackerPlayer | null {
    const ptr = lib._malloc(bytes.length);
    if (ptr === 0) return null;
    lib.HEAPU8.set(bytes, ptr);
    // libopenmpt copies the file; the default log and error handlers
    const mod = lib._openmpt_module_create_from_memory2(
      ptr,
      bytes.length,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    );
    lib._free(ptr);
    if (mod === 0) return null;
    return new BGM_TrackerPlayer(lib, ctx, output, mod, loop, onEnded);
  }

  /** music_loop: -1 repeats forever (from the module's restart position) */
  setLoop(loop: boolean): void {
    if (this.mod === 0) return;
    this.lib._openmpt_module_set_repeat_count(this.mod, loop ? -1 : 0);
  }

  /** Renders and schedules chunks until the lookahead is full. */
  pump(): void {
    if (this.paused || this.finished || this.mod === 0) return;

    const now = this.ctx.currentTime;
    if (this.scheduledUntil - now >= LOOKAHEAD) return;

    // an underrun (or the first chunk) starts again from now
    if (this.scheduledUntil < now + START_DELAY) {
      this.scheduledUntil = now + START_DELAY;
    }

    const lib = this.lib;
    for (let n = 0; n < MAX_CHUNKS_PER_PUMP; n++) {
      if (this.scheduledUntil - now >= LOOKAHEAD) break;

      const slot = this.freeSlot();
      if (slot === null) break;

      const modPos = lib._openmpt_module_get_position_seconds(this.mod);
      const frames = lib._openmpt_module_read_float_stereo(
        this.mod,
        this.rate,
        CHUNK_FRAMES,
        this.leftPtr,
        this.rightPtr,
      );

      if (frames <= 0) {
        this.finished = true;
        this.checkEnded();
        break;
      }

      // memory growth replaces the heap: views are made again only then
      if (lib.HEAPF32 !== this.heap) {
        this.heap = lib.HEAPF32;
        this.leftView = this.heap.subarray(
          this.leftPtr >> 2,
          (this.leftPtr >> 2) + CHUNK_FRAMES,
        );
        this.rightView = this.heap.subarray(
          this.rightPtr >> 2,
          (this.rightPtr >> 2) + CHUNK_FRAMES,
        );
      }
      // the views are made with the first heap, above
      slot.buffer.copyToChannel(this.leftView!, 0);
      slot.buffer.copyToChannel(this.rightView!, 1);

      const source = this.ctx.createBufferSource();
      source.buffer = slot.buffer;
      source.connect(this.output);
      source.onended = () => this.sourceEnded(slot, source);
      slot.source = source;
      slot.start = this.scheduledUntil;
      slot.duration = frames / this.rate;
      slot.modPos = modPos;
      source.start(slot.start, 0, slot.duration);
      this.scheduledUntil += slot.duration;
    }
  }

  freeSlot(): Slot | null {
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].source === null) return this.slots[i];
    }
    return null;
  }

  sourceEnded(slot: Slot, source: AudioBufferSourceNode): void {
    if (slot.source !== source) return; // stopped and reused
    slot.source = null;
    source.disconnect();
    if (this.finished) this.checkEnded();
  }

  /** The song ended (no repeat) and its last chunk has played */
  checkEnded(): void {
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].source !== null) return;
    }
    if (this.onEnded !== null) {
      const onEnded = this.onEnded;
      this.onEnded = null;
      onEnded();
    }
  }

  stopSources(): void {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const source = slot.source;
      if (source === null) continue;
      slot.source = null;
      try {
        source.stop();
        source.disconnect();
      } catch { /* ignore */ }
    }
  }

  /**
   * The module position being heard now: the chunk the audio clock is in,
   * or the first one not yet started.
   */
  heardPosition(): number {
    const now = this.ctx.currentTime;
    let first: Slot | null = null;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.source === null) continue;
      if (now >= slot.start && now < slot.start + slot.duration) {
        return slot.modPos + (now - slot.start);
      }
      if (now < slot.start && (first === null || slot.start < first.start)) {
        first = slot;
      }
    }
    return first !== null ? first.modPos : -1;
  }

  /**
   * Stops what is scheduled and winds the module back to what was heard, so
   * resume() carries on from there.
   */
  pause(): void {
    if (this.paused || this.mod === 0) return;
    this.paused = true;
    const pos = this.heardPosition();
    this.stopSources();
    if (pos >= 0) {
      this.lib._openmpt_module_set_position_seconds(this.mod, pos);
      this.finished = false;
    }
  }

  resume(): void {
    if (!this.paused || this.mod === 0) return;
    this.paused = false;
    this.scheduledUntil = 0;
    this.pump();
  }

  /** music_jump: carries on from the start of order */
  jump(order: number): void {
    if (this.mod === 0) return;
    this.stopSources();
    this.lib._openmpt_module_set_position_order_row(this.mod, order, 0);
    this.finished = false;
    this.scheduledUntil = 0;
    this.pump();
  }

  destroy(): void {
    if (this.mod === 0) return;
    this.onEnded = null;
    this.stopSources();
    this.lib._openmpt_module_destroy(this.mod);
    this.lib._free(this.leftPtr);
    this.lib._free(this.rightPtr);
    this.mod = 0;
  }
}

/**
 * Off-thread tracker player backed by BGM_TrackerWorkletProcessor
 * (AudioWorkletNode). Same control surface as BGM_TrackerPlayer; pump() is a
 * no-op because the Web Audio rendering thread pulls PCM directly.
 */
export class BGM_WorkletTrackerPlayer implements MusicPlayer {
  declare node: AudioWorkletNode;
  declare onEnded: (() => void) | null;
  declare destroyed: boolean;

  constructor(
    node: AudioWorkletNode,
    onEnded: (() => void) | null,
    onError: () => void,
  ) {
    this.node = node;
    this.onEnded = onEnded;
    this.destroyed = false;

    // The processor threw: the node is silent from now on
    this.node.onprocessorerror = () => {
      if (!this.destroyed) onError();
    };
    this.node.port.onmessage = (event) => {
      const msg = event?.data;
      if (msg !== null && typeof msg === "object" && msg.type === "ended") {
        if (this.onEnded !== null && !this.destroyed) {
          const cb = this.onEnded;
          this.onEnded = null;
          cb();
        }
      }
    };
  }

  /**
   * Creates a worklet-backed player, or returns null if the module won't open.
   * Throws if the worklet doesn't work.
   */
  static async create(
    ctx: BaseAudioContext,
    output: AudioNode,
    bytes: Uint8Array,
    loop: boolean,
    onEnded: (() => void) | null,
    onError: () => void,
  ): Promise<BGM_WorkletTrackerPlayer | null> {
    await ensureWorkletModule(ctx);
    const node = new globalThis.AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect(output);

    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);

    const loaded = await new Promise<BGM_LoadedMessage>((resolve) => {
      const prev = node.port.onmessage;
      node.port.onmessage = (event) => {
        const msg = event?.data;
        if (msg !== null && typeof msg === "object" && msg.type === "loaded") {
          node.port.onmessage = prev;
          resolve(msg);
        }
      };
      // a processor that threw never answers
      node.onprocessorerror = () =>
        resolve({
          type: "loaded",
          ok: false,
          loadError: "the tracker worklet failed",
        });
      try {
        node.port.postMessage(
          { type: "load", bytes: copy.buffer, loop },
          [copy.buffer],
        );
      } catch {
        node.port.postMessage({
          type: "load",
          bytes: copy,
          loop,
        });
      }
    });

    if (loaded.ok !== true) {
      try {
        node.port.postMessage({ type: "destroy" });
        node.disconnect();
      } catch { /* ignore */ }
      if (typeof loaded.loadError === "string") {
        throw new Error(loaded.loadError);
      }
      return null;
    }

    return new BGM_WorkletTrackerPlayer(node, onEnded, onError);
  }

  setLoop(loop: boolean): void {
    if (this.destroyed) return;
    this.node.port.postMessage({ type: "loop", loop });
  }

  pump(): void {
    // AudioWorklet renders on the audio thread; no main-thread pumping needed.
  }

  pause(): void {
    if (this.destroyed) return;
    this.node.port.postMessage({ type: "pause" });
  }

  resume(): void {
    if (this.destroyed) return;
    this.node.port.postMessage({ type: "resume" });
  }

  jump(order: number): void {
    if (this.destroyed) return;
    this.node.port.postMessage({ type: "jump", order: order | 0 });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.onEnded = null;
    this.node.port.onmessage = null;
    this.node.onprocessorerror = null;
    try {
      this.node.port.postMessage({ type: "destroy" });
      this.node.disconnect();
    } catch { /* ignore */ }
  }
}

/**
 * Creates a tracker player using AudioWorklet off-thread decoding when
 * available, falling back cleanly to the main-thread BGM_TrackerPlayer when
 * AudioWorklet is unavailable or fails to load. onError is called if the
 * worklet fails later, while the module is open: the player is then silent.
 */
export async function BGM_CreateTrackerPlayer(
  ctx: BaseAudioContext,
  output: AudioNode,
  bytes: Uint8Array,
  loop: boolean,
  onEnded: (() => void) | null,
  onError: () => void,
): Promise<MusicPlayer | null> {
  if (BGM_WorkletSupported(ctx)) {
    try {
      return await BGM_WorkletTrackerPlayer.create(
        ctx,
        output,
        bytes,
        loop,
        onEnded,
        onError,
      );
    } catch {
      // Fall back to main-thread scheduler (e.g. non-secure context or CSP)
    }
  }

  const lib = await BGM_LoadTracker();
  return BGM_TrackerPlayer.create(lib, ctx, output, bytes, loop, onEnded);
}
