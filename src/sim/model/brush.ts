/**
 * Quake `.bsp` brush model loader orchestrator (`modLoadBrushModel`),
 * point-hull builder (`modMakeHull0`), liquid-visibility detector
 * (`modCheckWaterVis`), and bounding-sphere helper (`RadiusFromBounds`).
 *
 * Delegates BSPX directory parsing to `bsp_bspx.ts`, external `.lit`/`.ent`/
 * `.vis`/texture overrides to `bsp_external.ts`, geometry/texture/face lump
 * decoding to `bsp_geometry.ts`, and tree/visibility/hull/submodel lump
 * decoding to `bsp_tree.ts`. Textures, sky layers, and warp polygons are
 * uploaded through `mod_shared.ts` (`gl_model_upload.ts`); this module does
 * not import `three`.
 *
 * Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c; Quakespasm-Spiked Quake/gl_model.c
 *
 * @module
 */

import {
  BSP2VERSION_2PSB,
  BSP2VERSION_BSP2,
  BSPVERSION,
  BSPVERSION_QUAKE64,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  HEADER_LUMPS,
  LUMP_CLIPNODES,
  LUMP_EDGES,
  LUMP_ENTITIES,
  LUMP_FACES,
  LUMP_LEAFS,
  LUMP_LIGHTING,
  LUMP_MARKSURFACES,
  LUMP_MODELS,
  LUMP_NODES,
  LUMP_PLANES,
  LUMP_SURFEDGES,
  LUMP_TEXINFO,
  LUMP_TEXTURES,
  LUMP_VERTEXES,
  LUMP_VISIBILITY,
  MAX_MAP_HULLS,
} from "./bspfile.ts";
import { sysError } from "../../platform/sys.ts";
import { comHostError } from "../../net/sizebuf.ts";
import { conDPrintf } from "../../console/print.ts";
import { vectorCopy, vectorLength } from "../mathlib.ts";
import {
  DClipNode,
  isLeafNode,
  type MLeaf,
  type MNode,
  mod_brush,
  type Model,
  type MPlane,
  SURF_DRAWLAVA,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWWATER,
} from "./types.ts";
import { modDecompressVis, modFindName, modGetNoVis } from "./known.ts";
import { modelState } from "./model_state.ts";
import {
  BSP_FORMAT_29,
  BSP_FORMAT_2PSB,
  BSP_FORMAT_BSP2,
  type BspFormat,
  type BspLoadContext,
  type Lump,
  parseBspxTable,
} from "./bsp_bspx.ts";
import { loadVisibilityExternal } from "./bsp_external.ts";
import {
  loadEdges,
  loadFaces,
  loadLighting,
  loadMarksurfaces,
  loadSurfedges,
  loadTexinfo,
  loadTextures,
  loadVertexes,
} from "./bsp_geometry.ts";
import {
  loadClipnodes,
  loadEntities,
  loadLeafs,
  loadNodes,
  loadPlanes,
  loadSubmodels,
  loadVisibility,
  SIZEOF_DMODEL,
} from "./bsp_tree.ts";

const BSP_HEADER_SIZE = 4 + HEADER_LUMPS * 8;
const SURF_DRAWLIQUIDS = SURF_DRAWWATER | SURF_DRAWTELE | SURF_DRAWSLIME |
  SURF_DRAWLAVA;

// Pre-allocated float32 scratch for RadiusFromBounds (Golden Rule #4); preserves
// exact float32 rounding without allocating per submodel.
const radiusCorner = new Float32Array(3);

/**
 * Duplicates the BSP drawing tree (`mod.nodes`) as point-collision `hulls[0]`
 * . Uses pre-built index maps instead of
 * quadratic `indexOf` scans.
 * @see WinQuake/gl_model.c Mod_MakeHull0
 */
function modMakeHull0(mod: Model): void {
  const hull = mod.hulls[0];
  const nodes = mod.nodes;
  const planes = mod.planes;
  if (nodes === null || planes === null) {
    return;
  }

  const count = mod.numnodes;
  const out = new Array<DClipNode>(count);

  hull.clipnodes = out;
  hull.firstclipnode = 0;
  hull.lastclipnode = count - 1;
  hull.planes = planes;

  // C gets these indices by pointer subtraction (in->plane - planes,
  // child - nodes). indexOf per node is quadratic, which a map near the
  // raised limits makes slow, so look them up from maps built once.
  const planenums = new Map<MPlane | null, number>();
  for (let i = 0; i < planes.length; i++) {
    planenums.set(planes[i], i);
  }
  const nodenums = new Map<MNode | MLeaf, number>();
  for (let i = 0; i < count; i++) {
    nodenums.set(nodes[i], i);
  }

  const slab = new ArrayBuffer(count * 8);
  for (let i = 0; i < count; i++) {
    const cn = new DClipNode(slab, i * 8);
    const node = nodes[i];

    const planenum = planenums.get(node.plane);
    cn.planenum = planenum !== undefined ? planenum : -1;

    for (let j = 0; j < 2; j++) {
      const child = node.children[j];
      if (child === null) {
        cn.children[j] = -1;
      } else if (isLeafNode(child)) {
        cn.children[j] = child.contents;
      } else {
        const nodenum = nodenums.get(child);
        cn.children[j] = nodenum !== undefined ? nodenum : -1;
      }
    }

    out[i] = cn;
  }
}

/**
 * Determines which liquid types the map's PVS allows seeing through
 * (`Quakespasm-Spiked` / `Ironwail` `gl_model.c` `Mod_CheckWaterVis`), storing
 * the resulting `SURF_DRAW*` bitmask on `mod.contentstransparent`. Liquid types
 * absent from the world count as transparent so submodel liquids work.
 * @see Ironwail Quake/gl_model.c Mod_CheckWaterVis
 */
function modCheckWaterVis(mod: Model): void {
  const submodels = mod.submodels;
  // clamped to the loaded leafs, so a bad visleafs count can't read past them
  const numclusters = mod.numsubmodels > 0 && submodels !== null ?
    Math.min(submodels[0].visleafs, mod.numleafs - 1) :
    0;
  let contentfound = 0;
  let contenttransparent = 0;
  let hascontents = 0;

  if (modGetNoVis() !== 0) {
    // all can be
    mod.contentstransparent = SURF_DRAWLIQUIDS;
    return;
  }

  const leafs = mod.leafs;
  if (leafs === null) {
    mod.contentstransparent = SURF_DRAWLIQUIDS;
    return;
  }

  // pvs is 1-based. leaf 0 sees all (the solid leaf).
  // leaf 0 has no pvs, and does not appear in other leafs either.
  for (let i = 0; i < numclusters; i++) {
    const leaf = leafs[i + 1];
    let contenttype = 0;
    if (leaf.contents < 0) {
      hascontents |= 1 << -leaf.contents;
    }
    if (leaf.contents === CONTENTS_WATER) {
      if (
        (contenttransparent & (SURF_DRAWWATER | SURF_DRAWTELE)) ===
          (SURF_DRAWWATER | SURF_DRAWTELE)
      ) {
        continue;
      }
      // loadLeafs gave every leaf its slice, so this always passes
      if (leaf.firstmarksurface !== 0) {
        for (let j = 0; j < leaf.nummarksurfaces; j++) {
          const surf = leaf.firstmarksurface[j];
          if ((surf.flags & (SURF_DRAWWATER | SURF_DRAWTELE)) !== 0) {
            contenttype = surf.flags & (SURF_DRAWWATER | SURF_DRAWTELE);
            break;
          }
        }
      }

      // it's possible that this leaf has no surfaces in it, turb or otherwise
      if (contenttype === 0) {
        continue;
      }
    } else if (leaf.contents === CONTENTS_SLIME) {
      contenttype = SURF_DRAWSLIME;
    } else if (leaf.contents === CONTENTS_LAVA) {
      contenttype = SURF_DRAWLAVA;
    } else {
      continue;
    }

    if ((contenttransparent & contenttype) !== 0) {
      continue; // found one of this type already
    }

    contentfound |= contenttype;
    // Deliberate deviation: Ironwail runs this before the submodel loop
    // sets numleafs to visleafs, so its rows are sized from every leaf
    // and decoding runs on into the next leaf's data, clamped silently.
    // Size the row from the vis clusters, as modLeafPVS later does. The
    // bytes read below are the same either way.
    const vis = modDecompressVis(
      leaf.compressedVis,
      leaf.compressedVisOffset,
      mod,
      numclusters,
    );
    search: for (let j = 0; j < (numclusters + 7) >> 3; j++) {
      if (vis[j] === 0) continue;
      for (let k = 0; k < 8; k++) {
        if ((vis[j] & (1 << k)) === 0) continue;
        const other = leafs[(j << 3) + k + 1];
        if (other !== undefined && leaf.contents !== other.contents) {
          contenttransparent |= contenttype;
          break search;
        }
      }
    }
  }

  if (contenttransparent === 0) {
    // no liquid leaf saw a non-liquid leaf; only say so if there is liquid
    if (
      (hascontents &
        ((1 << -CONTENTS_WATER) | (1 << -CONTENTS_SLIME) |
          (1 << -CONTENTS_LAVA))) !== 0
    ) {
      conDPrintf(mod.name + " is not watervised\n");
    }
  }

  // any types that we didn't find are assumed to be transparent
  mod.contentstransparent = contenttransparent |
    (~contentfound & SURF_DRAWLIQUIDS);
}

/**
 * Computes the bounding sphere radius from axis-aligned `mins` and `maxs`
 * . Uses a module-level `Float32Array`
 * scratch vector to avoid per-submodel allocations while preserving float32
 * rounding.
 * @see WinQuake/gl_model.c RadiusFromBounds
 */
export function radiusFromBounds(
  mins: ArrayLike<number>,
  maxs: ArrayLike<number>,
): number {
  for (let i = 0; i < 3; i++) {
    const absMin = Math.abs(mins[i]);
    const absMax = Math.abs(maxs[i]);
    radiusCorner[i] = absMin > absMax ? absMin : absMax;
  }

  return vectorLength(radiusCorner);
}

/** Maps a BSP header magic version integer to a closed `BspFormat` discriminant. */
function parseBspFormat(version: number, modName: string): BspFormat {
  switch (version) {
    case BSPVERSION:
    // QuakeSpasm: the lumps are BSP29's; textures and lighting differ
    case BSPVERSION_QUAKE64:
      return BSP_FORMAT_29;
    case BSP2VERSION_2PSB:
      return BSP_FORMAT_2PSB;
    case BSP2VERSION_BSP2:
      return BSP_FORMAT_BSP2;
    default:
      sysError(
        "Mod_LoadBrushModel: " + modName +
          " has unsupported version number (" + version + ")",
      );
  }
}

/**
 * Parses a Quake `.bsp` (BSP29, RMQ `2PSB`, `BSP2` or Quake 64) into `mod`
 * and its `*1..*N` brush submodels (`WinQuake/gl_model.c` / `Ironwail`
 * `Mod_LoadBrushModel`). Validates the header and every lump's byte range,
 * synchronizes `modelState.loadmodel` for `gl_model_upload.ts` hooks in a
 * `try`/`finally` block, and preserves the exact C lump load order.
 * @see WinQuake/gl_model.c Mod_LoadBrushModel
 */
export function modLoadBrushModel(mod: Model, buffer: ArrayBuffer): void {
  if (buffer.byteLength < BSP_HEADER_SIZE) {
    comHostError(
      "Mod_LoadBrushModel: " + mod.name + " is truncated (" +
        buffer.byteLength + " bytes)",
    );
  }

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Deliberate deviation (Ironwail Mod_LoadBrushModel): BSP2 and 2PSB load
  // as well as BSP29 (see BSP2VERSION_BSP2 and BSP2VERSION_2PSB in
  // bspfile.ts). Edges, faces, marksurfaces and clipnodes are the same in
  // both; nodes and leafs differ.
  const version = view.getInt32(0, true);
  const format = parseBspFormat(version, mod.name);
  mod.bspversion = version;

  // Read lump directory: version (4 bytes) + HEADER_LUMPS * 2 ints (fileofs, filelen)
  const lumps = new Array<Lump>(HEADER_LUMPS);
  for (let i = 0; i < HEADER_LUMPS; i++) {
    lumps[i] = {
      fileofs: view.getInt32(4 + i * 8, true),
      filelen: view.getInt32(4 + i * 8 + 4, true),
    };
  }

  const bspxLumps = parseBspxTable(bytes, view, lumps, mod.name, conDPrintf);
  const ctx: BspLoadContext = { mod, bytes, view, format, lumps, bspxLumps };

  // Keep modelState.loadmodel synchronized for gl_model_upload.ts hooks
  // (glLoadTexture, modInitSkyHook, modSubdivideSurfaceHook,
  // modPolyForUnlitSurfaceHook, external textures).
  const prevLoadModel = modelState.loadmodel;
  modelState.loadmodel = mod;
  try {
    mod.type = mod_brush;
    mod.viswarn = false;

    // load into heap (order matters! same as original C code)
    loadVertexes(ctx, lumps[LUMP_VERTEXES]);
    loadEdges(ctx, lumps[LUMP_EDGES]);
    loadSurfedges(ctx, lumps[LUMP_SURFEDGES]);
    loadTextures(ctx, lumps[LUMP_TEXTURES]);
    loadLighting(ctx, lumps[LUMP_LIGHTING]);
    loadPlanes(ctx, lumps[LUMP_PLANES]);
    loadTexinfo(ctx, lumps[LUMP_TEXINFO]);
    // earlier than id, as Quakespasm-Spiked: Mod_LoadFaces reads worldspawn
    loadEntities(ctx, lumps[LUMP_ENTITIES]);
    loadFaces(ctx, lumps[LUMP_FACES]);
    loadMarksurfaces(ctx, lumps[LUMP_MARKSURFACES]);

    // QuakeSpasm: BSP29 only. Peek dmodel_t 0's visleafs for the leaf count check.
    const modelLump = lumps[LUMP_MODELS];
    const worldVisleafs = modelLump.fileofs >= 0 &&
        modelLump.filelen >= SIZEOF_DMODEL &&
        modelLump.fileofs + SIZEOF_DMODEL <= bytes.byteLength ?
      view.getInt32(modelLump.fileofs + 52, true) :
      0;
    const externalVis = loadVisibilityExternal(ctx, worldVisleafs);
    if (externalVis !== null) {
      mod.visdata = new Uint8Array(externalVis.vis);
      loadLeafs(
        ctx,
        { fileofs: 0, filelen: externalVis.leafs.length },
        externalVis.leafs,
      );
    } else {
      loadVisibility(ctx, lumps[LUMP_VISIBILITY]);
      loadLeafs(ctx, lumps[LUMP_LEAFS]);
    }

    loadNodes(ctx, lumps[LUMP_NODES]);
    loadClipnodes(ctx, lumps[LUMP_CLIPNODES]);
    loadSubmodels(ctx, lumps[LUMP_MODELS]);

    modMakeHull0(mod);

    mod.numframes = 2; // regular and alternate animation

    modCheckWaterVis(mod);

    // set up the submodels (FIXME: this is confusing)
    const submodels = mod.submodels;
    if (submodels !== null) {
      let current = mod;
      for (let i = 0; i < current.numsubmodels; i++) {
        const bm = submodels[i];

        current.hulls[0].firstclipnode = bm.headnode[0];
        for (let j = 1; j < MAX_MAP_HULLS; j++) {
          current.hulls[j].firstclipnode = bm.headnode[j];
          current.hulls[j].lastclipnode = current.numclipnodes - 1;
        }

        current.firstmodelsurface = bm.firstface;
        current.nummodelsurfaces = bm.numfaces;

        vectorCopy(bm.maxs, current.maxs);
        vectorCopy(bm.mins, current.mins);

        current.radius = radiusFromBounds(current.mins, current.maxs);

        // Ironwail: "johnfitz -- correct physics cullboxes so that outlying
        // clip brushes on doors and stuff are handled right": the clip box
        // pfSetmodel gives a brush model starts as its hull 0 bounds (its
        // hull 1 pass, Mod_BoundsFromClipNode, is disabled there). Deviation:
        // Ironwail skips submodel 0 of the server's world, leaving it zero;
        // here every submodel gets one, as model loading doesn't know which
        // map the server runs.
        // @see Ironwail Quake/gl_model.c Mod_LoadBrushModel
        vectorCopy(current.maxs, current.clipmaxs);
        vectorCopy(current.mins, current.clipmins);

        current.numleafs = bm.visleafs;

        if (i < current.numsubmodels - 1) {
          // duplicate the basic information
          const name = "*" + (i + 1);
          const nextmodel = modFindName(name);

          // Copy all properties
          nextmodel.type = current.type;
          nextmodel.bspversion = current.bspversion;
          nextmodel.contentstransparent = current.contentstransparent; // C copies the whole struct
          nextmodel.numframes = current.numframes;
          nextmodel.synctype = current.synctype;
          nextmodel.flags = current.flags;
          vectorCopy(current.mins, nextmodel.mins);
          vectorCopy(current.maxs, nextmodel.maxs);
          nextmodel.radius = current.radius;
          nextmodel.clipbox = current.clipbox;
          vectorCopy(current.clipmins, nextmodel.clipmins);
          vectorCopy(current.clipmaxs, nextmodel.clipmaxs);
          nextmodel.firstmodelsurface = current.firstmodelsurface;
          nextmodel.nummodelsurfaces = current.nummodelsurfaces;
          nextmodel.numsubmodels = current.numsubmodels;
          nextmodel.submodels = current.submodels;
          nextmodel.numplanes = current.numplanes;
          nextmodel.planes = current.planes;
          nextmodel.numleafs = current.numleafs;
          nextmodel.leafs = current.leafs;
          nextmodel.numvertexes = current.numvertexes;
          nextmodel.vertexes = current.vertexes;
          nextmodel.numedges = current.numedges;
          nextmodel.edges = current.edges;
          nextmodel.numnodes = current.numnodes;
          nextmodel.nodes = current.nodes;
          nextmodel.numtexinfo = current.numtexinfo;
          nextmodel.texinfo = current.texinfo;
          nextmodel.numsurfaces = current.numsurfaces;
          nextmodel.surfaces = current.surfaces;
          nextmodel.numsurfedges = current.numsurfedges;
          nextmodel.surfedges = current.surfedges;
          nextmodel.numclipnodes = current.numclipnodes;
          nextmodel.clipnodes = current.clipnodes;
          nextmodel.nummarksurfaces = current.nummarksurfaces;
          nextmodel.marksurfaces = current.marksurfaces;
          for (let h = 0; h < MAX_MAP_HULLS; h++) {
            nextmodel.hulls[h].clipnodes = current.hulls[h].clipnodes;
            nextmodel.hulls[h].planes = current.hulls[h].planes;
            nextmodel.hulls[h].firstclipnode = current.hulls[h].firstclipnode;
            nextmodel.hulls[h].lastclipnode = current.hulls[h].lastclipnode;
            vectorCopy(
              current.hulls[h].clipMins,
              nextmodel.hulls[h].clipMins,
            );
            vectorCopy(
              current.hulls[h].clipMaxs,
              nextmodel.hulls[h].clipMaxs,
            );
          }

          nextmodel.numtextures = current.numtextures;
          nextmodel.textures = current.textures;
          nextmodel.visdata = current.visdata;
          nextmodel.lightdata = current.lightdata;
          nextmodel.litfile = current.litfile;
          nextmodel.haslitwater = current.haslitwater;
          nextmodel.lightgrid = current.lightgrid;
          nextmodel.entities = current.entities;
          nextmodel.needload = false;

          nextmodel.name = name;
          current = nextmodel;
        }
      }
    }
  } finally {
    modelState.loadmodel = prevLoadModel;
  }
}
