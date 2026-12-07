/**
 * Core Quake buffer and utility primitives: `sizebuf_t`, intrusive doubly-linked
 * `link_t`, `Q_atoi`/`Q_atof`, byte-order helpers, path helpers, 2021 rerelease
 * word wrapping, and the `COM_Parse` / `ComParser` tokenizer.
 *
 * Origin: WinQuake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { Sys_ConPrintf, Sys_Error } from "../platform/sys.ts";
import type { SizeBufLike } from "../platform/net_framing.ts";
import { HostError } from "./host_error.ts";
import {
  createParseState,
  parse_state,
  type parse_state_t,
} from "./parse_state.ts";

export type { parse_state_t, SizeBufLike };

// common.h types

/** Growable byte buffer used for network messages and command streams (WinQuake `sizebuf_t`). */
export class sizebuf_t implements SizeBufLike {
  /** If false, overflow raises `Host_Error`/`Sys_Error` instead of clearing. */
  allowoverflow = false;
  /** Set to true when an overflow occurred with `allowoverflow` enabled. */
  overflowed = false;
  /** Backing byte storage. */
  data: Uint8Array = new Uint8Array(0);
  /** Logical maximum capacity in bytes. */
  maxsize = 0;
  /** Current number of bytes written. */
  cursize = 0;
}

/** Intrusive circular doubly-linked list node (WinQuake `link_t`). */
export class link_t {
  /** Previous node in the circular list. */
  prev: link_t;
  /** Next node in the circular list. */
  next: link_t;

  /** Creates a self-linked empty node. */
  constructor() {
    this.prev = this;
    this.next = this;
  }
}

// Linked list operations

/** Resets a `link_t` node so it points only to itself. */
export function ClearLink(l: link_t): void {
  l.prev = l.next = l;
}

/** Unlinks `l` from its circular doubly-linked list. */
export function RemoveLink(l: link_t): void {
  l.next.prev = l.prev;
  l.prev.next = l.next;
}

/** Inserts `l` immediately before `before` in a circular doubly-linked list. */
export function InsertLinkBefore(l: link_t, before: link_t): void {
  l.next = before;
  l.prev = before.prev;
  l.prev.next = l;
  l.next.prev = l;
}

/** Inserts `l` immediately after `after` in a circular doubly-linked list. */
export function InsertLinkAfter(l: link_t, after: link_t): void {
  l.next = after.next;
  l.prev = after;
  l.prev.next = l;
  l.next.prev = l;
}

/** Returns true if character code `c` is ASCII whitespace (`' '` or `0x09..0x0D`). */
export function q_isspace(c: number): boolean {
  return c === 0x20 || (c >= 0x09 && c <= 0x0D);
}

// Q_ato* functions - parse numbers same way as Quake

function Q_SkipSpace(str: string): number {
  let pos = 0;
  while (pos < str.length) {
    const c = str.charCodeAt(pos);
    if (c !== 32 && (c < 9 || c > 13)) {
      break;
    }
    pos++;
  }

  return pos;
}

/**
 * Parses an integer using Quake's `Q_atoi` rules: leading whitespace, optional
 * leading `-`, `0x`/`0X` hex, single-quoted character literal (`'A'`), or
 * base-10 digits.
 */
export function Q_atoi(str: string): number {
  let pos = Q_SkipSpace(str);
  let sign = 1;
  let val = 0;

  if (pos < str.length && str.charCodeAt(pos) === 0x2D) { // '-'
    sign = -1;
    pos++;
  }

  // check for hex
  if (
    pos + 1 < str.length &&
    str.charCodeAt(pos) === 0x30 && // '0'
    (str.charCodeAt(pos + 1) === 0x78 || str.charCodeAt(pos + 1) === 0x58) // 'x' / 'X'
  ) {
    pos += 2;
    while (pos < str.length) {
      const c = str.charCodeAt(pos++);
      if (c >= 0x30 && c <= 0x39) {
        val = (val << 4) + c - 48;
      } else if (c >= 0x61 && c <= 0x66) {
        val = (val << 4) + c - 87;
      } else if (c >= 0x41 && c <= 0x46) {
        val = (val << 4) + c - 55;
      } else {
        return val * sign;
      }
    }

    return val * sign;
  }

  // check for character
  if (pos < str.length && str.charCodeAt(pos) === 0x27) { // '\''
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  while (pos < str.length) {
    const c = str.charCodeAt(pos++);
    if (c < 0x30 || c > 0x39) {
      return val * sign;
    }
    val = val * 10 + c - 48;
  }

  return val * sign;
}

/**
 * Parses a floating-point number using Quake's `Q_atof` rules: leading
 * whitespace, optional leading `-`, `0x`/`0X` hex, single-quoted character
 * literal (`'A'`), or decimal digits with optional `.`.
 */
export function Q_atof(str: string): number {
  let pos = Q_SkipSpace(str);
  let sign = 1;
  let val = 0;

  if (pos < str.length && str.charCodeAt(pos) === 0x2D) { // '-'
    sign = -1;
    pos++;
  }

  // check for hex
  if (
    pos + 1 < str.length &&
    str.charCodeAt(pos) === 0x30 && // '0'
    (str.charCodeAt(pos + 1) === 0x78 || str.charCodeAt(pos + 1) === 0x58) // 'x' / 'X'
  ) {
    pos += 2;
    while (pos < str.length) {
      const c = str.charCodeAt(pos++);
      if (c >= 0x30 && c <= 0x39) {
        val = (val * 16) + c - 48;
      } else if (c >= 0x61 && c <= 0x66) {
        val = (val * 16) + c - 87;
      } else if (c >= 0x41 && c <= 0x46) {
        val = (val * 16) + c - 55;
      } else {
        return val * sign;
      }
    }

    return val * sign;
  }

  // check for character
  if (pos < str.length && str.charCodeAt(pos) === 0x27) { // '\''
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  let decimal = -1;
  let total = 0;
  while (pos < str.length) {
    const c = str.charCodeAt(pos++);
    if (c === 0x2E) { // '.'
      decimal = total;
      continue;
    }

    if (c < 0x30 || c > 0x39) {
      break;
    }
    val = val * 10 + c - 48;
    total++;
  }

  if (decimal === -1) {
    return val * sign;
  }
  while (total > decimal) {
    val /= 10;
    total--;
  }

  return val * sign;
}

// Byte order functions

/** Identity helper retained for C-parity little-endian 16-bit conversions. */
export function LittleShort(l: number): number {
  return l;
}

/** Identity helper retained for C-parity little-endian 32-bit conversions. */
export function LittleLong(l: number): number {
  return l;
}

/** Identity helper retained for C-parity little-endian float conversions. */
export function LittleFloat(l: number): number {
  return l;
}

// sizebuf operations

/** Allocates `buf.data` with at least 256 bytes and resets `cursize` to 0. */
export function SZ_Alloc(buf: SizeBufLike, startsize: number): void {
  if (startsize < 256) {
    startsize = 256;
  }
  buf.data = new Uint8Array(startsize);
  buf.maxsize = startsize;
  buf.cursize = 0;
}

/** Resets `buf.cursize` to 0 (WinQuake `SZ_Free`). */
export function SZ_Free(buf: SizeBufLike): void {
  buf.cursize = 0;
}

/** Resets `buf.cursize` to 0 (WinQuake `SZ_Clear`). */
export function SZ_Clear(buf: SizeBufLike): void {
  buf.cursize = 0;
}

// Host_Error lives in host.ts, which installs it via COM_SetHostError.
const szHooks: { hostError: ((msg: string) => never) | null } = {
  hostError: null,
};

/** Registers or clears the `Host_Error` callback invoked by `COM_HostError` and `SZ_GetSpace`. */
export function COM_SetHostError(fn: ((msg: string) => never) | null): void {
  szHooks.hostError = fn;
}

/**
 * Raises a non-fatal `Host_Error` via the registered hook, or throws a
 * `HostError` if `host.ts` has not been loaded (unit tests).
 */
export function COM_HostError(msg: string): never {
  if (szHooks.hostError !== null) {
    szHooks.hostError(msg);
  }
  throw new HostError("Host_Error: " + msg);
}

/**
 * Reserves `length` bytes at the end of `buf` and returns the starting byte
 * offset, raising on negative length or overflow without `allowoverflow`.
 */
export function SZ_GetSpace(buf: SizeBufLike, length: number): number {
  if (length < 0) {
    Sys_Error("SZ_GetSpace: negative length " + length);
  }

  const dataLen = buf.data.byteLength;
  const limit = buf.maxsize < dataLen ? buf.maxsize : dataLen;
  if (buf.cursize + length > limit) {
    if (buf.allowoverflow === false) {
      if (szHooks.hostError !== null) {
        szHooks.hostError("SZ_GetSpace: overflow without allowoverflow set");
      }
      Sys_Error("SZ_GetSpace: overflow without allowoverflow set");
    }

    if (length > limit) {
      Sys_Error("SZ_GetSpace: " + length + " is > full buffer size");
    }

    buf.overflowed = true;
    Sys_ConPrintf("SZ_GetSpace: overflow\n");
    SZ_Clear(buf);
  }

  const offset = buf.cursize;
  buf.cursize += length;

  return offset;
}

/** Appends `length` bytes from `data` (a string, `Uint8Array`, or array-like) to `buf`. */
export function SZ_Write(
  buf: SizeBufLike,
  data: string | ArrayLike<number>,
  length: number,
): void {
  const offset = SZ_GetSpace(buf, length);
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

/** Appends a NUL-terminated string to `buf`, overwriting a trailing NUL if present. */
export function SZ_Print(buf: SizeBufLike, data: string): void {
  const len = data.length + 1;

  if (buf.cursize > 0 && buf.data[buf.cursize - 1] !== 0) {
    const offset = SZ_GetSpace(buf, len);
    for (let i = 0; i < data.length; i++) {
      buf.data[offset + i] = data.charCodeAt(i);
    }
    buf.data[offset + data.length] = 0;
  } else {
    if (buf.cursize > 0) buf.cursize--;
    const offset = SZ_GetSpace(buf, len);
    for (let i = 0; i < data.length; i++) {
      buf.data[offset + i] = data.charCodeAt(i);
    }
    buf.data[offset + data.length] = 0;
  }
}

// Path/string utility functions

/** Returns the filename component of `pathname` after the final `/`. */
export function COM_SkipPath(pathname: string): string {
  let last = 0;
  for (let i = 0; i < pathname.length; i++) {
    if (pathname.charAt(i) === "/") {
      last = i + 1;
    }
  }

  return pathname.substring(last);
}

/** Returns `path` with its final `.ext` suffix removed, or `path` unchanged if none. */
export function COM_StripExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return path;
  return path.substring(0, dot);
}

/** Returns the extension after the final `.` in `path`, or `""` if none. */
export function COM_FileExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return "";
  return path.substring(dot + 1);
}

/** Returns the base filename of `path` without directory prefix or final extension. */
export function COM_FileBase(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  const start = slash >= 0 ? slash + 1 : 0;
  const end = dot > start ? dot : path.length;
  return path.substring(start, end);
}

/** Appends `extension` to `path` unless the filename component already contains a `.`. */
export function COM_DefaultExtension(path: string, extension: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash) return path;
  return path + extension;
}

// WORD WRAP (2021 rerelease, ported from Ironwail Quake/common.c)

/** Scratch result reused by `advanceLineWrapped` to avoid per-line allocations. */
const lineWrapStep = { len: 0, next: 0 };

/** Returns the length of the non-whitespace word starting at `text[start]`. */
export function COM_WordLength(text: string, start: number): number {
  let i = start;
  while (i < text.length && q_isspace(text.charCodeAt(i)) === false) {
    i++;
  }
  return i - start;
}

function advanceLineWrapped(
  text: string,
  start: number,
  maxchars: number,
): { len: number; next: number } {
  let i = 0;
  while (i < maxchars && start + i < text.length) {
    const c = text.charCodeAt(start + i);
    if (c === 0x0A) {
      lineWrapStep.len = i;
      lineWrapStep.next = start + i + 1;
      return lineWrapStep;
    }

    if (
      q_isspace(c) === false &&
      (i === 0 || q_isspace(text.charCodeAt(start + i - 1)))
    ) {
      const len = COM_WordLength(text, start + i);
      if (len > maxchars) {
        lineWrapStep.len = maxchars;
        lineWrapStep.next = start + maxchars;
        return lineWrapStep;
      }
      if (i + len > maxchars) {
        lineWrapStep.len = i;
        lineWrapStep.next = start + i;
        return lineWrapStep;
      }
      i += len;
    } else {
      i++;
    }
  }

  const next = start + i +
    (start + i < text.length && q_isspace(text.charCodeAt(start + i)) ? 1 : 0);

  lineWrapStep.len = i;
  lineWrapStep.next = next;
  return lineWrapStep;
}

/**
 * Advances `text` from `start` by as many characters as fit within `maxchars`,
 * avoiding splitting words when possible.
 */
export function COM_AdvanceLineWrapped(
  text: string,
  start: number,
  maxchars: number,
): number {
  return advanceLineWrapped(text, start, maxchars).len;
}

/**
 * Returns `src` word-wrapped at `maxcols`, preserving existing linefeeds, cut
 * to `dstsize - 1` characters as the C buffer is.
 */
export function COM_WordWrap(
  src: string,
  dstsize: number,
  maxcols: number,
): string {
  if (maxcols <= 0) {
    return src.substring(0, Math.max(0, dstsize - 1));
  }

  if (dstsize <= 0) {
    return "";
  }
  dstsize--;

  let dst = "";
  let pos = 0;
  while (pos < src.length) {
    const start = pos;
    const step = advanceLineWrapped(src, pos, maxcols);
    pos = step.next;
    const remaining = dstsize - dst.length;
    const len = Math.min(step.len, remaining);
    dst += src.substring(start, start + len);
    if (dst.length + 1 < dstsize && pos < src.length) {
      dst += "\n";
    }
  }

  return dst;
}

// COM_Parse: shared tokenizer and cursor-based ComParser. When called without
// an explicit state, COM_Parse writes parse_state.com_token (parse_state.ts).

function scanComToken(
  data: string,
  start: number,
  state: parse_state_t,
): number {
  let pos = start;
  state.com_token = "";

  const len = data.length;
  let c = "";

  while (true) {
    while (true) {
      if (pos >= len) {
        return -1;
      }
      if (data.charCodeAt(pos) > 32) break;
      pos++;
    }

    c = data.charAt(pos);

    if (c === "/" && data.charAt(pos + 1) === "/") {
      while (pos < len && data.charAt(pos) !== "\n") {
        pos++;
      }
      continue;
    }

    if (c === "/" && data.charAt(pos + 1) === "*") {
      pos += 2;
      while (
        pos < len && !(data.charAt(pos) === "*" && data.charAt(pos + 1) === "/")
      ) {
        pos++;
      }
      if (pos < len) {
        pos += 2;
      }
      continue;
    }

    break;
  }

  if (c === '"') {
    pos++;
    const tokenStart = pos;
    while (pos < len) {
      if (data.charAt(pos) === '"') {
        state.com_token = data.substring(tokenStart, pos);
        return pos + 1;
      }
      pos++;
    }

    state.com_token = data.substring(tokenStart, pos);
    return pos;
  }

  if (
    c === "{" || c === "}" || c === ")" || c === "(" || c === "'" || c === ":"
  ) {
    state.com_token = c;
    return pos + 1;
  }

  const tokenStart = pos;
  while (pos < len) {
    c = data.charAt(pos);
    if (c === "{" || c === "}" || c === ")" || c === "(" || c === "'") {
      break;
    }
    if (c.charCodeAt(0) <= 32) {
      break;
    }
    pos++;
  }

  state.com_token = data.substring(tokenStart, pos);
  return pos;
}

/**
 * Cursor-based Quake token parser (`common.c` `COM_Parse` rules). Instantiable
 * for isolated parsing without touching ambient `parse_state.com_token` or
 * slicing the input string on every token.
 */
export class ComParser {
  /** Input string being tokenized. */
  readonly text: string;
  /** Current character offset into `text`. */
  pos = 0;
  readonly #state: parse_state_t = createParseState();

  /** Creates a new parser positioned at the start of `text`. */
  constructor(text: string) {
    this.text = text;
  }

  /** Most recently scanned token, or `""` before the first token or at EOF. */
  get token(): string {
    return this.#state.com_token;
  }

  /** Advances to the next token, returning `false` (and clearing `token`) at EOF. */
  next(): boolean {
    const nextPos = scanComToken(this.text, this.pos, this.#state);
    if (nextPos === -1) {
      this.pos = this.text.length;
      return false;
    }
    this.pos = nextPos;
    return true;
  }
}

/**
 * Parses one token out of `data` into `state.com_token` (defaulting to ambient
 * `parse_state`) and returns the remaining unparsed tail, or `null` at EOF.
 */
export function COM_Parse(
  data: string | null | undefined,
  state: parse_state_t = parse_state,
): string | null {
  state.com_token = "";

  if (data === null || data === undefined) {
    return null;
  }

  const nextPos = scanComToken(data, 0, state);
  return nextPos === -1 ? null : data.substring(nextPos);
}
