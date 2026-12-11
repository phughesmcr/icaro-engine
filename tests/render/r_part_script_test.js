// r_part_script.ts: drawing the scripted particles.
import { assertEqual } from "../support/assert.js";
import {
  particles,
  pscriptClearParticles,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
} from "../../src/core/client/part_script.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/gl_rsurf.ts");
const THREE = await import("three");
const { cl } = await import("../../src/core/client/client.ts");
const { rDrawScriptParticles } = await import(
  "../../src/render/r_part_script.ts"
);
const { glCreateScriptParticleMaterial } = await import(
  "../../src/render/gl_materials.ts"
);
const { TR_BindClient } = await import("../support/render_bind.js");
TR_BindClient();

Deno.test("particles move with the client's time, not with each draw", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count) =>
    pscriptRunEffect(null, "test.drift", new Float32Array(3), null, count, 10);
  try {
    // the first call loads the configs for this map, dropping any types
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part drift\n{\ncount 1\ndie 100\ngravity 100\n}\n",
    );
    cl.oldtime = cl.time = 10;
    rDrawScriptParticles(scene);
    spawn(1);

    // gravity changes the velocity after the position: two frames to fall
    for (const time of [10.1, 10.2]) {
      cl.oldtime = cl.time;
      cl.time = time;
      rDrawScriptParticles(scene);
    }
    const fallen = particles.org[2];
    assertEqual(fallen < 0, true, "fell");
    // timerefresh draws on while the client's last frame time stands
    rDrawScriptParticles(scene);
    assertEqual(particles.org[2], fallen, "no further");
  } finally {
    pscriptClearParticles();
    cl.time = time;
    cl.oldtime = oldtime;
  }
});

Deno.test("a colour a ramp or delta took out of range is clamped, not wrapped", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count) =>
    pscriptRunEffect(null, "test.dim", new Float32Array(3), null, count, 10);
  try {
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part dim\n{\ncount 1\ndie 100\nrgb 255 255 255\n}\n",
    );
    cl.oldtime = cl.time = 10;
    spawn(1);
    particles.rgba.set([-0.5, 2, 0.5, 1]);
    rDrawScriptParticles(scene);
    let tint = null;
    scene.traverse((o) => {
      tint ??= o.geometry?.getAttribute("tint")?.array ?? null;
    });
    assertEqual(tint !== null, true, "drawn");
    assertEqual(tint[0], 0, "below 0");
    assertEqual(tint[1], 1, "above 1");
  } finally {
    pscriptClearParticles();
    cl.time = time;
    cl.oldtime = oldtime;
  }
});

Deno.test("scripted particles are not fogged, in any blend mode", () => {
  for (const blend of ["blend", "adda", "invmodc", "premul"]) {
    const material = glCreateScriptParticleMaterial("ball", blend, false);
    assertEqual(material.fog, false, blend);
    material.dispose();
  }
});
