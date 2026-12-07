/**
 * Instantiable wire-format message containers (`MsgReader`, `MsgWriter`) and
 * zero-allocation `MSG_Write*` primitives backing the C-named `MSG_*` facade
 * (`src/core/common/msg.ts`).
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { SZ_GetSpace } from "./sizebuf.ts";
import type { SizeBufLike } from "../../platform/net_framing.ts";
import {
  createMsgState,
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  type msg_anglemode_t,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  type msg_coordmode_t,
  type msg_state_t,
} from "./msg_state.ts";

export type { msg_anglemode_t, msg_coordmode_t, msg_state_t, SizeBufLike };

// Cached scratch buffers to avoid per-call allocations (Golden Rule #4)
const floatWriteBuf = new ArrayBuffer(4);
const floatWriteView = new DataView(floatWriteBuf);
const floatWriteBytes = new Uint8Array(floatWriteBuf);
const floatReadBuf = new ArrayBuffer(4);
const floatReadView = new DataView(floatReadBuf);
const floatReadBytes = new Uint8Array(floatReadBuf);

const MSG_STRING_MAX = 2047;
const MSG_STRING_CHUNK = 512;
const readStringCodes = new Uint16Array(MSG_STRING_CHUNK);

function flushStringChunk(chunkLen: number): string {
  return Reflect.apply(
    String.fromCharCode,
    null,
    readStringCodes.subarray(0, chunkLen),
  );
}

/** Writes a signed 8-bit integer to `sb`. */
export function MSG_WriteChar(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[SZ_GetSpace(sb, 1)] = c & 0xff;
}

/** Writes an unsigned 8-bit integer to `sb`. */
export function MSG_WriteByte(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[SZ_GetSpace(sb, 1)] = c & 0xff;
}

/** Writes a little-endian 16-bit integer to `sb`. */
export function MSG_WriteShort(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 2;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    data[offset + 1] = (c >> 8) & 0xff;
    return;
  }
  const slowOffset = SZ_GetSpace(sb, 2);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
}

/** Writes a little-endian 32-bit integer to `sb`. */
export function MSG_WriteLong(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 4;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    data[offset + 1] = (c >> 8) & 0xff;
    data[offset + 2] = (c >> 16) & 0xff;
    data[offset + 3] = (c >> 24) & 0xff;
    return;
  }
  const slowOffset = SZ_GetSpace(sb, 4);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
  slowData[slowOffset + 2] = (c >> 16) & 0xff;
  slowData[slowOffset + 3] = (c >> 24) & 0xff;
}

/** Writes a little-endian IEEE 754 32-bit float to `sb`. */
export function MSG_WriteFloat(sb: SizeBufLike, f: number): void {
  floatWriteView.setFloat32(0, f, true); // little-endian
  const offset = SZ_GetSpace(sb, 4);
  const data = sb.data;
  data[offset] = floatWriteBytes[0];
  data[offset + 1] = floatWriteBytes[1];
  data[offset + 2] = floatWriteBytes[2];
  data[offset + 3] = floatWriteBytes[3];
}

/** Writes a NUL-terminated byte string to `sb` (`null`/`undefined` writes `"\0"`). */
export function MSG_WriteString(
  sb: SizeBufLike,
  s: string | null | undefined,
): void {
  if (s === null || s === undefined || s.length === 0) {
    const offset = SZ_GetSpace(sb, 1);
    sb.data[offset] = 0;
    return;
  }

  const len = s.length;
  const offset = SZ_GetSpace(sb, len + 1);
  const data = sb.data;
  for (let i = 0; i < len; i++) {
    data[offset + i] = s.charCodeAt(i);
  }
  data[offset + len] = 0;
}

/** Writes an Icaro 32-bit fixed-point coordinate in 1/8 units (`Q_rint` rounded). */
export function MSG_WriteCoord(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteLong(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/** Writes a NetQuake 16-bit 13.3 fixed-point coordinate (`Q_rint` rounded). */
export function MSG_WriteCoord16(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteShort(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/** Writes an 8-bit angle (256 steps per 360 degrees, `Q_rint` rounded). */
export function MSG_WriteAngle(sb: SizeBufLike, f: number): void {
  const x = f * 256 / 360;
  MSG_WriteByte(sb, ((x > 0 ? x + 0.5 : x - 0.5) | 0) & 255);
}

/** Writes a 16-bit angle (65536 steps per 360 degrees). */
export function MSG_WriteAngle16(sb: SizeBufLike, f: number): void {
  MSG_WriteShort(sb, ((f * 65536 / 360) | 0) & 65535);
}

/** Construction options for `MsgWriter`. */
export interface MsgWriterOptions {
  /** Coordinate encoding used by `writeCoord` (defaults to `MSG_COORD_INT32_8`). */
  coordMode?: msg_coordmode_t;
  /** Angle encoding used by `writeAngle` (defaults to `MSG_ANGLE_8`). */
  angleMode?: msg_anglemode_t;
}

/**
 * Stateful wire-format writer bound to a `SizeBufLike` buffer and protocol
 * coordinate/angle encoding modes. Delegates to zero-allocation `MSG_Write*`
 * primitives.
 */
export class MsgWriter {
  /** Target buffer written to by this writer. */
  readonly buf: SizeBufLike;
  /** Active coordinate encoding mode for `writeCoord`. */
  coordMode: msg_coordmode_t;
  /** Active angle encoding mode for `writeAngle`. */
  angleMode: msg_anglemode_t;

  /** Creates a `MsgWriter` writing into `buf` with optional protocol encoding modes. */
  constructor(buf: SizeBufLike, options?: MsgWriterOptions) {
    this.buf = buf;
    this.coordMode = options?.coordMode ?? MSG_COORD_INT32_8;
    this.angleMode = options?.angleMode ?? MSG_ANGLE_8;
  }

  /** Writes a signed 8-bit integer to `buf`. */
  writeChar(c: number): void {
    MSG_WriteChar(this.buf, c);
  }

  /** Writes an unsigned 8-bit integer to `buf`. */
  writeByte(c: number): void {
    MSG_WriteByte(this.buf, c);
  }

  /** Writes a little-endian 16-bit integer to `buf`. */
  writeShort(c: number): void {
    MSG_WriteShort(this.buf, c);
  }

  /** Writes a little-endian 32-bit integer to `buf`. */
  writeLong(c: number): void {
    MSG_WriteLong(this.buf, c);
  }

  /** Writes a little-endian IEEE 754 32-bit float to `buf`. */
  writeFloat(f: number): void {
    MSG_WriteFloat(this.buf, f);
  }

  /** Writes a NUL-terminated byte string to `buf` (`null`/`undefined` writes `"\0"`). */
  writeString(s: string | null | undefined): void {
    MSG_WriteString(this.buf, s);
  }

  /** Writes a coordinate encoded according to `coordMode`. */
  writeCoord(f: number): void {
    const mode = this.coordMode;
    switch (mode) {
      case MSG_COORD_16:
        MSG_WriteCoord16(this.buf, f);
        return;
      case MSG_COORD_INT32_8:
        MSG_WriteCoord(this.buf, f);
        return;
      case MSG_COORD_24: {
        let whole = Math.floor(f);
        let frac = Math.round((f - whole) * 255);
        if (frac >= 255) {
          whole += 1;
          frac = 0;
        }
        MSG_WriteShort(this.buf, whole);
        MSG_WriteByte(this.buf, frac);
        return;
      }
      case MSG_COORD_FLOAT:
        MSG_WriteFloat(this.buf, f);
        return;
      case MSG_COORD_INT32_16: {
        const x = f * 16;
        MSG_WriteLong(this.buf, (x > 0 ? x + 0.5 : x - 0.5) | 0);
        return;
      }
      default: {
        const _exhaustive: never = mode;
        void _exhaustive;
        MSG_WriteCoord16(this.buf, f);
      }
    }
  }

  /** Writes a NetQuake 16-bit 13.3 fixed-point coordinate (`Q_rint` rounded). */
  writeCoord16(f: number): void {
    MSG_WriteCoord16(this.buf, f);
  }

  /** Writes an IEEE 754 32-bit float coordinate (RMQ `PRFL_FLOATCOORD`). */
  writeCoord32f(f: number): void {
    MSG_WriteFloat(this.buf, f);
  }

  /** Writes an angle encoded according to `angleMode`. */
  writeAngle(f: number): void {
    const mode = this.angleMode;
    switch (mode) {
      case MSG_ANGLE_8:
        MSG_WriteAngle(this.buf, f);
        return;
      case MSG_ANGLE_16:
        MSG_WriteAngle16(this.buf, f);
        return;
      case MSG_ANGLE_FLOAT:
        MSG_WriteFloat(this.buf, f);
        return;
      default: {
        const _exhaustive: never = mode;
        void _exhaustive;
        MSG_WriteAngle(this.buf, f);
      }
    }
  }

  /** Writes a 16-bit angle (65536 steps per 360 degrees). */
  writeAngle16(f: number): void {
    MSG_WriteAngle16(this.buf, f);
  }
}

/** Construction options for `MsgReader`. */
export interface MsgReaderOptions {
  /** Initial coordinate encoding mode (defaults to `MSG_COORD_INT32_8`). */
  coordMode?: msg_coordmode_t;
  /** Initial angle encoding mode (defaults to `MSG_ANGLE_8`). */
  angleMode?: msg_anglemode_t;
}

function isMsgState(value: msg_state_t | SizeBufLike): value is msg_state_t {
  return "net_message" in value;
}

/**
 * Instantiable wire-format message reader backed by a `msg_state_t`.
 *
 * Reads and writes `state.msg_readcount` and `state.msg_badread` directly
 * (never shadowing them in private fields) so `FZ_BoundReads` property traps
 * on `msg_state` observe every read.
 */
export class MsgReader {
  /** Backing message-reading state (read cursor, badread flag, buffer, protocol modes). */
  readonly state: msg_state_t;

  /**
   * Creates a `MsgReader` backed by an existing `msg_state_t`, a fresh state
   * bound to a `SizeBufLike`, or a fresh default state.
   */
  constructor(source?: msg_state_t | SizeBufLike, options?: MsgReaderOptions) {
    if (source === undefined) {
      this.state = createMsgState();
    } else if (isMsgState(source)) {
      this.state = source;
    } else {
      this.state = createMsgState(source);
    }

    if (options?.coordMode !== undefined) {
      this.state.msg_coordmode = options.coordMode;
    }
    if (options?.angleMode !== undefined) {
      this.state.msg_anglemode = options.angleMode;
    }
  }

  /** Resets `state.msg_readcount` and clears `state.msg_badread` before reading a message. */
  beginReading(): void {
    this.state.msg_readcount = 0;
    this.state.msg_badread = false;
  }

  /** Resets the read cursor and badread flag, optionally rebinding `state.net_message`. */
  reset(netMessage?: SizeBufLike): void {
    if (netMessage !== undefined) {
      this.state.net_message = netMessage;
    }
    this.state.msg_readcount = 0;
    this.state.msg_badread = false;
  }

  /** Reads a signed 8-bit integer from `state.net_message`, or `-1` on EOF. */
  readChar(): number {
    const msg = this.state.net_message;
    const rc = this.state.msg_readcount;
    if (rc + 1 > msg.cursize) {
      this.state.msg_badread = true;
      return -1;
    }

    let c = msg.data[rc];
    if (c > 127) c -= 256;
    this.state.msg_readcount = rc + 1;

    return c;
  }

  /** Reads an unsigned 8-bit integer from `state.net_message`, or `-1` on EOF. */
  readByte(): number {
    const msg = this.state.net_message;
    const rc = this.state.msg_readcount;
    if (rc + 1 > msg.cursize) {
      this.state.msg_badread = true;
      return -1;
    }

    const c = msg.data[rc];
    this.state.msg_readcount = rc + 1;

    return c;
  }

  /** Reads a signed little-endian 16-bit integer from `state.net_message`, or `-1` on EOF. */
  readShort(): number {
    const msg = this.state.net_message;
    const rc = this.state.msg_readcount;
    if (rc + 2 > msg.cursize) {
      this.state.msg_badread = true;
      return -1;
    }

    const data = msg.data;
    let c = data[rc] + (data[rc + 1] << 8);

    if (c > 32767) c -= 65536;

    this.state.msg_readcount = rc + 2;

    return c;
  }

  /** Reads a signed little-endian 32-bit integer from `state.net_message`, or `-1` on EOF. */
  readLong(): number {
    const msg = this.state.net_message;
    const rc = this.state.msg_readcount;
    if (rc + 4 > msg.cursize) {
      this.state.msg_badread = true;
      return -1;
    }

    const data = msg.data;
    const c = data[rc] +
      (data[rc + 1] << 8) +
      (data[rc + 2] << 16) +
      (data[rc + 3] << 24);

    this.state.msg_readcount = rc + 4;

    return c;
  }

  /** Reads a little-endian IEEE 754 32-bit float from `state.net_message`, or `-1` on EOF. */
  readFloat(): number {
    const msg = this.state.net_message;
    const rc = this.state.msg_readcount;
    if (rc + 4 > msg.cursize) {
      this.state.msg_badread = true;
      return -1;
    }

    const data = msg.data;
    floatReadBytes[0] = data[rc];
    floatReadBytes[1] = data[rc + 1];
    floatReadBytes[2] = data[rc + 2];
    floatReadBytes[3] = data[rc + 3];
    this.state.msg_readcount = rc + 4;

    return floatReadView.getFloat32(0, true);
  }

  /**
   * Reads a NUL-terminated string of up to 2047 bytes from
   * `state.net_message`, stopping on `0x00`, `0xFF`, or EOF while preserving
   * WinQuake signed-char semantics (`0x80..0xFE` map to `0xFF80..0xFFFE`).
   */
  readString(): string {
    const msg = this.state.net_message;
    const data = msg.data;
    const cursize = msg.cursize;
    let rc = this.state.msg_readcount;
    let total = 0;
    let chunkLen = 0;
    let out = "";

    while (total < MSG_STRING_MAX) {
      if (rc + 1 > cursize) {
        this.state.msg_badread = true;
        break;
      }
      const b = data[rc++];
      if (b === 0 || b === 0xff) {
        break;
      }
      // WinQuake signed-char semantics: bytes 0x80..0xFE sign-extend to -128..-2,
      // whose ToUint16 values in String.fromCharCode are 0xFF80..0xFFFE.
      readStringCodes[chunkLen++] = b > 127 ? b + 0xff00 : b;
      total++;
      if (chunkLen === MSG_STRING_CHUNK) {
        out += flushStringChunk(chunkLen);
        chunkLen = 0;
      }
    }

    this.state.msg_readcount = rc;
    if (chunkLen === 0) return out;
    const tail = flushStringChunk(chunkLen);
    return out.length === 0 ? tail : out + tail;
  }

  /** Reads a NetQuake 16-bit 13.3 fixed-point coordinate (Ironwail `MSG_ReadCoord16`). */
  readCoord16(): number {
    return this.readShort() * (1.0 / 8);
  }

  /** Reads an IEEE 754 32-bit float coordinate (Ironwail `MSG_ReadCoord32f`). */
  readCoord32f(): number {
    return this.readFloat();
  }

  /** Reads a coordinate using `state.msg_coordmode`. */
  readCoord(): number {
    const mode = this.state.msg_coordmode;
    switch (mode) {
      case MSG_COORD_16:
        return this.readCoord16();
      case MSG_COORD_INT32_8:
        return this.readLong() * (1.0 / 8);
      case MSG_COORD_24:
        return this.readShort() + this.readByte() * (1.0 / 255);
      case MSG_COORD_FLOAT:
        return this.readCoord32f();
      case MSG_COORD_INT32_16:
        return this.readLong() * (1.0 / 16.0);
      default: {
        const _exhaustive: never = mode;
        void _exhaustive;
        return this.readCoord16();
      }
    }
  }

  /** Reads a 16-bit angle (65536 steps per 360 degrees). */
  readAngle16(): number {
    return this.readShort() * (360.0 / 65536);
  }

  /** Reads an angle using `state.msg_anglemode`. */
  readAngle(): number {
    const mode = this.state.msg_anglemode;
    switch (mode) {
      case MSG_ANGLE_8:
        return this.readChar() * (360.0 / 256);
      case MSG_ANGLE_16:
        return this.readAngle16();
      case MSG_ANGLE_FLOAT:
        return this.readFloat();
      default: {
        const _exhaustive: never = mode;
        void _exhaustive;
        return this.readChar() * (360.0 / 256);
      }
    }
  }
}
