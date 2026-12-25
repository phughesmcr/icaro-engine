// Origin: WinQuake/gl_rmain.c; WinQuake/glquake.h; WinQuake/r_sprite.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/r_sprite.c; Ironwail Quake/gl_rmain.c; Quakespasm-Spiked Quake/gl_rmain.c; WinQuake/gl_rmisc.c
// Main GL renderer, and the GL definitions.

import { URL_SAFE } from "../platform/trust.ts";
import * as THREE from "three";
import { sysFloatTime } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import {
  d8to24table,
  isXRActive,
  vid_vsync,
  vidCheckSize,
  vidState,
  vidViewHardPixels,
  vidViewScale,
  XR_SCALE,
  xrGetControllerWorldPose,
  xrPolyBlend,
  xrRenderHUD,
  xrSetCamera,
} from "../platform/vid_state.ts";
import type { CvarDesc } from "../platform/cvar_desc.ts";
import { glGetSceneFogNode, glSetSceneFog } from "./materials/nodes.ts";
import { glCreateSpriteMaterial } from "./materials/sprites.ts";
import {
  glSetOldWater,
  glSetSkyFog,
  glTintedSpriteMaterial,
} from "./materials/surfaces.ts";
import { rGammaBeginView, rGammaCorrect } from "./gamma.ts";
import {
  rPostprocessBeginView,
  rPostprocessEndFrame,
  rPostprocessEndView,
  rPostprocessPending,
} from "./post_process.ts";
import { r_softemu, r_softemu_metric } from "./software_emulation.ts";
import { rDrawDebugLines, rShowTris } from "./debug_view.ts";
import { vidDynResFrame, vidDynResInit } from "./dynamic_resolution.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import {
  colormodChannel,
  ENTALPHA_DEFAULT,
  ENTALPHA_ONE,
  ENTALPHA_ZERO,
} from "../sim/limits.ts";
import { angleVectors, scaleFov } from "../sim/mathlib.ts";
import {
  rCleanupSkyMeshes as rCleanupSkyMeshesRsurf,
  rDrawWorld as rDrawWorldImpl,
  rHideWorld,
} from "./world_surfaces.ts";
import { rDrawBrushModel as rDrawBrushModelRsurf } from "./brush_draw.ts";
import { rMirrorItems } from "./mirror_chain.ts";
import { rMirrorCleanup, rMirrorPass } from "./mirror.ts";
import {
  rEntAlphaApply,
  rEntAlphaApplyMesh,
  rEntAlphaIsClone,
} from "./entity_alpha.ts";
import { d2dGetTexture } from "../ui/draw2d.ts";
import type { RendererContextLike } from "../platform/vid_state.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type { FogScene, QuakeObject3D, QuakeTexture } from "./definitions.ts";
import { rRenderDlights, rSetDynamicLights } from "./dynamic_light.ts";
import {
  rDraw2DFlush,
  rTargetBind,
  rTargetFirstView,
  rTargetFor,
  rTargetNextFrame,
} from "./draw2d_pass.ts";
import {
  rGPUTimeBeginFrame,
  rGPUTimeEndFrame,
  rGPUTimeInit,
} from "./gpu_time.ts";
import { dynresHeld } from "../util/dynres.ts";
import { rSetSkyMask } from "./sky_chain.ts";
import { rDrawScenePolys } from "./scene_poly_draw.ts";
import {
  _skyMeshesThisFrame,
  rSetStatic,
  rSyncSceneMatrix,
} from "./surface_state.ts";
import { aliasBatchDraw } from "./alias_batch.ts";
import {
  glDrawAliasShadow,
  rDrawAliasModel as rDrawAliasModelMesh,
} from "./mesh.ts";
import {
  r_particles,
  rAddLast,
  rDrawParticles as rDrawParticlesImpl,
  rHideParticles,
  rInitParticles,
  rSetParticleScene,
  rShowParticles,
} from "./particles/points.ts";
import {
  entityMeshesInScene,
  entityMeshesThisFrame,
  spriteAdditiveDecalMaterials,
  spriteAdditiveMaterials,
  spriteDecalMaterials,
  spriteMaterials,
} from "./entity_meshes.ts";
import { threeScene } from "./three_scene.ts";
import {
  rPortalClip,
  rPortalMaterial,
  rPortalNoteView,
  rPortalRender,
  rPortalTarget,
} from "./portal_pass.ts";
import { rBlendLightmaps } from "./lightmap.ts";
import {
  INSTANCE_ADDITIVE,
  INSTANCE_ALIAS,
  INSTANCE_BRUSH,
  INSTANCE_DECAL,
  INSTANCE_GUN,
  INSTANCE_MIRROR_ONLY,
  INSTANCE_PORTAL,
  INSTANCE_SHADOW,
  INSTANCE_SKELETAL,
  INSTANCE_SPRITE,
  INSTANCE_VIEWMODEL,
  type InstanceTable,
  type ScenePass,
  type ViewRecord,
} from "../platform/ports/scene_port.ts";
import { rReadFrameClock } from "./surface_anim.ts";
import { type DrawCache, drawCache } from "./draw_cache.ts";
import {
  rHideScriptParticles,
  rShowScriptParticles,
} from "./particles/script_draw.ts";
import {
  gl_affinemodels,
  gl_clear,
  gl_cull,
  gl_doubleeyes,
  gl_finish,
  gl_picmip,
  gl_polyblend,
  gl_reporttjunctions,
  gl_smoothmodels,
  gl_ztrick,
  glRegisterCullMaterial,
  glUpdateCull,
  QUAKE_LABEL_GUN,
  r_clearcolor,
  r_lightmap,
  r_speeds,
} from "./definitions.ts";
import { r_mirroralpha, r_pos } from "./shared/cvars.ts";
import {
  PORTAL_BOX_INDEX,
  portalBoxCorners,
  VIEW_NEAR,
} from "./shared/portal_box.ts";
import { rState } from "./render_state.ts";
import { rTexture } from "./texture_handles.ts";
import { viewCopyEndFrame } from "./view_copy.ts";

// glquake.h constants

/**
 * Draws see-through entities back to front (Ironwail gl_rmain.c r_alphasort).
 * Deviation: Ironwail's 0 orders them by the leaf they were first seen in;
 * here 0 leaves them in the order their meshes joined the scene.
 */
export const r_alphasort: CvarDesc = {
  name: "r_alphasort",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * gl_farclip, from QuakeSpasm and Ironwail (gl_rmain.c): the far clip
 * distance, 65536 by default as theirs. id's R_SetupGL hard-codes 4096, which
 * cuts off sky and wall surfaces farther away (lq_e1m4's sky in demo1): with
 * gl_clear 0 those pixels keep an earlier frame, even an earlier map's. With
 * zNear 4 the far plane barely changes depth precision: a 24-bit depth step
 * at distance z is about z * z / ( 4 * 2^24 ) units whatever the far plane.
 */
export const gl_farclip: CvarDesc = {
  name: "gl_farclip",
  string: "65536",
  value: 65536,
  archive: true,
  flags: URL_SAFE,
};

// Globals from gl_rmain.c (the mutable ones, r_worldentity, r_viewleaf and the
// rest, are fields of rState in render_state.ts). currententity is gone: the
// drawing functions take the entity, as in Ironwail

// Cvars

// Most cvars are defined in definitions.ts. rInit registers them.

// rSetupGL
//
// Instead of raw GL matrix setup, we configure the Three.js camera
// to match Quake's projection and modelview matrices.

/** @see WinQuake/gl_rmain.c R_SetupGL */
export function rSetupGL(): void {
  // r_waterwarp 2 scales tan( fov_y / 2 ) and, so the view's width follows,
  // the aspect by the ratio of the two scales (view_setup.ts)
  const view = threeScene.tables.view;
  const fovY = scaleFov(view.fovY, view.fovScaleY);
  const screenaspect = view.vrect[2] / view.vrect[3] *
    (view.fovScaleX / view.fovScaleY);

  // set drawing parms: glEnable/glDisable(GL_CULL_FACE) from gl_cull
  glUpdateCull();

  // set up Three.js camera to match Quake's perspective
  if (rState.camera == null) {
    rState.camera = new THREE.PerspectiveCamera(
      fovY,
      screenaspect,
      VIEW_NEAR, // zNear
      gl_farclip.value, // zFar
    );

    // Parent camera to XR rig (if available).
    // In non-XR: parent doesn't matter (matrixAutoUpdate = false).
    // In XR: Three.js composes rig.matrixWorld × camera.matrix (headset pose).
    xrSetCamera(rState.camera);
  } else {
    rState.camera.fov = fovY;
    rState.camera.aspect = screenaspect;

    // In XR mode, scene is in meters (1/XR_SCALE). Three.js XR uses
    // camera.near/far for clipping, so convert to meters.
    if (isXRActive()) {
      rState.camera.near = VIEW_NEAR / XR_SCALE;
      rState.camera.far = gl_farclip.value / XR_SCALE;
    } else {
      rState.camera.near = VIEW_NEAR;
      rState.camera.far = gl_farclip.value;
    }

    rState.camera.updateProjectionMatrix();
  }

  // Quake's coordinate system:
  //   X = forward, Y = left, Z = up
  //
  // Three.js coordinate system:
  //   X = right, Y = up, Z = backward (out of screen)
  //
  // The original GL code does:
  //   glRotatef(-90, 1, 0, 0) -- put Z going up
  //   glRotatef(90, 0, 0, 1)  -- put Z going up
  //   glRotatef(-viewangles[ROLL], 1, 0, 0)
  //   glRotatef(-viewangles[PITCH], 0, 1, 0)
  //   glRotatef(-viewangles[YAW], 0, 0, 1)
  //   glTranslatef(-vieworg[0], -vieworg[1], -vieworg[2])
  //
  // We replicate this with Three.js by setting camera position and rotation.

  // Position the camera in Quake world coordinates.
  // Geometry vertices are in Quake coords (X=forward, Y=left, Z=up).
  // Three.js camera looks down -Z with Y=up.
  //
  // We keep all geometry in Quake coordinate space and set up the camera
  // to match, using the same modelview matrix as the original GL code:
  //
  //   glRotatef(-90, 1, 0, 0)   -- maps Quake Z-up to GL Y-up
  //   glRotatef(90, 0, 0, 1)    -- maps Quake X-forward to GL -Z-forward
  //   glRotatef(-roll, 1, 0, 0)
  //   glRotatef(-pitch, 0, 1, 0)
  //   glRotatef(-yaw, 0, 0, 1)
  //   glTranslatef(-vieworg)

  // Set camera position directly in Quake coordinates
  rState.camera.position.set(
    view.origin[0],
    view.origin[1],
    view.origin[2],
  );

  // Build orientation using angleVectors to get forward/right/up
  angleVectors(view.angles, _setupGLForward, _setupGLRight, _setupGLUp);

  // Build a rotation matrix from the Quake basis vectors.
  // In Quake: forward = where camera looks, right = camera right, up = camera up.
  // Three.js camera looks down -Z, X=right, Y=up.
  // GLQuake culls with glCullFace(GL_FRONT) because its polygons wind the
  // other way; the port's meshes face the camera under Three's default
  // FrontSide. gl_cull 0 turns culling off (glDisable(GL_CULL_FACE)) by
  // switching registered materials to DoubleSide in glUpdateCull.
  const forward = _setupGLForward, right = _setupGLRight, up = _setupGLUp;
  const m = _setupGLMatrix;

  if (isXRActive()) {
    // The rig is posed already (frustum.ts rPoseRig, in readHeadPose).
    // Let Three.js compose matrixWorld from rig × headset pose
    rState.camera.matrixWorldAutoUpdate = true;
  } else {
    // Non-XR mode: set camera matrixWorld directly (existing behavior).
    // matrixWorldAutoUpdate must be false so Three.js doesn't overwrite
    // our manually-set matrixWorld from the parent rig's transform.
    m.set(
      right[0],
      up[0],
      -forward[0],
      view.origin[0],
      right[1],
      up[1],
      -forward[1],
      view.origin[1],
      right[2],
      up[2],
      -forward[2],
      view.origin[2],
      0,
      0,
      0,
      1,
    );

    rState.camera.matrixAutoUpdate = false;
    rState.camera.matrixWorldAutoUpdate = false;
    rState.camera.matrixWorld.copy(m);
    rState.camera.matrixWorldInverse.copy(m).invert();
    rState.camera.matrixWorld.decompose(
      rState.camera.position,
      rState.camera.quaternion,
      rState.camera.scale,
    );
  }

  rSetViewport();
}

/**
 * Sets the view's rectangle on the canvas. It uses virtual 2D coordinates with
 * a top-left origin. Recreate Quake's physical-pixel viewport, then convert
 * back to the logical, top-left coordinates Three.js expects before it
 * reapplies the renderer pixel ratio.
 */
function rSetViewport(): void {
  if (isXRActive() || vidState.renderer === null) return;
  const view = threeScene.tables.view;
  vidState.renderer.getDrawingBufferSize(_setupGLDrawingBufferSize);
  rVrectToViewport(
    _setupGLViewport,
    view.vrect,
    view.vrectScale,
    _setupGLDrawingBufferSize.x,
    _setupGLDrawingBufferSize.y,
    vidState.renderer.getPixelRatio(),
  );
  vidState.renderer.setViewport(
    _setupGLViewport[0],
    _setupGLViewport[1],
    _setupGLViewport[2],
    _setupGLViewport[3],
  );
}

// rClear

// Scene background while XR is presenting (see rDrawViewPass)
const _xrBackground = new THREE.Color(0x000000);

/**
 * Whether the view being drawn has the world (RenderFrame.drawworld): false
 * for a CSQC view with VF_DRAWWORLD 0
 * @see Quakespasm-Spiked Quake/gl_rmain.c r_refdef.drawworld
 */
function rDrawsWorld(): boolean {
  return threeScene.tables.view.drawworld;
}

// The colour the canvas is cleared with at the start of a frame: the last
// view's clear colour, as display values, which the canvas takes
const _canvasClear = new THREE.Color(0x000000);
// The bound view target is still to be cleared, by the first render into it
let _clearTarget = false;

/**
 * Clears what the view draws into. A view's own target (post_process.ts) is
 * cleared by the view's first render (rRenderToView), a pass fewer than a
 * clear of its own.
 *
 * The target holds an earlier frame's pixels, so it is cleared even with
 * gl_clear 0: to black, the colour the canvas starts a frame with then. A view
 * without the world (a CSQC view with VF_DRAWWORLD 0) starts transparent, and
 * rGammaCorrect blends it over the canvas.
 * @param over WebXR only, where the views share one target: the view goes over
 * one drawn this frame (a CSQC program's later `renderscene`), so only depth is
 * cleared, as Quakespasm-Spiked's, which clears colour once a frame
 * @param toTarget the view is into a CSQC render target (rBeginViewPasses)
 * @see WinQuake/gl_rmain.c R_Clear
 */
export function rClear(over = false, toTarget = false): void {
  const r = vidState.renderer;
  if (!r) return;

  if (toTarget) {
    // A CSQC render target: transparent for the first view drawn into it this
    // frame (a view without the world, like a later one, draws over what is
    // there), and depth cleared for every one, as FTEQW's R_Clear with a
    // target bound. The canvas's colour is put back: 2D drawn before the next
    // view may be what clears it (vidRenderToScreen).
    r.setClearColor(0x000000, 0);
    r.clear(rTargetFirstView(), true, false);
    r.setClearColor(_canvasClear, 1);
    return;
  }

  // QuakeSpasm R_SetClearColor_f: (int)r_clearcolor & 0xFF indexes the palette
  const rgba = gl_clear.value ?
    d8to24table[(r_clearcolor.value | 0) & 0xff] :
    0;
  const rgb = ((rgba & 0xff) << 16) | (rgba & 0xff00) | ((rgba >>> 16) & 0xff);

  if (rPostprocessPending()) {
    _clearTarget = true;
    if (rDrawsWorld()) {
      r.setClearColor(rgb, 1);
      _canvasClear.setHex(rgb, THREE.LinearSRGBColorSpace);
    } else {
      r.setClearColor(0x000000, 0);
    }
    return;
  }

  // In Three.js, clearing is handled by renderer.clear()
  // We configure the clear behavior based on cvars
  if (gl_clear.value && over === false && rDrawsWorld()) {
    r.setClearColor(rgb, 1);
    r.clear(true, true, false);
  } else {
    r.clear(false, true, false); // depth only
  }
}

/** Renders into what the view draws into, cleared first if rClear left it to. */
function rRenderToView(scene: THREE.Scene, camera: THREE.Camera): void {
  const r = vidState.renderer!; // the callers check it
  if (_clearTarget === false) {
    r.render(scene, camera);
    return;
  }
  _clearTarget = false;
  r.autoClear = true;
  r.render(scene, camera);
  r.autoClear = false; // as video.ts sets it
  r.setClearColor(_canvasClear, 1);
}

// rDrawEntitiesOnList

/**
 * Draws the instance table's entities (frontend/instances.ts: alias and brush
 * entities in visedict order, then sprites). The weapon models and the
 * mirror's body after them are rDrawViewModel's and rMirror's.
 * @see WinQuake/gl_rmain.c R_DrawEntitiesOnList
 */
export function rDrawEntitiesOnList(): void {
  const t = threeScene.tables.instances;
  // the alias rows that share a model, skin and poses: one draw each
  // (alias_batch.ts)
  if (_batched.length < t.count) _batched = new Uint8Array(t.count);
  aliasBatchDraw(t, _batched, rState.scene);
  for (let row = 0; row < t.count; row++) {
    if ((t.flags[row] & (INSTANCE_VIEWMODEL | INSTANCE_MIRROR_ONLY)) !== 0) {
      continue;
    }
    switch (t.kind[row]) {
      case INSTANCE_ALIAS:
        if (_batched[row] === 1) {
          rDrawAliasShadow(t, row);
          rState.cAliasPolys++;
        } else {
          rDrawAliasModel(t, row);
        }
        break;
      case INSTANCE_SKELETAL:
        rDrawAliasModel(t, row);
        break;
      case INSTANCE_BRUSH:
        rDrawBrushModel(
          t,
          row,
        );
        break;
      case INSTANCE_SPRITE:
        rDrawSpriteModel(t, row);
        break;
    }
  }
}

// rSortEntities' scratch: the see-through entities' objects and their
// distances from the eye (grown, never shrunk)
let _sortObjects: THREE.Object3D[] = [];
let _sortDist = new Float64Array(0);
const _sortBox = new THREE.Box3();

/**
 * Puts the scene's see-through alias and brush entities last, back to front,
 * so they blend in that order whatever order their meshes joined the scene
 * in. The distance is the eye's to the entity's bounding box, as Ironwail's
 * R_SortEntities takes it. Particles, coronas and polys are put after them
 * (rAddLast), and sprites ignore alpha, so neither is touched here.
 * @see Ironwail Quake/gl_rmain.c R_SortEntities
 */
export function rSortEntities(): void {
  const scene = rState.scene;
  if (scene === null || r_alphasort.value === 0) return;
  const t = threeScene.tables.instances;
  const eye = threeScene.tables.view.origin;
  const scale = scene.scale.x;
  if (_sortDist.length < t.count) {
    _sortDist = new Float64Array(t.count);
    _sortObjects = new Array(t.count);
  }
  let n = 0;
  for (let row = 0; row < t.count; row++) {
    const alpha = t.alpha[row];
    if (
      alpha === ENTALPHA_DEFAULT || alpha === ENTALPHA_ONE ||
      alpha === ENTALPHA_ZERO ||
      (t.flags[row] & (INSTANCE_VIEWMODEL | INSTANCE_MIRROR_ONLY)) !== 0
    ) {
      continue;
    }
    const kind = t.kind[row];
    let object: THREE.Object3D | null = null;
    if (kind === INSTANCE_ALIAS || kind === INSTANCE_SKELETAL) {
      object = drawCache(t.key[row]).aliasMesh;
    } else if (kind === INSTANCE_BRUSH) {
      object = drawCache(t.key[row]).brushGroup;
    }
    if (object === null || object.parent !== scene) continue;
    _sortBox.setFromObject(object);
    let d = 0;
    for (let a = 0; a < 3; a++) {
      const e = eye[a] * scale;
      const lo = _sortBox.min.getComponent(a);
      const hi = _sortBox.max.getComponent(a);
      const delta = Math.min(Math.max(e, lo), hi) - e;
      d += delta * delta;
    }
    // insertion sort, farthest first: few entities are see-through
    let at = n++;
    while (at > 0 && _sortDist[at - 1] < d) {
      _sortDist[at] = _sortDist[at - 1];
      _sortObjects[at] = _sortObjects[at - 1];
      at--;
    }
    _sortDist[at] = d;
    _sortObjects[at] = object;
  }
  for (let i = 0; i < n; i++) {
    rAddLast(scene, _sortObjects[i]);
    _sortObjects[i] = null as unknown as THREE.Object3D;
  }
}

// The rows rDrawEntitiesOnList's batches draw (1), by row
let _batched = new Uint8Array(0);

// rDrawViewModel

// Reused every frame to place the XR weapon
const _xrControllerWorldPos = new THREE.Vector3();
const _xrControllerQuat = new THREE.Quaternion();

// Alignment quaternion: maps Quake model axes to XR controller axes.
// Quake model: +X = barrel forward, +Y = left, +Z = up
// XR pointer:  -Z = forward,       -X = left,  +Y = up
// Rotation matrix: model→controller = [[0,-1,0],[0,0,1],[-1,0,0]]
const _xrWeaponAlignQuat = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().set(
    0,
    -1,
    0,
    0,
    0,
    0,
    1,
    0,
    -1,
    0,
    0,
    0,
    0,
    0,
    0,
    1,
  ),
);

/**
 * Draws the weapon models' rows in front of the world (frontend/instances.ts:
 * a CSQC program's RF_VIEWMODEL entities, then cl.viewent when the client
 * draws it).
 * @see WinQuake/gl_rmain.c R_DrawViewModel
 */
export function rDrawViewModel(): void {
  const t = threeScene.tables.instances;
  for (let row = 0; row < t.count; row++) {
    if ((t.flags[row] & INSTANCE_VIEWMODEL) !== 0) rDrawViewModelEntity(t, row);
  }
}

// The weapon model of row `row`, in front of the world
function rDrawViewModelEntity(t: InstanceTable, row: number): void {
  // Draw normally — stays in main scene with all lights
  rDrawAliasModel(t, row);

  const cache = drawCache(t.key[row]);
  const mesh = cache.aliasMesh;
  if (mesh === null) {
    return;
  }

  // In XR mode: position weapon at controller.
  // Scene is scaled 1/XR_SCALE (meters). Controller world pos is in meters.
  // Weapon mesh is a child of scene, so its position is in scene-local Quake units.
  // Convert: controller meters * XR_SCALE = Quake units.
  if (isXRActive()) {
    // Ensure weapon mesh is in the scene
    if (mesh.parent !== rState.scene && rState.scene != null) {
      rState.scene.add(mesh);
      entityMeshesInScene.add(mesh);
    }

    if (xrGetControllerWorldPose(_xrControllerWorldPos, _xrControllerQuat)) {
      // Controller world pos is in meters → multiply by XR_SCALE for scene-local Quake units
      mesh.position.copy(_xrControllerWorldPos).multiplyScalar(XR_SCALE);

      // Rotation: controller world quat * alignment to orient Quake model axes
      mesh.quaternion.copy(_xrControllerQuat).multiply(_xrWeaponAlignQuat);

      // Scale 1: geometry is in Quake units, scene.scale handles the rest
      mesh.scale.setScalar(1);
    }

    // No depthRange hack in XR — weapon renders at actual world position
    mesh.renderOrder = 0;
    if (typeof mesh.material.setViewmodelDepth === "function") {
      mesh.material.setViewmodelDepth(false);
    }
  } else {
    // Non-XR: ensure mesh is in scene (handles returning from XR too)
    if (mesh.parent !== rState.scene && rState.scene != null) {
      rState.scene.add(mesh);
      mesh.scale.setScalar(1);
      entityMeshesInScene.add(mesh);
    }

    // Non-XR: apply viewmodel depth compression (0..0.3 in TSL depthNode) so
    // the weapon renders on top of the world on both WebGPU and WebGL2 without
    // touching raw gl.depthRange().
    const baseMaterial = mesh.material;
    if (rEntAlphaIsClone(baseMaterial)) {
      // SU_WEAPONALPHA: entity_alpha.ts's clone is already transparent
    } else if (baseMaterial === cache.aliasLerpMaterial) {
      // Per-entity TSL AliasMaterial: mark transparent directly
      baseMaterial.transparent = true;
    } else {
      let clones = cache.viewmodelMaterials;
      if (clones === null) {
        clones = new Map();
        cache.viewmodelMaterials = clones;
      }

      let clone = clones.get(baseMaterial);
      if (clone === undefined) {
        clone = glRegisterCullMaterial(baseMaterial.clone());
        clone.transparent = true;
        clones.set(baseMaterial, clone);
      }

      mesh.material = clone;
    }
    if (typeof mesh.material.setViewmodelDepth === "function") {
      mesh.material.setViewmodelDepth(true);
    }
    mesh.renderOrder = 999;
  }

  // the particles went last just now; QSS draws the weapon over them
  if (rState.scene !== null) rAddLast(rState.scene, mesh);
}

// rDrawAliasModel (stub -- full implementation requires mesh.ts)

// Reused by rSetupGL, which runs every frame
const _setupGLForward = new Float32Array(3);
const _setupGLRight = new Float32Array(3);
const _setupGLUp = new Float32Array(3);
const _setupGLMatrix = new THREE.Matrix4();
const _setupGLDrawingBufferSize = new THREE.Vector2();
const _setupGLViewport = new Float64Array(4);
const _postViewSize = new Int32Array(2);
let _postViewHard = false;

/**
 * Web-only: the size in drawing-buffer pixels of the viewport rSetupGL will
 * set, into _postViewSize, for post_process.ts's view target, and whether it
 * is stretched back with hard pixels, into _postViewHard. Three.js floors the viewport's width and height times the pixel ratio.
 */
function rViewBufferSize(): void {
  // renderer is not null: rBeginViewPasses checks it before calling this
  vidState.renderer!.getDrawingBufferSize(_setupGLDrawingBufferSize);
  const pixelRatio = vidState.renderer!.getPixelRatio();
  rVrectToViewport(
    _setupGLViewport,
    threeScene.tables.view.vrect,
    threeScene.tables.view.vrectScale,
    _setupGLDrawingBufferSize.x,
    _setupGLDrawingBufferSize.y,
    pixelRatio,
  );
  // the view's rectangle on the canvas, times the render scale
  const canvasPixels = _setupGLDrawingBufferSize.x *
    _setupGLDrawingBufferSize.y;
  const scale = vidViewScale(canvasPixels);
  _postViewHard = vidViewHardPixels(canvasPixels);
  _postViewSize[0] = Math.max(
    1,
    Math.floor(_setupGLViewport[2] * pixelRatio * scale),
  );
  _postViewSize[1] = Math.max(
    1,
    Math.floor(_setupGLViewport[3] * pixelRatio * scale),
  );
}

/**
 * Port-only helper for rSetupGL's glViewport. Writes the Three.js viewport
 * (x, y, width, height in CSS pixels, top-left origin) for a view rectangle
 * in virtual 2D coordinates. vrectScale maps those to the canvas's pixels,
 * which are the 2D drawing's too: a render scale below 1 shrinks the view's
 * target (post_process.ts), not the canvas.
 */
export function rVrectToViewport(
  out: Float64Array,
  vrect: Int32Array,
  vrectScale: number,
  bufferWidth: number,
  bufferHeight: number,
  pixelRatio: number,
): Float64Array {
  const scale = vrectScale;
  let x = vrect[0] * scale;
  let x2 = (vrect[0] + vrect[2]) * scale;
  let y = bufferHeight - vrect[1] * scale;
  let y2 = bufferHeight - (vrect[1] + vrect[3]) * scale;

  // Match GLQuake's one-pixel expansion around fractional view boundaries.
  if (x > 0) x--;
  if (x2 < bufferWidth) x2++;
  if (y2 < 0) y2--;
  if (y < bufferHeight) y++;

  out[0] = x / pixelRatio;
  // Deviation from gl_rmain.c R_SetupGL, which passes glViewport the bottom
  // edge y2 counted from the bottom: three.js setViewport takes the top edge
  // counted from the top, on WebGPU and on its WebGL2 backend.
  out[1] = (bufferHeight - y) / pixelRatio;
  out[2] = (x2 - x) / pixelRatio;
  out[3] = (y - y2) / pixelRatio;
  return out;
}

/** @see WinQuake/gl_rmain.c R_DrawAliasModel */
function rDrawAliasModel(t: InstanceTable, row: number): void {
  const mesh = rDrawAliasModelMesh(t, row);
  if (mesh != null) {
    rEntAlphaApplyMesh(
      t.alpha[row],
      mesh,
      drawCache(t.key[row]),
      (t.flags[row] & INSTANCE_ADDITIVE) !== 0,
    ); //johnfitz -- entity alpha (entity_alpha.ts)
    mesh._quakeLabel = (t.flags[row] & INSTANCE_VIEWMODEL) !== 0 ?
      QUAKE_LABEL_GUN :
      t.label[row];
  }
  if (mesh && rState.scene) {
    if (!entityMeshesInScene.has(mesh)) {
      rState.scene.add(mesh);
      entityMeshesInScene.add(mesh);
    }

    entityMeshesThisFrame.add(mesh);
  }

  if (mesh != null) rDrawAliasShadow(t, row);

  rState.cAliasPolys++;
}

/**
 * Row `row`'s shadow, under r_shadows (not MOD_NOSHADOW, not the gun: the
 * front-end's flag). Ported from WinQuake/gl_rmain.c:579-591.
 */
function rDrawAliasShadow(t: InstanceTable, row: number): void {
  if ((t.flags[row] & INSTANCE_SHADOW) === 0 || rState.scene == null) return;
  const shadowMesh = glDrawAliasShadow(t, row);
  if (shadowMesh != null) {
    if (!entityMeshesInScene.has(shadowMesh)) {
      rState.scene.add(shadowMesh);
      entityMeshesInScene.add(shadowMesh);
    }

    entityMeshesThisFrame.add(shadowMesh);
  }
}

// rDrawBrushModel (stub -- full implementation in brush_draw.ts)

function rDrawBrushModel(t: InstanceTable, row: number): void {
  const cache = drawCache(t.key[row]);
  rDrawBrushModelRsurf(t, row, cache);
  if (cache.brushGroup !== null) cache.brushGroup._quakeLabel = t.label[row];
  rEntAlphaApply(
    t.alpha[row],
    cache,
    (t.flags[row] & INSTANCE_ADDITIVE) !== 0,
    t.colormod[row],
  ); //johnfitz -- entity alpha (entity_alpha.ts); colormod
}

// rDrawSpriteModel
// Ported from: WinQuake/gl_rmain.c

export function rSpriteMaterial(
  texture: QuakeTexture,
  decal: boolean,
  additive = false,
): MeshBasicNodeMaterial {
  const cache = additive ?
    (decal ? spriteAdditiveDecalMaterials : spriteAdditiveMaterials) :
    (decal ? spriteDecalMaterials : spriteMaterials);
  let material = cache.get(texture);
  if (material === undefined) {
    material = glCreateSpriteMaterial(texture, decal === true, additive);
    cache.set(texture, material);
  }

  return material;
}

/**
 * A sprite row: the front-end picked the frame (R_GetSpriteFrame) and its
 * axes (spriteAxes).
 * @see WinQuake/gl_rmain.c R_DrawSpriteModel
 */
function rDrawSpriteModel(t: InstanceTable, row: number): void {
  // glTextureNum is -1 until modLoadSpriteFrame loads it
  const texture = rTexture(t.skin[row]);
  if (texture === null) return;

  // a portal's surface shows its view; until it has one, its sprite
  const portal = (t.flags[row] & INSTANCE_PORTAL) !== 0 ?
    rPortalMaterial(
      texture,
      t.portal[row],
      threeScene.tables.view.portalTarget >= 0,
    ) :
    null;
  // Quakespasm-Spiked r_sprite.c glColor3f: the entity's colormod. Deviation:
  // QSS scales all three channels by the red one (a typo); each has its own here.
  const colormod = portal === null ? t.colormod[row] : 0;
  let material = portal ?? rSpriteMaterial(
    texture,
    (t.flags[row] & INSTANCE_DECAL) !== 0,
    (t.flags[row] & INSTANCE_ADDITIVE) !== 0,
  );
  if (colormod !== 0) {
    material = glTintedSpriteMaterial(material as MeshBasicNodeMaterial);
  }

  // Get or create cached geometry for this entity
  const cache = drawCache(t.key[row]);
  let mesh = cache.spriteMesh;
  let positions;

  if (mesh === null) {
    // First time: create geometry with pre-allocated buffers
    positions = new Float32Array(12); // 4 vertices * 3
    const uvs = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);

    mesh = new THREE.Mesh(geometry, material);
    // The four positions are rewritten in world space every frame, but
    // Three.js computes the bounding sphere only once, so frustum culling
    // would test a moving sprite (or a reused entity slot) against where
    // it was first drawn. C submits sprites without culling them.
    mesh.frustumCulled = false;
    cache.spriteMesh = mesh;
  } else if (mesh.material !== material) {
    mesh.material = material;
  }

  mesh._quakeLabel = t.label[row];
  if (colormod !== 0) {
    let tint = mesh.userData.quakeTint as Float32Array | undefined;
    if (tint === undefined) {
      tint = new Float32Array(3);
      mesh.userData.quakeTint = tint;
    }
    tint[0] = colormodChannel(colormod, 0);
    tint[1] = colormodChannel(colormod, 1);
    tint[2] = colormodChannel(colormod, 2);
  }

  // Update billboard vertex positions every frame
  const posAttr = mesh.geometry.attributes.position;
  positions = posAttr.array;

  const o3 = row * 3;
  const ox = t.origin[o3];
  const oy = t.origin[o3 + 1];
  const oz = t.origin[o3 + 2];

  const ux = t.up[o3], uy = t.up[o3 + 1], uz = t.up[o3 + 2];
  const rx = t.right[o3], ry = t.right[o3 + 1], rz = t.right[o3 + 2];
  // QuakeSpasm r_sprite.c: the frame's edges times ENTSCALE_DECODE(e->scale)
  const scale = t.scale[row];
  const x4 = row * 4;
  const l = t.extents[x4] * scale, r = t.extents[x4 + 1] * scale;
  const u = t.extents[x4 + 2] * scale, d = t.extents[x4 + 3] * scale;

  positions[0] = ox + ux * d + rx * l;
  positions[1] = oy + uy * d + ry * l;
  positions[2] = oz + uz * d + rz * l;

  positions[3] = ox + ux * d + rx * r;
  positions[4] = oy + uy * d + ry * r;
  positions[5] = oz + uz * d + rz * r;

  positions[6] = ox + ux * u + rx * r;
  positions[7] = oy + uy * u + ry * r;
  positions[8] = oz + uz * u + rz * r;

  positions[9] = ox + ux * u + rx * l;
  positions[10] = oy + uy * u + ry * l;
  positions[11] = oz + uz * u + rz * l;

  posAttr.needsUpdate = true;

  rShowEntityMesh(mesh);
  if (portal !== null && t.portalDepth[row] > 0) {
    rDrawPortalBox(cache, portal, t, row, l, r, u, d);
  }
}

function rShowEntityMesh(mesh: QuakeObject3D<THREE.Mesh>): void {
  if (rState.scene) {
    if (!entityMeshesInScene.has(mesh)) {
      rState.scene.add(mesh);
      entityMeshesInScene.add(mesh);
    }

    entityMeshesThisFrame.add(mesh);
  }
}

const _portalQuad = {
  origin: new Float32Array(3),
  right: new Float32Array(3),
  up: new Float32Array(3),
  left: 0,
  rightEdge: 0,
  top: 0,
  bottom: 0,
};

/**
 * A portal surface the view's eye is in the hole of: also its box, reaching
 * t.portalDepth[row] behind the plane (render/shared/portal_box.ts), with the
 * portal's material. Its corners take their quad corner's texture place, so
 * the back keeps the sprite's shape.
 */
function rDrawPortalBox(
  cache: DrawCache,
  material: THREE.Material,
  t: InstanceTable,
  row: number,
  l: number,
  r: number,
  u: number,
  d: number,
): void {
  let mesh = cache.portalBoxMesh;
  if (mesh === null) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(24), 3),
    );
    const quadUV = [0, 1, 1, 1, 1, 0, 0, 0];
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array([...quadUV, ...quadUV]), 2),
    );
    geometry.setIndex([...PORTAL_BOX_INDEX]);
    mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false; // rewritten every frame, as the quad's
    cache.portalBoxMesh = mesh;
  } else if (mesh.material !== material) {
    mesh.material = material;
  }
  mesh._quakeLabel = t.label[row];
  const q = _portalQuad;
  for (let i = 0; i < 3; i++) {
    q.origin[i] = t.origin[row * 3 + i];
    q.right[i] = t.right[row * 3 + i];
    q.up[i] = t.up[row * 3 + i];
  }
  q.left = l;
  q.rightEdge = r;
  q.top = u;
  q.bottom = d;
  const pos = mesh.geometry.attributes.position;
  portalBoxCorners(pos.array as Float32Array, q, t.portalDepth[row]);
  pos.needsUpdate = true;
  rShowEntityMesh(mesh);
}

// rPolyBlend
//
// The full-screen colour blend for damage flashes, powerups and liquids. On
// the screen the gamma pass applies it (gamma.ts), as one more term of the
// shader that draws the view to the canvas: a quad of its own drawn into the
// view target was a pass more on WebGPU, which stores the target and loads it
// back.
//
// In WebXR a 2D overlay can't cover both eyes, so the blend goes to
// xrPolyBlend, which draws it head-locked with GLQuake's quad (see there)
// when rDrawViewPass calls xrRenderHUD.

/**
 * @see WinQuake/gl_rmain.c R_PolyBlend
 *
 * Only WebXR's: the screen's blend is gamma.ts's, which blends display values
 * as GLQuake does.
 * Deviation: the quad blends in linear light. In a session three.js draws the
 * scene into a linear target and encodes it to sRGB afterwards, whatever
 * toneMapped says, so a tint shows stronger than on the screen (white at
 * alpha 0.5 over black is about 0.735 shown, not 0.5).
 */
export function rPolyBlend(): void {
  if (isXRActive() === false || gl_polyblend.value === 0) {
    return;
  }

  const vBlend = threeScene.tables.view.vBlend;
  if (vBlend[3] === 0) {
    return;
  }

  xrPolyBlend(vBlend);
}

// rSetupFog
//
// Ironwail Fog_SetupFrame, step 3: applies the frame's resolved fog
// (fog.ts fogFillFrame fills it client-side).
//
// Ironwail's shaders compute exp2( -Fog.w * dist * dist ) with
// Fog.w = ( density * DensityScale )^2, DensityScale = sqrt( log2( e ) ) * 0.85 / 64,
// which is exp( -( density * 0.85 / 64 )^2 * dist^2 ) over the radial distance
// from the eye. The fog node (materials/nodes.ts) does the same, with the density
// set here as density * 0.85 / 64 (QuakeSpasm uses the older depth fog without
// the 0.85). In WebXR the scene is scaled to metres
// (scene.scale is 1 / XR_SCALE), so the density is divided by that scale.
// scene.fog holds the colour and density; three draws scene.fogNode instead
// (GL_GetSceneFogNode), which blends in display space as Ironwail does.
// Sky materials opt out of the scene fog (fog: false) and blend toward
// GL_SetSkyFog in display space (materials/surfaces.ts), matching Ironwail's
// r_skyfog.
let _threeFog: THREE.FogExp2 | null = null;

export function rSetupFog(scene: FogScene | null, view: ViewRecord): void {
  const density = view.fogDensity;
  const c = view.fogColor;

  glSetSkyFog(
    c[0],
    c[1],
    c[2],
    density > 0 ? Math.min(Math.max(view.skyfog, 0), 1) : 0,
  );

  if (scene === null) {
    return;
  }

  // The scene keeps its fog node with density 0 while the fog is off. A fog
  // node coming or going changes every render object's cache key, so three
  // rebuilds them, a shader compile each, and three (seen on r187) can do that in the
  // middle of a render: it frees a shared uniform buffer that draws already
  // queued still use (WebGPU "used in submit while destroyed").
  if (_threeFog === null) {
    _threeFog = new THREE.FogExp2(0x000000, 0);
  }
  _threeFog.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  _threeFog.density = density > 0 ? density * 0.85 / 64 / scene.scale.x : 0;
  glSetSceneFog(c[0], c[1], c[2], _threeFog.density);
  if (scene.fog !== _threeFog) {
    scene.fog = _threeFog;
    scene.fogNode = glGetSceneFogNode();
  }
}

// rRenderScene
//
// tables.view must be filled before the first call. A skyroom's view draws no
// dynamic light coronas and moves no particles: the main view does, once a
// frame, so the skyroom's are a frame old.

/** @see WinQuake/gl_rmain.c R_RenderScene */
function rRenderScene(inSkyRoom = false): void {
  // Begin new frame: clear the "this frame" set
  entityMeshesThisFrame.clear();

  rSetupGL();

  if (rState.scene !== null) rSyncSceneMatrix(rState.scene);
  rSetupFog(rState.scene, threeScene.tables.view); // johnfitz (Ironwail R_SetupView)
  glSetOldWater(threeScene.tables.view.oldWaterWave);

  // rDrawBrushModel and the world's legacy chains read it
  rReadFrameClock();

  if (rDrawsWorld()) {
    rDrawWorld();
  } else {
    rHideWorld();
  }

  rDrawEntitiesOnList();
  rSortEntities();
  // after the entities: a brush one drawn for the first time samples its page
  rBlendLightmaps();
  if (rState.camera !== null) {
    rSetDynamicLights(
      threeScene.tables.dlights,
      rState.camera,
      isXRActive() === false,
    );
  }

  // Remove entity meshes that were in the scene last frame but not this frame
  for (const mesh of entityMeshesInScene) {
    if (!entityMeshesThisFrame.has(mesh)) {
      if (rState.scene) rState.scene.remove(mesh);
      entityMeshesInScene.delete(mesh);
    }
  }

  if (inSkyRoom) {
    rShowParticles();
    if (rState.scene !== null) rShowScriptParticles(rState.scene);
    return;
  }

  if (rState.scene !== null) {
    rRenderDlights(threeScene.tables.coronas, rState.scene);
  }

  // Deviation: Quakespasm-Spiked moves the particles in each view; here the
  // frame's first view on the screen does, once. A CSQC program's later view
  // (viewsdrawn) lays them out for its camera and moves none, and so does a
  // view into a render target, which may come before the screen's. A view
  // without the world (drawworld 0) shows none, as QSS's: the first view
  // still uploads them, for the next view that has the world.
  const view = threeScene.tables.view;
  const first = view.viewsdrawn === 0 && view.viewtarget === -1;
  if (first) rDrawParticlesImpl(threeScene.tables.particles);
  if (rDrawsWorld()) {
    if (first === false) rShowParticles();
    if (rState.scene !== null) rShowScriptParticles(rState.scene);
  } else {
    rHideParticles();
    if (rState.scene !== null) rHideScriptParticles(rState.scene);
  }

  if (rState.scene !== null) {
    rDrawScenePolys(threeScene.tables.polys, rState.scene);
  }
}

/**
 * The skyroom pass: the world from the skyroom's camera, which the front-end
 * has put in the view record (view_passes.ts), with no weapon, coronas or
 * mirror. Only its colour stays: the view goes over it.
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
function rDrawSkyRoomPass(): void {
  const renderer = vidState.renderer;
  rRenderScene(true);
  if (renderer !== null) {
    // rRenderScene made both
    rState.scene!.background = null;
    rRenderToView(rState.scene!, rState.camera!);
    renderer.clear(false, true, false); // depth only: the view goes over it
  }
  // the room's water and sky meshes stay out of the view
  _skyMeshesThisFrame.clear();
  rCleanupSkyMeshesRsurf();
}

/**
 * The view behind a portal (frontend/portal_views.ts), into its target
 * (view.portalTarget) at view.portalScale of the view's size, clipped at the
 * far portal's plane. Like the skyroom's pass, it shows the particles the
 * view stepped and draws no coronas, weapon, mirror or blend.
 * @see FTEQW engine/gl/gl_rmain.c GLR_DrawPortal
 */
function rDrawPortalPass(): void {
  const renderer = vidState.renderer;
  const view = threeScene.tables.view;
  rRenderScene(true);
  if (renderer !== null && rState.scene !== null && rState.camera !== null) {
    rViewBufferSize();
    const target = rPortalTarget(
      view.portalTarget,
      Math.max(1, Math.round(_postViewSize[0] * view.portalScale)),
      Math.max(1, Math.round(_postViewSize[1] * view.portalScale)),
    );
    rPortalClip(renderer, rState.camera, view.portalPlane);
    rState.scene.background = null;
    rPortalRender(renderer, rState.scene, rState.camera, target);
  }
  // its water and sky meshes stay out of the view
  _skyMeshesThisFrame.clear();
  rCleanupSkyMeshesRsurf();
}

// rDrawPass
//
// tables.view must be filled before the first call

/**
 * Ironwail r_waterwarp 1 (R_WarpScaleView): warp the 3D view while underwater
 * (or while the server forces it), then QuakeSpasm GLSLGamma_GammaCorrect:
 * gamma and contrast on the finished view. Nothing when the view has been
 * presented. Reads the view record, which is filled for the next view before
 * the view before it is presented: the view's clock, as the client's frame
 * had it.
 */
function rPresentView(): void {
  rGammaCorrect(threeScene.tables.view.time);
}

/** Scene.present: the last view, then the end of the frame's work. */
export function rEndFrame(): void {
  rTargetNextFrame();
  rPresentView();
  rPostprocessEndFrame();
  viewCopyEndFrame();
  rGPUTimeEndFrame();
}

/** Scene.beginFrame */
export function rBeginFrame(
  maxfps: number,
  timedemo: boolean,
  now: number,
): void {
  rGPUTimeBeginFrame();
  vidCheckSize();
  vidDynResFrame(
    maxfps,
    dynresHeld(timedemo, isXRActive(), vid_vsync.value),
    now,
  );
}

// r_speeds: when the view's first pass began
let _viewTime = 0;

/**
 * The start of a view's first pass: presents the view before it, draws the 2D
 * since, binds what the view draws into and clears it. Returns false when the
 * view draws nothing (view.refused).
 */
function rBeginViewPasses(): boolean {
  const view = threeScene.tables.view;
  const target = view.viewtarget !== -1;
  // A CSQC program's later views (`renderscene` again): the one before is
  // finished first, so each is warped and corrected in its own rectangle, and
  // the 2D drawn since goes under this one. A CSQC view into a render target
  // leaves the screen alone: the view before it is presented (it can't wait in
  // the view target the target's view reuses), and the 2D waits for the next
  // view on the screen.
  const later = view.viewsdrawn > 0;
  if (target || later) rPresentView();
  const over = target === false && (rDraw2DFlush() || later);

  if (view.refused) return false;

  // r_speeds counts the skyroom's models with the view's
  rState.cAliasPolys = 0;

  rGammaBeginView(view);

  if (r_speeds.value) _viewTime = sysFloatTime();

  // glFinish blocks until the GPU is done when on a WebGL backend.
  if (gl_finish.value && vidState.renderer !== null) {
    const gl = typeof vidState.renderer.getContext === "function" ?
      vidState.renderer.getContext() as RendererContextLike | null :
      null;
    if (gl !== null && typeof gl.finish === "function") {
      gl.finish();
    }
  }

  // A CSQC view into a render target (VF_RT_DESTCOLOUR0): drawn as it is, with
  // no gamma or water warp, which the screen's view has when it is shown.
  const targetPage = d2dGetTexture(view.viewtarget);
  const toTarget = targetPage !== null && vidState.renderer !== null;
  if (toTarget) {
    rPostprocessBeginView(vidState.renderer, false, 0, 0);
    vidState.renderer!.setRenderTarget(rTargetFor(targetPage!));
    rTargetBind(targetPage);
  } else if (vidState.renderer !== null && isXRActive() === false) {
    rViewBufferSize();
    rPostprocessBeginView(
      vidState.renderer,
      true,
      _postViewSize[0],
      _postViewSize[1],
      _postViewHard,
    );
  } else {
    rPostprocessBeginView(vidState.renderer, false, 0, 0);
  }

  rClear(over, toTarget);
  return true;
}

/**
 * Scene.draw: one pass of the view in the view record. A refused view
 * (view.refused) draws nothing in either pass, and the view pass goes on from
 * the skyroom's when there was one (view.skyMask).
 * @see WinQuake/gl_rmain.c R_RenderView
 */
export function rDrawPass(pass: ScenePass): void {
  const view = threeScene.tables.view;
  // into a target of its own, before the view's first pass begins
  if (pass === "portal") {
    rDrawPortalPass();
    return;
  }
  if (view.skyMask === false && rBeginViewPasses() === false) return;
  rState.viewPasses++;
  if (pass === "skyroom") rDrawSkyRoomPass();
  else rDrawViewPass();
}

/**
 * The view pass: the world, its entities, the weapon, the water and the
 * mirror, then the blend and WebXR's HUD.
 */
function rDrawViewPass(): void {
  const view = threeScene.tables.view;
  const toTarget = d2dGetTexture(view.viewtarget) !== null &&
    vidState.renderer !== null;
  // the scene the view's sky surfaces mask the skyroom with
  const skyMask = view.skyMask ? rSetSkyMask(true) : null;

  // render normal view
  rRenderScene();
  if (rState.camera !== null) rPortalNoteView(rState.camera);
  rSetSkyMask(false);
  rDrawViewModel();

  // render mirror view
  rMirror();

  // Present the frame via Three.js
  if (vidState.renderer && rState.scene && rState.camera) {
    // rClear has the clear, so the scene has no background, which would make
    // render() clear again. In XR rClear doesn't reach the headset's eye
    // buffers, so the background does that.
    rState.scene.background = isXRActive() ? _xrBackground : null;
    if (skyMask !== null) {
      rRenderToView(skyMask, rState.camera);
    }
    rRenderToView(rState.scene, rState.camera);

    // johnfitz debug views (Ironwail R_RenderScene); not drawn in WebXR
    if (isXRActive() === false) {
      rShowTris(view.showTris, rState.scene, rState.camera);
      rDrawDebugLines(threeScene.tables.lines, rState.camera);
    }
  }

  rMirrorCleanup();

  // Draw screen blend overlay AFTER main scene (damage flash, powerups, underwater tint).
  // In XR this only hands vBlend to xrRenderHUD, which draws it.
  if (rDrawsWorld() && toTarget === false) rPolyBlend();

  rPostprocessEndView(vidState.renderer);
  if (toTarget) {
    vidState.renderer!.setRenderTarget(null);
    rTargetBind(null);
  }

  if (isXRActive() && rState.camera) {
    // The blend, then the 2D overlay quad, on top of the world and particles
    xrRenderHUD(rState.camera);
  }

  // Clean up water meshes AFTER rendering (they need to exist during render)
  rCleanupSkyMeshesRsurf();

  // the front-end prints r_pos' line in its place (view_passes.ts)
  if (toTarget === false && r_speeds.value && r_pos.value === 0) {
    const time2 = sysFloatTime();
    conPrintf(
      (((time2 - _viewTime) * 1000) | 0) + " ms  " + view.brushPolys +
        " wpoly " +
        rState.cAliasPolys + " epoly",
    );
  }
}

// rMirror
//
// The mirror texture is window02_1. It is used in start and e1m5
// (shareware) and e4m3 (registered). GLQuake reflects it only when r_mirroralpha is not 1
// (gl_rsurf.c DrawTextureChains), and r_mirroralpha defaults to 1, so with
// the default nothing here runs: the walk lists no mirror (frontend/world_fill.ts)
// and this returns at the first test.
//
// Otherwise the scene is rendered again from the reflected viewpoint into a
// render target and the mirror surface is redrawn mixing that image with its
// texture at r_mirroralpha (see mirror.ts). Not done under WebXR.

/** @see WinQuake/gl_rmain.c R_Mirror */
function rMirror() {
  const mirror = threeScene.tables.world.mirror;
  if (mirror.count === 0) {
    return;
  }

  if (
    vidState.renderer == null || rState.scene == null ||
    rState.camera == null
  ) {
    return;
  }

  const alpha = Math.max(0, r_mirroralpha.value);
  const t = threeScene.tables.instances;
  rGunMeshes(t, _mirrorHide);

  // gl_rmain.c: the player is added to the entity list for the reflected
  // view (clVisedicts[clNumvisedicts++] = &clEntities[cl.viewentity]).
  // Here its mesh joins the scene for the reflection pass only, unless the
  // chase camera has already drawn it this frame. It is drawn at the view
  // entity's origin, the server's (clLinkPlayers): with client prediction
  // the reflection trails the predicted camera by about one round trip.
  // The front-end adds its rows last (instancesAddMirrorBody), unless the
  // view already has them.
  // A model of several surfaces has a row each, the body's rows being the
  // last ones of the table.
  let body = t.count;
  while (body > 0 && (t.flags[body - 1] & INSTANCE_MIRROR_ONLY) !== 0) body--;
  _mirrorBody.length = 0;
  for (let row = body; row < t.count; row++) {
    rDrawAliasModel(t, row);
    const cache = drawCache(t.key[row]);
    _mirrorBody.push(cache.aliasMesh, cache.aliasShadowMesh);
  }

  rMirrorPass(
    vidState.renderer,
    rState.scene,
    rState.camera,
    threeScene.tables.view.mirrorPlane,
    rMirrorItems(mirror),
    alpha,
    _mirrorHide,
  );

  _mirrorHide.length = 0;
  for (let i = 0; i < _mirrorBody.length; i++) {
    _rMirrorRemovePlayerMesh(_mirrorBody[i]);
  }
  _mirrorBody.length = 0;
}

// The meshes and shadows of the player's body rows, for rMirror
const _mirrorBody: (THREE.Mesh | null | undefined)[] = [];

/**
 * Fills `out` with the meshes of the player's gun, every row of it (a model of
 * several surfaces has one each), which its mirror image doesn't show (a CSQC
 * program's weapon models are shown), and returns `out`: empty when this
 * view has none.
 */
export function rGunMeshes(
  t: InstanceTable,
  out: (THREE.Object3D | null | undefined)[],
): (THREE.Object3D | null | undefined)[] {
  let n = 0;
  for (let i = 0; i < t.count; i++) {
    if ((t.flags[i] & INSTANCE_GUN) !== 0) {
      out[n++] = drawCache(t.key[i]).aliasMesh;
    }
  }
  out.length = n;
  return out;
}

const _mirrorHide: (THREE.Object3D | null | undefined)[] = [];

// Take a mesh rMirror drew for the reflection out of the main view.
function _rMirrorRemovePlayerMesh(mesh: THREE.Mesh | null | undefined): void {
  if (mesh == null || entityMeshesThisFrame.has(mesh) === false) {
    return;
  }

  if (mesh.parent !== null) mesh.parent.remove(mesh);
  entityMeshesInScene.delete(mesh);
  entityMeshesThisFrame.delete(mesh);
}

// rInit
//
// Called at startup to initialize the renderer

/**
 * Scene.init: the backend's own cvars, and the three.js scene. The front-end
 * registers the rest (frontend/startup.ts), the ones both halves read too.
 * @see WinQuake/gl_rmisc.c R_Init
 */
export function rInit(): void {
  conPrintf("R_Init\n");

  cvarRegisterVariable(r_lightmap);
  cvarRegisterVariable(r_speeds);
  cvarRegisterVariable(gl_clear);
  cvarRegisterVariable(r_clearcolor);
  cvarRegisterVariable(gl_finish);
  cvarRegisterVariable(gl_cull);
  // gl_smoothmodels picked glShadeModel(GL_SMOOTH) and gl_affinemodels
  // set GL_PERSPECTIVE_CORRECTION_HINT for alias models. Both are
  // obsolete under WebGL/Three.js (shaders always interpolate smoothly
  // and perspective-correct); kept registered for config compatibility.
  cvarRegisterVariable(gl_smoothmodels);
  cvarRegisterVariable(gl_affinemodels);
  cvarRegisterVariable(gl_polyblend);
  // Never read in id's C either; kept registered for config compatibility.
  cvarRegisterVariable(gl_reporttjunctions);
  cvarRegisterVariable(gl_doubleeyes);
  // C registers gl_picmip in Draw_Init (gl_draw.c) and gl_ztrick in
  // VID_Init (gl_vidnt.c); the port's 2D drawing and video setup don't
  // own GL cvars, so they are registered with the rest here.
  cvarRegisterVariable(gl_picmip);
  cvarRegisterVariable(gl_ztrick);
  // QuakeSpasm and Ironwail register this in gl_rmisc.c R_Init
  cvarRegisterVariable(gl_farclip);
  cvarRegisterVariable(r_alphasort); // Ironwail registers it in gl_rmisc.c R_Init
  cvarRegisterVariable(r_particles); // QuakeSpasm registers it in R_InitParticles
  cvarRegisterVariable(r_softemu); // Ironwail registers these in TexMgr_Init
  cvarRegisterVariable(r_softemu_metric);
  vidDynResInit(); // web-only: vid_dynres; Ironwail's r_scale
  rGPUTimeInit(); // web-only: r_gputime

  // create the Three.js scene
  rState.scene = rSetStatic(new THREE.Scene());

  rInitParticles();
  rSetParticleScene(rState.scene);

  conPrintf("R_Init: Three.js renderer ready\n");
}

// Stub functions for external dependencies
// These will be connected to real implementations later

function rDrawWorld() {
  rDrawWorldImpl();
}
