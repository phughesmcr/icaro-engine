// Origin: Ironwail Quake/r_alias.c; Ironwail Quake/gl_model.c
// GPU skinning data for skeletal models (an MD5 replacement, an IQM): the
// model's poses as one float texture, and the bind-pose mesh with each
// vertex's bone indexes and weights, made from the front-end's streams as the
// model loads (createAliasMesh) and shared by every entity drawing it.
//
// Ironwail keeps a model's poses in a buffer and blends two of them in the
// vertex shader (r_alias.c, gl_model.c MD5_BakeInfluences). A buffer is a
// WebGPU and WebGL2 texture here, 3 texels (the rows of a 3x4 matrix) a bone,
// a pose after pose, wrapped at BONE_TEXTURE_WIDTH texels: the order
// posedata already has, so the texture's bytes are the poses'. The shader
// (materials.ts AliasMaterial) blends the two poses an entity is between.

import * as THREE from "three";
import type { SkelMeshDesc } from "../platform/ports/scene_port.ts";
import { modelState } from "../sim/model/model_state.ts";
import { BONE_TEXTURE_WIDTH } from "./materials.ts";
import { rState } from "./render_state.ts";
import type { RenderAliasHeader } from "./definitions.ts";
import {
  type AliasPoseTemplate,
  rAliasMeshAdd,
  rIndexAttr,
  rMesh,
} from "./mesh_handles.ts";
import { md5SkinPose } from "./frontend/md5_mesh.ts";
import { rTextureAdd } from "./texture_handles.ts";
import { asQuakeTexture } from "./definitions.ts";

/**
 * What a skeletal model is drawn from: shared by every entity drawing it.
 * The attributes are the bind pose; the bone texture holds every pose.
 */
export interface SkelTemplate {
  posAttr: THREE.BufferAttribute;
  normalAttr: THREE.BufferAttribute;
  uvAttr: THREE.BufferAttribute;
  /** Four joint indexes a vertex, as floats */
  boneIdxAttr: THREE.BufferAttribute;
  /** Four weights a vertex */
  boneWtAttr: THREE.BufferAttribute;
  indexAttr: THREE.BufferAttribute;
  /** Every pose's bone matrices, 3 RGBA32F texels a bone */
  boneTexture: THREE.DataTexture;
  numjoints: number;
  numposes: number;
}

/**
 * The texture of a model's poses (12 floats a joint a pose) padded to whole
 * rows.
 * @see Ironwail Quake/r_alias.c R_DrawAliasModel_Real
 */
export function glSkelBoneTexture(posedata: Float32Array): THREE.DataTexture {
  const texels = (posedata.length / 12) * 3;
  const rows = Math.max(1, Math.ceil(texels / BONE_TEXTURE_WIDTH));
  const data = new Float32Array(BONE_TEXTURE_WIDTH * rows * 4);
  data.set(posedata);
  const tex = new THREE.DataTexture(
    data,
    BONE_TEXTURE_WIDTH,
    rows,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  // fetched by texel, never filtered
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * SceneResources.createAliasMesh for a skeletal model: its template (the bind
 * pose's attributes and the bone texture of every pose), made as the model
 * loads and shared by every entity drawing it, and the streams a pose's
 * template is skinned from. The bone texture is a texture handle of the
 * loading model, so it is freed with the model, as its skins are.
 */
export function glSkelCreateMesh(desc: SkelMeshDesc): number {
  const indexAttr = rIndexAttr(desc.numVerts, desc.indices);
  const uvAttr = new THREE.BufferAttribute(desc.uv, 2);
  const boneIdx = new Float32Array(desc.joints.length);
  boneIdx.set(desc.joints);

  const template: SkelTemplate = {
    posAttr: new THREE.BufferAttribute(desc.position, 3),
    normalAttr: new THREE.BufferAttribute(desc.normal, 3),
    uvAttr,
    boneIdxAttr: new THREE.BufferAttribute(boneIdx, 4),
    boneWtAttr: new THREE.BufferAttribute(desc.weights, 4),
    indexAttr,
    boneTexture: glSkelBoneTexture(desc.poses),
    numjoints: desc.numJoints,
    numposes: desc.numPoses,
  };
  const loadmodel = modelState.loadmodel;
  if (loadmodel !== null) {
    loadmodel._textures.add(rTextureAdd(asQuakeTexture(template.boneTexture)));
  }

  return rAliasMeshAdd({
    mdl: null,
    poses: new Map(),
    indexAttr,
    uvAttr,
    skel: template,
    skin: {
      numverts: desc.numVerts,
      numjoints: desc.numJoints,
      xyz: desc.position,
      normals: desc.normal,
      idx: desc.joints,
      weight: desc.weights,
      posedata: desc.poses,
    },
    cullCenter: Float64Array.from(desc.cullCenter),
    cullRadius: desc.cullRadius,
  });
}

/**
 * The template of an alias header with a skeletal model, made with its mesh;
 * null for a header with no mesh, or an .mdl's.
 */
export function glSkelTemplate(hdr: RenderAliasHeader): SkelTemplate | null {
  const mesh = rMesh(hdr.mesh);
  return mesh === null ? null : mesh.skel;
}

/**
 * glDrawAliasFrame (mesh.ts) for a skeletal model: the template of one pose,
 * skinned on the CPU from the mesh's streams the first time the pose is drawn
 * and cached, so drawing allocates nothing. Every pose shares the uvs and the
 * index. The shadow (glDrawAliasShadow) draws from it.
 */
export function glDrawSkelFrame(
  hdr: RenderAliasHeader,
  posenum: number,
): AliasPoseTemplate | null {
  const mesh = rMesh(hdr.mesh); // createAliasMesh gave it
  if (mesh === null || mesh.skin === null) return null;
  const skin = mesh.skin;
  if (posenum < 0 || posenum >= mesh.skel!.numposes) return null;
  let cached = mesh.poses.get(posenum);
  if (cached !== undefined) return cached;

  const positions = new Float32Array(skin.numverts * 3);
  const normals = new Float32Array(skin.numverts * 3);
  const lightnormalindices = new Uint8Array(skin.numverts);
  md5SkinPose(skin, posenum, positions, normals, lightnormalindices);

  cached = {
    posAttr: new THREE.BufferAttribute(positions, 3),
    normalAttr: new THREE.BufferAttribute(normals, 3),
    uvAttr: mesh.uvAttr,
    indexAttr: mesh.indexAttr,
    lightnormalindices,
    vertexCount: skin.numverts,
  };
  mesh.poses.set(posenum, cached);
  return cached;
}

// The textures of the poses a program built for its entities: one for each
// such entity drawn in a frame, reused by the next frame's. Not a model's, so
// they are not freed with one, and the most a frame drew is all there are.
const dynamicTextures: THREE.DataTexture[] = [];
let dynamicFrame = -1;
let dynamicUsed = 0;

/**
 * A texture holding `bones` (12 floats a joint, a pose a program built) as
 * the pose 0 the bone texture's fetch reads, distinct from every other one
 * handed out in this frame.
 */
export function glSkelDynamicTexture(bones: Float32Array): THREE.DataTexture {
  if (dynamicFrame !== rState.rFrameCount) {
    dynamicFrame = rState.rFrameCount;
    dynamicUsed = 0;
  }

  const texels = (bones.length / 12) * 3;
  const rows = Math.max(1, Math.ceil(texels / BONE_TEXTURE_WIDTH));
  let tex = dynamicTextures[dynamicUsed];
  if (tex === undefined || tex.image.height !== rows) {
    tex?.dispose();
    const data = new Float32Array(BONE_TEXTURE_WIDTH * rows * 4);
    tex = new THREE.DataTexture(
      data,
      BONE_TEXTURE_WIDTH,
      rows,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    dynamicTextures[dynamicUsed] = tex;
  }

  (tex.image.data as Float32Array).set(bones);
  tex.needsUpdate = true;
  dynamicUsed++;
  return tex;
}
