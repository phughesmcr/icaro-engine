/**
 * BSP29, RMQ `2PSB`, and `BSP2` spatial tree, visibility, collision hull,
 * entity, and submodel lump parsers (`loadPlanes`, `loadVisibility`,
 * `loadLeafs`, `setParent`, `loadNodes`, `loadClipnodes`, `loadEntities`,
 * `loadSubmodels`), plus shared lump-bounds validation (`validateLumpBounds`).
 *
 * Every parser takes an explicit `BspLoadContext`, validates lump bounds before
 * reading, switches exhaustively on `ctx.format`, and preserves all slab-packed
 * BSP struct layouts and V8 hidden classes verbatim.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import { CONTENTS_EMPTY, MAX_MAP_HULLS, MAX_MAP_LEAFS } from "../bspfile.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { COM_HostError, Con_Printf } from "../common/common.ts";
import {
  dclipnode_t,
  dmodel_t,
  isLeafNode,
  MLEAF_SLAB_BYTES,
  mleaf_t,
  mnode_t,
  mplane_t,
  SURF_UNDERWATER,
} from "./mod_types.ts";
import { Mod_AllocVisBuffers } from "./mod_shared.ts";
import { readString } from "./model_cache.ts";
import {
  assertNeverFormat,
  BSP_FORMAT_29,
  BSP_FORMAT_2PSB,
  BSP_FORMAT_BSP2,
  type BspLoadContext,
  type lump_t,
} from "./bsp_bspx.ts";
import { external_ents, loadExternalEntities } from "./bsp_external.ts";

// On-disk structure sizes (must match the BSP file layout)
const SIZEOF_DNODE = 24; // int planenum, short children[2], short mins[3], short maxs[3], unsigned short firstface, unsigned short numfaces
const SIZEOF_DLEAF = 28; // int contents, int visofs, short mins[3], short maxs[3], unsigned short firstmarksurface, unsigned short nummarksurfaces, byte ambient_level[4]
const SIZEOF_DCLIPNODE = 8; // int planenum, short children[2]
// BSP2 (Ironwail bspfile.h dl2node_t, dl2leaf_t, dlclipnode_t)
const SIZEOF_DL2NODE = 44; // int planenum, int children[2], float mins[3], float maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL2LEAF = 44; // int contents, int visofs, float mins[3], float maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]
const SIZEOF_DLCLIPNODE = 12; // int planenum, int children[2]
// 2PSB (Ironwail bspfile.h dl1node_t, dl1leaf_t): BSP2's int fields with short bounds
const SIZEOF_DL1NODE = 32; // int planenum, int children[2], short mins[3], short maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL1LEAF = 32; // int contents, int visofs, short mins[3], short maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]

const SIZEOF_DPLANE = 20; // float normal[3], float dist, int type

/** On-disk byte size of a `dmodel_t` entry in `LUMP_MODELS`. */
export const SIZEOF_DMODEL: number = 64; // float mins[3], maxs[3], origin[3], int headnode[4], int visleafs, int firstface, int numfaces

/**
 * Validates that a lump's `[fileofs, fileofs + filelen]` span falls within
 * `bytes.byteLength` before reading, raising `COM_HostError` instead of letting
 * typed arrays throw a raw `RangeError`.
 */
export function validateLumpBounds(
  bytes: Uint8Array,
  lump: lump_t,
  caller: string,
  modName: string,
): void {
  if (
    lump.fileofs < 0 ||
    lump.filelen < 0 ||
    lump.fileofs + lump.filelen > bytes.byteLength
  ) {
    COM_HostError(caller + ": lump out of bounds in " + modName);
  }
}

/**
 * Decodes `LUMP_PLANES` (`Mod_LoadPlanes`), allocating `count * 2` slab-packed
 * `mplane_t` entries to match WinQuake's over-allocation.
 */
export function loadPlanes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DPLANE !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DPLANE;
  const view = ctx.view;
  const out = new Array<mplane_t>(count * 2); // allocate 2x like C code

  loadmodel.planes = out;
  loadmodel.numplanes = count;

  const slab = new ArrayBuffer(count * 2 * 12);
  for (let i = 0; i < count; i++) {
    const p = new mplane_t(slab, i * 12);
    const base = fileofs + i * SIZEOF_DPLANE;
    let bits = 0;

    for (let j = 0; j < 3; j++) {
      p.normal[j] = view.getFloat32(base + j * 4, true);
      if (p.normal[j] < 0) {
        bits |= 1 << j;
      }
    }

    p.dist = view.getFloat32(base + 12, true);
    p.type = view.getInt32(base + 16, true);
    p.signbits = bits;

    out[i] = p;
  }

  // Fill remaining slots (C allocates count*2)
  for (let i = count; i < count * 2; i++) {
    out[i] = new mplane_t(slab, i * 12);
  }
}

/** Decodes `LUMP_VISIBILITY` into `ctx.mod.visdata` (`Mod_LoadVisibility`). */
export function loadVisibility(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  if (lump.filelen === 0) {
    loadmodel.visdata = null;
    return;
  }

  loadmodel.visdata = ctx.bytes.slice(
    lump.fileofs,
    lump.fileofs + lump.filelen,
  );
}

/**
 * Decodes `LUMP_LEAFS` (or external `.vis` BSP29 leafs passed via `source`)
 * into slab-packed `mleaf_t` entries (`Mod_LoadLeafs` / Ironwail `_S`, `_L1`,
 * `_L2`), sizes the reusable PVS buffers, and flags underwater surfaces.
 */
export function loadLeafs(
  ctx: BspLoadContext,
  lump: lump_t,
  source: Uint8Array = ctx.bytes,
): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DLEAF;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
      size = SIZEOF_DL1LEAF;
      errPrefix = "Mod_ProcessLeafs";
      break;
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DL2LEAF;
      errPrefix = "Mod_ProcessLeafs";
      break;
    default:
      return assertNeverFormat(ctx.format);
  }

  validateLumpBounds(source, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;

  // Deliberate deviation: QuakeSpasm's BSP29 limit check (the C has none),
  // raised with Host_Error as Ironwail does so a bad map isn't fatal.
  // BSP2 and 2PSB leafs have none, as in Ironwail.
  if (ctx.format === BSP_FORMAT_29 && count > MAX_MAP_LEAFS) {
    COM_HostError(
      "Mod_LoadLeafs: " + count + " leafs exceeds limit of " + MAX_MAP_LEAFS +
        ".",
    );
  }

  const view = source === ctx.bytes ?
    ctx.view :
    new DataView(source.buffer, source.byteOffset, source.byteLength);
  const out = new Array<mleaf_t>(count);

  loadmodel.leafs = out;
  loadmodel.numleafs = count;

  // size the PVS rows now so Mod_LeafPVS never allocates per frame
  Mod_AllocVisBuffers(count);

  const marksurfaces = loadmodel.marksurfaces;
  const nummarksurfaces = marksurfaces !== null ? marksurfaces.length : 0;
  const slabBytes = MLEAF_SLAB_BYTES();
  const slab = new ArrayBuffer(count * slabBytes);

  for (let i = 0; i < count; i++) {
    const leaf = new mleaf_t(slab, i * slabBytes);
    leaf._leafIndex = i; // store index for PVS checks (C uses pointer arithmetic: leaf - sv.worldmodel->leafs)
    const base = fileofs + i * size;

    let firstmarksurfaceIdx: number;
    let ambientofs: number;
    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getFloat32(base + 8 + j * 4, true);
          leaf.minmaxs[3 + j] = view.getFloat32(base + 20 + j * 4, true);
        }
        firstmarksurfaceIdx = view.getUint32(base + 32, true);
        leaf.nummarksurfaces = view.getUint32(base + 36, true);
        ambientofs = 40;
        break;
      case BSP_FORMAT_2PSB:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          leaf.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        firstmarksurfaceIdx = view.getUint32(base + 20, true);
        leaf.nummarksurfaces = view.getUint32(base + 24, true);
        ambientofs = 28;
        break;
      case BSP_FORMAT_29:
        for (let j = 0; j < 3; j++) {
          leaf.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          leaf.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        firstmarksurfaceIdx = view.getUint16(base + 20, true);
        leaf.nummarksurfaces = view.getUint16(base + 22, true);
        ambientofs = 24;
        break;
      default:
        return assertNeverFormat(ctx.format);
    }

    leaf.contents = view.getInt32(base, true);

    // Deliberate deviation: QuakeSpasm and Ironwail don't check the range and
    // read past the marksurfaces; a 32-bit BSP2/2PSB count would spin the
    // render loops for billions of iterations
    if (firstmarksurfaceIdx + leaf.nummarksurfaces > nummarksurfaces) {
      COM_HostError(
        "Mod_LoadLeafs: leaf " + i + " has bad marksurfaces in " +
          loadmodel.name,
      );
    }

    // In C: leaf->firstmarksurface = loadmodel->marksurfaces + firstmarksurface;
    // This is a pointer into the marksurfaces array (which is an array of msurface_t*)
    // In JS we store the sub-array so leaf.firstmarksurface[j] works like C
    const slice = marksurfaces !== null ?
      marksurfaces.slice(
        firstmarksurfaceIdx,
        firstmarksurfaceIdx + leaf.nummarksurfaces,
      ) :
      [];
    leaf.firstmarksurface = slice;

    const visofs = view.getInt32(base + 4, true);
    if (visofs < 0) {
      leaf.compressed_vis = null;
      leaf.compressed_vis_offset = 0;
    } else {
      leaf.compressed_vis = loadmodel.visdata;
      leaf.compressed_vis_offset = visofs;
    }

    leaf.efrags = null;

    for (let j = 0; j < 4; j++) {
      leaf.ambient_sound_level[j] = source[base + ambientofs + j];
    }

    // gl underwater warp
    if (leaf.contents !== CONTENTS_EMPTY) {
      for (let j = 0; j < leaf.nummarksurfaces; j++) {
        slice[j].flags |= SURF_UNDERWATER;
      }
    }

    out[i] = leaf;
  }
}

/**
 * Recursively links each BSP node and leaf's `parent` pointer starting from
 * `node` (`Mod_SetParent`). Uses `isLeafNode` narrowing with zero type casts.
 */
export function setParent(
  node: mnode_t | mleaf_t,
  parent: mnode_t | null,
): void {
  node.parent = parent;
  if (isLeafNode(node)) {
    return;
  }
  const child0 = node.children[0];
  if (child0 !== null) {
    setParent(child0, node);
  }
  const child1 = node.children[1];
  if (child1 !== null) {
    setParent(child1, node);
  }
}

/**
 * Decodes `LUMP_NODES` (`Mod_LoadNodes` / Ironwail `_S`, `_L1`, `_L2`) into
 * slab-packed `mnode_t` entries, resolves child node/leaf references without
 * mutating hidden classes, and links parent pointers via `setParent`.
 */
export function loadNodes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DNODE;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
      size = SIZEOF_DL1NODE;
      errPrefix = "Mod_LoadNodes";
      break;
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DL2NODE;
      errPrefix = "Mod_LoadNodes";
      break;
    default:
      return assertNeverFormat(ctx.format);
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<mnode_t>(count);

  loadmodel.nodes = out;
  loadmodel.numnodes = count;

  const planes = loadmodel.planes;
  const leafs = loadmodel.leafs;
  if (count > 0 && (planes === null || leafs === null)) {
    Sys_Error("Mod_LoadNodes: missing planes or leafs in " + loadmodel.name);
  }

  // Child numbers, resolved once every node and leaf exists: nodeChild[ 2 * i + j ]
  // is the node index, or -1 for a leaf, whose index is in leafChild[ 2 * i + j ].
  // (A property added then deleted per node would put every node in slow
  // dictionary mode, which the BSP walks in physics and rendering pay for.)
  const nodeChild = new Int32Array(count * 2);
  const leafChild = new Int32Array(count * 2);
  const slab = new ArrayBuffer(count * 24);

  for (let i = 0; i < count; i++) {
    const node = new mnode_t(slab, i * 24);
    const base = fileofs + i * size;

    const planenum = view.getInt32(base, true);
    if (planes !== null) {
      // Deliberate deviation: Mod_LoadClipnodes' check, which the C's
      // Mod_LoadNodes lacks (it points past the planes)
      if (planenum < 0 || planenum >= loadmodel.numplanes) {
        COM_HostError("Mod_LoadNodes: planenum out of bounds");
      }
      node.plane = planes[planenum];
    }

    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
      case BSP_FORMAT_2PSB: {
        if (ctx.format === BSP_FORMAT_BSP2) {
          for (let j = 0; j < 3; j++) {
            node.minmaxs[j] = view.getFloat32(base + 12 + j * 4, true);
            node.minmaxs[3 + j] = view.getFloat32(base + 24 + j * 4, true);
          }
          node.firstsurface = view.getUint32(base + 36, true);
          node.numsurfaces = view.getUint32(base + 40, true);
        } else {
          for (let j = 0; j < 3; j++) {
            node.minmaxs[j] = view.getInt16(base + 12 + j * 2, true);
            node.minmaxs[3 + j] = view.getInt16(base + 18 + j * 2, true);
          }
          node.firstsurface = view.getUint32(base + 24, true);
          node.numsurfaces = view.getUint32(base + 28, true);
        }

        // Ironwail: _L1 takes child 0 as a node, _L2 as leaf -1 - 0 (leaf 0)
        const firstnode = ctx.format === BSP_FORMAT_2PSB ? 0 : 1;
        for (let j = 0; j < 2; j++) {
          let c = view.getInt32(base + 4 + j * 4, true);
          if (c >= firstnode && c < count) {
            nodeChild[i * 2 + j] = c;
          } else {
            c = -1 - c; // C: 0xffffffff - p; -1 is leaf 0
            if (c < 0 || c >= loadmodel.numleafs) {
              Con_Printf(
                "Mod_LoadNodes: invalid leaf index " + c +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              c = 0; // map it to the solid leaf
            }
            nodeChild[i * 2 + j] = -1;
            leafChild[i * 2 + j] = c;
          }
        }
        break;
      }
      case BSP_FORMAT_29: {
        for (let j = 0; j < 3; j++) {
          node.minmaxs[j] = view.getInt16(base + 8 + j * 2, true);
          node.minmaxs[3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        node.firstsurface = view.getUint16(base + 20, true);
        node.numsurfaces = view.getUint16(base + 22, true);

        for (let j = 0; j < 2; j++) {
          // Deliberate deviation (QuakeSpasm Mod_LoadNodes_S): read the child
          // unsigned so maps with more than 32767 nodes, or leafs past
          // 32767, load. The C reads a signed short.
          let p = view.getUint16(base + 4 + j * 2, true);
          if (p < count) {
            nodeChild[i * 2 + j] = p; // resolved after all nodes are created
          } else {
            p = 65535 - p; // note this uses 65535 intentionally, -1 is leaf 0
            if (p >= loadmodel.numleafs) {
              Con_Printf(
                "Mod_LoadNodes: invalid leaf index " + p +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              p = 0; // map it to the solid leaf
            }
            nodeChild[i * 2 + j] = -1;
            leafChild[i * 2 + j] = p;
          }
        }
        break;
      }
      default:
        return assertNeverFormat(ctx.format);
    }

    // Deliberate deviation: as loadLeafs' marksurfaces, QuakeSpasm and
    // Ironwail don't check the range, and the renderer reads past the faces
    if (node.firstsurface + node.numsurfaces > loadmodel.numsurfaces) {
      COM_HostError(
        "Mod_LoadNodes: node " + i + " has bad surfaces in " + loadmodel.name,
      );
    }

    out[i] = node;
  }

  // Resolve children references now that all nodes and leafs exist
  if (leafs !== null) {
    for (let i = 0; i < count; i++) {
      const node = out[i];
      for (let j = 0; j < 2; j++) {
        const ci = nodeChild[i * 2 + j];
        node.children[j] = ci >= 0 ? out[ci] : leafs[leafChild[i * 2 + j]];
      }
    }
  }

  if (count > 0) {
    setParent(out[0], null);
  }
}

/**
 * Decodes `LUMP_CLIPNODES` (`Mod_LoadClipnodes`) into slab-packed
 * `dclipnode_t` entries and binds collision hulls 1 (player) and 2 (shambler)
 * to the shared `clipnodes` array.
 */
export function loadClipnodes(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;

  let size: number;
  let errPrefix: string;
  switch (ctx.format) {
    case BSP_FORMAT_29:
      size = SIZEOF_DCLIPNODE;
      errPrefix = "MOD_LoadBmodel";
      break;
    case BSP_FORMAT_2PSB:
    case BSP_FORMAT_BSP2:
      size = SIZEOF_DLCLIPNODE;
      errPrefix = "Mod_LoadClipnodes";
      break;
    default:
      return assertNeverFormat(ctx.format);
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    Sys_Error(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new Array<dclipnode_t>(count);

  loadmodel.clipnodes = out;
  loadmodel.numclipnodes = count;

  // hull 1 - player standing
  const hull1 = loadmodel.hulls[1];
  hull1.clipnodes = out;
  hull1.firstclipnode = 0;
  hull1.lastclipnode = count - 1;
  hull1.planes = loadmodel.planes;
  hull1.clip_mins[0] = -16;
  hull1.clip_mins[1] = -16;
  hull1.clip_mins[2] = -24;
  hull1.clip_maxs[0] = 16;
  hull1.clip_maxs[1] = 16;
  hull1.clip_maxs[2] = 32;

  // hull 2 - shambler
  const hull2 = loadmodel.hulls[2];
  hull2.clipnodes = out;
  hull2.firstclipnode = 0;
  hull2.lastclipnode = count - 1;
  hull2.planes = loadmodel.planes;
  hull2.clip_mins[0] = -32;
  hull2.clip_mins[1] = -32;
  hull2.clip_mins[2] = -24;
  hull2.clip_maxs[0] = 32;
  hull2.clip_maxs[1] = 32;
  hull2.clip_maxs[2] = 64;

  const slab = new ArrayBuffer(count * 8);
  for (let i = 0; i < count; i++) {
    const cn = new dclipnode_t(slab, i * 8);
    const base = fileofs + i * size;

    cn.planenum = view.getInt32(base, true);

    // Deliberate deviation (QuakeSpasm Mod_LoadClipnodes): bounds check,
    // with Host_Error as Ironwail has it
    if (cn.planenum < 0 || cn.planenum >= loadmodel.numplanes) {
      COM_HostError("Mod_LoadClipnodes: planenum out of bounds");
    }

    switch (ctx.format) {
      case BSP_FORMAT_29:
        // Deliberate deviation (QuakeSpasm): read the children unsigned so
        // maps with more than 32767 clipnodes load; values at or past count
        // are contents (-1 to -15) once 65536 is taken off.
        cn.children[0] = view.getUint16(base + 4, true);
        cn.children[1] = view.getUint16(base + 6, true);
        if (cn.children[0] >= count) {
          cn.children[0] -= 65536;
        }
        if (cn.children[1] >= count) {
          cn.children[1] -= 65536;
        }
        break;
      case BSP_FORMAT_2PSB:
      case BSP_FORMAT_BSP2:
        // Ironwail has no bounds check here either ("Spike: FIXME")
        cn.children[0] = view.getInt32(base + 4, true);
        cn.children[1] = view.getInt32(base + 8, true);
        break;
      default:
        return assertNeverFormat(ctx.format);
    }

    out[i] = cn;
  }
}

/**
 * Decodes `LUMP_ENTITIES` into `ctx.mod.entities` (`Mod_LoadEntities`),
 * preferring a QuakeSpasm external `.ent` / `@<crc>.ent` file when
 * `external_ents` is non-zero.
 */
export function loadEntities(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const raw = ctx.bytes.subarray(lump.fileofs, lump.fileofs + lump.filelen);

  if (external_ents.value !== 0) {
    const ents = loadExternalEntities(ctx, raw);
    if (ents !== null) {
      loadmodel.entities = ents;
      return;
    }
  }

  loadmodel.entities = lump.filelen === 0 ?
    null :
    readString(raw, 0, raw.length);
}

/** Decodes `LUMP_MODELS` into `dmodel_t` submodel headers (`Mod_LoadSubmodels`). */
export function loadSubmodels(ctx: BspLoadContext, lump: lump_t): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DMODEL !== 0) {
    Sys_Error("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DMODEL;
  const view = ctx.view;
  const out = new Array<dmodel_t>(count);

  loadmodel.submodels = out;
  loadmodel.numsubmodels = count;
  const numsurfaces = loadmodel.numsurfaces;

  for (let i = 0; i < count; i++) {
    const sm = new dmodel_t();
    const base = fileofs + i * SIZEOF_DMODEL;

    for (let j = 0; j < 3; j++) {
      // spread the mins / maxs by a pixel
      sm.mins[j] = view.getFloat32(base + j * 4, true) - 1;
      sm.maxs[j] = view.getFloat32(base + 12 + j * 4, true) + 1;
      sm.origin[j] = view.getFloat32(base + 24 + j * 4, true);
    }

    for (let j = 0; j < MAX_MAP_HULLS; j++) {
      sm.headnode[j] = view.getInt32(base + 36 + j * 4, true);
    }

    sm.visleafs = view.getInt32(base + 52, true);
    sm.firstface = view.getInt32(base + 56, true);
    sm.numfaces = view.getInt32(base + 60, true);
    // Deliberate deviation: as loadNodes, no reference checks the range
    if (
      sm.firstface < 0 || sm.numfaces < 0 ||
      sm.firstface + sm.numfaces > numsurfaces
    ) {
      COM_HostError(
        "Mod_LoadSubmodels: submodel " + i + " has bad surfaces in " +
          loadmodel.name,
      );
    }

    out[i] = sm;
  }
}
