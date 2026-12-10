// Origin: Icaro
// Types for the parts of libopenmpt's Emscripten build
// (web/static/vendor/chiptune3-0.8.10/libopenmpt.worklet.js) that bgm_tracker.ts
// calls. The vendored module ships no declarations.

/**
 * The parts of libopenmpt's Emscripten module this player calls: the C API
 * (libopenmpt.h) and the runtime's heap and stack helpers. Pointers and
 * module handles are numbers; 0 is NULL.
 */
export interface BGM_OpenMPT {
  readonly HEAPU8: Uint8Array;
  readonly HEAPF32: Float32Array<ArrayBuffer>;
  stackAlloc(size: number): number;
  stackSave(): number;
  stackRestore(sp: number): void;
  UTF8ToString(ptr: number): string;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _openmpt_get_string(key: number): number;
  _openmpt_free_string(ptr: number): void;
  _openmpt_module_create_from_memory2(
    filedata: number,
    filesize: number,
    logfunc: number,
    loguser: number,
    errfunc: number,
    erruser: number,
    error: number,
    error_message: number,
    ctls: number,
  ): number;
  _openmpt_module_set_repeat_count(mod: number, count: number): number;
  _openmpt_module_get_position_seconds(mod: number): number;
  _openmpt_module_read_float_stereo(
    mod: number,
    samplerate: number,
    count: number,
    left: number,
    right: number,
  ): number;
  _openmpt_module_set_position_seconds(mod: number, seconds: number): number;
  _openmpt_module_set_position_order_row(
    mod: number,
    order: number,
    row: number,
  ): number;
  _openmpt_module_destroy(mod: number): void;
}

/** The Emscripten factory: resolves once the wasm is instantiated */
export default function libopenmpt(moduleArg?: object): Promise<BGM_OpenMPT>;
