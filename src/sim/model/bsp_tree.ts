/**
 * BSP29, RMQ `2PSB`, and `BSP2` spatial tree, visibility, collision hull,
 * entity, and submodel lump parsers (`loadPlanes`, `loadVisibility`,
 * `loadLeafs`, `setParent`, `loadNodes`, `loadClipnodes`, `loadEntities`,
 * `loadSubmodels`), plus shared lump-bounds validation (`validateLumpBounds`).
 *
 * Every parser takes an explicit `BspLoadContext`, validates lump bounds before
 * reading, and switches exhaustively on `ctx.format`.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import {
  CONTENTS_EMPTY,
  MAX_MAP_HULLS,
  MAX_MAP_LEAFS,
  NUM_AMBIENTS,
  SIZEOF_DLEAF,
} from "./bspfile.ts";
import { assertNever } from "../../platform/assert_never.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conPrintf } from "../../console/print.ts";
import { DModel } from "./types.ts";
import {
  HullTree,
  LeafTable,
  NodeTable,
  PlaneTable,
  SURF_DRAWTURB,
  SURF_UNDERWATER,
} from "./types_brush.ts";
import { modAllocVisBuffers, modHasUploader } from "./known.ts";
import { MAX_SUBMODELS, readString } from "./cache.ts";
import {
  BSP_FORMAT_29,
  BSP_FORMAT_2PSB,
  BSP_FORMAT_BSP2,
  type BspLoadContext,
  type Lump,
} from "./bsp_bspx.ts";
import { external_ents, loadExternalEntities } from "./bsp_external.ts";

// On-disk structure sizes (must match the BSP file layout)
const SIZEOF_DNODE = 24; // int planenum, short children[2], short mins[3], short maxs[3], unsigned short firstface, unsigned short numfaces
const SIZEOF_DCLIPNODE = 8; // int planenum, short children[2]
// BSP2 (Ironwail bspfile.h dl2node_t, dl2leaf_t, dlclipnode_t)
const SIZEOF_DL2NODE = 44; // int planenum, int children[2], float mins[3], float maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL2LEAF = 44; // int contents, int visofs, float mins[3], float maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]
const SIZEOF_DLCLIPNODE = 12; // int planenum, int children[2]
// 2PSB (Ironwail bspfile.h dl1node_t, dl1leaf_t): BSP2's int fields with short bounds
const SIZEOF_DL1NODE = 32; // int planenum, int children[2], short mins[3], short maxs[3], unsigned int firstface, unsigned int numfaces
const SIZEOF_DL1LEAF = 32; // int contents, int visofs, short mins[3], short maxs[3], unsigned int firstmarksurface, unsigned int nummarksurfaces, byte ambient_level[4]

const SIZEOF_DPLANE = 20; // float normal[3], float dist, int type

/** On-disk byte size of a `DModel` entry in `LUMP_MODELS`. */
export const SIZEOF_DMODEL: number = 64; // float mins[3], maxs[3], origin[3], int headnode[4], int visleafs, int firstface, int numfaces

/**
 * Validates that a lump's `[fileofs, fileofs + filelen]` span falls within
 * `bytes.byteLength` before reading, raising `comHostError` instead of letting
 * typed arrays throw a raw `RangeError`.
 */
export function validateLumpBounds(
  bytes: Uint8Array,
  lump: Lump,
  caller: string,
  modName: string,
): void {
  if (
    lump.fileofs < 0 ||
    lump.filelen < 0 ||
    lump.fileofs + lump.filelen > bytes.byteLength
  ) {
    comHostError(caller + ": lump out of bounds in " + modName);
  }
}

/**
 * Decodes `LUMP_PLANES` (`Mod_LoadPlanes`). The C allocates twice the planes
 * and never uses the second half.
 */
export function loadPlanes(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DPLANE !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DPLANE;
  const view = ctx.view;
  const out = new PlaneTable(count);

  loadmodel.planes = out;
  loadmodel.numplanes = count;

  for (let i = 0; i < count; i++) {
    const base = fileofs + i * SIZEOF_DPLANE;
    for (let j = 0; j < 3; j++) {
      out.normal[i * 3 + j] = view.getFloat32(base + j * 4, true);
    }
    out.dist[i] = view.getFloat32(base + 12, true);
    out.type[i] = view.getInt32(base + 16, true);
  }
}

/** Decodes `LUMP_VISIBILITY` into `ctx.mod.visdata` (`Mod_LoadVisibility`). */
export function loadVisibility(ctx: BspLoadContext, lump: Lump): void {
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
 * (`Mod_LoadLeafs` / Ironwail `_S`, `_L1`, `_L2`), sizes the reusable PVS buffers, and flags underwater surfaces.
 */
export function loadLeafs(
  ctx: BspLoadContext,
  lump: Lump,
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
      return assertNever(ctx.format);
  }

  validateLumpBounds(source, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;

  // Deliberate deviation: QuakeSpasm's BSP29 limit check (the C has none),
  // raised with Host_Error as Ironwail does so a bad map isn't fatal.
  // BSP2 and 2PSB leafs have none, as in Ironwail.
  if (ctx.format === BSP_FORMAT_29 && count > MAX_MAP_LEAFS) {
    comHostError(
      "Mod_LoadLeafs: " + count + " leafs exceeds limit of " + MAX_MAP_LEAFS +
        ".",
    );
  }

  const view = source === ctx.bytes ?
    ctx.view :
    new DataView(source.buffer, source.byteOffset, source.byteLength);
  const out = new LeafTable(count, modHasUploader());
  const minmaxs = out.minmaxs;

  loadmodel.leafs = out;
  loadmodel.numleafs = count;

  // size the PVS rows now so modLeafPVS never allocates per frame
  modAllocVisBuffers(count);

  const marksurfaces = loadmodel.marksurfaces;
  const nummarksurfaces = marksurfaces !== null ? marksurfaces.length : 0;
  const surfflags = loadmodel.surfaces !== null ?
    loadmodel.surfaces.flags :
    null;

  for (let i = 0; i < count; i++) {
    const base = fileofs + i * size;

    let first: number;
    let num: number;
    let ambientofs: number;
    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
        for (let j = 0; j < 3; j++) {
          minmaxs[i * 6 + j] = view.getFloat32(base + 8 + j * 4, true);
          minmaxs[i * 6 + 3 + j] = view.getFloat32(base + 20 + j * 4, true);
        }
        first = view.getUint32(base + 32, true);
        num = view.getUint32(base + 36, true);
        ambientofs = 40;
        break;
      case BSP_FORMAT_2PSB:
        for (let j = 0; j < 3; j++) {
          minmaxs[i * 6 + j] = view.getInt16(base + 8 + j * 2, true);
          minmaxs[i * 6 + 3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        first = view.getUint32(base + 20, true);
        num = view.getUint32(base + 24, true);
        ambientofs = 28;
        break;
      case BSP_FORMAT_29:
        for (let j = 0; j < 3; j++) {
          minmaxs[i * 6 + j] = view.getInt16(base + 8 + j * 2, true);
          minmaxs[i * 6 + 3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        first = view.getUint16(base + 20, true);
        num = view.getUint16(base + 22, true);
        ambientofs = 24;
        break;
      default:
        return assertNever(ctx.format);
    }

    const contents = view.getInt32(base, true);
    out.contents[i] = contents;

    // Deliberate deviation: QuakeSpasm and Ironwail don't check the range and
    // read past the marksurfaces; a 32-bit BSP2/2PSB count would spin the
    // render loops for billions of iterations
    if (first + num > nummarksurfaces) {
      comHostError(
        "Mod_LoadLeafs: leaf " + i + " has bad marksurfaces in " +
          loadmodel.name,
      );
    }
    out.firstmarksurface[i] = first;
    out.nummarksurfaces[i] = num;

    const visofs = view.getInt32(base + 4, true);
    if (visofs >= 0 && loadmodel.visdata !== null) {
      out.visofs[i] = visofs;
    }

    for (let j = 0; j < NUM_AMBIENTS; j++) {
      out.ambientSoundLevel[i * NUM_AMBIENTS + j] =
        source[base + ambientofs + j];
    }

    if (marksurfaces === null || surfflags === null) continue;
    for (let j = first; j < first + num; j++) {
      const surf = marksurfaces[j];
      // gl underwater warp
      if (contents !== CONTENTS_EMPTY) surfflags[surf] |= SURF_UNDERWATER;
      if ((surfflags[surf] & SURF_DRAWTURB) !== 0) out.liquid[i] = 1;
    }
  }
}

// What checkTree has seen of a node: on the path from the root with its next
// child to follow (TREE_FRONT + 1 is the back one), or done with
const TREE_NEW = 0;
const TREE_FRONT = 1;
const TREE_LEAVE = 3;
const TREE_DONE = 4;

/**
 * Refuses a tree in which a walk from one of `roots` never ends (a child leads
 * back to a node above it) or leaves the tree (a child at or past `count`).
 * Node `n`'s children are `front[n * stride]` and `back[n * stride]`; a
 * negative one ends the walk. Two parents may share a child only with
 * `mayShare`: a walk that takes both sides of a node takes every path down to a
 * shared one, twice as many at each such node. Nodes that no root reaches
 * aren't read, and a root outside a tree that has nodes is left alone (a
 * mod's brush model may name one; a walk of it is a Host_Error, see
 * svHullHooks.badNode); any root of an
 * empty tree is refused unless `emptyOk` (the hull is then a Host_Error when
 * walked). Linear in
 * `count`, and iterative: a damaged map's tree can be as deep as it is large.
 *
 * Deliberate deviation: no reference checks this. They hang in their hull walks
 * or overflow the stack in `Mod_SetParent`.
 */
function checkTree(
  front: Int32Array,
  back: Int32Array,
  stride: number,
  count: number,
  roots: ArrayLike<number>,
  errPrefix: string,
  name: string,
  mayShare: boolean,
  emptyOk = false,
): void {
  const state = new Uint8Array(count);
  const path = new Int32Array(count);
  const claimed = mayShare ? null : new Uint8Array(count);

  for (let r = 0; r < roots.length; r++) {
    const root = roots[r];
    if (count === 0 && root >= 0 && !emptyOk) {
      comHostError(errPrefix + ": no nodes in " + name);
    }
    if (root < 0 || root >= count || state[root] !== TREE_NEW) continue;
    state[root] = TREE_FRONT;
    path[0] = root;
    let depth = 1;

    while (depth > 0) {
      const node = path[depth - 1];
      const next = state[node];
      if (next === TREE_LEAVE) {
        state[node] = TREE_DONE;
        depth--;
        continue;
      }
      state[node] = next + 1;

      const child = (next === TREE_FRONT ? front : back)[node * stride];
      if (child < 0) continue;
      if (child >= count) {
        comHostError(errPrefix + ": bad child " + child + " in " + name);
      }
      if (state[child] !== TREE_NEW && state[child] !== TREE_DONE) {
        comHostError(errPrefix + ": looping tree in " + name);
      }
      // not the state: a root seen first has no parent yet
      if (claimed !== null) {
        if (claimed[child] !== 0) {
          comHostError(
            errPrefix + ": node " + child + " has two parents in " + name,
          );
        }
        claimed[child] = 1;
      }
      if (state[child] === TREE_NEW) {
        state[child] = TREE_FRONT;
        path[depth++] = child;
      }
    }
  }
}

/** `checkTree` for the BSP nodes */
function checkNodes(
  nodes: NodeTable,
  roots: ArrayLike<number>,
  name: string,
): void {
  const { children } = nodes;
  checkTree(
    children,
    children.subarray(1),
    2,
    nodes.length,
    roots,
    "Mod_LoadNodes",
    name,
    false,
  );
}

/**
 * Links each node and leaf below node 0 to its parent (`Mod_SetParent`), node
 * 0's being -1. A server stores nothing. The tree must have passed
 * `checkNodes`, so that each node is reached once. Iterative, where the C
 * recurses: a damaged map's chain of nodes can be as deep as it is large.
 */
function setParent(nodes: NodeTable, leafs: LeafTable): void {
  const { children } = nodes;
  // child numbers still to link (`~leaf` when negative), and their parents;
  // each node adds two and takes one away
  const pending = new Int32Array(nodes.length + 1);
  const parents = new Int32Array(nodes.length + 1);
  parents[0] = -1;
  let top = 1;

  while (top > 0) {
    const node = pending[--top];
    const parent = parents[top];
    if (node < 0) {
      leafs.parent[~node] = parent;
      continue;
    }
    nodes.parent[node] = parent;
    // the front child last, to link it first as the C does: a leaf under
    // several nodes keeps the parent linked last
    pending[top] = children[node * 2 + 1];
    parents[top++] = node;
    pending[top] = children[node * 2];
    parents[top++] = node;
  }
}

/**
 * Decodes `LUMP_NODES` (`Mod_LoadNodes` / Ironwail `_S`, `_L1`, `_L2`) and
 * links the parents via `setParent`.
 */
export function loadNodes(ctx: BspLoadContext, lump: Lump): void {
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
      return assertNever(ctx.format);
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const out = new NodeTable(count, modHasUploader());
  const { minmaxs, children } = out;

  loadmodel.nodes = out;
  loadmodel.numnodes = count;

  const planes = loadmodel.planes;
  const leafs = loadmodel.leafs;
  if (count > 0 && (planes === null || leafs === null)) {
    comHostError("Mod_LoadNodes: missing planes or leafs in " + loadmodel.name);
  }
  // a child that is a leaf is read from the leafs, whose first is the solid one
  if (count > 0 && loadmodel.numleafs === 0) {
    comHostError("Mod_LoadNodes: no leafs in " + loadmodel.name);
  }

  for (let i = 0; i < count; i++) {
    const base = fileofs + i * size;

    const planenum = view.getInt32(base, true);
    if (planes !== null) {
      // Deliberate deviation: Mod_LoadClipnodes' check, which the C's
      // Mod_LoadNodes lacks (it points past the planes)
      if (planenum < 0 || planenum >= loadmodel.numplanes) {
        comHostError(
          "Mod_LoadNodes: planenum out of bounds in " + loadmodel.name,
        );
      }
      out.setPlane(i, planes, planenum);
    }

    let firstsurface: number;
    let numsurfaces: number;

    switch (ctx.format) {
      case BSP_FORMAT_BSP2:
      case BSP_FORMAT_2PSB: {
        if (ctx.format === BSP_FORMAT_BSP2) {
          for (let j = 0; j < 3; j++) {
            minmaxs[i * 6 + j] = view.getFloat32(base + 12 + j * 4, true);
            minmaxs[i * 6 + 3 + j] = view.getFloat32(base + 24 + j * 4, true);
          }
          firstsurface = view.getUint32(base + 36, true);
          numsurfaces = view.getUint32(base + 40, true);
        } else {
          for (let j = 0; j < 3; j++) {
            minmaxs[i * 6 + j] = view.getInt16(base + 12 + j * 2, true);
            minmaxs[i * 6 + 3 + j] = view.getInt16(base + 18 + j * 2, true);
          }
          firstsurface = view.getUint32(base + 24, true);
          numsurfaces = view.getUint32(base + 28, true);
        }

        // Ironwail: _L1 takes child 0 as a node, _L2 as leaf -1 - 0 (leaf 0)
        const firstnode = ctx.format === BSP_FORMAT_2PSB ? 0 : 1;
        for (let j = 0; j < 2; j++) {
          let c = view.getInt32(base + 4 + j * 4, true);
          if (c >= firstnode && c < count) {
            children[i * 2 + j] = c;
          } else {
            c = -1 - c; // C: 0xffffffff - p; -1 is leaf 0
            if (c < 0 || c >= loadmodel.numleafs) {
              conPrintf(
                "Mod_LoadNodes: invalid leaf index " + c +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              c = 0; // map it to the solid leaf
            }
            children[i * 2 + j] = ~c;
          }
        }
        break;
      }
      case BSP_FORMAT_29: {
        for (let j = 0; j < 3; j++) {
          minmaxs[i * 6 + j] = view.getInt16(base + 8 + j * 2, true);
          minmaxs[i * 6 + 3 + j] = view.getInt16(base + 14 + j * 2, true);
        }
        firstsurface = view.getUint16(base + 20, true);
        numsurfaces = view.getUint16(base + 22, true);

        for (let j = 0; j < 2; j++) {
          // Deliberate deviation (QuakeSpasm Mod_LoadNodes_S): read the child
          // unsigned so maps with more than 32767 nodes, or leafs past
          // 32767, load. The C reads a signed short.
          let p = view.getUint16(base + 4 + j * 2, true);
          if (p < count) {
            children[i * 2 + j] = p;
          } else {
            p = 65535 - p; // note this uses 65535 intentionally, -1 is leaf 0
            if (p >= loadmodel.numleafs) {
              conPrintf(
                "Mod_LoadNodes: invalid leaf index " + p +
                  " (file has only " + loadmodel.numleafs + " leafs)\n",
              );
              p = 0; // map it to the solid leaf
            }
            children[i * 2 + j] = ~p;
          }
        }
        break;
      }
      default:
        return assertNever(ctx.format);
    }

    // Deliberate deviation: as loadLeafs' marksurfaces, QuakeSpasm and
    // Ironwail don't check the range, and the renderer reads past the faces
    if (firstsurface + numsurfaces > loadmodel.numsurfaces) {
      comHostError(
        "Mod_LoadNodes: node " + i + " has bad surfaces in " + loadmodel.name,
      );
    }

    out.firstsurface[i] = firstsurface;
    out.numsurfaces[i] = numsurfaces;
  }

  if (count > 0 && leafs !== null) {
    checkNodes(out, [0], loadmodel.name);
    setParent(out, leafs);
  }
}

/**
 * Decodes `LUMP_CLIPNODES` (`Mod_LoadClipnodes`) into the one
 * `HullTree` that collision hulls 1 (player) and 2 (shambler) share.
 */
export function loadClipnodes(ctx: BspLoadContext, lump: Lump): void {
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
      return assertNever(ctx.format);
  }

  validateLumpBounds(ctx.bytes, lump, errPrefix, loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % size !== 0) {
    comHostError(errPrefix + ": funny lump size in " + loadmodel.name);
  }

  const count = filelen / size;
  const view = ctx.view;
  const planes = loadmodel.planes;
  const tree = new HullTree(count);

  loadmodel.numclipnodes = count;

  // hull 1 - player standing
  tree.file = loadmodel.name;
  const hull1 = loadmodel.hulls[1];
  hull1.tree = tree;
  hull1.firstclipnode = 0;
  hull1.lastclipnode = count - 1;
  hull1.clipMins[0] = -16;
  hull1.clipMins[1] = -16;
  hull1.clipMins[2] = -24;
  hull1.clipMaxs[0] = 16;
  hull1.clipMaxs[1] = 16;
  hull1.clipMaxs[2] = 32;

  // hull 2 - shambler
  const hull2 = loadmodel.hulls[2];
  hull2.tree = tree;
  hull2.firstclipnode = 0;
  hull2.lastclipnode = count - 1;
  hull2.clipMins[0] = -32;
  hull2.clipMins[1] = -32;
  hull2.clipMins[2] = -24;
  hull2.clipMaxs[0] = 32;
  hull2.clipMaxs[1] = 32;
  hull2.clipMaxs[2] = 64;

  for (let i = 0; i < count; i++) {
    const base = fileofs + i * size;
    const planenum = view.getInt32(base, true);
    let child0: number;
    let child1: number;

    // Deliberate deviation (QuakeSpasm Mod_LoadClipnodes): bounds check,
    // with Host_Error as Ironwail has it
    if (planenum < 0 || planenum >= loadmodel.numplanes) {
      comHostError(
        "Mod_LoadClipnodes: planenum out of bounds in " + loadmodel.name,
      );
    }

    switch (ctx.format) {
      case BSP_FORMAT_29:
        // Deliberate deviation (QuakeSpasm): read the children unsigned so
        // maps with more than 32767 clipnodes load; values at or past count
        // are contents (-1 to -15) once 65536 is taken off.
        child0 = view.getUint16(base + 4, true);
        child1 = view.getUint16(base + 6, true);
        if (child0 >= count) {
          child0 -= 65536;
        }
        if (child1 >= count) {
          child1 -= 65536;
        }
        break;
      case BSP_FORMAT_2PSB:
      case BSP_FORMAT_BSP2:
        // checked by loadSubmodels, which knows the roots: Ironwail has no
        // bounds check ("Spike: FIXME")
        child0 = view.getInt32(base + 4, true);
        child1 = view.getInt32(base + 8, true);
        break;
      default:
        return assertNever(ctx.format);
    }

    tree.setNode(i, planes!, planenum, child0, child1);
  }
}

/**
 * Decodes `LUMP_ENTITIES` into `ctx.mod.entities` (`Mod_LoadEntities`),
 * preferring a QuakeSpasm external `.ent` / `@<crc>.ent` file when
 * `external_ents` is non-zero.
 */
export function loadEntities(ctx: BspLoadContext, lump: Lump): void {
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

/** Decodes `LUMP_MODELS` into `DModel` submodel headers (`Mod_LoadSubmodels`). */
export function loadSubmodels(ctx: BspLoadContext, lump: Lump): void {
  const loadmodel = ctx.mod;
  validateLumpBounds(ctx.bytes, lump, "MOD_LoadBmodel", loadmodel.name);

  const fileofs = lump.fileofs;
  const filelen = lump.filelen;
  if (filelen % SIZEOF_DMODEL !== 0) {
    comHostError("MOD_LoadBmodel: funny lump size in " + loadmodel.name);
  }

  const count = filelen / SIZEOF_DMODEL;
  if (count > MAX_SUBMODELS) {
    comHostError(
      "Mod_LoadSubmodels: " + count + " submodels in " + loadmodel.name +
        " (max " + MAX_SUBMODELS + ")",
    );
  }
  const view = ctx.view;
  const out = new Array<DModel>(count);

  loadmodel.submodels = out;
  loadmodel.numsubmodels = count;
  const numsurfaces = loadmodel.numsurfaces;

  for (let i = 0; i < count; i++) {
    const sm = new DModel();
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
      comHostError(
        "Mod_LoadSubmodels: submodel " + i + " has bad surfaces in " +
          loadmodel.name,
      );
    }

    out[i] = sm;
  }

  checkSubmodelTrees(loadmodel, out);
}

/**
 * Checks the trees that the submodels' hulls walk, once `loadNodes` and
 * `loadClipnodes` have run. Hulls 1 and 2 share the clipnodes; hull 3 has no
 * tree, so its `headnode` is never read.
 */
function checkSubmodelTrees(
  loadmodel: BspLoadContext["mod"],
  submodels: DModel[],
): void {
  const { nodes, name } = loadmodel;
  if (nodes !== null) {
    checkNodes(nodes, submodels.map((sm) => sm.headnode[0]), name);
  }

  const tree = loadmodel.hulls[1].tree;
  if (tree !== null) {
    // without submodels the hulls keep root 0
    const roots = submodels.length === 0 ? [0] : submodels.flatMap(
      (sm) => [sm.headnode[1], sm.headnode[2]],
    );
    checkTree(
      tree.child0,
      tree.child1,
      1,
      loadmodel.numclipnodes,
      roots,
      "Mod_LoadClipnodes",
      name,
      true,
      // a compiler's -noclip leaves no clipnodes, and the headnodes at 0: a
      // brush model that is only drawn or touched never walks them, and one
      // that is walked is a Host_Error there (svHullHooks.badNode)
      true,
    );
  }
}
