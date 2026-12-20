// A pak built by hand, with every Pack and Packfile field
// set as loadPackFile sets them.

import { Pack, Packfile, type PakReader } from "../../src/fs/pak_format.ts";

/** The directory entry of a `handPack`; `data` and `onDemand` default as in a loaded pak. */
export interface HandPackEntry {
  name: string;
  filepos: number;
  filelen: number;
  data?: Uint8Array | null;
  onDemand?: boolean;
}

/** A `Pack` of `files`, backed by `data` in memory or by `reader` (default: neither). */
export function handPack(
  spec: {
    filename?: string;
    files: HandPackEntry[];
    data?: ArrayBufferLike | null;
    reader?: PakReader | null;
  },
): Pack {
  const pack = new Pack();
  pack.filename = spec.filename ?? "";
  pack.data = spec.data ?? null;
  pack.reader = spec.reader ?? null;
  pack.files = spec.files.map((entry) => {
    const file = new Packfile();
    file.name = entry.name;
    file.filepos = entry.filepos;
    file.filelen = entry.filelen;
    file.data = entry.data ?? null;
    file.onDemand = entry.onDemand ?? false;
    return file;
  });
  return pack;
}
