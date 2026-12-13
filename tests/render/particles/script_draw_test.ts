// script_draw.ts: drawing the scripted particles.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import {
  particles,
  pscriptClearParticles,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
} from "../../../src/fx/particle_script.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const THREE = await import("three");
const { cl } = await import("../../../src/client/session.ts");
const { rDrawScriptParticles } = await import(
  "../../../src/render/particles/script_draw.ts"
);
const { glCreateScriptParticleMaterial } = await import(
  "../../../src/render/materials.ts"
);
const { TR_BindClient } = await import("../../support/render_bind.ts");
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

Deno.test("particles draw after what joined the scene since the last frame", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count) =>
    pscriptRunEffect(null, "test.over", new Float32Array(3), null, count, 10);
  try {
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part over\n{\ncount 1\ndie 100\n}\n",
    );
    cl.oldtime = cl.time = 10;
    spawn(1);
    rDrawScriptParticles(scene);
    const mesh = scene.children[0];
    // a brush entity is taken out and added again every frame
    const door = new THREE.Group();
    const sprite = new THREE.Group();
    scene.add(door, sprite);
    rDrawScriptParticles(scene);
    assertEqual(scene.children.length, 3, "none lost");
    assertEqual(scene.children[0], door, "door");
    assertEqual(scene.children[1], sprite, "sprite");
    assertEqual(scene.children[2], mesh, "particles last");
  } finally {
    pscriptClearParticles();
    cl.time = time;
    cl.oldtime = oldtime;
  }
});
