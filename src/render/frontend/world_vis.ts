// Origin: WinQuake/gl_rsurf.c; QuakeSpasm Quake/r_world.c; WinQuake/sv_main.c
// The world's visibility, with no three.js:
// R_MarkLeaves with QuakeSpasm's fat PVS
// by a water portal, the PVS's surfaces as one byte each for the backend's
// batches, and R_RecursiveWorldNode, which walks the BSP front to back with
// frustum culling, lists the sky and mirror surfaces it reaches, lights the
// others and stores the static entities of the leaves it reaches. world_fill.ts
// calls both for each pass.
import type { RenderFrame } from "../../platform/ports/view_port.ts";
import { MAX_VISEDICTS } from "../../sim/limits.ts";
import {
  CONTENTS_SKY,
  CONTENTS_SOLID,
  PLANE_X,
  PLANE_Y,
  PLANE_Z,
} from "../../sim/model/bspfile.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { type Model } from "../../sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
  type Texture,
} from "../../sim/model/types_brush.ts";
import type {
  SurfaceList,
  WorldVisibility,
} from "../../platform/ports/scene_port.ts";
import { rStoreEfrags } from "./efrags.ts";
import { rIsLitTurb, rUpdateSurfaceLightmap } from "./lightmap.ts";
import { modelorg, rCullBox } from "./view_frustum.ts";
import { r_oldskyleaf } from "./refdef.ts";

/** The view state the marking reads and advances (the backend's rState). */
export interface WorldVisState {
  /** Leaf numbers, -1 for none. */
  rViewLeaf: number;
  rOldViewLeaf: number;
  rVisFrameCount: number;
  rFrameCount: number;
}

/**
 * surfaceVisible from the leaves marked this vis frame: a surface is shown
 * when any open leaf holding it is (world_meshes.ts made one instance per
 * surface with all of its leaves). r_oldskyleaf 0 leaves a sky leaf's surfaces
 * out (QuakeSpasm r_world.c R_MarkSurfaces).
 */
function worldSurfaceVisibility(
  worldmodel: Model,
  visframecount: number,
  surfaceVisible: Uint8Array,
): void {
  surfaceVisible.fill(0, 0, worldmodel.numsurfaces);
  const leafs = worldmodel.leafs!; // a loaded map has leafs
  const marks = worldmodel.marksurfaces!;
  const skyLeaves = r_oldskyleaf.value !== 0;
  for (let i = 1; i <= worldmodel.numleafs; i++) {
    if (leafs.visframe[i] !== visframecount) continue;
    if (leafs.contents[i] === CONTENTS_SOLID) continue;
    if (!skyLeaves && leafs.contents[i] === CONTENTS_SKY) continue;
    const first = leafs.firstmarksurface[i];
    const end = first + leafs.nummarksurfaces[i];
    for (let j = first; j < end; j++) surfaceVisible[marks[j]] = 1;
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
  node: number,
  worldmodel: Model,
): void {
  const nodes = worldmodel.nodes!; // a loaded map has both
  while (node >= 0) {
    const n = nodes.normal;
    const d = org[0] * n[node * 3] + org[1] * n[node * 3 + 1] +
      org[2] * n[node * 3 + 2] - nodes.dist[node];
    if (d > 8) {
      node = nodes.children[node * 2];
    } else if (d < -8) {
      node = nodes.children[node * 2 + 1];
    } else {
      rAddToFatPVS(org, nodes.children[node * 2], worldmodel);
      node = nodes.children[node * 2 + 1];
    }
  }

  if (worldmodel.leafs!.contents[~node] !== CONTENTS_SOLID) {
    const pvs = modLeafPVS(~node, worldmodel);
    for (let i = 0; i < _fatbytes; i++) _fatpvs[i] |= pvs[i];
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
  rAddToFatPVS(org, 0, worldmodel);
}

// r_oldskyleaf when surfaceVisible was last written
let _markedSkyLeaves = false;

/**
 * Marks the leaves the view leaf's PVS shows, and their parents, with a new
 * vis frame, and writes surfaceVisible. Returns false when the PVS is the
 * one already marked (the same leaf, with the same r_oldskyleaf), and leaves
 * both as they were.
 * @see WinQuake/gl_rsurf.c R_MarkLeaves
 */
export function worldMarkLeaves(
  worldmodel: Model,
  st: WorldVisState,
  origin: Float32Array,
  novis: boolean,
  surfaceVisible: Uint8Array,
): boolean {
  const nodes = worldmodel.nodes!; // a loaded map has both
  const leafs = worldmodel.leafs!;

  // The view origin's fat PVS depends on the origin, not only the leaf, so a
  // leaf with a liquid surface works it out every frame (a tree walk and an
  // or of a few PVSs) and marks again only when it changed.
  // @see QuakeSpasm Quake/r_world.c R_MarkSurfaces nearwaterportal
  const portal = novis === false && st.rViewLeaf >= 0 &&
    leafs.liquid[st.rViewLeaf] !== 0;
  const skyLeaves = r_oldskyleaf.value !== 0;
  const skyChanged = skyLeaves !== _markedSkyLeaves;
  if (
    st.rOldViewLeaf === st.rViewLeaf && novis === false && !portal &&
    !skyChanged
  ) {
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
      if (same && !skyChanged) return false;
    }
    _lastfat.set(_fatpvs.subarray(0, _fatbytes));
  }

  const visframecount = ++st.rVisFrameCount;
  st.rOldViewLeaf = st.rViewLeaf;
  _markedSkyLeaves = skyLeaves;

  let vis;
  if (portal) {
    vis = _fatpvs;
  } else if (novis || st.rViewLeaf < 0) {
    // mark everything visible (also with no view leaf - player outside map)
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
      const leaf = i + 1;
      if (leafs.visframe[leaf] === visframecount) continue;
      leafs.visframe[leaf] = visframecount;
      let node = leafs.parent[leaf];
      while (node >= 0 && nodes.visframe[node] !== visframecount) {
        nodes.visframe[node] = visframecount;
        node = nodes.parent[node];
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
let _walkLitWater = false;
let _walkSky: SurfaceList = { index: new Int32Array(0), count: 0 };
let _walkMirror: SurfaceList = _walkSky;
let _walkPolys = 0;

// Pre-allocated scratch for the cull box
const _cullBoxMins = new Float32Array(3);
const _cullBoxMaxs = new Float32Array(3);

/** Whether the box at `minmaxs[o]` is outside the view. */
function walkCullBox(minmaxs: Float32Array, o: number): boolean {
  _cullBoxMins[0] = minmaxs[o];
  _cullBoxMins[1] = minmaxs[o + 1];
  _cullBoxMins[2] = minmaxs[o + 2];
  _cullBoxMaxs[0] = minmaxs[o + 3];
  _cullBoxMaxs[1] = minmaxs[o + 4];
  _cullBoxMaxs[2] = minmaxs[o + 5];
  return rCullBox(_cullBoxMins, _cullBoxMaxs);
}

/**
 * Walks the world from its root, front to back from modelorg, with the view's
 * frustum (view_frustum.ts). It marks each reached leaf's surfaces with the
 * frame count and adds its static entities to frame's visedicts. Of the
 * world's surfaces that face the view, in walk order, the sky goes to lists'
 * sky list and mirrorTexture's to its mirror list, both added to as they
 * stand; the rest, which the batches draw, have their dynamic light brought up
 * to date (the liquids' only with litWater) and are counted: returns how many.
 */
export function worldWalk(
  worldmodel: Model,
  st: WorldVisState,
  frame: RenderFrame | null,
  lists: Pick<WorldVisibility, "sky" | "mirror">,
  mirrorTexture: Texture | null,
  litWater: boolean,
): number {
  _walkWorld = worldmodel;
  _walkFrame = frame;
  _walkFramecount = st.rFrameCount;
  _walkVisframe = st.rVisFrameCount;
  _walkSky = lists.sky;
  _walkMirror = lists.mirror;
  _walkMirrorTexture = mirrorTexture;
  _walkLitWater = litWater;
  _walkPolys = 0;
  if (worldmodel.nodes !== null) walkNode(0);
  _walkFrame = null;
  return _walkPolys;
}

/**
 * Marks a visible leaf's surfaces with the frame count and stores its static
 * entities.
 * @see WinQuake/gl_rsurf.c R_RecursiveWorldNode "if a leaf node, draw stuff"
 */
function walkLeaf(leaf: number): void {
  const worldmodel = _walkWorld!; // set by worldWalk
  const leafs = worldmodel.leafs!;
  if (leafs.contents[leaf] === CONTENTS_SOLID) return;
  if (leafs.visframe[leaf] !== _walkVisframe) return;
  if (walkCullBox(leafs.minmaxs, leaf * 6)) return;

  const framecount = _walkFramecount;
  const marks = worldmodel.marksurfaces!;
  const visframe = worldmodel.surfaces!.visframe;
  const first = leafs.firstmarksurface[leaf];
  const end = first + leafs.nummarksurfaces[leaf];
  if (r_oldskyleaf.value !== 0 || leafs.contents[leaf] !== CONTENTS_SKY) {
    for (let c = first; c < end; c++) visframe[marks[c]] = framecount;
  }

  // deal with model fragments in this leaf
  const cl = _walkFrame;
  if (leafs.efrags === null || cl === null) return;
  const efrags = leafs.efrags[leaf];
  if (efrags !== null) {
    cl.numvisedicts = rStoreEfrags(
      efrags,
      cl.visedicts,
      cl.numvisedicts,
      MAX_VISEDICTS,
      framecount,
    );
  }
}

/**
 * Walks `node`, a child number: `~leaf` when negative.
 *
 * What GLQuake did with a surface later, from its chains, is what is left of
 * it here: the surfaces are in batches.
 * @see WinQuake/gl_rsurf.c R_RecursiveWorldNode
 * @see WinQuake/gl_rsurf.c DrawTextureChains
 * @see WinQuake/gl_rsurf.c R_RenderBrushPoly
 * @see WinQuake/gl_rsurf.c R_DrawSequentialPoly
 */
function walkNode(node: number): void {
  if (node < 0) {
    walkLeaf(~node);
    return;
  }

  const worldmodel = _walkWorld!; // set by worldWalk
  const nodes = worldmodel.nodes!;
  if (nodes.visframe[node] !== _walkVisframe) return;
  if (walkCullBox(nodes.minmaxs, node * 6)) return;

  // node is just a decision point, so go down the appropriate sides

  // find which side of the node we are on
  const dist = nodes.dist[node];
  let dot;

  switch (nodes.type[node]) {
    case PLANE_X:
      dot = modelorg[0] - dist;
      break;
    case PLANE_Y:
      dot = modelorg[1] - dist;
      break;
    case PLANE_Z:
      dot = modelorg[2] - dist;
      break;
    default: {
      const n = nodes.normal;
      dot = modelorg[0] * n[node * 3] + modelorg[1] * n[node * 3 + 1] +
        modelorg[2] * n[node * 3 + 2] - dist;
      break;
    }
  }

  const side = dot >= 0 ? 0 : 1;

  // recurse down the children, front side first
  walkNode(nodes.children[node * 2 + side]);

  // draw stuff
  const c = nodes.numsurfaces[node];
  if (c !== 0) walkSurfaces(worldmodel, nodes.firstsurface[node], c, dot < 0);

  // recurse down the back side
  walkNode(nodes.children[node * 2 + 1 - side]);
}

/**
 * Lists or lights the `count` surfaces from `first`, a node's, that the walk
 * has marked and that face the view; `behind` is whether the view is behind the
 * node's plane.
 */
function walkSurfaces(
  worldmodel: Model,
  first: number,
  count: number,
  behind: boolean,
): void {
  // Only render surfaces within the world model's surface range.
  // Submodel surfaces (triggers, doors, etc.) share the global
  // surfaces array but must not be drawn during world traversal.
  const worldSurfEnd = worldmodel.firstmodelsurface +
    worldmodel.nummodelsurfaces;
  const framecount = _walkFramecount;
  const surfaces = worldmodel.surfaces!;
  const textures = worldmodel.texinfo!.texture;

  for (let surf = first; surf < first + count; surf++) {
    if (surf < worldmodel.firstmodelsurface || surf >= worldSurfEnd) continue;
    if (surfaces.visframe[surf] !== framecount) continue;

    // don't backface underwater surfaces, because they warp
    const flags = surfaces.flags[surf];
    if (
      (flags & SURF_UNDERWATER) === 0 &&
      behind !== ((flags & SURF_PLANEBACK) !== 0)
    ) {
      continue; // wrong side
    }

    const texture = textures[surfaces.texinfo[surf]];
    if (texture === null) continue;

    if ((flags & SURF_DRAWSKY) !== 0) {
      _walkSky.index[_walkSky.count++] = surf;
      continue;
    }
    if (texture === _walkMirrorTexture) {
      _walkMirror.index[_walkMirror.count++] = surf;
      continue;
    }

    _walkPolys++;
    if (
      (flags & SURF_DRAWTURB) === 0 ||
      (_walkLitWater && rIsLitTurb(flags))
    ) {
      rUpdateSurfaceLightmap(worldmodel, surf, _walkFrame, framecount);
    }
  }
}
