// Origin: Icaro
// Web-only (no C source): compile the level's GPU pipelines behind the loading
// plaque using Three.js r187 WebGPURenderer.compileAsync().
//
// With TSL NodeMaterials and lightmap dynamic lights (no PointLight bucket
// recompilation), each material compiles once per level. rWarmupStart compiles
// the real scene (world BatchedMeshes exist once newMap has run) plus
// throwaway stand-in meshes for lazily created water, sky, sprite, particle and
// screen-warp materials so first frames do not stall on pipeline compilation.
//
// The loading plaque is held (rWarmupWhenReady) until compileAsync settles or
// R_WARMUP_MAX_WAIT_MS elapses. Frames drawn after the cap run between the
// compile's yields. A renderer compiles one warm-up at a time: a new map's waits
// for the last one's compileAsync to settle. Without a renderer (Deno server, headless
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
import { rGammaWarmup } from "./gamma.ts";
import { rPostprocessWarmupTarget } from "./post_process.ts";
import { rGetParticleMaterial } from "./particles/points.ts";
import { conDPrintf } from "../console/print.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import { rState } from "./render_state.ts";
import {
  asQuakeTexture,
  type FogScene,
  type QuakeTexture,
} from "./definitions.ts";
import type { ViewRecord } from "../platform/ports/scene_port.ts";
import type { WorldWarmup } from "./world_load.ts";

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

// The newest run until it settles. Overlapping compileAsync calls throw in
// three 0.187.0 (mrdoob/three.js#35315), so the next run on the same renderer
// waits for `done`, which does not reject.
let _inFlight: { renderer: RendererLike; done: Promise<void> } | null = null;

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
function rWarmupExtras(level: WorldWarmup, live: FogScene): FogScene {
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

  // the view blend's material (rPolyBlend), first drawn by a liquid's tint or
  // the first damage or pickup flash
  extrasScene.add(rPolyBlendWarmupMesh());

  const meshes = rWarmupMeshes(level);
  for (let i = 0; i < meshes.length; i++) extrasScene.add(meshes[i]);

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

// Compiles the scene's pipelines for the view's target (post_process.ts), not
// the canvas, whose formats differ. three reads the target and `depth` before
// compileAsync returns, so frames drawn while it goes on have their own.
// setRenderTarget would not do: three binds that target again after each
// pipeline, and leaves it bound.
function rWarmupCompileView(
  r: RendererLike,
  s: FogScene,
  view: THREE.PerspectiveCamera,
): Promise<unknown> {
  const depth = r.depth;
  r.setOutputRenderTarget(rPostprocessWarmupTarget());
  r.depth = true;
  try {
    return r.compileAsync(s, view);
  } finally {
    r.depth = depth;
    r.setOutputRenderTarget(null);
  }
}

async function rWarmupRun(
  r: RendererLike,
  s: FogScene,
  view: THREE.PerspectiveCamera,
  extras: FogScene | null,
  generation: number,
  previous: Promise<void> | null,
): Promise<void> {
  // with nothing in flight the first compile starts inside rWarmupStart
  if (previous !== null) await previous;
  // XR may have started during that wait, and its frames are not compiled here
  if (
    generation !== _generation || glContextLost() === true ||
    isXRActive() === true
  ) return;
  // rWarmupStart checked that the renderer has compileAsync
  await rWarmupCompileView(r, s, view);
  if (generation !== _generation || glContextLost() === true) return;
  if (extras !== null && extras.children.length > 0) {
    await rWarmupCompileView(r, extras, view);
    if (generation !== _generation || glContextLost() === true) return;
    // the pass that draws the view to the canvas
    const gamma = rGammaWarmup();
    await r.compileAsync(gamma.scene, gamma.camera);
  }
}

/**
 * Called by clParseServerInfo after newMap (RenderSession.warmup). Starts
 * compiling the pipelines the level's first frames will need via
 * renderer.compileAsync(). `level` is the loaded map's (world_load.ts
 * rWorldWarmup), null for none; `record` is the view record with the first
 * frame's fog, which the front-end has written from the client's resolved fog
 * (fog.ts fogFillFrame), or null to leave the scene's as is.
 */
export function rWarmupStart(
  level: WorldWarmup | null,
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
    s === null || level === null ||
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
    extras = _test !== null ? new THREE.Scene() : rWarmupExtras(level, s);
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

  const previous = _inFlight !== null && _inFlight.renderer === r ?
    _inFlight.done :
    null;
  const done: Promise<void> = rWarmupRun(
    r,
    s,
    view,
    extras,
    generation,
    previous,
  ).then(() => {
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
  }).finally(() => {
    if (_inFlight !== null && _inFlight.done === done) _inFlight = null;
  });
  _inFlight = { renderer: r, done };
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
