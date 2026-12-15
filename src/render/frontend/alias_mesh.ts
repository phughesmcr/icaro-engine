// Origin: WinQuake/gl_mesh.c; QuakeSpasm Quake/r_alias.c
// GL_MakeAliasModelDisplayLists and BuildTris in the core front-end
// (docs/design/stage-6-contracts.md, AliasMeshDesc): an .mdl's strips and
// fans, its poses' vertexes in their order, and the streams the backend makes
// the model's mesh from (SceneResources.createAliasMesh). Moved from
// render/mesh.ts.

import {
  POSEVERT_MISSING,
  type SceneResources,
} from "../../platform/ports/scene_port.ts";
import { AliasHdr } from "../../sim/model/types.ts";
import type { Model, MTriangle, STVert } from "../../sim/model/types.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";

// ALIAS MODEL DISPLAY LIST GENERATION

let paliashdr: AliasHdr = new AliasHdr(); // AliasHdr *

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
 * Meshes an alias model as GL_MakeAliasModelDisplayLists does (the command
 * list and the poses' vertexes in its order, on the header), then gives the
 * backend its streams: the triangle list and uvs the command list makes, the
 * poses' packed vertexes and the sphere that holds them. Returns the mesh
 * handle, which it also sets on the header.
 *
 * Deviation from the contract (docs/design/stage-6-contracts.md,
 * AliasMeshDesc): an .mdl's poses go to the backend as the packed bytes the
 * header keeps, not as float positions and normals, and the backend decodes a
 * pose the first time it is drawn. Every pose of lq_e1m1's models as floats
 * is about 26 MB, of which a second of play draws under 2%.
 * @see WinQuake/gl_mesh.c GL_MakeAliasModelDisplayLists
 */
export function aliasMakeDisplayLists(
  resources: SceneResources,
  m: Model,
  hdr: AliasHdr,
): number {
  paliashdr = hdr;
  pheader = hdr;
  // modLoadAliasModel sets these three when it builds display lists
  triangles = hdr.triangles!;
  stverts = hdr.stverts!;
  poseverts = hdr.poseverts as Uint8Array[];

  // Build command lists from scratch
  conPrintf("meshing %s...\n", m.name);
  buildTris();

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

  const cullCenter = new Float64Array(3);
  const cullRadius = aliasCullSphere(paliashdr, cullCenter);
  const handle = resources.createAliasMesh({
    kind: "mdl",
    numVerts: numorder,
    numPoses: posedata.length,
    indices: commandTriangles(paliashdr.commands, numorder),
    uv: commandUVs(paliashdr.commands, numorder),
    poses: posedata,
    scale: paliashdr.scale,
    scaleOrigin: paliashdr.scaleOrigin,
    cullCenter,
    cullRadius,
  });
  hdr.mesh = handle;
  return handle;
}

// Shared buffers for int-to-float bit casting
const _castIntBuf = new Int32Array(1);
const _castFloatView = new Float32Array(_castIntBuf.buffer);

/**
 * The triangle list of a command list of `numVerts` vertexes: its strips and
 * fans as triangles, wound the other way for three.js's front faces.
 * @see QuakeSpasm Quake/r_alias.c GL_DrawAliasFrame
 */
export function commandTriangles(
  cmds: ArrayLike<number>,
  numVerts: number,
): Uint32Array {
  let count3 = 0;
  for (let c = 0; cmds[c] !== 0; c += 1 + Math.abs(cmds[c]) * 2) {
    count3 += (Math.abs(cmds[c]) - 2) * 3;
  }
  const indices = new Uint32Array(count3);
  let n = 0;
  let cmdIndex = 0;
  let firstVertex = 0;
  while (true) {
    let count = cmds[cmdIndex++];
    if (count === 0) break;
    const isStrip = count > 0;
    if (count < 0) count = -count;
    cmdIndex += count * 2;
    if (isStrip) {
      for (let i = 2; i < count; i++) {
        if (i & 1) {
          indices[n++] = firstVertex + i - 1;
          indices[n++] = firstVertex + i;
          indices[n++] = firstVertex + i - 2;
        } else {
          indices[n++] = firstVertex + i - 2;
          indices[n++] = firstVertex + i;
          indices[n++] = firstVertex + i - 1;
        }
      }
    } else {
      for (let i = 2; i < count; i++) {
        indices[n++] = firstVertex;
        indices[n++] = firstVertex + i;
        indices[n++] = firstVertex + i - 1;
      }
    }
    firstVertex += count;
  }
  if (firstVertex !== numVerts) {
    throw new RangeError(
      "commandTriangles: " + firstVertex + " vertexes, not " + numVerts,
    );
  }
  return indices;
}

/**
 * The s and t of each vertex of a command list of `numVerts` vertexes.
 * @see QuakeSpasm Quake/r_alias.c GL_DrawAliasFrame
 */
export function commandUVs(
  cmds: ArrayLike<number>,
  numVerts: number,
): Float32Array {
  const uv = new Float32Array(numVerts * 2);
  let n = 0;
  let cmdIndex = 0;
  while (true) {
    let count = cmds[cmdIndex++];
    if (count === 0) break;
    if (count < 0) count = -count;
    for (let i = 0; i < count; i++) {
      // s/t are stored as the int bits of a float
      _castIntBuf[0] = cmds[cmdIndex++];
      uv[n++] = _castFloatView[0];
      _castIntBuf[0] = cmds[cmdIndex++];
      uv[n++] = _castFloatView[0];
    }
  }
  return uv;
}

/**
 * Not in the C: GL draws every alias model it is given and lets the hardware
 * clip it. Three.js frustum-culls a mesh by its geometry's bounding sphere,
 * which it computes once from the first pose it sees, so a later pose that
 * reaches outside it (an arm swing, a death fall) could be culled at the
 * screen edge. Work out one sphere, in model space, that holds every vertex
 * of every pose; the backend gives it to the entity's geometry.
 */
function aliasCullSphere(hdr: AliasHdr, center: Float64Array): number {
  const scale = hdr.scale;
  const origin = hdr.scaleOrigin;
  const posedata = hdr.posedata!; // aliasMakeDisplayLists set it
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
    center.fill(0);
    return 0;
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

  center[0] = cx;
  center[1] = cy;
  center[2] = cz;
  return Math.sqrt(radiusSq);
}
