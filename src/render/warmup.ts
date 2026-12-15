// Origin: Icaro
// Web-only (no C source): compile the level's GPU pipelines behind the loading
// plaque using Three.js r187 WebGPURenderer.compileAsync().
//
// With TSL NodeMaterials and lightmap dynamic lights (no PointLight bucket
// recompilation), each material compiles once per level. rWarmupStart compiles
// the real scene (world BatchedMeshes exist once rNewMap has run) plus
// throwaway stand-in meshes for lazily created water, sky, sprite, particle and
// screen-warp materials so first frames do not stall on pipeline compilation.
//
// The loading plaque is held (rWarmupWhenReady) until compileAsync settles or
// R_WARMUP_MAX_WAIT_MS elapses. Without a renderer (Deno server, headless
// host, tests) nothing is started and rWarmupWhenReady calls back at once.

import * as THREE from "three";
import {
  glContextLost,
  isXRActive,
  type RendererLike,
  vidState,
} from "../platform/vid_state.ts";
import {
  rPolyBlendWarmupMesh,
  rSetupFog,
  rSpriteMaterial,
} from "./scene_passes.ts";
import { rWarmupMeshes } from "./world_surfaces.ts";
import { rWarpWarmupMesh } from "./screen_warp.ts";
import { rGetParticleMaterial } from "./particles/points.ts";
import { conDPrintf } from "../console/print.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import { rState } from "./render_state.ts";
import {
  asQuakeTexture,
  type FogScene,
  type QuakeTexture,
} from "./definitions.ts";
import type { RenderWorld } from "../platform/ports/render_port.ts";
import type { ViewRecord } from "../platform/ports/scene_port.ts";
import type { Model } from "../sim/model/types.ts";

export const R_WARMUP_MAX_WAIT_MS = 1500;

/** Tests only (rWarmupSetTest): a stand-in renderer and scene. */
interface WarmupTestHooks {
  renderer: RendererLike | null;
  scene: FogScene | null;
}

let _sprite: { texture: QuakeTexture; geometry: THREE.BufferGeometry } | null =
  null;
let _points: THREE.Sprite | null = null;
// stand-in meshes for water/sky/sprites/particles
let _extrasScene: FogScene | null = null;
let _camera: THREE.PerspectiveCamera | null = null;
let _test: WarmupTestHooks | null = null;

let _generation = 0;
let _pending = false;
let _waiting: (() => void) | null = null; // callback to run when the warm-up ends
let _timer: ReturnType<typeof setTimeout> | null = null; // the plaque wait cap

// the real camera once rSetupGL has made it, else a stand-in
export function rWarmupCamera(): THREE.PerspectiveCamera {
  if (rState.camera !== null) return rState.camera;
  if (_camera === null) _camera = new THREE.PerspectiveCamera();
  return _camera;
}

// The sprite, particle, water and sky stand-ins in one Scene so compileAsync
// compiles them with the live scene's fog node without modifying the live
// scene.
function rWarmupExtras(worldmodel: Model, live: FogScene): FogScene {
  const extrasScene: FogScene = _extrasScene === null ?
    (_extrasScene = new THREE.Scene()) :
    _extrasScene;
  extrasScene.fog = live.fog;
  extrasScene.fogNode = live.fogNode;

  for (let i = extrasScene.children.length - 1; i >= 0; i--) {
    extrasScene.remove(extrasScene.children[i]);
  }

  if (_sprite === null) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(12), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(8), 2),
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    _sprite = {
      // rSpriteMaterial takes a QuakeTexture, as the uploader gives
      texture: asQuakeTexture(
        new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat),
      ),
      geometry: geometry,
    };
  }

  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.Mesh(
      _sprite.geometry,
      rSpriteMaterial(_sprite.texture, i === 1),
    );
    mesh.frustumCulled = false;
    extrasScene.add(mesh);
  }

  const particles = rGetParticleMaterial();
  if (particles !== null && particles.map !== null) {
    if (_points === null) {
      _points = new THREE.Sprite(particles);
      _points.count = 1;
    } else {
      _points.material = particles;
    }

    _points.frustumCulled = false;
    extrasScene.add(_points);
  }

  // the screen warp's material, so the first dive doesn't compile it
  extrasScene.add(rWarpWarmupMesh());
  // and the view blend's (rPolyBlend), first drawn by the dive's liquid tint
  // or the first damage or pickup flash
  extrasScene.add(rPolyBlendWarmupMesh());

  const level = rWarmupMeshes(worldmodel);
  for (let i = 0; i < level.length; i++) extrasScene.add(level[i]);

  return extrasScene;
}

/** The message of whatever a compile threw, or "failed". */
function rWarmupErrorMessage(e: unknown): unknown {
  return typeof e === "object" && e !== null && "message" in e ?
    e.message :
    "failed";
}

function rWarmupFinish(generation: number): void {
  if (generation !== _generation) return;

  _pending = false;
  perfMeasure("map-warmup", "map-warmup-start");
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }

  const callback = _waiting;
  _waiting = null;
  if (callback !== null) callback();
}

function rWarmupCapped(generation: number): void {
  _timer = null;
  conDPrintf(
    "R_WarmupStart: gave up waiting after %d ms\n",
    R_WARMUP_MAX_WAIT_MS,
  );
  rWarmupFinish(generation);
}

async function rWarmupRun(
  r: RendererLike,
  s: FogScene,
  view: THREE.PerspectiveCamera,
  extras: FogScene | null,
  generation: number,
): Promise<void> {
  if (generation !== _generation || glContextLost() === true) return;
  // rWarmupStart checked that the renderer has compileAsync
  await r.compileAsync!(s, view);
  if (generation !== _generation || glContextLost() === true) return;
  if (extras !== null && extras.children.length > 0) {
    await r.compileAsync!(extras, view);
  }
}

/**
 * Called by clParseServerInfo after rNewMap (RenderSession.warmup). Starts
 * compiling the pipelines the level's first frames will need via
 * renderer.compileAsync(). `cl` is the RenderWorld (anything with the
 * worldmodel); `record` is the view record with the first frame's fog, which
 * the front-end has written from the client's resolved fog (fog.ts
 * fogFillFrame), or null to leave the scene's as is.
 */
export function rWarmupStart(
  cl: RenderWorld | null,
  record: ViewRecord | null = null,
): void {
  // a new map drops the previous one's pending plaque callback: the new
  // signon ends the new plaque
  _generation++;
  _pending = false;
  _waiting = null;
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }

  const r = _test !== null ? _test.renderer : vidState.renderer;
  const s = _test !== null ? _test.scene : rState.scene;
  if (
    r === null || typeof r.compileAsync !== "function" ||
    s === null || cl === null || cl.worldmodel === null ||
    isXRActive() === true || glContextLost() === true
  ) return;

  const view = rWarmupCamera();
  const generation = _generation;
  const t0 = performance.now();
  let extras = null;

  try {
    if (_test === null && record !== null) {
      // The scene's fog as its first frame will have it (fogNewMap has read
      // the map's): render objects compiled with other fog state are rebuilt
      // on that frame, which is what compiling them here is meant to avoid.
      rSetupFog(s, record);
    }
    extras = _test !== null ?
      new THREE.Scene() :
      rWarmupExtras(cl.worldmodel, s);
  } catch (e) {
    conDPrintf(
      "R_WarmupStart: %s\n",
      rWarmupErrorMessage(e),
    );
    return;
  }

  _pending = true;
  perfMark("map-warmup-start");
  _timer = setTimeout(rWarmupCapped, R_WARMUP_MAX_WAIT_MS, generation);

  rWarmupRun(r, s, view, extras, generation).then(() => {
    if (generation !== _generation) return;
    conDPrintf(
      "R_WarmupStart: compiled pipelines in %d ms\n",
      Math.round(performance.now() - t0),
    );
    rWarmupFinish(generation);
  }, (e) => {
    conDPrintf(
      "R_WarmupStart: %s\n",
      rWarmupErrorMessage(e),
    );
    rWarmupFinish(generation);
  });
}

// Tests only: stand in for the renderer and scene (video.ts and scene_passes.ts
// own the real ones, which need a browser); null restores them.
export function rWarmupSetTest(hooks: WarmupTestHooks | null): void {
  _test = hooks;
}

/**
 * Calls `callback` once the warm-up has finished or timed out: at once when
 * none is running. clSignonReply uses it to end the loading plaque.
 */
export function rWarmupWhenReady(callback: () => void): void {
  if (_pending === false) {
    callback();
    return;
  }

  _waiting = callback;
}

// Stops a warm-up in progress, for a disconnect before its compiles are ready,
// and runs the held plaque callback (once).
export function rWarmupCancel(): void {
  _generation++;
  _pending = false;
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }

  // the plaque callback still has to run, or the screen stays disabled
  // until the 60 s "load failed" reset
  const callback = _waiting;
  _waiting = null;
  if (callback !== null) callback();
}

export function rWarmupPending(): boolean {
  return _pending;
}
