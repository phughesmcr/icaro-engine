// Origin: WinQuake/gl_rmain.c; QuakeSpasm Quake/r_alias.c; Ironwail Quake/r_alias.c; Ironwail Quake/gl_shaders.h
// Triangle model functions (alias models).
// gl_overbright_models: Ironwail Quake/gl_shaders.h (the alias shaders)

import * as THREE from "three";
import type { QuakeObject3D, QuakeTexture } from "./definitions.ts";
import {
  INSTANCE_DOUBLESIZE,
  INSTANCE_GUN,
  INSTANCE_HOLEY,
  type InstanceTable,
  POSEVERT_MISSING,
} from "../platform/ports/scene_port.ts";
import { rCustomSkinImage } from "./csqc_skin.ts";
import { glDrawSkelFrame, glSkelDynamicTexture } from "./skeleton_draw.ts";
import { gl_doubleeyes, glRegisterCullMaterial } from "./definitions.ts";
import {
  AliasMaterial,
  glCreateAliasMaterial,
  glCreateShadowMaterial,
  glSetOverbrightModels,
} from "./materials.ts";
import { rAvertexNormals } from "./shared/tables.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  gl_overbright_models,
} from "./shared/cvars.ts";
import { threeTables } from "./scene_tables.ts";
import { rTexture } from "./texture_handles.ts";
import {
  type AliasMeshData,
  type AliasPoseTemplate,
  rMesh,
} from "./mesh_handles.ts";
import { DrawCache, drawCache } from "./draw_cache.ts";
// glDrawAliasFrame
//
// A pose of an alias model as a geometry template: an .mdl's positions,
// normals and light normal indices decoded from its mesh's packed pose the
// first time it is drawn, with the triangle list and uvs the front-end made
// (frontend/alias_mesh.ts), which every pose shares. Templates are cached on
// the mesh per pose. Vertex colors are updated in place from a pre-allocated
// buffer.

/**
 * `handle` is the mesh createAliasMesh made for the model's header; null for a
 * handle with no mesh, or a pose the model doesn't have.
 * @see QuakeSpasm Quake/r_alias.c GL_DrawAliasFrame
 */
export function glDrawAliasFrame(
  handle: number,
  posenum: number,
): AliasPoseTemplate | null {
  const mesh = rMesh(handle);
  if (mesh === null) return null;
  // an MD5 replacement (r_enhancedmodels) makes its templates by skinning
  if (mesh.skel !== null) return glDrawSkelFrame(handle, posenum);
  if (mesh.mdl === null) return null;
  const mdl = mesh.mdl;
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

// A skin's fullbright mask, or null.
function _skinFullbright(texture: QuakeTexture | null): QuakeTexture | null {
  if (texture === null || texture._fullbright === undefined) {
    return null;
  }
  return texture._fullbright;
}

/**
 * Get or create a cached material for the skin of row `row`, drawn with
 * `mesh`: `playerSkinTexture` (the row's coloured skin, or a custom skin's
 * image) when it isn't null, else the model's own skin. Materials are cached
 * per (mesh, skin texture, hasLighting) to avoid per-frame material creation
 * and shader compilation.
 */
export function rGetAliasMaterial(
  mesh: AliasMeshData,
  t: InstanceTable,
  row: number,
  hasLighting: boolean,
  playerSkinTexture: QuakeTexture | null,
  cache: DrawCache,
): AliasMaterial {
  const skinned = mesh.skel !== null;
  // Player skin textures are per-entity, not cached on the model
  if (playerSkinTexture != null) {
    // Cache the player material in the entity's record to avoid per-frame
    // creation
    let playerMaterial = cache.playerMaterial;
    if (
      playerMaterial == null ||
      cache.playerSkinTexture !== playerSkinTexture ||
      playerMaterial.skinned !== skinned
    ) {
      if (playerMaterial != null) {
        playerMaterial.dispose();
      }

      playerMaterial = cache.playerMaterial = glRegisterCullMaterial(
        glCreateAliasMaterial({
          map: playerSkinTexture,
          // a custom skin's image brings its own (no) fullbright layer
          fullbrightMap: playerSkinTexture._fullbright ?? _skinFullbright(
            rTexture(t.modelSkinFirst[row]),
          ),
          hasLighting,
          skinned,
        }),
      );
      // MF_HOLEY isn't applied here: skinDesc (frontend/player_skin.ts)
      // builds the translated skin fully opaque
      cache.playerSkinTexture = playerSkinTexture;
    }

    return playerMaterial;
  }

  // Cache by the skin texture, not by the skin's frame: modLoadAllSkins fills
  // all four glTextureNum slots of a single-frame skin with one texture, so
  // keying by frame built four identical materials and switched between
  // them every 0.1 seconds. Unloaded gl_texturenum slots hold -1 where the
  // C's hold 0 (a valid handle here): an unloaded frame falls back to the
  // skin's first, as the C's falsy test.
  const texture = rTexture(t.modelSkin[row]) ?? rTexture(t.modelSkinFirst[row]);
  let pair = mesh.materials.get(texture);
  if (pair === undefined) {
    pair = [null, null]; // [ unlit, lit ]
    mesh.materials.set(texture, pair);
  }

  const lit = hasLighting ? 1 : 0;
  let material = pair[lit];
  if (material !== null) return material;

  if (texture !== null) {
    material = glCreateAliasMaterial({
      map: texture,
      fullbrightMap: _skinFullbright(texture),
      alphaTest: (t.flags[row] & INSTANCE_HOLEY) !== 0 ? HOLEY_ALPHATEST : 0,
      hasLighting,
      skinned,
    });
  } else {
    material = glCreateAliasMaterial({
      color: 0xcccccc,
      hasLighting,
      skinned,
    });
  }

  glRegisterCullMaterial(material);
  pair[lit] = material;
  return material;
}

/**
 * The material a batch of the model's entities drawn with the skin of row
 * `row` is drawn with (alias_batch.ts): one a skin texture, the third of the
 * model's materials for it, made when first drawn. Each entity's light and
 * pose blend are its instance's, so the batch takes only the skin from it.
 * A player's or a program's skin isn't batched.
 */
export function rGetAliasBatchMaterial(
  mesh: AliasMeshData,
  t: InstanceTable,
  row: number,
): AliasMaterial {
  const texture = rTexture(t.modelSkin[row]) ?? rTexture(t.modelSkinFirst[row]);
  let pair = mesh.materials.get(texture);
  if (pair === undefined) {
    pair = [null, null]; // [ unlit, lit ], then the batch's
    mesh.materials.set(texture, pair);
  }
  const cached = pair[2] ?? null;
  if (cached !== null) return cached;

  const material = texture !== null ?
    glCreateAliasMaterial({
      map: texture,
      fullbrightMap: _skinFullbright(texture),
      alphaTest: (t.flags[row] & INSTANCE_HOLEY) !== 0 ? HOLEY_ALPHATEST : 0,
      instanced: true,
    }) :
    glCreateAliasMaterial({ color: 0xcccccc, instanced: true });
  glRegisterCullMaterial(material);
  pair[2] = material;
  return material;
}

/** An entity's lerp material and the base material it was last synced to. */
type LerpMaterial = AliasMaterial & { _lerpbase?: AliasMaterial | null };

/**
 * Per-entity AliasMaterial synced to `base` with its own per-entity values
 * (pose lerp blend, directional lighting). Every AliasMaterial of a kind shares
 * one TSL node graph and one node build, and takes its own values as the
 * graph's nodes are updated for each draw, so a new entity builds nothing.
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

// An .mdl's mesh has its header's scale and scaleOrigin; a skeletal model's
// vertices are in model units already
const SKEL_SCALE = [1, 1, 1];
const SKEL_SCALE_ORIGIN = [0, 0, 0];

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
// An upright view's fov_y is wider again (scrViewWiden): that is taken out
// first, then the whole gun scaled by it, so it looks as before the widening.
export function rGunFovScale(): number {
  const widen = threeTables.view.viewWiden;
  if (cl_gun_fovscale.value === 0) {
    return widen;
  }

  const fovscale = Math.tan(threeTables.view.fovY * (Math.PI / 360)) * (4 / 3) /
    widen;
  if (fovscale <= 1) {
    return widen;
  }

  return (1 + (fovscale - 1) * cl_gun_fovscale.value) * widen;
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
  const { forward, right, up } = threeTables.view;
  position.x += x * right[0] + y * up[0] + z * forward[0];
  position.y += x * right[1] + y * up[1] + z * forward[1];
  position.z += x * right[2] + y * up[2] + z * forward[2];
}
const _DEG2RAD = Math.PI / 180;

/**
 * Row `row`'s transform, as rDrawAliasModel draws its mesh: the origin and
 * angles, the entity's scale, the doubled eyes and the gun's fov scale and
 * cl_gun offset. A batch (alias_batch.ts) composes it into an instance's.
 * @see QuakeSpasm Quake/r_alias.c R_DrawAliasModel
 */
export function rAliasRowTransform(
  t: InstanceTable,
  row: number,
  data: AliasMeshData,
  position: THREE.Vector3,
  quaternion: THREE.Quaternion,
  scale: THREE.Vector3,
): void {
  const o3 = row * 3;
  // Apply entity transform — R_RotateForEntity equivalent
  // QS R_DrawAliasModel: R_RotateForEntity( lerpdata.origin, lerpdata.angles ), the row's
  position.set(t.origin[o3], t.origin[o3 + 1], t.origin[o3 + 2]);

  {
    const yaw = t.angles[o3 + 1] * _DEG2RAD;
    const pitch = -t.angles[o3] * _DEG2RAD;
    const roll = t.angles[o3 + 2] * _DEG2RAD;

    _aliasMat.identity();
    _aliasRZ.makeRotationZ(yaw);
    _aliasRY.makeRotationY(pitch);
    _aliasRX.makeRotationX(roll);
    _aliasMat.multiply(_aliasRZ).multiply(_aliasRY).multiply(_aliasRX);
    quaternion.setFromRotationMatrix(_aliasMat);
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
    gl_doubleeyes.value !== 0 &&
    (t.flags[row] & INSTANCE_DOUBLESIZE) !== 0
  ) {
    const scaleOrigin = data.mdl !== null ?
      data.mdl.scaleOrigin :
      SKEL_SCALE_ORIGIN;
    scale.setScalar(2 * entscale);
    _eyesOffset.set(
      -scaleOrigin[0],
      -scaleOrigin[1],
      -scaleOrigin[2] - (22 + 8),
    ).multiplyScalar(entscale).applyQuaternion(quaternion);
    position.add(_eyesOffset);
  } else if ((t.flags[row] & INSTANCE_GUN) !== 0) {
    // Ironwail scales the model's y and z, and scale_origin's,
    // by fovscale. The template holds scale * v + scaleOrigin,
    // so scaling the mesh's local y and z does both.
    const fovscale = rGunFovScale();
    scale.set(entscale, fovscale * entscale, fovscale * entscale);
    rGunOffset(
      position,
      data.mdl !== null ? data.mdl.scale : SKEL_SCALE,
      fovscale,
    );
  } else {
    scale.setScalar(entscale);
  }
}

/** The mesh rDrawAliasModel builds for an entity. */
type AliasMesh = QuakeObject3D<THREE.Mesh<THREE.BufferGeometry, AliasMaterial>>;

// rDrawAliasModel
//
// Builds and returns a Three.js Mesh for the given alias model's row.
// Caches geometry templates per (model, pose), materials per (model, skin),
// and computes pose lerp and directional alias lighting directly on the GPU
// via TSL AliasMaterial (zero per-entity CPU vertex color loop or VBO upload).

/**
 * Row `row` of the instance table, which the front-end wrote
 * (render/frontend/instances.ts: the mesh, the lerp, the transform, the
 * scale, the skins, the bones and the flags; alias_light.ts: the light).
 * @see QuakeSpasm Quake/r_alias.c R_DrawAliasModel
 */
export function rDrawAliasModel(
  t: InstanceTable,
  row: number,
): AliasMesh | null {
  const handle = t.mesh[row];
  const data = rMesh(handle);
  if (data === null) return null;

  const posenum = t.pose2[row];
  const pose1 = t.pose1[row];
  const o3 = row * 3;
  const cache = drawCache(t.key[row]);
  const hasLighting = t.shadedots[row] >= 0;

  // A skeletal model (an MD5 replacement, an IQM) is skinned on the GPU from
  // one shared bind-pose mesh; an .mdl has a template per pose
  const skel = data.skel;
  let template: AliasPoseTemplate | null = null;
  let template1: AliasPoseTemplate | null = null;
  if (skel === null) {
    // Get cached template (shared positions/normals/uvs/indices per model+pose)
    template = glDrawAliasFrame(handle, posenum);
    if (!template) {
      return null;
    }
    // the pose r_lerpmodels blends from; the same template when not lerping
    template1 = pose1 === posenum ? template : glDrawAliasFrame(handle, pose1);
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
    cache.aliasMeshHandle !== handle
  ) {
    // Cull by a sphere that holds every pose (aliasCullSphere), not
    // the one Three would compute from whichever pose came first. A
    // blend of two poses stays inside it too.
    if (cache.aliasMeshHandle !== handle && data.cullRadius >= 0) {
      if (geometry.boundingSphere === null) {
        geometry.boundingSphere = new THREE.Sphere();
      }
      const c = data.cullCenter;
      geometry.boundingSphere.center.set(c[0], c[1], c[2]);
      geometry.boundingSphere.radius = data.cullRadius;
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
    // rSortEntities' Box3.setFromObject keeps the box it first computed. Once
    // there is one, measure the new attributes into it (allocating nothing)
    if (geometry.boundingBox !== null) geometry.computeBoundingBox();

    cache.aliasPosenum = posenum;
    cache.aliasPose1 = pose1;
    cache.aliasMeshHandle = handle;
  }

  // Compute GPU lighting uniforms in O(1) — no CPU vertex loop or VBO upload
  const shadeR = hasLighting ? t.shade[o3] : 1;
  const shadeG = hasLighting ? t.shade[o3 + 1] : 1;
  const shadeB = hasLighting ? t.shade[o3 + 2] : 1;
  // one value for every model drawn (a render group uniform of the materials)
  glSetOverbrightModels(gl_overbright_models.value !== 0);

  // The player's or the CSQC program's colours, as the front-end chose them
  // (frontend/player_skin.ts), then a program's image over either once it
  // has loaded (csqc_skin.ts)
  let playerSkinTexture = rTexture(t.skin[row]);
  const image = rCustomSkinImage(t.skinImage[row]);
  if (image !== null) playerSkinTexture = image;

  // Get cached base skin material, then sync this entity's GPU-uniform material
  const baseMaterial = rGetAliasMaterial(
    data,
    t,
    row,
    hasLighting,
    playerSkinTexture,
    cache,
  );
  // 1 with r_lerpmodels 0, but for frames a CSQC program blends itself
  const blend = t.blend[row];
  const material = rGetAliasLerpMaterial(cache, baseMaterial, blend);
  // A pose a CSQC program built for the entity is one pose, in a texture of
  // its own; the shadow and the culling sphere still go by the animation
  const bones = t.bones[row];
  const programBones = skel !== null && bones !== null &&
      bones.length === skel.numjoints * 12 ?
    bones :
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
    t.shadeVector[o3],
    t.shadeVector[o3 + 1],
    t.shadeVector[o3 + 2],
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

  rAliasRowTransform(t, row, data, mesh.position, mesh.quaternion, mesh.scale);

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
// transform as the model does, and its light spot and shade vector place it.
/** @see QuakeSpasm Quake/r_alias.c GL_DrawAliasShadow */
export function glDrawAliasShadow(
  t: InstanceTable,
  row: number,
): QuakeObject3D<THREE.Mesh> | null {
  const handle = t.mesh[row];
  const pose1 = t.pose1[row];
  const pose2 = t.pose2[row];
  const o3 = row * 3;
  const template = glDrawAliasFrame(handle, pose2);
  if (template == null) return null;
  const template1 = pose1 === pose2 ?
    template :
    glDrawAliasFrame(handle, pose1);
  if (template1 == null) return null;
  const cache = drawCache(t.key[row]);

  const lheight = t.originZ[row] - t.shadowSpot[o3 + 2];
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
  const shadeX = t.shadeVector[o3];
  const shadeY = t.shadeVector[o3 + 1];
  for (let i = 0; i < template.vertexCount; i++) {
    // pose1 + ( pose2 - pose1 ) * blend; pose2 itself when not lerping
    const px = srcPos1[i * 3] + (srcPos[i * 3] - srcPos1[i * 3]) * blend;
    const py = srcPos1[i * 3 + 1] +
      (srcPos[i * 3 + 1] - srcPos1[i * 3 + 1]) * blend;
    const pz = srcPos1[i * 3 + 2] +
      (srcPos[i * 3 + 2] - srcPos1[i * 3 + 2]) * blend;

    shadowPosArray[i * 3] = px - shadeX * (pz + lheight);
    shadowPosArray[i * 3 + 1] = py - shadeY * (pz + lheight);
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
  shadowMesh.scale.setScalar(t.scale[row]);

  return shadowMesh;
}
