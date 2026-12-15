// src/render/view_buffers.ts: unpacking the read-back target, and which mesh
// has which label. The pixels need a GPU (the browser check covers them).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import * as THREE from "three";
import { vidState } from "../../src/platform/vid_state.ts";
await import("../../src/render/world_surfaces.ts");
const { rReadViewBuffers, rUnpackViewBuffers } = await import(
  "../../src/render/view_buffers.ts"
);
const { QUAKE_LABEL_GUN } = await import("../../src/render/definitions.ts");
const { rState } = await import("../../src/render/render_state.ts");
const { threeTables } = await import("../../src/render/scene_tables.ts");

// 2x2 RGBA floats: R depth, G label, rows in reading order
const PIXELS = new Float32Array([
  [10.5, 1, 0, 1],
  [20, 0, 0, 1],
  [30, 700, 0, 1],
  [0, 0, 0, 0],
].flat());

Deno.test("view buffers: depth from red, labels from green", () => {
  const b = rUnpackViewBuffers(PIXELS, 2, 2, false);
  assert(b.width === 2 && b.height === 2, "size");
  assert(b.depth.join() === "10.5,20,30,0", "depth " + b.depth);
  assert(b.labels.join() === "1,0,700,0", "labels " + b.labels);
});

Deno.test("view buffers: rows read bottom first are turned over", () => {
  const b = rUnpackViewBuffers(PIXELS, 2, 2, true);
  assert(b.depth.join() === "30,0,10.5,20", "depth " + b.depth);
  assert(b.labels.join() === "700,0,1,0", "labels " + b.labels);
});

Deno.test("view buffers: each mesh has its instance's label, the weapon and shadows are left out", async () => {
  const mesh = (label, material = {}) => {
    const m = new THREE.Mesh(
      new THREE.BufferGeometry(),
      Object.assign(new THREE.MeshBasicMaterial(), material),
    );
    m._quakeLabel = label;
    return m;
  };
  const scene = new THREE.Scene();
  const world = mesh(undefined);
  const water = mesh(undefined, { depthWrite: false });
  const gun = mesh(QUAKE_LABEL_GUN);
  const monster = mesh(7);
  const shadow = mesh(undefined, { userData: { quakeKind: "shadow" } });
  const ghost = mesh(0, { depthWrite: false }); // a static entity
  const door = new THREE.Group();
  door._quakeLabel = 12;
  const panel = mesh(undefined, { depthWrite: false });
  door.add(panel);
  const glow = new THREE.Sprite();
  const all = { world, water, gun, monster, shadow, ghost, panel, glow };
  scene.add(world, water, gun, monster, shadow, ghost, door, glow);
  const materials = Object.values(all).map((m) => m.material);

  let seen = null;
  const r = {
    xr: { isPresenting: false },
    backend: {},
    getRenderTarget: () => null,
    getClearAlpha: () => 1,
    getClearColor: () => {},
    setRenderTarget: () => {},
    setClearColor: () => {},
    clear: () => {},
    render: () => {
      seen = Object.entries(all).filter(([_, m]) => m.visible)
        .map(([name, m]) => [name, m.userData.quakeLabel]);
    },
    readRenderTargetPixelsAsync: () => Promise.resolve(PIXELS),
  };
  const old = [vidState.renderer, rState.scene, rState.camera];
  const { view } = threeTables;
  try {
    vidState.renderer = r;
    rState.scene = scene;
    rState.camera = new THREE.PerspectiveCamera();
    view.signon = false;
    assert(rReadViewBuffers(2, 2) === null, "no map");
    view.signon = true;
    const buffers = await rReadViewBuffers(2, 2);
    assert(buffers.labels.join() === "1,0,700,0", "labels " + buffers.labels);
  } finally {
    view.signon = false;
    [vidState.renderer, rState.scene, rState.camera] = old;
  }
  assert(
    JSON.stringify(seen) ===
      '[["world",0],["monster",7],["ghost",0],["panel",12]]',
    JSON.stringify(seen),
  );
  Object.values(all).forEach((m, i) => {
    assert(m.material === materials[i] && m.visible === true, "put back");
  });
});
