// What the builders read, and what they put in a pak or a WAD.

import type { Sources } from "./sources.ts";

/** The file at path under the content folder. Throws if there is none. */
export function Source_Get(sources: Sources, path: string): Uint8Array {
  const data = sources.get(path);
  if (data === undefined) throw new Error("Source_Get: missing " + path);
  return data;
}

/** A file of a pak, by its path there */
export interface PakFile {
  name: string;
  data: Uint8Array;
}

/** A lump of a WAD, by its name there; type is one of wad.js's WAD_TYP_ numbers */
export interface WadLump extends PakFile {
  type: number;
}
