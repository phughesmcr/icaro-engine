/**
 * Growable byte buffer (`SizeBuf`) and `SZ_*` operations, plus
 * the `comSetHostError` / `comHostError` hook used on unrecoverable
 * overflows.
 *
 * Origin: WinQuake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { sysConPrintf, sysError } from "../platform/sys.ts";
import type { SizeBufLike } from "./framing.ts";
import { HostError } from "../util/host_error.ts";

/** Construction options for `SizeBuf`. */
interface SizeBufOptions {
  /** Initial capacity in bytes; when provided, allocates backing storage immediately. */
  size?: number;
  /** If false, overflow raises `onHostError`/`hostError`/`sysError` instead of clearing. */
  allowoverflow?: boolean;
  /** Custom error handler invoked on overflow without `allowoverflow` (defaults to global `comSetHostError` / `sysError`). */
  onHostError?: (msg: string) => never;
}

// The wiring installs the host's hostError via comSetHostError
// (src/wire/server.ts).
const szHooks: { hostError: ((msg: string) => never) | null } = {
  hostError: null,
};

/** The `hostError` callback, for tools/wiring_snapshot.ts. */
export function comHostErrorHook(): ((msg: string) => never) | null {
  return szHooks.hostError;
}

/** Registers or clears the `hostError` callback invoked by `comHostError` and `szGetSpace`. */
export function comSetHostError(fn: ((msg: string) => never) | null): void {
  szHooks.hostError = fn;
}

/**
 * Raises a non-fatal `hostError` via the registered hook, or throws a
 * `HostError` if nothing has installed one (unit tests).
 */
export function comHostError(msg: string): never {
  if (szHooks.hostError !== null) {
    szHooks.hostError(msg);
  }
  throw new HostError("Host_Error: " + msg);
}

function getSpaceWithHandler(
  buf: SizeBufLike,
  length: number,
  onHostError: ((msg: string) => never) | null,
): number {
  if (length < 0) {
    sysError("SZ_GetSpace: negative length " + length);
  }

  const dataLen = buf.data.byteLength;
  const limit = buf.maxsize < dataLen ? buf.maxsize : dataLen;
  if (buf.cursize + length > limit) {
    if (buf.allowoverflow !== true) {
      if (onHostError !== null) {
        onHostError("SZ_GetSpace: overflow without allowoverflow set");
      } else if (szHooks.hostError !== null) {
        szHooks.hostError("SZ_GetSpace: overflow without allowoverflow set");
      }
      sysError("SZ_GetSpace: overflow without allowoverflow set");
    }

    if (length > limit) {
      sysError("SZ_GetSpace: " + length + " is > full buffer size");
    }

    buf.overflowed = true;
    sysConPrintf("SZ_GetSpace: overflow\n");
    szClear(buf);
  }

  const offset = buf.cursize;
  buf.cursize += length;

  return offset;
}

const EMPTY_BYTES = new Uint8Array(0);

/**
 * Growable byte buffer used for network messages and command streams.
 * @see WinQuake/common.h sizebuf_t
 */
export class SizeBuf implements SizeBufLike {
  /** If false, overflow raises `onHostError`/`hostError`/`sysError` instead of clearing. */
  allowoverflow = false;
  /** Set to true when an overflow occurred with `allowoverflow` enabled. */
  overflowed = false;
  /** Backing byte storage. */
  data: Uint8Array = EMPTY_BYTES;
  /** Logical maximum capacity in bytes. */
  maxsize = 0;
  /** Current number of bytes written. */
  cursize = 0;
  readonly #onHostError: ((msg: string) => never) | null;

  /** Creates a `SizeBuf`, optionally pre-allocating storage or supplying an isolated overflow handler. */
  constructor(options?: SizeBufOptions) {
    this.#onHostError = options?.onHostError ?? null;
    if (options?.allowoverflow === true) {
      this.allowoverflow = true;
    }
    if (options?.size !== undefined) {
      this.alloc(options.size);
    }
  }

  /** Allocates `data` with at least 256 bytes and resets `cursize` to 0 (WinQuake `SZ_Alloc`). */
  alloc(size: number): void {
    szAlloc(this, size);
  }

  /** Resets `cursize` to 0 (WinQuake `SZ_Clear`). */
  clear(): void {
    szClear(this);
  }

  /**
   * Reserves `length` bytes at the end of the buffer and returns the starting
   * byte offset, invoking `onHostError` (or the global hook / `sysError`) on
   * overflow without `allowoverflow` (WinQuake `SZ_GetSpace`).
   */
  getSpace(length: number): number {
    if (length >= 0) {
      const next = this.cursize + length;
      if (next <= this.maxsize && next <= this.data.byteLength) {
        const offset = this.cursize;
        this.cursize = next;
        return offset;
      }
    }
    return getSpaceWithHandler(this, length, this.#onHostError);
  }

  /** Appends `length` bytes (defaulting to `data.length`) from `data` to the buffer (WinQuake `SZ_Write`). */
  write(data: string | ArrayLike<number>, length: number = data.length): void {
    szWrite(this, data, length);
  }

  /** Appends a NUL-terminated string, overwriting a trailing NUL if present (WinQuake `SZ_Print`). */
  print(data: string): void {
    szPrint(this, data);
  }
}

/**
 * Allocates `buf.data` with at least 256 bytes and resets `cursize` to 0.
 * @see WinQuake/common.c SZ_Alloc
 */
export function szAlloc(buf: SizeBufLike, startsize: number): void {
  if (startsize < 256) {
    startsize = 256;
  }
  buf.data = new Uint8Array(startsize);
  buf.maxsize = startsize;
  buf.cursize = 0;
}

/**
 * Resets `buf.cursize` to 0 (WinQuake `SZ_Clear`).
 * @see WinQuake/common.c SZ_Clear
 */
export function szClear(buf: SizeBufLike): void {
  buf.cursize = 0;
}

/**
 * Reserves `length` bytes at the end of `buf` and returns the starting byte
 * offset, raising on negative length or overflow without `allowoverflow`.
 * @see WinQuake/common.c SZ_GetSpace
 */
export function szGetSpace(buf: SizeBufLike, length: number): number {
  if (length >= 0) {
    const next = buf.cursize + length;
    if (next <= buf.maxsize && next <= buf.data.byteLength) {
      const offset = buf.cursize;
      buf.cursize = next;
      return offset;
    }
  }
  if (buf instanceof SizeBuf) {
    return buf.getSpace(length);
  }
  return getSpaceWithHandler(buf, length, null);
}

/**
 * Appends `length` bytes from `data` (a string, `Uint8Array`, or array-like) to `buf`.
 * @see WinQuake/common.c SZ_Write
 */
export function szWrite(
  buf: SizeBufLike,
  data: string | ArrayLike<number>,
  length: number,
): void {
  const offset = szGetSpace(buf, length);
  if (typeof data === "string") {
    for (let i = 0; i < length; i++) {
      buf.data[offset + i] = data.charCodeAt(i);
    }
  } else if (data instanceof Uint8Array) {
    if (length === data.byteLength) {
      buf.data.set(data, offset);
    } else {
      for (let i = 0; i < length; i++) {
        buf.data[offset + i] = data[i];
      }
    }
  } else {
    for (let i = 0; i < length; i++) {
      buf.data[offset + i] = data[i];
    }
  }
}

/**
 * Appends a NUL-terminated string to `buf`, overwriting a trailing NUL if present.
 * @see WinQuake/common.c SZ_Print
 */
export function szPrint(buf: SizeBufLike, data: string): void {
  const len = data.length + 1;
  if (buf.cursize > 0 && buf.data[buf.cursize - 1] === 0) {
    buf.cursize--;
  }
  const offset = szGetSpace(buf, len);
  for (let i = 0; i < data.length; i++) {
    buf.data[offset + i] = data.charCodeAt(i);
  }
  buf.data[offset + data.length] = 0;
}
