// Origin: WinQuake/gl_mesh.c; QuakeSpasm Quake/r_alias.c; Ironwail Quake/r_alias.c; Ironwail Quake/gl_shaders.h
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
import {
  AliasHdr,
  MF_HOLEY,
  MOD_NOLERP,
  POSEVERT_MISSING,
} from "../sim/model/types.ts";
import type { Model, MTriangle, STVert } from "../sim/model/types.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  entScaleDecode,
  LERP_EXPLICIT,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
} from "../sim/limits.ts";
import { rCustomSkinTexture } from "./csqc_skin.ts";
import { rGetPlayerSkin } from "./player_skin.ts";
import { glDrawMD5Frame } from "./model/md5_mesh.ts";
import { glSkelDynamicTexture, glSkelTemplate } from "./skeleton_draw.ts";
import { skelExplicitPose } from "../sim/model/skeleton.ts";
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
import { clamp, vectorCompare, vectorCopy } from "../sim/mathlib.ts";
import {
  cl_gun_fovscale,
  cl_gun_x,
  cl_gun_y,
  cl_gun_z,
  r_lerpmodels,
  r_lerpmove,
  r_nolerp_list,
  r_noshadow_list,
  rRefdef,
  vpn,
  vright,
  vup,
} from "./frontend/refdef.ts";
import { modSetExtraFlags } from "../sim/model/alias.ts";
import { rBound } from "./bound.ts";
import { rTexture } from "./texture_handles.ts";
import { type AliasMeshData, rAliasMeshNew, rMesh } from "./mesh_handles.ts";
// ALIAS MODEL DISPLAY LIST GENERATION

let paliashdr: RenderAliasHeader = new AliasHdr(); // AliasHdr *

// Deliberate deviation (Ironwail: no triangle limit): the buffers below grow
// to the largest model meshed. GLQuake's fixed 8192 commands and 128-long
// strips overflow for big models (one strip per triangle takes 7 commands
// each), and a typed array drops the writes past its end.
let capacity = 0;
let used = new Uint8Array(0);

// the command list holds counts and s/t values that are valid for
// every frame
let commands = new Int32Array(0);
let numcommands = 0;

// all frames will have their vertexes rearranged and expanded
// so they are in the order expected by the command list
let vertexorder = new Int32Array(0);
let numorder = 0;

let allverts = 0;
let alltris = 0;

let stripverts = new Int32Array(0);
let striptris = new Int32Array(0);
let stripcount = 0;
let bestverts = new Int32Array(0);
let besttris = new Int32Array(0);

function growBuffers(numtris: number): void {
  if (numtris <= capacity) return;
  capacity = numtris;
  used = new Uint8Array(numtris);
  commands = new Int32Array(numtris * 7 + 1);
  vertexorder = new Int32Array(numtris * 3);
  stripverts = new Int32Array(numtris + 2);
  striptris = new Int32Array(numtris);
  bestverts = new Int32Array(numtris + 2);
  besttris = new Int32Array(numtris);
}

// Not in the C, which scans every later triangle for each strip step: the
// triangles with each directed edge, as triangle * 3 + corner, ascending. A
// big model (no triangle limit) would take seconds to mesh without it.
const edges = new Map<number, number[]>();

function indexEdges(numtris: number): void {
  edges.clear();
  for (let j = 0; j < numtris; j++) {
    const v = triangles[j].vertindex;
    for (let k = 0; k < 3; k++) {
      const key = v[k] * 65536 + v[(k + 1) % 3];
      const list = edges.get(key);
      if (list === undefined) edges.set(key, [j * 3 + k]);
      else list.push(j * 3 + k);
    }
  }
}

/**
 * The first triangle after `starttri` facing the same way with the edge
 * `m1` to `m2`, as triangle * 3 + corner, or -1.
 */
function nextOnEdge(
  starttri: number,
  m1: number,
  m2: number,
  facesfront: number,
): number {
  const list = edges.get(m1 * 65536 + m2);
  if (list === undefined) return -1;
  const min = (starttri + 1) * 3;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < min) lo = mid + 1;
    else hi = mid;
  }
  for (; lo < list.length; lo++) {
    const e = list[lo];
    if (triangles[(e / 3) | 0].facesfront === facesfront) return e;
  }
  return -1;
}

// References to model data set during buildTris
let triangles: MTriangle[] = []; // MTriangle[]
let stverts: STVert[] = []; // STVert[]
let pheader: AliasHdr = paliashdr; // AliasHdr (same as paliashdr)
let poseverts: Uint8Array[] = []; // per pose: TriVertx bytes

// rAvertexNormals is imported from anorm_dots.js to avoid circular dependency

/** @see WinQuake/gl_mesh.c StripLength */
function stripLength(starttri: number, startv: number): number {
  used[starttri] = 2;

  const last = triangles[starttri];

  stripverts[0] = last.vertindex[startv % 3];
  stripverts[1] = last.vertindex[(startv + 1) % 3];
  stripverts[2] = last.vertindex[(startv + 2) % 3];

  striptris[0] = starttri;
  stripcount = 1;

  let m1 = last.vertindex[(startv + 2) % 3];
  let m2 = last.vertindex[(startv + 1) % 3];

  // look for a matching triangle
  for (;;) {
    const e = nextOnEdge(starttri, m1, m2, last.facesfront);
    if (e < 0) break;
    const j = (e / 3) | 0;

    // if we can't use this triangle, this tristrip is done
    if (used[j]) break;

    // the new edge
    const third = triangles[j].vertindex[(e % 3 + 2) % 3];
    if (stripcount & 1) m2 = third;
    else m1 = third;

    stripverts[stripcount + 2] = third;
    striptris[stripcount] = j;
    stripcount++;

    used[j] = 2;
  }

  // clear the temp used flags
  for (let s = 1; s < stripcount; s++) {
    used[striptris[s]] = 0;
  }

  return stripcount;
}

/** @see WinQuake/gl_mesh.c FanLength */
function fanLength(starttri: number, startv: number): number {
  used[starttri] = 2;

  const last = triangles[starttri];

  stripverts[0] = last.vertindex[startv % 3];
  stripverts[1] = last.vertindex[(startv + 1) % 3];
  stripverts[2] = last.vertindex[(startv + 2) % 3];

  striptris[0] = starttri;
  stripcount = 1;

  const m1 = last.vertindex[(startv + 0) % 3];
  let m2 = last.vertindex[(startv + 2) % 3];

  // look for a matching triangle
  for (;;) {
    const e = nextOnEdge(starttri, m1, m2, last.facesfront);
    if (e < 0) break;
    const j = (e / 3) | 0;

    // if we can't use this triangle, this tristrip is done
    if (used[j]) break;

    // the new edge
    m2 = triangles[j].vertindex[(e % 3 + 2) % 3];

    stripverts[stripcount + 2] = m2;
    striptris[stripcount] = j;
    stripcount++;

    used[j] = 2;
  }

  // clear the temp used flags
  for (let s = 1; s < stripcount; s++) {
    used[striptris[s]] = 0;
  }

  return stripcount;
}

/**
 * Generate a list of trifans or strips
 * for the model, which holds for all frames
 * @see WinQuake/gl_mesh.c BuildTris
 */
function buildTris(): void {
  // build tristrips
  numorder = 0;
  numcommands = 0;
  growBuffers(pheader.numtris);
  used.fill(0);
  indexEdges(pheader.numtris);

  for (let i = 0; i < pheader.numtris; i++) {
    // pick an unused triangle and start the trifan
    if (used[i]) {
      continue;
    }

    let bestlen = 0;
    let besttype = 0;

    for (let type = 0; type < 2; type++) {
      for (let startv = 0; startv < 3; startv++) {
        let len: number;
        if (type === 1) {
          len = stripLength(i, startv);
        } else {
          len = fanLength(i, startv);
        }
        if (len > bestlen) {
          besttype = type;
          bestlen = len;
          for (let j = 0; j < bestlen + 2; j++) {
            bestverts[j] = stripverts[j];
          }
          for (let j = 0; j < bestlen; j++) {
            besttris[j] = striptris[j];
          }
        }
      }
    }

    // mark the tris on the best strip as used
    for (let j = 0; j < bestlen; j++) {
      used[besttris[j]] = 1;
    }

    if (besttype === 1) {
      commands[numcommands++] = bestlen + 2;
    } else {
      commands[numcommands++] = -(bestlen + 2);
    }

    for (let j = 0; j < bestlen + 2; j++) {
      // emit a vertex into the reorder buffer
      const k = bestverts[j];
      vertexorder[numorder++] = k;

      // emit s/t coords into the commands stream
      let s = stverts[k].s;
      let t = stverts[k].t;
      if (!triangles[besttris[0]].facesfront && stverts[k].onseam) {
        s += (pheader.skinwidth / 2) | 0; // on back side (C int division)
      }
      s = (s + 0.5) / pheader.skinwidth;
      t = (t + 0.5) / pheader.skinheight;

      // Store float as int bits (mimicking *(float *)&commands)
      const floatBuf = new Float32Array(1);
      floatBuf[0] = s;
      const intView = new Int32Array(floatBuf.buffer);
      commands[numcommands++] = intView[0];
      floatBuf[0] = t;
      commands[numcommands++] = intView[0];
    }
  }

  commands[numcommands++] = 0; // end of list marker
  edges.clear();

  conDPrintf(
    "%d tri %d vert %d cmd\n",
    pheader.numtris,
    numorder,
    numcommands,
  );

  allverts += numorder;
  alltris += pheader.numtris;
}

/**
 * In Three.js, we build a BufferGeometry from the alias model vertex/triangle data.
 * The original code generates GL command lists (triangle strips/fans);
 * we instead build indexed triangle geometry.
 * @see WinQuake/gl_mesh.c GL_MakeAliasModelDisplayLists
 */
export function glMakeAliasModelDisplayLists(
  m: Model,
  hdr: RenderAliasHeader,
): void {
  paliashdr = hdr;
  pheader = hdr;
  // modLoadAliasModel sets these three when it builds display lists
  triangles = hdr.triangles!;
  stverts = hdr.stverts!;
  poseverts = hdr.poseverts as Uint8Array[];

  // Build command lists from scratch
  conPrintf("meshing %s...\n", m.name);
  buildTris();

  // save the data out
  paliashdr.posevertsCount = numorder;

  // Copy commands
  paliashdr.commands = new Int32Array(numcommands);
  paliashdr.commands.set(commands.subarray(0, numcommands));

  // Copy reordered pose vertices: four bytes each (x, y, z, normal index)
  const posedata: Uint8Array[] = [];
  for (let i = 0; i < paliashdr.numposes; i++) {
    const src = poseverts[i];
    const frameVerts = new Uint8Array(numorder * 4);
    for (let j = 0; j < numorder; j++) {
      const k = vertexorder[j] * 4;
      const o = j * 4;
      if (k >= 0 && k + 3 < src.length) {
        frameVerts[o] = src[k];
        frameVerts[o + 1] = src[k + 1];
        frameVerts[o + 2] = src[k + 2];
        // a file's own 255 (no normal table has it) would read as missing
        frameVerts[o + 3] = src[k + 3] === POSEVERT_MISSING ? 0 : src[k + 3];
      } else {
        frameVerts[o + 3] = POSEVERT_MISSING;
      }
    }

    posedata.push(frameVerts);
  }
  paliashdr.posedata = posedata;
  poseverts = []; // the module keeps no model's vertexes alive
  triangles = [];
  stverts = [];

  glAliasCullSphere(paliashdr, rAliasMeshNew(paliashdr));
}

/**
 * Not in the C: GL draws every alias model it is given and lets the hardware
 * clip it. Three.js frustum-culls a mesh by its geometry's bounding sphere,
 * which it computes once from the first pose it sees, so a later pose that
 * reaches outside it (an arm swing, a death fall) could be culled at the
 * screen edge. Work out one sphere, in model space, that holds every vertex
 * of every pose; rDrawAliasModel gives it to the entity's geometry.
 */
function glAliasCullSphere(hdr: RenderAliasHeader, mesh: AliasMeshData): void {
  const scale = hdr.scale;
  const origin = hdr.scaleOrigin;
  const posedata = hdr.posedata!; // glMakeAliasModelDisplayLists set it
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;

  for (let i = 0; i < posedata.length; i++) {
    const verts = posedata[i];
    for (let j = 0; j < verts.length; j += 4) {
      // glDrawAliasFrame places a missing vertex at the model origin
      const here = verts[j + 3] !== POSEVERT_MISSING;
      const x = here ? verts[j] * scale[0] + origin[0] : 0;
      const y = here ? verts[j + 1] * scale[1] + origin[1] : 0;
      const z = here ? verts[j + 2] * scale[2] + origin[2] : 0;
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
      if (z < minz) minz = z;
      if (z > maxz) maxz = z;
    }
  }

  if (minx > maxx) {
    // no vertices: an empty sphere at the model origin
    mesh.cullCenter.fill(0);
    mesh.cullRadius = 0;
    return;
  }

  const cx = (minx + maxx) * 0.5;
  const cy = (miny + maxy) * 0.5;
  const cz = (minz + maxz) * 0.5;
  let radiusSq = 0;

  for (let i = 0; i < posedata.length; i++) {
    const verts = posedata[i];
    for (let j = 0; j < verts.length; j += 4) {
      const here = verts[j + 3] !== POSEVERT_MISSING;
      const dx = (here ? verts[j] * scale[0] + origin[0] : 0) - cx;
      const dy = (here ? verts[j + 1] * scale[1] + origin[1] : 0) - cy;
      const dz = (here ? verts[j + 2] * scale[2] + origin[2] : 0) - cz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d > radiusSq) radiusSq = d;
    }
  }

  mesh.cullCenter[0] = cx;
  mesh.cullCenter[1] = cy;
  mesh.cullCenter[2] = cz;
  mesh.cullRadius = Math.sqrt(radiusSq);
}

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

  // rDrawAliasModel and glDrawAliasShadow checked posedata or md5
  const verts = paliashdr.posedata![posenum];
  if (!verts) return null;

  // Check geometry template cache: the mesh the uploader's
  // glMakeAliasModelDisplayLists gave the header
  const mesh = rMesh(paliashdr.mesh);
  if (mesh === null) return null;

  let cached = mesh.poses.get(posenum);

  if (cached == null) {
    // Build geometry template for this pose (done once, cached)
    const cmds = paliashdr.commands!; // glMakeAliasModelDisplayLists set it
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const lightnormalindices: number[] = [];

    let cmdIndex = 0;
    let vertexCount = 0;

    while (true) {
      let count = cmds[cmdIndex++];
      if (count === 0) {
        break;
      }

      const isStrip = count > 0;
      if (count < 0) {
        count = -count;
      }

      const firstVertex = vertexCount;

      // Read all vertices for this strip/fan
      for (let i = 0; i < count; i++) {
        // Read s/t from command stream (stored as int bits of float)
        _castIntBuf[0] = cmds[cmdIndex++];
        const s = _castFloatView[0];
        _castIntBuf[0] = cmds[cmdIndex++];
        const t = _castFloatView[0];

        const vo = vertexCount * 4;
        if (vo + 3 < verts.length && verts[vo + 3] !== POSEVERT_MISSING) {
          const x = verts[vo] * paliashdr.scale[0] + paliashdr.scaleOrigin[0];
          const y = verts[vo + 1] * paliashdr.scale[1] +
            paliashdr.scaleOrigin[1];
          const z = verts[vo + 2] * paliashdr.scale[2] +
            paliashdr.scaleOrigin[2];

          positions.push(x, y, z);
          uvs.push(s, t);
          lightnormalindices.push(verts[vo + 3]);

          // Look up pre-baked normal from MDL file's normal table
          const normalIndex = verts[vo + 3];
          const n = rAvertexNormals[normalIndex] || rAvertexNormals[0];
          normals.push(n[0], n[1], n[2]);
        } else {
          positions.push(0, 0, 0);
          uvs.push(s, t);
          lightnormalindices.push(0);
          normals.push(0, 0, 1); // Default normal
        }

        vertexCount++;
      }

      // Generate triangle indices from strip or fan (inverted winding for correct backface culling)
      if (isStrip) {
        for (let i = 2; i < count; i++) {
          if (i & 1) {
            indices.push(
              firstVertex + i - 1,
              firstVertex + i,
              firstVertex + i - 2,
            );
          } else {
            indices.push(
              firstVertex + i - 2,
              firstVertex + i,
              firstVertex + i - 1,
            );
          }
        }
      } else {
        for (let i = 2; i < count; i++) {
          indices.push(firstVertex, firstVertex + i, firstVertex + i - 1);
        }
      }
    }

    // Build shared BufferAttributes for the template (no color — color is per-entity)
    const posAttr = new THREE.BufferAttribute(new Float32Array(positions), 3);
    const normalAttr = new THREE.BufferAttribute(new Float32Array(normals), 3);
    const uvAttr = new THREE.BufferAttribute(new Float32Array(uvs), 2);

    // The triangle list comes from paliashdr.commands alone, so every
    // pose has the same one. Build one index attribute per model and
    // share it: setIndex( array ) would make a new attribute, and the
    // renderer a new GL buffer, on every pose change.
    if (mesh.indexAttr === null) {
      mesh.indexAttr = vertexCount > 65535 ?
        new THREE.Uint32BufferAttribute(indices, 1) :
        new THREE.Uint16BufferAttribute(indices, 1);
    }

    cached = {
      posAttr,
      normalAttr,
      uvAttr,
      indexAttr: mesh.indexAttr,
      lightnormalindices,
      vertexCount,
    };
    mesh.poses.set(posenum, cached);
  }

  return cached;
}

/**
 * FitzQuake/QuakeSpasm (r_alias.c): what R_SetupAliasFrame and
 * rSetupEntityTransform work out for one draw of one entity.
 * @see QuakeSpasm Quake/r_alias.c lerpdata_t
 */
export class LerpData {
  declare pose1: number;
  declare pose2: number;
  declare blend: number;
  declare origin: Float32Array;
  declare angles: Float32Array;

  constructor() {
    this.pose1 = 0;
    this.pose2 = 0;
    this.blend = 0;
    this.origin = new Float32Array(3);
    this.angles = new Float32Array(3);
  }
}

// The lerpdata of the entity rDrawAliasModel drew last; scene_passes.ts hands
// it to GL_DrawAliasShadow for the same entity (QS passes it on the stack).
export const aliasLerpData = new LerpData();

/**
 * The pose of a frame at an animation time in seconds, for an entity a CSQC
 * program drew with explicit frames: a frame group's pose is the time over
 * its interval, wrapped. A frame out of range is 0.
 * Deviation: the second frame's group length is its own (QSS takes the first
 * frame's).
 * @see Quakespasm-Spiked Quake/r_alias.c R_SetupAliasFrame
 */
function rExplicitPose(
  paliashdr: RenderAliasHeader,
  frame: number,
  time: number,
): number {
  return skelExplicitPose(paliashdr, frame, time);
}

// rSetupAliasFrame -- johnfitz -- rewritten to support lerping
//
// Ported from: QuakeSpasm r_alias.c. Deliberate deviation for r_lerpmodels
// (id's R_SetupAliasFrame picks one pose and draws it): blend from the
// previous pose to the new one over the frame's interval, 0.1 s for a
// single-pose frame. With r_lerpmodels 0, pose1 = pose2 = id's pose.
// QS takes currententity; this takes the entity as its first argument.
/** @see QuakeSpasm Quake/r_alias.c R_SetupAliasFrame */
export function rSetupAliasFrame(
  e: RenderEntity,
  paliashdr: RenderAliasHeader,
  frame: number,
  lerpdata: LerpData,
): void {
  const cl = rBound.rFrame;
  const time = cl != null ? cl.time : 0;

  if (frame >= paliashdr.numframes || frame < 0) {
    conDPrintf(
      "R_AliasSetupFrame: no such frame " + frame + " for '" +
        (e.model != null ? e.model.name : "") + "'\n",
    );
    frame = 0;
  }

  if ((e.lerpflags & LERP_EXPLICIT) !== 0) {
    lerpdata.pose1 = rExplicitPose(paliashdr, frame, e.frame1time);
    lerpdata.pose2 = rExplicitPose(paliashdr, e.frame2, e.frame2time);
    lerpdata.blend = e.lerpfrac;
    return;
  }

  let posenum: number;
  let numposes: number;
  const frameInfo = paliashdr.frames != null ?
    paliashdr.frames[frame] :
    undefined;
  if (frameInfo != null) {
    posenum = frameInfo.firstpose;
    numposes = frameInfo.numposes;
  } else {
    posenum = frame;
    numposes = 1;
  }

  if (numposes > 1) {
    e.lerptime = frameInfo!.interval; // numposes > 1 came from frameInfo
    posenum += ((time / e.lerptime) | 0) % numposes;
  } else {
    e.lerptime = 0.1;
  }

  if (posenum >= paliashdr.numposes) {
    posenum = 0;
  }

  // Not in QS: something that sets e.model directly (view.ts, temp_entities.ts)
  // doesn't set LERP_RESETANIM, and the stored poses would index the old
  // model. Don't lerp across a model change, as QS's model-change sites do.
  if (e._lerphdr !== paliashdr) {
    e._lerphdr = paliashdr;
    e.lerpflags |= LERP_RESETANIM;
  }

  if ((e.lerpflags & LERP_RESETANIM) !== 0) {
    //kill any lerp in progress
    e.lerpstart = 0;
    e.previouspose = posenum;
    e.currentpose = posenum;
    e.lerpflags &= ~LERP_RESETANIM;
  } else if (e.currentpose !== posenum) {
    // pose changed, start new lerp
    if ((e.lerpflags & LERP_RESETANIM2) !== 0) {
      //defer lerping one more time
      e.lerpstart = 0;
      e.previouspose = posenum;
      e.currentpose = posenum;
      e.lerpflags &= ~LERP_RESETANIM2;
    } else {
      e.lerpstart = time;
      e.previouspose = e.currentpose;
      e.currentpose = posenum;
    }
  }

  // QS sets MOD_NOLERP from a cvar callback when r_nolerp_list changes
  const model = e.model!; // C: currententity->model, never NULL when drawn
  if (
    model.extraFlagsList !== r_nolerp_list.string ||
    model.extraNoShadowList !== r_noshadow_list.string
  ) {
    modSetExtraFlags(model);
  }

  //set up values
  if (
    r_lerpmodels.value !== 0 &&
    !((model.flags & MOD_NOLERP) !== 0 && r_lerpmodels.value !== 2)
  ) {
    if ((e.lerpflags & LERP_FINISH) !== 0 && numposes === 1) {
      lerpdata.blend = clamp(
        (time - e.lerpstart) / (e.lerpfinish - e.lerpstart),
        0.0,
        1.0,
      );
    } else {
      lerpdata.blend = clamp((time - e.lerpstart) / e.lerptime, 0.0, 1.0);
    }
    if (lerpdata.blend === 1.0) {
      e.previouspose = e.currentpose;
    }
    lerpdata.pose1 = e.previouspose;
    lerpdata.pose2 = e.currentpose;
  } else {
    //don't lerp
    lerpdata.blend = 1;
    lerpdata.pose1 = posenum;
    lerpdata.pose2 = posenum;
  }
}

// rSetupEntityTransform -- johnfitz -- set up transform part of lerpdata
//
// Ported from: QuakeSpasm r_alias.c. Deliberate deviation for r_lerpmove:
// a MOVETYPE_STEP entity (LERP_MOVESTEP) slides from its last position to
// the new one over 0.1 s instead of jumping at each think. As in QS, the
// slide ends at lerpfinish instead when the server sends one (LERP_FINISH:
// a think interval other than 0.1 s; ICARO_EXT_LERPFINISH, or U_LERPFINISH
// in 666 and 999 demos).
/** @see QuakeSpasm Quake/r_alias.c R_SetupEntityTransform */
export function rSetupEntityTransform(
  e: RenderEntity,
  lerpdata: LerpData,
): void {
  // if LERP_RESETMOVE, kill any lerps in progress
  if ((e.lerpflags & LERP_RESETMOVE) !== 0) {
    e.movelerpstart = 0;
    vectorCopy(e.origin, e.previousorigin);
    vectorCopy(e.origin, e.currentorigin);
    vectorCopy(e.angles, e.previousangles);
    vectorCopy(e.angles, e.currentangles);
    e.lerpflags &= ~LERP_RESETMOVE;
  } else if (
    !vectorCompare(e.origin, e.currentorigin) ||
    !vectorCompare(e.angles, e.currentangles)
  ) {
    const cl = rBound.rFrame;
    // origin/angles changed, start new lerp
    e.movelerpstart = cl != null ? cl.time : 0;
    vectorCopy(e.currentorigin, e.previousorigin);
    vectorCopy(e.origin, e.currentorigin);
    vectorCopy(e.currentangles, e.previousangles);
    vectorCopy(e.angles, e.currentangles);
  }

  const cl = rBound.rFrame;
  //set up values
  if (
    r_lerpmove.value !== 0 && (cl == null || e !== cl.viewent) &&
    (e.lerpflags & LERP_MOVESTEP) !== 0
  ) {
    const time = cl != null ? cl.time : 0;
    let blend: number;
    if ((e.lerpflags & LERP_FINISH) !== 0) {
      blend = clamp(
        (time - e.movelerpstart) / (e.lerpfinish - e.movelerpstart),
        0.0,
        1.0,
      );
    } else {
      blend = clamp((time - e.movelerpstart) / 0.1, 0.0, 1.0);
    }

    //translation
    for (let i = 0; i < 3; i++) {
      lerpdata.origin[i] = e.previousorigin[i] +
        (e.currentorigin[i] - e.previousorigin[i]) * blend;
    }

    //rotation
    for (let i = 0; i < 3; i++) {
      let d = e.currentangles[i] - e.previousangles[i];
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      lerpdata.angles[i] = e.previousangles[i] + d * blend;
    }
  } else {
    //don't lerp
    vectorCopy(e.origin, lerpdata.origin);
    vectorCopy(e.angles, lerpdata.angles);
  }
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
): AliasMaterial {
  // Player skin textures are per-entity, not cached on the model
  if (playerSkinTexture != null) {
    // Cache the player material on the entity to avoid per-frame creation
    let playerMaterial = entity._playerMaterial;
    if (
      playerMaterial == null ||
      entity._playerSkinTexture !== playerSkinTexture ||
      playerMaterial.skinned !== (paliashdr.md5 != null)
    ) {
      if (playerMaterial != null) {
        playerMaterial.dispose();
      }

      playerMaterial = entity._playerMaterial = glRegisterCullMaterial(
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
      entity._playerSkinTexture = playerSkinTexture;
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
  entity: RenderEntity,
  base: AliasMaterial,
  blend: number,
): AliasMaterial {
  // _lerpbase is this file's own expando on the material
  let material = entity._aliasLerpMaterial as LerpMaterial | null | undefined;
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
    entity._aliasLerpMaterial = material;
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

/** @see QuakeSpasm Quake/r_alias.c R_DrawAliasModel */
export function rDrawAliasModel(
  entity: RenderEntity,
  paliashdr: RenderAliasHeader | null,
  shadedots: readonly number[] | null,
  shadecolor: ArrayLike<number> | undefined,
  shadevector: Float32Array | null = null,
): AliasMesh | null {
  if (!paliashdr || (!paliashdr.posedata && !paliashdr.md5)) {
    return null;
  }

  const lerpdata = aliasLerpData;
  rSetupAliasFrame(entity, paliashdr, entity.frame, lerpdata);
  rSetupEntityTransform(entity, lerpdata);
  const posenum = lerpdata.pose2;
  const pose1 = lerpdata.pose1;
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
  let geometry = entity ? entity._aliasGeo : null;
  if (geometry == null) {
    geometry = new THREE.BufferGeometry();
    if (entity != null) entity._aliasGeo = geometry;
  }

  // When pose or model changes, swap to the new template's shared attributes
  if (
    entity._aliasPosenum !== posenum || entity._aliasPose1 !== pose1 ||
    entity._aliasPaliashdr !== paliashdr
  ) {
    // Cull by a sphere that holds every pose (glAliasCullSphere), not
    // the one Three would compute from whichever pose came first. A
    // blend of two poses stays inside it too.
    const mesh = rMesh(paliashdr.mesh);
    if (
      entity._aliasPaliashdr !== paliashdr && mesh !== null &&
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

    entity._aliasPosenum = posenum;
    entity._aliasPose1 = pose1;
    entity._aliasPaliashdr = paliashdr;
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
  );
  const blend = r_lerpmodels.value !== 0 ? lerpdata.blend : 1.0;
  const material = entity != null ?
    rGetAliasLerpMaterial(entity, baseMaterial, blend) :
    baseMaterial;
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
  let mesh = entity ? entity._aliasMesh : null;
  if (mesh == null) {
    mesh = new THREE.Mesh(geometry, material);
    if (entity != null) entity._aliasMesh = mesh;
  } else {
    // Reuse existing mesh, update geometry and material if changed
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    if (mesh.material !== material) mesh.material = material;
  }
  // a program's pose can leave the sphere that holds the model's poses
  mesh.frustumCulled = programBones === null;

  // Apply entity transform — R_RotateForEntity equivalent
  if (entity) {
    // QS R_DrawAliasModel: R_RotateForEntity( lerpdata.origin, lerpdata.angles )
    mesh.position.set(
      lerpdata.origin[0],
      lerpdata.origin[1],
      lerpdata.origin[2],
    );

    {
      const yaw = lerpdata.angles[1] * _DEG2RAD;
      const pitch = -lerpdata.angles[0] * _DEG2RAD;
      const roll = lerpdata.angles[2] * _DEG2RAD;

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
    const entscale = entScaleDecode(entity.scale);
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
    } else if (cl !== null && entity === cl.viewent) {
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

// lerpdata is what rDrawAliasModel worked out for this entity this frame
// (alias_lerpdata): QS r_alias.c GL_DrawAliasShadow lerps the pose and the
// transform as the model does.
/** @see QuakeSpasm Quake/r_alias.c GL_DrawAliasShadow */
export function glDrawAliasShadow(
  entity: RenderEntity,
  paliashdr: RenderAliasHeader | null,
  lerpdata: LerpData,
  lightspot: ArrayLike<number>,
  shadevector: ArrayLike<number>,
): QuakeObject3D<THREE.Mesh> | null {
  if (
    paliashdr == null || (paliashdr.posedata == null && paliashdr.md5 == null)
  ) return null;

  const template = glDrawAliasFrame(paliashdr, lerpdata.pose2);
  if (template == null) return null;
  const template1 = lerpdata.pose1 === lerpdata.pose2 ?
    template :
    glDrawAliasFrame(paliashdr, lerpdata.pose1);
  if (template1 == null) return null;

  const lheight = entity.origin[2] - lightspot[2];
  const height = -lheight + 1.0;

  // Get or create shadow geometry for this entity
  let shadowGeo = entity._aliasShadowGeo;
  let shadowPosArray = entity._aliasShadowPosArray!; // set with _aliasShadowGeo

  // the index too: an .mdl and its MD5 replacement can have as many vertices
  if (
    shadowGeo == null ||
    entity._aliasShadowVertCount !== template.vertexCount ||
    shadowGeo.index !== template.indexAttr
  ) {
    // The renderer keeps a geometry's GL buffers until dispose()
    if (shadowGeo != null) shadowGeo.dispose();

    shadowPosArray = new Float32Array(template.vertexCount * 3);
    shadowGeo = new THREE.BufferGeometry();
    shadowGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(shadowPosArray, 3),
    );
    shadowGeo.setIndex(template.indexAttr);
    entity._aliasShadowGeo = shadowGeo;
    entity._aliasShadowPosArray = shadowPosArray;
    entity._aliasShadowVertCount = template.vertexCount;
  }

  // Project vertices onto ground plane (same as C code)
  const srcPos = template.posAttr.array;
  const srcPos1 = template1.posAttr.array;
  const blend = lerpdata.blend;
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
  let shadowMesh = entity._aliasShadowMesh;
  if (shadowMesh == null) {
    shadowMesh = new THREE.Mesh(shadowGeo, _getShadowMaterial());
    // Its vertices move every frame with the light and the ground, and
    // Three would cull it by the sphere of the first frame's shadow.
    shadowMesh.frustumCulled = false;
    entity._aliasShadowMesh = shadowMesh;
  } else {
    if (shadowMesh.geometry !== shadowGeo) shadowMesh.geometry = shadowGeo;
  }

  // Apply same transform as entity (R_RotateForEntity equivalent)
  shadowMesh.position.set(
    lerpdata.origin[0],
    lerpdata.origin[1],
    lerpdata.origin[2],
  );

  {
    const yaw = lerpdata.angles[1] * _DEG2RAD;
    const pitch = -lerpdata.angles[0] * _DEG2RAD;
    const roll = lerpdata.angles[2] * _DEG2RAD;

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
