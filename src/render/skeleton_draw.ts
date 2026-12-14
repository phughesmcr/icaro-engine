// Origin: Ironwail Quake/r_alias.c; Ironwail Quake/gl_model.c
// GPU skinning data for skeletal models (an MD5 replacement, an IQM): the
// model's poses as one float texture, and the bind-pose mesh with each
// vertex's bone indexes and weights, built the first time the model is drawn
// and shared by every entity drawing it.
//
// Ironwail keeps a model's poses in a buffer and blends two of them in the
// vertex shader (r_alias.c, gl_model.c MD5_BakeInfluences). A buffer is a
// WebGPU and WebGL2 texture here, 3 texels (the rows of a 3x4 matrix) a bone,
// a pose after pose, wrapped at BONE_TEXTURE_WIDTH texels: the order
// posedata already has, so the texture's bytes are the poses'. The shader
// (materials.ts AliasMaterial) blends the two poses an entity is between.

import * as THREE from "three";
import type { SkelModel } from "../sim/model/skeleton.ts";
import { modelState } from "../sim/model/model_state.ts";
import { BONE_TEXTURE_WIDTH } from "./materials.ts";
import { rState } from "./render_state.ts";
import type { RenderAliasHeader } from "./definitions.ts";
import { rMesh } from "./mesh_handles.ts";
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
 * The texture of a model's poses: `posedata` padded to whole rows.
 * @see Ironwail Quake/r_alias.c R_DrawAliasModel_Real
 */
export function glSkelBoneTexture(skel: SkelModel): THREE.DataTexture {
  const texels = (skel.posedata.length / 12) * 3;
  const rows = Math.max(1, Math.ceil(texels / BONE_TEXTURE_WIDTH));
  const data = new Float32Array(BONE_TEXTURE_WIDTH * rows * 4);
  data.set(skel.posedata);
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
 * The template of an alias header with a skeletal model, made once and
 * cached on the header's mesh; null for a header with no mesh.
 */
export function glSkelTemplate(hdr: RenderAliasHeader): SkelTemplate | null {
  const mesh = rMesh(hdr.mesh);
  if (mesh === null) return null;
  if (mesh.skel !== null) return mesh.skel;

  const skel = hdr.md5!; // the caller checked
  // mesh.ts turns the .mdl's triangles round for Three's counter-clockwise
  // front faces; a skeletal model's wind as the .mdl's
  const indexes = skel.indexes;
  const turned = skel.numverts > 65535 ?
    new Uint32Array(indexes.length) :
    new Uint16Array(indexes.length);
  for (let t = 0; t < indexes.length; t += 3) {
    turned[t] = indexes[t];
    turned[t + 1] = indexes[t + 2];
    turned[t + 2] = indexes[t + 1];
  }

  const boneIdx = new Float32Array(skel.idx.length);
  boneIdx.set(skel.idx);

  const template: SkelTemplate = {
    posAttr: new THREE.BufferAttribute(skel.xyz, 3),
    normalAttr: new THREE.BufferAttribute(skel.normals, 3),
    uvAttr: new THREE.BufferAttribute(skel.st, 2),
    boneIdxAttr: new THREE.BufferAttribute(boneIdx, 4),
    boneWtAttr: new THREE.BufferAttribute(skel.weight, 4),
    indexAttr: new THREE.BufferAttribute(turned, 1),
    boneTexture: glSkelBoneTexture(skel),
    numjoints: skel.numjoints,
    numposes: skel.numposes,
  };
  mesh.skel = template;
  return template;
}

/**
 * Makes a skeletal header's template as its model loads, so its bone texture
 * is freed with the model (the model's texture set, as its skins).
 */
export function glSkelPrepare(hdr: RenderAliasHeader): void {
  const template = glSkelTemplate(hdr);
  const loadmodel = modelState.loadmodel;
  if (template !== null && loadmodel !== null) {
    loadmodel._textures.add(rTextureAdd(asQuakeTexture(template.boneTexture)));
  }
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
