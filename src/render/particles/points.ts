// Origin: WinQuake/r_part.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/r_part.c
// particle system

import { URL_SAFE } from "../../platform/trust.ts";
import * as THREE from "three";
import {
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { rAvertexNormals } from "../normal_dots.ts";
import { d8to24table, isXRActive, XR_SCALE } from "../../platform/vid_state.ts";
import { glRegisterTexture } from "../definitions.ts";
import type { Entity } from "../../sim/engine_defs.ts";
import {
  glCreateParticleMaterial,
  glSetParticleMaterialSize,
  glSetParticleMaterialTexture,
  glSetParticleUnits,
} from "../materials.ts";
import type { ParticleNodeMaterial } from "../materials.ts";
import { srgbToLinearValue } from "../../sim/mathlib.ts";
import { comCheckParm } from "../../console/args.ts";
import { conPrintf } from "../../console/print.ts";
import { qAtoi } from "../../util/tokenize.ts";
import { comStripExtension } from "../../fs/path.ts";
import { comEnsureFile, comLoadFileAsString } from "../../fs/game_files.ts";
import { rBound } from "../../platform/ports/scene_bind.ts";
import { pscriptClearParticles } from "../../fx/particle_script.ts";
import { MAX_PARTICLES, rState } from "../render_state.ts";
import { comArgsState } from "../../console/args_state.ts";

// MAX_PARTICLES (16384, Ironwail's limit, not id's 2048) is defined in
// r_state.ts, which sizes rState.rNumParticles from it.
const ABSOLUTE_MIN_PARTICLES = 512; // no fewer than this no matter what's on the command line

// r_part.c r_numparticles, the pool's size, is r_state.r_numparticles.

// Web-only, no C equivalent: a runtime limit on live particles, at most the
// pool's size (rState.rNumParticles). rSetParticleLimit sets it from the
// r_particlecap cvar (gl_rmain.ts, vid_quality presets). It only stops new
// particles from being allocated; the pool is not resized.
let particleLimit = Infinity;
let particleLive = 0;

export function rSetParticleLimit(n: number): void {
  particleLimit = n > 0 ? Math.max(ABSOLUTE_MIN_PARTICLES, n) : Infinity;
}

export function rGetParticleLimit(): number {
  return Math.min(particleLimit, rState.rNumParticles);
}

/**
 * Puts `object` last in `scene`. The renderer draws in child order
 * (`sortObjects` is false), so a mesh that stays in the scene would otherwise
 * draw under every translucent thing added after it. Allocates nothing once
 * `object` is in the scene.
 */
export function rAddLast(scene: THREE.Scene, object: THREE.Object3D): void {
  if (object.parent !== scene) {
    scene.add(object);
    return;
  }
  const { children } = scene;
  const last = children.length - 1;
  if (children[last] === object) return;
  const at = children.indexOf(object);
  children.copyWithin(at, at + 1);
  children[last] = object;
}

// Precomputed sRGB -> linear lookup table (256 entries)
// Quake palette values are sRGB; Three.js expects vertex colors in linear space.
export const srgbToLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  srgbToLinear[i] = srgbToLinearValue(i / 255);
}

const ramp1 = [0x6f, 0x6d, 0x6b, 0x69, 0x67, 0x65, 0x63, 0x61];
const ramp2 = [0x6f, 0x6e, 0x6d, 0x6c, 0x6b, 0x6a, 0x68, 0x66];
const ramp3 = [0x6d, 0x6b, 6, 5, 4, 3];

/** @see WinQuake/d_iface.h ptype_t */
// particle types
const ptStatic = 0;
const ptGrav = 1;
const ptSlowGrav = 2;
const ptFire = 3;
const ptExplode = 4;
const ptExplode2 = 5;
const ptBlob = 6;
const ptBlob2 = 7;

// Particle pool, struct of arrays: one index into each array is a particle
// (C's particle_t). Walking 16384 small objects, each owning two typed
// arrays, cost several times more than these flat arrays (see
// tools/bench/render_bench.js). Sized by R_InitParticles (C's Hunk_AllocName),
// never per frame. A particle's list link is particleNext, so the free and
// active lists need no allocation.
let pOrg = new Float32Array(rState.rNumParticles * 3);
let pVel = new Float32Array(rState.rNumParticles * 3);
let pColor = new Int32Array(rState.rNumParticles);
let pRamp = new Float64Array(rState.rNumParticles);
let pDie = new Float64Array(rState.rNumParticles);
let pType = new Uint8Array(rState.rNumParticles);
let particleNext = new Int32Array(rState.rNumParticles); // -1 = end of list

let activeList = -1; // head index of active list
let freeList = -1; // head index of free list

// External state
let _scene: THREE.Scene | null = null;

// THREE.js rendering objects
let positionAttribute: THREE.InstancedBufferAttribute | null = null;
let colorAttribute: THREE.InstancedBufferAttribute | null = null;
let pointsMaterial: ParticleNodeMaterial | null = null;
let pointsMesh: THREE.Sprite | null = null;
let particleTexture: THREE.DataTexture | null = null;
// QuakeSpasm (johnfitz) particletexture2, for r_particles 2
let particleSquareTexture: THREE.DataTexture | null = null;

/**
 * QuakeSpasm and Ironwail (johnfitz): 0 draws no particles, 1 the round dot
 * and 2 square ones. Ironwail defaults to 2; QuakeSpasm's 1 is kept here.
 * Deviation: QuakeSpasm's 1 is its own 32x32 antialiased circle; here 1 is
 * id's 8x8 dot, so the default looks as id's did. Other values draw the dot
 * (QuakeSpasm keeps whichever texture was last chosen). Registered in
 * gl_rmain.ts rInit.
 */
export const r_particles = {
  name: "r_particles",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Particle size, from gl_rmisc.c R_DrawParticles:
 *
 * 	scale = (p->org - rOrigin) . vpn;
 * 	if (scale < 20) scale = 1; else scale = 1 + scale * 0.004;
 *
 * Each particle is a triangle with 1.5 * scale legs, textured so the 4x4 dot in
 * the 8x8 texture covers half of each leg. A point sprite of world size
 * 1.5 * scale shows the same dot; glCreateParticleMaterial computes the
 * Quake depth-scaled size in TSL (gl_materials.ts).
 */
const PARTICLE_SIZE = 1.5;

let positionArray = new Float32Array(rState.rNumParticles * 3);
let colorArray = new Float32Array(rState.rNumParticles * 3);

let tracercount = 0;

/**
 * Matches gl_rmisc.c R_InitParticleTexture — 8x8 white dot with alpha diamond
 * @see WinQuake/gl_rmisc.c R_InitParticleTexture
 */
function rInitParticleTexture(): void {
  const dottexture = [
    [0, 1, 1, 0, 0, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0, 0],
    [1, 1, 1, 1, 0, 0, 0, 0],
    [0, 1, 1, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0],
  ];

  const data = new Uint8Array(8 * 8 * 4);
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      const idx = (y * 8 + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = dottexture[x][y] * 255;
    }
  }

  particleTexture = new THREE.DataTexture(data, 8, 8, THREE.RGBAFormat);
  // gl_rmisc.c R_InitParticleTexture: always GL_LINEAR, whatever
  // gl_texturemode says
  particleTexture.magFilter = THREE.LinearFilter;
  particleTexture.minFilter = THREE.LinearFilter;
  particleTexture.colorSpace = THREE.SRGBColorSpace;
  particleTexture.needsUpdate = true;

  // Register for filter updates when setting changes
  glRegisterTexture(particleTexture);

  // QuakeSpasm's particletexture2 is 2x2 with only the first texel solid,
  // drawn with GL_NEAREST: a square over the dot's corner of the triangle.
  // Here it is the dot's 4x4 corner of an 8x8 texture, filled.
  if (particleSquareTexture === null) {
    const square = new Uint8Array(8 * 8 * 4);
    for (let x = 0; x < 8; x++) {
      for (let y = 0; y < 8; y++) {
        const idx = (y * 8 + x) * 4;
        square[idx] = 255;
        square[idx + 1] = 255;
        square[idx + 2] = 255;
        square[idx + 3] = x < 4 && y < 4 ? 255 : 0;
      }
    }

    particleSquareTexture = new THREE.DataTexture(
      square,
      8,
      8,
      THREE.RGBAFormat,
    );
    particleSquareTexture.magFilter = THREE.NearestFilter;
    particleSquareTexture.minFilter = THREE.NearestFilter;
    particleSquareTexture.colorSpace = THREE.SRGBColorSpace;
    particleSquareTexture.needsUpdate = true;
  }
}

/**
 * -particles <n> sizes the pool, with C's 512 minimum and no maximum. The
 * "i < com_argc - 1" check, which keeps the default when no number follows,
 * is Ironwail's.
 * @see WinQuake/r_part.c R_InitParticles
 */
export function rInitParticles(): void {
  const i = comCheckParm("-particles");

  if (i !== 0 && i < comArgsState.comArgc - 1) {
    rState.rNumParticles = qAtoi(comArgsState.comArgv[i + 1]);
    if (rState.rNumParticles < ABSOLUTE_MIN_PARTICLES) {
      rState.rNumParticles = ABSOLUTE_MIN_PARTICLES;
    }
  } else {
    rState.rNumParticles = MAX_PARTICLES;
  }

  // Hunk_AllocName. The pool and its upload buffers are reallocated only
  // when the size changes; the points geometry wraps the old buffers, so
  // it is dropped and rDrawParticles builds a new one.
  if (particleNext.length !== rState.rNumParticles) {
    pOrg = new Float32Array(rState.rNumParticles * 3);
    pVel = new Float32Array(rState.rNumParticles * 3);
    pColor = new Int32Array(rState.rNumParticles);
    pRamp = new Float64Array(rState.rNumParticles);
    pDie = new Float64Array(rState.rNumParticles);
    pType = new Uint8Array(rState.rNumParticles);
    particleNext = new Int32Array(rState.rNumParticles);
    positionArray = new Float32Array(rState.rNumParticles * 3);
    colorArray = new Float32Array(rState.rNumParticles * 3);

    if (pointsMesh !== null) {
      if (pointsMesh.parent) pointsMesh.parent.remove(pointsMesh);
      pointsMaterial!.dispose(); // built with the mesh
      pointsMesh = null;
      positionAttribute = null;
      colorAttribute = null;
      pointsMaterial = null;
    }
  }

  // C's Hunk_AllocName zeroes the pool; the list is rebuilt below
  pOrg.fill(0);
  pVel.fill(0);
  pColor.fill(0);
  pRamp.fill(0);
  pType.fill(0);
  pDie.fill(-1);

  rClearParticles();
  rInitParticleTexture();
}

/**
 * The three.js scene the particle points mesh lives in (rInit). Gravity and
 * the clock come from the bound frame (r_bind.ts).
 */
export function rSetParticleScene(scene: THREE.Scene | null): void {
  _scene = scene;
}

/** @see WinQuake/r_part.c R_ClearParticles */
export function rClearParticles(): void {
  pscriptClearParticles();
  activeList = -1;
  particleLive = 0;

  freeList = 0;
  for (let i = 0; i < rState.rNumParticles - 1; i++) {
    particleNext[i] = i + 1;
  }

  particleNext[rState.rNumParticles - 1] = -1;
}

function allocParticle(): number {
  if (freeList === -1 || particleLive >= particleLimit) return -1;
  particleLive++;

  const idx = freeList;
  freeList = particleNext[idx];

  particleNext[idx] = activeList;
  activeList = idx;

  const p = idx;
  pOrg[p * 3] = 0;
  pOrg[p * 3 + 1] = 0;
  pOrg[p * 3 + 2] = 0;
  pVel[p * 3] = 0;
  pVel[p * 3 + 1] = 0;
  pVel[p * 3 + 2] = 0;
  pColor[p] = 0;
  pRamp[p] = 0;
  pDie[p] = -1;
  pType[p] = ptStatic;

  return p;
}

/**
 * The fscanf( f, "%f %f %f\n", ... ) loop of rReadPointFileF: read
 * whitespace-separated triples until one fails to parse. Returns the
 * coordinates as a flat array, three per point.
 */
export function rParsePointFile(text: string): number[] {
  const tokens = text.split(/\s+/).filter((t) => t.length > 0);
  const out: number[] = [];
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    const x = parseFloat(tokens[i]);
    const y = parseFloat(tokens[i + 1]);
    const z = parseFloat(tokens[i + 2]);
    if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(z)) {
      break;
    }
    out.push(x, y, z);
  }

  return out;
}

/**
 * The particle half of rReadPointFileF: one static particle per point,
 * coloured ( -c ) & 15, that never dies. Returns the number of points read.
 */
export function rLoadPointFile(coords: number[]): number {
  let c = 0;
  for (let i = 0; i + 2 < coords.length; i += 3) {
    c++;

    const p = allocParticle();
    if (p === -1) {
      conPrintf("Not enough free particles\n");
      break;
    }

    pDie[p] = 99999;
    pColor[p] = (-c) & 15;
    pType[p] = ptStatic;
    pOrg[p * 3] = coords[i];
    pOrg[p * 3 + 1] = coords[i + 1];
    pOrg[p * 3 + 2] = coords[i + 2];
  }

  return c;
}

/**
 * Deviation: C opens maps/<sv.name>.pts, which only exists on the server host.
 * The port names it after the client's world model ( maps/e1m1.bsp gives
 * maps/e1m1.pts ), the same file whenever the server is local, and it also
 * works when connected to a remote server. Loose .pts files (written by qbsp
 * on a leak) are fetched on demand, so the particles appear once it arrives.
 * @see WinQuake/r_part.c R_ReadPointFile_f
 */
export function rReadPointFileF(): void {
  if (
    rBound.rWorld === null || rBound.rWorld.worldmodel === null ||
    rBound.rWorld.worldmodel === undefined
  ) {
    conPrintf("pointfile: no map loaded\n");
    return;
  }

  const name = comStripExtension(rBound.rWorld.worldmodel.name) + ".pts";
  const worldmodel = rBound.rWorld.worldmodel;

  comEnsureFile(name).then((found) => {
    // the map changed while the file was loading
    if (rBound.rWorld === null || rBound.rWorld.worldmodel !== worldmodel) {
      return;
    }

    const text = found === true ? comLoadFileAsString(name) : null;
    if (text === null) {
      conPrintf("couldn't open " + name + "\n");
      return;
    }

    conPrintf("Reading " + name + "...\n");
    const c = rLoadPointFile(rParsePointFile(text));
    conPrintf(c + " points read\n");
  });
}

/** @see WinQuake/r_part.c R_ParticleExplosion */
export function rParticleExplosion(org: Float32Array): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;

  for (let i = 0; i < 1024; i++) {
    const p = allocParticle();
    if (p === -1) return;

    pDie[p] = time + 5;
    pColor[p] = ramp1[0];
    pRamp[p] = Math.random() * 4 | 0;

    if (i & 1) {
      pType[p] = ptExplode;
      for (let j = 0; j < 3; j++) {
        pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
        pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
      }
    } else {
      pType[p] = ptExplode2;
      for (let j = 0; j < 3; j++) {
        pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
        pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
      }
    }
  }
}

/** @see WinQuake/r_part.c R_ParticleExplosion2 */
export function rParticleExplosion2(
  org: Float32Array,
  colorStart: number,
  colorLength: number,
): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;
  let colorMod = 0;

  for (let i = 0; i < 512; i++) {
    const p = allocParticle();
    if (p === -1) return;

    pDie[p] = time + 0.3;
    pColor[p] = colorStart + (colorMod % colorLength);
    colorMod++;
    pType[p] = ptBlob;

    for (let j = 0; j < 3; j++) {
      pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
      pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
    }
  }
}

/** @see WinQuake/r_part.c R_BlobExplosion */
export function rBlobExplosion(org: Float32Array): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;

  for (let i = 0; i < 1024; i++) {
    const p = allocParticle();
    if (p === -1) return;

    // C's (rand()&8)*0.05: 1.0 or 1.4 s, nothing between
    pDie[p] = time + 1 + ((Math.random() * 16 | 0) & 8) * 0.05;

    if (i & 1) {
      pType[p] = ptBlob;
      pColor[p] = 66 + (Math.random() * 6 | 0);
    } else {
      pType[p] = ptBlob2;
      pColor[p] = 150 + (Math.random() * 6 | 0);
    }

    for (let j = 0; j < 3; j++) {
      pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
      pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
    }
  }
}

/** @see WinQuake/r_part.c R_RunParticleEffect */
export function rRunParticleEffect(
  org: Float32Array,
  dir: Float32Array,
  color: number,
  count: number,
): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;

  for (let i = 0; i < count; i++) {
    const p = allocParticle();
    if (p === -1) return;

    if (count === 1024) {
      // rocket explosion
      pDie[p] = time + 5;
      pColor[p] = ramp1[0];
      pRamp[p] = Math.random() * 4 | 0;

      if (i & 1) {
        pType[p] = ptExplode;
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
          pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
        }
      } else {
        pType[p] = ptExplode2;
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = org[j] + ((Math.random() * 32 | 0) - 16);
          pVel[p * 3 + j] = (Math.random() * 512 | 0) - 256;
        }
      }
    } else {
      pDie[p] = time + 0.1 * (Math.random() * 5 | 0);
      pColor[p] = (color & ~7) + (Math.random() * 8 | 0);
      pType[p] = ptSlowGrav;

      for (let j = 0; j < 3; j++) {
        pOrg[p * 3 + j] = org[j] + ((Math.random() * 16 | 0) - 8);
        pVel[p * 3 + j] = dir[j] * 15;
      }
    }
  }
}

// rLavaSplash
const _lavasplashDir = new Float32Array(3);

/** @see WinQuake/r_part.c R_LavaSplash */
export function rLavaSplash(org: Float32Array): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;
  const dir = _lavasplashDir;

  for (let i = -16; i < 16; i++) {
    for (let j = -16; j < 16; j++) {
      const p = allocParticle();
      if (p === -1) return;

      pDie[p] = time + 2 + (Math.random() * 32 | 0) * 0.02;
      pColor[p] = 224 + (Math.random() * 8 | 0);
      pType[p] = ptSlowGrav;

      dir[0] = j * 8 + (Math.random() * 8 | 0);
      dir[1] = i * 8 + (Math.random() * 8 | 0);
      dir[2] = 256;

      pOrg[p * 3] = org[0] + dir[0];
      pOrg[p * 3 + 1] = org[1] + dir[1];
      pOrg[p * 3 + 2] = org[2] + (Math.random() * 64 | 0);

      vectorNormalize(dir);
      const vel = 50 + (Math.random() * 64 | 0);
      pVel[p * 3] = dir[0] * vel;
      pVel[p * 3 + 1] = dir[1] * vel;
      pVel[p * 3 + 2] = dir[2] * vel;
    }
  }
}

// rTeleportSplash
const _teleportsplashDir = new Float32Array(3);

/** @see WinQuake/r_part.c R_TeleportSplash */
export function rTeleportSplash(org: Float32Array): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;
  const dir = _teleportsplashDir;

  for (let i = -16; i < 16; i += 4) {
    for (let j = -16; j < 16; j += 4) {
      for (let k = -24; k < 32; k += 4) {
        const p = allocParticle();
        if (p === -1) return;

        pDie[p] = time + 0.2 + (Math.random() * 8 | 0) * 0.02;
        pColor[p] = 7 + (Math.random() * 8 | 0);
        pType[p] = ptSlowGrav;

        dir[0] = j * 8;
        dir[1] = i * 8;
        dir[2] = k * 8;

        pOrg[p * 3] = org[0] + i + (Math.random() * 4 | 0);
        pOrg[p * 3 + 1] = org[1] + j + (Math.random() * 4 | 0);
        pOrg[p * 3 + 2] = org[2] + k + (Math.random() * 4 | 0);

        vectorNormalize(dir);
        const vel = 50 + (Math.random() * 64 | 0);
        pVel[p * 3] = dir[0] * vel;
        pVel[p * 3 + 1] = dir[1] * vel;
        pVel[p * 3 + 2] = dir[2] * vel;
      }
    }
  }
}

// rRocketTrail

// Scratch for rRocketTrail, called per trailing entity per frame
const _rockettrailVec = new Float32Array(3);
const _rockettrailS = new Float32Array(3);

/** @see WinQuake/r_part.c R_RocketTrail */
export function rRocketTrail(
  start: Float32Array,
  end: Float32Array,
  type: number,
): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;

  const vec = _rockettrailVec;
  const s = _rockettrailS;
  vectorCopy(start, s);
  vectorSubtract(end, s, vec);
  let len = vectorNormalize(vec);

  let dec;
  if (type < 128) {
    dec = 3;
  } else {
    dec = 1;
    type -= 128;
  }

  while (len > 0) {
    len -= dec;

    const p = allocParticle();
    if (p === -1) return;

    pVel[p * 3] = 0;
    pVel[p * 3 + 1] = 0;
    pVel[p * 3 + 2] = 0;
    pDie[p] = time + 2;

    switch (type) {
      case 0: // rocket trail
        pRamp[p] = Math.random() * 4 | 0;
        pColor[p] = ramp3[Math.min(pRamp[p] | 0, ramp3.length - 1)];
        pType[p] = ptFire;
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = s[j] + ((Math.random() * 6 | 0) - 3);
        }
        break;

      case 1: // smoke
        pRamp[p] = (Math.random() * 4 | 0) + 2;
        pColor[p] = ramp3[Math.min(pRamp[p] | 0, ramp3.length - 1)];
        pType[p] = ptFire;
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = s[j] + ((Math.random() * 6 | 0) - 3);
        }
        break;

      case 2: // blood
        pType[p] = ptGrav;
        pColor[p] = 67 + (Math.random() * 4 | 0);
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = s[j] + ((Math.random() * 6 | 0) - 3);
        }
        break;

      case 3: // tracer
      case 5:
        pDie[p] = time + 0.5;
        pType[p] = ptStatic;
        if (type === 3) {
          pColor[p] = 52 + ((tracercount & 4) << 1);
        } else {
          pColor[p] = 230 + ((tracercount & 4) << 1);
        }
        tracercount++;
        pOrg[p * 3] = s[0];
        pOrg[p * 3 + 1] = s[1];
        pOrg[p * 3 + 2] = s[2];
        if (tracercount & 1) {
          pVel[p * 3] = 30 * vec[1];
          pVel[p * 3 + 1] = 30 * -vec[0];
        } else {
          pVel[p * 3] = 30 * -vec[1];
          pVel[p * 3 + 1] = 30 * vec[0];
        }

        break;

      case 4: // slight blood
        pType[p] = ptGrav;
        pColor[p] = 67 + (Math.random() * 4 | 0);
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = s[j] + ((Math.random() * 6 | 0) - 3);
        }
        len -= 3;
        break;

      case 6: // voor trail
        pColor[p] = 9 * 16 + 8 + (Math.random() * 4 | 0);
        pType[p] = ptStatic;
        pDie[p] = time + 0.3;
        for (let j = 0; j < 3; j++) {
          pOrg[p * 3 + j] = s[j] + ((Math.random() * 16 | 0) - 8);
        }
        break;
    }

    s[0] += vec[0];
    s[1] += vec[1];
    s[2] += vec[2];
  }
}

// rEntityParticles
//
// Glowing particle aura around entities with EF_BRIGHTFIELD (e.g. Quad Damage)

const NUMVERTEXNORMALS = 162;
const avelocities: Float32Array[] = new Array(NUMVERTEXNORMALS);
let _avelocitiesInitialized = false;
const _epForward = new Float32Array(3);
const beamlength = 16;

/** @see WinQuake/r_part.c R_EntityParticles */
export function rEntityParticles(ent: Entity): void {
  const cl = rBound.rFrame;
  if (cl === null) return;
  const time = cl.time;

  const dist = 64;

  if (!_avelocitiesInitialized) {
    for (let i = 0; i < NUMVERTEXNORMALS; i++) {
      avelocities[i] = new Float32Array(3);
      avelocities[i][0] = (Math.random() * 256 | 0) * 0.01;
      avelocities[i][1] = (Math.random() * 256 | 0) * 0.01;
      avelocities[i][2] = (Math.random() * 256 | 0) * 0.01;
    }

    _avelocitiesInitialized = true;
  }

  for (let i = 0; i < NUMVERTEXNORMALS; i++) {
    let angle = time * avelocities[i][0];
    const sy = Math.sin(angle);
    const cy = Math.cos(angle);
    angle = time * avelocities[i][1];
    const sp = Math.sin(angle);
    const cp = Math.cos(angle);
    angle = time * avelocities[i][2];

    _epForward[0] = cp * cy;
    _epForward[1] = cp * sy;
    _epForward[2] = -sp;

    const p = allocParticle();
    if (p === -1) return;

    pDie[p] = time + 0.01;
    pColor[p] = 0x6f;
    pType[p] = ptExplode;

    pOrg[p * 3] = ent.origin[0] + rAvertexNormals[i][0] * dist +
      _epForward[0] * beamlength;
    pOrg[p * 3 + 1] = ent.origin[1] + rAvertexNormals[i][1] * dist +
      _epForward[1] * beamlength;
    pOrg[p * 3 + 2] = ent.origin[2] + rAvertexNormals[i][2] * dist +
      _epForward[2] * beamlength;
  }
}

/**
 * Not in C. Three.js uploads a whole buffer attribute when needsUpdate is set;
 * limit the upload to the first count particles, which are the live ones.
 * (The server's Three.js shim has no update ranges, hence the check.)
 */
export function rMarkParticleUpload(
  attribute: THREE.InstancedBufferAttribute,
  count: number,
): void {
  if (attribute.clearUpdateRanges !== undefined) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
  }

  attribute.needsUpdate = true;
}

/**
 * Web-only: lazy creation of the instanced Sprite billboard mesh, moved out
 * of rDrawParticles so gl_warmup.ts can reach the material before frame 1.
 */
function rEnsureParticleMesh(): void {
  if (pointsMesh === null) {
    positionAttribute = new THREE.InstancedBufferAttribute(positionArray, 3);
    colorAttribute = new THREE.InstancedBufferAttribute(colorArray, 3);
    if (positionAttribute.setUsage !== undefined) {
      positionAttribute.setUsage(THREE.DynamicDrawUsage);
      colorAttribute.setUsage(THREE.DynamicDrawUsage);
    }

    pointsMaterial = glCreateParticleMaterial(
      particleTexture,
      PARTICLE_SIZE,
      positionAttribute,
      colorAttribute,
    );

    pointsMesh = new THREE.Sprite(pointsMaterial);
    pointsMesh.frustumCulled = false;
    pointsMesh.count = 0;
    pointsMesh.userData.positionAttribute = positionAttribute;
    pointsMesh.userData.colorAttribute = colorAttribute;
  }
}

// Web-only (gl_warmup.ts): the material rDrawParticles draws with
export function rGetParticleMaterial(): ParticleNodeMaterial {
  rEnsureParticleMesh();
  return pointsMaterial!; // rEnsureParticleMesh just built it
}

/** @see WinQuake/r_part.c R_DrawParticles */
export function rDrawParticles(): void {
  const cl = rBound.rFrame;
  if (cl === null || _scene === null) return;

  // a zero delta means the client is paused and particle physics is frozen
  const frametime = cl.time - cl.oldtime;

  const time3 = frametime * 15;
  const time2 = frametime * 10;
  const time1 = frametime * 5;
  const grav = frametime * cl.sv_gravity * 0.05;
  const dvel = 4 * frametime;

  const time = cl.time;

  // Remove dead particles from front of active list
  while (activeList !== -1 && pDie[activeList] < time) {
    const killIdx = activeList;
    activeList = particleNext[killIdx];
    particleNext[killIdx] = freeList;
    freeList = killIdx;
    particleLive--;
  }

  // Walk active list, remove dead and update physics
  let count = 0;
  let prevIdx = -1;
  let idx = activeList;

  while (idx !== -1) {
    const nextIdx = particleNext[idx];

    // Remove dead particles in the middle of the list
    if (pDie[idx] < time) {
      if (prevIdx !== -1) {
        particleNext[prevIdx] = nextIdx;
      } else {
        activeList = nextIdx;
      }

      particleNext[idx] = freeList;
      freeList = idx;
      particleLive--;
      idx = nextIdx;
      continue;
    }

    const o = idx * 3;
    const c = count * 3;

    // Store position for rendering (raw Quake coordinates — camera uses them too)
    positionArray[c] = pOrg[o];
    positionArray[c + 1] = pOrg[o + 1];
    positionArray[c + 2] = pOrg[o + 2];

    // Convert palette color to linear RGB (palette is sRGB, Three.js expects linear)
    const rgba = d8to24table[pColor[idx] & 0xff];
    colorArray[c] = srgbToLinear[rgba & 0xff];
    colorArray[c + 1] = srgbToLinear[(rgba >> 8) & 0xff];
    colorArray[c + 2] = srgbToLinear[(rgba >> 16) & 0xff];

    count++;

    // Update physics
    pOrg[o] += pVel[o] * frametime;
    pOrg[o + 1] += pVel[o + 1] * frametime;
    pOrg[o + 2] += pVel[o + 2] * frametime;

    switch (pType[idx]) {
      case ptStatic:
        break;

      case ptFire: {
        const ramp = pRamp[idx] + time1;
        pRamp[idx] = ramp;
        if (ramp >= 6) {
          pDie[idx] = -1;
        } else {
          pColor[idx] = ramp3[Math.min(ramp | 0, ramp3.length - 1)];
        }
        pVel[o + 2] += grav;
        break;
      }

      case ptExplode: {
        const ramp = pRamp[idx] + time2;
        pRamp[idx] = ramp;
        if (ramp >= 8) {
          pDie[idx] = -1;
        } else {
          pColor[idx] = ramp1[Math.min(ramp | 0, ramp1.length - 1)];
        }
        for (let i = o; i < o + 3; i++) {
          pVel[i] += pVel[i] * dvel;
        }
        pVel[o + 2] -= grav;
        break;
      }

      case ptExplode2: {
        const ramp = pRamp[idx] + time3;
        pRamp[idx] = ramp;
        if (ramp >= 8) {
          pDie[idx] = -1;
        } else {
          pColor[idx] = ramp2[Math.min(ramp | 0, ramp2.length - 1)];
        }
        for (let i = o; i < o + 3; i++) {
          pVel[i] -= pVel[i] * frametime;
        }
        pVel[o + 2] -= grav;
        break;
      }

      case ptBlob:
        for (let i = o; i < o + 3; i++) {
          pVel[i] += pVel[i] * dvel;
        }
        pVel[o + 2] -= grav;
        break;

      case ptBlob2:
        for (let i = o; i < o + 2; i++) {
          pVel[i] -= pVel[i] * dvel;
        }
        pVel[o + 2] -= grav;
        break;

      case ptGrav:
        pVel[o + 2] -= grav;
        break;

      case ptSlowGrav:
        pVel[o + 2] -= grav;
        break;
    }

    prevIdx = idx;
    idx = nextIdx;
  }

  // Render particles as THREE.Points. QuakeSpasm's R_DrawParticles returns
  // at once for r_particles 0; the physics above is its CL_RunParticles,
  // which still runs.
  if (count === 0 || r_particles.value === 0) {
    if (pointsMesh && pointsMesh.parent) {
      _scene.remove(pointsMesh);
    }

    return;
  }

  rEnsureParticleMesh();
  // rEnsureParticleMesh just built them (the checks above need no null case)
  const material = pointsMaterial!;
  const mesh = pointsMesh!;

  // QuakeSpasm R_SetParticleTexture_f
  const tex = (r_particles.value | 0) === 2 ?
    particleSquareTexture :
    particleTexture;
  glSetParticleMaterialTexture(material, tex);

  // The sprite's size is in Quake units: SpriteNodeMaterial multiplies it by
  // the world scale, so XR's scene.scale = 1/XR_SCALE already shrinks it to
  // metres. Only the depth for qscale needs turning back into Quake units.
  glSetParticleMaterialSize(material, PARTICLE_SIZE);
  glSetParticleUnits(isXRActive() ? XR_SCALE : 1);

  rMarkParticleUpload(positionAttribute!, count);
  rMarkParticleUpload(colorAttribute!, count);
  mesh.count = count;

  rAddLast(_scene, mesh);
}

/**
 * Puts the particles of the last view after what a skyroom's view added to the
 * scene, to draw them there
 */
export function rShowParticles(): void {
  if (_scene !== null && pointsMesh !== null && pointsMesh.parent !== null) {
    rAddLast(_scene, pointsMesh);
  }
}
