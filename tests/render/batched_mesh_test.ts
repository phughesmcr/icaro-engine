// Origin: Icaro
// The BatchedMesh private members src/render/batched_mesh.ts relies on,
// checked against the pinned three.js (deno.json). When a three.js upgrade
// fails here, update the adapter to the new members (or drop the draw merge)
// before bumping the version.
// @ts-nocheck: converted from JavaScript, not typed yet

import * as THREE from "three";
import * as THREE_WEBGPU from "three/webgpu";
import { assert, assertEqual } from "../support/assert.ts";
import {
  rBatchInternalsProblem,
  rCheckBatchInternals,
  rClearBatchUpdateRanges,
  rDropBatchBounds,
} from "../../src/render/batched_mesh.ts";

Deno.test("three/webgpu's BatchedMesh has the private members the adapter uses", () => {
  const problem = rBatchInternalsProblem(THREE_WEBGPU.BatchedMesh);
  if (problem !== null) {
    throw new Error(
      `three.js r${THREE_WEBGPU.REVISION} BatchedMesh no longer matches ` +
        `src/render/batched_mesh.ts (written against r187): ${problem}`,
    );
  }
});

Deno.test("three and three/webgpu share one BatchedMesh class", () => {
  // src/render imports "three"; the WebGPU renderer draws three/webgpu's
  assert(
    THREE.BatchedMesh === THREE_WEBGPU.BatchedMesh,
    "three and three/webgpu export different BatchedMesh classes",
  );
  assertEqual(rCheckBatchInternals(), true, "the startup check passes");
});

Deno.test("the BatchedMesh check names a renamed or missing member", () => {
  class Renamed extends THREE.BatchedMesh {
    constructor(...args) {
      super(...args);
      this._mergedDrawStarts2 = this._mergedDrawStarts;
      delete this._mergedDrawStarts;
    }
  }
  const renamed = rBatchInternalsProblem(Renamed);
  assert(
    renamed !== null && renamed.includes("_mergedDrawStarts"),
    "a renamed field is reported: " + renamed,
  );

  class NoUpdate extends THREE.BatchedMesh {}
  Object.defineProperty(NoUpdate.prototype, "_updateDrawParameters", {
    value: undefined,
  });
  const noUpdate = rBatchInternalsProblem(NoUpdate);
  assert(
    noUpdate !== null && noUpdate.includes("_updateDrawParameters"),
    "a missing method is reported: " + noUpdate,
  );

  class NoDraws extends THREE.BatchedMesh {
    _updateDrawParameters() {
      this._visibilityChanged = false;
    }
  }
  const noDraws = rBatchInternalsProblem(NoDraws);
  assert(
    noDraws !== null && noDraws.includes('_updateDrawParameters("multiDraw")'),
    "an update that writes elsewhere is reported: " + noDraws,
  );
});

Deno.test("a built batch lets go of its update ranges and per-geometry bounds", () => {
  const triangle = (x) =>
    new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute([x, 0, 0, x + 4, 0, 0, x, 2, 0], 3),
    ).setIndex([0, 1, 2]);
  const build = () => {
    const batch = new THREE.BatchedMesh(2, 6, 6);
    for (const x of [0, 10]) batch.addInstance(batch.addGeometry(triangle(x)));
    return batch;
  };
  const kept = build();
  kept.computeBoundingSphere();
  const batch = build();
  const { position } = batch.geometry.attributes;
  const index = batch.geometry.index;
  assertEqual(position.updateRanges.length, 2, "addGeometry leaves ranges");

  rClearBatchUpdateRanges(batch);
  rDropBatchBounds(batch);

  assertEqual(position.updateRanges.length, 0, "attribute ranges");
  assertEqual(index.updateRanges.length, 0, "index ranges");
  assert(
    batch.boundingSphere.equals(kept.boundingSphere),
    "the batch's sphere is the one three.js computes",
  );
  for (const info of batch._geometryInfo) {
    assertEqual(info.boundingBox, null, "box dropped");
    assertEqual(info.boundingSphere, null, "sphere dropped");
  }
  const rebuilt = batch.getBoundingSphereAt(1, new THREE.Sphere());
  assert(
    rebuilt.equals(kept.getBoundingSphereAt(1, new THREE.Sphere())),
    "a dropped sphere is rebuilt the same",
  );
});
