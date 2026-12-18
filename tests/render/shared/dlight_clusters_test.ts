import { assertEquals } from "@std/assert";
import type { DlightList } from "../../../src/platform/ports/scene_port.ts";
import {
  CLUSTER_X,
  CLUSTER_Y,
  CLUSTER_Z,
  DLIGHT_CLUSTERS,
  rBuildLightClusters,
  rClusterZBias,
  rClusterZScale,
} from "../../../src/render/shared/dlight_clusters.ts";
import { newDlightList } from "../../../src/render/shared/tables.ts";

const NEAR = 4, FAR = 4096;
// the camera at the origin looking down -z, a 90 degree view in both axes
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function listOf(...lights: [number, number, number, number][]): DlightList {
  const list = newDlightList();
  list.count = 0;
  for (const [x, y, z, radius] of lights) {
    list.data.set([x, y, z, radius, 1, 1, 1, 0], list.count * 8);
    list.count++;
  }
  return list;
}

/** The two words of the cluster of tile (x, y) in slice z. */
function words(list: DlightList, x: number, y: number, z: number) {
  const at = ((z * CLUSTER_Y + y) * CLUSTER_X + x) * 2;
  return [list.clusters[at], list.clusters[at + 1]];
}

function slice(depth: number): number {
  return Math.floor(
    Math.log2(depth) * rClusterZScale(NEAR, FAR) + rClusterZBias(NEAR, FAR),
  );
}

Deno.test("the depth slices run from the near plane to the far plane", () => {
  assertEquals(slice(NEAR), 0);
  assertEquals(slice(FAR * 0.999), CLUSTER_Z - 1);
});

Deno.test("a light is in the clusters it touches and no others", () => {
  const list = listOf([0, 0, -100, 10]);
  rBuildLightClusters(list, IDENTITY, 1, 1, NEAR, FAR);
  assertEquals(words(list, 15, 7, slice(100)), [1, 0], "ahead of the camera");
  assertEquals(words(list, 16, 8, slice(100)), [1, 0], "the other centre tile");
  assertEquals(words(list, 0, 7, slice(100)), [0, 0], "far left");
  assertEquals(words(list, 31, 15, slice(100)), [0, 0], "far corner");
  assertEquals(words(list, 15, 7, slice(10)), [0, 0], "nearer than it");
  assertEquals(words(list, 15, 7, slice(1000)), [0, 0], "beyond it");
});

Deno.test("a light's bit is its slot's, in the second word from slot 32", () => {
  const list = listOf([0, 0, -100, 10]);
  list.count = 34;
  list.data.set([0, 0, -100, 10, 1, 1, 1, 0], 33 * 8);
  rBuildLightClusters(list, IDENTITY, 1, 1, NEAR, FAR);
  assertEquals(words(list, 15, 7, slice(100)), [1, 2]);
});

Deno.test("lights with no radius, behind the camera or past the far plane are in no cluster", () => {
  const list = listOf(
    [0, 0, -100, 0],
    [0, 0, 100, 10],
    [0, 0, -(FAR + 50), 10],
    [5000, 0, -100, 10],
  );
  rBuildLightClusters(list, IDENTITY, 1, 1, NEAR, FAR);
  assertEquals(list.clusters.length, DLIGHT_CLUSTERS * 2);
  assertEquals(list.clusters.every((w) => w === 0), true);
});

Deno.test("a light is in the cluster of every point it lights", () => {
  // the light's sphere: every point inside it, in front of the camera, falls
  // in a cluster that has the bit, whatever the view's field of view
  let seed = 7;
  const random = (min: number, max: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return min + (seed / 2147483648) * (max - min);
  };
  for (const [projX, projY] of [[1, 1], [0.7, 1.2]]) {
    for (let n = 0; n < 200; n++) {
      const radius = random(8, 300);
      const c = [random(-400, 400), random(-300, 300), random(-600, 100)];
      const list = listOf([c[0], c[1], c[2], radius]);
      rBuildLightClusters(list, IDENTITY, projX, projY, NEAR, FAR);
      for (let k = 0; k < 40; k++) {
        const p = [
          c[0] + random(-radius, radius),
          c[1] + random(-radius, radius),
          c[2] + random(-radius, radius),
        ];
        const depth = -p[2];
        if (Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) >= radius) {
          continue;
        }
        const sx = projX * p[0] / depth, sy = projY * p[1] / depth;
        if (depth < NEAR || depth >= FAR) continue;
        if (Math.abs(sx) >= 1 || Math.abs(sy) >= 1) continue;
        const x = Math.floor((sx + 1) / 2 * CLUSTER_X);
        const y = Math.floor((sy + 1) / 2 * CLUSTER_Y);
        assertEquals(
          words(list, x, y, slice(depth))[0] & 1,
          1,
          `light ${c} r ${radius} lights ${p}`,
        );
      }
    }
  }
});

Deno.test("the view matrix moves the light into view space", () => {
  // a camera at (0, 0, 100) looking down -z: the same view as light at -100
  const view = IDENTITY.slice();
  view[14] = -100;
  const list = listOf([0, 0, 0, 10]);
  rBuildLightClusters(list, view, 1, 1, NEAR, FAR);
  assertEquals(words(list, 15, 7, slice(100)), [1, 0]);
});
