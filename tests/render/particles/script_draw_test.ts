// script_draw.ts: drawing the scripted particles.

import { assertEqual, assertExists } from "../../support/assert.ts";
import * as THREE from "three";
import {
  particles,
  pscriptClearParticles,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
} from "../../../src/fx/particle_script.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { cl } = await import("../../../src/client/session.ts");
const { glCreateScriptParticleMaterial } = await import(
  "../../../src/render/materials/sprites.ts"
);
const { TR_BindClient, TR_DrawScriptParticles } = await import(
  "../../support/render_bind.ts"
);
const { rOrigin, vpn, vright, vup } = await import(
  "../../../src/render/frontend/refdef.ts"
);
TR_BindClient();

/** The values of the first mesh in the scene with an attribute of that name */
function attributeArray(
  scene: THREE.Scene,
  name: string,
): THREE.TypedArray | null {
  let array: THREE.TypedArray | null = null;
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      array ??= o.geometry.getAttribute(name)?.array ?? null;
    }
  });
  return array;
}

Deno.test("particles move with the client's time, not with each draw", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count: number) =>
    pscriptRunEffect(null, "test.drift", new Float32Array(3), null, count, 10);
  try {
    // the first call loads the configs for this map, dropping any types
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part drift\n{\ncount 1\ndie 100\ngravity 100\n}\n",
    );
    cl.oldtime = cl.time = 10;
    TR_DrawScriptParticles(scene);
    spawn(1);

    // gravity changes the velocity after the position: two frames to fall
    for (const time of [10.1, 10.2]) {
      cl.oldtime = cl.time;
      cl.time = time;
      TR_DrawScriptParticles(scene);
    }
    const fallen = particles.org[2];
    assertEqual(fallen < 0, true, "fell");
    // timerefresh draws on while the client's last frame time stands
    TR_DrawScriptParticles(scene);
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
  const spawn = (count: number) =>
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
    TR_DrawScriptParticles(scene);
    const tint = attributeArray(scene, "tint");
    assertExists(tint, "drawn");
    assertEqual(tint[0], 0, "below 0");
    assertEqual(tint[1], 1, "above 1");
  } finally {
    pscriptClearParticles();
    cl.time = time;
    cl.oldtime = oldtime;
  }
});

Deno.test("scripted particles are not fogged, in any blend mode", () => {
  for (const blend of ["blend", "adda", "invmodc", "premul"] as const) {
    const material = glCreateScriptParticleMaterial("ball", blend, false);
    assertEqual(material.fog, false, blend);
    material.dispose();
  }
});

Deno.test("particles draw after what joined the scene since the last frame", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count: number) =>
    pscriptRunEffect(null, "test.over", new Float32Array(3), null, count, 10);
  try {
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part over\n{\ncount 1\ndie 100\n}\n",
    );
    cl.oldtime = cl.time = 10;
    spawn(1);
    TR_DrawScriptParticles(scene);
    const mesh = scene.children[0];
    // a brush entity is taken out and added again every frame
    const door = new THREE.Group();
    const sprite = new THREE.Group();
    scene.add(door, sprite);
    TR_DrawScriptParticles(scene);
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

Deno.test("a textured particle faces the view and grows with its distance", () => {
  const { time, oldtime } = cl;
  const scene = new THREE.Scene();
  const spawn = (count: number) =>
    pscriptRunEffect(null, "test.face", new Float32Array(3), null, count, 10);
  const saved = [rOrigin, vpn, vright, vup].map((v) => Array.from(v));
  try {
    spawn(0);
    pscriptParseParticleEffectFile(
      "test",
      "r_part face\n{\ntype normal\ncount 1\ndie 100\nscale 5\nscalefactor 0\n}\n",
    );
    cl.oldtime = cl.time = 10;
    spawn(1);
    particles.org.set([0, 0, 0]);
    particles.vel.set([0, 0, 0]);
    particles.angle[0] = 0;
    // looking along +x from 100 units away
    rOrigin.set([-100, 0, 0]);
    vpn.set([1, 0, 0]);
    vright.set([0, -1, 0]);
    vup.set([0, 0, 1]);
    TR_DrawScriptParticles(scene);
    const position = attributeArray(scene, "position");
    assertExists(position, "drawn");
    // 1.5 * (0.25 + 100 units * scale 5 * 0.001)
    const r = 1.125;
    assertEqual(
      Array.from(position.subarray(0, 12), (n) => n + 0).join(),
      [0, 0, -r, 0, r, 0, 0, 0, r, 0, -r, 0].join(),
      "below, left, above and right of the particle",
    );
  } finally {
    [rOrigin, vpn, vright, vup].forEach((v, i) => v.set(saved[i]));
    pscriptClearParticles();
    cl.time = time;
    cl.oldtime = oldtime;
  }
});
