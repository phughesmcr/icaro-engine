// Origin: WinQuake/gl_rlight.c; QuakeSpasm Quake/gl_rlight.c; Ironwail Quake/gl_rlight.c
// dynamic lighting
// R_AnimateLight follows Ironwail Quake/gl_rlight.c (3fa96fe): lightstyle
// interpolation and flat lightstyles.

import * as THREE from "three";
import {
  type LightGrid,
  sampleLightGrid,
} from "../core/model/bsp_lightgrid.ts";
import { modLeafPVS } from "../core/model/mod_shared.ts";
import { modPointInLeaf } from "../core/model/model.ts";
import { SURF_DRAWTILED, SURF_DRAWTURB } from "../core/model/mod_types.ts";
import {
  dotProduct,
  type Vec3Read,
  vectorCopy,
  vectorLength,
  vectorSubtract,
} from "../core/common/mathlib.ts";
import { DLight, MAX_DLIGHTS } from "../core/common/engine_defs.ts";
import {
  dLightStyleValue,
  gl_flashblend,
  mod_lightgrid,
  r_dynamic,
  r_novis,
} from "./glquake.ts";
import {
  MAXLIGHTMAPS,
  PLANE_X,
  PLANE_Y,
  PLANE_Z,
} from "../core/model/bspfile.ts";
import type { CvarDesc } from "../platform/vid_state.ts";
import { glCreateDlightCoronaMaterial } from "./gl_materials.ts";
import { rOrigin } from "../core/draw/render.ts";
import { rState } from "./r_state.ts";
import { rBound } from "../core/draw/r_bind.ts";
import type { MLeaf, MNode, Model, MSurface } from "../core/model/mod_types.ts";
import type {
  LightStyle,
  RenderFrame,
  RenderWorld,
} from "../core/draw/render_port.ts";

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
 * animated lightstyle at its average, 2 at its peak. Registered in gl_rmisc.ts.
 */
export const r_flatlightstyles: CvarDesc = {
  name: "r_flatlightstyles",
  string: "0",
  value: 0,
};

/**
 * r_lerplightstyles (Ironwail gl_rmain.c): interpolate between the 10 Hz
 * lightstyle steps. 0 = off, 1 = except abrupt changes (a flickering light),
 * 2 = always. Registered in gl_rmisc.ts.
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

// DYNAMIC LIGHTS BLEND RENDERING

// Blends into the frame's vBlend (the client's one array, vCalcBlend's
// output), as C's AddLightBlend writes view.c's v_blend.
/** @see WinQuake/gl_rlight.c AddLightBlend */
function addLightBlend(
  r: number,
  g: number,
  b: number,
  a2: number,
): void {
  if (rBound.rFrame === null) return;
  const vBlend = rBound.rFrame.vBlend;
  let a: number;

  vBlend[3] = a = vBlend[3] + a2 * (1 - vBlend[3]);

  const a2f = a2 / a;

  vBlend[0] = vBlend[0] * (1 - a2f) + r * a2f;
  vBlend[1] = vBlend[1] * (1 - a2f) + g * a2f;
  vBlend[2] = vBlend[2] * (1 - a2f) + b * a2f;
}

// rRenderDlight
//
// Renders a dynamic light using Three.js PointLight.

// Reusable vector for distance check
const _dlightV = new Float32Array(3);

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

// Pool of lightweight additive corona sprites for gl_flashblend 1 (zero
// PointLights and zero shader bucket recompilations).
const _dlightCoronaPool: THREE.Sprite[] = [];

// Default warm orange of GLQuake's flashblend corona for uncoloured dlights.
const DLIGHT_FLASHBLEND_COLOR = 0xffaa44;

function _getDlightCorona(index: number): THREE.Sprite {
  if (_dlightCoronaPool[index] != null) return _dlightCoronaPool[index];

  const material = glCreateDlightCoronaMaterial(DLIGHT_FLASHBLEND_COLOR);
  const sprite = new THREE.Sprite(material);
  sprite.frustumCulled = false;
  _dlightCoronaPool[index] = sprite;
  return sprite;
}

// Reach of a dynamic light: rAddDynamicLights stops where rad - dist
// falls to minlight.
export function rDlightDistance(light: DLight): number {
  return light.radius - light.minlight;
}

/** @see WinQuake/gl_rlight.c R_RenderDlight */
function rRenderDlight(
  light: DLight,
  dlightIndex: number,
): THREE.Sprite | null {
  const rad = light.radius * 0.35;

  vectorSubtract(light.origin, rOrigin, _dlightV);
  if (vectorLength(_dlightV) < rad) {
    // view is inside the dlight - add screen blend, and no corona
    addLightBlend(1, 0.5, 0, light.radius * 0.0003);
    return null;
  }

  const corona = _getDlightCorona(dlightIndex);
  corona.position.set(light.origin[0], light.origin[1], light.origin[2]);
  const diameter = rad * 2;
  corona.scale.set(diameter, diameter, 1);

  // Coloured dlights (2021 rerelease powerup glows) use their own colour;
  // white dlights keep GLQuake's orange corona tint.
  const tint = corona.material.userData.uTint.value;
  const color = light.color;
  if (color[0] === 1 && color[1] === 1 && color[2] === 1) {
    tint.setHex(DLIGHT_FLASHBLEND_COLOR, THREE.SRGBColorSpace);
  } else {
    tint.setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace);
  }

  return corona;
}

// rRenderDlights
//
// Updates lightweight additive dlight coronas when gl_flashblend 1 is set,
// without creating PointLights or recompiling scene shaders.

let _dlightLimit = MAX_DLIGHTS;

export function rSetDlightLimit(n: number): void {
  _dlightLimit = n;
}

/**
 * `frame` is the RenderFrame: its clock and dlights.
 * @see WinQuake/gl_rlight.c R_RenderDlights
 */
export function rRenderDlights(
  frame: RenderFrame,
  scene: THREE.Scene | null,
): void {
  if (gl_flashblend.value === 0) {
    rRemoveDlights();
    return;
  }

  rState.rDlightFrameCount = rState.rFrameCount + 1;

  let rendered = 0;

  const clDlights = frame.dlights;
  const time = frame.time; // a getter: one read, not one per light

  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = clDlights[i];
    const pooled = _dlightCoronaPool[i];

    const isActive = l != null && l.die >= time && l.radius > 0 &&
      rDlightDistance(l) > 0 && rendered < _dlightLimit;

    if (isActive) {
      rendered++;

      const corona = rRenderDlight(l, i);
      if (corona === null) {
        if (pooled != null && pooled.parent != null) {
          pooled.parent.remove(pooled);
        }
      } else if (scene != null && corona.parent == null) {
        scene.add(corona);
      }
    } else if (pooled != null && pooled.parent != null) {
      pooled.parent.remove(pooled);
    }
  }
}

// Not in C: removes every pooled dlight corona from its scene.
export function rRemoveDlights(): void {
  for (let i = 0; i < _dlightCoronaPool.length; i++) {
    const sprite = _dlightCoronaPool[i];
    if (sprite != null && sprite.parent != null) {
      sprite.parent.remove(sprite);
    }
  }
}

// DYNAMIC LIGHTS

/**
 * r_dlightpvs: a dynamic light only lights what its own leaf can see. Not in
 * id's engine, QuakeSpasm or Ironwail, where a dlight lights every surface and
 * entity inside its radius, through walls (Quake Info Pool bug 12, "light
 * shines through walls"). DarkPlaces limits a light to the leafs its own leaf's
 * PVS reaches; this does the same for world surfaces (rMarkLights) and for
 * entities (rDlightSeesLeaf). 0 is the old behaviour exactly. Registered in
 * gl_rmisc.ts.
 */
export const r_dlightpvs: CvarDesc = {
  name: "r_dlightpvs",
  string: "1",
  value: 1,
  archive: true,
};

// Each light slot's PVS row (a copy: the decompressed row is shared), with
// the light origin and world it was taken for. Rebuilt only when the light
// moves, so a static flash costs one decompress and a rocket one per frame.
const _pvsRows: Uint8Array[] = [];
const _pvsOrigin: Float32Array[] = [];
const _pvsWorld: (Model | null)[] = [];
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

// Whether each leaf holds a liquid surface, for leafHasWater.
const _waterLeafs = new WeakMap<MLeaf, boolean>();

/**
 * Whether `leaf` holds a liquid surface (a water portal, as the view's
 * gl_rsurf.ts rLeafNearWaterPortal), whatever `contentstransparent` says: on a
 * map not vised for transparent water (id1) the PVS doesn't connect the water
 * and the air on either side of the surface, so a light or an entity there
 * can't be judged by it. A light in such a leaf, or an entity in one, is
 * unfiltered, which is what QuakeSpasm and Ironwail do everywhere.
 * @see QuakeSpasm Quake/r_world.c R_MarkSurfaces nearwaterportal
 */
function leafHasWater(leaf: MLeaf): boolean {
  let water = _waterLeafs.get(leaf);
  if (water === undefined) {
    water = false;
    const marks = leaf.firstmarksurface;
    if (marks !== 0) {
      for (let i = 0; i < leaf.nummarksurfaces; i++) {
        if ((marks[i].flags & SURF_DRAWTURB) !== 0) {
          water = true;
          break;
        }
      }
    }
    _waterLeafs.set(leaf, water);
  }
  return water;
}

/**
 * Whether a light at `origin` with `radius` reaches a leaf below `node` that
 * holds a liquid surface (leafHasWater). Walks the nodes as rMarkLights does,
 * so the leaves tried are the ones the light could mark. Stops at the first.
 */
function dlightReachesWater(
  node: MNode | MLeaf,
  origin: ArrayLike<number>,
  radius: number,
): boolean {
  while (node.contents >= 0) {
    const plane = (node as MNode).plane!;
    const n = plane.normal;
    const dist = origin[0] * n[0] + origin[1] * n[1] + origin[2] * n[2] -
      plane.dist;
    if (dist > radius) node = (node as MNode).children[0]!;
    else if (dist < -radius) node = (node as MNode).children[1]!;
    else {
      if (dlightReachesWater((node as MNode).children[0]!, origin, radius)) {
        return true;
      }
      node = (node as MNode).children[1]!;
    }
  }
  return leafHasWater(node as MLeaf);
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
 * only one side (leafHasWater). So is a light whose radius reaches a leaf with
 * a liquid surface from a dry one (dlightReachesWater), or the surface and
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
    _pvsWorld[slot] !== world || cached[0] !== origin[0] ||
    cached[1] !== origin[1] || cached[2] !== origin[2] ||
    light.radius > _pvsRadius[slot]
  ) {
    const leaf = modPointInLeaf(origin, world);
    const bytes = (world.numleafs + 7) >> 3;
    if (
      leaf === world.leafs![0] || leafHasWater(leaf) ||
      dlightReachesWater(world.nodes![0], origin, light.radius)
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
    _pvsWorld[slot] = world;
  }
  return _pvsFilters[slot] !== 0 ? _pvsRows[slot] : null;
}

const _leafProbe = new Float32Array(3);

/**
 * The PVS bit number of the leaf holding `origin` in `world`, for
 * rDlightSeesLeaf; -1 when nothing is filtered (r_dlightpvs 0, r_novis 1,
 * `origin` is inside solid, or its leaf holds a liquid surface: a light on
 * the other side of it would be rejected, leafHasWater). `lift` is how far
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
  if (leaf === world.leafs![0] && lift > 0) {
    _leafProbe[0] = origin[0];
    _leafProbe[1] = origin[1];
    _leafProbe[2] = origin[2] + lift;
    leaf = modPointInLeaf(_leafProbe, world);
  }
  if (leaf._leafIndex === 0 || leafHasWater(leaf)) return -1;
  return leaf._leafIndex - 1;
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
  let node: MNode | MLeaf = world.nodes![0];
  while (node.contents >= 0) {
    const plane = (node as MNode).plane!;
    const n = plane.normal;
    const dist = cx * n[0] + cy * n[1] + cz * n[2] - plane.dist;
    const r = ex * Math.abs(n[0]) + ey * Math.abs(n[1]) + ez * Math.abs(n[2]);
    if (dist > r) node = (node as MNode).children[0]!;
    else if (dist < -r) node = (node as MNode).children[1]!;
    else return -1;
  }
  const leaf = node as MLeaf;
  if (leaf._leafIndex === 0 || leafHasWater(leaf)) return -1;
  return leaf._leafIndex - 1;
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
 * @see WinQuake/gl_rlight.c R_MarkLights
 */
export function rMarkLights(
  light: DLight,
  num: number,
  node: MNode | MLeaf,
  surfaces: MSurface[],
  pvs: Uint8Array | null = null,
  stamp = 0,
): void {
  if (node.contents < 0) {
    if (pvs !== null) {
      const leaf = node as MLeaf;
      const bit = leaf._leafIndex - 1; // leaf 0 is solid and has no bit
      const marks = leaf.firstmarksurface;
      if (bit >= 0 && marks !== 0 && (pvs[bit >> 3] & (1 << (bit & 7))) !== 0) {
        for (let i = 0; i < leaf.nummarksurfaces; i++) {
          marks[i].dlightpvs = stamp;
        }
      }
    }
    return;
  }

  // contents >= 0: a node, with a plane (C passes leaves as mnode_t * too)
  const splitplane = (node as MNode).plane!;
  const dist = dotProduct(light.origin, splitplane.normal) - splitplane.dist;

  // a node's children are never NULL (loadNodes)
  if (dist > light.radius) {
    rMarkLights(light, num, (node as MNode).children[0]!, surfaces, pvs, stamp);
    return;
  }

  if (dist < -light.radius) {
    rMarkLights(light, num, (node as MNode).children[1]!, surfaces, pvs, stamp);
    return;
  }

  rMarkLights(light, num, (node as MNode).children[0]!, surfaces, pvs, stamp);
  rMarkLights(light, num, (node as MNode).children[1]!, surfaces, pvs, stamp);

  const maxdist = light.radius * light.radius;
  // mark the polygons
  const word = num >> 5;
  const bit = 1 << (num & 31);
  const surfStart = (node as MNode).firstsurface;
  const dlightframecount = rState.rDlightFrameCount;
  for (let i = 0; i < (node as MNode).numsurfaces; i++) {
    const surf = surfaces[surfStart + i];
    if (surf === undefined) continue;
    if (pvs !== null && surf.dlightpvs !== stamp) continue;
    const info = surf.texinfo ?? null;
    if (info === null) continue; // every BSP face has one (loadFaces)

    // clamp center of light to corner and check brightness
    const normal = surf.plane!.normal; // every BSP face has a plane
    const ix = light.origin[0] - normal[0] * dist;
    const iy = light.origin[1] - normal[1] * dist;
    const iz = light.origin[2] - normal[2] * dist;
    const lmvecs = surf.lmvecs ?? info.vecs;
    const sv = lmvecs[0];
    const tv = lmvecs[1];
    // C's s and t are ints, so both assignments truncate (`| 0`)
    let l = ix * sv[0] + iy * sv[1] + iz * sv[2] + sv[3] -
      surf.texturemins[0];
    let s = (l + 0.5) | 0;
    if (s < 0) s = 0;
    else if (s > surf.extents[0]) s = surf.extents[0];
    s = (l - s) | 0;
    l = ix * tv[0] + iy * tv[1] + iz * tv[2] + tv[3] - surf.texturemins[1];
    let t = (l + 0.5) | 0;
    if (t < 0) t = 0;
    else if (t > surf.extents[1]) t = surf.extents[1];
    t = (l - t) | 0;
    // a DECOUPLED_LM face's texels are not world units
    if (surf.lmvecs != null) {
      s /= Math.hypot(sv[0], sv[1], sv[2]);
      t /= Math.hypot(tv[0], tv[1], tv[2]);
    }
    // compare to minimum light
    if (s * s + t * t + dist * dist >= maxdist) continue;

    if (surf.dlightframe !== dlightframecount) {
      // QuakeSpasm only sets the light's own word here, which leaves
      // last frame's bits in the other words; clear them all.
      surf.dlightbits.fill(0);
      surf.dlightframe = dlightframecount;
    }

    surf.dlightbits[word] |= bit;
  }
}

/**
 * `frame` gives the clock and dlights, `world` the worldmodel.
 * @see WinQuake/gl_rlight.c R_PushDlights
 */
export function rPushDlights(
  frame: RenderFrame,
  world: RenderWorld | null,
): void {
  if (gl_flashblend.value) {
    return;
  }

  rState.rDlightFrameCount = rState.rFrameCount + 1; // because the count hasn't
  //  advanced yet for this frame

  // world is not null: the client binds its world before it renders a view
  // (rBindScene); only tests unbind it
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
    // a world with nodes has surfaces (modLoadBrushModel)
    const pvs = rDlightPvs(i, l, worldmodel);
    rMarkLights(
      l,
      i,
      worldmodel.nodes[0],
      worldmodel.surfaces!,
      pvs,
      pvs !== null ? ++_pvsStamp : 0,
    );
  }
}

// LIGHT SAMPLING

export const lightspot = new Float32Array(3);

// recursiveLightPoint

// Not exported: it reads the trace state that only rLightPoint resets.
/** @see WinQuake/gl_rlight.c RecursiveLightPoint */
function recursiveLightPoint(
  node: MNode | MLeaf | null,
  start: Vec3Read,
  end: Vec3Read,
  surfaces: MSurface[],
  depth = 0,
): number {
  if (node === null || node.contents < 0) {
    return -1; // didn't hit anything
  }

  // calculate mid point
  // contents >= 0: a node (C reads node->plane unchecked)
  const plane = (node as MNode).plane;
  if (plane === null) return -1;

  // Optimize for axial planes (very common in Quake maps)
  let front, back;
  switch (plane.type) {
    case PLANE_X:
      front = start[0] - plane.dist;
      back = end[0] - plane.dist;
      break;
    case PLANE_Y:
      front = start[1] - plane.dist;
      back = end[1] - plane.dist;
      break;
    case PLANE_Z:
      front = start[2] - plane.dist;
      back = end[2] - plane.dist;
      break;
    default:
      front = dotProduct(start, plane.normal) - plane.dist;
      back = dotProduct(end, plane.normal) - plane.dist;
      break;
  }

  const side = front < 0 ? 1 : 0;

  if ((back < 0) === (front < 0)) {
    return recursiveLightPoint(
      (node as MNode).children[side],
      start,
      end,
      surfaces,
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
  let r: number = recursiveLightPoint(
    (node as MNode).children[side],
    start,
    mid,
    surfaces,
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
  rState.lightplane = plane;

  const surfStart = (node as MNode).firstsurface;
  for (let i = 0; i < (node as MNode).numsurfaces; i++) {
    const surf = surfaces[surfStart + i];
    if (surf === undefined) continue;

    if (surf.flags & SURF_DRAWTILED) {
      continue; // no lightmaps
    }

    const tex = surf.texinfo ?? null;
    if (tex === null) continue; // every BSP face has one (loadFaces)

    // r_light.c RecursiveLightPoint declares s, t, ds and dt as int, so the
    // assignment truncates toward zero (`| 0`), as Ironwail's (int) casts do.
    const lmvecs = surf.lmvecs ?? tex.vecs;
    const s = (dotProduct(mid, lmvecs[0]) + lmvecs[0][3]) | 0;
    const t = (dotProduct(mid, lmvecs[1]) + lmvecs[1][3]) | 0;

    if (s < surf.texturemins[0] || t < surf.texturemins[1]) {
      continue;
    }

    const ds = s - surf.texturemins[0];
    const dt = t - surf.texturemins[1];

    if (ds > surf.extents[0] || dt > surf.extents[1]) {
      continue;
    }

    // Deliberate deviation (QuakeSpasm/Ironwail RecursiveLightPoint): id
    // returns black at the first lightmapped surface without samples.
    // Overlapping surfaces with mixed lighting data made models pitch
    // black in lit areas, so look on for a lit surface within 8 units.
    const sp = surf.plane!; // and a plane (loadFaces)
    const sfront = dotProduct(_lightRayOrg, sp.normal) - sp.dist;
    const sback = dotProduct(end, sp.normal) - sp.dist;
    const dx = end[0] - _lightRayOrg[0];
    const dy = end[1] - _lightRayOrg[1];
    const dz = end[2] - _lightRayOrg[2];
    const dist = sfront / (sfront - sback) *
      Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (surf.samples === null) {
      _lightMaxDist = Math.min(_lightMaxDist, dist + 8);
      continue;
    }

    if (dist >= _lightMaxDist) {
      return 0;
    }

    const shift = surf.lmshift;
    const ds4 = ds >> shift;
    const dt4 = dt >> shift;

    const lightmap = surf.samples;
    r = 0;
    if (lightmap && surf.rgbsamples === true) {
      // QuakeSpasm (lit support via lordhavoc): *3 for colour. id's
      // point sample, not QuakeSpasm's bilinear filter, as for mono.
      let lightmapOffset = (surf.sampleOffset || 0) +
        (dt4 * ((surf.extents[0] >> shift) + 1) + ds4) * 3;
      let g = 0;
      let b = 0;

      for (
        let maps = 0;
        maps < MAXLIGHTMAPS && surf.styles[maps] !== 255;
        maps++
      ) {
        const scale = dLightStyleValue[surf.styles[maps]];
        r += lightmap[lightmapOffset] * scale;
        g += lightmap[lightmapOffset + 1] * scale;
        b += lightmap[lightmapOffset + 2] * scale;
        lightmapOffset += ((surf.extents[0] >> shift) + 1) *
          ((surf.extents[1] >> shift) + 1) * 3;
      }

      r >>= 8;
      g >>= 8;
      b >>= 8;
      lightcolor[0] = r;
      lightcolor[1] = g;
      lightcolor[2] = b;
      // QuakeSpasm R_LightPoint returns the mean of the three
      return ((r + g + b) / 3) | 0;
    } else if (lightmap) {
      let lightmapOffset = (surf.sampleOffset || 0) +
        dt4 * ((surf.extents[0] >> shift) + 1) + ds4;

      for (
        let maps = 0;
        maps < MAXLIGHTMAPS && surf.styles[maps] !== 255;
        maps++
      ) {
        const scale = dLightStyleValue[surf.styles[maps]];
        r += lightmap[lightmapOffset] * scale;
        lightmapOffset += ((surf.extents[0] >> shift) + 1) *
          ((surf.extents[1] >> shift) + 1);
      }

      r >>= 8;
    }

    lightcolor[0] = lightcolor[1] = lightcolor[2] = r;
    return r;
  }

  // go down back side
  return recursiveLightPoint(
    (node as MNode).children[side ? 0 : 1],
    mid,
    end,
    surfaces,
    depth + 1,
  );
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

  let r = recursiveLightPoint(
    // a world with lightdata is a loaded brush model: nodes and surfaces
    cl.worldmodel.nodes![0],
    start,
    end,
    cl.worldmodel.surfaces!,
  );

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
