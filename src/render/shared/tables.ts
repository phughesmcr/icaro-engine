// Origin: Icaro; WinQuake/gl_rmain.c
// The scene tables' storage (platform/ports/scene_port.ts): what the backend
// allocates (scene_tables.ts) and the front-end fills. The light styles and the
// scene's polygons are also written outside a view, so their arrays are here.

import {
  BLOCK_HEIGHT,
  type CoronaList,
  type DlightList,
  type InstanceTable,
  type LightmapChanges,
  LM_DLIGHT,
  SCENE_POLY_MAX_RUNS,
  SCENE_POLY_RUN_INTS,
  type ScenePolyList,
  type ViewRecord,
} from "../../platform/ports/scene_port.ts";
import { MAX_DLIGHTS, MAX_VISEDICTS } from "../../sim/limits.ts";

/** An .mdl's normals: the backend decodes its poses with them. */
export { rAvertexNormals } from "../../sim/model/normals.ts";

/** @see WinQuake/gl_rmain.c d_lightstylevalue */
export const dLightStyleValue = new Int32Array(256);

/** MAX_VISEDICTS + 2 rows: the weapon and the mirror's body. */
export const INSTANCE_CAPACITY = MAX_VISEDICTS + 2;

/** An instance table of `rows` rows: the backend's, or a test's. */
export function newInstanceTable(rows: number): InstanceTable {
  return {
    count: 0,
    kind: new Uint8Array(rows),
    flags: new Uint16Array(rows),
    key: new Int32Array(rows),
    label: new Int32Array(rows),
    mesh: new Int32Array(rows),
    skin: new Int32Array(rows),
    modelSkin: new Int32Array(rows).fill(-1),
    modelSkinFirst: new Int32Array(rows).fill(-1),
    skinImage: new Array(rows).fill(""),
    firstSurface: new Int32Array(rows),
    surfaceCount: new Int32Array(rows),
    origin: new Float32Array(rows * 3),
    angles: new Float32Array(rows * 3),
    scale: new Float32Array(rows),
    alpha: new Uint8Array(rows),
    colormod: new Int32Array(rows),
    frame: new Int32Array(rows),
    pose1: new Int32Array(rows),
    pose2: new Int32Array(rows),
    blend: new Float64Array(rows),
    bones: new Array(rows).fill(null),
    shadedots: new Int32Array(rows).fill(-1),
    shade: new Float64Array(rows * 3),
    shadeVector: new Float32Array(rows * 3),
    shadowSpot: new Float32Array(rows * 3),
    originZ: new Float32Array(rows),
    right: new Float32Array(rows * 3),
    up: new Float32Array(rows * 3),
    extents: new Float32Array(rows * 4),
    portal: new Int8Array(rows),
    portalDepth: new Float32Array(rows),
  };
}

/** An empty list, for every dynamic light. */
export function newCoronaList(): CoronaList {
  return {
    origin: new Float32Array(MAX_DLIGHTS * 3),
    radius: new Float32Array(MAX_DLIGHTS),
    color: new Float32Array(MAX_DLIGHTS * 3),
    count: 0,
  };
}

/** A list with no light lit. */
export function newDlightList(): DlightList {
  return {
    count: 0,
    data: new Float32Array(MAX_DLIGHTS * 8),
    clusters: new Uint32Array(0),
  };
}

/**
 * A view record as the backend reads it before any view: an empty rectangle
 * at scale 1, the world drawn, no target, gamma and contrast 1, the clock at
 * 0 and no fog.
 */
export function newViewRecord(): ViewRecord {
  const fogColor = new Float32Array(4);
  fogColor[3] = 1;
  return {
    vrect: new Int32Array(4),
    vrectScale: 1,
    origin: new Float32Array(3),
    angles: new Float32Array(3),
    fovX: 0,
    fovY: 0,
    viewWiden: 1,
    fovScaleX: 1,
    fovScaleY: 1,
    eye: new Float32Array(3),
    forward: new Float32Array(3),
    right: new Float32Array(3),
    up: new Float32Array(3),
    inLiquid: false,
    litWater: false,
    refractWater: false,
    showWorld: true,
    refused: false,
    fullLight: 0,
    dynamicLightmaps: false,
    dlightPixel: false,
    drawworld: true,
    viewsdrawn: 0,
    viewtarget: -1,
    skyMask: false,
    mirrorPlane: new Float32Array(4),
    portalTarget: -1,
    portalPlane: new Float32Array(4),
    portalScale: 1,
    unlitMap: false,
    signon: false,
    vrbaseangles: new Float32Array(3),
    vrbaseorigin: new Float32Array(3),
    vrbaseknown: false,
    vBlend: new Float32Array(4),
    showTris: 0,
    gamma: 1,
    contrast: 1,
    brushPolys: 0,
    forceunderwater: false,
    time: 0,
    waterTime: 0,
    fogDensity: 0,
    fogColor,
    skyfog: 0,
    fastSky: false,
    skyAlpha: 1,
    skyWind: new Float32Array(4),
    oldWaterWave: 0,
  };
}

/** The most vertices a frame holds (a triangle takes three) */
export const SCENE_POLY_MAX_VERTS = 16384;

/** The frame's list. Read by the renderer; written only by frontend/scene_poly.ts. */
export const scenePolyList: ScenePolyList = {
  pos: new Float32Array(SCENE_POLY_MAX_VERTS * 3),
  uv: new Float32Array(SCENE_POLY_MAX_VERTS * 2),
  color: new Uint8Array(SCENE_POLY_MAX_VERTS * 4),
  runs: new Int32Array(SCENE_POLY_MAX_RUNS * SCENE_POLY_RUN_INTS),
  verts: 0,
  runCount: 0,
  serial: 0,
};

/** A face this near the viewer's plane is on neither side (glquake.h). */
export const BACKFACE_EPSILON = 0.01;

/** Empties page i's change: no planes and no rows. */
export function lightmapChangeClear(changes: LightmapChanges, i: number): void {
  changes.dirty[i] = 0;
  changes.rows.fill(0, i * BLOCK_HEIGHT, (i + 1) * BLOCK_HEIGHT);
}

/** Marks the first `pages` pages' dynamic light plane changed, whole. */
export function lightmapChangesMarkAll(
  changes: LightmapChanges,
  pages: number,
): void {
  for (let i = 0; i < pages; i++) changes.dirty[i] |= 1 << LM_DLIGHT;
  changes.rows.fill(1, 0, pages * BLOCK_HEIGHT);
}
