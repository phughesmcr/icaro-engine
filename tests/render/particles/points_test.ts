// points.ts and fx/particles.ts: particles and their limit.

import { assertEqual, assertExists, assertNear } from "../../support/assert.ts";
import * as THREE from "three";
import { comArgsState } from "../../../src/console/args_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { cl } = await import("../../../src/client/session.ts");
const glquake = await import("../../../src/render/definitions.ts");
const { sv_gravity } = await import("../../../src/sim/phys_cvars.ts");
const { cvarFindVar, cvarRegisterVariable, cvarSet } = await import(
  "../../../src/console/cvar.ts"
);
const { rInitParticles, rSetParticleScene } = await import(
  "../../../src/render/particles/points.ts"
);
const { rClearParticles, rRocketTrail, partState } = await import(
  "../../../src/fx/particles.ts"
);
const { TR_BindClient, TR_DrawParticles } = await import(
  "../../support/render_bind.ts"
);
TR_BindClient();
const common = await import("../../../src/console/args.ts");
const r_part = {
  ...(await import("../../../src/render/particles/points.ts")),
  ...(await import("../../../src/fx/particles.ts")),
};

Deno.test("particle physics stays frozen at zero client-time delta", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();

  try {
    rInitParticles();
    rSetParticleScene(scene);
    cl.time = 10;
    cl.oldtime = 10;
    rRocketTrail(
      new Float32Array([0, 0, 0]),
      new Float32Array([2, 0, 0]),
      3,
    );

    TR_DrawParticles();
    assertEqual(scene.children.length, 1, "paused particle remains visible");
    const positions = scene.children[0].userData.positionAttribute.array;
    const pausedX = positions[0];
    const pausedY = positions[1];
    const pausedZ = positions[2];

    TR_DrawParticles();
    assertEqual(positions[0], pausedX, "paused particle x");
    assertEqual(positions[1], pausedY, "paused particle y");
    assertEqual(positions[2], pausedZ, "paused particle z");

    cl.oldtime = 9.9;
    TR_DrawParticles();
    TR_DrawParticles();
    if (
      positions[0] === pausedX && positions[1] === pausedY &&
      positions[2] === pausedZ
    ) {
      throw new Error("particle did not resume after client time advanced");
    }
  } finally {
    rClearParticles();
    TR_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("particles read live gravity from the registered cvar", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldGravity = sv_gravity.string;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();

  try {
    const registeredGravity = cvarFindVar("sv_gravity");
    if (registeredGravity == null) cvarRegisterVariable(sv_gravity);

    rInitParticles();
    rSetParticleScene(scene);
    cvarSet("sv_gravity", "0");
    cl.time = 10;
    cl.oldtime = 9.9;
    rRocketTrail(
      new Float32Array([0, 0, 0]),
      new Float32Array([2, 0, 0]),
      2,
    );

    TR_DrawParticles();
    const positions = scene.children[0].userData.positionAttribute.array;
    const startZ = positions[2];
    TR_DrawParticles();
    assertNear(positions[2], startZ, 1e-6, "zero-gravity particle height");

    cvarSet("sv_gravity", "200");
    TR_DrawParticles();
    assertNear(
      positions[2],
      startZ,
      1e-6,
      "gravity applies after current draw",
    );
    TR_DrawParticles();
    assertNear(
      positions[2],
      startZ,
      1e-6,
      "gravity movement renders on the next draw",
    );
    TR_DrawParticles();
    assertNear(
      positions[2],
      startZ - 0.1,
      1e-6,
      "live gravity particle height",
    );
  } finally {
    rClearParticles();
    TR_DrawParticles();
    cvarSet("sv_gravity", oldGravity);
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

const { rParticleExplosion, rMarkParticleUpload } = r_part;

Deno.test("R_MarkParticleUpload uploads only the live particles", () => {
  const attribute = new THREE.InstancedBufferAttribute(
    new Float32Array(30 * 3),
    3,
  );

  rMarkParticleUpload(attribute, 10);
  rMarkParticleUpload(attribute, 25);
  const ranges = attribute.updateRanges;
  assertEqual(ranges.length, 1, "one range");
  assertEqual(ranges[0].start, 0, "range start");
  assertEqual(ranges[0].count, 75, "range length in floats");
  // needsUpdate is write-only: setting it raises the version
  assertEqual(attribute.version, 2, "needsUpdate");
});

// Fills the pool with explosions (1024 particles each), draws once and
// returns the points mesh, or null if nothing was drawn
function fillAndDraw(scene: THREE.Scene): THREE.Object3D | null {
  rSetParticleScene(scene);
  cl.time = 10;
  cl.oldtime = 10;
  const org = new Float32Array(3);
  for (let i = 0; i < 40; i++) rParticleExplosion(org);
  TR_DrawParticles();
  return scene.children.length > 0 ? scene.children[0] : null;
}

Deno.test("-particles sizes the pool like r_part.c R_InitParticles", () => {
  const oldArgv = comArgsState.comArgv;
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();

  try {
    // Default: MAX_PARTICLES
    common.comInitArgv(["quake"]);
    rInitParticles();
    const small = fillAndDraw(new THREE.Scene());
    assertEqual(partState.numParticles, 16384, "default size");
    assertExists(small, "default pool drawn");
    assertEqual(
      small.count,
      16384,
      "default pool fills at 16384",
    );

    // Below ABSOLUTE_MIN_PARTICLES: raised to 512
    common.comInitArgv(["quake", "-particles", "100"]);
    rInitParticles();
    assertEqual(partState.numParticles, 512, "clamped to the minimum");
    assertEqual(small.parent, null, "the old mesh left the scene");
    const scene512 = new THREE.Scene();
    const mesh512 = fillAndDraw(scene512);
    assertExists(mesh512, "512 drawn");
    assertEqual(mesh512 !== small, true, "a new mesh for the new buffers");
    assertEqual(mesh512.count, 512, "pool fills at 512");
    assertEqual(
      mesh512.userData.positionAttribute.array.length,
      512 * 3,
      "position buffer size",
    );

    // No upper cap; the upload buffers follow the pool
    common.comInitArgv(["quake", "-particles", "20000"]);
    rInitParticles();
    const bigScene = new THREE.Scene();
    const big = fillAndDraw(bigScene);
    assertExists(big, "20000 drawn");
    assertEqual(partState.numParticles, 20000, "no maximum");
    assertEqual(big.count, 20000, "pool fills at 20000");
    assertEqual(
      big.userData.positionAttribute.array.length,
      20000 * 3,
      "position buffer size",
    );
    assertEqual(
      big.userData.colorAttribute.array.length,
      20000 * 4,
      "color buffer size",
    );
    // The colours upload as the pool's own RGBA8 bytes, decoded in the shader
    const colors = big.userData.colorAttribute;
    assertEqual(colors.array instanceof Uint8Array, true, "RGBA8 colours");
    assertEqual(colors.itemSize, 4, "four bytes a particle");
    assertEqual(colors.normalized, true, "normalized to [0, 1]");

    // Re-initialising at the same size keeps the mesh and its buffers
    rInitParticles();
    rClearParticles();
    assertEqual(
      fillAndDraw(bigScene) === big,
      true,
      "same size keeps the mesh",
    );

    // Ironwail: no number after -particles keeps the default
    common.comInitArgv(["quake", "-particles"]);
    rInitParticles();
    assertEqual(partState.numParticles, 16384, "trailing -particles");
  } finally {
    common.comInitArgv(oldArgv);
    rInitParticles();
    rClearParticles();
    TR_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("blob particles live 1 or 1.4 seconds, as (rand()&8)*0.05", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const oldRandom = Math.random;

  // draws one blob explosion's particles `age` seconds after it, returns how
  // many are left
  function left(roll: number, age: number): number {
    rClearParticles();
    cl.time = 10;
    cl.oldtime = 10;
    Math.random = () => roll;
    r_part.rBlobExplosion(new Float32Array(3));
    Math.random = oldRandom;
    cl.time = 10 + age;
    cl.oldtime = cl.time;
    TR_DrawParticles();
    return scene.children[0]?.count ?? 0;
  }

  const scene = new THREE.Scene();
  try {
    rInitParticles();
    rSetParticleScene(scene);
    // (8 &) of a low roll is 0 and of a high roll is 8
    assertEqual(left(0.3, 0.99), 1024, "alive before a second");
    assertEqual(left(0.3, 1.01), 0, "short blobs die after a second");
    assertEqual(left(0.99, 1.39), 1024, "long blobs last 1.4 s");
    assertEqual(left(0.99, 1.41), 0, "and no longer");
  } finally {
    Math.random = oldRandom;
    rClearParticles();
    TR_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("particles move by the whole client time step, however long", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const oldRandom = Math.random;
  const scene = new THREE.Scene();

  try {
    rInitParticles();
    rClearParticles();
    rSetParticleScene(scene);
    // every blob particle starts at 8 8 8 with velocity 128 128 128
    cl.time = 10;
    cl.oldtime = 10;
    Math.random = () => 0.75;
    r_part.rBlobExplosion(new Float32Array(3));
    Math.random = oldRandom;

    // a draw shows the particles where they are, then moves them
    cl.oldtime = 9;
    TR_DrawParticles();
    cl.oldtime = 10;
    TR_DrawParticles();
    const positions = scene.children[0].userData.positionAttribute.array;
    assertNear(positions[0], 136, 1e-3, "a 1 s step is 1 s of travel");
  } finally {
    Math.random = oldRandom;
    rClearParticles();
    TR_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

Deno.test("a view without the world takes the particles out, the next view with it puts them back", () => {
  const scene = new THREE.Scene();
  rInitParticles();
  rSetParticleScene(scene);
  rClearParticles();
  rRocketTrail(new Float32Array([0, 0, 0]), new Float32Array([2, 0, 0]), 3);
  TR_DrawParticles();
  assertEqual(scene.children.length, 1, "drawn");
  const mesh = scene.children[0];
  const count = mesh.count;

  r_part.rHideParticles();
  assertEqual(scene.children.length, 0, "hidden");
  r_part.rShowParticles();
  assertEqual(scene.children[0], mesh, "back for the next view");
  assertEqual(mesh.count, count, "what was uploaded is kept");

  // r_particles 0 removes them, and a view must not bring them back
  r_part.rHideParticles();
  const saved = r_part.r_particles.value;
  r_part.r_particles.value = 0;
  try {
    TR_DrawParticles();
    r_part.rShowParticles();
    assertEqual(scene.children.length, 0, "r_particles 0");
  } finally {
    r_part.r_particles.value = saved;
  }
});
