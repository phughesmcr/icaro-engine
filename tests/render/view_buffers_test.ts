// src/render/view_buffers.ts: unpacking the read-back target, and which mesh
// has which label. The pixels need a GPU (the browser check covers them).

import { assert, assertExists } from "../support/assert.ts";
import { fakeRenderer, fakeXr } from "../support/render_fakes.ts";
import * as THREE from "three";
import { NodeFrame, UniformNode } from "three/webgpu";
import { vidState } from "../../src/platform/vid_state.ts";
import type { QuakeObject3D } from "../../src/render/definitions.ts";
import type { AliasMaterial } from "../../src/render/materials/alias.ts";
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

/** A renderer that calls `render` for the labels' pass and reads back PIXELS */
const readBackRenderer = (render: () => void) =>
  fakeRenderer({
    xr: fakeXr(),
    backend: {},
    getRenderTarget: () => null,
    getClearAlpha: () => 1,
    getClearColor: () => {},
    setRenderTarget: () => {},
    setClearColor: () => {},
    clear: () => {},
    render,
    readRenderTargetPixelsAsync: () => Promise.resolve(PIXELS),
  });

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
  const mesh = (
    label: number | undefined,
    material: Partial<THREE.Material> = {},
  ) => {
    const m: QuakeObject3D<THREE.Mesh> = new THREE.Mesh(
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
  const door: QuakeObject3D<THREE.Group> = new THREE.Group();
  door._quakeLabel = 12;
  const panel = mesh(undefined, { depthWrite: false });
  door.add(panel);
  const glow = new THREE.Sprite();
  const all = { world, water, gun, monster, shadow, ghost, panel, glow };
  scene.add(world, water, gun, monster, shadow, ghost, door, glow);
  const materials = Object.values(all).map((m) => m.material);

  let seen: [name: string, label: unknown][] = [];
  const r = readBackRenderer(() => {
    seen = Object.entries(all).filter(([_, m]) => m.visible)
      .map(([name, m]) => [name, m.userData.quakeLabel]);
  });
  const old = [vidState.renderer, rState.scene, rState.camera] as const;
  const { view } = threeTables;
  try {
    vidState.renderer = r;
    rState.scene = scene;
    rState.camera = new THREE.PerspectiveCamera();
    view.signon = false;
    assert(rReadViewBuffers(2, 2) === null, "no map");
    view.signon = true;
    const buffers = await rReadViewBuffers(2, 2);
    assertExists(buffers, "read back");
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

Deno.test("view buffers: a model's stand-in draws with its own pose, not the last model's", async () => {
  const { glCreateAliasMaterial } = await import(
    "../../src/render/materials/alias.ts"
  );
  const monster = (label: number, lerp: number) => {
    const material = glCreateAliasMaterial({});
    material.lerpBlend = lerp;
    const m: QuakeObject3D<THREE.Mesh<THREE.BufferGeometry, AliasMaterial>> =
      new THREE.Mesh(new THREE.BufferGeometry(), material);
    m._quakeLabel = label;
    return m;
  };
  const a = monster(1, 0.25);
  const b = monster(2, 0.75);
  const scene = new THREE.Scene();
  scene.add(a, b);

  // what three does before each draw: update the nodes of the material's graph
  // that are updated for each object (NodeUpdateType.OBJECT)
  const lerpsDrawn = (
    mesh: THREE.Mesh<THREE.BufferGeometry, AliasMaterial>,
  ) => {
    const { material } = mesh;
    const values: number[] = [];
    assertExists(material.positionNode, "a graph for the pose");
    const frame = Object.assign(new NodeFrame(), { material, object: mesh });
    material.positionNode.traverse((node) => {
      if (node.updateType === "object") node.update(frame);
      if (node instanceof UniformNode && typeof node.value === "number") {
        values.push(node.value);
      }
    });
    return values;
  };
  const drawn: number[][] = [];
  const r = readBackRenderer(() => {
    drawn.push(lerpsDrawn(a), lerpsDrawn(b));
  });
  const old = [vidState.renderer, rState.scene, rState.camera] as const;
  try {
    vidState.renderer = r;
    rState.scene = scene;
    rState.camera = new THREE.PerspectiveCamera();
    threeTables.view.signon = true;
    await rReadViewBuffers(2, 2);
  } finally {
    threeTables.view.signon = false;
    [vidState.renderer, rState.scene, rState.camera] = old;
  }
  assert(drawn[0].includes(0.25), "the first model's pose " + drawn[0]);
  assert(drawn[1].includes(0.75), "the second model's pose " + drawn[1]);
});
