// Origin: WinQuake/common.c; Ironwail Quake/common.c
// sizebuf, linked lists, number parsing,
// path utilities, word wrap, and COM_Parse (split from common.ts, step 12).

import { Sys_ConPrintf, Sys_Error } from "../platform/sys.ts";
import type { SizeBufLike } from "../platform/net_framing.ts";
import { HostError } from "./host_error.ts";
import { parse_state, type parse_state_t } from "./parse_state.ts";

// common.h types

export class sizebuf_t implements SizeBufLike {
  allowoverflow = false; // if false, do a Sys_Error
  overflowed = false; // set to true if the buffer size failed
  data: Uint8Array = new Uint8Array(0);
  maxsize = 0;
  cursize = 0;
}

export class link_t {
  prev: link_t;
  next: link_t;

  constructor() {
    this.prev = this;
    this.next = this;
  }
}

// Linked list operations

export function ClearLink(l: link_t): void {
  l.prev = l.next = l;
}

export function RemoveLink(l: link_t): void {
  l.next.prev = l.prev;
  l.prev.next = l.next;
}

export function InsertLinkBefore(l: link_t, before: link_t): void {
  l.next = before;
  l.prev = before.prev;
  l.prev.next = l;
  l.next.prev = l;
}

export function InsertLinkAfter(l: link_t, after: link_t): void {
  l.next = after.next;
  l.prev = after;
  l.prev.next = l;
  l.next.prev = l;
}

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

export function Q_atoi(str: string): number {
  let pos = Q_SkipSpace(str);
  let sign = 1;
  let val = 0;

  if (str.charAt(pos) === "-") {
    sign = -1;
    pos++;
  }

  // check for hex
  if (
    str.charAt(pos) === "0" &&
    (str.charAt(pos + 1) === "x" || str.charAt(pos + 1) === "X")
  ) {
    pos += 2;
    while (pos < str.length) {
      const c = str.charAt(pos);
      pos++;
      if (c >= "0" && c <= "9") {
        val = (val << 4) + c.charCodeAt(0) - 48;
      } else if (c >= "a" && c <= "f") {
        val = (val << 4) + c.charCodeAt(0) - 87;
      } else if (c >= "A" && c <= "F") {
        val = (val << 4) + c.charCodeAt(0) - 55;
      } else {
        return val * sign;
      }
    }

    return val * sign;
  }

  // check for character
  if (str.charAt(pos) === "'") {
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  while (pos < str.length) {
    const c = str.charAt(pos);
    pos++;
    if (c < "0" || c > "9") {
      return val * sign;
    }
    val = val * 10 + c.charCodeAt(0) - 48;
  }

  return val * sign;
}

export function Q_atof(str: string): number {
  let pos = Q_SkipSpace(str);
  let sign = 1;
  let val = 0;

  if (str.charAt(pos) === "-") {
    sign = -1;
    pos++;
  }

  // check for hex
  if (
    str.charAt(pos) === "0" &&
    (str.charAt(pos + 1) === "x" || str.charAt(pos + 1) === "X")
  ) {
    pos += 2;
    while (pos < str.length) {
      const c = str.charAt(pos);
      pos++;
      if (c >= "0" && c <= "9") {
        val = (val * 16) + c.charCodeAt(0) - 48;
      } else if (c >= "a" && c <= "f") {
        val = (val * 16) + c.charCodeAt(0) - 87;
      } else if (c >= "A" && c <= "F") {
        val = (val * 16) + c.charCodeAt(0) - 55;
      } else {
        return val * sign;
      }
    }

    return val * sign;
  }

  // check for character
  if (str.charAt(pos) === "'") {
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  let decimal = -1;
  let total = 0;
  while (pos < str.length) {
    const c = str.charAt(pos);
    pos++;
    if (c === ".") {
      decimal = total;
      continue;
    }

    if (c < "0" || c > "9") {
      break;
    }
    val = val * 10 + c.charCodeAt(0) - 48;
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

export function LittleShort(l: number): number {
  return l;
}
export function LittleLong(l: number): number {
  return l;
}
export function LittleFloat(l: number): number {
  return l;
}

// sizebuf operations

export function SZ_Alloc(buf: SizeBufLike, startsize: number): void {
  if (startsize < 256) {
    startsize = 256;
  }
  buf.data = new Uint8Array(startsize);
  buf.maxsize = startsize;
  buf.cursize = 0;
}

export function SZ_Free(buf: SizeBufLike): void {
  buf.cursize = 0;
}

export function SZ_Clear(buf: SizeBufLike): void {
  buf.cursize = 0;
}

// Host_Error lives in host.ts, which installs it via COM_SetHostError.
const szHooks: { hostError: ((msg: string) => never) | null } = {
  hostError: null,
};

export function COM_SetHostError(fn: ((msg: string) => never) | null): void {
  szHooks.hostError = fn;
}

/**
 * Raises a non-fatal Host_Error via the registered hook, or throws a
 * HostError if host.ts has not been loaded (unit tests).
 */
export function COM_HostError(msg: string): never {
  if (szHooks.hostError !== null) {
    szHooks.hostError(msg);
  }
  throw new HostError("Host_Error: " + msg);
}

export function SZ_GetSpace(buf: SizeBufLike, length: number): number {
  if (length < 0) {
    Sys_Error("SZ_GetSpace: negative length " + length);
  }

  const dataLen = buf.data.byteLength;
  const limit = buf.maxsize < dataLen ? buf.maxsize : dataLen;
  if (buf.cursize + length > limit) {
    if (!buf.allowoverflow) {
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
  } else {
    for (let i = 0; i < length; i++) {
      buf.data[offset + i] = data[i];
    }
  }
}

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

export function COM_SkipPath(pathname: string): string {
  let last = 0;
  for (let i = 0; i < pathname.length; i++) {
    if (pathname.charAt(i) === "/") {
      last = i + 1;
    }
  }

  return pathname.substring(last);
}

export function COM_StripExtension(_in: string): string {
  const dot = _in.lastIndexOf(".");
  if (dot === -1) return _in;
  return _in.substring(0, dot);
}

export function COM_FileExtension(_in: string): string {
  const dot = _in.lastIndexOf(".");
  if (dot === -1) return "";
  return _in.substring(dot + 1);
}

export function COM_FileBase(_in: string): string {
  const slash = _in.lastIndexOf("/");
  const dot = _in.lastIndexOf(".");
  const start = slash >= 0 ? slash + 1 : 0;
  const end = dot > start ? dot : _in.length;
  return _in.substring(start, end);
}

export function COM_DefaultExtension(path: string, extension: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > slash) return path;
  return path + extension;
}

// WORD WRAP (2021 rerelease, ported from Ironwail Quake/common.c)

/** Length of the word that starts at text[start] */
export function COM_WordLength(text: string, start: number): number {
  let i = start;
  while (i < text.length && !q_isspace(text.charCodeAt(i))) {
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
      return { len: i, next: start + i + 1 };
    }

    if (
      !q_isspace(c) && (i === 0 || q_isspace(text.charCodeAt(start + i - 1)))
    ) {
      const len = COM_WordLength(text, start + i);
      if (len > maxchars) {
        return { len: maxchars, next: start + maxchars };
      }
      if (i + len > maxchars) {
        return { len: i, next: start + i };
      }
      i += len;
    } else {
      i++;
    }
  }

  const next = start + i +
    (start + i < text.length && q_isspace(text.charCodeAt(start + i)) ? 1 : 0);

  return { len: i, next };
}

/**
 * Advances text by as much as possible until the maxchars limit is hit,
 * avoiding splitting words if possible.
 */
export function COM_AdvanceLineWrapped(
  text: string,
  start: number,
  maxchars: number,
): number {
  return advanceLineWrapped(text, start, maxchars).len;
}

/**
 * Returns src word-wrapped at maxcols, preserving existing linefeeds, cut to
 * dstsize - 1 characters as the C's buffer is.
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
 * Cursor-based Quake token parser (common.c COM_Parse rules). Instantiable for
 * isolated parsing without touching ambient `parse_state.com_token` or slicing
 * the input string on every token.
 */
export class ComParser {
  readonly text: string;
  pos = 0;
  readonly #state: parse_state_t = { com_token: "" };

  constructor(text: string) {
    this.text = text;
  }

  get token(): string {
    return this.#state.com_token;
  }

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
