/**
 * BSP format discriminants (`BSP_FORMAT_29`, `BSP_FORMAT_2PSB`,
 * `BSP_FORMAT_BSP2`), lump/load-context descriptors (`lump_t`,
 * `BspLoadContext`), and Quakespasm-Spiked BSPX extension lump-table parsing
 * (`parseBspxTable`, `findBspxLump`).
 *
 * Pure module with zero ambient singleton imports so BSPX table parsing and
 * bounds validation can be unit-tested in isolation.
 *
 * Origin: WinQuake/bspfile.h; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import { HEADER_LUMPS, LUMP_ENTITIES } from "./bspfile.ts";
import type { model_t } from "./mod_types.ts";
import { readString } from "./model_cache.ts";

/** Standard Quake BSP29 format discriminant (`version === 29`). */
export const BSP_FORMAT_29 = 0 as const;

/** RMQ `2PSB` format discriminant (32-bit indices with 16-bit node/leaf bounds). */
export const BSP_FORMAT_2PSB = 1 as const;

/** Ironwail/Fitz `BSP2` format discriminant (32-bit indices with float node/leaf bounds). */
export const BSP_FORMAT_BSP2 = 2 as const;

/** Supported BSP binary layout variants decoded by the brush model loader. */
export type BspFormat =
  | typeof BSP_FORMAT_29
  | typeof BSP_FORMAT_2PSB
  | typeof BSP_FORMAT_BSP2;

/**
 * Exhaustiveness guard for switches over `BspFormat`, turning an unhandled
 * discriminant variant into both a compile-time error and a runtime exception.
 */
export function assertNeverFormat(format: never): never {
  throw new Error("Unexpected BSP format: " + String(format));
}

/** Standard BSP header directory entry (`bspfile.h` `lump_t`) or BSPX lump span. */
export interface lump_t {
  /** Byte offset of the lump from the start of the `.bsp` buffer. */
  readonly fileofs: number;
  /** Byte length of the lump. */
  readonly filelen: number;
}

/** Explicit context threaded through BSP lump and external-asset loaders. */
export interface BspLoadContext {
  /** Target brush `model_t` being populated. */
  readonly mod: model_t;
  /** Raw `.bsp` file bytes. */
  readonly bytes: Uint8Array;
  /** Little-endian `DataView` over `bytes`. */
  readonly view: DataView;
  /** Decoded BSP format (`BSP_FORMAT_29`, `BSP_FORMAT_2PSB`, or `BSP_FORMAT_BSP2`). */
  readonly format: BspFormat;
  /** Standard `HEADER_LUMPS` directory entries from the BSP header. */
  readonly lumps: readonly lump_t[];
  /** Parsed BSPX extension lump table, or `null` when absent or invalid. */
  readonly bspxLumps: ReadonlyMap<string, lump_t> | null;
}

/** Optional diagnostic callback invoked for misaligned standard or BSPX lumps. */
export type BspxDiagCallback = (fmt: string, ...args: unknown[]) => void;

// Deliberate addition: the BSPX extension lump table. Ironwail and QuakeSpasm
// do not read it; this follows Quakespasm-Spiked, the community fallback
// (AGENTS.md). Compilers such as ericw-tools append "BSPX", a lump count and
// { char name[24], int fileofs, int filelen } entries after the last standard
// lump. LIGHTING_E5BGR9 and RGBLIGHTING (Mod_LoadLighting), LIGHTGRID_OCTREE
// (bsp_lightgrid.ts) and the lightmap scale lumps (bsp_lightscale.ts) are
// used; every other lump (LIGHTINGDIR, BRUSHLIST, ...) is ignored.
const SIZEOF_BSPX_LUMP = 32;

/**
 * Parses the trailing Quakespasm-Spiked BSPX lump directory (`Q1BSPX_Setup`)
 * following the last standard BSP lump, validating every offset and length
 * against `bytes.byteLength` and `view.byteLength`. Returns `null` when no
 * valid BSPX table is present.
 */
export function parseBspxTable(
  bytes: Uint8Array,
  view: DataView,
  lumps: readonly lump_t[],
  modName = "",
  onDiag?: BspxDiagCallback,
): ReadonlyMap<string, lump_t> | null {
  const filelen = Math.min(bytes.byteLength, view.byteLength);
  if (lumps.length < HEADER_LUMPS) {
    return null;
  }

  let misaligned = false;
  let offs = 0;
  for (let i = 0; i < HEADER_LUMPS; i++) {
    const lump = lumps[i];
    if ((lump.fileofs & 3) !== 0 && i !== LUMP_ENTITIES) {
      misaligned = true;
    }
    if (lump.fileofs < 0 || lump.filelen < 0) {
      return null;
    }
    const end = lump.fileofs + lump.filelen;
    if (end > offs) {
      offs = end;
    }
  }
  if (misaligned === true && onDiag !== undefined) {
    onDiag("%s contains misaligned lumps\n", modName);
  }
  if (offs > filelen) {
    return null;
  }

  // Align to 4-byte boundary without signed 32-bit overflow.
  const alignedOffs = offs + ((4 - (offs & 3)) & 3);
  if (alignedOffs + 8 > filelen) {
    return null; // no space for it
  }

  // verify the "BSPX" header magic
  if (
    bytes[alignedOffs] !== 0x42 ||
    bytes[alignedOffs + 1] !== 0x53 ||
    bytes[alignedOffs + 2] !== 0x50 ||
    bytes[alignedOffs + 3] !== 0x58
  ) {
    return null;
  }

  const numlumps = view.getInt32(alignedOffs + 4, true);
  if (numlumps < 0 || alignedOffs + 8 + SIZEOF_BSPX_LUMP * numlumps > filelen) {
    return null;
  }

  const table = new Map<string, lump_t>();
  for (let i = 0; i < numlumps; i++) {
    const e = alignedOffs + 8 + i * SIZEOF_BSPX_LUMP;
    const name = readString(bytes, e, 24);
    const fileofs = view.getInt32(e + 24, true);
    const len = view.getInt32(e + 28, true);
    if ((fileofs & 3) !== 0 && onDiag !== undefined) {
      onDiag("%s contains misaligned bspx lump %s\n", modName, name);
    }
    // C: unsigned, so a negative offset or length is out of range too
    if (fileofs < 0 || len < 0 || fileofs + len > filelen) {
      return null;
    }
    // C: the first entry with a name wins (strncmp from lump 0)
    if (table.has(name) === false) {
      table.set(name, { fileofs, filelen: len });
    }
  }

  return table;
}

/**
 * Looks up a named BSPX extension lump in `ctx.bspxLumps` (`Q1BSPX_FindLump`),
 * returning `null` when the model has no BSPX table or lacks that lump.
 */
export function findBspxLump(
  ctx: BspLoadContext,
  name: string,
): lump_t | null {
  if (ctx.bspxLumps === null) {
    return null;
  }
  const lump = ctx.bspxLumps.get(name);
  return lump !== undefined ? lump : null;
}
