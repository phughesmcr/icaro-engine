// Origin: WinQuake/r_part.c; QuakeSpasm Quake/r_part.c; Quakespasm-Spiked Quake/r_part_fte.c
// The legacy particles' pool, spawners and physics, with no three.js
// (docs/design/stage-6-contracts.md, Particles). The step writes what to draw
// into the scene port's ParticlePools; points.ts draws them.

import {
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { rAvertexNormals } from "../../sim/model/normals.ts";
import type { Model } from "../../sim/model/types.ts";
import { d8to24table } from "../../platform/vid_state.ts";
import type { Entity } from "../../sim/entity_types.ts";
import { comCheckParm } from "../../console/args.ts";
import { conPrintf } from "../../console/print.ts";
import { qAtoi } from "../../util/tokenize.ts";
import { comStripExtension } from "../../fs/path.ts";
import { comEnsureFile, comLoadFileAsString } from "../../fs/game_files.ts";
import {
  pscriptClearParticles,
  pscriptEnsureConfigs,
  pscriptRunParticleWeather,
  pscriptUpdateParticles,
} from "../../fx/particle_script.ts";
import { runSurfaceEmitters } from "../../fx/surface.ts";
import { comArgsState } from "../../console/args_state.ts";
import { cl } from "../../client/session.ts";
import type { ParticleSink } from "../../client/particle_sink.ts";
import type { ParticlePools } from "../../platform/ports/scene_port.ts";

/**
 * r_part.c MAX_PARTICLES: the default particle pool size. rInitParticles
 * resets partState.numParticles to it unless -particles is given.
 */
// Deliberate deviation, from Ironwail (r_part.c): id's limit is 2048, and
// one rParticleExplosion takes 1024 of them, so two explosions at once used
// up the pool and later effects were dropped. Only the live particles are
// uploaded each frame (points.ts rDrawParticles), so the bigger pool costs memory
// (about 3 MB) but no per-frame upload.
export const MAX_PARTICLES = 16384;
const ABSOLUTE_MIN_PARTICLES = 512; // no fewer than this no matter what's on the command line

export const partState = {
  /**
   * the pool's size, MAX_PARTICLES unless -particles sets it
   * @see WinQuake/r_part.c r_numparticles
   */
  numParticles: MAX_PARTICLES,
};

// Web-only, no C equivalent: a runtime limit on live particles, at most the
// pool's size (partState.numParticles). rSetParticleLimit sets it from the
// r_particlecap cvar (scene_passes.ts, vid_quality presets). It only stops new
// particles from being allocated; the pool is not resized.
let particleLimit = Infinity;
let particleLive = 0;

export function rSetParticleLimit(n: number): void {
  particleLimit = n > 0 ? Math.max(ABSOLUTE_MIN_PARTICLES, n) : Infinity;
}

export function rGetParticleLimit(): number {
  return Math.min(particleLimit, partState.numParticles);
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
let pOrg = new Float32Array(partState.numParticles * 3);
let pVel = new Float32Array(partState.numParticles * 3);
let pColor = new Int32Array(partState.numParticles);
let pRamp = new Float64Array(partState.numParticles);
let pDie = new Float64Array(partState.numParticles);
let pType = new Uint8Array(partState.numParticles);
let particleNext = new Int32Array(partState.numParticles); // -1 = end of list

let activeList = -1; // head index of active list
let freeList = -1; // head index of free list

let tracercount = 0;

/** @see WinQuake/r_part.c R_ClearParticles */
export function rClearParticles(): void {
  pscriptClearParticles();
  activeList = -1;
  particleLive = 0;

  freeList = 0;
  for (let i = 0; i < partState.numParticles - 1; i++) {
    particleNext[i] = i + 1;
  }

  particleNext[partState.numParticles - 1] = -1;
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
  const worldmodel = cl.worldmodel;
  if (worldmodel === null || worldmodel === undefined) {
    conPrintf("pointfile: no map loaded\n");
    return;
  }

  const name = comStripExtension(worldmodel.name) + ".pts";

  comEnsureFile(name).then((found) => {
    // the map changed while the file was loading
    if (cl.worldmodel !== worldmodel) return;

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
 * The particle physics: kills the dead, writes each live particle's position
 * and colour into `pools` for the backend to draw, then moves it. The drawn
 * positions are the ones before this step, as Quake's draw-then-move loop
 * gave. `oldtime` to `time` is the client's frame; `gravity` is sv_gravity.
 * @see WinQuake/r_part.c R_DrawParticles
 */
export function rStepParticles(
  time: number,
  oldtime: number,
  gravity: number,
  pools: ParticlePools,
): void {
  // a zero delta means the client is paused and particle physics is frozen
  const frametime = time - oldtime;

  const time3 = frametime * 15;
  const time2 = frametime * 10;
  const time1 = frametime * 5;
  const grav = frametime * gravity * 0.05;
  const dvel = 4 * frametime;

  const position = pools.position;
  const color = pools.color;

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
    position[c] = pOrg[o];
    position[c + 1] = pOrg[o + 1];
    position[c + 2] = pOrg[o + 2];

    // The palette colour, sRGB bytes; the backend makes them linear
    const rgba = d8to24table[pColor[idx] & 0xff];
    const k = count * 4;
    color[k] = rgba & 0xff;
    color[k + 1] = (rgba >> 8) & 0xff;
    color[k + 2] = (rgba >> 16) & 0xff;
    color[k + 3] = (rgba >>> 24) & 0xff;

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
  pools.count = count;
}

/**
 * -particles <n> sizes the pool, with C's 512 minimum and no maximum. The
 * "i < com_argc - 1" check, which keeps the default when no number follows,
 * is Ironwail's. The backend sizes its ParticlePools from
 * partState.numParticles after this.
 * @see WinQuake/r_part.c R_InitParticles
 */
export function partInitParticles(): void {
  const i = comCheckParm("-particles");

  if (i !== 0 && i < comArgsState.comArgc - 1) {
    partState.numParticles = qAtoi(comArgsState.comArgv[i + 1]);
    if (partState.numParticles < ABSOLUTE_MIN_PARTICLES) {
      partState.numParticles = ABSOLUTE_MIN_PARTICLES;
    }
  } else {
    partState.numParticles = MAX_PARTICLES;
  }

  // Hunk_AllocName. The pool is reallocated only when the size changes.
  if (particleNext.length !== partState.numParticles) {
    pOrg = new Float32Array(partState.numParticles * 3);
    pVel = new Float32Array(partState.numParticles * 3);
    pColor = new Int32Array(partState.numParticles);
    pRamp = new Float64Array(partState.numParticles);
    pDie = new Float64Array(partState.numParticles);
    pType = new Uint8Array(partState.numParticles);
    particleNext = new Int32Array(partState.numParticles);
  }

  // C's Hunk_AllocName zeroes the pool; the list is rebuilt below
  pOrg.fill(0);
  pVel.fill(0);
  pColor.fill(0);
  pRamp.fill(0);
  pType.fill(0);
  pDie.fill(-1);

  rClearParticles();
}

/**
 * The client time the scripted particles were last moved to
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles `oldtime`
 */
let scriptOldTime = 0;

/**
 * Moves the scripted particles on to the client's time and runs the surface
 * emitters. Stepping to the same time again, as timerefresh does, moves
 * nothing. `skyFrame` and `skyOrigin` are of the skyroom drawn before this
 * view, so that it rains there.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticles
 */
export function pscriptStepParticles(
  world: Model | null,
  time: number,
  frameCount: number,
  viewOrigin: Float32Array,
  skyFrame: number,
  skyOrigin: Float32Array | null,
): void {
  const frametime = Math.max(0, Math.min(time - scriptOldTime, 1));
  scriptOldTime = time;
  if (world !== null) {
    // loaded with the map, so that its first temp entity has them
    pscriptEnsureConfigs(world);
    runSurfaceEmitters(
      world,
      frametime,
      time,
      frameCount,
      viewOrigin,
      skyFrame,
      skyOrigin,
    );
  }
  pscriptUpdateParticles(world, frametime, time);
}

/**
 * fx.step (stage-6-contracts.md, Particles): the legacy particles, then the
 * scripted ones, once a frame at its first screen view. `frameCount` and
 * `viewOrigin` are the view's, for the surface emitters.
 */
export function fxStep(
  time: number,
  oldtime: number,
  gravity: number,
  pools: ParticlePools,
  world: Model | null,
  frameCount: number,
  viewOrigin: Float32Array,
  skyFrame: number,
  skyOrigin: Float32Array | null,
): void {
  rStepParticles(time, oldtime, gravity, pools);
  pscriptStepParticles(
    world,
    time,
    frameCount,
    viewOrigin,
    skyFrame,
    skyOrigin,
  );
}

/** ParticleSink.particleWeather: DarkPlaces rain or snow, scripted */
function rParticleWeather(
  mins: Float32Array,
  maxs: Float32Array,
  dir: Float32Array,
  count: number,
  colour: number,
  effect: "rain" | "snow",
): void {
  pscriptRunParticleWeather(
    cl.worldmodel,
    mins,
    maxs,
    dir,
    count,
    colour,
    effect,
    cl.time,
  );
}

/** The client's particle calls; the browser's compose installs it. */
export const fxParticleSink: ParticleSink = {
  runParticleEffect: rRunParticleEffect,
  rocketTrail: rRocketTrail,
  entityParticles: rEntityParticles,
  particleExplosion: rParticleExplosion,
  particleExplosion2: rParticleExplosion2,
  blobExplosion: rBlobExplosion,
  lavaSplash: rLavaSplash,
  teleportSplash: rTeleportSplash,
  particleWeather: rParticleWeather,
  clear: rClearParticles,
};
