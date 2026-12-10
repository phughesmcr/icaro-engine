// Origin: WinQuake/gl_rmain.c; WinQuake/glquake.h; WinQuake/r_sprite.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/r_alias.c; QuakeSpasm Quake/r_sprite.c; Ironwail Quake/gl_rmain.c; Ironwail Quake/r_alias.c; Quakespasm-Spiked Quake/gl_rmain.c
// Main GL renderer, and the GL definitions.
// gl_overbright_models: Ironwail Quake/r_alias.c (R_SetupAliasLighting)

import { URL_SAFE } from "../platform/trust.ts";
import * as THREE from "three";
import { Sys_FloatTime } from "../platform/sys.ts";
import { conPrintf } from "../core/common/common.ts";
import {
  getXRRig,
  isXRActive,
  vid,
  VID_CheckPixelRatio,
  vid_state,
  XR_GetControllerWorldPose,
  XR_GetHeadOrigin,
  XR_PolyBlend,
  XR_RenderHUD,
  XR_ResetHeadOrigin,
  XR_SCALE,
  XR_SetCamera,
} from "../platform/vid_state.ts";
import {
  GL_CreatePolyBlendMaterial,
  GL_CreateSpriteMaterial,
  GL_GetSceneFogNode,
  GL_SetSceneFog,
  GL_SetSkyFog,
} from "./gl_materials.ts";
import { R_PostprocessOwnsBlend, R_PostprocessWanted } from "./gl_gamma.ts";
import {
  R_PostprocessBeginView,
  R_PostprocessEndView,
} from "./gl_postprocess.ts";
import { r_softemu, r_softemu_metric } from "./gl_softemu.ts";
import {
  r_showbboxes,
  R_ShowBoundingBoxes,
  R_ShowTris,
  r_showtris,
} from "./gl_rdebug.ts";
import { VID_DynResInit } from "./vid_dynres.ts";
import { R_PartCapInit } from "./r_part_cap.ts";
import {
  Entity,
  r_nolerp_list,
  r_origin,
  r_refdef,
  vpn,
  vright,
  vup,
} from "../core/draw/render.ts";
import { cvarRegisterVariable, cvarSetValue } from "../core/console/cvar.ts";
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
} from "../core/common/mathlib.ts";
import {
  GL_BuildLightmaps as GL_BuildLightmaps_rsurf,
  R_CleanupWaterMeshes as R_CleanupWaterMeshes_rsurf,
  R_DrawWaterSurfaces as R_DrawWaterSurfaces_rsurf,
  R_DrawWorld as R_DrawWorld_impl,
  R_MarkLeaves as R_MarkLeaves_impl,
} from "./gl_rsurf.ts";
import { R_DrawBrushModel as R_DrawBrushModel_rsurf } from "./gl_brush.ts";
import { R_GetMirrorItems } from "./gl_mirrorchain.ts";
import { R_MirrorCleanup, R_MirrorGate, R_MirrorPass } from "./gl_rmirror.ts";
import {
  R_EntAlpha_Apply,
  R_EntAlpha_ApplyMesh,
  R_EntAlpha_IsClone,
} from "./gl_entalpha.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  PLANE_ANYZ,
  PLANE_X,
  PLANE_Y,
  PLANE_Z,
} from "../core/model/bspfile.ts";
import {
  ENTALPHA_ZERO,
  ENTSCALE_DECODE,
  MAX_DLIGHTS,
  MAX_VISEDICTS,
} from "../core/common/engine_defs.ts";
import {
  mod_alias,
  mod_brush,
  mod_sprite,
  mplane_t,
  SPR_FACING_UPRIGHT,
  SPR_ORIENTED,
  SPR_SINGLE,
  SPR_VP_PARALLEL,
  SPR_VP_PARALLEL_ORIENTED,
  SPR_VP_PARALLEL_UPRIGHT,
} from "../core/model/mod_types.ts";
import type {
  msprite_t,
  mspriteframe_t,
  mspritegroup_t,
} from "../core/model/mod_types.ts";
import type { RenderFog } from "../core/draw/render_port.ts";
import type {
  CvarDesc,
  RendererContextLike,
  vrect_t,
} from "../platform/vid_state.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type {
  FogScene,
  QuakeObject3D,
  QuakeTexture,
  RenderAliasHeader,
  RenderEntity,
} from "./glquake.ts";
import {
  frustum,
  modelorg,
  R_CullBox,
  R_CullBoxViews,
  R_SetupXRFrustum,
  SignbitsForPlane,
} from "./gl_frustum.ts";
import { Mod_PointInLeaf } from "../core/model/model.ts";
import { Mod_EnhancedAliasHeader } from "../core/model/mod_alias.ts";
import {
  lightcolor,
  lightspot,
  R_AnimateLight as R_AnimateLight_impl,
  R_DlightDistance,
  R_LightPoint,
  R_PushDlights,
  R_RenderDlights as R_RenderDlights_impl,
  R_SetDlightLimit,
} from "./gl_rlight.ts";
import { Sky_SkyRoomView, skyroom } from "./gl_sky.ts";
import { R_SetSkyMask, R_TakeSkySeen } from "./gl_skychain.ts";
import { _waterMeshesThisFrame } from "./gl_surf_state.ts";
import {
  alias_lerpdata,
  GL_DrawAliasShadow,
  R_DrawAliasModel as R_DrawAliasModel_mesh,
} from "./gl_mesh.ts";
import { r_avertexnormal_dots } from "./anorm_dots.ts";
import {
  R_ClearParticles,
  R_DrawParticles as R_DrawParticles_impl,
  R_InitParticles,
  r_particles,
  R_SetParticleLimit,
  R_SetParticleScene,
} from "./r_part.ts";
import { R_DrawScriptParticles } from "./r_part_script.ts";
import {
  r_part_beams,
  r_part_maxparticles,
  r_particledesc,
} from "../core/client/part_script.ts";
import { r_decal_noperpendicular } from "../core/client/part_decal.ts";
import {
  r_part_rain,
  r_part_rain_quantity,
} from "../core/client/part_surface.ts";
import {
  d_lightstylevalue,
  gl_affinemodels,
  gl_clear,
  gl_cull,
  gl_doubleeyes,
  gl_finish,
  gl_flashblend,
  gl_fullbrights,
  gl_keeptjunctions,
  gl_max_size,
  gl_nocolors,
  gl_overbright_models,
  gl_playermip,
  gl_polyblend,
  GL_RegisterCullMaterial,
  gl_reporttjunctions,
  gl_smoothmodels,
  gl_texsort,
  GL_UpdateCull,
  r_drawentities,
  r_drawviewmodel,
  r_drawworld,
  r_dynamic,
  r_fullbright,
  r_lightmap,
  r_mirroralpha,
  r_norefresh,
  r_novis,
  r_shadows,
  r_speeds,
  r_wateralpha,
  r_waterwarp,
} from "./glquake.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import { r_state } from "./r_state.ts";
export { GL_BuildLightmaps_rsurf as GL_BuildLightmaps };
export {
  gl_affinemodels,
  gl_clear,
  gl_cull,
  gl_doubleeyes,
  gl_flashblend,
  gl_keeptjunctions,
  gl_max_size,
  gl_nocolors,
  gl_playermip,
  gl_polyblend,
  gl_reporttjunctions,
  gl_smoothmodels,
  gl_texsort,
  r_drawentities,
  r_drawviewmodel,
  r_drawworld,
  r_dynamic,
  r_fullbright,
  r_lightmap,
  r_mirroralpha,
  r_norefresh,
  r_novis,
  r_shadows,
  r_speeds,
  r_wateralpha,
  r_waterwarp,
};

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

// plane types for fast side tests (canonical values in bspfile.ts)
export { PLANE_ANYZ, PLANE_X, PLANE_Y, PLANE_Z };

// max dlights; MAX_DLIGHTS and MAX_VISEDICTS are defined in engine_defs.ts
export { MAX_DLIGHTS, MAX_VISEDICTS };

// Globals from gl_rmain.c (the mutable ones, r_worldentity, r_viewleaf and the
// rest, are fields of r_state in r_state.ts). currententity is gone: the
// drawing functions take the entity, as in Ironwail

// frustum planes, modelorg and R_CullBox live in gl_frustum.ts, which
// gl_rsurf.ts and gl_rdebug.ts import without importing this module
export {
  frustum,
  modelorg,
  mplane_t,
  R_CullBox,
  R_CullBoxViews,
  R_SetupXRFrustum,
};

// d_lightstylevalue is owned by glquake.ts and re-exported here for importers
// of gl_rmain.ts; gl_rsurf.ts imports it from glquake.ts directly.
export { d_lightstylevalue };

// Cvars

// Most cvars are defined in glquake.ts and imported+re-exported above.
// They are registered in gl_rmisc.ts R_Init().

// R_SetFrustum

export function R_SetFrustum(): void {
  if (r_refdef.fov_x === 90) {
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
      -(90 - r_refdef.fov_x / 2),
    );
    // rotate VPN left by FOV_X/2 degrees
    rotatePointAroundVector(
      frustum[1].normal,
      vup,
      vpn,
      90 - r_refdef.fov_x / 2,
    );
    // rotate VPN up by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[2].normal,
      vright,
      vpn,
      90 - r_refdef.fov_y / 2,
    );
    // rotate VPN down by FOV_Y/2 degrees
    rotatePointAroundVector(
      frustum[3].normal,
      vright,
      vpn,
      -(90 - r_refdef.fov_y / 2),
    );
  }

  for (let i = 0; i < 4; i++) {
    frustum[i].type = PLANE_ANYZ;
    frustum[i].dist = dotProduct(r_origin, frustum[i].normal);
    frustum[i].signbits = SignbitsForPlane(frustum[i]);
  }
}

// R_SetupFrame

/**
 * Renderer.beginView (docs/design/engine-interfaces.md 2.3): the head of C's
 * R_SetupFrame that the client needs back before it draws. Returns 0 when
 * R_RenderView would draw nothing (r_norefresh, or no world yet), so
 * V_RenderView skips V_SetContentsColor and V_CalcBlend as R_SetupFrame did.
 * Otherwise sets r_origin and the view leaf and returns the leaf's contents,
 * which V_RenderView hands to V_SetContentsColor before V_CalcBlend.
 *
 * Behaviour change (§4.5): the view leaf and r_origin are set before
 * R_PushDlights, R_AnimateLight and the r_framecount increment rather than
 * after; none of those reads them.
 */
export function R_BeginView(vieworg: Vec3Read): number {
  if (r_norefresh.value) {
    return 0;
  }
  // r_worldentity is not null: R_Init creates it before any view
  if (
    !r_state.r_worldentity!.model ||
    (r_bound.r_world !== null && !r_bound.r_world.worldmodel)
  ) {
    return 0; // worldmodel not loaded yet
  }

  // Deviation (web-only): C's camera is r_refdef.vieworg. In an XR session
  // the camera is the head, which leans away from the body, so r_origin,
  // the view leaf (PVS) and the contents colour use the previous frame's
  // head position (the pose is only known inside render()).
  if (isXRActive()) {
    // A teleport or other jump of the view origin makes last frame's head
    // stale: fall back to the body for this frame.
    const dx = vieworg[0] - _xr_lastvieworg[0];
    const dy = vieworg[1] - _xr_lastvieworg[1];
    const dz = vieworg[2] - _xr_lastvieworg[2];
    vectorCopy(vieworg, _xr_lastvieworg);
    if (dx * dx + dy * dy + dz * dz > XR_ORIGIN_JUMP * XR_ORIGIN_JUMP) {
      XR_ResetHeadOrigin();
    }
  }

  if (isXRActive() === false || XR_GetHeadOrigin(r_origin) === false) {
    vectorCopy(vieworg, r_origin);
  }

  // current viewleaf
  r_state.r_oldviewleaf = r_state.r_viewleaf;
  if (r_bound.r_world !== null && r_bound.r_world.worldmodel) {
    r_state.r_viewleaf = Mod_PointInLeaf(r_origin, r_bound.r_world.worldmodel);
  }

  // R_SetupFrame passed 0 with no leaf, which V_SetContentsColor treats as
  // empty; CONTENTS_EMPTY keeps 0 free to mean "won't draw".
  return r_state.r_viewleaf ? r_state.r_viewleaf.contents : CONTENTS_EMPTY;
}

export function R_SetupFrame(): void {
  const cl = r_bound.r_frame;
  // don't allow cheats in multiplayer
  if (cl !== null && cl.maxclients > 1) {
    r_fullbright.value = 0;
    r_fullbright.string = "0";
  }

  R_AnimateLight();

  ++r_state.r_framecount;

  // build the transformation matrix for the given view angles; r_origin
  // and the view leaf were set by R_BeginView
  angleVectors(r_refdef.viewangles, vpn, vright, vup);

  r_state.r_cache_thrash = false;

  r_state.c_brush_polys = 0;
  r_state.c_alias_polys = 0;
}

// R_SetupGL
//
// Instead of raw GL matrix setup, we configure the Three.js camera
// to match Quake's projection and modelview matrices.

export function R_SetupGL(): void {
  const screenaspect = r_refdef.vrect.width / r_refdef.vrect.height;

  // set drawing parms: glEnable/glDisable(GL_CULL_FACE) from gl_cull
  GL_UpdateCull();

  // set up Three.js camera to match Quake's perspective
  if (r_state.camera == null) {
    r_state.camera = new THREE.PerspectiveCamera(
      r_refdef.fov_y,
      screenaspect,
      4, // zNear
      gl_farclip.value, // zFar
    );

    // Parent camera to XR rig (if available).
    // In non-XR: parent doesn't matter (matrixAutoUpdate = false).
    // In XR: Three.js composes rig.matrixWorld × camera.matrix (headset pose).
    XR_SetCamera(r_state.camera);
  } else {
    r_state.camera.fov = r_refdef.fov_y;
    r_state.camera.aspect = screenaspect;

    // In XR mode, scene is in meters (1/XR_SCALE). Three.js XR uses
    // camera.near/far for clipping, so convert to meters.
    if (isXRActive()) {
      r_state.camera.near = 4 / XR_SCALE;
      r_state.camera.far = gl_farclip.value / XR_SCALE;
    } else {
      r_state.camera.near = 4;
      r_state.camera.far = gl_farclip.value;
    }

    r_state.camera.updateProjectionMatrix();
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
  r_state.camera.position.set(
    r_refdef.vieworg[0],
    r_refdef.vieworg[1],
    r_refdef.vieworg[2],
  );

  // Build orientation using angleVectors to get forward/right/up
  // Deviation (web-only): in XR the headset supplies pitch, so the rig takes
  // only yaw (and roll) from the body. cl.viewangles pitch can be non-zero
  // (svc_setangle, V_DriftPitch toward idealpitch, the chase camera) and
  // would tilt the world around the player.
  if (isXRActive()) {
    _setupgl_angles[0] = 0;
    _setupgl_angles[1] = r_refdef.viewangles[1];
    _setupgl_angles[2] = r_refdef.viewangles[2];
    angleVectors(
      _setupgl_angles,
      _setupgl_forward,
      _setupgl_right,
      _setupgl_up,
    );
  } else {
    angleVectors(
      r_refdef.viewangles,
      _setupgl_forward,
      _setupgl_right,
      _setupgl_up,
    );
  }

  // Build a rotation matrix from the Quake basis vectors.
  // In Quake: forward = where camera looks, right = camera right, up = camera up.
  // Three.js camera looks down -Z, X=right, Y=up.
  // GLQuake culls with glCullFace(GL_FRONT) because its polygons wind the
  // other way; the port's meshes face the camera under Three's default
  // FrontSide. gl_cull 0 turns culling off (glDisable(GL_CULL_FACE)) by
  // switching registered materials to DoubleSide in GL_UpdateCull.
  const forward = _setupgl_forward, right = _setupgl_right, up = _setupgl_up;
  const m = _setupgl_matrix;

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
      rig.position.set(
        r_refdef.vieworg[0] * s,
        r_refdef.vieworg[1] * s,
        r_refdef.vieworg[2] * s,
      );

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
    r_state.camera.matrixWorldAutoUpdate = true;
  } else {
    // Non-XR mode: set camera matrixWorld directly (existing behavior).
    // matrixWorldAutoUpdate must be false so Three.js doesn't overwrite
    // our manually-set matrixWorld from the parent rig's transform.
    m.set(
      right[0],
      up[0],
      -forward[0],
      r_refdef.vieworg[0],
      right[1],
      up[1],
      -forward[1],
      r_refdef.vieworg[1],
      right[2],
      up[2],
      -forward[2],
      r_refdef.vieworg[2],
      0,
      0,
      0,
      1,
    );

    r_state.camera.matrixAutoUpdate = false;
    r_state.camera.matrixWorldAutoUpdate = false;
    r_state.camera.matrixWorld.copy(m);
    r_state.camera.matrixWorldInverse.copy(m).invert();
    r_state.camera.matrixWorld.decompose(
      r_state.camera.position,
      r_state.camera.quaternion,
      r_state.camera.scale,
    );
  }

  // The view rectangle uses virtual 2D coordinates with a top-left origin.
  // Recreate Quake's physical-pixel viewport, then convert back to the logical,
  // top-left coordinates Three.js expects before it reapplies the renderer
  // pixel ratio.
  if (isXRActive() === false && vid_state.renderer !== null) {
    vid_state.renderer.getDrawingBufferSize(_setupgl_drawingBufferSize);
    R_VrectToViewport(
      _setupgl_viewport,
      r_refdef.vrect,
      r_refdef.vrectScale,
      vid_state.vid_renderscale,
      _setupgl_drawingBufferSize.x,
      _setupgl_drawingBufferSize.y,
      vid_state.renderer.getPixelRatio(),
    );
    vid_state.renderer.setViewport(
      _setupgl_viewport[0],
      _setupgl_viewport[1],
      _setupgl_viewport[2],
      _setupgl_viewport[3],
    );
  }

  // Update viewport dimensions
  r_state.glx = 0;
  r_state.gly = 0;
  r_state.glwidth = vid.width;
  r_state.glheight = vid.height;
}

// R_Clear

// Scene background while XR is presenting (see R_RenderView)
const _xrBackground = new THREE.Color(0x000000);

export function R_Clear(): void {
  if (!vid_state.renderer) return;

  // In Three.js, clearing is handled by renderer.clear()
  // We configure the clear behavior based on cvars

  if (gl_clear.value) {
    vid_state.renderer.setClearColor(0x000000, 1);
    vid_state.renderer.clear(true, true, false);
  } else {
    vid_state.renderer.clear(false, true, false); // depth only
  }

  r_state.gldepthmin = 0;
  r_state.gldepthmax = 1;
}

// R_DrawEntitiesOnList

export function R_DrawEntitiesOnList(): void {
  if (!r_drawentities.value) {
    return;
  }

  const cl = r_bound.r_frame;
  if (cl === null) return;
  const cl_visedicts = cl.visedicts;
  const cl_numvisedicts = cl.numvisedicts;

  // first pass: draw alias and brush models
  for (let i = 0; i < cl_numvisedicts; i++) {
    const ent = cl_visedicts[i];

    if (!ent || !ent.model) {
      continue;
    }

    // Ironwail R_SortEntities: entities at ENTALPHA_ZERO are not drawn
    if (ent.alpha === ENTALPHA_ZERO) {
      continue;
    }

    switch (ent.model.type) {
      case mod_alias:
        R_DrawAliasModel(ent);
        break;

      case mod_brush:
        R_DrawBrushModel(ent);
        break;

      default:
        break;
    }
  }

  // second pass: draw sprites separately because of alpha blending
  for (let i = 0; i < cl_numvisedicts; i++) {
    const ent = cl_visedicts[i];

    if (!ent || !ent.model) {
      continue;
    }

    if (ent.alpha === ENTALPHA_ZERO) {
      continue;
    }

    switch (ent.model.type) {
      case mod_sprite:
        R_DrawSpriteModel(ent);
        break;
    }
  }
}

// R_DrawViewModel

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

export function R_DrawViewModel(): void {
  if (r_drawviewmodel.value === 0) {
    return;
  }

  if (r_drawentities.value === 0) {
    return;
  }

  // Decision 7: the client decides (V_RenderView: !chase_active, no
  // IT_INVISIBILITY, STAT_HEALTH > 0), as C reads cl.items and cl.stats here.
  if (r_bound.r_frame === null || r_bound.r_frame.drawviewmodel === false) {
    return;
  }

  const e = r_bound.r_frame.viewent; // Ironwail R_DrawViewModel: &cl.viewent
  if (e == null || e.model == null) {
    return;
  }

  // Ironwail r_alias.c R_DrawAliasModel: "if (entalpha == 0) return;"
  if (e.alpha === ENTALPHA_ZERO) {
    return;
  }

  // Draw normally — stays in main scene with all lights
  R_DrawAliasModel(e);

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
    if (mesh.parent !== r_state.scene && r_state.scene != null) {
      r_state.scene.add(mesh);
      _entityMeshesInScene.add(mesh);
    }

    if (XR_GetControllerWorldPose(_xrControllerWorldPos, _xrControllerQuat)) {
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
    if (mesh.parent !== r_state.scene && r_state.scene != null) {
      r_state.scene.add(mesh);
      mesh.scale.setScalar(1);
      _entityMeshesInScene.add(mesh);
    }

    // Non-XR: apply viewmodel depth compression (0..0.3 in TSL depthNode) so
    // the weapon renders on top of the world on both WebGPU and WebGL2 without
    // touching raw gl.depthRange().
    const baseMaterial = mesh.material;
    if (R_EntAlpha_IsClone(baseMaterial)) {
      // SU_WEAPONALPHA: gl_entalpha.ts's clone is already transparent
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
        clone = GL_RegisterCullMaterial(baseMaterial.clone());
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
}

// R_DrawAliasModel (stub -- full implementation requires gl_mesh.ts)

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

// Cached buffers for R_SetupGL (Golden Rule #4)
const _xr_lastvieworg = new Float32Array(3); // vieworg of the last XR frame
const XR_ORIGIN_JUMP = 128; // units moved in one frame that count as a teleport
const _setupgl_angles = new Float32Array(3); // XR: viewangles without pitch
const _setupgl_forward = new Float32Array(3);
const _setupgl_right = new Float32Array(3);
const _setupgl_up = new Float32Array(3);
const _setupgl_matrix = new THREE.Matrix4();
const _setupgl_drawingBufferSize = new THREE.Vector2();
const _setupgl_viewport = new Float64Array(4);
const _post_viewsize = new Int32Array(2);

/**
 * Web-only: the size in drawing-buffer pixels of the viewport R_SetupGL will
 * set, into _post_viewsize, for gl_postprocess.ts's view target. Three.js
 * floors the viewport's width and height times the pixel ratio.
 */
function R_ViewBufferSize(): void {
  // renderer is not null: R_RenderView checks it before calling this
  vid_state.renderer!.getDrawingBufferSize(_setupgl_drawingBufferSize);
  const pixelRatio = vid_state.renderer!.getPixelRatio();
  R_VrectToViewport(
    _setupgl_viewport,
    r_refdef.vrect,
    r_refdef.vrectScale,
    vid_state.vid_renderscale,
    _setupgl_drawingBufferSize.x,
    _setupgl_drawingBufferSize.y,
    pixelRatio,
  );
  _post_viewsize[0] = Math.floor(_setupgl_viewport[2] * pixelRatio);
  _post_viewsize[1] = Math.floor(_setupgl_viewport[3] * pixelRatio);
}

/**
 * Port-only helper for R_SetupGL's glViewport. Writes the Three.js viewport
 * (x, y, width, height in CSS pixels, top-left origin) for a view rectangle
 * in virtual 2D coordinates. vrectScale maps those to 2D overlay pixels;
 * renderScale (vid_renderscale, from ?scale=) is the WebGL buffer's size
 * relative to the overlay, so the result is the same at every render scale.
 */
export function R_VrectToViewport(
  out: Float64Array,
  vrect: vrect_t,
  vrectScale: number,
  renderScale: number,
  bufferWidth: number,
  bufferHeight: number,
  pixelRatio: number,
): Float64Array {
  const scale = vrectScale * renderScale;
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
export function R_AliasLightPoint(e: Entity): number {
  // r_world is not null: R_SetupAliasLighting checks it before calling this
  const cl = r_bound.r_world!;
  const shadow = r_shadows.value !== 0;
  const light = R_LightPoint(e.origin, cl, 0, shadow);
  if (light !== 0) return light;
  // model is not null: only entities with a model are drawn
  return R_LightPoint(e.origin, cl, e.model!.maxs[2] * 0.5, shadow);
}

// QuakeSpasm r_alias.c lightcolor ("replaces float shadelight for lit
// support"): the shade R_SetupAliasLighting leaves for gl_mesh.ts, r, g and b
// on shadelight's final scale. A double, as id's float shadelight is here.
export const shadecolor = new Float64Array(3);

// Lift every channel of shadecolor by what lifts the scalar from shadelight
// to `floor`: QuakeSpasm's `add / 3` on each channel, measured against id's
// scalar so a mono shade lands on `floor` exactly.
function R_ShadeColorFloor(shadelight: number, floor: number): void {
  shadecolor[0] = floor + (shadecolor[0] - shadelight);
  shadecolor[1] = floor + (shadecolor[1] - shadelight);
  shadecolor[2] = floor + (shadecolor[2] - shadelight);
}

// QuakeSpasm's minimum light: lifts the channels alike until they sum to floor
function R_ShadeSumFloor(floor: number): void {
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
 * the flame hack is skipped, and gl_mesh.ts doubles the shade after clamping
 * it to 1 (QuakeSpasm and Ironwail r_alias.c R_SetupAliasLighting and the
 * alias shader).
 */
export function R_SetupAliasLighting(
  e: Entity,
): readonly number[] | null {
  const cl = r_bound.r_frame;
  if (cl === null || r_bound.r_world === null || !e.origin) return null;
  const cl_dlights = cl.dlights;
  const cl_entities = r_bound.r_world.entities;

  let ambientlight, shadelight;
  ambientlight = shadelight = R_AliasLightPoint(e);
  shadecolor[0] = lightcolor[0];
  shadecolor[1] = lightcolor[1];
  shadecolor[2] = lightcolor[2];

  const overbright = gl_overbright_models.value !== 0;
  const gun = e === cl.viewent;
  const index = e._entityIndex;
  const player = cl_entities != null && index !== undefined && index >= 1 &&
    index <= cl.maxclients;

  // always give the gun some light (id's order: before the dlights)
  if (overbright === false && gun && ambientlight < 24) {
    R_ShadeColorFloor(shadelight, 24);
    ambientlight = shadelight = 24;
  }

  // add dynamic lights to ambient/shade (gl_rmain.c:482-497)
  if (cl_dlights !== null) {
    const time = cl.time; // a getter: one read, not one per light
    for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
      if (cl_dlights[lnum].die >= time) {
        vectorSubtract(e.origin, cl_dlights[lnum].origin, _dlightDist);
        const add = cl_dlights[lnum].radius - vectorLength(_dlightDist);

        if (add > 0) {
          ambientlight += add;
          shadelight += add;
          // QuakeSpasm R_SetupAliasLighting: lightcolor += add * color
          const color = cl_dlights[lnum].color;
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
    if (gun) R_ShadeSumFloor(72);
    if (player) R_ShadeSumFloor(24);
    // QuakeSpasm/Ironwail r_alias.c: clamp lighting so it doesn't overbright
    // as much (96). It takes the place of id's two clamps; gl_mesh.ts then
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
    R_ShadeColorFloor(shadelight, 8);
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
  return r_avertexnormal_dots[
    ((yaw * (SHADEDOT_QUANT / 360.0)) | 0) & (SHADEDOT_QUANT - 1)
  ];
}

function R_DrawAliasModel(e: RenderEntity): void {
  if (!e || !e.model) return;
  // the .mdl, or its MD5 replacement (r_enhancedmodels); C casts
  // Mod_Extradata to aliashdr_t *
  const paliashdr = e.model.cache ?
    Mod_EnhancedAliasHeader(e.model) as RenderAliasHeader | null :
    null;
  if (!paliashdr || (!paliashdr.posedata && !paliashdr.md5)) return;

  // get lighting information
  const shadedots = R_SetupAliasLighting(e);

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

  const mesh = R_DrawAliasModel_mesh(
    e,
    paliashdr,
    shadedots,
    shadecolor,
    _shadevector,
  );
  if (mesh != null) {
    R_EntAlpha_ApplyMesh(e, mesh); //johnfitz -- entity alpha (gl_entalpha.ts)
    mesh._quakeOwner = e;
    _entityMeshCacheOwners.add(e);
  }
  if (mesh && r_state.scene) {
    if (!_entityMeshesInScene.has(mesh)) {
      r_state.scene.add(mesh);
      _entityMeshesInScene.add(mesh);
    }

    _entityMeshesThisFrame.add(mesh);
  }

  // Draw shadow (Ported from WinQuake/gl_rmain.c:579-591)
  if (
    r_shadows.value !== 0 &&
    (r_bound.r_frame === null || e !== r_bound.r_frame.viewent) &&
    mesh != null && r_state.scene != null
  ) {
    const shadowMesh = GL_DrawAliasShadow(
      e,
      paliashdr,
      alias_lerpdata,
      lightspot,
      _shadevector,
    );
    if (shadowMesh != null) {
      shadowMesh._quakeOwner = e;
      _entityMeshCacheOwners.add(e);

      if (!_entityMeshesInScene.has(shadowMesh)) {
        r_state.scene.add(shadowMesh);
        _entityMeshesInScene.add(shadowMesh);
      }

      _entityMeshesThisFrame.add(shadowMesh);
    }
  }

  r_state.c_alias_polys++;
}

// R_DrawBrushModel (stub -- full implementation in gl_brush.ts)

function R_DrawBrushModel(e: RenderEntity): void {
  R_DrawBrushModel_rsurf(e);
  R_EntAlpha_Apply(e); //johnfitz -- entity alpha (gl_entalpha.ts)
}

// R_DrawSpriteModel
// Ported from: WinQuake/gl_rmain.c

/** Ported from: WinQuake/gl_rmain.c:144-188 */
function R_GetSpriteFrame(e: RenderEntity): mspriteframe_t {
  // model is not null: R_DrawSpriteModel checks it; C reads cache.data as
  // msprite_t *
  const psprite = e.model!.cache.data as msprite_t;
  let frame = e.frame;

  if (frame >= psprite.numframes || frame < 0) {
    conPrintf("R_DrawSprite: no such frame " + frame + "\n");
    frame = 0;
  }

  if (psprite.frames[frame].type === SPR_SINGLE) {
    // C: frameptr is an mspriteframe_t * for a single frame
    return psprite.frames[frame].frameptr as mspriteframe_t;
  } else {
    // C casts frameptr to mspritegroup_t *
    const pspritegroup = psprite.frames[frame].frameptr as mspritegroup_t;
    // intervals is not null: Mod_LoadSpriteGroup fills it
    const pintervals = pspritegroup.intervals!;
    const numframes = pspritegroup.numframes;
    const fullinterval = pintervals[numframes - 1];

    const time = (r_bound.r_frame !== null ? r_bound.r_frame.time : 0) +
      e.syncbase;

    // when loading in Mod_LoadSpriteGroup, we guaranteed all interval values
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
// Scratch axes for R_SpriteAxes
const _sprite_v_forward = new Float32Array(3);
const _sprite_v_right = new Float32Array(3);
const _sprite_v_up = new Float32Array(3);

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
 * rather than a Sys_Error.
 */
export function R_SpriteAxes(
  type: number,
  e: Entity,
  up: Float32Array,
  right: Float32Array,
): boolean {
  switch (type) {
    case SPR_FACING_UPRIGHT: {
      // vup straight up in worldspace, vright perpendicular to the
      // line from the viewer to the sprite
      const tvec = _sprite_v_forward;
      vectorSubtract(e.origin, r_origin, tvec);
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
      angleVectors(e.angles, _sprite_v_forward, right, up);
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

export function R_SpriteMaterial(
  texture: QuakeTexture,
  decal: boolean,
): MeshBasicNodeMaterial {
  const cache = decal ? _spriteDecalMaterialCache : _spriteMaterialCache;
  let material = cache.get(texture);
  if (material === undefined) {
    material = GL_CreateSpriteMaterial(texture, decal === true);
    cache.set(texture, material);
  }

  return material;
}

function R_DrawSpriteModel(e: RenderEntity): void {
  if (e == null || e.model == null) return;
  // C reads cache.data as msprite_t *
  const psprite = e.model.cache ? e.model.cache.data as msprite_t | null : null;
  if (
    psprite == null || psprite.frames == null || psprite.frames.length === 0
  ) return;

  const frame = R_GetSpriteFrame(e);
  if (frame == null) return;

  // gl_texturenum is 0 until Mod_LoadSpriteFrame loads it; the cast drops the 0
  const texture = frame.gl_texturenum as QuakeTexture | null;
  if (texture == null) return;

  if (R_SpriteAxes(psprite.type, e, _sprite_v_up, _sprite_v_right) === false) {
    return;
  }

  const material = R_SpriteMaterial(texture, psprite.type === SPR_ORIENTED);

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

  const ux = _sprite_v_up[0], uy = _sprite_v_up[1], uz = _sprite_v_up[2];
  const rx = _sprite_v_right[0],
    ry = _sprite_v_right[1],
    rz = _sprite_v_right[2];
  // QuakeSpasm r_sprite.c: the frame's edges times ENTSCALE_DECODE(e->scale)
  const scale = ENTSCALE_DECODE(e.scale);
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

  if (r_state.scene) {
    if (!_entityMeshesInScene.has(mesh)) {
      r_state.scene.add(mesh);
      _entityMeshesInScene.add(mesh);
    }

    _entityMeshesThisFrame.add(mesh);
  }
}

// R_PolyBlend
//
// Draws a full-screen color blend for damage flashes, powerups, etc.
// In Three.js, we use a screen-space overlay.
//
// In WebXR a 2D overlay can't cover both eyes, so the blend goes to
// XR_PolyBlend, which draws it head-locked with GLQuake's quad (see there)
// when R_RenderView calls XR_RenderHUD.

let polyBlendMesh:
  | THREE.Mesh<THREE.PlaneGeometry, MeshBasicNodeMaterial>
  | null = null;
let polyBlendScene: THREE.Scene | null = null;
let polyBlendCamera: THREE.OrthographicCamera | null = null;

export function R_PolyBlend(): void {
  if (gl_polyblend.value === 0) {
    return;
  }

  // r_softemu: gl_gamma.ts blends the palette instead (Ironwail
  // R_WarpScaleView's "&& !softemu")
  if (R_PostprocessOwnsBlend()) {
    return;
  }

  if (r_bound.r_frame === null) {
    return;
  }
  const v_blend = r_bound.r_frame.v_blend;
  if (v_blend[3] === 0) {
    return;
  }

  if (isXRActive()) {
    XR_PolyBlend(v_blend);
    return;
  }

  if (vid_state.renderer == null) {
    return;
  }

  // create overlay geometry on first use
  if (polyBlendScene == null) {
    polyBlendScene = new THREE.Scene();
    polyBlendCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const geometry = new THREE.PlaneGeometry(2, 2);
    // toneMapped: false draws R_PolyBlend's glColor4fv( v_blend ) as is, as
    // GLQuake does. (The gamma cvar is gl_gamma.ts's pass, which runs after.)
    const material = GL_CreatePolyBlendMaterial();
    polyBlendMesh = new THREE.Mesh(geometry, material);
    polyBlendScene.add(polyBlendMesh);
  }

  // update blend color (values are sRGB from Quake's palette, tell Three.js to convert)
  // polyBlendMesh is not null: created with polyBlendScene above
  polyBlendMesh!.material.color.setRGB(
    v_blend[0],
    v_blend[1],
    v_blend[2],
    THREE.SRGBColorSpace,
  );
  polyBlendMesh!.material.opacity = v_blend[3];

  vid_state.renderer.render(polyBlendScene, polyBlendCamera);
}

// R_SetupFog
//
// Ironwail Fog_SetupFrame, step 3: applies the frame's resolved fog
// (gl_fog.ts Fog_FillFrame fills it client-side).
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
// GL_SetSkyFog in display space (gl_materials.ts), matching Ironwail's
// r_skyfog.
let _threeFog: THREE.FogExp2 | null = null;

export function R_SetupFog(scene: FogScene | null, fog: RenderFog): void {
  const density = fog.density;
  const c = fog.color;

  GL_SetSkyFog(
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
  GL_SetSceneFog(c[0], c[1], c[2], _threeFog.density);
  if (scene.fog !== _threeFog) {
    scene.fog = _threeFog;
    scene.fogNode = GL_GetSceneFogNode();
  }
}

// R_RenderScene
//
// r_refdef must be set before the first call. A skyroom's view draws no
// dynamic light coronas and no particles: both move or change once a frame.

function R_RenderScene(inSkyRoom = false): void {
  // Begin new frame: clear the "this frame" set
  _entityMeshesThisFrame.clear();

  // Dynamic lights are managed by R_RenderDlights - it updates intensity
  // each frame and removes expired lights from scene

  R_SetupFrame();

  R_SetFrustum();

  R_SetupGL();

  R_SetupXRFrustum(); // WebXR: cull with the headset's eyes, not frustum[]

  if (r_bound.r_frame !== null) {
    R_SetupFog(r_state.scene, r_bound.r_frame.fog); // johnfitz (Ironwail R_SetupView)
  }

  R_MarkLeaves(); // done here so we know if we're in water

  R_DrawWorld(); // adds static entities to the list

  R_DrawEntitiesOnList();

  // Remove entity meshes that were in the scene last frame but not this frame
  for (const mesh of _entityMeshesInScene) {
    if (!_entityMeshesThisFrame.has(mesh)) {
      if (r_state.scene) r_state.scene.remove(mesh);
      _entityMeshesInScene.delete(mesh);
    }
  }

  if (inSkyRoom) return;

  R_RenderDlights();

  R_DrawParticles();
}

// The last view saw sky from outside a solid leaf, so this one draws the
// skyroom behind it (a frame late, as Quakespasm-Spiked)
let _skyroomVisible = false;
const _skyroomSavedVieworg = new Float32Array(3);
const _skyroomSavedViewangles = new Float32Array(3);
const _skyroomSavedOrigin = new Float32Array(3);

/**
 * Draws the world from the skyroom's camera, then restores the view. Returns
 * the scene the view's sky surfaces mask it with, or null for no skyroom (and
 * none in WebXR).
 *
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
function R_RenderSkyRoom(): THREE.Scene | null {
  const renderer = vid_state.renderer;
  const cl = r_bound.r_frame;
  const worldmodel = r_bound.r_world?.worldmodel ?? null;
  if (
    !skyroom.enabled || !_skyroomVisible || isXRActive() ||
    renderer === null || cl === null || worldmodel === null
  ) {
    return null;
  }

  vectorCopy(r_refdef.vieworg, _skyroomSavedVieworg);
  vectorCopy(r_refdef.viewangles, _skyroomSavedViewangles);
  vectorCopy(r_origin, _skyroomSavedOrigin);
  const viewleaf = r_state.r_viewleaf;
  const numvisedicts = cl.numvisedicts;

  Sky_SkyRoomView(r_refdef.vieworg, r_refdef.viewangles, cl.time);
  vectorCopy(r_refdef.vieworg, r_origin);
  r_state.r_viewleaf = Mod_PointInLeaf(r_origin, worldmodel);
  r_state.r_oldviewleaf = null; // mark its leaves

  R_RenderScene(true);
  R_DrawWaterSurfaces();
  // R_RenderScene made both
  r_state.scene!.background = null;
  renderer.render(r_state.scene!, r_state.camera!);
  renderer.clear(false, true, false); // depth only: the view goes over it

  vectorCopy(_skyroomSavedVieworg, r_refdef.vieworg);
  vectorCopy(_skyroomSavedViewangles, r_refdef.viewangles);
  vectorCopy(_skyroomSavedOrigin, r_origin);
  r_state.r_viewleaf = viewleaf;
  r_state.r_oldviewleaf = null; // and the view's again
  r_state.mirror = false;
  // the room's water and sky meshes stay out of the view
  _waterMeshesThisFrame.clear();
  R_CleanupWaterMeshes_rsurf();
  // static entities are added by each world walk
  cl.numvisedicts = numvisedicts;
  // each view is a frame to the dynamic lights' marks
  R_PushDlights(cl, r_bound.r_world);

  return R_SetSkyMask(true);
}

// R_RenderView
//
// r_refdef must be set before the first call

export function R_RenderView(): void {
  let time1, time2;

  if (r_norefresh.value) {
    return;
  }

  // r_worldentity is not null: R_Init creates it before any view
  if (
    !r_state.r_worldentity!.model ||
    (r_bound.r_world !== null && !r_bound.r_world.worldmodel)
  ) {
    return; // worldmodel not loaded yet
  }

  if (r_speeds.value) {
    time1 = Sys_FloatTime();
    r_state.c_brush_polys = 0;
    r_state.c_alias_polys = 0;
  }

  r_state.mirror = false;

  // glFinish blocks until the GPU is done when on a WebGL backend.
  if (gl_finish.value && vid_state.renderer !== null) {
    const gl = typeof vid_state.renderer.getContext === "function" ?
      vid_state.renderer.getContext() as RendererContextLike | null :
      null;
    if (gl !== null && typeof gl.finish === "function") {
      gl.finish();
    }
  }

  // Web-only: with a full-screen pass to run, draw the view off-screen
  // (gl_postprocess.ts); R_GammaCorrect draws it to the canvas
  if (vid_state.renderer !== null && R_PostprocessWanted()) {
    R_ViewBufferSize();
    R_PostprocessBeginView(
      vid_state.renderer,
      true,
      _post_viewsize[0],
      _post_viewsize[1],
    );
  } else {
    R_PostprocessBeginView(vid_state.renderer, false, 0, 0);
  }

  R_Clear();

  const skyMask = R_RenderSkyRoom();

  // render normal view
  R_TakeSkySeen();
  R_RenderScene();
  R_SetSkyMask(false);
  _skyroomVisible = R_TakeSkySeen() &&
    r_state.r_viewleaf?.contents !== CONTENTS_SOLID;
  R_DrawViewModel();
  R_DrawWaterSurfaces();

  // render mirror view
  R_Mirror();

  // Present the frame via Three.js
  if (vid_state.renderer && r_state.scene && r_state.camera) {
    // GL_BeginRendering and R_Clear have already cleared the canvas, so
    // the scene has no background, which would make render() clear it a
    // third time. In XR those clears don't reach the headset's eye
    // buffers, so the background does that.
    r_state.scene.background = isXRActive() ? _xrBackground : null;
    if (skyMask !== null) {
      vid_state.renderer.render(skyMask, r_state.camera);
    }
    vid_state.renderer.render(r_state.scene, r_state.camera);

    // johnfitz debug views (Ironwail R_RenderScene); not drawn in WebXR
    if (isXRActive() === false) {
      R_ShowTris(r_state.scene, r_state.camera);
      R_ShowBoundingBoxes(r_state.camera);
    }
  }

  R_MirrorCleanup();
  r_state.mirror = false;

  // Draw screen blend overlay AFTER main scene (damage flash, powerups, underwater tint).
  // In XR this only hands v_blend to XR_RenderHUD, which draws it.
  R_PolyBlend();

  R_PostprocessEndView(vid_state.renderer);

  if (isXRActive() && r_state.camera) {
    // The blend, then the 2D overlay quad, on top of the world and particles
    XR_RenderHUD(r_state.camera);
  }

  // Clean up water meshes AFTER rendering (they need to exist during render)
  R_CleanupWaterMeshes_rsurf();

  if (r_speeds.value) {
    time2 = Sys_FloatTime();
    conPrintf(
      (((time2 - time1!) * 1000) | 0) + " ms  " + r_state.c_brush_polys +
        " wpoly " +
        r_state.c_alias_polys + " epoly",
    );
  }
}

// R_Mirror
//
// The mirror texture is window02_1. It is used in start and e1m5
// (shareware) and e4m3 (registered). GLQuake reflects it only when r_mirroralpha is not 1
// (gl_rsurf.c DrawTextureChains), and r_mirroralpha defaults to 1, so with
// the default nothing here runs: DrawTextureChains never calls R_MirrorChain,
// `mirror` stays false and this returns at the first test.
//
// Otherwise the scene is rendered again from the reflected viewpoint into a
// render target and the mirror surface is redrawn mixing that image with its
// texture at r_mirroralpha (see gl_rmirror.ts). Not done under WebXR.

function R_Mirror() {
  if (r_state.mirror === false) {
    return;
  }

  if (
    vid_state.renderer == null || r_state.scene == null ||
    r_state.camera == null
  ) {
    return;
  }

  if (R_MirrorGate(r_mirroralpha.value, isXRActive()) === false) {
    return;
  }

  const cl = r_bound.r_frame;
  const cl_entities = r_bound.r_world !== null ?
    r_bound.r_world.entities :
    null;
  const alpha = Math.max(0, r_mirroralpha.value);
  _mirrorHide[0] = cl && cl.viewent ? cl.viewent._aliasMesh : null;

  // gl_rmain.c: the player is added to the entity list for the reflected
  // view (cl_visedicts[cl_numvisedicts++] = &cl_entities[cl.viewentity]).
  // Here its mesh joins the scene for the reflection pass only, unless the
  // chase camera has already drawn it this frame. It is drawn at the view
  // entity's origin, the server's (CL_LinkPlayers): with client prediction
  // the reflection trails the predicted camera by about one round trip.
  const ent: RenderEntity | null = cl != null && cl_entities != null ?
    cl_entities[cl.viewentity] :
    null;
  let playerMesh = null;
  let shadowMesh = null;
  if (
    r_drawentities.value && ent != null && ent.model != null &&
    ent.model.type === mod_alias &&
    (ent._aliasMesh == null ||
      _entityMeshesThisFrame.has(ent._aliasMesh) === false)
  ) {
    R_DrawAliasModel(ent);
    playerMesh = ent._aliasMesh;
    shadowMesh = ent._aliasShadowMesh;
  }

  R_MirrorPass(
    vid_state.renderer,
    r_state.scene,
    r_state.camera,
    r_state.mirror_plane,
    R_GetMirrorItems(),
    alpha,
    _mirrorHide,
  );

  _mirrorHide[0] = null;
  _R_MirrorRemovePlayerMesh(playerMesh);
  _R_MirrorRemovePlayerMesh(shadowMesh);
}

const _mirrorHide: (THREE.Object3D | null | undefined)[] = [null];

// Take a mesh R_Mirror drew for the reflection out of the main view.
function _R_MirrorRemovePlayerMesh(mesh: THREE.Mesh | null | undefined): void {
  if (mesh == null || _entityMeshesThisFrame.has(mesh) === false) {
    return;
  }

  if (mesh.parent !== null) mesh.parent.remove(mesh);
  _entityMeshesInScene.delete(mesh);
  _entityMeshesThisFrame.delete(mesh);
}

// R_Init
//
// Called at startup to initialize the renderer

export function R_Init(): void {
  conPrintf("R_Init\n");

  // Initialize r_worldentity here (deferred from module scope to avoid circular dep crash)
  r_state.r_worldentity = new Entity();

  // johnfitz -- lerping; QS registers r_lerpmodels and r_lerpmove here too,
  // but CL_Init registers them: the client's relink reads them, and a host
  // with no renderer (headless) still runs it (docs/design/engine-interfaces.md 2.5)
  cvarRegisterVariable(r_nolerp_list);
  // QuakeSpasm and Ironwail register this in gl_rmisc.c R_Init
  cvarRegisterVariable(gl_farclip);
  cvarRegisterVariable(vid_quality);
  cvarRegisterVariable(r_particlecap);
  cvarRegisterVariable(r_particles); // QuakeSpasm registers it in R_InitParticles
  cvarRegisterVariable(r_particledesc);
  cvarRegisterVariable(r_part_beams);
  cvarRegisterVariable(r_part_maxparticles);
  cvarRegisterVariable(r_decal_noperpendicular);
  cvarRegisterVariable(r_part_rain);
  cvarRegisterVariable(r_part_rain_quantity);
  cvarRegisterVariable(gl_dlightcap);
  cvarRegisterVariable(r_showtris); // Ironwail registers these in R_Init
  cvarRegisterVariable(r_showbboxes);
  cvarRegisterVariable(r_softemu); // Ironwail registers these in TexMgr_Init
  cvarRegisterVariable(r_softemu_metric);
  VID_DynResInit(); // web-only: vid_dynres; Ironwail's r_scale
  R_PartCapInit(); // web-only: r_part_adaptive

  // create the Three.js scene
  r_state.scene = new THREE.Scene();

  // initialize light style values to default
  for (let i = 0; i < 256; i++) {
    d_lightstylevalue[i] = 264; // 'm' is normal light (char 109, 109-'a' = 12, 12*22 = 264)
  }

  R_InitParticles();
  R_SetParticleScene(r_state.scene);

  conPrintf("R_Init: Three.js renderer ready\n");
}

// R_NewMap
//
// Called when a new map is loaded

export function R_NewMap(): void {
  XR_ResetHeadOrigin(); // web-only: the old map's head position is meaningless

  // clear old data
  r_state.r_viewleaf = null;
  r_state.r_oldviewleaf = null;
  const resetWorldEntity = new Entity();
  if (r_state.r_worldentity == null) {
    r_state.r_worldentity = resetWorldEntity;
  } else {
    // WinQuake memsets one static entity, so preserve its published identity.
    for (const key of Object.keys(r_state.r_worldentity)) {
      delete (r_state.r_worldentity as unknown as Record<string, unknown>)[key];
    }
    Object.assign(r_state.r_worldentity, resetWorldEntity);
  }
  const cl = r_bound.r_world;
  const cl_entities = cl !== null ? cl.entities : null;
  const cl_static_entities = cl !== null ? cl.static_entities : null;
  const cl_temp_entities = cl !== null ? cl.temp_entities : null;
  r_state.r_worldentity.model = cl !== null ? cl.worldmodel : null;

  // reset framecount
  r_state.r_framecount = 1;
  r_state.r_visframecount = 0;

  R_ClearParticles();

  // Clean up all cached entity resources from the previous map. Static
  // entities keep their JS identity across CL_ClearState, so invalidate the
  // owner-side caches as well as the scene tracking sets.
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  for (const owner of _entityMeshCacheOwners) {
    _clearEntityMeshCache(owner, geometries, materials);
  }
  _entityMeshCacheOwners.clear();

  if (cl_entities != null) {
    for (let i = 0; i < cl_entities.length; i++) {
      _clearEntityMeshCache(cl_entities[i], geometries, materials);
    }
  }
  if (cl_static_entities != null) {
    for (let i = 0; i < cl_static_entities.length; i++) {
      _clearEntityMeshCache(cl_static_entities[i], geometries, materials);
    }
  }
  if (cl_temp_entities != null) {
    for (let i = 0; i < cl_temp_entities.length; i++) {
      _clearEntityMeshCache(cl_temp_entities[i], geometries, materials);
    }
  }
  if (r_bound.r_frame !== null) {
    _clearEntityMeshCache(r_bound.r_frame.viewent, geometries, materials);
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
  GL_BuildLightmaps_rsurf();
}

// Stub functions for external dependencies
// These will be connected to real implementations later

function R_AnimateLight() {
  if (r_bound.r_frame !== null) {
    R_AnimateLight_impl(r_bound.r_frame, r_bound.r_frame.lightstyles);
  }
}

// Mod_PointInLeaf: imported from model.ts

function R_MarkLeaves() {
  R_MarkLeaves_impl();
}

function R_DrawWorld() {
  R_DrawWorld_impl();
}

function R_DrawWaterSurfaces() {
  R_DrawWaterSurfaces_rsurf();
}

function R_RenderDlights() {
  if (r_bound.r_frame !== null) {
    R_SetDlightLimit(R_DlightCap());
    R_RenderDlights_impl(r_bound.r_frame, r_state.scene);
  }
}

export function R_CountRenderedDlights(): number {
  const cl = r_bound.r_frame;
  if (gl_flashblend.value === 0 || cl === null) {
    return 0;
  }
  const cl_dlights = cl.dlights;

  const time = cl.time; // a getter: one read, not one per light
  let count = 0;
  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const l = cl_dlights[i];
    if (
      l != null && l.die >= time && l.radius > 0 && R_DlightDistance(l) > 0
    ) {
      count++;
    }
  }

  return Math.min(count, R_DlightCap());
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

export function R_DlightCap(): number {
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

export function R_ApplyQualityPreset(preset: number): void {
  const row = VID_QUALITY_PRESETS[preset];
  if (row === undefined) return;
  cvarSetValue("vid_dprcap", row[0]);
  cvarSetValue("host_maxfps", row[1]);
  cvarSetValue("gl_dlightcap", row[2]);
  cvarSetValue("r_particlecap", row[3]);
  cvarSetValue("gl_texture_anisotropy", row[4]);
}

// Once a frame (Host_Frame calls it, so it also runs on the title screen): applies a changed vid_quality, and the live cvars it drives
// (the DPR cap, the particle limit). The anisotropy change is picked up by
// GL_CheckAnisotropy, and host_maxfps by the frame filter.
export function R_CheckQuality(): void {
  if (_appliedQuality === -1) {
    _appliedQuality = vid_quality.value;
  } else if (vid_quality.value !== _appliedQuality) {
    _appliedQuality = vid_quality.value;
    R_ApplyQualityPreset(_appliedQuality);
  }

  VID_CheckPixelRatio();
  R_SetParticleLimit(r_particlecap.value);
}

// For tests
export function R_ResetQuality(): void {
  _appliedQuality = -1;
}

function R_DrawParticles() {
  R_DrawParticles_impl();
  R_DrawScriptParticles(r_state.scene);
}
