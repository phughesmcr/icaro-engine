/**
 * WAD2 archive loader (`WadFile`) and legacy `W_*` facade for `gfx.wad` lumps
 * and `QPic` headers.
 *
 * Origin: WinQuake/wad.c; WinQuake/wad.h
 *
 * @module
 */

import { Sys_Error } from "../../platform/sys.ts";

/** Directory entry for a single lump inside a WAD2 archive (`lumpinfo_t`). */
export interface WadLumpInfo {
  /** Byte offset of the lump's payload from the start of the WAD file. */
  filepos: number;
  /** Stored byte length on disk (may differ from `size` if compressed). */
  disksize: number;
  /** Uncompressed byte length of the lump. */
  size: number;
  /** WAD lump type tag (see `WadLumpType`). */
  type: number;
  /** Compression method tag (see `WadCompression`). */
  compression: number;
  /** Cleaned lowercase lump name (at most 16 characters). */
  name: string;
}

/** Borrowed slice reference to a lump's raw bytes inside a loaded WAD buffer. */
export interface WadLumpView {
  /** Backing WAD2 byte buffer. */
  data: Uint8Array;
  /** Start byte offset of the lump within `data`. */
  offset: number;
  /** Uncompressed byte size of the lump. */
  size: number;
}

/** Decoded `qpic_t` header and pixel payload view. */
export interface QPic {
  /** Picture width in pixels. */
  width: number;
  /** Picture height in pixels. */
  height: number;
  /** Palette-indexed pixel bytes following the 8-byte header. */
  data: Uint8Array;
}

// Compression types

/** Uncompressed lump payload. */
export const CMP_NONE = 0 as const;

/** LZSS-compressed lump payload. */
export const CMP_LZSS = 1 as const;

/** WAD2 lump compression method codes. */
export type WadCompression = typeof CMP_NONE | typeof CMP_LZSS;

// Lump types

/** Empty / unspecified lump type. */
export const TYP_NONE = 0 as const;

/** Directory label lump type. */
export const TYP_LABEL = 1 as const;

/** Base offset (`64`) for grab-command lump types. */
export const TYP_LUMPY = 64 as const;

/** 256-colour RGB palette lump type. */
export const TYP_PALETTE = 64 as const;

/** Legacy Quake texture lump type. */
export const TYP_QTEX = 65 as const;

/** `qpic_t` 2D picture lump type. */
export const TYP_QPIC = 66 as const;

/** Sound lump type. */
export const TYP_SOUND = 67 as const;

/** Miptex texture lump type. */
export const TYP_MIPTEX = 68 as const;

/** WAD2 lump type codes. */
export type WadLumpType =
  | typeof TYP_NONE
  | typeof TYP_LABEL
  | typeof TYP_LUMPY
  | typeof TYP_PALETTE
  | typeof TYP_QTEX
  | typeof TYP_QPIC
  | typeof TYP_SOUND
  | typeof TYP_MIPTEX;

/** Size of the WAD2 file header in bytes (`identification`, `numlumps`, `infotableofs`). */
const WAD_HEADER_BYTES = 12;

/** Size of one `lumpinfo_t` directory record in bytes. */
const WAD_LUMPINFO_BYTES = 32;

/**
 * Lowercases a lump name and truncates at 16 characters or the first NUL byte,
 * matching WinQuake's `W_CleanupName` lookup normalization.
 */
export function W_CleanupName(inStr: string): string {
  let out = "";
  for (let i = 0; i < 16; i++) {
    if (i >= inStr.length) break;
    let c = inStr.charCodeAt(i);
    if (c === 0) break;

    if (c >= 65 && c <= 90) { // 'A' to 'Z'
      c += 32; // to lowercase
    }
    out += String.fromCharCode(c);
  }

  return out;
}

/**
 * Instantiable WAD2 archive reader with O(1) name lookup and indexed lump
 * access. Preserves WinQuake's first-entry-wins semantics when duplicate lump
 * names appear in the directory.
 */
export class WadFile {
  private base: Uint8Array | null = null;
  private lumps: WadLumpInfo[] = [];
  private lumpByName: Map<string, WadLumpInfo> = new Map();

  /** Number of directory lumps currently loaded in this WAD archive. */
  get numLumps(): number {
    return this.lumps.length;
  }

  /**
   * Parses a WAD2 `ArrayBuffer`, validating its header magic and directory
   * bounds before replacing this archive's contents.
   */
  load(data: ArrayBuffer): void {
    if (data.byteLength < WAD_HEADER_BYTES) {
      Sys_Error("W_LoadWadFile: WAD2 header truncated");
    }

    const base = new Uint8Array(data);
    const view = new DataView(data);

    // check identification ('WAD2')
    if (
      base[0] !== 0x57 || base[1] !== 0x41 || base[2] !== 0x44 ||
      base[3] !== 0x32
    ) {
      Sys_Error("W_LoadWadFile: not a WAD2 file");
    }

    const numlumps = view.getInt32(4, true);
    const infotableofs = view.getInt32(8, true);

    if (numlumps < 0) {
      Sys_Error("W_LoadWadFile: negative lump count: " + numlumps);
    }

    if (
      infotableofs < 0 ||
      infotableofs + numlumps * WAD_LUMPINFO_BYTES > data.byteLength
    ) {
      Sys_Error("W_LoadWadFile: lump table exceeds file size");
    }

    // parse lump info table
    const lumps: WadLumpInfo[] = [];
    const lumpByName = new Map<string, WadLumpInfo>();

    for (let i = 0; i < numlumps; i++) {
      const offset = infotableofs + i * WAD_LUMPINFO_BYTES;
      let name = "";
      for (let j = 0; j < 16; j++) {
        const c = base[offset + 16 + j];
        if (c === 0) break;
        name += String.fromCharCode(c);
      }

      const lump: WadLumpInfo = {
        filepos: view.getInt32(offset, true),
        disksize: view.getInt32(offset + 4, true),
        size: view.getInt32(offset + 8, true),
        type: base[offset + 12],
        compression: base[offset + 13],
        name: W_CleanupName(name),
      };

      // SwapPic - width and height are already little-endian on browser
      // (DataView handles byte order)
      lumps.push(lump);
      if (!lumpByName.has(lump.name)) {
        lumpByName.set(lump.name, lump);
      }
    }

    this.base = base;
    this.lumps = lumps;
    this.lumpByName = lumpByName;
  }

  /**
   * Finds a lump directory record by name, or returns `null` when missing.
   * Used for names coming from untrusted content (such as CSQC pics) where
   * `Sys_Error` should not be raised.
   */
  findLumpInfo(name: string): WadLumpInfo | null {
    const clean = W_CleanupName(name);
    return this.lumpByName.get(clean) ?? null;
  }

  /** Returns the lump directory record for `name`, calling `Sys_Error` if absent. */
  getLumpInfo(name: string): WadLumpInfo {
    const lump = this.findLumpInfo(name);
    if (lump === null) {
      Sys_Error("W_GetLumpinfo: " + name + " not found");
    }
    return lump;
  }

  /** Returns a view into the WAD buffer for the named lump. */
  getLumpName(name: string): WadLumpView {
    const lump = this.getLumpInfo(name);
    if (this.base === null) {
      Sys_Error("W_GetLumpName: WAD file not loaded");
    }
    return {
      data: this.base,
      offset: lump.filepos,
      size: lump.size,
    };
  }

  /** Returns a view into the WAD buffer for the lump at directory index `num`. */
  getLumpNum(num: number): WadLumpView {
    if (num < 0 || num >= this.lumps.length || this.base === null) {
      Sys_Error("W_GetLumpNum: bad number: " + num);
    }

    const lump = this.lumps[num];
    return {
      data: this.base,
      offset: lump.filepos,
      size: lump.size,
    };
  }
}

/** Default engine-wide WAD2 instance backing the `W_*` facade functions. */
export const defaultWad: WadFile = new WadFile();

/** Loads a WAD2 archive into `defaultWad` (WinQuake `W_LoadWadFile`). */
export function W_LoadWadFile(data: ArrayBuffer): void {
  defaultWad.load(data);
}

/**
 * `W_GetLumpinfo` variant that returns `null` for a missing lump, for names
 * that come from content (CSQC pics) where `Sys_Error` would halt the client.
 */
export function W_FindLumpinfo(name: string): WadLumpInfo | null {
  return defaultWad.findLumpInfo(name);
}

/** Returns the lump directory entry for `name` from `defaultWad`, or raises `Sys_Error`. */
export function W_GetLumpinfo(name: string): WadLumpInfo {
  return defaultWad.getLumpInfo(name);
}

/** Returns a `WadLumpView` into `defaultWad` at the named lump's position. */
export function W_GetLumpName(name: string): WadLumpView {
  return defaultWad.getLumpName(name);
}

/** Returns a `WadLumpView` into `defaultWad` at lump index `num`. */
export function W_GetLumpNum(num: number): WadLumpView {
  return defaultWad.getLumpNum(num);
}

/**
 * Decodes a little-endian `qpic_t` header (`width`, `height`) and returns a
 * `QPic` view over its pixel data starting at `offset + 8`. Respects
 * `data.byteOffset` when `data` is a subarray view.
 */
export function SwapPic(data: Uint8Array, offset: number): QPic {
  if (offset < 0 || offset + 8 > data.byteLength) {
    throw new RangeError("SwapPic: offset out of bounds");
  }
  const view = new DataView(data.buffer, data.byteOffset + offset, 8);
  return {
    width: view.getInt32(0, true),
    height: view.getInt32(4, true),
    data: data.subarray(offset + 8),
  };
}
