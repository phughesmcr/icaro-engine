// Writes a Quake WAD2 file (web-only tooling; the format is id's wad.h, read
// by src/fs/wad.ts): "WAD2", the lump count and the directory's offset, the
// lumps' bytes, then 32-byte directory entries (file position, size on disk,
// size, type, compression, 2 pad bytes, 16-byte name).
//
// Deterministic, like Pak_Write: lumps are sorted by name (UTF-16 code unit
// order), each starts on a 4-byte boundary (so a view of an int32 can be made
// anywhere) with zero padding, nothing carries a timestamp. Lumps are never
// compressed. It uses no Deno or Node API.

/** Lump types (wad.h; src/fs/wad.ts has the same numbers) */
export const WAD_TYP_QPIC = 66;
export const WAD_TYP_MIPTEX = 68;

/** The longest lump name, without its null (the entry holds 16 bytes) */
export const WAD_NAME_CHARS = 15;

const HEADER_BYTES = 12;
const ENTRY_BYTES = 32;

/** One lump of a WAD */
export interface WadLump {
  /**
   * 1-15 characters of a-z, 0-9, _, and the * and + that start the names of
   * Quake's liquids and animated textures. Lowercase, because wCleanupName
   * lowercases what it looks up
   */
  name: string;
  /** 0-255: WAD_TYP_QPIC, WAD_TYP_MIPTEX */
  type: number;
  data: Uint8Array;
}

/** The WAD's bytes. Throws on a bad or duplicate name or a bad type. */
export function Wad_Write(lumps: readonly WadLump[]): Uint8Array<ArrayBuffer> {
  const sorted = lumps.toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );

  let pos = HEADER_BYTES;
  const positions: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const { name, type, data } = sorted[i];
    if (
      typeof name !== "string" || !/^[*+]?[a-z0-9_]+$/.test(name) ||
      name.length > WAD_NAME_CHARS
    ) {
      throw new Error("Wad_Write: bad lump name " + JSON.stringify(name));
    }
    if (i > 0 && sorted[i - 1].name === name) {
      throw new Error("Wad_Write: duplicate lump " + name);
    }
    if (!Number.isInteger(type) || type < 0 || type > 255) {
      throw new Error("Wad_Write: bad type " + type + " for " + name);
    }
    positions.push(pos);
    pos += (data.byteLength + 3) & ~3;
  }

  const out = new Uint8Array(pos + sorted.length * ENTRY_BYTES);
  const view = new DataView(out.buffer);
  out.set([0x57, 0x41, 0x44, 0x32]); // "WAD2"
  view.setInt32(4, sorted.length, true);
  view.setInt32(8, pos, true);

  for (let i = 0; i < sorted.length; i++) {
    const { name, type, data } = sorted[i];
    out.set(data, positions[i]);
    const entry = pos + i * ENTRY_BYTES;
    view.setInt32(entry, positions[i], true);
    view.setInt32(entry + 4, data.byteLength, true); // disksize
    view.setInt32(entry + 8, data.byteLength, true); // size
    out[entry + 12] = type;
    out[entry + 13] = 0; // CMP_NONE
    for (let j = 0; j < name.length; j++) {
      out[entry + 16 + j] = name.charCodeAt(j);
    }
  }

  return out;
}

/** A miptex's header: name, width, height and four mip offsets */
export const MIPTEX_BODY_BYTES = 40;

/**
 * Writes a miptex into bytes at at: its header, then pixels, its four mips one
 * after another.
 */
export function Miptex_Write(
  bytes: Uint8Array,
  at: number,
  name: string,
  width: number,
  height: number,
  pixels: Uint8Array,
): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  bytes.set(new TextEncoder().encode(name), at);
  view.setUint32(16, width, true);
  view.setUint32(20, height, true);
  let ofs = MIPTEX_BODY_BYTES;
  for (let level = 0; level < 4; level++) {
    view.setUint32(24 + level * 4, ofs, true);
    ofs += (width >> level) * (height >> level);
  }
  bytes.set(pixels, at + MIPTEX_BODY_BYTES);
}
