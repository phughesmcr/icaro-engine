// Origin: WinQuake/gl_rlight.c; QuakeSpasm Quake/gl_rlight.c; Ironwail Quake/gl_rlight.c
// The Quake side of dynamic lighting, from render/dynamic_light.ts: the light
// styles' values (R_AnimateLight, after Ironwail Quake/gl_rlight.c 3fa96fe:
// lightstyle interpolation and flat lightstyles), marking dynamic lights on
// world and brush surfaces (R_MarkLights, R_PushDlights, with r_dlightpvs),
// and the light under a point (R_LightPoint). The backend keeps the coronas
// and the screen blend (render/dynamic_light.ts).

import {
  type LightGrid,
  sampleLightGrid,
} from "../../sim/model/bsp_lightgrid.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import {
  DLIGHT_WORDS,
  type NodeTable,
  SURF_DRAWTILED,
} from "../../sim/model/types_brush.ts";
import { type Model } from "../../sim/model/types.ts";
import { type Vec3Read, vectorCopy } from "../../sim/mathlib.ts";
import { MAX_DLIGHTS } from "../../sim/limits.ts";
import { DLight } from "../../sim/entity_types.ts";
import { gl_flashblend, mod_lightgrid, r_dynamic, r_novis } from "./refdef.ts";
import { dLightStyleValue } from "../shared/tables.ts";
import { lightmapState } from "./lightmap.ts";
import {
  MAXLIGHTMAPS,
  PLANE_X,
  PLANE_Y,
  PLANE_Z,
} from "../../sim/model/bspfile.ts";
import type { CvarDesc } from "../../platform/cvar_desc.ts";
import type { DlightList } from "../../platform/ports/scene_port.ts";
import type {
  LightStyle,
  RenderFrame,
  RenderWorld,
} from "../../platform/ports/view_port.ts";

/**
 * The dynamic light marks' state, which was on rState: the stamp of the
 * current mark (a surface whose dlightframe equals it is lit this frame,
 * rMarkLights; the coronas set it too).
 * @see WinQuake/gl_rlight.c r_dlightframecount
 */
export const dlightState: { dlightFrameCount: number } = {
  dlightFrameCount: 0,
};

// Plane types for axial optimization

// Scratch vectors for recursiveLightPoint, indexed by the number of planes
// the trace has crossed. Most maps need fewer than 32; a deeper BSP grows
// the pool the first time it gets there (_getLightMid).
const _lightMidPool: Float32Array[] = [];
for (let i = 0; i < 32; i++) _lightMidPool[i] = new Float32Array(3);

function _getLightMid(depth: number): Float32Array {
  let mid = _lightMidPool[depth];
  if (mid === undefined) {
    while (_lightMidPool.length <= depth) {
      _lightMidPool.push(new Float32Array(3));
    }
    mid = _lightMidPool[depth];
  }

  return mid;
}

/**
 * r_flatlightstyles (Ironwail gl_rmain.c, from johnfitz): 1 holds every
 * animated lightstyle at its average, 2 at its peak. Registered in startup.ts.
 */
export const r_flatlightstyles: CvarDesc = {
  name: "r_flatlightstyles",
  string: "0",
  value: 0,
};

/**
 * r_lerplightstyles (Ironwail gl_rmain.c): interpolate between the 10 Hz
 * lightstyle steps. 0 = off, 1 = except abrupt changes (a flickering light),
 * 2 = always. Registered in startup.ts.
 */
export const r_lerplightstyles: CvarDesc = {
  name: "r_lerplightstyles",
  string: "1",
  value: 1,
  archive: true,
};

// The smallest step between two letters that r_lerplightstyles 1 treats as
// abrupt: ('m' - 'a') / 2
const ABRUPT_LIGHTSTYLE_STEP = 6;

// The average or peak of a lightstyle, as letters above 'a'. Deviation:
// Ironwail stores both in lightstyle_t when the style arrives (cl_main.c
// CL_SetLightstyle); here they are computed from the map when a flat mode asks,
// which keeps them out of the renderer port and can't go stale.
function rFlatLightStyle(style: LightStyle, peak: boolean): number {
  let total = 0;
  let highest = 0; // 'a'
  for (let i = 0; i < style.length; i++) {
    const value = style.map.charCodeAt(i) - 97;
    total += value;
    if (value > highest) highest = value;
  }

  return peak ? highest : Math.trunc(total / style.length);
}

/** @see WinQuake/gl_rlight.c R_AnimateLight */
export function rAnimateLight(
  cl: { time: number },
  clLightstyle: readonly LightStyle[],
): void {
  // light animations
  // 'm' is normal light, 'a' is no light, 'z' is double bright
  let f = cl.time * 10;
  const i = Math.floor(f);
  f -= i;
  if (!r_lerplightstyles.value) f = 0;

  // Ironwail also fills a float array for its GPU lightmaps; here
  // rBlendLightmaps scales dLightStyleValue into the world shader's
  // (glSetLightstyles)
  // every style a svc_lightstyle or a surface can name, as QuakeSpasm-Spiked
  // (id and Ironwail animate the first 64)
  for (let j = 0; j < dLightStyleValue.length; j++) {
    const style = clLightstyle[j];
    if (!style || !style.length) {
      dLightStyleValue[j] = 256;
      continue;
    }

    // johnfitz -- r_flatlightstyles
    let k: number;
    let n: number;
    if (r_flatlightstyles.value === 2) {
      k = n = rFlatLightStyle(style, true);
    } else if (r_flatlightstyles.value === 1 || !r_dynamic.value) {
      k = n = rFlatLightStyle(style, false);
    } else {
      const index = i % style.length;
      const next = index + 1 === style.length ? 0 : index + 1;
      k = style.map.charCodeAt(index) - 97; // 'a' = 97
      n = style.map.charCodeAt(next) - 97;
    }

    // only interpolate abrupt changes if r_lerplightstyles >= 2
    if (
      r_lerplightstyles.value < 2 && Math.abs(n - k) >= ABRUPT_LIGHTSTYLE_STEP
    ) {
      n = k;
    }

    // the Int32Array truncates, as C's (int)
    dLightStyleValue[j] = k * 22 + (n - k) * 22 * f;
  }
}

// Reusable vectors for rLightPoint
const _lightPointStart = new Float32Array(3);
const _lightPointEnd = new Float32Array(3);

// R_LightPoint's trace length. id has 2048; QuakeSpasm and Ironwail 8192.
const LIGHTPOINT_MAXDIST = 8192;

// Trace state for RecursiveLightPoint, set by R_LightPoint (Ironwail passes
// rayorg and maxdist as arguments). A lightmapped surface without samples
// pulls _lightMaxDist in to just past itself; a lit surface found beyond
// that reads as black.
let _lightRayOrg = _lightPointStart;
let _lightMaxDist = LIGHTPOINT_MAXDIST;

// QuakeSpasm lightcolor ("lit support via lordhavoc"): the colour R_LightPoint
// found, r, g and b on the scale of its return value. All three equal it
// without a .lit.
export const lightcolor = new Float32Array(3);

/**
 * r_dlightpixel: the world's dynamic lights are added per pixel in its shader,
 * from Ironwail's clustered lights (shared/dlight_clusters.ts), not per
 * lightmap luxel on the CPU as in WinQuake. 0, the default, is the old way
 * exactly: no grid is built, and nothing of the per-pixel path is made or
 * compiled, until it is first turned on; after that its grid, light uniforms
 * and shader stay for the session (about 128 KB). Changing it builds the map's
 * lightmaps and materials again (stains are lost, and the first frame after
 * compiles the pipelines: a hitch). The per-pixel path caps the light at full
 * (1 - the lightmap's), as GLQuake and Ironwail do; the old way can stack
 * dynamic light over a bright wall. Icaro's: no reference engine has a switch,
 * Ironwail clusters always. Registered in startup.ts.
 */
export const r_dlightpixel: CvarDesc = {
  name: "r_dlightpixel",
  string: "0",
  value: 0,
  archive: true,
};

/**
 * r_dlightpvs: a dynamic light only lights what its own leaf can see. Not in
 * id's engine, QuakeSpasm or Ironwail, where a dlight lights every surface and
 * entity inside its radius, through walls (Quake Info Pool bug 12, "light
 * shines through walls"). DarkPlaces limits a light to the leafs its own leaf's
 * PVS reaches; this does the same for world surfaces (rMarkLights) and for
 * entities (rDlightSeesLeaf). 0 is the old behaviour exactly. Registered in
 * startup.ts.
 */
export const r_dlightpvs: CvarDesc = {
  name: "r_dlightpvs",
  string: "1",
  value: 1,
  archive: true,
};

// Each light slot's PVS row (a copy: the decompressed row is shared), with
// the light origin and world (its nodes) it was taken for. Rebuilt only when the light
// moves, so a static flash costs one decompress and a rocket one per frame.
const _pvsRows: Uint8Array[] = [];
const _pvsOrigin: Float32Array[] = [];
const _pvsWorld: (NodeTable | null)[] = [];
// The radius the slot's answer was taken at: a light that grows is judged
// again (its box may reach a water leaf now), one that shrinks keeps it.
const _pvsRadius = new Float64Array(MAX_DLIGHTS);
// 1: the row filters (0: the light is unfiltered: solid leaf)
const _pvsFilters = new Uint8Array(MAX_DLIGHTS);
for (let i = 0; i < MAX_DLIGHTS; i++) {
  _pvsRows[i] = new Uint8Array(0);
  _pvsOrigin[i] = new Float32Array(3);
  _pvsWorld[i] = null;
}
// Stamp for rMarkLights: each light's marking run gets its own, so surfaces
// need no clearing between lights or frames.
let _pvsStamp = 0;

/**
 * Whether a light at `origin` with `radius` reaches a leaf at or below `node`
 * (a child number: `~leaf` when negative) that holds a liquid surface (a water
 * portal, as worldMarkLeaves'), whatever `contentstransparent` says: on a map
 * not vised for transparent water (id1) the PVS doesn't connect the water and
 * the air on either side of the surface, so a light or an entity there can't
 * be judged by it. A light in such a leaf, or an entity in one, is unfiltered,
 * which is what QuakeSpasm and Ironwail do everywhere. Walks the nodes as
 * rMarkLights does, so the leaves tried are the ones the light could mark.
 * Stops at the first.
 * @see QuakeSpasm Quake/r_world.c R_MarkSurfaces nearwaterportal
 */
function dlightReachesWater(
  world: Model,
  node: number,
  origin: ArrayLike<number>,
  radius: number,
): boolean {
  const nodes = world.nodes!; // dlightPvsApplies
  const n = nodes.normal;
  while (node >= 0) {
    const dist = origin[0] * n[node * 3] + origin[1] * n[node * 3 + 1] +
      origin[2] * n[node * 3 + 2] - nodes.dist[node];
    if (dist > radius) node = nodes.children[node * 2];
    else if (dist < -radius) node = nodes.children[node * 2 + 1];
    else {
      if (dlightReachesWater(world, nodes.children[node * 2], origin, radius)) {
        return true;
      }
      node = nodes.children[node * 2 + 1];
    }
  }
  return world.leafs!.liquid[~node] !== 0;
}

/**
 * Whether `r_dlightpvs` applies to `world`: it needs leafs and PVS data, and
 * not `r_novis` (which draws every leaf).
 */
function dlightPvsApplies(world: Model | null): world is Model {
  // `!= null`: a model built by hand (a test's) may lack the fields
  return r_dlightpvs.value !== 0 && r_novis.value === 0 && world != null &&
    world.nodes != null && world.nodes.length > 0 && world.leafs != null &&
    world.leafs.length > 1 && world.numleafs > 0 && world.visdata !== null;
}

/**
 * The PVS row of dynamic light `slot`'s leaf in `world`, or null when it
 * lights everything: r_dlightpvs is off, `r_novis` is on, the world has no
 * leafs or vis data, or the light is inside solid (leaf 0 sees all, as in
 * Mod_LeafPVS). A light in a leaf with a liquid surface is unfiltered too: the
 * PVS of a map not vised for transparent water doesn't cross the surface, so a
 * quad glow on a waist-deep player or a rocket bursting over a pool would light
 * only one side (dlightReachesWater). So is a light whose radius reaches a leaf with
 * a liquid surface from a dry one, or the surface and
 * what lies beyond it would stay dark from the light's side.
 */
export function rDlightPvs(
  slot: number,
  light: DLight,
  world: Model | null,
): Uint8Array | null {
  if (!dlightPvsApplies(world)) return null;
  const origin = light.origin;
  const cached = _pvsOrigin[slot];
  if (
    _pvsWorld[slot] !== world.nodes || cached[0] !== origin[0] ||
    cached[1] !== origin[1] || cached[2] !== origin[2] ||
    light.radius > _pvsRadius[slot]
  ) {
    const leaf = modPointInLeaf(origin, world);
    const bytes = (world.numleafs + 7) >> 3;
    if (
      leaf === 0 || world.leafs!.liquid[leaf] !== 0 ||
      dlightReachesWater(world, 0, origin, light.radius)
    ) {
      _pvsFilters[slot] = 0;
    } else {
      let row = _pvsRows[slot];
      if (row.length < bytes) row = _pvsRows[slot] = new Uint8Array(bytes);
      const pvs = modLeafPVS(leaf, world);
      for (let i = 0; i < bytes; i++) row[i] = pvs[i];
      _pvsFilters[slot] = 1;
    }
    cached[0] = origin[0];
    cached[1] = origin[1];
    cached[2] = origin[2];
    _pvsRadius[slot] = light.radius;
    _pvsWorld[slot] = world.nodes;
  }
  return _pvsFilters[slot] !== 0 ? _pvsRows[slot] : null;
}

const _leafProbe = new Float32Array(3);

/**
 * The PVS bit number of the leaf holding `origin` in `world`, for
 * rDlightSeesLeaf; -1 when nothing is filtered (r_dlightpvs 0, r_novis 1,
 * `origin` is inside solid, or its leaf holds a liquid surface: a light on
 * the other side of it would be rejected, dlightReachesWater). `lift` is how far
 * above `origin` to try again when it is in solid leaf 0, which an entity
 * standing on a floor plane is (pointInLeaf sends a point on a plane to the
 * back): half the model's height, as rAliasLightPoint.
 */
export function rDlightLeafBit(
  origin: ArrayLike<number>,
  world: Model | null,
  lift = 0,
): number {
  if (!dlightPvsApplies(world)) return -1;
  let leaf = modPointInLeaf(origin, world);
  if (leaf === 0 && lift > 0) {
    _leafProbe[0] = origin[0];
    _leafProbe[1] = origin[1];
    _leafProbe[2] = origin[2] + lift;
    leaf = modPointInLeaf(_leafProbe, world);
  }
  // leaf 0 is solid and has no bit
  return world.leafs!.liquid[leaf] !== 0 ? -1 : leaf - 1;
}

/**
 * Like rDlightLeafBit for a box (a brush model's): the bit of the one leaf the
 * box lies in, or -1 (unfiltered) when it straddles a node plane, so a model
 * reaching into two rooms is lit by a light in either. Walks the tree without
 * allocating.
 */
export function rDlightBoxLeafBit(
  mins: ArrayLike<number>,
  maxs: ArrayLike<number>,
  world: Model | null,
): number {
  if (!dlightPvsApplies(world)) return -1;
  const cx = (mins[0] + maxs[0]) * 0.5;
  const cy = (mins[1] + maxs[1]) * 0.5;
  const cz = (mins[2] + maxs[2]) * 0.5;
  const ex = (maxs[0] - mins[0]) * 0.5;
  const ey = (maxs[1] - mins[1]) * 0.5;
  const ez = (maxs[2] - mins[2]) * 0.5;
  const nodes = world.nodes!; // dlightPvsApplies
  const n = nodes.normal;
  let node = 0;
  while (node >= 0) {
    const nx = n[node * 3], ny = n[node * 3 + 1], nz = n[node * 3 + 2];
    const dist = cx * nx + cy * ny + cz * nz - nodes.dist[node];
    const r = ex * Math.abs(nx) + ey * Math.abs(ny) + ez * Math.abs(nz);
    if (dist > r) node = nodes.children[node * 2];
    else if (dist < -r) node = nodes.children[node * 2 + 1];
    else return -1;
  }
  const leaf = ~node;
  return world.leafs!.liquid[leaf] !== 0 ? -1 : leaf - 1;
}

/**
 * Whether dynamic light `slot` reaches the leaf with PVS bit `leafBit` (from
 * rDlightLeafBit): true when its own leaf sees it, or when nothing filters.
 * Entities call this once per light in reach, so a flash in the next room
 * does not light a monster on this side of the wall.
 */
export function rDlightSeesLeaf(
  slot: number,
  light: DLight,
  world: Model | null,
  leafBit: number,
): boolean {
  if (leafBit < 0) return true;
  const pvs = rDlightPvs(slot, light, world);
  return pvs === null || (pvs[leafBit >> 3] & (1 << (leafBit & 7))) !== 0;
}

/**
 * Deliberate deviation, from QuakeSpasm: takes the light's index rather than
 * its bit, and sets that bit in the surface's dlightbits word array, so more
 * than 32 lights (MAX_DLIGHTS) can be told apart. Also QuakeSpasm's
 * ("johnfitz -- rewritten to use LordHavoc's lighting speedup"): of a node's
 * surfaces, only those whose nearest point is within the light's radius are
 * marked, so the rest get no dynamic lightmap rebuilt. id marks them all.
 *
 * Deliberate deviation, from DarkPlaces, for the Quake Info Pool's "light
 * shines through walls": with `pvs` (rDlightPvs, from the light's own leaf) a
 * surface is only marked if a leaf in that PVS lists it, so a light does not
 * reach a face on the far side of a wall. The leaves stamp their surfaces
 * with `stamp` first, and the nodes mark them after their children, which
 * leaves the marks the same as before without `pvs`.
 *
 * `node` is a child number, `~leaf` when negative: the C passes leaves as
 * mnode_t * too.
 * @see WinQuake/gl_rlight.c R_MarkLights
 */
export function rMarkLights(
  light: DLight,
  num: number,
  model: Model,
  node: number,
  pvs: Uint8Array | null = null,
  stamp = 0,
): void {
  if (node < 0) {
    if (pvs !== null) stampLeafSurfaces(model, ~node, pvs, stamp);
    return;
  }

  const nodes = model.nodes!; // rPushDlights checked
  const n = nodes.normal, origin = light.origin;
  const dist = origin[0] * n[node * 3] + origin[1] * n[node * 3 + 1] +
    origin[2] * n[node * 3 + 2] - nodes.dist[node];

  if (dist > light.radius) {
    rMarkLights(light, num, model, nodes.children[node * 2], pvs, stamp);
    return;
  }

  if (dist < -light.radius) {
    rMarkLights(light, num, model, nodes.children[node * 2 + 1], pvs, stamp);
    return;
  }

  rMarkLights(light, num, model, nodes.children[node * 2], pvs, stamp);
  rMarkLights(light, num, model, nodes.children[node * 2 + 1], pvs, stamp);

  const maxdist = light.radius * light.radius;
  // mark the polygons
  const word = num >> 5;
  const bit = 1 << (num & 31);
  const surfaces = model.surfaces!; // a model with nodes has surfaces
  const { plane, texinfo, texturemins, extents, dlightbits } = surfaces;
  const normals = model.planes!.normal;
  const decoupled = surfaces.lmvecs !== null;
  const lmvecs = surfaces.lmvecs ?? model.texinfo!.vecs;
  const first = nodes.firstsurface[node];
  const end = first + nodes.numsurfaces[node];
  const dlightframecount = dlightState.dlightFrameCount;
  for (let surf = first; surf < end; surf++) {
    if (pvs !== null && surfaces.dlightpvs[surf] !== stamp) continue;

    // clamp center of light to corner and check brightness
    const p = plane[surf] * 3;
    const ix = origin[0] - normals[p] * dist;
    const iy = origin[1] - normals[p + 1] * dist;
    const iz = origin[2] - normals[p + 2] * dist;
    const u = (decoupled ? surf : texinfo[surf]) * 8, v = u + 4;
    // C's s and t are ints, so both assignments truncate (`| 0`)
    let l = ix * lmvecs[u] + iy * lmvecs[u + 1] + iz * lmvecs[u + 2] +
      lmvecs[u + 3] - texturemins[surf * 2];
    let s = (l + 0.5) | 0;
    if (s < 0) s = 0;
    else if (s > extents[surf * 2]) s = extents[surf * 2];
    s = (l - s) | 0;
    l = ix * lmvecs[v] + iy * lmvecs[v + 1] + iz * lmvecs[v + 2] +
      lmvecs[v + 3] - texturemins[surf * 2 + 1];
    let t = (l + 0.5) | 0;
    if (t < 0) t = 0;
    else if (t > extents[surf * 2 + 1]) t = extents[surf * 2 + 1];
    t = (l - t) | 0;
    // a DECOUPLED_LM face's texels are not world units
    if (decoupled) {
      s /= Math.hypot(lmvecs[u], lmvecs[u + 1], lmvecs[u + 2]);
      t /= Math.hypot(lmvecs[v], lmvecs[v + 1], lmvecs[v + 2]);
    }
    // compare to minimum light
    if (s * s + t * t + dist * dist >= maxdist) continue;

    const bits = surf * DLIGHT_WORDS;
    if (surfaces.dlightframe[surf] !== dlightframecount) {
      // QuakeSpasm only sets the light's own word here, which leaves
      // last frame's bits in the other words; clear them all.
      for (let i = 0; i < DLIGHT_WORDS; i++) dlightbits[bits + i] = 0;
      surfaces.dlightframe[surf] = dlightframecount;
    }

    dlightbits[bits + word] |= bit;
  }
}

/** Stamps the surfaces of `leaf` if `pvs` sees it (rMarkLights). */
function stampLeafSurfaces(
  model: Model,
  leaf: number,
  pvs: Uint8Array,
  stamp: number,
): void {
  const bit = leaf - 1; // leaf 0 is solid and has no bit
  if (bit < 0 || (pvs[bit >> 3] & (1 << (bit & 7))) === 0) return;
  const leafs = model.leafs!, marks = model.marksurfaces!; // it has nodes
  const dlightpvs = model.surfaces!.dlightpvs;
  const first = leafs.firstmarksurface[leaf];
  const end = first + leafs.nummarksurfaces[leaf];
  for (let i = first; i < end; i++) dlightpvs[marks[i]] = stamp;
}

/**
 * `frame` gives the clock and dlights, `world` the worldmodel, `frameCount`
 * the renderer's frame count (r_framecount) before this frame's increment.
 * @see WinQuake/gl_rlight.c R_PushDlights
 */
export function rPushDlights(
  frame: RenderFrame,
  world: RenderWorld | null,
  frameCount: number,
): void {
  if (gl_flashblend.value) {
    return;
  }

  dlightState.dlightFrameCount = frameCount + 1; // because the count hasn't
  //  advanced yet for this frame

  // world is not null: the client binds its world before it renders a view
  // (Renderer.bind); only tests unbind it
  const worldmodel = world!.worldmodel;
  if (worldmodel === null || worldmodel.nodes === null) {
    return;
  }

  const clDlights = frame.dlights;
  const time = frame.time; // a getter: one read, not one per light

  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = clDlights[i];
    if (l === undefined) continue;
    if (l.die < time || !l.radius) {
      continue;
    }
    const pvs = rDlightPvs(i, l, worldmodel);
    rMarkLights(
      l,
      i,
      worldmodel,
      0,
      pvs,
      pvs !== null ? ++_pvsStamp : 0,
    );
  }
}

/**
 * Puts the lit dynamic lights in `list` for the world's shader, which lights
 * every pixel of the world and of the brush models with them
 * (materials/lightmap_nodes.ts glSetDynamicLights): none with r_dynamic 0 or
 * gl_flashblend.
 * The live lights are packed, one after the other, as Ironwail's R_PushDlights
 * packs them (a lone light in slot 63 is one light for the shader, not 64
 * slots to try); `lightmapState.dlightIndex` gives the place of each slot's
 * light, for the surface marks (rMarkLights), which are by slot. Not culled by
 * the view's frustum, as Ironwail's are: a mirror, or the skyroom, sees what
 * the view does not.
 *
 * Deliberate deviation: GLQuake adds the lights to the lightmap's luxels on
 * the CPU (R_AddDynamicLights); Ironwail adds them per pixel from a grid of
 * clusters, and so does this (shared/dlight_clusters.ts), but only with
 * r_dlightpixel 1, which is off by default: view_passes.ts fills this list for
 * no other.
 * @see Ironwail Quake/gl_rlight.c R_PushDlights
 */
export function dlightsFill(list: DlightList, frame: RenderFrame): void {
  list.count = 0;
  if (lightmapState.dlightIndex.length !== MAX_DLIGHTS) {
    lightmapState.dlightIndex = new Int8Array(MAX_DLIGHTS);
  }
  const index = lightmapState.dlightIndex;
  index.fill(-1);
  if (r_dynamic.value === 0 || gl_flashblend.value !== 0) return;
  const clDlights = frame.dlights;
  const time = frame.time; // a getter: one read, not one per light
  const data = list.data;
  let n = 0;
  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = clDlights[i];
    if (
      l === undefined || l.die < time || !(l.radius > 0) ||
      l.radius - l.minlight <= 0
    ) continue;
    const at = n * 8;
    data[at] = l.origin[0];
    data[at + 1] = l.origin[1];
    data[at + 2] = l.origin[2];
    data[at + 3] = l.radius;
    data[at + 4] = l.color[0];
    data[at + 5] = l.color[1];
    data[at + 6] = l.color[2];
    data[at + 7] = l.minlight;
    index[i] = n++;
  }
  // the places left reach nothing, whatever a mask says
  for (let i = n; i < MAX_DLIGHTS; i++) data[i * 8 + 3] = 0;
  list.count = n;
}

// LIGHT SAMPLING

export const lightspot = new Float32Array(3);

// recursiveLightPoint

// Not exported: it reads the trace state that only rLightPoint resets.
/** @see WinQuake/gl_rlight.c RecursiveLightPoint */
function recursiveLightPoint(
  model: Model,
  node: number,
  start: Vec3Read,
  end: Vec3Read,
  depth = 0,
): number {
  if (node < 0) {
    return -1; // didn't hit anything
  }

  // calculate mid point
  const nodes = model.nodes!; // rLightPoint's world has them
  const planeDist = nodes.dist[node];

  // Optimize for axial planes (very common in Quake maps)
  let front, back;
  switch (nodes.type[node]) {
    case PLANE_X:
      front = start[0] - planeDist;
      back = end[0] - planeDist;
      break;
    case PLANE_Y:
      front = start[1] - planeDist;
      back = end[1] - planeDist;
      break;
    case PLANE_Z:
      front = start[2] - planeDist;
      back = end[2] - planeDist;
      break;
    default: {
      const n = nodes.normal;
      const nx = n[node * 3], ny = n[node * 3 + 1], nz = n[node * 3 + 2];
      front = start[0] * nx + start[1] * ny + start[2] * nz - planeDist;
      back = end[0] * nx + end[1] * ny + end[2] * nz - planeDist;
      break;
    }
  }

  const side = front < 0 ? 1 : 0;

  if ((back < 0) === (front < 0)) {
    return recursiveLightPoint(
      model,
      nodes.children[node * 2 + side],
      start,
      end,
      depth,
    );
  }

  const frac = front / (front - back);
  // Use pre-allocated scratch vector from pool (indexed by recursion depth)
  const mid = _getLightMid(depth);
  mid[0] = start[0] + (end[0] - start[0]) * frac;
  mid[1] = start[1] + (end[1] - start[1]) * frac;
  mid[2] = start[2] + (end[2] - start[2]) * frac;

  // go down front side
  const r = recursiveLightPoint(
    model,
    nodes.children[node * 2 + side],
    start,
    mid,
    depth + 1,
  );
  if (r >= 0) {
    return r; // hit something
  }

  if ((back < 0) === (front < 0)) {
    return -1; // didn't hit anything
  }

  // check for impact on this node
  vectorCopy(mid, lightspot);

  const first = nodes.firstsurface[node];
  const last = first + nodes.numsurfaces[node];
  for (let surf = first; surf < last; surf++) {
    const light = surfaceLightPoint(model, surf, mid, end);
    if (light >= 0) return light;
  }

  // go down back side
  return recursiveLightPoint(
    model,
    nodes.children[node * 2 + 1 - side],
    mid,
    end,
    depth + 1,
  );
}

/**
 * The light of `surf` where the trace to `end` crosses its plane at `mid`
 * (and in lightcolor), or -1 when it isn't there or has none: look on.
 * @see WinQuake/gl_rlight.c RecursiveLightPoint "check for impact on this node"
 */
function surfaceLightPoint(
  model: Model,
  surf: number,
  mid: Vec3Read,
  end: Vec3Read,
): number {
  const surfaces = model.surfaces!; // and the rest, as it has the surface
  if ((surfaces.flags[surf] & SURF_DRAWTILED) !== 0) {
    return -1; // no lightmaps
  }

  // r_light.c RecursiveLightPoint declares s, t, ds and dt as int, so the
  // assignment truncates toward zero (`| 0`), as Ironwail's (int) casts do.
  const lmvecs = surfaces.lmvecs ?? model.texinfo!.vecs;
  const u = (surfaces.lmvecs !== null ? surf : surfaces.texinfo[surf]) * 8;
  const v = u + 4;
  const s = (mid[0] * lmvecs[u] + mid[1] * lmvecs[u + 1] +
    mid[2] * lmvecs[u + 2] + lmvecs[u + 3]) | 0;
  const t = (mid[0] * lmvecs[v] + mid[1] * lmvecs[v + 1] +
    mid[2] * lmvecs[v + 2] + lmvecs[v + 3]) | 0;

  const ds = s - surfaces.texturemins[surf * 2];
  const dt = t - surfaces.texturemins[surf * 2 + 1];
  const sextent = surfaces.extents[surf * 2];
  const textent = surfaces.extents[surf * 2 + 1];
  if (ds < 0 || dt < 0 || ds > sextent || dt > textent) return -1;

  // Deliberate deviation (QuakeSpasm/Ironwail RecursiveLightPoint): id
  // returns black at the first lightmapped surface without samples.
  // Overlapping surfaces with mixed lighting data made models pitch
  // black in lit areas, so look on for a lit surface within 8 units.
  const plane = surfaces.plane[surf];
  const n = model.planes!.normal, planeDist = model.planes!.dist[plane];
  const nx = n[plane * 3], ny = n[plane * 3 + 1], nz = n[plane * 3 + 2];
  const org = _lightRayOrg;
  const sfront = org[0] * nx + org[1] * ny + org[2] * nz - planeDist;
  const sback = end[0] * nx + end[1] * ny + end[2] * nz - planeDist;
  const dx = end[0] - org[0];
  const dy = end[1] - org[1];
  const dz = end[2] - org[2];
  const dist = sfront / (sfront - sback) *
    Math.sqrt(dx * dx + dy * dy + dz * dz);

  const samples = model.lightdata!; // rLightPoint checked
  let offset = surfaces.sampleOffset[surf];
  if (offset < 0) {
    _lightMaxDist = Math.min(_lightMaxDist, dist + 8);
    return -1;
  }

  if (dist >= _lightMaxDist) {
    return 0;
  }

  const shift = surfaces.lmshift[surf];
  const smax = (sextent >> shift) + 1;
  const size = smax * ((textent >> shift) + 1);
  const luxel = (dt >> shift) * smax + (ds >> shift);
  const styles = surfaces.styles, first = surf * MAXLIGHTMAPS;

  let r = 0;
  if (model.litfile === true) {
    // QuakeSpasm (lit support via lordhavoc): *3 for colour. id's
    // point sample, not QuakeSpasm's bilinear filter, as for mono.
    offset += luxel * 3;
    let g = 0;
    let b = 0;

    for (
      let maps = 0;
      maps < MAXLIGHTMAPS && styles[first + maps] !== 255;
      maps++
    ) {
      const scale = dLightStyleValue[styles[first + maps]];
      r += samples[offset] * scale;
      g += samples[offset + 1] * scale;
      b += samples[offset + 2] * scale;
      offset += size * 3;
    }

    r >>= 8;
    g >>= 8;
    b >>= 8;
    lightcolor[0] = r;
    lightcolor[1] = g;
    lightcolor[2] = b;
    // QuakeSpasm R_LightPoint returns the mean of the three
    return ((r + g + b) / 3) | 0;
  }

  offset += luxel;
  for (
    let maps = 0;
    maps < MAXLIGHTMAPS && styles[first + maps] !== 255;
    maps++
  ) {
    r += samples[offset] * dLightStyleValue[styles[first + maps]];
    offset += size;
  }

  r >>= 8;
  lightcolor[0] = lightcolor[1] = lightcolor[2] = r;
  return r;
}

// rLightPoint

// ofs (Ironwail): start the trace this far above p. R_SetupAliasLighting
// retries with ofs = model maxs[2] * 0.5 when the first trace is black, for
// models whose origin is just below the floor.
// `cl` is anything with the worldmodel (the RenderWorld, or client.ts cl).
/** @see WinQuake/gl_rlight.c R_LightPoint */
export function rLightPoint(
  p: Vec3Read,
  cl: { readonly worldmodel: Model | null },
  ofs = 0,
  needSpot = false,
): number {
  if (cl.worldmodel === null || cl.worldmodel.lightdata === null) {
    lightcolor[0] = lightcolor[1] = lightcolor[2] = 255;
    return 255;
  }

  lightcolor[0] = lightcolor[1] = lightcolor[2] = 0;

  const start = _lightPointStart;
  start[0] = p[0];
  start[1] = p[1];
  start[2] = p[2] + ofs;

  // QSS: a map's light grid replaces the floor trace. The trace still runs
  // for a shadow, which is drawn at lightspot (QSS leaves that stale).
  // (?? for a hand-built worldmodel without the field)
  const grid = mod_lightgrid.value !== 0 ?
    cl.worldmodel.lightgrid ?? null :
    null;
  if (grid !== null && needSpot === false) {
    return rLightGridPoint(grid, start);
  }

  // Deliberate deviation (QuakeSpasm/Ironwail): trace 8192 units, not 2048
  const end = _lightPointEnd;
  end[0] = start[0];
  end[1] = start[1];
  end[2] = start[2] - LIGHTPOINT_MAXDIST;

  _lightRayOrg = start;
  _lightMaxDist = LIGHTPOINT_MAXDIST;

  // a world with lightdata is a loaded brush model: nodes and surfaces
  let r = recursiveLightPoint(cl.worldmodel, 0, start, end);

  if (r === -1) {
    r = 0;
  }

  return grid !== null ? rLightGridPoint(grid, start) : r;
}

// Leaves the light grid's light at the point in lightcolor; returns its mean
function rLightGridPoint(grid: LightGrid, p: Float32Array): number {
  sampleLightGrid(grid, p[0], p[1], p[2], dLightStyleValue, lightcolor);
  return ((lightcolor[0] + lightcolor[1] + lightcolor[2]) / 3) | 0;
}
