// What the builders put in a pak or a WAD.

/** A file of a pak, by its path there */
export interface PakFile {
  name: string;
  data: Uint8Array;
}

/** A lump of a WAD, by its name there; type is one of wad.js's WAD_TYP_ numbers */
export interface WadLump extends PakFile {
  type: number;
}
