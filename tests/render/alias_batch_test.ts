// alias_batch.ts: which alias rows share a batch, and what each instance holds.

import * as THREE from "three";
import type { InstanceTable } from "../../src/platform/ports/scene_port.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
  assertNear,
} from "../support/assert.ts";
import { meshOf } from "../support/render_fakes.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_mesh = await import("../../src/render/mesh.ts");
const { aliasBatchDraw, aliasBatchesClear, aliasBatchGroup } = await import(
  "../../src/render/alias_batch.ts"
);
const {
  ALIAS_INSTANCE_LABEL,
  ALIAS_INSTANCE_LERP,
  ALIAS_INSTANCE_SHADE,
  ALIAS_INSTANCE_STRIDE,
} = await import("../../src/render/materials/alias.ts");
const { INSTANCE_ADDITIVE, INSTANCE_ALIAS, INSTANCE_GUN } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const { newInstanceTable } = await import("../../src/render/shared/tables.ts");
const { withMdlMesh } = await import("../support/alias_mesh.ts");
const { rTextureAdd } = await import("../../src/render/texture_handles.ts");
const { rMesh } = await import("../../src/render/mesh_handles.ts");

function floatBits(f: number): number {
  const b = new DataView(new ArrayBuffer(4));
  b.setFloat32(0, f, true);
  return b.getInt32(0, true);
}

// a model of two poses, four vertices each
function buildMesh(): number {
  const pose = (z: number) =>
    Uint8Array.from([0, 1, 2, 3].flatMap((i) => [i, i, i + z, i & 1]));
  const commands = [4];
  for (let i = 0; i < 4; i++) commands.push(floatBits(i / 4), floatBits(0));
  commands.push(0);
  const hdr = withMdlMesh({
    commands,
    posedata: [pose(0), pose(4)],
    scale: [1, 1, 1],
    scaleOrigin: [0, 0, 0],
    mesh: -1,
  });
  return hdr.mesh;
}

const MESH = buildMesh();

// `rows` opaque rows of MESH at pose 0, each somewhere else, lit
function table(rows: number): InstanceTable {
  const t = newInstanceTable(rows);
  t.count = rows;
  for (let row = 0; row < rows; row++) {
    t.kind[row] = INSTANCE_ALIAS;
    t.mesh[row] = MESH;
    t.key[row] = 100 + row;
    t.label[row] = 7 + row;
    t.skin[row] = -1;
    t.scale[row] = 1 + row;
    t.origin.set([10 * row, 20, -5 * row], row * 3);
    t.angles.set([15 * row, 30 * row, 5], row * 3);
    t.blend[row] = 0.25 * row;
    t.shadedots[row] = 0;
    t.shade.set([0.5, 0.25 * row, 1], row * 3);
    t.shadeVector.set([0.6, 0, 0.8], row * 3);
  }
  return t;
}

// the rows the batches draw, and the batches shown
function pass(t: InstanceTable) {
  const batched = new Uint8Array(t.count);
  aliasBatchDraw(t, batched, null);
  const children = aliasBatchGroup()?.children ?? [];
  const shown = children.filter((m) => m.visible).map(meshOf);
  return { batched: [...batched], shown };
}

// a batch's instances
function instances(mesh: THREE.Mesh) {
  const label = mesh.geometry.getAttribute("aliasLabel");
  assertInstanceOf(label, THREE.InterleavedBufferAttribute);
  return label.data.array;
}

Deno.test("alias batch: rows of one model, skin and poses are one draw, each row an instance", () => {
  aliasBatchesClear();
  const t = table(3);
  const { batched, shown } = pass(t);
  assertEqual(batched.join(), "1,1,1", "all batched");
  assertEqual(shown.length, 1, "one draw");
  const batch = shown[0];
  assertEqual(batch.count, 3, "three instances");
  assertEqual(batch.frustumCulled, false, "no cull sphere: not culled");

  const a = instances(batch);
  for (let row = 0; row < 3; row++) {
    // the transform the entity's own mesh draws with
    const mesh = gl_mesh.rDrawAliasModel(t, row);
    assertExists(mesh);
    mesh.updateMatrix();
    const m = mesh.matrix.elements;
    const o = row * ALIAS_INSTANCE_STRIDE;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        assertNear(
          a[o + r * 4 + c],
          m[c * 4 + r],
          1e-5,
          `row ${row} m${r}${c}`,
        );
      }
    }
    assertNear(a[o + ALIAS_INSTANCE_SHADE + 1], 0.25 * row, 1e-6, "shade");
    assertEqual(a[o + ALIAS_INSTANCE_SHADE + 3], 1, "lit");
    assertNear(a[o + ALIAS_INSTANCE_LERP], 0.25 * row, 1e-6, "blend");
    assertNear(a[o + ALIAS_INSTANCE_LERP + 3], 0.8, 1e-6, "shade vector");
    assertEqual(a[o + ALIAS_INSTANCE_LABEL], 7 + row, "label");
  }
});

Deno.test("alias batch: an unlit row is white, as setLighting draws it", () => {
  aliasBatchesClear();
  const t = table(2);
  t.shadedots[1] = -1;
  const a = instances(pass(t).shown[0]);
  const o = ALIAS_INSTANCE_STRIDE + ALIAS_INSTANCE_SHADE;
  assertEqual([...a.subarray(o, o + 4)].join(), "1,1,1,0", "unlit");
});

Deno.test("alias batch: alpha, the gun and an entity's own skin are drawn on their own", () => {
  aliasBatchesClear();
  const t = table(8);
  t.alpha[0] = t.alpha[1] = 128;
  t.flags[2] |= INSTANCE_GUN;
  t.flags[3] |= INSTANCE_GUN;
  t.skin[4] = t.skin[5] = rTextureAdd(new THREE.Texture()); // a player's colours
  t.skinImage[6] = t.skinImage[7] = "gfx/a_skin.png";
  const { batched, shown } = pass(t);
  assertEqual(batched.join(), "0,0,0,0,0,0,0,0", "none batched");
  assertEqual(shown.length, 0, "no batch");
});

Deno.test("alias batch: additive rows are drawn on their own, as alpha ones are", () => {
  aliasBatchesClear();
  const t = table(2);
  t.flags[0] |= INSTANCE_ADDITIVE;
  t.flags[1] |= INSTANCE_ADDITIVE;
  const { batched, shown } = pass(t);
  assertEqual(batched.join(), "0,0", "none batched");
  assertEqual(shown.length, 0, "no batch");
});

Deno.test("alias batch: other poses are another batch, and a batch of one isn't drawn", () => {
  aliasBatchesClear();
  const t = table(5);
  t.pose1[1] = t.pose2[1] = 1;
  t.pose1[3] = t.pose2[3] = 1;
  t.pose1[4] = 1; // lerping from pose 1 to 0: alone
  const { batched, shown } = pass(t);
  assertEqual(batched.join(), "1,1,1,1,0", "two pairs and a single");
  assertEqual(shown.length, 2, "two draws");
  assertEqual(shown.map((m) => m.count).join(), "2,2", "two each");
  assert(
    shown[0].geometry.getAttribute("position") !==
      shown[1].geometry.getAttribute("position"),
    "each its pose template",
  );
  const labels = shown.map((m) =>
    [0, 1].map((i) =>
      instances(m)[i * ALIAS_INSTANCE_STRIDE + ALIAS_INSTANCE_LABEL]
    ).join()
  ).sort();
  assertEqual(labels.join(" "), "7,9 8,10", "rows 0 and 2, rows 1 and 3");
});

Deno.test("alias batch: a pass without the rows hides the last pass's batches", () => {
  aliasBatchesClear();
  const batch = pass(table(2)).shown[0];
  pass(table(0));
  assertEqual(batch.visible, false, "hidden");
  const again = pass(table(2)).shown[0];
  assert(again === batch, "the same mesh");
});

Deno.test("alias batch: changing poses reuse the material's batches", () => {
  aliasBatchesClear();
  const t = table(4);
  pass(t);
  const groupSize = () => {
    const group = aliasBatchGroup();
    assertExists(group);
    return group.children.length;
  };
  const meshes = groupSize();
  for (let i = 0; i < 20; i++) {
    for (let row = 0; row < 4; row++) {
      t.pose1[row] = (i + row) & 1;
      t.pose2[row] = (i + (row >> 1)) & 1;
    }
    pass(t);
  }
  assert(groupSize() <= 2, "as many as one pass drew");
  assert(meshes >= 1, "drawn");
});

Deno.test("alias batch: a batch grows past its first buffer", () => {
  aliasBatchesClear();
  const batch = pass(table(40)).shown[0];
  assertEqual(batch.count, 40, "forty instances");
  const a = instances(batch);
  assert(a.length >= 40 * ALIAS_INSTANCE_STRIDE, "room");
  assertEqual(
    a[39 * ALIAS_INSTANCE_STRIDE + ALIAS_INSTANCE_LABEL],
    46,
    "last label",
  );
});

Deno.test("alias batch: the sphere holds every instance's", () => {
  aliasBatchesClear();
  const t = table(2);
  const batch = pass(t).shown[0];
  // the test model has no cull sphere; give it one and draw again
  const data = rMesh(MESH);
  assertExists(data);
  const old = data.cullRadius;
  try {
    data.cullRadius = 1;
    pass(t);
    assertEqual(batch.frustumCulled, true, "culled");
    const sphere = batch.geometry.boundingSphere;
    assertExists(sphere);
    for (let row = 0; row < 2; row++) {
      const p = new THREE.Vector3().fromArray(t.origin, row * 3);
      assert(
        sphere.distanceToPoint(p) <= -(1 + row) + 1e-4,
        `holds row ${row}'s sphere`,
      );
    }
  } finally {
    data.cullRadius = old;
  }
});

Deno.test("alias batch: clearing frees the batches, not the models' poses", () => {
  aliasBatchesClear();
  const batch = pass(table(2)).shown[0];
  const position = batch.geometry.getAttribute("position");
  aliasBatchesClear();
  assertEqual(batch.parent, null, "out of the group");
  assertEqual(batch.geometry.getAttribute("position"), undefined, "let go");
  assert(position.count > 0, "the template is kept");
});
