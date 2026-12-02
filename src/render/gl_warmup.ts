// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Web-only (no C source): compile the level's GPU pipelines behind the loading
// plaque using Three.js r187 WebGPURenderer.compileAsync().
//
// With TSL NodeMaterials and lightmap dynamic lights (no PointLight bucket
// recompilation), each material compiles once per level. R_WarmupStart compiles
// the real scene (world BatchedMeshes exist once R_NewMap has run) plus
// throwaway stand-in meshes for lazily created water, sky, sprite and particle
// materials so first frames do not stall on pipeline compilation.
//
// The loading plaque is held (R_WarmupWhenReady) until compileAsync settles or
// R_WARMUP_MAX_WAIT_MS elapses. Without a renderer (Deno server, headless
// host, tests) nothing is started and R_WarmupWhenReady calls back at once.

import * as THREE from "three";
import {
  GL_ContextLost,
  isXRActive,
  vid_state,
} from "../platform/vid_state.ts";
import { R_SetupFog, R_SpriteMaterial } from "./gl_rmain.ts";
import { R_WarmupMeshes } from "./gl_rsurf.ts";
import { R_GetParticleMaterial } from "./r_part.ts";
import { Con_DPrintf } from "../core/common.ts";
import { r_state } from "./r_state.ts";

export const R_WARMUP_MAX_WAIT_MS = 1500;

let _sprite = null; // { texture, geometry }
let _points = null;
let _extrasScene = null; // stand-in meshes for water/sky/sprites/particles
let _camera = null;
let _test = null;

let _generation = 0;
let _pending = false;
let _waiting = null; // callback to run when the warm-up ends
let _timer = null; // the plaque wait cap

// the real camera once R_SetupGL has made it, else a stand-in
export function R_WarmupCamera() {
  if (r_state.camera !== null) return r_state.camera;
  if (_camera === null) _camera = new THREE.PerspectiveCamera();
  return _camera;
}

// The sprite, particle, water and sky stand-ins in one Scene so compileAsync
// compiles them with the live scene's fog node without modifying the live
// scene.
function R_WarmupExtras(worldmodel, live) {
  if (_extrasScene === null) _extrasScene = new THREE.Scene();
  _extrasScene.fog = live.fog;
  _extrasScene.fogNode = live.fogNode;

  for (let i = _extrasScene.children.length - 1; i >= 0; i--) {
    _extrasScene.remove(_extrasScene.children[i]);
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
      texture: new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat),
      geometry: geometry,
    };
  }

  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.Mesh(
      _sprite.geometry,
      R_SpriteMaterial(_sprite.texture, i === 1),
    );
    mesh.frustumCulled = false;
    _extrasScene.add(mesh);
  }

  const particles = R_GetParticleMaterial();
  if (particles !== null && particles.map !== null) {
    if (_points === null) {
      _points = new THREE.Sprite(particles);
      _points.count = 1;
    } else {
      _points.material = particles;
    }

    _points.frustumCulled = false;
    _extrasScene.add(_points);
  }

  const level = R_WarmupMeshes(worldmodel);
  for (let i = 0; i < level.length; i++) _extrasScene.add(level[i]);

  return _extrasScene;
}

function R_WarmupFinish(generation) {
  if (generation !== _generation) return;

  _pending = false;
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }

  const callback = _waiting;
  _waiting = null;
  if (callback !== null) callback();
}

function R_WarmupCapped(generation) {
  _timer = null;
  Con_DPrintf(
    "R_WarmupStart: gave up waiting after %d ms\n",
    R_WARMUP_MAX_WAIT_MS,
  );
  R_WarmupFinish(generation);
}

async function R_WarmupRun(r, s, view, extras, generation) {
  if (generation !== _generation || GL_ContextLost() === true) return;
  await r.compileAsync(s, view);
  if (generation !== _generation || GL_ContextLost() === true) return;
  if (extras !== null && extras.children.length > 0) {
    await r.compileAsync(extras, view);
  }
}

/**
 * Called by CL_ParseServerInfo after R_NewMap (RenderSession.warmup). Starts
 * compiling the pipelines the level's first frames will need via
 * renderer.compileAsync(). `cl` is the RenderWorld (anything with the
 * worldmodel); `fog` is the first frame's fog, which the client has already
 * resolved (gl_fog.ts Fog_FillFrame), or null to leave the scene's as is.
 */
export function R_WarmupStart(cl, fog = null) {
  // a new map drops the previous one's pending plaque callback: the new
  // signon ends the new plaque
  _generation++;
  _pending = false;
  _waiting = null;
  if (_timer !== null) {
    clearTimeout(_timer);
    _timer = null;
  }

  const r = _test !== null ? _test.renderer : vid_state.renderer;
  const s = _test !== null ? _test.scene : r_state.scene;
  if (
    r === null || typeof r.compileAsync !== "function" ||
    s === null || cl === null || cl.worldmodel === null ||
    isXRActive() === true || GL_ContextLost() === true
  ) return;

  const view = R_WarmupCamera();
  const generation = _generation;
  const t0 = performance.now();
  let extras = null;

  try {
    if (_test === null && fog !== null) {
      // The scene's fog as its first frame will have it (Fog_NewMap has read
      // the map's): render objects compiled with other fog state are rebuilt
      // on that frame, which is what compiling them here is meant to avoid.
      R_SetupFog(s, fog);
    }
    extras = _test !== null ?
      new THREE.Scene() :
      R_WarmupExtras(cl.worldmodel, s);
  } catch (e) {
    Con_DPrintf(
      "R_WarmupStart: %s\n",
      e !== null && e !== undefined ? e.message : "failed",
    );
    return;
  }

  _pending = true;
  _timer = setTimeout(R_WarmupCapped, R_WARMUP_MAX_WAIT_MS, generation);

  R_WarmupRun(r, s, view, extras, generation).then(() => {
    if (generation !== _generation) return;
    Con_DPrintf(
      "R_WarmupStart: compiled pipelines in %d ms\n",
      Math.round(performance.now() - t0),
    );
    R_WarmupFinish(generation);
  }, (e) => {
    Con_DPrintf(
      "R_WarmupStart: %s\n",
      e !== null && e !== undefined ? e.message : "failed",
    );
    R_WarmupFinish(generation);
  });
}

// Tests only: stand in for the renderer and scene (vid.js and gl_rmain.ts
// own the real ones, which need a browser); null restores them.
export function R_WarmupSetTest(hooks) {
  _test = hooks;
}

/**
 * Calls `callback` once the warm-up has finished or timed out: at once when
 * none is running. CL_SignonReply uses it to end the loading plaque.
 */
export function R_WarmupWhenReady(callback) {
  if (_pending === false) {
    callback();
    return;
  }

  _waiting = callback;
}

// Stops a warm-up in progress, for a disconnect before its compiles are ready,
// and runs the held plaque callback (once).
export function R_WarmupCancel() {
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

export function R_WarmupPending() {
  return _pending;
}
