// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_world.c; WinQuake/sv_main.c
// The world's visibility, with no three.js (docs/design/stage-6-contracts.md,
// Visibility runs in the front-end): R_MarkLeaves with QuakeSpasm's fat PVS
// by a water portal, the PVS's surfaces as one byte each for the backend's
// batches, and R_RecursiveWorldNode, which walks the BSP front to back with
// frustum culling, chains the surfaces it reaches and stores the static
// entities of the leaves it reaches.
//
// Until the passes move (stage 6 PR 5) the backend calls these from
// world_surfaces.ts with its own state (rState), and the texture chains and
// the sky and water chains stay on the Quake structs for its draw.
import type { RenderFrame } from "../../platform/ports/render_port.ts";
import { MAX_VISEDICTS } from "../../sim/limits.ts";
import { dotProduct } from "../../sim/mathlib.ts";
import {
  CONTENTS_SOLID,
  PLANE_X,
  PLANE_Y,
  PLANE_Z,
} from "../../sim/model/bspfile.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import {
  type MLeaf,
  type MNode,
  type Model,
  type MSurface,
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  type Texture,
} from "../../sim/model/types.ts";
import { rStoreEfrags } from "./efrags.ts";
import { modelorg, rCullBox } from "./view_frustum.ts";

/** The view state the marking reads and advances (the backend's rState). */
export interface WorldVisState {
  rViewLeaf: MLeaf | null;
  rOldViewLeaf: MLeaf | null;
  rVisFrameCount: number;
  rFrameCount: number;
  /** A mirror's view keeps the main view's leaves. */
  mirror: boolean;
}

/** gl_texsort 0's chains and the surfaces it draws in walk order. */
export interface WorldChains {
  sky: MSurface | null;
  water: MSurface | null;
  /** The lit surfaces gl_texsort 0 draws one by one, in walk order. */
  readonly sequential: MSurface[];
  sequentialCount: number;
}

export const worldChains: WorldChains = {
  sky: null,
  water: null,
  sequential: [],
  sequentialCount: 0,
};

// ---------------------------------------------------------------------------
// Per map: each open leaf's surfaces, as indexes into the world's surfaces

let _visWorld: Model | null = null;
let _leafSurfFirst = new Int32Array(0); // per leaf + 1, into _leafSurfIndex
let _leafSurfIndex = new Int32Array(0);

/**
 * Lists each open leaf's surfaces by index, for the PVS's surface bytes.
 * Called when a map's world is built; the marking calls it for a world it
 * hasn't seen.
 */
export function worldVisLoad(worldmodel: Model): void {
  _visWorld = worldmodel;
  const surfaces = worldmodel.surfaces;
  const leafs = worldmodel.leafs;
  const numleafs = worldmodel.numleafs;
  _leafSurfFirst = new Int32Array(numleafs + 2);
  if (
    surfaces === null || surfaces === undefined || leafs === null ||
    leafs === undefined
  ) {
    _leafSurfIndex = new Int32Array(0);
    return;
  }

  const index = new Map<MSurface, number>();
  for (let i = 0; i < surfaces.length; i++) index.set(surfaces[i], i);

  let total = 0;
  for (let i = 1; i <= numleafs; i++) {
    if (rLeafHoldsSurfaces(leafs[i])) total += leafs[i].nummarksurfaces;
  }

  _leafSurfIndex = new Int32Array(total);
  let n = 0;
  for (let i = 1; i <= numleafs; i++) {
    _leafSurfFirst[i] = n;
    const leaf = leafs[i];
    if (!rLeafHoldsSurfaces(leaf)) continue;
    const marks = leaf.firstmarksurface as MSurface[]; // checked above
    for (let j = 0; j < leaf.nummarksurfaces; j++) {
      const k = index.get(marks[j]);
      if (k !== undefined) _leafSurfIndex[n++] = k;
    }
  }
  _leafSurfFirst[numleafs + 1] = n;
}

/** An open leaf with surfaces (firstmarksurface is 0 for none). */
function rLeafHoldsSurfaces(leaf: MLeaf | undefined): boolean {
  return leaf !== undefined && leaf.contents !== CONTENTS_SOLID &&
    leaf.firstmarksurface !== 0 && leaf.nummarksurfaces > 0;
}

/**
 * surfaceVisible from the leaves marked this vis frame: a surface is shown
 * when any open leaf holding it is (world_meshes.ts made one instance per
 * surface with all of its leaves).
 */
function worldSurfaceVisibility(
  worldmodel: Model,
  visframecount: number,
  surfaceVisible: Uint8Array,
): void {
  surfaceVisible.fill(0, 0, worldmodel.numsurfaces);
  const leafs = worldmodel.leafs!; // a loaded map has leafs
  for (let i = 1; i <= worldmodel.numleafs; i++) {
    if (leafs[i].visframe !== visframecount) continue;
    const end = _leafSurfFirst[i + 1];
    for (let j = _leafSurfFirst[i]; j < end; j++) {
      surfaceVisible[_leafSurfIndex[j]] = 1;
    }
  }
}

// ---------------------------------------------------------------------------
// R_MarkLeaves

// The fat PVS at a water portal: QuakeSpasm's fix for two GLQuake bugs, the
// world cut away behind a translucent surface (or at the waterline, with the
// 1/32 view offset, which can put the eye on the other side of the surface
// from the server's) and entities hanging in the void (Quake Info Pool bug
// list #127). QuakeSpasm and Ironwail (r_world.c R_MarkSurfaces) use the fat
// PVS of the view origin when the view leaf has a liquid surface
// ("nearwaterportal"); GLQuake's R_MarkLeaves, which this ported, never did.
let _portalLeaf: MLeaf | null = null;
let _portalResult = false;

/**
 * Whether the leaf holds a liquid surface (a water portal). Cached for the
 * last leaf asked about.
 * @see QuakeSpasm Quake/r_world.c R_MarkSurfaces nearwaterportal
 */
function rLeafNearWaterPortal(leaf: MLeaf): boolean {
  if (leaf === _portalLeaf) return _portalResult;
  let portal = false;
  const marks = leaf.firstmarksurface;
  if (marks !== 0) {
    for (let i = 0; i < leaf.nummarksurfaces; i++) {
      if ((marks[i].flags & SURF_DRAWTURB) !== 0) {
        portal = true;
        break;
      }
    }
  }
  _portalLeaf = leaf;
  _portalResult = portal;
  return portal;
}

let _fatpvs = new Uint8Array(4096);
let _fatbytes = 0;
// the fat PVS the leaves were last marked from, to skip marking again
let _lastfat = new Uint8Array(4096);
let _markleavesSolid = new Uint8Array(0);

/**
 * Adds the PVS of every leaf within 8 units of org to _fatpvs.
 * @see WinQuake/sv_main.c SV_AddToFatPVS
 */
function rAddToFatPVS(
  org: Float32Array,
  node: MNode | MLeaf,
  worldmodel: Model,
): void {
  while (true) {
    if (node.contents < 0) {
      if (node.contents !== CONTENTS_SOLID) {
        const pvs = modLeafPVS(node as MLeaf, worldmodel);
        for (let i = 0; i < _fatbytes; i++) _fatpvs[i] |= pvs[i];
      }
      return;
    }

    const plane = (node as MNode).plane!;
    const d = dotProduct(org, plane.normal) - plane.dist;
    if (d > 8) {
      node = (node as MNode).children[0]!;
    } else if (d < -8) {
      node = (node as MNode).children[1]!;
    } else {
      rAddToFatPVS(org, (node as MNode).children[0]!, worldmodel);
      node = (node as MNode).children[1]!;
    }
  }
}

/**
 * The inclusive or of the PVS of all leaves within 8 units of org, in
 * _fatpvs (_fatbytes bytes). The client's own copy of the server's: it has
 * no sv.worldmodel when it plays on a remote server.
 * @see WinQuake/sv_main.c SV_FatPVS
 */
function rFatPVS(org: Float32Array, worldmodel: Model): void {
  _fatbytes = (worldmodel.numleafs + 31) >> 3;
  if (_fatpvs.length < _fatbytes) {
    _fatpvs = new Uint8Array(_fatbytes);
    _lastfat = new Uint8Array(_fatbytes);
  }
  _fatpvs.fill(0, 0, _fatbytes);
  rAddToFatPVS(org, worldmodel.nodes![0], worldmodel);
}

/**
 * Marks the leaves the view leaf's PVS shows, and their parents, with a new
 * vis frame, and writes surfaceVisible. Returns false when the PVS is the
 * one already marked (the same leaf, or a mirror's view), and leaves both
 * as they were.
 * @see WinQuake/gl_rsurf.c R_MarkLeaves
 */
export function worldMarkLeaves(
  worldmodel: Model,
  st: WorldVisState,
  origin: Float32Array,
  novis: boolean,
  surfaceVisible: Uint8Array,
): boolean {
  if (worldmodel !== _visWorld) worldVisLoad(worldmodel);

  // The view origin's fat PVS depends on the origin, not only the leaf, so a
  // leaf with a liquid surface works it out every frame (a tree walk and an
  // or of a few PVSs) and marks again only when it changed.
  const portal = novis === false && st.rViewLeaf !== null &&
    rLeafNearWaterPortal(st.rViewLeaf);
  if (st.rOldViewLeaf === st.rViewLeaf && novis === false && !portal) {
    return false;
  }

  if (st.mirror) {
    // Mirror rendering - keep visibility from main view, don't update
    return false;
  }

  if (portal) {
    rFatPVS(origin, worldmodel);
    if (st.rOldViewLeaf === st.rViewLeaf) {
      let same = true;
      for (let i = 0; i < _fatbytes; i++) {
        if (_fatpvs[i] !== _lastfat[i]) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    _lastfat.set(_fatpvs.subarray(0, _fatbytes));
  }

  const visframecount = ++st.rVisFrameCount;
  st.rOldViewLeaf = st.rViewLeaf;

  let vis;
  if (portal) {
    vis = _fatpvs;
  } else if (novis || st.rViewLeaf === null) {
    // mark everything visible (also when rViewLeaf is null - player outside map)
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (_markleavesSolid.length < numBytes) {
      _markleavesSolid = new Uint8Array(numBytes);
    }

    _markleavesSolid.fill(0xff, 0, numBytes);
    vis = _markleavesSolid;
  } else {
    vis = modLeafPVS(st.rViewLeaf, worldmodel);
  }

  for (let i = 0; i < worldmodel.numleafs; i++) {
    if (vis[i >> 3] & (1 << (i & 7))) {
      // a loaded map has leafs
      let node: MNode | MLeaf | null = worldmodel.leafs![i + 1];
      if (node === null || node === undefined) continue;

      while (node) {
        if (node.visframe === visframecount) {
          break;
        }
        node.visframe = visframecount;
        node = node.parent;
      }
    }
  }

  worldSurfaceVisibility(worldmodel, visframecount, surfaceVisible);
  return true;
}

// ---------------------------------------------------------------------------
// R_RecursiveWorldNode

// One walk's inputs, set by worldWalk (no allocation per call)
let _walkWorld: Model | null = null;
let _walkFrame: RenderFrame | null = null;
let _walkFramecount = 0;
let _walkVisframe = 0;
let _walkMirrorTexture: Texture | null = null;
let _walkTexsort = true;

// Pre-allocated scratch for the cull box's maxs
const _cullBoxMaxs = new Float32Array(3);

/**
 * Walks the world from node, front to back from modelorg, with the view's
 * frustum (view_frustum.ts). It marks each reached leaf's surfaces with the
 * frame count, adds its static entities to frame's visedicts, and chains the
 * world's surfaces that face the view: by texture (gl_texsort 1, skipping
 * mirrorTexture, which the mirror's own view draws), or into worldChains.
 */
export function worldWalk(
  node: MNode | MLeaf | null,
  worldmodel: Model,
  st: WorldVisState,
  frame: RenderFrame | null,
  mirrorTexture: Texture | null,
  texsort: boolean,
): void {
  _walkWorld = worldmodel;
  _walkFrame = frame;
  _walkFramecount = st.rFrameCount;
  _walkVisframe = st.rVisFrameCount;
  _walkMirrorTexture = mirrorTexture;
  _walkTexsort = texsort;
  worldChains.sequentialCount = 0;
  walkNode(node);
  _walkFrame = null;
}

/** @see WinQuake/gl_rsurf.c R_RecursiveWorldNode */
function walkNode(node: MNode | MLeaf | null): void {
  if (node === null) return;

  if (node.contents === CONTENTS_SOLID) {
    return;
  }

  if (node.visframe !== _walkVisframe) {
    return;
  }

  _cullBoxMaxs[0] = node.minmaxs[3];
  _cullBoxMaxs[1] = node.minmaxs[4];
  _cullBoxMaxs[2] = node.minmaxs[5];
  if (rCullBox(node.minmaxs, _cullBoxMaxs)) {
    return;
  }

  // if a leaf node, draw stuff
  if (node.contents < 0) {
    const pleaf = node as MLeaf; // C: pleaf = (mleaf_t *)node

    const framecount = _walkFramecount;
    if (pleaf.firstmarksurface && pleaf.nummarksurfaces) {
      for (let c = 0; c < pleaf.nummarksurfaces; c++) {
        pleaf.firstmarksurface[c].visframe = framecount;
      }
    }

    // deal with model fragments in this leaf
    const cl = _walkFrame;
    if (pleaf.efrags && cl !== null) {
      cl.numvisedicts = rStoreEfrags(
        pleaf.efrags,
        cl.visedicts,
        cl.numvisedicts,
        MAX_VISEDICTS,
        framecount,
      );
    }

    return;
  }

  // node is just a decision point, so go down the appropriate sides

  // find which side of the node we are on
  // not a leaf (C reads node->plane unchecked)
  const plane = (node as MNode).plane!;
  let dot;

  switch (plane.type) {
    case PLANE_X:
      dot = modelorg[0] - plane.dist;
      break;
    case PLANE_Y:
      dot = modelorg[1] - plane.dist;
      break;
    case PLANE_Z:
      dot = modelorg[2] - plane.dist;
      break;
    default:
      dot = dotProduct(modelorg, plane.normal) - plane.dist;
      break;
  }

  const side = dot >= 0 ? 0 : 1;

  // recurse down the children, front side first
  walkNode((node as MNode).children[side]);

  // draw stuff
  const c = (node as MNode).numsurfaces;
  const worldmodel = _walkWorld!; // set by worldWalk

  if (c && worldmodel.surfaces) {
    // Only render surfaces within the world model's surface range.
    // Submodel surfaces (triggers, doors, etc.) share the global
    // surfaces array but must not be drawn during world traversal.
    const worldSurfEnd = worldmodel.firstmodelsurface +
      worldmodel.nummodelsurfaces;
    const framecount = _walkFramecount;

    for (let ci = 0; ci < c; ci++) {
      const surfIdx = (node as MNode).firstsurface + ci;
      if (surfIdx < worldmodel.firstmodelsurface || surfIdx >= worldSurfEnd) {
        continue;
      }

      const surf = worldmodel.surfaces[surfIdx];
      if (surf === undefined) continue;

      if (surf.visframe !== framecount) {
        continue;
      }

      // don't backface underwater surfaces, because they warp
      if (
        !(surf.flags & SURF_UNDERWATER) &&
        ((dot < 0) !== !!(surf.flags & SURF_PLANEBACK))
      ) {
        continue; // wrong side
      }

      // if sorting by texture, just store it out
      if (_walkTexsort) {
        // a world face has a texture (loadTexinfo)
        const surfTexture = surf.texinfo?.texture ?? null;
        if (surfTexture === null) continue;
        if (surfTexture !== _walkMirrorTexture) {
          surf.texturechain = surfTexture.texturechain;
          surfTexture.texturechain = surf;
        }
      } else if (surf.flags & SURF_DRAWSKY) {
        surf.texturechain = worldChains.sky;
        worldChains.sky = surf;
      } else if (surf.flags & SURF_DRAWTURB) {
        surf.texturechain = worldChains.water;
        worldChains.water = surf;
      } else {
        const list = worldChains.sequential;
        if (worldChains.sequentialCount < list.length) {
          list[worldChains.sequentialCount] = surf;
        } else {
          list.push(surf);
        }
        worldChains.sequentialCount++;
      }
    }
  }

  // recurse down the back side
  walkNode((node as MNode).children[side ? 0 : 1]);
}
