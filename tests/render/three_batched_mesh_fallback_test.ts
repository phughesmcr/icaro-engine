// Origin: Icaro
// The fallback of src/render/batched_mesh.ts when three.js's BatchedMesh
// internals don't match: one warning, and batches keep three.js's own draw
// list. Its own file because the adapter captures the stock update at import
// and memoises its verdict, so the prototype is broken before it loads.
// @ts-nocheck: converted from JavaScript, not typed yet

import * as THREE from "three";
import { assert, assertEqual } from "../support/assert.ts";

/** A batch of n adjacent one-triangle instances, all visible. */
function triangleBatch(n) {
  const batch = new THREE.BatchedMesh(n, n * 3, 0);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  for (let i = 0; i < n; i++) batch.addInstance(batch.addGeometry(geometry));
  batch.sortObjects = false;
  batch.perObjectFrustumCulled = false;
  return batch;
}

Deno.test("a renamed BatchedMesh update warns once and leaves batches unmerged", async () => {
  const proto = THREE.BatchedMesh.prototype;
  const stock = proto._updateDrawParameters;
  const warn = console.warn;
  const warnings = [];
  try {
    // as if a three.js upgrade had renamed the method
    delete proto._updateDrawParameters;
    proto._updateDrawParametersRenamed = stock;
    console.warn = (...args) => warnings.push(args.join(" "));

    const { rMergeBatchDraws } = await import(
      "../../src/render/world_batch.ts"
    );
    const batch = triangleBatch(3);
    assertEqual(rMergeBatchDraws(batch), false, "the merge is not installed");
    assertEqual(rMergeBatchDraws(triangleBatch(2)), false, "nor on a second");
    assert(
      !Object.hasOwn(batch, "_updateDrawParameters"),
      "the batch keeps three.js's own update",
    );
    assertEqual(warnings.length, 1, "one warning: " + warnings.join(" | "));
    assert(
      warnings[0].includes("_updateDrawParameters") &&
        warnings[0].includes("unmerged"),
      "the warning names the member and the fallback: " + warnings[0],
    );

    // with three.js's method back, the batch draws each instance on its own
    proto._updateDrawParameters = stock;
    batch._updateDrawParameters(
      new THREE.PerspectiveCamera(),
      batch.geometry,
      new THREE.MeshBasicMaterial(),
      "multiDraw",
    );
    assertEqual(batch._multiDrawCount, 3, "three draws, not one merged");
  } finally {
    proto._updateDrawParameters = stock;
    delete proto._updateDrawParametersRenamed;
    console.warn = warn;
  }
});
