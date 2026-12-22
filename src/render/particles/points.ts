// Origin: WinQuake/r_part.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/r_part.c
// Draws the legacy particles: the instanced sprite, its textures and material,
// and the upload of the live range from the scene's ParticlePools. The pool,
// spawners and physics are in fx/particles.ts, which has no three.js.

import { URL_SAFE } from "../../platform/trust.ts";
import * as THREE from "three";
import { isXRActive, XR_SCALE } from "../../platform/vid_state.ts";
import { glRegisterTexture } from "../definitions.ts";
import {
  glCreateParticleMaterial,
  glSetParticleMaterialSize,
  glSetParticleMaterialTexture,
  glSetParticleUnits,
} from "../materials.ts";
import type { ParticleNodeMaterial } from "../materials.ts";
import { partInitParticles, partState } from "../../fx/particles.ts";
import { srgbToLinearValue } from "../../sim/mathlib.ts";
import { rSceneSizeParticles, threeTables } from "../scene_tables.ts";
import type { ParticlePools } from "../../platform/ports/scene_port.ts";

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

// Precomputed sRGB -> linear lookup table (256 entries), for script_draw.ts's
// vertex colours; id's particles decode in their material instead.
export const srgbToLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  srgbToLinear[i] = srgbToLinearValue(i / 255);
}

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
 * scene_passes.ts rInit.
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
 * Quake depth-scaled size in TSL (materials.ts).
 */
const PARTICLE_SIZE = 1.5;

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
 * Reads -particles and sizes the pool (fx/particles.ts), then the scene's
 * ParticlePools and this draw's colour buffer to match. The points geometry
 * wraps the old buffers, so a new size drops it and rDrawParticles builds a
 * new one.
 * @see WinQuake/r_part.c R_InitParticles
 */
export function rInitParticles(): void {
  partInitParticles();
  const resized = rSceneSizeParticles(partState.numParticles);
  if (resized) {
    if (pointsMesh !== null) {
      if (pointsMesh.parent) pointsMesh.parent.remove(pointsMesh);
      pointsMaterial!.dispose(); // built with the mesh
      pointsMesh = null;
      positionAttribute = null;
      colorAttribute = null;
      pointsMaterial = null;
    }
  }

  rInitParticleTexture();
}

/** The three.js scene the particle points mesh lives in (rInit). */
export function rSetParticleScene(scene: THREE.Scene | null): void {
  _scene = scene;
}

/**
 * Not in C. Three.js uploads a whole buffer attribute when needsUpdate is set;
 * limit the upload to the first count particles, which are the live ones.
 */
export function rMarkParticleUpload(
  attribute: THREE.InstancedBufferAttribute,
  count: number,
): void {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

/**
 * Web-only: lazy creation of the instanced Sprite billboard mesh, moved out
 * of rDrawParticles so warmup.ts can reach the material before frame 1.
 */
function rEnsureParticleMesh(): void {
  if (pointsMesh === null) {
    positionAttribute = new THREE.InstancedBufferAttribute(
      threeTables.particles.position,
      3,
    );
    // The pool's RGBA8 bytes, sRGB; normalized to [0, 1] on fetch, and the
    // material decodes them to linear. Wraps the pool, so no copy per frame.
    colorAttribute = new THREE.InstancedBufferAttribute(
      threeTables.particles.color,
      4,
      true,
    );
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

// Web-only (warmup.ts): the material rDrawParticles draws with
export function rGetParticleMaterial(): ParticleNodeMaterial {
  rEnsureParticleMesh();
  return pointsMaterial!; // rEnsureParticleMesh just built it
}

/**
 * Draws what fx's step wrote to `pools`: uploads the live range of positions
 * and of RGBA8 colours. The material decodes the sRGB colours to linear.
 * @see WinQuake/r_part.c R_DrawParticles
 */
export function rDrawParticles(pools: ParticlePools): void {
  if (_scene === null) return;
  const count = pools.count;
  hiddenByView = false;

  // Render particles as THREE.Points. QuakeSpasm's R_DrawParticles returns
  // at once for r_particles 0; fx's step, its CL_RunParticles, still ran.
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
  if (
    _scene !== null && pointsMesh !== null &&
    (pointsMesh.parent !== null || hiddenByView)
  ) {
    hiddenByView = false;
    rAddLast(_scene, pointsMesh);
  }
}

/** Whether rHideParticles took the mesh out, for the next view to put back */
let hiddenByView = false;

/**
 * Takes the particles out of the scene for a view without the world, which
 * shows none; what rDrawParticles uploaded stays for the next view with one
 * @see Quakespasm-Spiked Quake/gl_rmain.c R_RenderView
 */
export function rHideParticles(): void {
  if (_scene !== null && pointsMesh !== null && pointsMesh.parent !== null) {
    _scene.remove(pointsMesh);
    hiddenByView = true;
  }
}
