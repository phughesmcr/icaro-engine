// Writes a Quake PAK file (web-only tooling; the format is id's pak files,
// read by src/fs/game_files.ts): "PACK", the directory's offset and length, the
// files' bytes back to back, then 64-byte directory entries (56-byte name,
// offset, length).
//
// Deterministic: entries are sorted by name (UTF-16 code unit order, never a
// locale's), the files follow in that order with no padding, and nothing
// carries a timestamp, so the same entries always give the same bytes.
//
// It uses no Deno or Node API.

/** The longest name a pak directory entry holds, with its null */
export const PAK_NAME_BYTES = 56;

const HEADER_BYTES = 12;
const ENTRY_BYTES = 64;

/** One file of a pak */
export interface PakEntry {
  /** An ASCII path with forward slashes */
  name: string;
  data: Uint8Array;
}

/**
 * Builds a pak from entries. Throws on an empty, over-long, non-ASCII or
 * duplicate name.
 */
export function Pak_Write(
  entries: readonly PakEntry[],
): Uint8Array<ArrayBuffer> {
  const sorted = entries.toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );

  let total = HEADER_BYTES;
  for (let i = 0; i < sorted.length; i++) {
    const name = sorted[i].name;
    if (!/^[\x21-\x7e]+$/.test(name) || name.length >= PAK_NAME_BYTES) {
      throw new Error("Pak_Write: bad entry name " + JSON.stringify(name));
    }
    if (i > 0 && sorted[i - 1].name === name) {
      throw new Error("Pak_Write: duplicate entry " + name);
    }
    total += sorted[i].data.byteLength;
  }

  const dirofs = total;
  const dirlen = sorted.length * ENTRY_BYTES;
  const out = new Uint8Array(dirofs + dirlen);
  const view = new DataView(out.buffer);
  out.set([0x50, 0x41, 0x43, 0x4b]); // "PACK"
  view.setInt32(4, dirofs, true);
  view.setInt32(8, dirlen, true);

  let pos = HEADER_BYTES;
  for (let i = 0; i < sorted.length; i++) {
    const { name, data } = sorted[i];
    out.set(data, pos);
    const entry = dirofs + i * ENTRY_BYTES;
    for (let j = 0; j < name.length; j++) out[entry + j] = name.charCodeAt(j);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.byteLength, true);
    pos += data.byteLength;
  }

  return out;
}
