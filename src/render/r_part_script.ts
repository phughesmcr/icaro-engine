// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * Draws the scripted particles of core/client/part_script.ts: a billboard for
 * each, or a streak along its velocity for "texturedspark", in one mesh built
 * on the CPU as QSS builds them.
 */

import * as THREE from "three";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import {
  MAX_SCRIPT_PARTICLES,
  particles,
  PScript_RunParticleWeather,
  PScript_UpdateParticles,
} from "../core/client/part_script.ts";
import { r_bound } from "../core/draw/r_bind.ts";
import { GL_CreateScriptParticleMaterial } from "./gl_materials.ts";
import { r_origin, vpn, vright, vup } from "../core/draw/render.ts";
import { srgbToLinear } from "./r_part.ts";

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
  PScript_RunParticleWeather(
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

let mesh: THREE.Mesh | null = null;
let position: THREE.BufferAttribute;
let tint: THREE.BufferAttribute;

/** The quads' buffers, made when the first particle is drawn */
function createMesh(): THREE.Mesh {
  const max = MAX_SCRIPT_PARTICLES;
  const uvs = new Float32Array(max * 8);
  const index = new Uint16Array(max * 6);
  for (let n = 0; n < max; n++) {
    uvs.set([0, 0, 0, 1, 1, 1, 1, 0], n * 8);
    const v = n * 4;
    index.set([v, v + 1, v + 2, v, v + 2, v + 3], n * 6);
  }
  position = new THREE.BufferAttribute(new Float32Array(max * 12), 3);
  tint = new THREE.BufferAttribute(new Float32Array(max * 16), 4);
  position.setUsage(THREE.DynamicDrawUsage);
  tint.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("tint", tint);
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));

  const material: MeshBasicNodeMaterial = GL_CreateScriptParticleMaterial();
  const m = new THREE.Mesh(geometry, material);
  m.frustumCulled = false;
  return m;
}

function corner(
  v: number,
  x: number,
  y: number,
  z: number,
): void {
  const a = position.array;
  a[v * 3] = x;
  a[v * 3 + 1] = y;
  a[v * 3 + 2] = z;
}

/**
 * A streak from `length` behind the particle to `length` ahead of it.
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_AddTSparkParticle
 */
function spark(n: number): void {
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
    corner(n * 4 + end * 2, x - cx * side, y - cy * side, z - cz * side);
    corner(n * 4 + end * 2 + 1, x + cx * side, y + cy * side, z + cz * side);
  }
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c R_AddTexturedParticle */
function billboard(n: number): void {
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
  const v = n * 4;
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
 * Moves the scripted particles on by the client's frame and draws them.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles
 */
export function R_DrawScriptParticles(scene: THREE.Scene | null): void {
  const cl = r_bound.r_frame;
  if (cl === null || scene === null) return;

  const frametime = Math.max(0, Math.min(cl.time - cl.oldtime, 0.5));
  PScript_UpdateParticles(
    r_bound.r_world?.worldmodel ?? null,
    frametime,
    cl.time,
  );

  const count = particles.count;
  if (count === 0) {
    if (mesh !== null && mesh.parent !== null) scene.remove(mesh);
    return;
  }
  mesh ??= createMesh();

  const colours = tint.array;
  for (let n = 0; n < count; n++) {
    if (particles.type[n]!.spark) spark(n);
    else billboard(n);

    const c = n * 4;
    const r = srgbToLinear[(particles.rgba[c] * 255) & 255];
    const g = srgbToLinear[(particles.rgba[c + 1] * 255) & 255];
    const b = srgbToLinear[(particles.rgba[c + 2] * 255) & 255];
    const a = Math.max(0, Math.min(particles.rgba[c + 3], 1));
    for (let i = n * 16; i < n * 16 + 16; i += 4) {
      colours[i] = r;
      colours[i + 1] = g;
      colours[i + 2] = b;
      colours[i + 3] = a;
    }
  }

  position.clearUpdateRanges();
  position.addUpdateRange(0, count * 12);
  position.needsUpdate = true;
  tint.clearUpdateRanges();
  tint.addUpdateRange(0, count * 16);
  tint.needsUpdate = true;
  mesh.geometry.setDrawRange(0, count * 6);
  if (mesh.parent !== scene) scene.add(mesh);
}
