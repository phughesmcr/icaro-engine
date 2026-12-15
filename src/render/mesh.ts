// Origin: WinQuake/gl_rmain.c; QuakeSpasm Quake/r_alias.c; Ironwail Quake/r_alias.c; Ironwail Quake/gl_shaders.h
// Triangle model functions (alias models).
// gl_overbright_models: Ironwail Quake/gl_shaders.h (the alias shaders)

import * as THREE from "three";
import type { AliasPoseTemplate } from "./model/md5_mesh.ts";
import type {
  QuakeObject3D,
  QuakeTexture,
  RenderAliasHeader,
  RenderEntity,
} from "./definitions.ts";
import { MF_HOLEY, POSEVERT_MISSING } from "../sim/model/types.ts";
import { entScaleDecode } from "../sim/limits.ts";
import { rCustomSkinTexture } from "./csqc_skin.ts";
import { rGetPlayerSkin } from "./player_skin.ts";
import { glDrawMD5Frame } from "./model/md5_mesh.ts";
import { glSkelDynamicTexture, glSkelTemplate } from "./skeleton_draw.ts";
import {
  gl_doubleeyes,
  gl_nocolors,
  gl_overbright_models,
  glRegisterCullMaterial,
} from "./definitions.ts";
import {
  AliasMaterial,
  glCreateAliasMaterial,
  glCreateShadowMaterial,
} from "./materials.ts";
import { rAvertexNormals } from "./normal_dots.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  rRefdef,
  vpn,
  vright,
  vup,
} from "./frontend/refdef.ts";
import { rBound } from "./bound.ts";
import { rTexture } from "./texture_handles.ts";
import { rMesh } from "./mesh_handles.ts";
import { DrawCache, drawCache } from "./draw_cache.ts";
import {
  INSTANCE_GUN,
  type InstanceTable,
} from "../platform/ports/scene_port.ts";
// glDrawAliasFrame
//
// Build a Three.js BufferGeometry from a single pose of an alias model.
// Uses the command list to reconstruct triangle strips/fans into indexed triangles.
//
// Caches geometry template (positions, UVs, indices, normals, lightnormalindices)
// per (paliashdr, posenum) to avoid recomputation every frame. Vertex colors
// are updated in place from a pre-allocated buffer.

// Shared buffers for int-to-float bit casting
const _castIntBuf = new Int32Array(1);
const _castFloatView = new Float32Array(_castIntBuf.buffer);

/** @see QuakeSpasm Quake/r_alias.c GL_DrawAliasFrame */
export function glDrawAliasFrame(
  paliashdr: RenderAliasHeader,
  posenum: number,
): AliasPoseTemplate | null {
  // an MD5 replacement (r_enhancedmodels) makes its templates by skinning
  if (paliashdr.md5 != null) {
    return glDrawMD5Frame(paliashdr, posenum);
  }

  // Check geometry template cache: the mesh createAliasMesh gave the header
  const mesh = rMesh(paliashdr.mesh);
  if (mesh === null || mesh.mdl === null) return null;
  const mdl = mesh.mdl;
  // rDrawAliasModel and glDrawAliasShadow checked posedata or md5
  const verts = mdl.poses[posenum];
  if (verts === undefined) return null;

  let cached = mesh.poses.get(posenum);

  if (cached === undefined) {
    // Build geometry template for this pose (done once, cached), in the
    // command list's vertex order (frontend/alias_mesh.ts)
    const vertexCount = mdl.numVerts;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const lightnormalindices: number[] = new Array(vertexCount);
    const scale = mdl.scale;
    const origin = mdl.scaleOrigin;

    for (let j = 0; j < vertexCount; j++) {
      const vo = j * 4;
      const o = j * 3;
      if (vo + 3 < verts.length && verts[vo + 3] !== POSEVERT_MISSING) {
        positions[o] = verts[vo] * scale[0] + origin[0];
        positions[o + 1] = verts[vo + 1] * scale[1] + origin[1];
        positions[o + 2] = verts[vo + 2] * scale[2] + origin[2];
        lightnormalindices[j] = verts[vo + 3];

        // Look up pre-baked normal from MDL file's normal table
        const n = rAvertexNormals[verts[vo + 3]] ?? rAvertexNormals[0];
        normals[o] = n[0];
        normals[o + 1] = n[1];
        normals[o + 2] = n[2];
      } else {
        // positions stay 0, 0, 0
        lightnormalindices[j] = 0;
        normals[o + 2] = 1; // Default normal
      }
    }

    // Per pose: positions and normals (no color — color is per-entity). The
    // triangle list and uvs are the model's, shared by every pose: a new
    // attribute would be a new GL buffer on every pose change.
    cached = {
      posAttr: new THREE.BufferAttribute(positions, 3),
      normalAttr: new THREE.BufferAttribute(normals, 3),
      uvAttr: mesh.uvAttr!,
      indexAttr: mesh.indexAttr!,
      lightnormalindices,
      vertexCount,
    };
    mesh.poses.set(posenum, cached);
  }

  return cached;
}

// MF_HOLEY skins: Ironwail's alias shader discards texels with alpha
// below 0.666 (QuakeSpasm: glAlphaFunc GL_GREATER 0.666)
const HOLEY_ALPHATEST = 0.666;

function _skinAlphaTest(entity: RenderEntity | null): number {
  return entity !== null && entity.model !== null &&
      (entity.model.flags & MF_HOLEY) !== 0 ?
    HOLEY_ALPHATEST :
    0;
}

// A skin's fullbright mask, or null.
function _skinFullbright(texture: QuakeTexture | null): QuakeTexture | null {
  if (texture === null || texture._fullbright === undefined) {
    return null;
  }
  return texture._fullbright;
}

// The skin texture for an entity's skinnum and animation frame. Unloaded
// gl_texturenum slots hold -1 where the C's hold 0 (a valid handle here):
// an unloaded frame falls back to the skin's first, as the C's falsy test.
function rGetAliasSkinTexture(
  paliashdr: RenderAliasHeader,
  entity: RenderEntity | null,
  anim: number,
): QuakeTexture | null {
  if (!paliashdr.glTextureNum) return null;
  const skinnum = entity && entity.skinnum ? entity.skinnum : 0;
  const skinGroup = paliashdr.glTextureNum[skinnum] ||
    paliashdr.glTextureNum[0];
  if (!skinGroup) return null;
  return rTexture(skinGroup[anim]) ?? rTexture(skinGroup[0]);
}

/**
 * Get or create a cached material for the given alias model skin.
 * Materials are cached per (paliashdr, skin texture, hasLighting) to avoid
 * per-frame material creation and shader compilation.
 */
export function rGetAliasMaterial(
  paliashdr: RenderAliasHeader,
  entity: RenderEntity,
  hasLighting: boolean,
  playerSkinTexture: QuakeTexture | null,
  cache: DrawCache,
): AliasMaterial {
  // Player skin textures are per-entity, not cached on the model
  if (playerSkinTexture != null) {
    // Cache the player material in the entity's record to avoid per-frame
    // creation
    let playerMaterial = cache.playerMaterial;
    if (
      playerMaterial == null ||
      cache.playerSkinTexture !== playerSkinTexture ||
      playerMaterial.skinned !== (paliashdr.md5 != null)
    ) {
      if (playerMaterial != null) {
        playerMaterial.dispose();
      }

      playerMaterial = cache.playerMaterial = glRegisterCullMaterial(
        glCreateAliasMaterial({
          map: playerSkinTexture,
          // a custom skin's image brings its own (no) fullbright layer
          fullbrightMap: playerSkinTexture._fullbright ?? _skinFullbright(
            rGetAliasSkinTexture(paliashdr, entity, 0),
          ),
          hasLighting,
          skinned: paliashdr.md5 != null,
        }),
      );
      // MF_HOLEY isn't applied here: rTranslatePlayerSkin (player_skin.ts)
      // builds the translated skin fully opaque
      cache.playerSkinTexture = playerSkinTexture;
    }

    return playerMaterial;
  }

  if (!paliashdr._materialCache) paliashdr._materialCache = new Map();

  // Animated skins cycle through frames 0-3 every 0.1 seconds
  // Original: anim = (int)(cl.time*10) & 3
  const cl = rBound.rFrame;
  const anim = cl && cl.time ? (Math.floor(cl.time * 10) & 3) : 0;

  // Cache by the skin texture, not by anim: modLoadAllSkins fills all
  // four glTextureNum slots of a single-frame skin with one texture, so
  // keying by anim built four identical materials and switched between
  // them every 0.1 seconds.
  const texture = rGetAliasSkinTexture(paliashdr, entity, anim);
  let pair = paliashdr._materialCache.get(texture);
  if (pair === undefined) {
    pair = [null, null]; // [ unlit, lit ]
    paliashdr._materialCache.set(texture, pair);
  }

  const lit = hasLighting ? 1 : 0;
  let material = pair[lit];
  if (material !== null) return material;

  if (texture !== null) {
    material = glCreateAliasMaterial({
      map: texture,
      fullbrightMap: _skinFullbright(texture),
      alphaTest: _skinAlphaTest(entity),
      hasLighting,
      skinned: paliashdr.md5 != null,
    });
  } else {
    material = glCreateAliasMaterial({
      color: 0xcccccc,
      hasLighting,
      skinned: paliashdr.md5 != null,
    });
  }

  glRegisterCullMaterial(material);
  pair[lit] = material;
  return material;
}

/** An entity's lerp material and the base material it was last synced to. */
type LerpMaterial = AliasMaterial & { _lerpbase?: AliasMaterial | null };

/**
 * Per-entity TSL AliasMaterial synced to `base` with its own per-entity
 * GPU uniforms (pose lerp blend, directional lighting, overbright).
 * Because every AliasMaterial shares the same TSL node graph, WebGPURenderer
 * shares a single compiled GPU pipeline across all alias models.
 */
export function rGetAliasLerpMaterial(
  cache: DrawCache,
  base: AliasMaterial,
  blend: number,
): AliasMaterial {
  // _lerpbase is this file's own expando on the material
  let material = cache.aliasLerpMaterial as LerpMaterial | null;
  // an .mdl and its skeletal replacement (r_enhancedmodels) are different
  // pipelines: the entity gets the other kind of material when it changes
  if (material != null && material.skinned !== base.skinned) {
    material.dispose();
    material = null;
  }
  if (material == null) {
    material = glRegisterCullMaterial(
      glCreateAliasMaterial({ skinned: base.skinned }),
    );
    material._lerpbase = null;
    cache.aliasLerpMaterial = material;
  }

  if (material._lerpbase !== base) {
    material.setSkin(
      base.map,
      base.fullbrightMap ?? null,
      base.alphaTest,
      base.hasLighting !== false,
      base.color,
    );
    material._lerpbase = base;
  }

  material.lerpBlend = blend;
  return material;
}

// Reusable matrix/vector objects for rDrawAliasModel (Golden Rule #4)
const _aliasMat = new THREE.Matrix4();
const _aliasRZ = new THREE.Matrix4();
const _aliasRY = new THREE.Matrix4();
const _aliasRX = new THREE.Matrix4();
const _eyesOffset = new THREE.Vector3();
const _aliasShadeVec = new Float32Array(3);

/**
 * Deliberate deviation, from Ironwail (gl_screen.c, after Qrack): above a 90
 * degree fov, the view model is scaled across the screen (model y and z) by
 * tan( fov / 2 ), so the gun keeps its shape instead of being stretched. The
 * cvar sets how much of that correction to apply. Ironwail defaults it to 1;
 * this port defaults to 0, GLQuake's unscaled gun. Ironwail registers it in
 * SCR_Init; here load.ts modInit does.
 */

// Ironwail r_alias.c R_DrawAliasModel_Real: fovscale for the view model.
// Ironwail reads r_refdef.basefov, the fov cvar before the "Hor+" widening.
// The port keeps fovY = CalcFov( fov, 4, 3 ) (screen/view_size.ts scrCalcRefdef),
// so tan( basefov / 2 ) = tan( fovY / 2 ) * 4 / 3, and basefov > 90 exactly
// when that is above 1.
export function rGunFovScale(): number {
  if (cl_gun_fovscale.value === 0) {
    return 1;
  }

  const fovscale = Math.tan(rRefdef.fovY * (Math.PI / 360)) * (4 / 3);
  if (fovscale <= 1) {
    return 1;
  }

  return 1 + (fovscale - 1) * cl_gun_fovscale.value;
}

/**
 * Moves the view model by cl_gun_x, cl_gun_y and cl_gun_z along the view's
 * right, up and forward, in units of the model's vertex scale.
 * @see Ironwail Quake/r_alias.c R_DrawAliasModel_Real
 */
export function rGunOffset(
  position: { x: number; y: number; z: number },
  scale: ArrayLike<number>,
  fovscale: number,
): void {
  const x = cl_gun_x.value * scale[0] * fovscale;
  const y = cl_gun_y.value * scale[1] * fovscale;
  const z = cl_gun_z.value * scale[2];
  position.x += x * vright[0] + y * vup[0] + z * vpn[0];
  position.y += x * vright[1] + y * vup[1] + z * vpn[1];
  position.z += x * vright[2] + y * vup[2] + z * vpn[2];
}
const _DEG2RAD = Math.PI / 180;

/** The mesh rDrawAliasModel builds for an entity. */
type AliasMesh = QuakeObject3D<THREE.Mesh<THREE.BufferGeometry, AliasMaterial>>;

// rDrawAliasModel
//
// Builds and returns a Three.js Mesh for the given alias model entity.
// Caches geometry templates per (model, pose), materials per (model, skin),
// and computes pose lerp and directional alias lighting directly on the GPU
// via TSL AliasMaterial (zero per-entity CPU vertex color loop or VBO upload).

/**
 * A vertex's light level as glColor3f takes it: display-space, clamped to
 * [0, 1]. AliasMaterial multiplies it into the skin on encoded values.
 * gl_overbright_models doubles the clamped level, as Ironwail's alias vertex
 * shader does (clamp, then ldexp by 1).
 */
export function glAliasLight(l: number, overbright = false): number {
  if (!(l > 0)) return 0;
  const c = l >= 1 ? 1 : l;
  return overbright === true ? 2 * c : c;
}

/**
 * Row `row` of the instance table, which the front-end wrote for `entity`
 * (render/frontend/instances.ts: the lerp, the transform, the scale, the
 * mesh and the gun flag). The skin and the lighting still come from the
 * entity and the caller.
 * @see QuakeSpasm Quake/r_alias.c R_DrawAliasModel
 */
export function rDrawAliasModel(
  entity: RenderEntity,
  paliashdr: RenderAliasHeader | null,
  t: InstanceTable,
  row: number,
  shadedots: readonly number[] | null,
  shadecolor: ArrayLike<number> | undefined,
  shadevector: Float32Array | null = null,
): AliasMesh | null {
  if (!paliashdr || (!paliashdr.posedata && !paliashdr.md5)) {
    return null;
  }

  const posenum = t.pose2[row];
  const pose1 = t.pose1[row];
  const o3 = row * 3;
  const cache = drawCache(t.key[row]);
  const hasLighting = shadedots != null && shadecolor !== undefined;

  // A skeletal model (an MD5 replacement, an IQM) is skinned on the GPU from
  // one shared bind-pose mesh; an .mdl has a template per pose
  const skel = paliashdr.md5 != null ? glSkelTemplate(paliashdr) : null;
  let template: AliasPoseTemplate | null = null;
  let template1: AliasPoseTemplate | null = null;
  if (skel === null) {
    // Get cached template (shared positions/normals/uvs/indices per model+pose)
    template = glDrawAliasFrame(paliashdr, posenum);
    if (!template) {
      return null;
    }
    // the pose r_lerpmodels blends from; the same template when not lerping
    template1 = pose1 === posenum ?
      template :
      glDrawAliasFrame(paliashdr, pose1);
    if (!template1) {
      return null;
    }
  } else if (posenum < 0 || posenum >= skel.numposes) {
    return null;
  } else if (pose1 < 0 || pose1 >= skel.numposes) {
    return null;
  }

  // Build or update per-entity geometry (shares all template attributes;
  // lighting runs on the GPU so no per-entity vertex color buffer is needed).
  let geometry = cache.aliasGeo;
  if (geometry === null) {
    geometry = new THREE.BufferGeometry();
    cache.aliasGeo = geometry;
  }

  // When pose or model changes, swap to the new template's shared attributes
  if (
    cache.aliasPosenum !== posenum || cache.aliasPose1 !== pose1 ||
    cache.aliasPaliashdr !== paliashdr
  ) {
    // Cull by a sphere that holds every pose (aliasCullSphere), not
    // the one Three would compute from whichever pose came first. A
    // blend of two poses stays inside it too.
    const mesh = rMesh(t.mesh[row]);
    if (
      cache.aliasPaliashdr !== paliashdr && mesh !== null &&
      mesh.cullRadius >= 0
    ) {
      if (geometry.boundingSphere === null) {
        geometry.boundingSphere = new THREE.Sphere();
      }
      const c = mesh.cullCenter;
      geometry.boundingSphere.center.set(c[0], c[1], c[2]);
      geometry.boundingSphere.radius = mesh.cullRadius;
    }

    if (skel !== null) {
      geometry.setAttribute("position", skel.posAttr);
      geometry.setAttribute("normal", skel.normalAttr);
      geometry.setAttribute("uv", skel.uvAttr);
      geometry.setAttribute("boneIdx", skel.boneIdxAttr);
      geometry.setAttribute("boneWt", skel.boneWtAttr);
      geometry.deleteAttribute("pose1");
      geometry.deleteAttribute("normal1");
      if (geometry.index !== skel.indexAttr) {
        geometry.setIndex(skel.indexAttr);
      }
    } else {
      geometry.setAttribute("position", template!.posAttr);
      geometry.setAttribute("pose1", template1!.posAttr);
      geometry.setAttribute("normal", template!.normalAttr);
      geometry.setAttribute("normal1", template1!.normalAttr);
      geometry.setAttribute("uv", template!.uvAttr);
      geometry.deleteAttribute("boneIdx");
      geometry.deleteAttribute("boneWt");
      if (geometry.index !== template!.indexAttr) {
        geometry.setIndex(template!.indexAttr);
      }
    }

    cache.aliasPosenum = posenum;
    cache.aliasPose1 = pose1;
    cache.aliasPaliashdr = paliashdr;
  }

  // Compute GPU lighting uniforms in O(1) — no CPU vertex loop or VBO upload
  const shadeR = hasLighting ? shadecolor[0] : 1;
  const shadeG = hasLighting ? shadecolor[1] : 1;
  const shadeB = hasLighting ? shadecolor[2] : 1;
  const overbright = gl_overbright_models.value !== 0;

  let sv = shadevector;
  if (sv === null || sv === undefined) {
    const an = (entity && entity.angles ? entity.angles[1] : 0) * _DEG2RAD;
    const x = Math.cos(-an);
    const y = Math.sin(-an);
    const z = 1;
    const len = Math.sqrt(x * x + y * y + z * z);
    _aliasShadeVec[0] = x / len;
    _aliasShadeVec[1] = y / len;
    _aliasShadeVec[2] = z / len;
    sv = _aliasShadeVec;
  }

  // An alias entity whose colormap names a player wears that player's
  // colours: the player's own entity and the corpses the progs copy it to.
  // Quakespasm-Spiked's R_DrawAliasModel colours by the entity's colormap
  // (id, QuakeSpasm and Ironwail only the player slots, so corpses lost
  // their colours: Quake Info Pool bug #126).
  const cl = rBound.rFrame;
  let playerSkinTexture = null;
  if (
    entity != null && entity.colormap >= 1 && cl != null &&
    entity.colormap <= cl.maxclients && gl_nocolors.value === 0
  ) {
    playerSkinTexture = rGetPlayerSkin(
      entity.colormap - 1,
      paliashdr,
      entity.skinnum,
    );
  }

  // A CSQC program's custom skin: its image, or the model's skin in its
  // colours, in place of either of the above (csqc_skin.ts)
  if (entity != null && entity.customSkin != null) {
    const custom = rCustomSkinTexture(
      entity.customSkin,
      paliashdr,
      entity.skinnum,
    );
    if (custom !== null) playerSkinTexture = custom;
  }

  // Get cached base skin material, then sync this entity's GPU-uniform material
  const baseMaterial = rGetAliasMaterial(
    paliashdr,
    entity,
    hasLighting,
    playerSkinTexture,
    cache,
  );
  // the front-end writes 1 with r_lerpmodels 0
  const blend = t.blend[row];
  const material = rGetAliasLerpMaterial(cache, baseMaterial, blend);
  // A pose a CSQC program built for the entity is one pose, in a texture of
  // its own; the shadow and the culling sphere still go by the animation
  const programBones = skel !== null && entity != null &&
      entity.skelBones != null &&
      entity.skelBones.length === skel.numjoints * 12 ?
    entity.skelBones :
    null;
  if (programBones !== null) {
    material.setBones(
      glSkelDynamicTexture(programBones),
      skel!.numjoints,
      0,
      0,
      0,
    );
  } else if (skel !== null) {
    material.setBones(
      skel.boneTexture,
      skel.numjoints,
      pose1,
      posenum,
      blend,
    );
  }
  material.setLighting(
    shadeR,
    shadeG,
    shadeB,
    sv[0],
    sv[1],
    sv[2],
    overbright,
    hasLighting,
  );

  // Get or create mesh for this entity
  let mesh = cache.aliasMesh;
  if (mesh === null) {
    mesh = new THREE.Mesh(geometry, material);
    cache.aliasMesh = mesh;
  } else {
    // Reuse existing mesh, update geometry and material if changed
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    if (mesh.material !== material) mesh.material = material;
  }
  // a program's pose can leave the sphere that holds the model's poses
  mesh.frustumCulled = programBones === null;

  // Apply entity transform — R_RotateForEntity equivalent
  if (entity) {
    // QS R_DrawAliasModel: R_RotateForEntity( lerpdata.origin, lerpdata.angles ), the row's
    mesh.position.set(t.origin[o3], t.origin[o3 + 1], t.origin[o3 + 2]);

    {
      const yaw = t.angles[o3 + 1] * _DEG2RAD;
      const pitch = -t.angles[o3] * _DEG2RAD;
      const roll = t.angles[o3 + 2] * _DEG2RAD;

      _aliasMat.identity();
      _aliasRZ.makeRotationZ(yaw);
      _aliasRY.makeRotationY(pitch);
      _aliasRX.makeRotationX(roll);
      _aliasMat.multiply(_aliasRZ).multiply(_aliasRY).multiply(_aliasRX);
      mesh.setRotationFromMatrix(_aliasMat);
    }

    // gl_rmain.c R_DrawAliasModel: eyes are drawn at double size, moved
    // down 30 units ("they are really hard to see in gl"). C translates to
    // scale_origin - ( 0, 0, 30 ) and scales by scale * 2. The template
    // already holds scale * v + scaleOrigin, so scale it by 2 and move
    // it by -scaleOrigin - ( 0, 0, 30 ) in the entity's frame.
    // QuakeSpasm R_RotateForEntity( ..., e->scale ) scales by the entity's
    // scale after the rotation, so the eyes offset below scales with it.
    const entscale = t.scale[row];
    if (
      gl_doubleeyes.value !== 0 && entity.model != null &&
      entity.model.doublesize === true
    ) {
      mesh.scale.setScalar(2 * entscale);
      _eyesOffset.set(
        -paliashdr.scaleOrigin[0],
        -paliashdr.scaleOrigin[1],
        -paliashdr.scaleOrigin[2] - (22 + 8),
      ).multiplyScalar(entscale).applyQuaternion(mesh.quaternion);
      mesh.position.add(_eyesOffset);
    } else if ((t.flags[row] & INSTANCE_GUN) !== 0) {
      // Ironwail scales the model's y and z, and scale_origin's,
      // by fovscale. The template holds scale * v + scaleOrigin,
      // so scaling the mesh's local y and z does both.
      const fovscale = rGunFovScale();
      mesh.scale.set(entscale, fovscale * entscale, fovscale * entscale);
      rGunOffset(mesh.position, paliashdr.scale, fovscale);
    } else {
      mesh.scale.setScalar(entscale);
    }
  }

  // Reset render overrides (viewmodel sets these)
  mesh.renderOrder = 0;
  if (mesh.material.depthTest === false) {
    mesh.material.depthTest = true;
  }

  return mesh;
}

// glDrawAliasShadow
//
// Projects alias model vertices onto the ground plane to create a shadow.
// Ported from WinQuake/gl_rmain.c:347-405

// Shared shadow material (lazy-allocated once, Golden Rule #4)
type ShadowMaterial = ReturnType<typeof glCreateShadowMaterial>;
let _shadowMaterial: ShadowMaterial | null = null;
function _getShadowMaterial(): ShadowMaterial {
  if (_shadowMaterial === null) {
    _shadowMaterial = glCreateShadowMaterial();
  }
  return _shadowMaterial;
}

// Cached matrix objects for shadow transform (Golden Rule #4)
const _shadowMat = new THREE.Matrix4();
const _shadowRZ = new THREE.Matrix4();
const _shadowRY = new THREE.Matrix4();
const _shadowRX = new THREE.Matrix4();

// Row `row` of the instance table is what the front-end worked out for this
// entity this pass (QS's lerpdata): GL_DrawAliasShadow lerps the pose and the
// transform as the model does.
/** @see QuakeSpasm Quake/r_alias.c GL_DrawAliasShadow */
export function glDrawAliasShadow(
  entity: RenderEntity,
  paliashdr: RenderAliasHeader | null,
  t: InstanceTable,
  row: number,
  lightspot: ArrayLike<number>,
  shadevector: ArrayLike<number>,
): QuakeObject3D<THREE.Mesh> | null {
  if (
    paliashdr == null || (paliashdr.posedata == null && paliashdr.md5 == null)
  ) return null;

  const pose1 = t.pose1[row];
  const pose2 = t.pose2[row];
  const o3 = row * 3;
  const template = glDrawAliasFrame(paliashdr, pose2);
  if (template == null) return null;
  const template1 = pose1 === pose2 ?
    template :
    glDrawAliasFrame(paliashdr, pose1);
  if (template1 == null) return null;
  const cache = drawCache(t.key[row]);

  const lheight = entity.origin[2] - lightspot[2];
  const height = -lheight + 1.0;

  // Get or create shadow geometry for this entity
  let shadowGeo = cache.aliasShadowGeo;
  let shadowPosArray = cache.aliasShadowPosArray!; // set with aliasShadowGeo

  // the index too: an .mdl and its MD5 replacement can have as many vertices
  if (
    shadowGeo === null ||
    cache.aliasShadowVertCount !== template.vertexCount ||
    shadowGeo.index !== template.indexAttr
  ) {
    // The renderer keeps a geometry's GL buffers until dispose()
    if (shadowGeo !== null) shadowGeo.dispose();

    shadowPosArray = new Float32Array(template.vertexCount * 3);
    shadowGeo = new THREE.BufferGeometry();
    shadowGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(shadowPosArray, 3),
    );
    shadowGeo.setIndex(template.indexAttr);
    cache.aliasShadowGeo = shadowGeo;
    cache.aliasShadowPosArray = shadowPosArray;
    cache.aliasShadowVertCount = template.vertexCount;
  }

  // Project vertices onto ground plane (same as C code)
  const srcPos = template.posAttr.array;
  const srcPos1 = template1.posAttr.array;
  const blend = t.blend[row];
  for (let i = 0; i < template.vertexCount; i++) {
    // pose1 + ( pose2 - pose1 ) * blend; pose2 itself when not lerping
    const px = srcPos1[i * 3] + (srcPos[i * 3] - srcPos1[i * 3]) * blend;
    const py = srcPos1[i * 3 + 1] +
      (srcPos[i * 3 + 1] - srcPos1[i * 3 + 1]) * blend;
    const pz = srcPos1[i * 3 + 2] +
      (srcPos[i * 3 + 2] - srcPos1[i * 3 + 2]) * blend;

    shadowPosArray[i * 3] = px - shadevector[0] * (pz + lheight);
    shadowPosArray[i * 3 + 1] = py - shadevector[1] * (pz + lheight);
    shadowPosArray[i * 3 + 2] = height;
  }

  shadowGeo.attributes.position.needsUpdate = true;

  // Get or create shadow mesh
  let shadowMesh = cache.aliasShadowMesh;
  if (shadowMesh === null) {
    shadowMesh = new THREE.Mesh(shadowGeo, _getShadowMaterial());
    // Its vertices move every frame with the light and the ground, and
    // Three would cull it by the sphere of the first frame's shadow.
    shadowMesh.frustumCulled = false;
    cache.aliasShadowMesh = shadowMesh;
  } else {
    if (shadowMesh.geometry !== shadowGeo) shadowMesh.geometry = shadowGeo;
  }

  // Apply same transform as entity (R_RotateForEntity equivalent)
  shadowMesh.position.set(t.origin[o3], t.origin[o3 + 1], t.origin[o3 + 2]);

  {
    const yaw = t.angles[o3 + 1] * _DEG2RAD;
    const pitch = -t.angles[o3] * _DEG2RAD;
    const roll = t.angles[o3 + 2] * _DEG2RAD;

    _shadowMat.identity();
    _shadowRZ.makeRotationZ(yaw);
    _shadowRY.makeRotationY(pitch);
    _shadowRX.makeRotationX(roll);
    _shadowMat.multiply(_shadowRZ).multiply(_shadowRY).multiply(_shadowRX);
    shadowMesh.setRotationFromMatrix(_shadowMat);
  }
  // QuakeSpasm GL_DrawAliasShadow: R_RotateForEntity( ..., e->scale )
  shadowMesh.scale.setScalar(entScaleDecode(entity.scale));

  return shadowMesh;
}
