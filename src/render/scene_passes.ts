// Origin: WinQuake/gl_rmain.c; WinQuake/glquake.h; WinQuake/r_sprite.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/r_alias.c; QuakeSpasm Quake/r_sprite.c; Ironwail Quake/gl_rmain.c; Ironwail Quake/r_alias.c; Quakespasm-Spiked Quake/gl_rmain.c; WinQuake/gl_rmisc.c
// Main GL renderer, and the GL definitions.
// gl_overbright_models: Ironwail Quake/r_alias.c (R_SetupAliasLighting)

import { URL_SAFE } from "../platform/trust.ts";
import * as THREE from "three";
import { sysFloatTime } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { rCheckBatchInternals } from "./batched_mesh.ts";
import {
  d8to24table,
  getXRRig,
  isXRActive,
  vid,
  vidCheckPixelRatio,
  vidState,
  XR_SCALE,
  xrGetControllerWorldPose,
  xrGetHeadOrigin,
  xrPolyBlend,
  xrRenderHUD,
  xrResetHeadOrigin,
  xrSetCamera,
} from "../platform/vid_state.ts";
import {
  glCreatePolyBlendMaterial,
  glCreateSpriteMaterial,
  glGetSceneFogNode,
  glSetSceneFog,
  glSetSkyFog,
} from "./materials.ts";
import { rPostprocessOwnsBlend, rPostprocessWanted } from "./gamma.ts";
import {
  rPostprocessBeginView,
  rPostprocessEndView,
  rPostprocessPending,
} from "./post_process.ts";
import { r_softemu, r_softemu_metric } from "./software_emulation.ts";
import {
  r_showbboxes,
  r_showtris,
  rShowBoundingBoxes,
  rShowTris,
} from "./debug_view.ts";
import {
  rWaterWarpFovActive,
  rWaterWarpFovScaleX,
  rWaterWarpFovScaleY,
} from "./screen_warp.ts";
import { vidDynResInit } from "./dynamic_resolution.ts";
import { partCapInit } from "../fx/particle_cap.ts";
import {
  r_nolerp_list,
  r_noshadow_list,
  r_waterwarp,
  rOrigin,
  rRefdef,
  vpn,
  vright,
  vup,
} from "./frontend/refdef.ts";
import { cvarRegisterVariable, cvarSetValue } from "../console/cvar.ts";
import {
  angleVectors,
  dotProduct,
  M_PI,
  rotatePointAroundVector,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorLength,
  vectorNormalize,
  vectorSubtract,
} from "../sim/mathlib.ts";
import {
  glBuildLightmaps as glBuildLightmapsRsurf,
  rCleanupWaterMeshes as rCleanupWaterMeshesRsurf,
  rDrawWaterSurfaces as rDrawWaterSurfacesRsurf,
  rDrawWorld as rDrawWorldImpl,
  rHideWorld,
  rMarkLeaves as rMarkLeavesImpl,
} from "./world_surfaces.ts";
import { rDrawBrushModel as rDrawBrushModelRsurf } from "./brush_draw.ts";
import { rGetMirrorItems } from "./mirror_chain.ts";
import { rMirrorCleanup, rMirrorGate, rMirrorPass } from "./mirror.ts";
import {
  rEntAlphaApply,
  rEntAlphaApplyMesh,
  rEntAlphaIsClone,
} from "./entity_alpha.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  PLANE_ANYZ,
} from "../sim/model/bspfile.ts";
import {
  EFLAGS_EXTERIORMODEL,
  EFLAGS_VIEWMODEL,
  ENTALPHA_ZERO,
  entScaleDecode,
  MAX_DLIGHTS,
  PITCH,
  ROLL,
  YAW,
} from "../sim/limits.ts";
import { Entity } from "../sim/entity_types.ts";
import {
  mod_alias,
  mod_brush,
  MOD_NOSHADOW,
  mod_sprite,
  SPR_FACING_UPRIGHT,
  SPR_ORIENTED,
  SPR_SINGLE,
  SPR_VP_PARALLEL,
  SPR_VP_PARALLEL_ORIENTED,
  SPR_VP_PARALLEL_UPRIGHT,
} from "../sim/model/types.ts";
import type {
  MSprite,
  MSpriteFrame,
  MSpriteGroup,
} from "../sim/model/types.ts";
import type { RenderFog } from "../platform/ports/render_port.ts";
import type {
  CvarDesc,
  RendererContextLike,
  VRect,
} from "../platform/vid_state.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type {
  FogScene,
  QuakeObject3D,
  QuakeTexture,
  RenderAliasHeader,
  RenderEntity,
} from "./definitions.ts";
import {
  frustum,
  signbitsForPlane,
  viewSetupXRFrusta,
} from "./frontend/view_frustum.ts";
import { modPointInLeaf } from "../sim/model/load.ts";
import { modEnhancedAliasHeader } from "../sim/model/alias.ts";
import {
  rDlightDistance,
  rRenderDlights as rRenderDlightsImpl,
  rSetDlightLimit,
} from "./dynamic_light.ts";
import {
  lightcolor,
  lightspot,
  rAnimateLight as rAnimateLightImpl,
  rDlightLeafBit,
  rDlightSeesLeaf,
  rLightPoint,
  rPushDlights,
} from "./frontend/dynamic_light.ts";
import { rTargetBind, rTargetFirstView, rTargetFor } from "./draw2d_pass.ts";
import { skyroom, skySkyRoomView, skyTurnView } from "./sky.ts";
import { rSetSkyMask, rTakeSkySeen } from "./sky_chain.ts";
import { rDrawScenePolys } from "./scene_poly_draw.ts";
import { _waterMeshesThisFrame } from "./surface_state.ts";
import {
  aliasLerpData,
  glDrawAliasShadow,
  rDrawAliasModel as rDrawAliasModelMesh,
} from "./mesh.ts";
import { rAvertexNormalDots } from "./normal_dots.ts";
import {
  r_particles,
  rAddLast,
  rDrawParticles as rDrawParticlesImpl,
  rInitParticles,
  rSetParticleScene,
  rShowParticles,
} from "./particles/points.ts";
import { fxStep, rClearParticles, rSetParticleLimit } from "../fx/particles.ts";
import { threeScene } from "./scene_tables.ts";
import { rShowScriptParticles } from "./particles/script_draw.ts";
import {
  r_part_beams,
  r_part_contentswitch,
  r_part_maxparticles,
  r_particledesc,
} from "../fx/particle_script.ts";
import { r_decal_noperpendicular } from "../fx/decal.ts";
import { r_part_rain, r_part_rain_quantity } from "../fx/surface.ts";
import {
  dLightStyleValue,
  gl_clear,
  gl_finish,
  gl_flashblend,
  gl_fullbrights,
  gl_overbright_models,
  gl_polyblend,
  glRegisterCullMaterial,
  glUpdateCull,
  r_clearcolor,
  r_drawentities,
  r_drawviewmodel,
  r_fullbright,
  r_mirroralpha,
  r_norefresh,
  r_pos,
  r_shadows,
  r_speeds,
} from "./definitions.ts";
import { rBound } from "./bound.ts";
import { rState } from "./render_state.ts";
import { rTexture } from "./texture_handles.ts";

// glquake.h constants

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

// Most cvars are defined in definitions.ts. They are registered in startup.ts rInit().

// rSetFrustum

/**
 * A field of view with tan( fov / 2 ) scaled, as r_waterwarp 2 does
 * @see Ironwail Quake/gl_rmain.c R_SetupView
 */
function rScaleFov(fov: number, scale: number): number {
  return scale === 1 ?
    fov :
    Math.atan(Math.tan(fov * (Math.PI / 360)) * scale) *
    (360 / Math.PI);
}

/** @see WinQuake/gl_rmain.c R_SetFrustum */
export function rSetFrustum(): void {
  // Ironwail's r_fovx and r_fovy: the refdef's, or the FOV warp's
  const fovX = rScaleFov(rRefdef.fovX, rState.fovScaleX);
  const fovY = rScaleFov(rRefdef.fovY, rState.fovScaleY);
  if (fovX === 90) {
    // front side is visible
    vectorAdd(vpn, vright, frustum[0].normal);
    vectorSubtract(vpn, vright, frustum[1].normal);

    vectorAdd(vpn, vup, frustum[2].normal);
    vectorSubtract(vpn, vup, frustum[3].normal);
  } else {
    // rotate VPN right by FOV_X/2 degrees
    rotatePointAroundVector(
      frustum[0].normal,
      vup,
      vpn,
      -(90 - fovX / 2),
    );
    // rotate VPN left by FOV_X/2 degrees
    rotatePointAroundVector(
      frustum[1].normal,
      vup,
      vpn,
      90 - fovX / 2,
    );
    // rotate VPN up by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[2].normal,
      vright,
      vpn,
      90 - fovY / 2,
    );
    // rotate VPN down by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[3].normal,
      vright,
      vpn,
      -(90 - fovY / 2),
    );
  }

  for (let i = 0; i < 4; i++) {
    frustum[i].type = PLANE_ANYZ;
    frustum[i].dist = dotProduct(rOrigin, frustum[i].normal);
    frustum[i].signbits = signbitsForPlane(frustum[i]);
  }
}

// rSetupFrame

/**
 * Renderer.beginView (docs/design/engine-interfaces.md 2.3): the head of C's
 * R_SetupFrame that the client needs back before it draws. Returns 0 when
 * rRenderView would draw nothing (r_norefresh, or no world yet), so
 * vRenderView skips vSetContentsColor and vCalcBlend as rSetupFrame did.
 * Otherwise sets rOrigin and the view leaf and returns the leaf's contents,
 * which vRenderView hands to vSetContentsColor before vCalcBlend.
 *
 * Behaviour change (§4.5): the view leaf and rOrigin are set before
 * rPushDlights, rAnimateLight and the rFrameCount increment rather than
 * after; none of those reads them.
 */
export function rBeginView(vieworg: Vec3Read): number {
  if (r_norefresh.value) {
    return 0;
  }
  // rWorldEntity is not null: rInit creates it before any view
  if (
    !rState.rWorldEntity!.model ||
    (rBound.rWorld !== null && !rBound.rWorld.worldmodel)
  ) {
    return 0; // worldmodel not loaded yet
  }

  // Deviation (web-only): C's camera is r_refdef.vieworg. In an XR session
  // the camera is the head, which leans away from the body, so rOrigin,
  // the view leaf (PVS) and the contents colour use the previous frame's
  // head position (the pose is only known inside render()).
  if (isXRActive()) {
    // A teleport or other jump of the view origin makes last frame's head
    // stale: fall back to the body for this frame.
    const dx = vieworg[0] - _xrLastViewOrg[0];
    const dy = vieworg[1] - _xrLastViewOrg[1];
    const dz = vieworg[2] - _xrLastViewOrg[2];
    vectorCopy(vieworg, _xrLastViewOrg);
    if (dx * dx + dy * dy + dz * dz > XR_ORIGIN_JUMP * XR_ORIGIN_JUMP) {
      xrResetHeadOrigin();
    }
  }

  if (isXRActive() === false || xrGetHeadOrigin(rOrigin) === false) {
    vectorCopy(vieworg, rOrigin);
  }

  // current viewleaf
  rState.rOldViewLeaf = rState.rViewLeaf;
  if (rBound.rWorld !== null && rBound.rWorld.worldmodel) {
    rState.rViewLeaf = modPointInLeaf(rOrigin, rBound.rWorld.worldmodel);
  }

  // rSetupFrame passed 0 with no leaf, which vSetContentsColor treats as
  // empty; CONTENTS_EMPTY keeps 0 free to mean "won't draw".
  return rState.rViewLeaf ? rState.rViewLeaf.contents : CONTENTS_EMPTY;
}

/** @see WinQuake/gl_rmain.c R_SetupFrame */
export function rSetupFrame(): void {
  const cl = rBound.rFrame;
  // don't allow cheats in multiplayer
  if (cl !== null && cl.maxclients > 1) {
    r_fullbright.value = 0;
    r_fullbright.string = "0";
  }

  rAnimateLight();

  // r_waterwarp above 1: Ironwail R_SetupView wobbles the FOV while the eye
  // is in a liquid (or the server forces underwater). The view leaf is the
  // eye's, set by rBeginView.
  rState.fovScaleX = 1;
  rState.fovScaleY = 1;
  if (
    cl !== null && rState.rViewLeaf !== null &&
    rWaterWarpFovActive(
      r_waterwarp.value,
      rState.rViewLeaf.contents,
      cl.forceunderwater,
    )
  ) {
    rState.fovScaleX = rWaterWarpFovScaleX(cl.time);
    rState.fovScaleY = rWaterWarpFovScaleY(cl.time);
  }

  ++rState.rFrameCount;

  // build the transformation matrix for the given view angles; rOrigin
  // and the view leaf were set by rBeginView
  angleVectors(rRefdef.viewangles, vpn, vright, vup);

  rState.rCacheThrash = false;

  rState.cBrushPolys = 0;
  rState.cAliasPolys = 0;
}

// rSetupGL
//
// Instead of raw GL matrix setup, we configure the Three.js camera
// to match Quake's projection and modelview matrices.

/** @see WinQuake/gl_rmain.c R_SetupGL */
export function rSetupGL(): void {
  // r_waterwarp 2 scales tan( fov_y / 2 ) and, so the view's width follows,
  // the aspect by the ratio of the two scales (rSetupFrame)
  const fovY = rScaleFov(rRefdef.fovY, rState.fovScaleY);
  const screenaspect = rRefdef.vrect.width / rRefdef.vrect.height *
    (rState.fovScaleX / rState.fovScaleY);

  // set drawing parms: glEnable/glDisable(GL_CULL_FACE) from gl_cull
  glUpdateCull();

  // set up Three.js camera to match Quake's perspective
  if (rState.camera == null) {
    rState.camera = new THREE.PerspectiveCamera(
      fovY,
      screenaspect,
      4, // zNear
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
      rState.camera.near = 4 / XR_SCALE;
      rState.camera.far = gl_farclip.value / XR_SCALE;
    } else {
      rState.camera.near = 4;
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
    rRefdef.vieworg[0],
    rRefdef.vieworg[1],
    rRefdef.vieworg[2],
  );

  // Build orientation using angleVectors to get forward/right/up
  // Deviation (web-only): in XR the headset supplies pitch, so the rig takes
  // only yaw (and roll) from the body. cl.viewangles pitch can be non-zero
  // (svc_setangle, vDriftPitch toward idealpitch, the chase camera) and
  // would tilt the world around the player.
  // VF_VRBASEORIENTATION: a CSQC program places the headset's room in the
  // world itself, with all three angles, as FTEQW's eye matrix times its base
  const base = isXRActive() && rBound.rFrame !== null &&
    rBound.rFrame.vrbaseknown;
  if (base) {
    angleVectors(
      rBound.rFrame!.vrbaseangles,
      _setupGLForward,
      _setupGLRight,
      _setupGLUp,
    );
  } else if (isXRActive()) {
    _setupGLAngles[0] = 0;
    _setupGLAngles[1] = rRefdef.viewangles[1];
    _setupGLAngles[2] = rRefdef.viewangles[2];
    angleVectors(
      _setupGLAngles,
      _setupGLForward,
      _setupGLRight,
      _setupGLUp,
    );
  } else {
    angleVectors(
      rRefdef.viewangles,
      _setupGLForward,
      _setupGLRight,
      _setupGLUp,
    );
  }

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
    // In XR mode: scene.scale = 1/XR_SCALE puts everything in meters.
    // The rig is NOT in the scene, so it operates in meter space directly.
    // Three.js XR composes: rig.matrixWorld × camera.matrix (headset pose).
    //
    // Position the rig at vieworg (player eye level).
    // With 'local' reference space, the XR origin is at the headset's
    // starting position (no floor offset), so the rig position directly
    // corresponds to where the user sees from in the Quake world.
    const rig = getXRRig();
    if (rig != null) {
      const s = 1 / XR_SCALE;
      const at = base ? rBound.rFrame!.vrbaseorigin : rRefdef.vieworg;
      rig.position.set(at[0] * s, at[1] * s, at[2] * s);

      // Build rotation-only matrix (coord conversion + viewangles)
      m.set(
        right[0],
        up[0],
        -forward[0],
        0,
        right[1],
        up[1],
        -forward[1],
        0,
        right[2],
        up[2],
        -forward[2],
        0,
        0,
        0,
        0,
        1,
      );
      rig.quaternion.setFromRotationMatrix(m);

      // Rig is not in the scene graph, so manually update its matrixWorld
      rig.updateMatrixWorld(true);
    }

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
      rRefdef.vieworg[0],
      right[1],
      up[1],
      -forward[1],
      rRefdef.vieworg[1],
      right[2],
      up[2],
      -forward[2],
      rRefdef.vieworg[2],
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

  // The view rectangle uses virtual 2D coordinates with a top-left origin.
  // Recreate Quake's physical-pixel viewport, then convert back to the logical,
  // top-left coordinates Three.js expects before it reapplies the renderer
  // pixel ratio.
  if (isXRActive() === false && vidState.renderer !== null) {
    vidState.renderer.getDrawingBufferSize(_setupGLDrawingBufferSize);
    rVrectToViewport(
      _setupGLViewport,
      rRefdef.vrect,
      rRefdef.vrectScale,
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

  // Update viewport dimensions
  rState.glx = 0;
  rState.gly = 0;
  rState.glwidth = vid.width;
  rState.glheight = vid.height;
}

// rClear

// Scene background while XR is presenting (see rRenderView)
const _xrBackground = new THREE.Color(0x000000);

/**
 * Whether the view being drawn has the world (RenderFrame.drawworld): false
 * for a CSQC view with VF_DRAWWORLD 0
 * @see Quakespasm-Spiked Quake/gl_rmain.c r_refdef.drawworld
 */
function rDrawsWorld(): boolean {
  return rBound.rFrame === null || rBound.rFrame.drawworld;
}

/**
 * @param over the view goes over one drawn this frame (a CSQC program's later
 * `renderscene`, or one after 2D it drew first): the canvas keeps its colour
 * and only depth is cleared, as Quakespasm-Spiked's, which clears colour once
 * a frame
 * @param toTarget the view is into a CSQC render target (rRenderView)
 * @see WinQuake/gl_rmain.c R_Clear
 */
export function rClear(over = false, toTarget = false): void {
  if (!vidState.renderer) return;

  if (toTarget) {
    // A CSQC render target: transparent for the first view drawn into it this
    // frame (a view without the world, like a later one, draws over what is
    // there), and depth cleared for every one, as FTEQW's R_Clear with a
    // target bound. A screen's colour clear is set again by its own rClear.
    vidState.renderer.setClearColor(0x000000, 0);
    vidState.renderer.clear(rTargetFirstView(), true, false);
    vidState.renderer.setClearColor(0x000000, 1);
    rState.gldepthmin = 0;
    rState.gldepthmax = 1;
    return;
  }

  // In Three.js, clearing is handled by renderer.clear()
  // We configure the clear behavior based on cvars

  // Quakespasm-Spiked: a view without the world keeps what is behind it.
  // The off-screen target (post_process.ts) is reused from frame to frame
  // and holds the last frame's pixels, so a view that draws the world into it
  // clears colour, whatever gl_clear says: a pixel the world doesn't cover (out
  // of the map, past gl_farclip) would otherwise show an earlier frame. A view
  // without the world (a CSQC view with VF_DRAWWORLD 0) keeps its colour.
  if (
    ((gl_clear.value && over === false) || rPostprocessPending()) &&
    rDrawsWorld()
  ) {
    // QuakeSpasm R_SetClearColor_f: (int)r_clearcolor & 0xFF indexes the palette
    const rgba = d8to24table[(r_clearcolor.value | 0) & 0xff];
    vidState.renderer.setClearColor(
      ((rgba & 0xff) << 16) | (rgba & 0xff00) | ((rgba >>> 16) & 0xff),
      1,
    );
    vidState.renderer.clear(true, true, false);
  } else {
    vidState.renderer.clear(false, true, false); // depth only
  }

  rState.gldepthmin = 0;
  rState.gldepthmax = 1;
}

// rDrawEntitiesOnList

/** @see WinQuake/gl_rmain.c R_DrawEntitiesOnList */
export function rDrawEntitiesOnList(): void {
  if (!r_drawentities.value) {
    return;
  }

  const cl = rBound.rFrame;
  if (cl === null) return;
  const clVisedicts = cl.visedicts;
  const clNumvisedicts = cl.numvisedicts;

  // first pass: draw alias and brush models
  for (let i = 0; i < clNumvisedicts; i++) {
    const ent = clVisedicts[i];

    if (!ent || !ent.model) {
      continue;
    }

    // drawn with the weapon model (rDrawViewModel), or only in the player's
    // own view from outside (never drawn: Icaro has no mirrors, and QSS draws
    // them in the chase camera's only)
    if ((ent.eflags & (EFLAGS_VIEWMODEL | EFLAGS_EXTERIORMODEL)) !== 0) {
      continue;
    }

    // Ironwail R_SortEntities: entities at ENTALPHA_ZERO are not drawn
    if (ent.alpha === ENTALPHA_ZERO) {
      continue;
    }

    switch (ent.model.type) {
      case mod_alias:
        rDrawAliasModel(ent);
        break;

      case mod_brush:
        rDrawBrushModel(ent);
        break;

      default:
        break;
    }
  }

  // second pass: draw sprites separately because of alpha blending
  for (let i = 0; i < clNumvisedicts; i++) {
    const ent = clVisedicts[i];

    if (!ent || !ent.model) {
      continue;
    }

    if (ent.alpha === ENTALPHA_ZERO) {
      continue;
    }

    switch (ent.model.type) {
      case mod_sprite:
        rDrawSpriteModel(ent);
        break;
    }
  }
}

// rDrawViewModel

const SHADEDOT_QUANT = 16;

// Cached objects for XR weapon positioning (Golden Rule #4: no allocations in render loop)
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

/** @see WinQuake/gl_rmain.c R_DrawViewModel */
export function rDrawViewModel(): void {
  if (r_drawviewmodel.value === 0) {
    return;
  }

  if (r_drawentities.value === 0) {
    return;
  }

  const frame = rBound.rFrame;
  if (frame === null) {
    return;
  }

  // The weapon models of a CSQC program's scene (RF_VIEWMODEL); the program
  // decides what it adds, so drawviewmodel (below) does not hide them
  for (let i = 0; i < frame.numvisedicts; i++) {
    const ent = frame.visedicts[i];
    if (
      ent !== null && ent.model !== null &&
      (ent.eflags & EFLAGS_VIEWMODEL) !== 0
    ) {
      rDrawViewModelEntity(ent);
    }
  }

  // Decision 7: the client decides (vRenderView: !chase_active, no
  // IT_INVISIBILITY, STAT_HEALTH > 0), as C reads cl.items and cl.stats here.
  if (frame.drawviewmodel === false) {
    return;
  }

  const e = frame.viewent; // Ironwail R_DrawViewModel: &cl.viewent
  if (e == null || e.model == null) {
    return;
  }
  rDrawViewModelEntity(e);
}

// The weapon model e, in front of the world
function rDrawViewModelEntity(e: RenderEntity): void {
  // Ironwail r_alias.c R_DrawAliasModel: "if (entalpha == 0) return;"
  if (e.alpha === ENTALPHA_ZERO) {
    return;
  }

  // Draw normally — stays in main scene with all lights
  rDrawAliasModel(e);

  const mesh = e._aliasMesh;
  if (mesh == null) {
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
      _entityMeshesInScene.add(mesh);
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
      _entityMeshesInScene.add(mesh);
    }

    // Non-XR: apply viewmodel depth compression (0..0.3 in TSL depthNode) so
    // the weapon renders on top of the world on both WebGPU and WebGL2 without
    // touching raw gl.depthRange().
    const baseMaterial = mesh.material;
    if (rEntAlphaIsClone(baseMaterial)) {
      // SU_WEAPONALPHA: entity_alpha.ts's clone is already transparent
    } else if (baseMaterial === e._aliasLerpMaterial) {
      // Per-entity TSL AliasMaterial: mark transparent directly
      baseMaterial.transparent = true;
    } else {
      let clones = e._viewmodelMaterials;
      if (clones == null) {
        clones = new Map();
        e._viewmodelMaterials = clones;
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

// Track entity meshes currently in the scene for efficient add/remove
const _entityMeshesInScene = new Set<THREE.Mesh>();
const _entityMeshesThisFrame = new Set<THREE.Mesh>();
const _entityMeshCacheOwners = new Set<RenderEntity>();

function _disposeEntityGeometry(
  geometry: THREE.BufferGeometry | null | undefined,
  geometries: Set<THREE.BufferGeometry>,
): void {
  if (geometry == null || geometries.has(geometry)) return;
  geometries.add(geometry);
  geometry.dispose();
}

function _disposeEntityMaterial(
  material: THREE.Material | null | undefined,
  materials: Set<THREE.Material>,
): void {
  if (material == null || materials.has(material)) return;
  materials.add(material);
  material.dispose();
}

function _detachEntityMesh(
  mesh: QuakeObject3D<THREE.Mesh> | null | undefined,
): void {
  if (mesh == null) return;
  if (mesh.parent != null) mesh.parent.remove(mesh);
  mesh._quakeOwner = null;
}

function _clearEntityMeshCache(
  entity: RenderEntity | null,
  geometries: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
): void {
  if (entity == null) return;

  const spriteMesh = entity._spriteMesh;
  const aliasMesh = entity._aliasMesh;
  const shadowMesh = entity._aliasShadowMesh;
  const aliasGeometry = entity._aliasGeo;
  const shadowGeometry = entity._aliasShadowGeo;
  const viewmodelMaterials = entity._viewmodelMaterials;
  const playerMaterial = entity._playerMaterial;
  const lerpMaterial = entity._aliasLerpMaterial;
  if (
    spriteMesh == null && aliasMesh == null && shadowMesh == null &&
    aliasGeometry == null && shadowGeometry == null &&
    viewmodelMaterials == null && playerMaterial == null && lerpMaterial == null
  ) return;

  _detachEntityMesh(spriteMesh);
  _detachEntityMesh(aliasMesh);
  _detachEntityMesh(shadowMesh);

  _disposeEntityGeometry(
    spriteMesh != null ? spriteMesh.geometry : null,
    geometries,
  );
  _disposeEntityGeometry(aliasGeometry, geometries);
  _disposeEntityGeometry(shadowGeometry, geometries);
  if (viewmodelMaterials != null) {
    for (const clone of viewmodelMaterials.values()) {
      _disposeEntityMaterial(clone, materials);
    }
  }

  _disposeEntityMaterial(playerMaterial, materials);
  _disposeEntityMaterial(lerpMaterial, materials);

  entity._spriteMesh = null;
  entity._aliasMesh = null;
  entity._aliasGeo = null;
  entity._aliasColorArray = null;
  entity._aliasPaliashdr = null;
  entity._aliasPosenum = undefined;
  entity._aliasPose1 = undefined;
  entity._aliasShadowMesh = null;
  entity._aliasShadowGeo = null;
  entity._aliasShadowPosArray = null;
  entity._aliasShadowVertCount = undefined;
  entity._viewmodelMaterials = null;
  entity._playerMaterial = null;
  entity._playerSkinTexture = null;
  entity._aliasLerpMaterial = null;
}

// Pre-allocated vector for dynamic light distance calculation (avoid per-frame allocation)
const _dlightDist = [0, 0, 0];
const _shadevector = new Float32Array(3);

// Cached buffers for rSetupGL (Golden Rule #4)
const _xrLastViewOrg = new Float32Array(3); // vieworg of the last XR frame
const XR_ORIGIN_JUMP = 128; // units moved in one frame that count as a teleport
const _setupGLAngles = new Float32Array(3); // XR: viewangles without pitch
const _setupGLForward = new Float32Array(3);
const _setupGLRight = new Float32Array(3);
const _setupGLUp = new Float32Array(3);
const _setupGLMatrix = new THREE.Matrix4();
const _setupGLDrawingBufferSize = new THREE.Vector2();
const _setupGLViewport = new Float64Array(4);
const _postViewSize = new Int32Array(2);

/**
 * Web-only: the size in drawing-buffer pixels of the viewport rSetupGL will
 * set, into _postViewSize, for post_process.ts's view target. Three.js
 * floors the viewport's width and height times the pixel ratio.
 */
function rViewBufferSize(): void {
  // renderer is not null: rRenderView checks it before calling this
  vidState.renderer!.getDrawingBufferSize(_setupGLDrawingBufferSize);
  const pixelRatio = vidState.renderer!.getPixelRatio();
  rVrectToViewport(
    _setupGLViewport,
    rRefdef.vrect,
    rRefdef.vrectScale,
    _setupGLDrawingBufferSize.x,
    _setupGLDrawingBufferSize.y,
    pixelRatio,
  );
  // the view's rectangle on the canvas, times the render scale
  _postViewSize[0] = Math.max(
    1,
    Math.floor(_setupGLViewport[2] * pixelRatio * vidState.vidRenderScale),
  );
  _postViewSize[1] = Math.max(
    1,
    Math.floor(_setupGLViewport[3] * pixelRatio * vidState.vidRenderScale),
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
  vrect: VRect,
  vrectScale: number,
  bufferWidth: number,
  bufferHeight: number,
  pixelRatio: number,
): Float64Array {
  const scale = vrectScale;
  let x = vrect.x * scale;
  let x2 = (vrect.x + vrect.width) * scale;
  let y = bufferHeight - vrect.y * scale;
  let y2 = bufferHeight - (vrect.y + vrect.height) * scale;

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

/**
 * Deliberate deviation (Ironwail R_SetupAliasLighting): if the trace from the
 * model's origin finds no light at all, try again from half the model's height
 * above it. This helps models whose origin is slightly below the floor (e.g. the
 * candles on some mod start maps), which id's C draws pitch black. The
 * model's maxs are its vertices' bounds, as Ironwail (Mod_LoadAliasModel).
 */
export function rAliasLightPoint(e: Entity): number {
  // rWorld is not null: rSetupAliasLighting checks it before calling this
  const cl = rBound.rWorld!;
  const shadow = r_shadows.value !== 0;
  const light = rLightPoint(e.origin, cl, 0, shadow);
  if (light !== 0) return light;
  // model is not null: only entities with a model are drawn
  return rLightPoint(e.origin, cl, e.model!.maxs[2] * 0.5, shadow);
}

// QuakeSpasm r_alias.c lightcolor ("replaces float shadelight for lit
// support"): the shade rSetupAliasLighting leaves for mesh.ts, r, g and b
// on shadelight's final scale. A double, as id's float shadelight is here.
export const shadecolor = new Float64Array(3);

// Lift every channel of shadecolor by what lifts the scalar from shadelight
// to `floor`: QuakeSpasm's `add / 3` on each channel, measured against id's
// scalar so a mono shade lands on `floor` exactly.
function rShadeColorFloor(shadelight: number, floor: number): void {
  shadecolor[0] = floor + (shadecolor[0] - shadelight);
  shadecolor[1] = floor + (shadecolor[1] - shadelight);
  shadecolor[2] = floor + (shadecolor[2] - shadelight);
}

// QuakeSpasm's minimum light: lifts the channels alike until they sum to floor
function rShadeSumFloor(floor: number): void {
  const add = floor - (shadecolor[0] + shadecolor[1] + shadecolor[2]);
  if (add > 0) {
    shadecolor[0] += add / 3;
    shadecolor[1] += add / 3;
    shadecolor[2] += add / 3;
  }
}

/**
 * The lighting block of id's R_DrawAliasModel (gl_rmain.c), carrying
 * QuakeSpasm's lightcolor beside the scalar shadelight so .lit maps tint alias
 * models (QuakeSpasm r_alias.c R_SetupAliasLighting). Leaves the shade in
 * shadecolor and returns the shadedots row, or null with no client.
 *
 * With gl_overbright_models 0 this is id's order and clamps (the gun's 24
 * before the dlights, ambient 128 and ambient + shade 192, players' 8 after
 * the clamp, the flame names rather than MOD_FBRIGHTHACK), a deliberate
 * deviation from QuakeSpasm's order. Each channel follows the scalar: dlights
 * (white in id) add to all three, a floor lifts all three alike, and the clamp
 * scales them. Without a .lit every channel equals shadelight at each step, so
 * the shade is exactly id's.
 *
 * gl_overbright_models (on by default, as in QuakeSpasm) is QuakeSpasm's order
 * and clamp: the gun's and players' minimums after the dlights (the channels
 * summing to at least 72 and 24), then the channels may sum to 288 (96 each),
 * the flame hack is skipped, and mesh.ts doubles the shade after clamping
 * it to 1 (QuakeSpasm and Ironwail r_alias.c R_SetupAliasLighting and the
 * alias shader).
 * @see QuakeSpasm Quake/r_alias.c R_SetupAliasLighting
 */
export function rSetupAliasLighting(
  e: Entity,
): readonly number[] | null {
  const cl = rBound.rFrame;
  if (cl === null || rBound.rWorld === null || !e.origin) return null;
  const clDlights = cl.dlights;
  const clEntities = rBound.rWorld.entities;

  // A CSQC program gave the entity its light (addentity_lighting): the
  // average plus half the range, as FTEQW's software path lights a sprite
  // (gl_alias.c); full light (1) is what an overbright shade of a half.
  // Deviation: the direction is not used, and nothing is added to it.
  if (e.lightKnown) {
    const g = e.lightGiven;
    const scale = gl_overbright_models.value !== 0 ? 0.5 : 1;
    for (let i = 0; i < 3; i++) {
      const c = g[3 + i] + 0.5 * g[6 + i];
      shadecolor[i] = (c < 0 ? 0 : c > 2 ? 2 : c) * scale;
    }
    const yaw = e.angles ? e.angles[1] : 0;
    return rAvertexNormalDots[
      ((yaw * (SHADEDOT_QUANT / 360.0)) | 0) & (SHADEDOT_QUANT - 1)
    ];
  }

  let ambientlight, shadelight;
  ambientlight = shadelight = rAliasLightPoint(e);
  shadecolor[0] = lightcolor[0];
  shadecolor[1] = lightcolor[1];
  shadecolor[2] = lightcolor[2];

  const overbright = gl_overbright_models.value !== 0;
  const gun = e === cl.viewent;
  const index = e._entityIndex;
  const player = clEntities != null && index !== undefined && index >= 1 &&
    index <= cl.maxclients;

  // always give the gun some light (id's order: before the dlights)
  if (overbright === false && gun && ambientlight < 24) {
    rShadeColorFloor(shadelight, 24);
    ambientlight = shadelight = 24;
  }

  // add dynamic lights to ambient/shade (gl_rmain.c:482-497)
  if (clDlights !== null) {
    const time = cl.time; // a getter: one read, not one per light
    // r_dlightpvs (dynamic_light.ts): the entity's leaf, found at the first light
    // in reach (-2 until then)
    let leafBit = -2;
    for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
      if (clDlights[lnum].die >= time) {
        vectorSubtract(e.origin, clDlights[lnum].origin, _dlightDist);
        const add = clDlights[lnum].radius - vectorLength(_dlightDist);

        if (add > 0) {
          const world = rBound.rWorld.worldmodel;
          if (leafBit === -2) {
            leafBit = rDlightLeafBit(
              e.origin,
              world,
              e.model!.maxs[2] * 0.5,
            );
          }
          if (!rDlightSeesLeaf(lnum, clDlights[lnum], world, leafBit)) {
            continue;
          }
          ambientlight += add;
          shadelight += add;
          // QuakeSpasm R_SetupAliasLighting: lightcolor += add * color
          const color = clDlights[lnum].color;
          shadecolor[0] += add * color[0];
          shadecolor[1] += add * color[1];
          shadecolor[2] += add * color[2];
        }
      }
    }
  }

  if (overbright) {
    // QuakeSpasm R_SetupAliasLighting: the gun's and players' minimums come
    // after the dlights, each on the sum of the channels
    if (gun) rShadeSumFloor(72);
    if (player) rShadeSumFloor(24);
    // QuakeSpasm/Ironwail r_alias.c: clamp lighting so it doesn't overbright
    // as much (96). It takes the place of id's two clamps; mesh.ts then
    // doubles the shade.
    const sum = shadecolor[0] + shadecolor[1] + shadecolor[2];
    if (sum > 288) {
      const scale = 288 / sum;
      shadecolor[0] *= scale;
      shadecolor[1] *= scale;
      shadecolor[2] *= scale;
    }
  } else {
    // clamp lighting so it doesn't overbright as much
    if (ambientlight > 128) {
      ambientlight = 128;
    }
    if (ambientlight + shadelight > 192) {
      // shadelight > 64 here. Dividing first keeps a mono channel exact.
      const clamped = 192 - ambientlight;
      shadecolor[0] = clamped * (shadecolor[0] / shadelight);
      shadecolor[1] = clamped * (shadecolor[1] / shadelight);
      shadecolor[2] = clamped * (shadecolor[2] / shadelight);
      shadelight = clamped;
    }
  }

  // ZOID: never allow players to go totally black
  if (overbright === false && player && ambientlight < 8) {
    rShadeColorFloor(shadelight, 8);
    ambientlight = shadelight = 8;
  }

  // HACK HACK HACK -- no fullbright colors, so make torches full light.
  // QuakeSpasm and Ironwail skip it with gl_overbright_models, as the
  // fullbright pixels light the flames, and with gl_fullbrights 0.
  // model is not null: only entities with a model are drawn
  const clmodel = e.model!;
  if (
    overbright === false && gl_fullbrights.value !== 0 &&
    clmodel.fulllight === true
  ) {
    ambientlight = shadelight = 256;
    shadecolor[0] = shadecolor[1] = shadecolor[2] = 256;
  }

  shadecolor[0] /= 200.0;
  shadecolor[1] /= 200.0;
  shadecolor[2] /= 200.0;

  // select shadedots row based on yaw angle
  const yaw = e.angles ? e.angles[1] : 0;
  return rAvertexNormalDots[
    ((yaw * (SHADEDOT_QUANT / 360.0)) | 0) & (SHADEDOT_QUANT - 1)
  ];
}

/** @see WinQuake/gl_rmain.c R_DrawAliasModel */
function rDrawAliasModel(e: RenderEntity): void {
  if (!e || !e.model) return;
  // the .mdl, or its MD5 replacement (r_enhancedmodels); C casts
  // Mod_Extradata to aliashdr_t *
  const paliashdr = e.model.cache ?
    modEnhancedAliasHeader(e.model) as RenderAliasHeader | null :
    null;
  if (!paliashdr || (!paliashdr.posedata && !paliashdr.md5)) return;

  // get lighting information
  const shadedots = rSetupAliasLighting(e);

  // Compute shadevector from entity yaw (for shadows, computed before mesh call)
  // Ported from WinQuake/gl_rmain.c:519-523
  const an = (e.angles ? e.angles[1] : 0) / 180 * M_PI;
  _shadevector[0] = Math.cos(-an);
  _shadevector[1] = Math.sin(-an);
  _shadevector[2] = 1;
  const svLen = Math.sqrt(
    _shadevector[0] * _shadevector[0] + _shadevector[1] * _shadevector[1] +
      _shadevector[2] * _shadevector[2],
  );
  if (svLen > 0) {
    _shadevector[0] /= svLen;
    _shadevector[1] /= svLen;
    _shadevector[2] /= svLen;
  }

  const mesh = rDrawAliasModelMesh(
    e,
    paliashdr,
    shadedots,
    shadecolor,
    _shadevector,
  );
  if (mesh != null) {
    rEntAlphaApplyMesh(e, mesh); //johnfitz -- entity alpha (gl_entalpha.ts)
    mesh._quakeOwner = e;
    _entityMeshCacheOwners.add(e);
  }
  if (mesh && rState.scene) {
    if (!_entityMeshesInScene.has(mesh)) {
      rState.scene.add(mesh);
      _entityMeshesInScene.add(mesh);
    }

    _entityMeshesThisFrame.add(mesh);
  }

  // Draw shadow (Ported from WinQuake/gl_rmain.c:579-591)
  if (
    r_shadows.value !== 0 &&
    (e.model!.flags & MOD_NOSHADOW) === 0 &&
    (rBound.rFrame === null || e !== rBound.rFrame.viewent) &&
    mesh != null && rState.scene != null
  ) {
    const shadowMesh = glDrawAliasShadow(
      e,
      paliashdr,
      aliasLerpData,
      lightspot,
      _shadevector,
    );
    if (shadowMesh != null) {
      shadowMesh._quakeOwner = e;
      _entityMeshCacheOwners.add(e);

      if (!_entityMeshesInScene.has(shadowMesh)) {
        rState.scene.add(shadowMesh);
        _entityMeshesInScene.add(shadowMesh);
      }

      _entityMeshesThisFrame.add(shadowMesh);
    }
  }

  rState.cAliasPolys++;
}

// rDrawBrushModel (stub -- full implementation in brush_draw.ts)

function rDrawBrushModel(e: RenderEntity): void {
  rDrawBrushModelRsurf(e);
  rEntAlphaApply(e); //johnfitz -- entity alpha (gl_entalpha.ts)
}

// rDrawSpriteModel
// Ported from: WinQuake/gl_rmain.c

/**
 * Ported from: WinQuake/gl_rmain.c:144-188
 * @see WinQuake/gl_rmain.c R_GetSpriteFrame
 */
function rGetSpriteFrame(e: RenderEntity): MSpriteFrame {
  // model is not null: R_DrawSpriteModel checks it; C reads cache.data as
  // msprite_t *
  const psprite = e.model!.cache.data as MSprite;
  let frame = e.frame;

  if (frame >= psprite.numframes || frame < 0) {
    conPrintf("R_DrawSprite: no such frame " + frame + "\n");
    frame = 0;
  }

  if (psprite.frames[frame].type === SPR_SINGLE) {
    // C: frameptr is an mspriteframe_t * for a single frame
    return psprite.frames[frame].frameptr as MSpriteFrame;
  } else {
    // C casts frameptr to mspritegroup_t *
    const pspritegroup = psprite.frames[frame].frameptr as MSpriteGroup;
    // intervals is not null: modLoadSpriteGroup fills it
    const pintervals = pspritegroup.intervals!;
    const numframes = pspritegroup.numframes;
    const fullinterval = pintervals[numframes - 1];

    const time = (rBound.rFrame !== null ? rBound.rFrame.time : 0) +
      e.syncbase;

    // when loading in modLoadSpriteGroup, we guaranteed all interval values
    // are positive, so we don't have to worry about division by 0
    const targettime = time - ((time / fullinterval) | 0) * fullinterval;

    let i;
    for (i = 0; i < (numframes - 1); i++) {
      if (pintervals[i] > targettime) {
        break;
      }
    }

    return pspritegroup.frames[i];
  }
}

// Sprite material caches: texture -> material. Decals (SPR_ORIENTED) get
// their own materials with a polygon offset.
const _spriteMaterialCache = new Map<QuakeTexture, MeshBasicNodeMaterial>();
const _spriteDecalMaterialCache = new Map<
  QuakeTexture,
  MeshBasicNodeMaterial
>();
// Scratch axes for rSpriteAxes
const _spriteVForward = new Float32Array(3);
const _spriteVRight = new Float32Array(3);
const _spriteVUp = new Float32Array(3);

/**
 * Sets up and right for a sprite of the given type and returns true, or
 * returns false if the sprite isn't drawn this frame.
 *
 * id's GLQuake R_DrawSpriteModel handles only SPR_ORIENTED and draws every
 * other type parallel to the view plane. The five types below are id's own,
 * from WinQuake/r_sprite.c R_DrawSprite (the software renderer), which
 * QuakeSpasm and Ironwail also port. Like the software renderer, the two
 * upright types aren't drawn when the view is within 1 degree of straight up
 * or down. Deliberate deviation: an unknown type is skipped, as in QuakeSpasm,
 * rather than a sysError.
 */
export function rSpriteAxes(
  type: number,
  e: Entity,
  up: Float32Array,
  right: Float32Array,
): boolean {
  switch (type) {
    case SPR_FACING_UPRIGHT: {
      // vup straight up in worldspace, vright perpendicular to the
      // line from the viewer to the sprite
      const tvec = _spriteVForward;
      vectorSubtract(e.origin, rOrigin, tvec);
      vectorNormalize(tvec);
      const dot = tvec[2];
      if ((dot > 0.999848) || (dot < -0.999848)) { // cos(1 degree) = 0.999848
        return false;
      }
      up[0] = 0;
      up[1] = 0;
      up[2] = 1;
      right[0] = tvec[1];
      right[1] = -tvec[0];
      right[2] = 0;
      vectorNormalize(right);
      return true;
    }

    case SPR_VP_PARALLEL:
      vectorCopy(vup, up);
      vectorCopy(vright, right);
      return true;

    case SPR_VP_PARALLEL_UPRIGHT: {
      // vup straight up in worldspace, vright parallel to the viewplane
      const dot = vpn[2];
      if ((dot > 0.999848) || (dot < -0.999848)) { // cos(1 degree) = 0.999848
        return false;
      }
      up[0] = 0;
      up[1] = 0;
      up[2] = 1;
      right[0] = vpn[1];
      right[1] = -vpn[0];
      right[2] = 0;
      vectorNormalize(right);
      return true;
    }

    case SPR_ORIENTED:
      // the sprite's world orientation (bullet marks on walls)
      angleVectors(e.angles, _spriteVForward, right, up);
      return true;

    case SPR_VP_PARALLEL_ORIENTED: {
      // parallel to the viewplane, rotated by the entity's roll
      const angle = e.angles[2] * (M_PI * 2 / 360); // ROLL
      const sr = Math.sin(angle);
      const cr = Math.cos(angle);
      for (let i = 0; i < 3; i++) {
        right[i] = vright[i] * cr + vup[i] * sr;
        up[i] = vright[i] * -sr + vup[i] * cr;
      }

      return true;
    }

    default:
      return false;
  }
}

export function rSpriteMaterial(
  texture: QuakeTexture,
  decal: boolean,
): MeshBasicNodeMaterial {
  const cache = decal ? _spriteDecalMaterialCache : _spriteMaterialCache;
  let material = cache.get(texture);
  if (material === undefined) {
    material = glCreateSpriteMaterial(texture, decal === true);
    cache.set(texture, material);
  }

  return material;
}

/** @see WinQuake/gl_rmain.c R_DrawSpriteModel */
function rDrawSpriteModel(e: RenderEntity): void {
  if (e == null || e.model == null) return;
  // C reads cache.data as msprite_t *
  const psprite = e.model.cache ? e.model.cache.data as MSprite | null : null;
  if (
    psprite == null || psprite.frames == null || psprite.frames.length === 0
  ) return;

  const frame = rGetSpriteFrame(e);
  if (frame == null) return;

  // glTextureNum is -1 until modLoadSpriteFrame loads it
  const texture = rTexture(frame.glTextureNum);
  if (texture === null) return;

  if (rSpriteAxes(psprite.type, e, _spriteVUp, _spriteVRight) === false) {
    return;
  }

  const material = rSpriteMaterial(texture, psprite.type === SPR_ORIENTED);

  // Get or create cached geometry for this entity
  let mesh = e._spriteMesh;
  let positions;

  if (!mesh) {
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
    e._spriteMesh = mesh;
  } else if (mesh.material !== material) {
    mesh.material = material;
  }

  mesh._quakeOwner = e;
  _entityMeshCacheOwners.add(e);

  // Update billboard vertex positions every frame
  const posAttr = mesh.geometry.attributes.position;
  positions = posAttr.array;

  const ox = e.origin[0];
  const oy = e.origin[1];
  const oz = e.origin[2];

  const ux = _spriteVUp[0], uy = _spriteVUp[1], uz = _spriteVUp[2];
  const rx = _spriteVRight[0],
    ry = _spriteVRight[1],
    rz = _spriteVRight[2];
  // QuakeSpasm r_sprite.c: the frame's edges times ENTSCALE_DECODE(e->scale)
  const scale = entScaleDecode(e.scale);
  const l = frame.left * scale, r = frame.right * scale;
  const u = frame.up * scale, d = frame.down * scale;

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

  if (rState.scene) {
    if (!_entityMeshesInScene.has(mesh)) {
      rState.scene.add(mesh);
      _entityMeshesInScene.add(mesh);
    }

    _entityMeshesThisFrame.add(mesh);
  }
}

// rPolyBlend
//
// Draws a full-screen color blend for damage flashes, powerups, etc.
// In Three.js, we use a screen-space overlay.
//
// In WebXR a 2D overlay can't cover both eyes, so the blend goes to
// xrPolyBlend, which draws it head-locked with GLQuake's quad (see there)
// when rRenderView calls xrRenderHUD.

let polyBlendMesh:
  | THREE.Mesh<THREE.PlaneGeometry, MeshBasicNodeMaterial>
  | null = null;
let polyBlendScene: THREE.Scene | null = null;
let polyBlendCamera: THREE.OrthographicCamera | null = null;
// The same material for warmup.ts to compile (a mesh has one parent)
let polyBlendWarmupMesh: THREE.Mesh | null = null;

/** Creates rPolyBlend's scene, camera and overlay mesh on first use. */
function rPolyBlendCreate(): void {
  if (polyBlendScene !== null) {
    return;
  }
  polyBlendScene = new THREE.Scene();
  polyBlendCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const geometry = new THREE.PlaneGeometry(2, 2);
  // toneMapped: false draws R_PolyBlend's glColor4fv( vBlend ) as is, as
  // GLQuake does. (The gamma cvar is gamma.ts's pass, which runs after.)
  const material = glCreatePolyBlendMaterial();
  polyBlendMesh = new THREE.Mesh(geometry, material);
  polyBlendScene.add(polyBlendMesh);
}

/**
 * A mesh of rPolyBlend's material for warmup.ts to compile with the
 * level's pipelines, so the first tint (the first dive's liquid tint, the
 * first damage or pickup flash) doesn't.
 */
export function rPolyBlendWarmupMesh(): THREE.Mesh {
  rPolyBlendCreate();
  if (polyBlendWarmupMesh === null) {
    // polyBlendMesh is not null: rPolyBlendCreate made it
    polyBlendWarmupMesh = new THREE.Mesh(
      polyBlendMesh!.geometry,
      polyBlendMesh!.material,
    );
    polyBlendWarmupMesh.frustumCulled = false;
  }
  return polyBlendWarmupMesh;
}

/**
 * @see WinQuake/gl_rmain.c R_PolyBlend
 *
 * Deviation (Quake Info Pool bug list #150): in GLQuake, QuakeSpasm and
 * Ironwail gl_polyblend 0 drops every v_cshift tint (damage, bonus, powerups,
 * liquids), where WinQuake's software renderer shifted the palette. Here
 * gl_polyblend 0 applies the blend as the palette shift did, to display
 * values in the gamma pass (gamma.ts), not as a quad. Tints are turned
 * off with gl_cshiftpercent and its per-kind cvars, as in QuakeSpasm. WebXR
 * has no such pass, so there gl_polyblend 0 still drops the tint.
 */
export function rPolyBlend(): void {
  if (gl_polyblend.value === 0) {
    return;
  }

  // r_softemu: gamma.ts blends the palette instead (Ironwail
  // R_WarpScaleView's "&& !softemu")
  if (rPostprocessOwnsBlend()) {
    return;
  }

  if (rBound.rFrame === null) {
    return;
  }
  const vBlend = rBound.rFrame.vBlend;
  if (vBlend[3] === 0) {
    return;
  }

  if (isXRActive()) {
    xrPolyBlend(vBlend);
    return;
  }

  if (vidState.renderer == null) {
    return;
  }

  rPolyBlendCreate();

  // update blend color (values are sRGB from Quake's palette, tell Three.js to convert)
  // polyBlendMesh is not null: rPolyBlendCreate made it
  polyBlendMesh!.material.color.setRGB(
    vBlend[0],
    vBlend[1],
    vBlend[2],
    THREE.SRGBColorSpace,
  );
  polyBlendMesh!.material.opacity = vBlend[3];

  vidState.renderer.render(polyBlendScene, polyBlendCamera);
}

// rSetupFog
//
// Ironwail Fog_SetupFrame, step 3: applies the frame's resolved fog
// (fog.ts fogFillFrame fills it client-side).
//
// Ironwail's shaders compute exp2( -Fog.w * dist * dist ) with
// Fog.w = ( density * DensityScale )^2, DensityScale = sqrt( log2( e ) ) * 0.85 / 64,
// which is exp( -( density * 0.85 / 64 )^2 * dist^2 ) over the radial distance.
// The 0.85 compensates for that distance being radial. Three.js's FogExp2 is
// exp( -( fog.density * depth )^2 ) over the planar view depth. Deliberate
// deviation from Ironwail: the fog density here is density / 64, FitzQuake's
// GL_EXP2 fog (GL_FOG_DENSITY = density / 64) over the planar depth, so the
// centre of the view is about 1 / 0.85 denser than Ironwail's and the edges
// of a wide view a little thinner. In WebXR the scene is scaled to metres
// (scene.scale is 1 / XR_SCALE), so the density is divided by that scale.
// scene.fog holds the colour and density; three draws scene.fogNode instead
// (GL_GetSceneFogNode), which blends in display space as Ironwail does.
// Sky materials opt out of the scene fog (fog: false) and blend toward
// GL_SetSkyFog in display space (materials.ts), matching Ironwail's
// r_skyfog.
let _threeFog: THREE.FogExp2 | null = null;

export function rSetupFog(scene: FogScene | null, fog: RenderFog): void {
  const density = fog.density;
  const c = fog.color;

  glSetSkyFog(
    c[0],
    c[1],
    c[2],
    density > 0 ? Math.min(Math.max(fog.skyfog, 0), 1) : 0,
  );

  if (scene === null) {
    return;
  }

  // The scene keeps its fog node with density 0 while the fog is off. A fog
  // node coming or going changes every render object's cache key, so three
  // rebuilds them, a shader compile each, and three r187 can do that in the
  // middle of a render: it frees a shared uniform buffer that draws already
  // queued still use (WebGPU "used in submit while destroyed").
  if (_threeFog === null) {
    _threeFog = new THREE.FogExp2(0x000000, 0);
  }
  _threeFog.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  _threeFog.density = density > 0 ? density / 64 / scene.scale.x : 0;
  glSetSceneFog(c[0], c[1], c[2], _threeFog.density);
  if (scene.fog !== _threeFog) {
    scene.fog = _threeFog;
    scene.fogNode = glGetSceneFogNode();
  }
}

// rRenderScene
//
// rRefdef must be set before the first call. A skyroom's view draws no
// dynamic light coronas and moves no particles: the main view does, once a
// frame, so the skyroom's are a frame old.

/** @see WinQuake/gl_rmain.c R_RenderScene */
function rRenderScene(inSkyRoom = false): void {
  // Begin new frame: clear the "this frame" set
  _entityMeshesThisFrame.clear();

  // Dynamic lights are managed by rRenderDlights - it updates intensity
  // each frame and removes expired lights from scene

  rSetupFrame();

  rSetFrustum();

  rSetupGL();

  viewSetupXRFrusta(threeScene); // WebXR: cull with the headset's eyes

  if (rBound.rFrame !== null) {
    rSetupFog(rState.scene, rBound.rFrame.fog); // johnfitz (Ironwail R_SetupView)
  }

  if (rDrawsWorld()) {
    rMarkLeaves(); // done here so we know if we're in water

    rDrawWorld(); // adds static entities to the list
  } else {
    rHideWorld();
  }

  rDrawEntitiesOnList();

  // Remove entity meshes that were in the scene last frame but not this frame
  for (const mesh of _entityMeshesInScene) {
    if (!_entityMeshesThisFrame.has(mesh)) {
      if (rState.scene) rState.scene.remove(mesh);
      _entityMeshesInScene.delete(mesh);
    }
  }

  if (inSkyRoom) {
    rShowParticles();
    if (rState.scene !== null) rShowScriptParticles(rState.scene);
    return;
  }

  rRenderDlights();

  // Deviation: Quakespasm-Spiked skips these with drawworld 0; the scene keeps
  // the last frame's particle meshes, so they are drawn and move on. A CSQC
  // program's later view (viewsdrawn) lays them out for its camera and moves
  // none: the frame's first view did, once (QSS moves them in each view). So
  // does a view into a render target, which may come before the screen's.
  if (
    rBound.rFrame !== null &&
    (rBound.rFrame.viewsdrawn > 0 || rBound.rFrame.viewtarget !== null)
  ) {
    rShowParticles();
    if (rState.scene !== null) rShowScriptParticles(rState.scene);
  } else {
    rDrawFirstViewParticles();
  }

  if (rState.scene !== null) rDrawScenePolys(rState.scene);
}

// The last view saw sky from outside a solid leaf, so this one draws the
// skyroom behind it (a frame late, as Quakespasm-Spiked)
let _skyroomVisible = false;
const _skyroomSavedVieworg = new Float32Array(3);
const _skyroomSavedViewangles = new Float32Array(3);
const _skyroomSavedOrigin = new Float32Array(3);
// The skyroom drawn this frame, for its rain: its frame count, -1 for none,
// and its camera
let _skyroomFrame = -1;
const _skyroomEye = new Float32Array(3);

/**
 * Draws the world from the skyroom's camera, then restores the view. Returns
 * the scene the view's sky surfaces mask it with, or null for no skyroom (and
 * none in WebXR).
 *
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
function rRenderSkyRoom(): THREE.Scene | null {
  const renderer = vidState.renderer;
  const cl = rBound.rFrame;
  const worldmodel = rBound.rWorld?.worldmodel ?? null;
  _skyroomFrame = -1;
  // a CSQC program's VF_SKYROOM_CAMERA stands in for the map's skyroom
  const csqcCamera = cl !== null && cl.skycameraon;
  if (
    !(skyroom.enabled || csqcCamera) || !_skyroomVisible || isXRActive() ||
    rDrawsWorld() === false ||
    renderer === null || cl === null || worldmodel === null
  ) {
    return null;
  }

  vectorCopy(rRefdef.vieworg, _skyroomSavedVieworg);
  vectorCopy(rRefdef.viewangles, _skyroomSavedViewangles);
  vectorCopy(rOrigin, _skyroomSavedOrigin);
  const viewleaf = rState.rViewLeaf;
  const numvisedicts = cl.numvisedicts;

  if (csqcCamera) {
    // FTEQW: the camera's own place, with the view's angles turned by the
    // program's axis and angle
    vectorCopy(cl.skycamera, rRefdef.vieworg);
    const spin = cl.skyspin;
    skyTurnView(rRefdef.viewangles, spin[0], spin[1], spin[2], spin[3]);
  } else {
    skySkyRoomView(rRefdef.vieworg, rRefdef.viewangles, cl.time);
  }
  vectorCopy(rRefdef.vieworg, rOrigin);
  rState.rViewLeaf = modPointInLeaf(rOrigin, worldmodel);
  rState.rOldViewLeaf = null; // mark its leaves

  rRenderScene(true);
  _skyroomFrame = rState.rFrameCount;
  vectorCopy(rOrigin, _skyroomEye);
  rDrawWaterSurfaces();
  // rRenderScene made both
  rState.scene!.background = null;
  renderer.render(rState.scene!, rState.camera!);
  renderer.clear(false, true, false); // depth only: the view goes over it

  vectorCopy(_skyroomSavedVieworg, rRefdef.vieworg);
  vectorCopy(_skyroomSavedViewangles, rRefdef.viewangles);
  vectorCopy(_skyroomSavedOrigin, rOrigin);
  rState.rViewLeaf = viewleaf;
  rState.rOldViewLeaf = null; // and the view's again
  rState.mirror = false;
  // the room's water and sky meshes stay out of the view
  _waterMeshesThisFrame.clear();
  rCleanupWaterMeshesRsurf();
  // static entities are added by each world walk
  cl.numvisedicts = numvisedicts;
  // each view is a frame to the dynamic lights' marks
  rPushDlights(cl, rBound.rWorld, rState.rFrameCount);

  return rSetSkyMask(true);
}

// rRenderView
//
// rRefdef must be set before the first call

/**
/**
 * The line r_pos prints: position and angles truncated to integers.
 * @see Ironwail Quake/gl_rmain.c R_RenderView
 */
export function rPosLine(
  origin: ArrayLike<number>,
  angles: ArrayLike<number>,
): string {
  return "x " + (origin[0] | 0) + " y " + (origin[1] | 0) + " z " +
    (origin[2] | 0) + " (pitch " + (angles[PITCH] | 0) + " yaw " +
    (angles[YAW] | 0) + " roll " + (angles[ROLL] | 0) + ")\n";
}

/**
 * @param over see rClear
 * @see WinQuake/gl_rmain.c R_RenderView
 */
export function rRenderView(over = false): void {
  let time1, time2;

  if (r_norefresh.value) {
    return;
  }

  // rWorldEntity is not null: rInit creates it before any view
  if (
    !rState.rWorldEntity!.model ||
    (rBound.rWorld !== null && !rBound.rWorld.worldmodel)
  ) {
    return; // worldmodel not loaded yet
  }

  if (r_speeds.value) {
    time1 = sysFloatTime();
    rState.cBrushPolys = 0;
    rState.cAliasPolys = 0;
  }

  rState.mirror = false;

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
  // renderView has presented the view before it.
  const targetPage = rBound.rFrame !== null ? rBound.rFrame.viewtarget : null;
  const toTarget = targetPage !== null && vidState.renderer !== null;
  if (toTarget) {
    rPostprocessBeginView(vidState.renderer, false, 0, 0);
    vidState.renderer!.setRenderTarget(rTargetFor(targetPage!));
    rTargetBind(targetPage);
  } else if (vidState.renderer !== null && rPostprocessWanted()) {
    rViewBufferSize();
    rPostprocessBeginView(
      vidState.renderer,
      true,
      _postViewSize[0],
      _postViewSize[1],
      vidState.vidRenderScale < 1,
    );
  } else {
    rPostprocessBeginView(vidState.renderer, false, 0, 0);
  }

  rClear(over, toTarget);

  const skyMask = rRenderSkyRoom();

  // render normal view
  rTakeSkySeen();
  rRenderScene();
  rSetSkyMask(false);
  // a view into a target doesn't say what the screen's view saw
  const skySeen = rTakeSkySeen() &&
    rState.rViewLeaf?.contents !== CONTENTS_SOLID;
  if (toTarget === false) _skyroomVisible = skySeen;
  rDrawViewModel();
  if (rDrawsWorld()) rDrawWaterSurfaces();

  // render mirror view
  rMirror();

  // Present the frame via Three.js
  if (vidState.renderer && rState.scene && rState.camera) {
    // GL_BeginRendering and rClear have already cleared the canvas, so
    // the scene has no background, which would make render() clear it a
    // third time. In XR those clears don't reach the headset's eye
    // buffers, so the background does that.
    rState.scene.background = isXRActive() ? _xrBackground : null;
    if (skyMask !== null) {
      vidState.renderer.render(skyMask, rState.camera);
    }
    vidState.renderer.render(rState.scene, rState.camera);

    // johnfitz debug views (Ironwail R_RenderScene); not drawn in WebXR
    if (isXRActive() === false) {
      rShowTris(rState.scene, rState.camera);
      rShowBoundingBoxes(rState.camera);
    }
  }

  rMirrorCleanup();
  rState.mirror = false;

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
  rCleanupWaterMeshesRsurf();

  const world = rBound.rWorld;
  const frame = rBound.rFrame;
  if (toTarget) {
    return;
  } else if (r_pos.value !== 0 && world !== null && frame !== null) {
    // Ironwail R_RenderView: the view entity's origin, truncated, and view
    // angles. Deviation: the refdef's (with the view's kick and roll), not
    // cl.viewangles, which the renderer doesn't see.
    conPrintf(
      rPosLine(world.entities[frame.viewentity].origin, rRefdef.viewangles),
    );
  } else if (r_speeds.value) {
    time2 = sysFloatTime();
    conPrintf(
      (((time2 - time1!) * 1000) | 0) + " ms  " + rState.cBrushPolys +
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
// the default nothing here runs: drawTextureChains never calls rMirrorChain,
// `mirror` stays false and this returns at the first test.
//
// Otherwise the scene is rendered again from the reflected viewpoint into a
// render target and the mirror surface is redrawn mixing that image with its
// texture at r_mirroralpha (see mirror.ts). Not done under WebXR.

/** @see WinQuake/gl_rmain.c R_Mirror */
function rMirror() {
  if (rState.mirror === false) {
    return;
  }

  if (
    vidState.renderer == null || rState.scene == null ||
    rState.camera == null
  ) {
    return;
  }

  if (rMirrorGate(r_mirroralpha.value, isXRActive()) === false) {
    return;
  }

  const cl = rBound.rFrame;
  const clEntities = rBound.rWorld !== null ? rBound.rWorld.entities : null;
  const alpha = Math.max(0, r_mirroralpha.value);
  _mirrorHide[0] = cl && cl.viewent ? cl.viewent._aliasMesh : null;

  // gl_rmain.c: the player is added to the entity list for the reflected
  // view (clVisedicts[clNumvisedicts++] = &clEntities[cl.viewentity]).
  // Here its mesh joins the scene for the reflection pass only, unless the
  // chase camera has already drawn it this frame. It is drawn at the view
  // entity's origin, the server's (clLinkPlayers): with client prediction
  // the reflection trails the predicted camera by about one round trip.
  const ent: RenderEntity | null = cl != null && clEntities != null ?
    clEntities[cl.viewentity] :
    null;
  let playerMesh = null;
  let shadowMesh = null;
  if (
    r_drawentities.value && ent != null && ent.model != null &&
    ent.model.type === mod_alias &&
    (ent._aliasMesh == null ||
      _entityMeshesThisFrame.has(ent._aliasMesh) === false)
  ) {
    rDrawAliasModel(ent);
    playerMesh = ent._aliasMesh;
    shadowMesh = ent._aliasShadowMesh;
  }

  rMirrorPass(
    vidState.renderer,
    rState.scene,
    rState.camera,
    rState.mirrorPlane,
    rGetMirrorItems(),
    alpha,
    _mirrorHide,
  );

  _mirrorHide[0] = null;
  _rMirrorRemovePlayerMesh(playerMesh);
  _rMirrorRemovePlayerMesh(shadowMesh);
}

const _mirrorHide: (THREE.Object3D | null | undefined)[] = [null];

// Take a mesh rMirror drew for the reflection out of the main view.
function _rMirrorRemovePlayerMesh(mesh: THREE.Mesh | null | undefined): void {
  if (mesh == null || _entityMeshesThisFrame.has(mesh) === false) {
    return;
  }

  if (mesh.parent !== null) mesh.parent.remove(mesh);
  _entityMeshesInScene.delete(mesh);
  _entityMeshesThisFrame.delete(mesh);
}

// rInit
//
// Called at startup to initialize the renderer

/** @see WinQuake/gl_rmisc.c R_Init */
export function rInit(): void {
  conPrintf("R_Init\n");

  // Initialize rWorldEntity here (deferred from module scope to avoid circular dep crash)
  rState.rWorldEntity = new Entity();

  // johnfitz -- lerping; QS registers r_lerpmodels and r_lerpmove here too,
  // but clInit registers them: the client's relink reads them, and a host
  // with no renderer (headless) still runs it (docs/design/engine-interfaces.md 2.5)
  cvarRegisterVariable(r_nolerp_list);
  cvarRegisterVariable(r_noshadow_list);
  // QuakeSpasm and Ironwail register this in gl_rmisc.c R_Init
  cvarRegisterVariable(gl_farclip);
  cvarRegisterVariable(vid_quality);
  cvarRegisterVariable(r_particlecap);
  cvarRegisterVariable(r_particles); // QuakeSpasm registers it in R_InitParticles
  cvarRegisterVariable(r_particledesc);
  cvarRegisterVariable(r_part_beams);
  cvarRegisterVariable(r_part_contentswitch);
  cvarRegisterVariable(r_part_maxparticles);
  cvarRegisterVariable(r_decal_noperpendicular);
  cvarRegisterVariable(r_part_rain);
  cvarRegisterVariable(r_part_rain_quantity);
  cvarRegisterVariable(gl_dlightcap);
  cvarRegisterVariable(r_showtris); // Ironwail registers these in R_Init
  cvarRegisterVariable(r_showbboxes);
  cvarRegisterVariable(r_softemu); // Ironwail registers these in TexMgr_Init
  cvarRegisterVariable(r_softemu_metric);
  vidDynResInit(); // web-only: vid_dynres; Ironwail's r_scale
  rCheckBatchInternals(); // web-only: three.js BatchedMesh's private members
  partCapInit(); // web-only: r_part_adaptive

  // create the Three.js scene
  rState.scene = new THREE.Scene();

  // initialize light style values to default
  for (let i = 0; i < 256; i++) {
    dLightStyleValue[i] = 264; // 'm' is normal light (char 109, 109-'a' = 12, 12*22 = 264)
  }

  rInitParticles();
  rSetParticleScene(rState.scene);

  conPrintf("R_Init: Three.js renderer ready\n");
}

// rNewMap
//
// Called when a new map is loaded

/** @see WinQuake/gl_rmisc.c R_NewMap */
export function rNewMap(): void {
  xrResetHeadOrigin(); // web-only: the old map's head position is meaningless

  // clear old data
  rState.rViewLeaf = null;
  rState.rOldViewLeaf = null;
  const resetWorldEntity = new Entity();
  if (rState.rWorldEntity == null) {
    rState.rWorldEntity = resetWorldEntity;
  } else {
    // WinQuake memsets one static entity, so preserve its published identity.
    for (const key of Object.keys(rState.rWorldEntity)) {
      Reflect.deleteProperty(rState.rWorldEntity, key);
    }
    Object.assign(rState.rWorldEntity, resetWorldEntity);
  }
  const cl = rBound.rWorld;
  const clEntities = cl !== null ? cl.entities : null;
  const clStaticEntities = cl !== null ? cl.staticEntities : null;
  const clTempEntities = cl !== null ? cl.tempEntities : null;
  rState.rWorldEntity.model = cl !== null ? cl.worldmodel : null;

  // reset framecount
  rState.rFrameCount = 1;
  rState.rVisFrameCount = 0;

  rClearParticles();

  // Clean up all cached entity resources from the previous map. Static
  // entities keep their JS identity across clClearState, so invalidate the
  // owner-side caches as well as the scene tracking sets.
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  for (const owner of _entityMeshCacheOwners) {
    _clearEntityMeshCache(owner, geometries, materials);
  }
  _entityMeshCacheOwners.clear();

  if (clEntities != null) {
    for (let i = 0; i < clEntities.length; i++) {
      _clearEntityMeshCache(clEntities[i], geometries, materials);
    }
  }
  if (clStaticEntities != null) {
    for (let i = 0; i < clStaticEntities.length; i++) {
      _clearEntityMeshCache(clStaticEntities[i], geometries, materials);
    }
  }
  if (clTempEntities != null) {
    for (let i = 0; i < clTempEntities.length; i++) {
      _clearEntityMeshCache(clTempEntities[i], geometries, materials);
    }
  }
  if (rBound.rFrame !== null) {
    _clearEntityMeshCache(rBound.rFrame.viewent, geometries, materials);
  }

  for (const mesh of _entityMeshesInScene) {
    if (mesh.parent != null) mesh.parent.remove(mesh);
    if (mesh.geometry != null && geometries.has(mesh.geometry) === false) {
      geometries.add(mesh.geometry);
      mesh.geometry.dispose();
    }
  }

  _entityMeshesInScene.clear();
  _entityMeshesThisFrame.clear();
  for (const cache of [_spriteMaterialCache, _spriteDecalMaterialCache]) {
    for (const material of cache.values()) {
      if (materials.has(material) === false) {
        materials.add(material);
        material.dispose();
      }
    }

    cache.clear();
  }

  // rebuild lightmaps
  glBuildLightmapsRsurf();
}

// Stub functions for external dependencies
// These will be connected to real implementations later

function rAnimateLight() {
  if (rBound.rFrame !== null) {
    rAnimateLightImpl(rBound.rFrame, rBound.rFrame.lightstyles);
  }
}

// modPointInLeaf: imported from load.ts

function rMarkLeaves() {
  rMarkLeavesImpl();
}

function rDrawWorld() {
  rDrawWorldImpl();
}

function rDrawWaterSurfaces() {
  rDrawWaterSurfacesRsurf();
}

function rRenderDlights() {
  if (rBound.rFrame !== null) {
    rSetDlightLimit(rDlightCap());
    rRenderDlightsImpl(rBound.rFrame, rState.scene);
  }
}

export function rCountRenderedDlights(): number {
  const cl = rBound.rFrame;
  if (gl_flashblend.value === 0 || cl === null) {
    return 0;
  }
  const clDlights = cl.dlights;

  const time = cl.time; // a getter: one read, not one per light
  let count = 0;
  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = clDlights[i];
    if (
      l != null && l.die >= time && l.radius > 0 && rDlightDistance(l) > 0
    ) {
      count++;
    }
  }

  return Math.min(count, rDlightCap());
}

// Web-only: gl_dlightcap (kept registered for config compatibility and
// vid_quality presets) caps how many additive dlight coronas gl_flashblend 1
// draws. No PointLights or shader bucket recompilations are created.
export const gl_dlightcap: CvarDesc = {
  name: "gl_dlightcap",
  string: "64",
  value: 64,
  archive: true,
};

export function rDlightCap(): number {
  const cap = Math.trunc(gl_dlightcap.value);
  if (cap < 1) return 1;
  return cap > MAX_DLIGHTS ? MAX_DLIGHTS : cap;
}

// Web-only, no C equivalent. vid_quality sets the cvars below as a group,
// for battery and heat on phones. 3 (custom, the default) sets nothing, so
// desktop behaviour and the touch DPR cap stay as before. A preset writes
// the cvars once, when vid_quality changes; changing one of them by hand
// later is left alone, until vid_quality changes again. Choosing the same
// preset again does nothing; switch to another and back to re-apply it. The value read
// when the first frame is drawn (after config.cfg) counts as already applied,
// so a saved preset does not overwrite hand-tuned values on the next start.
// Columns: vid_dprcap (0 = default rule), host_maxfps, gl_dlightcap,
// r_particlecap (0 = the whole pool), gl_texture_anisotropy.
export const vid_quality: CvarDesc = {
  name: "vid_quality",
  string: "3",
  value: 3,
  archive: true,
};
export const r_particlecap: CvarDesc = {
  name: "r_particlecap",
  string: "0",
  value: 0,
  archive: true,
};

const VID_QUALITY_PRESETS = [
  [1, 30, 4, 2048, 1], // 0: saver
  [1.5, 60, 8, 8192, 2], // 1: medium
  [0, 250, 64, 0, 4], // 2: high (the engine's defaults, plus anisotropy)
];

let _appliedQuality = -1;

export function rApplyQualityPreset(preset: number): void {
  const row = VID_QUALITY_PRESETS[preset];
  if (row === undefined) return;
  cvarSetValue("vid_dprcap", row[0]);
  cvarSetValue("host_maxfps", row[1]);
  cvarSetValue("gl_dlightcap", row[2]);
  cvarSetValue("r_particlecap", row[3]);
  cvarSetValue("gl_texture_anisotropy", row[4]);
}

// Once a frame (hostFrame calls it, so it also runs on the title screen): applies a changed vid_quality, and the live cvars it drives
// (the DPR cap, the particle limit). The anisotropy change is picked up by
// glCheckAnisotropy, and host_maxfps by the frame filter.
export function rCheckQuality(): void {
  if (_appliedQuality === -1) {
    _appliedQuality = vid_quality.value;
  } else if (vid_quality.value !== _appliedQuality) {
    _appliedQuality = vid_quality.value;
    rApplyQualityPreset(_appliedQuality);
  }

  vidCheckPixelRatio();
  rSetParticleLimit(r_particlecap.value);
}

// For tests
export function rResetQuality(): void {
  _appliedQuality = -1;
}

/**
 * The frame's first screen view: fx's step (the front-end's call, until the
 * passes move there), then the legacy and the scripted particles drawn.
 * Exported for tests (scene_passes_test.ts).
 */
export function rDrawFirstViewParticles(): void {
  const cl = rBound.rFrame;
  if (cl === null || rState.scene === null) return;
  const pools = threeScene.tables.particles;
  fxStep(
    cl.time,
    cl.oldtime,
    cl.sv_gravity,
    pools,
    rBound.rWorld?.worldmodel ?? null,
    rState.rFrameCount,
    rOrigin,
    _skyroomFrame,
    _skyroomFrame === -1 ? null : _skyroomEye,
  );
  rDrawParticlesImpl(pools);
  rShowScriptParticles(rState.scene);
}
