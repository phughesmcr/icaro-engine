// A stand-in for libopenmpt's Emscripten module (bgm_tracker.ts), which counts
// what is asked of it.

import type { BGMOpenMPT } from "../../src/platform/browser/audio/bgm_tracker.ts";

export interface FakeLibopenmpt extends BGMOpenMPT {
  modules: number;
  destroyed: number;
  freed: number;
  /** the last repeat count set; null until then */
  repeat: number | null;
  /** frames played */
  played: number;
  /** the seconds sought to */
  readonly seeks: number[];
  readonly jumps: [order: number, row: number][];
}

function unused(): never {
  throw new Error("fake libopenmpt: not faked");
}

/**
 * A libopenmpt whose song is lengthFrames long, 0.25 on the left and -0.5 on
 * the right. Bytes starting with 0 don't open.
 */
export function fakeLibopenmpt(lengthFrames: number): FakeLibopenmpt {
  const memory = new ArrayBuffer(1 << 20);
  let top = 16;
  const lib: FakeLibopenmpt = {
    HEAPU8: new Uint8Array(memory),
    HEAPF32: new Float32Array(memory),
    modules: 0,
    destroyed: 0,
    freed: 0,
    repeat: null,
    played: 0,
    seeks: [],
    jumps: [],
    stackAlloc: unused,
    stackSave: unused,
    stackRestore: unused,
    UTF8ToString: unused,
    _openmpt_get_string: unused,
    _openmpt_free_string: unused,
    _malloc(n) {
      const p = top;
      top += (n + 7) & ~7;
      return p;
    },
    _free() {
      lib.freed++;
    },
    _openmpt_module_create_from_memory2(ptr) {
      if (lib.HEAPU8[ptr] === 0) return 0;
      lib.modules++;
      return 99;
    },
    _openmpt_module_destroy() {
      lib.destroyed++;
    },
    _openmpt_module_set_repeat_count(_mod, n) {
      lib.repeat = n;
      return 1;
    },
    _openmpt_module_get_position_seconds() {
      return lib.played / 48000;
    },
    _openmpt_module_set_position_seconds(_mod, s) {
      lib.seeks.push(s);
      lib.played = Math.round(s * 48000);
      return s;
    },
    _openmpt_module_set_position_order_row(_mod, order, row) {
      lib.jumps.push([order, row]);
      lib.played = 0;
      return 0;
    },
    _openmpt_module_read_float_stereo(_mod, _rate, count, left, right) {
      const n = lib.repeat === -1 ?
        count :
        Math.max(0, Math.min(count, lengthFrames - lib.played));
      lib.HEAPF32.fill(0.25, left >> 2, (left >> 2) + n);
      lib.HEAPF32.fill(-0.5, right >> 2, (right >> 2) + n);
      lib.played += n;
      return n;
    },
  };
  return lib;
}
