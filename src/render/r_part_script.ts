// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * Draws the scripted particles of core/client/part_script.ts: a billboard for
 * each, a streak along its velocity, or a quad flat in the world, built on the
 * CPU as QSS builds them. One mesh for the soft balls of the `r_part` types,
 * one for the effectinfo atlas's alpha and additive types (one premultiplied
 * blend draws both) and one for its "invmod" ones.
 */

import * as THREE from "three";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import {
  particles,
  pscriptEnsureConfigs,
  pscriptGeneration,
  pscriptRunParticleWeather,
  pscriptUpdateParticles,
} from "../core/client/part_script.ts";
import { decals, MAX_SCRIPT_DECALS } from "../core/client/part_decal.ts";
import { runSurfaceEmitters } from "../core/client/part_surface.ts";
import type { ParticleType } from "../core/client/part_type.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import {
  GL_CreateAtlasParticleMaterial,
  GL_CreateBeamParticleMaterial,
  GL_CreateScriptParticleMaterial,
} from "./gl_materials.ts";
import { Image_FindExternal, Image_LoadExternal } from "../core/draw/image.ts";
import { conDPrintf } from "../core/common/con_print.ts";
import { r_origin, vpn, vright, vup } from "../core/draw/render.ts";
import { srgbToLinear } from "./r_part.ts";
import { r_state } from "./r_state.ts";

/** ParticleSink.particleWeather */
export function R_ParticleWeather(
  mins: Float32Array,
  maxs: Float32Array,
  dir: Float32Array,
  count: number,
  colour: number,
  effect: "rain" | "snow",
): void {
  const cl = r_bound.r_frame;
  if (cl === null) return;
  pscriptRunParticleWeather(
    r_bound.r_world?.worldmodel ?? null,
    mins,
    maxs,
    dir,
    count,
    colour,
    effect,
    cl.time,
  );
}

/** The meshes, in drawing order: darkening first, as QSS sorts them */
const INVMOD = 0, BALL = 1, ATLAS = 2, BEAM = 3;

interface Batch {
  /** the quads a particle batch has room for; unused by decals */
  quads: number;
  mesh: THREE.Mesh;
  position: THREE.BufferAttribute;
  tint: THREE.BufferAttribute;
  uv: THREE.BufferAttribute;
  /** quads written this frame */
  count: number;
}

const batches: (Batch | null)[] = [null, null, null, null];
/** The decals' triangles, by the same kinds */
const decalBatches: (Batch | null)[] = [null, null, null];

/** particles/particlefont, once loaded */
let atlas: THREE.DataTexture | null = null;
/** the configs the atlas was last asked for with */
let atlasGeneration = -1;
const atlasMaterials: ReturnType<typeof GL_CreateAtlasParticleMaterial>[] = [];

async function loadAtlas(): Promise<void> {
  const file = Image_FindExternal("particles/particlefont");
  const image = file === null ? null : await Image_LoadExternal(file);
  if (image === null) return;
  const texture = new THREE.DataTexture(
    image.data,
    image.width,
    image.height,
    THREE.RGBAFormat,
  );
  // as QSS: filtered, and without mipmaps, which would mix the pictures
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping; // a beam's s runs on past it
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  atlas?.dispose();
  atlas = texture;
  for (const m of atlasMaterials) m.setMap(texture);
}

const isAtlas = (kind: number) => kind === INVMOD || kind === ATLAS;

/** The quads the batches have room for, which doubles as more are live */
let quadRoom = 1024;

/** The room a batch needs now: never more than the pool holds */
function quadsNeeded(): number {
  while (quadRoom < particles.count) quadRoom *= 2;
  return Math.min(quadRoom, particles.capacity);
}

/** A batch's buffers for `max` quads */
function quadBuffers(kind: number, max: number): Omit<Batch, "mesh"> & {
  geometry: THREE.BufferGeometry;
} {
  const uvs = new Float32Array(max * 8);
  // past 65536 corners a short can't name them
  const index = max * 4 <= 65536 ?
    new Uint16Array(max * 6) :
    new Uint32Array(max * 6);
  for (let n = 0; n < max; n++) {
    uvs.set([0, 0, 0, 1, 1, 1, 1, 0], n * 8);
    const v = n * 4;
    index.set([v, v + 1, v + 2, v, v + 2, v + 3], n * 6);
  }
  const position = new THREE.BufferAttribute(new Float32Array(max * 12), 3);
  const tint = new THREE.BufferAttribute(new Float32Array(max * 16), 4);
  const uv = new THREE.BufferAttribute(uvs, 2);
  position.setUsage(THREE.DynamicDrawUsage);
  tint.setUsage(THREE.DynamicDrawUsage);
  // the untextured kinds keep the corners' uvs set above
  if (isAtlas(kind)) uv.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("tint", tint);
  geometry.setAttribute("uv", uv);
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return { geometry, position, tint, uv, count: 0, quads: max };
}

function quadMesh(
  kind: number,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = kind;
  return mesh;
}

/** The quads' buffers, made when the first particle of a kind is drawn */
function createBatch(kind: number): Batch {
  let material: MeshBasicNodeMaterial;
  if (kind === BALL) material = GL_CreateScriptParticleMaterial();
  else if (kind === BEAM) material = GL_CreateBeamParticleMaterial();
  else {
    const made = GL_CreateAtlasParticleMaterial(atlas!, kind === INVMOD);
    atlasMaterials.push(made);
    material = made.material;
  }
  const { geometry, ...buffers } = quadBuffers(kind, quadsNeeded());
  return { mesh: quadMesh(kind, geometry, material), ...buffers };
}

/**
 * Gives a batch room for what is live, or no more than a lowered pool holds.
 * Its mesh is new, over the old material.
 */
function fitBatch(batch: Batch, kind: number, quads: number): void {
  if (batch.quads === quads) return;
  const { mesh } = batch;
  mesh.removeFromParent();
  mesh.geometry.dispose();
  const { geometry, ...buffers } = quadBuffers(kind, quads);
  Object.assign(batch, buffers);
  batch.mesh = quadMesh(kind, geometry, mesh.material as THREE.Material);
}

/** The triangles' buffers, made when the first decal of a kind is drawn */
function createDecalBatch(kind: number): Batch {
  const max = MAX_SCRIPT_DECALS;
  const position = new THREE.BufferAttribute(new Float32Array(max * 9), 3);
  const tint = new THREE.BufferAttribute(new Float32Array(max * 12), 4);
  const uv = new THREE.BufferAttribute(new Float32Array(max * 6), 2);
  position.setUsage(THREE.DynamicDrawUsage);
  tint.setUsage(THREE.DynamicDrawUsage);
  uv.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("tint", tint);
  geometry.setAttribute("uv", uv);

  let material: MeshBasicNodeMaterial;
  if (kind === BALL) material = GL_CreateScriptParticleMaterial();
  else {
    const made = GL_CreateAtlasParticleMaterial(atlas!, kind === INVMOD);
    atlasMaterials.push(made);
    material = made.material;
  }
  // over the surface it lies on
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -1;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  // under the particles
  mesh.renderOrder = kind - decalBatches.length;
  return { mesh, position, tint, uv, count: 0, quads: 0 };
}

/**
 * Decal `n` as the batch's next triangle
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddClippedDecal
 */
function writeDecal(batch: Batch, kind: number, n: number): void {
  const d = decals;
  const t = d.type[n]!;
  const triangle = batch.count++;
  vertices = batch.position.array as Float32Array;
  const origin = d.entity[n]?.origin;
  const uvs = batch.uv.array;
  const atlased = isAtlas(kind);
  for (let i = 0; i < 3; i++) {
    const v = n * 9 + i * 3;
    corner(
      triangle * 3 + i,
      d.vertex[v] + (origin?.[0] ?? 0),
      d.vertex[v + 1] + (origin?.[1] ?? 0),
      d.vertex[v + 2] + (origin?.[2] ?? 0),
    );
    uvs[triangle * 6 + i * 2] = d.texcoord[n * 6 + i * 2];
    uvs[triangle * 6 + i * 2 + 1] = d.texcoord[n * 6 + i * 2 + 1];
    // premultiplied, the corner's share is of the whole colour
    const fade = Math.max(0, d.fade[n * 3 + i]);
    tint(
      batch,
      triangle * 12 + i * 4,
      1,
      d.rgba,
      n * 4,
      atlased,
      t.blend !== "alpha",
      atlased ? fade : 1,
    );
    if (!atlased) batch.tint.array[triangle * 12 + i * 4 + 3] *= fade;
  }
}

/** The positions of the batch being written */
let vertices: Float32Array = new Float32Array(0);

function corner(
  v: number,
  x: number,
  y: number,
  z: number,
): void {
  vertices[v * 3] = x;
  vertices[v * 3 + 1] = y;
  vertices[v * 3 + 2] = z;
}

/**
 * A streak from `length` behind the particle to `length` ahead of it.
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddTSparkParticle
 */
function spark(n: number, v: number): void {
  const p = particles;
  const t = p.type[n]!;
  const o = n * 3;
  const half = p.scale[n] * 0.5;

  const vx = p.vel[o], vy = p.vel[o + 1], vz = p.vel[o + 2];
  const speed = Math.hypot(vx, vy, vz);
  const inv = speed > 0 ? 1 / speed : 0;
  let length = t.stretch < 0 ? -t.stretch : speed * t.stretch;
  if (length < half * t.minStretch) length = half * t.minStretch;

  for (let end = 0; end < 2; end++) {
    const s = end === 0 ? -length : length;
    const x = p.org[o] + vx * inv * s;
    const y = p.org[o + 1] + vy * inv * s;
    const z = p.org[o + 2] + vz * inv * s;
    // across: perpendicular to the line of sight and the velocity
    const ex = r_origin[0] - x, ey = r_origin[1] - y, ez = r_origin[2] - z;
    let cx = ey * vz - ez * vy;
    let cy = ez * vx - ex * vz;
    let cz = ex * vy - ey * vx;
    const len = Math.hypot(cx, cy, cz);
    const k = len > 0 ? half / len : 0;
    cx *= k;
    cy *= k;
    cz *= k;
    const side = end === 0 ? 1 : -1;
    corner(v + end * 2, x - cx * side, y - cy * side, z - cz * side);
    corner(v + end * 2 + 1, x + cx * side, y + cy * side, z + cz * side);
  }
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c R_AddTexturedParticle */
function billboard(n: number, v: number): void {
  const p = particles;
  const t = p.type[n]!;
  const o = n * 3;
  const ox = p.org[o], oy = p.org[o + 1], oz = p.org[o + 2];

  let scale = p.scale[n] * 0.25;
  if (t.scaleFactor !== 1) {
    // grows with distance, by 1 - scalefactor of the way
    const depth = (ox - r_origin[0]) * vpn[0] + (oy - r_origin[1]) * vpn[1] +
      (oz - r_origin[2]) * vpn[2];
    const s = depth * p.scale[n] * (1 - t.scaleFactor) +
      p.scale[n] * t.scaleFactor * 250;
    scale = s < 20 ? 0.25 : 0.25 + s * 0.001;
  }

  // QSS draws these along 1.5 times the view's axes
  const x = Math.sin(p.angle[n]) * scale * 1.5;
  const y = Math.cos(p.angle[n]) * scale * 1.5;
  const rx = vright[0], ry = vright[1], rz = vright[2];
  const ux = vup[0], uy = vup[1], uz = vup[2];
  corner(v, ox - x * rx - y * ux, oy - x * ry - y * uy, oz - x * rz - y * uz);
  corner(
    v + 1,
    ox - y * rx + x * ux,
    oy - y * ry + x * uy,
    oz - y * rz + x * uz,
  );
  corner(
    v + 2,
    ox + x * rx + y * ux,
    oy + x * ry + y * uy,
    oz + x * rz + y * uz,
  );
  corner(
    v + 3,
    ox + y * rx - x * ux,
    oy + y * ry - x * uy,
    oz + y * rz - x * uz,
  );
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c R_AddUnclippedDecal */
function flat(n: number, v: number): void {
  const p = particles;
  const o = n * 3;
  const ox = p.org[o], oy = p.org[o + 1], oz = p.org[o + 2];
  const x = Math.sin(p.angle[n]) * p.scale[n];
  const y = Math.cos(p.angle[n]) * p.scale[n];
  corner(v, ox - x, oy - y, oz);
  corner(v + 1, ox - y, oy + x, oz);
  corner(v + 2, ox + x, oy + y, oz);
  corner(v + 3, ox + y, oy - x, oz);
}

/** Particle `n` as the batch's next quad */
function write(batch: Batch, kind: number, n: number): void {
  const p = particles;
  const t = p.type[n]!;
  const quad = batch.count++;
  vertices = batch.position.array as Float32Array;
  if (t.spark) spark(n, quad * 4);
  else if (t.flat) flat(n, quad * 4);
  else billboard(n, quad * 4);

  const atlased = isAtlas(kind);
  tint(batch, quad * 16, 4, particles.rgba, n * 4, atlased, t.blend === "add");
  if (atlased) {
    const s1 = t.s1 + p.tex[n], s2 = t.s2 + p.tex[n];
    setUvs(batch, quad, s1, s2, t);
  }
}

/** The quad's s from its first two corners to its last two */
function setUvs(
  batch: Batch,
  quad: number,
  s1: number,
  s2: number,
  t: ParticleType,
): void {
  const uvs = batch.uv.array;
  const u = quad * 8;
  uvs[u] = s1;
  uvs[u + 1] = t.t1;
  uvs[u + 2] = s1;
  uvs[u + 3] = t.t2;
  uvs[u + 4] = s2;
  uvs[u + 5] = t.t2;
  uvs[u + 6] = s2;
  uvs[u + 7] = t.t1;
}

/** A colour channel as GL takes it, clamped as ramps and deltas leave it */
function byte(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
}

/** Colours `corners` corners from float `at` as the colour at `c` of `rgba` */
function tint(
  batch: Batch,
  at: number,
  corners: number,
  rgba: Float32Array,
  c: number,
  premultiply: boolean,
  add: boolean,
  fade = 1,
): void {
  let r = srgbToLinear[byte(rgba[c])];
  let g = srgbToLinear[byte(rgba[c + 1])];
  let b = srgbToLinear[byte(rgba[c + 2])];
  let a = Math.max(0, Math.min(rgba[c + 3], 1));
  if (premultiply) {
    // an alpha of 0 adds
    r *= a;
    g *= a;
    b *= a;
    if (add) a = 0;
    r *= fade;
    g *= fade;
    b *= fade;
    a *= fade;
  }
  const colours = batch.tint.array;
  for (let i = at; i < at + corners * 4; i += 4) {
    colours[i] = r;
    colours[i + 1] = g;
    colours[i + 2] = b;
    colours[i + 3] = a;
  }
}

/**
 * The two corners of one end of a beam, across its direction there and the
 * line of sight. The direction is from `from`, kept for when that particle
 * has died.
 */
function beamEnd(v: number, n: number, from: number, side: number): void {
  const p = particles;
  const o = n * 3;
  const x = p.org[o], y = p.org[o + 1], z = p.org[o + 2];
  if (from >= 0) {
    const f = from * 3;
    const dx = x - p.org[f], dy = y - p.org[f + 1], dz = z - p.org[f + 2];
    const k = 1 / (Math.hypot(dx, dy, dz) || 1);
    p.beamDir[o] = dx * k;
    p.beamDir[o + 1] = dy * k;
    p.beamDir[o + 2] = dz * k;
  }
  const dx = p.beamDir[o], dy = p.beamDir[o + 1], dz = p.beamDir[o + 2];
  const ex = r_origin[0] - x, ey = r_origin[1] - y, ez = r_origin[2] - z;
  const cx = dy * ez - dz * ey;
  const cy = dz * ex - dx * ez;
  const cz = dx * ey - dy * ex;
  const len = Math.hypot(cx, cy, cz);
  const k = len > 0 ? side * p.scale[n] / len : 0;
  corner(v, x + cx * k, y + cy * k, z + cz * k);
  corner(v + 1, x - cx * k, y - cy * k, z - cz * k);
}

/**
 * The strip from particle `n` to the next of its beam
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_DrawParticleBeam
 */
function writeBeam(
  batch: Batch,
  kind: number,
  n: number,
  next: number,
  time: number,
): void {
  const p = particles;
  const t = p.type[n]!;
  const quad = batch.count++;
  vertices = batch.position.array as Float32Array;
  beamEnd(quad * 4, next, n, -1);
  beamEnd(quad * 4 + 2, n, p.beamPrev[n], 1);

  // as QSS, a beam's colour isn't multiplied by its alpha, even to add
  tint(batch, quad * 16, 2, p.rgba, next * 4, false, false);
  tint(batch, quad * 16 + 8, 2, p.rgba, n * 4, false, false);
  if (isAtlas(kind)) {
    // along the beam: s repeats across the whole atlas, not the type's cell
    const s1 = p.beamS[next] * p.angle[next] + time * p.spin[next];
    const s2 = p.beamS[n] * p.angle[n] + time * p.spin[n];
    setUvs(batch, quad, s1, s2, t);
  }
}

function upload(attribute: THREE.BufferAttribute, length: number): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, length);
  attribute.needsUpdate = true;
}

/** The batch a type is drawn in, loading the atlas its first one needs */
function batchKind(t: ParticleType): number {
  if (!t.atlas) return BALL;
  if (atlasGeneration !== pscriptGeneration()) {
    atlasGeneration = pscriptGeneration();
    loadAtlas().catch((e) => conDPrintf("particlefont: %s\n", String(e)));
  }
  // without the atlas yet, or at all, a ball
  if (atlas === null) return BALL;
  return t.blend === "invmod" ? INVMOD : ATLAS;
}

/**
 * The client time the particles were last moved to
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles `oldtime`
 */
let oldTime = 0;

/**
 * Moves the scripted particles on to the client's time and draws them. Drawing
 * the same time again, as timerefresh does, moves nothing.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles
 */
export function R_DrawScriptParticles(scene: THREE.Scene | null): void {
  const cl = r_bound.r_frame;
  if (cl === null || scene === null) return;

  const world = r_bound.r_world?.worldmodel ?? null;
  const frametime = Math.max(0, Math.min(cl.time - oldTime, 1));
  oldTime = cl.time;
  if (world !== null) {
    // loaded with the map, so that its first temp entity has them
    pscriptEnsureConfigs(world);
    const { r_framecount } = r_state;
    runSurfaceEmitters(world, frametime, cl.time, r_framecount, r_origin);
  }
  pscriptUpdateParticles(world, frametime, cl.time);

  const quads = quadsNeeded();
  for (let kind = 0; kind < batches.length; kind++) {
    const batch = batches[kind];
    if (batch === null) continue;
    fitBatch(batch, kind, quads);
    batch.count = 0;
  }
  for (const batch of decalBatches) {
    if (batch !== null) batch.count = 0;
  }
  for (let n = 0; n < decals.count; n++) {
    const kind = batchKind(decals.type[n]!);
    writeDecal(decalBatches[kind] ??= createDecalBatch(kind), kind, n);
  }
  for (let n = 0; n < particles.count; n++) {
    const t = particles.type[n]!;
    let kind = batchKind(t);
    if (!t.beam) {
      write(batches[kind] ??= createBatch(kind), kind, n);
      continue;
    }
    const next = particles.beamNext[n];
    if (next < 0) continue;
    if (kind === BALL) kind = BEAM;
    writeBeam(batches[kind] ??= createBatch(kind), kind, n, next, cl.time);
  }

  for (let kind = 0; kind < batches.length; kind++) {
    const batch = batches[kind];
    if (batch === null || !show(scene, batch, 4)) continue;
    batch.mesh.geometry.setDrawRange(0, batch.count * 6);
  }
  for (const batch of decalBatches) {
    if (batch === null || !show(scene, batch, 3)) continue;
    batch.mesh.geometry.setDrawRange(0, batch.count * 3);
  }
}

/**
 * Uploads what was written and puts the batch in the scene, or takes an empty
 * one out. `corners` a primitive.
 */
function show(scene: THREE.Scene, batch: Batch, corners: number): boolean {
  const count = batch.count * corners;
  if (count === 0) {
    if (batch.mesh.parent !== null) scene.remove(batch.mesh);
    return false;
  }
  upload(batch.position, count * 3);
  upload(batch.tint, count * 4);
  // the untextured quads' uvs don't change
  if (batch.uv.usage === THREE.DynamicDrawUsage) upload(batch.uv, count * 2);
  if (batch.mesh.parent !== scene) scene.add(batch.mesh);
  return true;
}
