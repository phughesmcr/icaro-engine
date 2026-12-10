// Origin: Icaro
// AudioWorkletProcessor that decodes tracker modules (mod, s3m, xm, it, umx)
// off the main thread via libopenmpt inside the Web Audio rendering thread.
// Loaded by bgm_tracker.ts when audioContext.audioWorklet is available;
// bgm_tracker.ts falls back to main-thread chunk scheduling when unavailable.

import createLibopenmpt from "../../../../web/static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js";

/** The libopenmpt exports the processor calls (all numbers: pointers, counts) */
interface Libopenmpt {
  HEAPF32: Float32Array;
  HEAPU8: Uint8Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _openmpt_module_create_from_memory2(...args: number[]): number;
  _openmpt_module_destroy(mod: number): void;
  _openmpt_module_set_repeat_count(mod: number, count: number): number;
  _openmpt_module_set_position_order_row(
    mod: number,
    order: number,
    row: number,
  ): number;
  _openmpt_module_read_float_stereo(
    mod: number,
    sampleRate: number,
    frames: number,
    left: number,
    right: number,
  ): number;
}

/** What a message to the processor carries (see _onMessage) */
interface TrackerMessage {
  type?: string;
  bytes?: Uint8Array | ArrayBuffer;
  loop?: boolean;
  order?: number;
}

/** The AudioWorkletProcessor base: a Deno test supplies a mock of it */
type WorkletBase = new (options?: unknown) => {
  port: {
    onmessage: ((event: { data: TrackerMessage }) => void) | null;
    postMessage(message: unknown): void;
  };
};

/** The AudioWorkletGlobalScope's globals, absent outside a worklet */
const scope = globalThis as unknown as {
  sampleRate?: unknown;
  registerProcessor?: (name: string, processor: WorkletBase) => void;
  AudioWorkletProcessor?: WorkletBase;
};

export const BGM_TRACKER_PROCESSOR_NAME = "icaro-tracker-processor";

// Default Web Audio render quantum size (128 frames). Buffers grow if a host
// ever uses a larger quantum, keeping process() allocation-free on steady state.
const DEFAULT_QUANTUM_FRAMES = 128;

let _sharedLibPromise: Promise<Libopenmpt> | null = null;

function _loadDefaultLib(): Promise<Libopenmpt> {
  if (_sharedLibPromise === null) {
    _sharedLibPromise = Promise.resolve().then(() =>
      createLibopenmpt() as Promise<Libopenmpt>
    ).catch(
      (err) => {
        _sharedLibPromise = null;
        throw err;
      },
    );
  }
  return _sharedLibPromise as Promise<Libopenmpt>;
}

/**
 * Factory for the AudioWorkletProcessor class so Deno tests can supply a mock
 * base class and mock libopenmpt loader without requiring a browser audio thread.
 */
export function BGM_CreateTrackerProcessorClass(
  BaseClass: WorkletBase,
  loadLib: () => Promise<Libopenmpt> = _loadDefaultLib,
  getSampleRate: () => number = () =>
    typeof scope.sampleRate === "number" ? scope.sampleRate : 48000,
) {
  return class BGM_TrackerWorkletProcessor extends BaseClass {
    _lib: Libopenmpt | null = null;
    _mod = 0;
    _leftPtr = 0;
    _rightPtr = 0;
    _bufFrames = 0;
    _heap: Float32Array | null = null;
    _leftView: Float32Array | null = null;
    _rightView: Float32Array | null = null;
    _paused = true;
    _finished = false;
    _endedPosted = false;
    _destroyed = false;
    _pendingLoop: boolean | null = null;
    _pendingPaused: boolean | null = null;
    _loadToken = 0;

    constructor(options?: unknown) {
      super(options);

      if (this.port !== undefined && this.port !== null) {
        this.port.onmessage = (event) => {
          this._onMessage(event.data);
        };
      }
    }

    _ensureBuffers(frames: number): boolean {
      if (this._lib === null) return false;
      if (this._bufFrames >= frames && this._leftPtr !== 0) {
        if (this._lib.HEAPF32 !== this._heap) {
          this._refreshViews();
        }
        return true;
      }
      if (this._leftPtr !== 0) this._lib._free(this._leftPtr);
      if (this._rightPtr !== 0) this._lib._free(this._rightPtr);
      const count = Math.max(DEFAULT_QUANTUM_FRAMES, frames);
      this._leftPtr = this._lib._malloc(count * 4);
      this._rightPtr = this._lib._malloc(count * 4);
      if (this._leftPtr === 0 || this._rightPtr === 0) {
        if (this._leftPtr !== 0) this._lib._free(this._leftPtr);
        if (this._rightPtr !== 0) this._lib._free(this._rightPtr);
        this._leftPtr = 0;
        this._rightPtr = 0;
        this._bufFrames = 0;
        return false;
      }
      this._bufFrames = count;
      this._refreshViews();
      return true;
    }

    _refreshViews(): void {
      const heap = (this._lib as Libopenmpt).HEAPF32;
      this._heap = heap;
      this._leftView = heap.subarray(
        this._leftPtr >> 2,
        (this._leftPtr >> 2) + this._bufFrames,
      );
      this._rightView = heap.subarray(
        this._rightPtr >> 2,
        (this._rightPtr >> 2) + this._bufFrames,
      );
    }

    _freeModule(): void {
      if (this._lib !== null && this._mod !== 0) {
        this._lib._openmpt_module_destroy(this._mod);
      }
      this._mod = 0;
    }

    _freeAll(): void {
      this._freeModule();
      if (this._lib !== null) {
        if (this._leftPtr !== 0) this._lib._free(this._leftPtr);
        if (this._rightPtr !== 0) this._lib._free(this._rightPtr);
      }
      this._leftPtr = 0;
      this._rightPtr = 0;
      this._bufFrames = 0;
      this._heap = null;
      this._leftView = null;
      this._rightView = null;
    }

    async _loadModule(
      rawBytes: Uint8Array | ArrayBuffer | undefined,
      loop: boolean,
    ): Promise<void> {
      const token = ++this._loadToken;
      this._freeModule();
      this._finished = false;
      this._endedPosted = false;

      let lib: Libopenmpt;
      try {
        lib = await loadLib();
      } catch (err) {
        if (token !== this._loadToken || this._destroyed === true) return;
        this.port.postMessage({
          type: "loaded",
          ok: false,
          loadError: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      if (token !== this._loadToken || this._destroyed === true) return;
      this._lib = lib;

      const bytes = rawBytes instanceof Uint8Array ?
        rawBytes :
        new Uint8Array(rawBytes as ArrayBuffer);
      const ptr = lib._malloc(bytes.length);
      if (ptr === 0) {
        this.port.postMessage({ type: "loaded", ok: false });
        return;
      }
      lib.HEAPU8.set(bytes, ptr);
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

      if (mod === 0) {
        this.port.postMessage({ type: "loaded", ok: false });
        return;
      }

      this._mod = mod;
      const effectiveLoop = this._pendingLoop !== null ?
        this._pendingLoop :
        loop === true;
      this._pendingLoop = null;
      lib._openmpt_module_set_repeat_count(mod, effectiveLoop ? -1 : 0);
      if (this._pendingPaused !== null) {
        this._paused = this._pendingPaused;
        this._pendingPaused = null;
      }
      this._ensureBuffers(DEFAULT_QUANTUM_FRAMES);
      this.port.postMessage({ type: "loaded", ok: true });
    }

    _onMessage(msg: TrackerMessage | null): void {
      if (msg === null || typeof msg !== "object" || this._destroyed === true) {
        return;
      }
      switch (msg.type) {
        case "load":
          // a rejection here raises no processorerror, so it is answered
          this._loadModule(msg.bytes, msg.loop === true).catch((err) => {
            this.port.postMessage({
              type: "loaded",
              ok: false,
              loadError: err instanceof Error ? err.message : String(err),
            });
          });
          break;
        case "pause":
          this._paused = true;
          this._pendingPaused = true;
          break;
        case "resume":
          this._paused = false;
          this._pendingPaused = false;
          break;
        case "loop":
          if (this._lib !== null && this._mod !== 0) {
            this._lib._openmpt_module_set_repeat_count(
              this._mod,
              msg.loop === true ? -1 : 0,
            );
          } else {
            this._pendingLoop = msg.loop === true;
          }
          break;
        case "jump":
          if (this._lib !== null && this._mod !== 0) {
            this._lib._openmpt_module_set_position_order_row(
              this._mod,
              (msg.order ?? 0) | 0,
              0,
            );
            this._finished = false;
            this._endedPosted = false;
          }
          break;
        case "destroy":
          this._destroyed = true;
          this._loadToken++;
          this._freeAll();
          break;
      }
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      if (this._destroyed === true) {
        return false;
      }

      const output = outputs[0];
      if (output === undefined || output.length === 0) {
        return true;
      }

      const left = output[0];
      const right = output.length > 1 ? output[1] : null;
      const frames = left.length;

      if (
        this._paused === true || this._finished === true ||
        this._lib === null || this._mod === 0 ||
        this._ensureBuffers(frames) === false
      ) {
        left.fill(0);
        if (right !== null) right.fill(0);
        return true;
      }

      const rendered = this._lib._openmpt_module_read_float_stereo(
        this._mod,
        getSampleRate(),
        frames,
        this._leftPtr,
        this._rightPtr,
      );

      if (this._lib.HEAPF32 !== this._heap) {
        this._refreshViews();
      }

      if (rendered > 0) {
        left.set((this._leftView as Float32Array).subarray(0, rendered), 0);
        if (right !== null) {
          right.set(
            (this._rightView as Float32Array).subarray(0, rendered),
            0,
          );
        }
      }

      if (rendered < frames) {
        left.fill(0, rendered);
        if (right !== null) right.fill(0, rendered);
        this._finished = true;
        if (this._endedPosted === false) {
          this._endedPosted = true;
          this.port.postMessage({ type: "ended" });
        }
      }

      return true;
    }
  };
}

if (
  typeof scope.registerProcessor === "function" &&
  typeof scope.AudioWorkletProcessor === "function"
) {
  scope.registerProcessor(
    BGM_TRACKER_PROCESSOR_NAME,
    BGM_CreateTrackerProcessorClass(scope.AudioWorkletProcessor),
  );
}
