// alias_batch.ts: which alias rows share a batch, and what each instance holds.
// @ts-nocheck: the hand-built headers aren't AliasHdr

import * as THREE from "three";
import { assert, assertEqual, assertNear } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const gl_mesh = await import("../../src/render/mesh.ts");
const {
  aliasBatchBegin,
  aliasBatchCount,
  aliasBatchEnd,
  aliasBatchesClear,
  aliasBatchGroup,
  aliasBatchWrite,
} = await import("../../src/render/alias_batch.ts");
const {
  ALIAS_INSTANCE_LABEL,
  ALIAS_INSTANCE_LERP,
  ALIAS_INSTANCE_SHADE,
  ALIAS_INSTANCE_STRIDE,
} = await import("../../src/render/materials.ts");
const { INSTANCE_ALIAS, INSTANCE_GUN } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const { newInstanceTable } = await import("../../src/render/shared/tables.ts");
const { withMdlMesh } = await import("../support/alias_mesh.ts");
const { rTextureAdd } = await import("../../src/render/texture_handles.ts");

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
function table(rows: number) {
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

// what rDrawEntitiesOnList does with the rows: count every row, then write
// the rows of a batch of two or more
function pass(t) {
  aliasBatchBegin(null);
  const batches = [];
  for (let row = 0; row < t.count; row++) batches.push(aliasBatchCount(t, row));
  for (let row = 0; row < t.count; row++) {
    const batch = batches[row];
    if (batch !== null && batch.pending > 1) aliasBatchWrite(batch, t, row);
  }
  aliasBatchEnd();
  return batches;
}

Deno.test("alias batch: rows of one model, skin and poses are one draw, each row an instance", () => {
  aliasBatchesClear();
  const t = table(3);
  const batches = pass(t);
  const batch = batches[0];
  assert(batch !== null, "batched");
  assert(batches[1] === batch && batches[2] === batch, "one batch");
  assertEqual(batch.mesh.count, 3, "three instances");
  assertEqual(batch.mesh.visible, true, "shown");
  assert(batch.mesh.parent === aliasBatchGroup(), "in the batches' group");
  assertEqual(batch.mesh.frustumCulled, false, "no cull sphere: not culled");

  for (let row = 0; row < 3; row++) {
    // the transform the entity's own mesh draws with
    const mesh = gl_mesh.rDrawAliasModel(t, row);
    mesh.updateMatrix();
    const m = mesh.matrix.elements;
    const a = batch.array;
    const o = row * ALIAS_INSTANCE_STRIDE;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        assertNear(a[o + r * 4 + c], m[c * 4 + r], 1e-5, `row ${row} m${r}${c}`);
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
  const batch = pass(t)[1];
  const o = ALIAS_INSTANCE_STRIDE + ALIAS_INSTANCE_SHADE;
  assertEqual([...batch.array.subarray(o, o + 4)].join(), "1,1,1,0", "unlit");
});

Deno.test("alias batch: alpha, the gun and an entity's own skin are drawn on their own", () => {
  aliasBatchesClear();
  const t = table(4);
  t.alpha[0] = 128;
  t.flags[1] |= INSTANCE_GUN;
  t.skin[2] = rTextureAdd(new THREE.Texture()); // a player's colours
  t.skinImage[3] = "gfx/a_skin.png";
  for (let row = 0; row < 4; row++) {
    assertEqual(aliasBatchCount(t, row), null, `row ${row}`);
  }
  aliasBatchEnd();
});

Deno.test("alias batch: other poses are another batch, and a batch of one isn't drawn", () => {
  aliasBatchesClear();
  const t = table(3);
  t.pose1[2] = 1;
  t.pose2[2] = 1;
  const batches = pass(t);
  assert(batches[0] === batches[1], "same poses");
  assert(batches[2] !== batches[0], "other poses");
  assertEqual(batches[0].mesh.count, 2, "two instances");
  assertEqual(batches[2].mesh.visible, false, "one: drawn on its own");
  assert(
    batches[2].mesh.geometry.getAttribute("position") !==
      batches[0].mesh.geometry.getAttribute("position"),
    "its own pose template",
  );
});

Deno.test("alias batch: a pass without the rows hides the last pass's batches", () => {
  aliasBatchesClear();
  const batch = pass(table(2))[0];
  assertEqual(batch.mesh.visible, true, "shown");
  pass(table(0));
  assertEqual(batch.mesh.visible, false, "hidden");
  const again = pass(table(2))[0];
  assert(again === batch, "kept");
  assertEqual(again.mesh.visible, true, "shown again");
});

Deno.test("alias batch: a batch grows past its first buffer", () => {
  aliasBatchesClear();
  const t = table(20);
  const batch = pass(t)[0];
  assertEqual(batch.mesh.count, 20, "twenty instances");
  assert(batch.array.length >= 20 * ALIAS_INSTANCE_STRIDE, "room");
  const attr = batch.mesh.geometry.getAttribute("aliasLabel");
  assert(attr.data === batch.buffer, "the attributes read the new buffer");
  assertEqual(batch.array[19 * ALIAS_INSTANCE_STRIDE + ALIAS_INSTANCE_LABEL], 26, "last label");
});

Deno.test("alias batch: the sphere holds every instance's", () => {
  aliasBatchesClear();
  const t = table(2);
  const batch = pass(t)[0];
  // the test model has no cull sphere; give it one and draw again
  const data = batch.data;
  const old = [data.cullRadius, data.cullCenter];
  try {
    data.cullRadius = 1;
    data.cullCenter = new Float64Array(3);
    pass(t);
    assertEqual(batch.mesh.frustumCulled, true, "culled");
    const sphere = batch.mesh.geometry.boundingSphere;
    for (let row = 0; row < 2; row++) {
      const p = new THREE.Vector3().fromArray(t.origin, row * 3);
      assert(
        sphere.distanceToPoint(p) <= -(1 + row) + 1e-4,
        `holds row ${row}'s sphere`,
      );
    }
  } finally {
    [data.cullRadius, data.cullCenter] = old;
  }
});
