// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * Draws the scripted particles of core/client/part_script.ts: a billboard for
 * each, a streak along its velocity, or a quad flat in the world, built on the
 * CPU as QSS builds them. One mesh holds the particles and one the decals, each
 * drawn in a group for every "look": a picture and how it is blended.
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
import { decals } from "../core/client/part_decal.ts";
import { runSurfaceEmitters } from "../core/client/part_surface.ts";
import {
  type ParticleType,
  pscriptEnterRunList,
  runList,
} from "../core/client/part_type.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import { glCreateScriptParticleMaterial } from "./gl_materials.ts";
import {
  Image_FindExternal,
  Image_LoadExternal,
  QSS_IMAGE_EXTENSIONS,
} from "../core/draw/image.ts";
import { conDPrintf } from "../core/common/con_print.ts";
import { r_origin, r_refdef, vpn, vright, vup } from "../core/draw/render.ts";
import { vidState } from "../platform/vid_state.ts";
import { rAddLast, srgbToLinear } from "./r_part.ts";
import { rState } from "./r_state.ts";

/** ParticleSink.particleWeather */
export function rParticleWeather(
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

/** The pictures QSS makes up, besides the ball and the beam */
type MadeUp = "fuzzy" | "classic" | "white" | "fan";

/** A picture a particle type names, loaded or on its way */
interface Picture {
  name: string;
  nearest: boolean;
  texture: THREE.Texture | null;
}

/** What types that look alike are drawn with */
interface Look {
  /** the type's picture, or "" */
  name: string;
  nearest: boolean;
  blend: ParticleType["blend"];
  premultiply: boolean;
  /** what stands in for a picture it has none of */
  fallback: "ball" | "beam" | MadeUp;
  /** QSS's drawing order: what darkens, then what covers, then what adds */
  sort: number;
  picture: Picture | null;
}

const looks: Look[] = [];
const lookKeys = new Map<string, number>();
const pictures = new Map<string, Picture>();
/** the configs the pictures were last asked for with */
let pictureGeneration = -1;

const SORT = {
  subtract: 0,
  invmoda: 0,
  invmodc: 0,
  blend: 1,
  blendcolour: 1,
  adda: 2,
  addc: 2,
  premul: 2,
} as const;

function pictureOf(name: string, nearest: boolean): Picture | null {
  if (name === "") return null;
  const key = (nearest ? "nearest " : "") + name;
  let picture = pictures.get(key);
  if (picture === undefined) {
    picture = { name, nearest, texture: null };
    pictures.set(key, picture);
    loadPicture(picture);
  }
  return picture;
}

/**
 * Loads a picture's file. What it had stays drawn until the new one is here,
 * and a picture of the same size goes into the same texture.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_LoadTexture
 * @see Quakespasm-Spiked Quake/image.c Image_LoadImage
 */
function loadPicture(picture: Picture): void {
  const { name } = picture;
  const base = name.slice(name.lastIndexOf("/") + 1);
  const find = (path: string) => Image_FindExternal(path, QSS_IMAGE_EXTENSIONS);
  const file = find("textures/" + name) ?? find("textures/" + base) ??
    find(name);
  if (file === null) {
    picture.texture?.dispose();
    picture.texture = null;
    return;
  }
  Image_LoadExternal(file).then((image) => {
    if (image === null) return;
    const { data, width, height } = image;
    const old = picture.texture;
    const size = old?.image as { width: number; height: number } | undefined;
    if (old !== null && size?.width === width && size.height === height) {
      old.image = { data, width, height };
      old.needsUpdate = true;
      return;
    }
    picture.texture = dataTexture(data, width, height, picture.nearest);
    old?.dispose();
  }).catch((e) => conDPrintf("%s: %s\n", file, String(e)));
}

/** As QSS uploads a particle's picture: repeating, and without mipmaps */
function dataTexture(
  data: Uint8Array,
  width: number,
  height: number,
  nearest: boolean,
): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    data,
    width,
    height,
    THREE.RGBAFormat,
  );
  const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  texture.magFilter = filter;
  texture.minFilter = filter;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** The fuzzy dot's alpha out of 9, by columns */
const FUZZY = "0000000000000000" +
  "0000100010010000" +
  "0001111131121000" +
  "0001111444542110" +
  "0011655868363210" +
  "0015675688833100" +
  "0001689999463100" +
  "0021779999531000" +
  "0024689999861000" +
  "0022356898844100" +
  "0012418788654100" +
  "0111781675471000" +
  "0121151343110000" +
  "0000011111000000" +
  "0000000010000000" +
  "0000000000000000";

const madeUps = new Map<MadeUp, THREE.DataTexture>();

/** QSS's pictures for a type whose own isn't there */
function madeUp(kind: MadeUp): THREE.DataTexture {
  let picture = madeUps.get(kind);
  if (picture !== undefined) return picture;
  const size = kind === "white" ? 4 : kind === "fuzzy" ? 16 : 64;
  const data = new Uint8Array(size * size * 4).fill(255);
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      const at = (y * size + x) * 4;
      if (kind === "fuzzy") {
        data[at + 3] = Number(FUZZY[x * 16 + y]) * 255 / 9;
      } else if (kind === "classic") {
        // the classic dot, in the picture's top left quarter
        const r = Math.min((x - 16) ** 2 + (y - 16) ** 2, 255);
        data[(x * size + y) * 4 + 3] = Math.min(8 * (255 - r), 255);
      } else if (kind === "fan") {
        // bright at the first corner, fading to nothing across the middle
        const d = Math.trunc(256 * (1 - (x + y) / (size / 2 - 1)));
        data.fill(Math.max(0, Math.min(d, 255)), at, at + 3);
        data[at + 3] = Math.max(0, Math.min(d, 255)) >> 1;
      }
    }
  }
  picture = dataTexture(data, size, size, false);
  madeUps.set(kind, picture);
  return picture;
}

/** The index of the type's look, kept on the type */
function lookOf(t: ParticleType): number {
  if (t.look >= 0) return t.look;
  const name = t.texture;
  let fallback: Look["fallback"] = "fuzzy";
  if (t.shape === "spark") fallback = "white";
  else if (t.beam) fallback = "beam";
  else if (t.shape === "sparkfan") fallback = "fan";
  else if (name.includes("classicparticle")) fallback = "classic";
  else if (
    t.shape === "texturedspark" || name.includes("glow") ||
    name.includes("ball")
  ) fallback = "ball";
  const key = `${name}|${t.nearest}|${t.blend}|${t.premul}|${fallback}`;
  let l = lookKeys.get(key);
  if (l === undefined) {
    l = looks.length;
    const look: Look = {
      name,
      nearest: t.nearest,
      blend: t.blend,
      premultiply: t.premul !== 0,
      fallback,
      sort: SORT[t.blend],
      picture: pictureOf(name, t.nearest),
    };
    looks.push(look);
    lookKeys.set(key, l);
  }
  t.look = l;
  return l;
}

/** Looks the pictures up again, for the files of the new configs and map */
function reloadPictures(): void {
  for (const picture of pictures.values()) loadPicture(picture);
}

interface Group {
  start: number;
  count: number;
  materialIndex: number;
}

/** A mesh of the particles or of the decals */
interface Batch {
  /** indices or corners a quad or a triangle is drawn with */
  /** the quads the particles have room for; unused by decals */
  quads: number;
  mesh: THREE.Mesh;
  position: THREE.BufferAttribute;
  tint: THREE.BufferAttribute;
  uv: THREE.BufferAttribute;
  /** primitives written this frame */
  count: number;
  /** the materials drawn so far, and what each was made from */
  readonly materials: MeshBasicNodeMaterial[];
  readonly sources: (THREE.Texture | "ball" | "beam")[];
  /** each look's place in `materials` */
  readonly slots: number[];
  /** the geometry's groups, one for each look it has used */
  readonly groups: Group[];
}

let batch: Batch | null = null;

/** The quads the particles have room for, which doubles as more are live */
let quadRoom = 1024;

/** The room needed now: never more than the pool holds */
function quadsNeeded(): number {
  const live = particles.count + decals.count;
  while (quadRoom < live) quadRoom *= 2;
  return Math.min(quadRoom, particles.capacity + decals.capacity);
}

function geometryOf(
  position: THREE.BufferAttribute,
  tint: THREE.BufferAttribute,
  uv: THREE.BufferAttribute,
): THREE.BufferGeometry {
  position.setUsage(THREE.DynamicDrawUsage);
  tint.setUsage(THREE.DynamicDrawUsage);
  uv.setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("tint", tint);
  geometry.setAttribute("uv", uv);
  return geometry;
}

/** The particles' buffers, with room for `max` quads */
function quadBuffers(max: number) {
  // past 65536 corners a short can't name them
  const index = max * 4 <= 65536 ?
    new Uint16Array(max * 6) :
    new Uint32Array(max * 6);
  for (let n = 0; n < max; n++) {
    const v = n * 4;
    index.set([v, v + 1, v + 2, v, v + 2, v + 3], n * 6);
  }
  const position = new THREE.BufferAttribute(new Float32Array(max * 12), 3);
  const tint = new THREE.BufferAttribute(new Float32Array(max * 16), 4);
  const uv = new THREE.BufferAttribute(new Float32Array(max * 8), 2);
  const geometry = geometryOf(position, tint, uv);
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return { geometry, position, tint, uv, quads: max };
}

function meshOf(
  geometry: THREE.BufferGeometry,
  materials: THREE.Material[],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, materials);
  mesh.frustumCulled = false;
  return mesh;
}

function newBatch(
  buffers: ReturnType<typeof quadBuffers>,
): Batch {
  const { geometry, ...attributes } = buffers;
  const materials: MeshBasicNodeMaterial[] = [];
  return {
    ...attributes,
    mesh: meshOf(geometry, materials),
    count: 0,
    materials,
    sources: [],
    slots: [],
    groups: [],
  };
}

/**
 * Gives the batch room for what is live, or no more than lowered pools
 * hold. Their mesh is new, over the old materials.
 */
function fitBatch(batch: Batch, quads: number): void {
  if (batch.quads === quads) return;
  const { mesh } = batch;
  mesh.removeFromParent();
  mesh.geometry.dispose();
  const { geometry, ...buffers } = quadBuffers(quads);
  Object.assign(batch, buffers);
  batch.mesh = meshOf(geometry, batch.materials);
}

/**
 * The look's place in the batch's materials, its material made anew when its
 * picture has arrived or changed
 */
function slotOf(batch: Batch, l: number, decal: boolean): number {
  const look = looks[l];
  const fallback = look.fallback;
  const source = look.picture?.texture ??
    (fallback === "ball" || fallback === "beam" ? fallback : madeUp(fallback));
  const key = l * 2 + (decal ? 1 : 0);
  const slot = batch.slots[key] ??= batch.materials.length;
  if (batch.sources[slot] === source) return slot;
  batch.materials[slot]?.dispose();
  const material = glCreateScriptParticleMaterial(
    source,
    look.blend,
    // the fan's colour fades as its alpha does already
    look.premultiply && source !== madeUps.get("fan"),
  );
  if (decal) {
    // over the surface it lies on
    material.polygonOffset = true;
    material.polygonOffsetFactor = -1;
    material.polygonOffsetUnits = -1;
  }
  batch.materials[slot] = material;
  batch.sources[slot] = source;
  return slot;
}

/**
 * Gives each type in the run list its quads of the batch: what darkens, then
 * what covers, then what adds, and within each in the list's order. Types with
 * nothing to draw leave the list. Neighbours that look alike are one group.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticleTypes
 */
function layOut(batch: Batch): void {
  let kept = 0;
  for (let i = 0; i < runList.length; i++) {
    const t = runList[i];
    if (t.draws === 0) t.running = false;
    else runList[kept++] = t;
  }
  runList.length = kept;

  const { geometry } = batch.mesh;
  let start = 0, runs = 0;
  for (let sort = 0; sort < 3; sort++) {
    for (let i = 0; i < runList.length; i++) {
      const t = runList[i];
      if (looks[t.look].sort !== sort) continue;
      const slot = slotOf(batch, t.look, t.decal);
      const count = t.draws;
      if (runs > 0 && geometry.groups[runs - 1].materialIndex === slot) {
        geometry.groups[runs - 1].count! += count * 6;
      } else {
        const group = batch.groups[runs] ??= {
          start: 0,
          count: 0,
          materialIndex: 0,
        };
        group.start = start * 6;
        group.count = count * 6;
        group.materialIndex = slot;
        geometry.groups[runs++] = group;
      }
      t.draws = start;
      start += count;
    }
  }
  geometry.groups.length = runs;
  batch.count = start;
}

/**
 * Decal `n` as the batch's quad `quad`, whose other triangle has no area
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddClippedDecal
 */
function writeDecal(batch: Batch, n: number, quad: number): void {
  const d = decals;
  const t = d.type[n]!;
  vertices = batch.position.array as Float32Array;
  const origin = d.entity[n]?.origin;
  const uvs = batch.uv.array;
  const look = looks[t.look];
  // a picture standing in for a missing one is drawn whole
  const whole = look.picture?.texture == null;
  const end = look.fallback === "classic" ? 2 : 1;
  const width = (whole && (t.s2 - t.s1) * end) || 1;
  const height = (whole && (t.t2 - t.t1) * end) || 1;
  const s0 = whole ? t.s1 : 0, t0 = whole ? t.t1 : 0;
  for (let i = 0; i < 3; i++) {
    const v = n * 9 + i * 3;
    corner(
      quad * 4 + i,
      d.vertex[v] + (origin?.[0] ?? 0),
      d.vertex[v + 1] + (origin?.[1] ?? 0),
      d.vertex[v + 2] + (origin?.[2] ?? 0),
    );
    uvs[quad * 8 + i * 2] = (d.texcoord[n * 6 + i * 2] - s0) / width;
    uvs[quad * 8 + i * 2 + 1] = (d.texcoord[n * 6 + i * 2 + 1] - t0) /
      height;
    // premultiplied, the corner's share is of the whole colour
    const fade = Math.max(0, d.fade[n * 3 + i]);
    tint(
      batch,
      quad * 16 + i * 4,
      1,
      d.rgba,
      n * 4,
      look.premultiply,
      t.premul === 2,
      look.premultiply ? fade : 1,
    );
    if (!look.premultiply) batch.tint.array[quad * 16 + i * 4 + 3] *= fade;
  }
  const last = quad * 12;
  vertices.copyWithin(last + 9, last + 6, last + 9);
}

/** A drawing buffer pixel's size a unit ahead of the view */
let pixelSize = 0;
const _bufferSize = new THREE.Vector2();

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

/**
 * A line from the particle back a tenth of a second of its way, drawn as a
 * quad a pixel wide so that it keeps its place among the others
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddLineSparkParticle
 */
function lineSpark(n: number, v: number): void {
  const p = particles;
  const o = n * 3;
  const x = p.org[o], y = p.org[o + 1], z = p.org[o + 2];
  const dx = p.vel[o] * -0.1,
    dy = p.vel[o + 1] * -0.1,
    dz = p.vel[o + 2] * -0.1;
  const ex = r_origin[0] - x, ey = r_origin[1] - y, ez = r_origin[2] - z;
  let cx = ey * dz - ez * dy;
  let cy = ez * dx - ex * dz;
  let cz = ex * dy - ey * dx;
  const len = Math.hypot(cx, cy, cz);
  const k = len > 0 ? 0.5 * pixelSize / len : 0;
  cx *= k;
  cy *= k;
  cz *= k;
  const head = Math.max(0, -(ex * vpn[0] + ey * vpn[1] + ez * vpn[2]));
  const tail = Math.max(0, head + dx * vpn[0] + dy * vpn[1] + dz * vpn[2]);
  corner(v, x - cx * head, y - cy * head, z - cz * head);
  corner(v + 1, x + cx * head, y + cy * head, z + cz * head);
  corner(v + 2, x + dx + cx * tail, y + dy + cy * tail, z + dz + cz * tail);
  corner(v + 3, x + dx - cx * tail, y + dy - cy * tail, z + dz - cz * tail);
}

/**
 * A triangle from the particle to a side of its size a little way back
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddFanSparkParticle
 */
function fan(n: number, v: number): void {
  const p = particles;
  const t = p.type[n]!;
  const o = n * 3;
  const x = p.org[o], y = p.org[o + 1], z = p.org[o + 2];
  const size = p.scale[n];

  const depth = (x - r_origin[0]) * vpn[0] + (y - r_origin[1]) * vpn[1] +
    (z - r_origin[2]) * vpn[2];
  const s = depth * size * (1 - t.scaleFactor) + size * t.scaleFactor * 250;
  const back = s < 20 ? 0.05 : 0.05 + s * 0.0001;

  const vx = p.vel[o], vy = p.vel[o + 1], vz = p.vel[o + 2];
  const bx = x - back * vx, by = y - back * vy, bz = z - back * vz;
  const ex = r_origin[0] - bx, ey = r_origin[1] - by, ez = r_origin[2] - bz;
  let cx = ey * vz - ez * vy;
  let cy = ez * vx - ex * vz;
  let cz = ex * vy - ey * vx;
  const len = Math.hypot(cx, cy, cz);
  const k = len > 0 ? size / len : 0;
  cx *= k;
  cy *= k;
  cz *= k;
  corner(v, x, y, z);
  corner(v + 1, bx - cx, by - cy, bz - cz);
  corner(v + 2, bx + cx, by + cy, bz + cz);
  // the quad's other triangle has no area
  corner(v + 3, bx + cx, by + cy, bz + cz);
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
function write(batch: Batch, n: number, quad: number): void {
  const p = particles;
  const t = p.type[n]!;
  const look = looks[t.look];
  vertices = batch.position.array as Float32Array;
  if (t.shape === "texturedspark") spark(n, quad * 4);
  else if (t.shape === "spark") lineSpark(n, quad * 4);
  else if (t.shape === "sparkfan") fan(n, quad * 4);
  else if (t.flat) flat(n, quad * 4);
  else billboard(n, quad * 4);

  tint(
    batch,
    quad * 16,
    4,
    p.rgba,
    n * 4,
    look.premultiply,
    t.premul === 2,
  );
  if (t.shape === "spark") {
    // the line fades out towards its tail
    const colours = batch.tint.array;
    for (let i = quad * 16 + 8; i < quad * 16 + 16; i += 4) {
      if (look.premultiply) colours.fill(0, i, i + 4);
      else colours[i + 3] = 0;
    }
  }
  if (look.picture?.texture == null) {
    // QSS gives the classic dot its quarter of the picture
    const end = look.fallback === "classic" ? 0.5 : 1;
    setShapeUvs(batch, quad, t.shape, 0, end, 0, end);
    return;
  }
  let s1 = t.s1, s2 = t.s2, t1 = t.t1, t2 = t.t2;
  if (t.texCount !== 1) {
    s1 += p.tex[n];
    s2 += p.tex[n];
    if (s1 >= 1) {
      // on to the next row
      const rows = Math.floor(s1);
      s1 -= rows;
      s2 -= rows;
      t1 += rows * t.texStride;
      t2 += rows * t.texStride;
    }
  }
  setShapeUvs(batch, quad, t.shape, s1, s2, t1, t2);
}

/** The picture's corners as the shape's vertices take them */
function setShapeUvs(
  batch: Batch,
  quad: number,
  shape: ParticleType["shape"],
  s1: number,
  s2: number,
  t1: number,
  t2: number,
): void {
  setUvs(batch, quad, s1, s2, t1, t2);
  const uvs = batch.uv.array;
  const u = quad * 8;
  if (shape === "spark") {
    // two vertices at the head, then two at the tail
    uvs[u + 3] = t1;
    uvs[u + 4] = s2;
    uvs[u + 6] = s2;
    uvs[u + 7] = t2;
  } else if (shape === "sparkfan") {
    uvs[u + 5] = t1;
  }
}

/** The quad's s from its first two corners to its last two, and its t */
function setUvs(
  batch: Batch,
  quad: number,
  s1: number,
  s2: number,
  t1: number,
  t2: number,
): void {
  const uvs = batch.uv.array;
  const u = quad * 8;
  uvs[u] = s1;
  uvs[u + 1] = t1;
  uvs[u + 2] = s1;
  uvs[u + 3] = t2;
  uvs[u + 4] = s2;
  uvs[u + 5] = t2;
  uvs[u + 6] = s2;
  uvs[u + 7] = t1;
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
  n: number,
  next: number,
  quad: number,
  time: number,
): void {
  const p = particles;
  const t = p.type[n]!;
  vertices = batch.position.array as Float32Array;
  beamEnd(quad * 4, next, n, -1);
  beamEnd(quad * 4 + 2, n, p.beamPrev[n], 1);

  // as QSS, a beam's colour isn't multiplied by its alpha, even to add
  tint(batch, quad * 16, 2, p.rgba, next * 4, false, false);
  tint(batch, quad * 16 + 8, 2, p.rgba, n * 4, false, false);
  if (looks[t.look].picture?.texture == null) {
    setUvs(batch, quad, 0, 1, 0, 1);
    return;
  }
  // along the beam, s runs on past the picture and repeats
  const s1 = p.beamS[next] * p.angle[next] + time * p.spin[next];
  const s2 = p.beamS[n] * p.angle[n] + time * p.spin[n];
  setUvs(batch, quad, s1, s2, t.t1, t.t2);
}

function upload(attribute: THREE.BufferAttribute, length: number): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, length);
  attribute.needsUpdate = true;
}

/**
 * The client time the particles were last moved to
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles `oldtime`
 */
let oldTime = 0;

/**
 * Moves the scripted particles on to the client's time and draws them. Drawing
 * the same time again, as timerefresh does, moves nothing. `skyframecount` and
 * `skyorg` are of the skyroom drawn before this view, so that it rains there.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles
 */
export function rDrawScriptParticles(
  scene: THREE.Scene | null,
  skyframecount = -1,
  skyorg: Float32Array | null = null,
): void {
  const cl = r_bound.r_frame;
  if (cl === null || scene === null) return;

  const world = r_bound.r_world?.worldmodel ?? null;
  const frametime = Math.max(0, Math.min(cl.time - oldTime, 1));
  oldTime = cl.time;
  if (world !== null) {
    // loaded with the map, so that its first temp entity has them
    pscriptEnsureConfigs(world);
    const { rFrameCount } = rState;
    runSurfaceEmitters(
      world,
      frametime,
      cl.time,
      rFrameCount,
      r_origin,
      skyframecount,
      skyorg,
    );
  }
  pscriptUpdateParticles(world, frametime, cl.time);
  rShowScriptParticles(scene);
}

/**
 * Lays the scripted particles out for the view being drawn, without moving
 * them: a skyroom's camera sees them from elsewhere
 */
export function rShowScriptParticles(scene: THREE.Scene): void {
  const cl = r_bound.r_frame;
  if (cl === null) return;

  if (pictureGeneration !== pscriptGeneration()) {
    pictureGeneration = pscriptGeneration();
    reloadPictures();
  }

  for (let i = 0; i < runList.length; i++) runList[i].draws = 0;
  for (let n = 0; n < decals.count; n++) count(decals.type[n]!);
  for (let n = 0; n < particles.count; n++) {
    const t = particles.type[n]!;
    if (t.shape === "invisible") continue;
    if (t.beam && particles.beamNext[n] < 0) continue;
    count(t);
  }
  const height = vidState.renderer?.getDrawingBufferSize(_bufferSize).y ?? 0;
  pixelSize = height > 0 ?
    2 * Math.tan(r_refdef.fov_y * Math.PI / 360) / height :
    0;
  const quads = quadsNeeded();
  if (batch !== null) fitBatch(batch, quads);
  else if (particles.count > 0 || decals.count > 0) {
    batch = newBatch(quadBuffers(quads));
  }
  if (batch !== null) {
    layOut(batch);
    for (let n = 0; n < decals.count; n++) {
      writeDecal(batch, n, decals.type[n]!.draws++);
    }
    for (let n = 0; n < particles.count; n++) {
      const t = particles.type[n]!;
      if (t.shape === "invisible") continue;
      const next = t.beam ? particles.beamNext[n] : -1;
      if (t.beam && next < 0) continue;
      const quad = t.draws++;
      if (t.beam) writeBeam(batch, n, next, quad, cl.time);
      else write(batch, n, quad);
    }
    show(scene, batch);
  }
}

/** One more for `t` to draw this frame */
function count(t: ParticleType): void {
  lookOf(t);
  // what spawned it put it in the list, unless something else did
  pscriptEnterRunList(t, false);
  t.draws++;
}

/**
 * Uploads what was written and puts the batch in the scene, or takes an empty
 * one out
 */
function show(scene: THREE.Scene, batch: Batch): void {
  const corners = batch.count * 4;
  if (corners === 0) {
    if (batch.mesh.parent !== null) scene.remove(batch.mesh);
    return;
  }
  upload(batch.position, corners * 3);
  upload(batch.tint, corners * 4);
  upload(batch.uv, corners * 2);
  // after this frame's entities, as QSS draws particles
  rAddLast(scene, batch.mesh);
}
