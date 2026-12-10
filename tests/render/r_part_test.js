// r_part.ts: particles and their limit.
import { assertEqual, assertNear } from "../support/assert.js";
import { r_state } from "../../src/render/r_state.ts";
import { com_args_state } from "../../src/core/common/com_args_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/gl_rsurf.ts");
const THREE = await import("three");
const { cl } = await import("../../src/core/client/client.ts");
const glquake = await import("../../src/render/glquake.ts");
const { sv_gravity } = await import("../../src/core/server/sv_phys.ts");
const { Cvar_FindVar, Cvar_RegisterVariable, Cvar_Set } = await import(
  "../../src/core/console/cvar.ts"
);
const {
  R_InitParticles,
  R_SetParticleScene,
  R_ClearParticles,
  R_RocketTrail,
  R_DrawParticles,
} = await import("../../src/render/r_part.ts");
const { TR_BindClient } = await import("../support/render_bind.js");
TR_BindClient();
const common = await import("../../src/core/common/common.ts");
const r_part = await import("../../src/render/r_part.ts");

Deno.test("particle physics stays frozen at zero client-time delta", () => {
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();
  const scene = new THREE.Scene();

  try {
    R_InitParticles();
    R_SetParticleScene(scene);
    cl.time = 10;
    cl.oldtime = 10;
    R_RocketTrail(
      new Float32Array([0, 0, 0]),
      new Float32Array([2, 0, 0]),
      3,
    );

    R_DrawParticles();
    assertEqual(scene.children.length, 1, "paused particle remains visible");
    const positions = scene.children[0].userData.positionAttribute.array;
    const pausedX = positions[0];
    const pausedY = positions[1];
    const pausedZ = positions[2];

    R_DrawParticles();
    assertEqual(positions[0], pausedX, "paused particle x");
    assertEqual(positions[1], pausedY, "paused particle y");
    assertEqual(positions[2], pausedZ, "paused particle z");

    cl.oldtime = 9.9;
    R_DrawParticles();
    R_DrawParticles();
    if (
      positions[0] === pausedX && positions[1] === pausedY &&
      positions[2] === pausedZ
    ) {
      throw new Error("particle did not resume after client time advanced");
    }
  } finally {
    R_ClearParticles();
    R_DrawParticles();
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
    const registeredGravity = Cvar_FindVar("sv_gravity");
    if (registeredGravity == null) Cvar_RegisterVariable(sv_gravity);
    assertEqual(
      Cvar_FindVar("sv_gravity"),
      sv_gravity,
      "gravity cvar identity",
    );

    R_InitParticles();
    R_SetParticleScene(scene);
    Cvar_Set("sv_gravity", "0");
    cl.time = 10;
    cl.oldtime = 9.9;
    R_RocketTrail(
      new Float32Array([0, 0, 0]),
      new Float32Array([2, 0, 0]),
      2,
    );

    R_DrawParticles();
    const positions = scene.children[0].userData.positionAttribute.array;
    const startZ = positions[2];
    R_DrawParticles();
    assertNear(positions[2], startZ, 1e-6, "zero-gravity particle height");

    Cvar_Set("sv_gravity", "200");
    R_DrawParticles();
    assertNear(
      positions[2],
      startZ,
      1e-6,
      "gravity applies after current draw",
    );
    R_DrawParticles();
    assertNear(
      positions[2],
      startZ,
      1e-6,
      "gravity movement renders on the next draw",
    );
    R_DrawParticles();
    assertNear(
      positions[2],
      startZ - 0.1,
      1e-6,
      "live gravity particle height",
    );
  } finally {
    R_ClearParticles();
    R_DrawParticles();
    Cvar_Set("sv_gravity", oldGravity);
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});

const { R_ParticleExplosion, R_MarkParticleUpload } = r_part;

Deno.test("R_MarkParticleUpload uploads only the live particles", () => {
  const ranges = [];
  const attribute = {
    itemSize: 3,
    needsUpdate: false,
    clearUpdateRanges() {
      ranges.length = 0;
    },
    addUpdateRange(start, count) {
      ranges.push([start, count]);
    },
  };

  R_MarkParticleUpload(attribute, 10);
  R_MarkParticleUpload(attribute, 25);
  assertEqual(ranges.length, 1, "one range");
  assertEqual(ranges[0][0], 0, "range start");
  assertEqual(ranges[0][1], 75, "range length in floats");
  assertEqual(attribute.needsUpdate, true, "needsUpdate");

  // The server shim has no update ranges
  const plain = { itemSize: 3, needsUpdate: false };
  R_MarkParticleUpload(plain, 5);
  assertEqual(plain.needsUpdate, true, "plain attribute needsUpdate");
});

// Fills the pool with explosions (1024 particles each), draws once and
// returns the points mesh, or null if nothing was drawn
function fillAndDraw(scene) {
  R_SetParticleScene(scene);
  cl.time = 10;
  cl.oldtime = 10;
  const org = new Float32Array(3);
  for (let i = 0; i < 40; i++) R_ParticleExplosion(org);
  R_DrawParticles();
  return scene.children.length > 0 ? scene.children[0] : null;
}

Deno.test("-particles sizes the pool like r_part.c R_InitParticles", () => {
  const oldArgv = com_args_state.com_argv;
  const oldTime = cl.time;
  const oldOldtime = cl.oldtime;
  const oldTextures = glquake._allGameTextures.slice();

  try {
    // Default: MAX_PARTICLES
    common.COM_InitArgv(["quake"]);
    R_InitParticles();
    const small = fillAndDraw(new THREE.Scene());
    assertEqual(r_state.r_numparticles, 16384, "default size");
    assertEqual(
      small.count,
      16384,
      "default pool fills at 16384",
    );

    // Below ABSOLUTE_MIN_PARTICLES: raised to 512
    common.COM_InitArgv(["quake", "-particles", "100"]);
    R_InitParticles();
    assertEqual(r_state.r_numparticles, 512, "clamped to the minimum");
    assertEqual(small.parent, null, "the old mesh left the scene");
    const scene512 = new THREE.Scene();
    const mesh512 = fillAndDraw(scene512);
    assertEqual(mesh512 !== small, true, "a new mesh for the new buffers");
    assertEqual(mesh512.count, 512, "pool fills at 512");
    assertEqual(
      mesh512.userData.positionAttribute.array.length,
      512 * 3,
      "position buffer size",
    );

    // No upper cap; the upload buffers follow the pool
    common.COM_InitArgv(["quake", "-particles", "20000"]);
    R_InitParticles();
    const big = fillAndDraw(new THREE.Scene());
    assertEqual(r_state.r_numparticles, 20000, "no maximum");
    assertEqual(big.count, 20000, "pool fills at 20000");
    assertEqual(
      big.userData.positionAttribute.array.length,
      20000 * 3,
      "position buffer size",
    );
    assertEqual(
      big.userData.colorAttribute.array.length,
      20000 * 3,
      "color buffer size",
    );

    // Re-initialising at the same size keeps the mesh and its buffers
    R_InitParticles();
    R_ClearParticles();
    assertEqual(
      fillAndDraw(big.parent) === big,
      true,
      "same size keeps the mesh",
    );

    // Ironwail: no number after -particles keeps the default
    common.COM_InitArgv(["quake", "-particles"]);
    R_InitParticles();
    assertEqual(r_state.r_numparticles, 16384, "trailing -particles");
  } finally {
    common.COM_InitArgv(oldArgv);
    R_InitParticles();
    R_ClearParticles();
    R_DrawParticles();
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
  function left(roll, age) {
    R_ClearParticles();
    cl.time = 10;
    cl.oldtime = 10;
    Math.random = () => roll;
    r_part.R_BlobExplosion(new Float32Array(3));
    Math.random = oldRandom;
    cl.time = 10 + age;
    cl.oldtime = cl.time;
    R_DrawParticles();
    return scene.children[0]?.count ?? 0;
  }

  const scene = new THREE.Scene();
  try {
    R_InitParticles();
    R_SetParticleScene(scene);
    // (8 &) of a low roll is 0 and of a high roll is 8
    assertEqual(left(0.3, 0.99), 1024, "alive before a second");
    assertEqual(left(0.3, 1.01), 0, "short blobs die after a second");
    assertEqual(left(0.99, 1.39), 1024, "long blobs last 1.4 s");
    assertEqual(left(0.99, 1.41), 0, "and no longer");
  } finally {
    Math.random = oldRandom;
    R_ClearParticles();
    R_DrawParticles();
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
    R_InitParticles();
    R_ClearParticles();
    R_SetParticleScene(scene);
    // every blob particle starts at 8 8 8 with velocity 128 128 128
    cl.time = 10;
    cl.oldtime = 10;
    Math.random = () => 0.75;
    r_part.R_BlobExplosion(new Float32Array(3));
    Math.random = oldRandom;

    // a draw shows the particles where they are, then moves them
    cl.oldtime = 9;
    R_DrawParticles();
    cl.oldtime = 10;
    R_DrawParticles();
    const positions = scene.children[0].userData.positionAttribute.array;
    assertNear(positions[0], 136, 1e-3, "a 1 s step is 1 s of travel");
  } finally {
    Math.random = oldRandom;
    R_ClearParticles();
    R_DrawParticles();
    cl.time = oldTime;
    cl.oldtime = oldOldtime;
    glquake._allGameTextures.splice(
      0,
      glquake._allGameTextures.length,
      ...oldTextures,
    );
  }
});
