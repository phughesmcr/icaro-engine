import { assert, assertEquals } from "@std/assert";
import {
  portalBoxCorners,
  portalBoxDepth,
  VIEW_NEAR,
} from "../../../src/render/shared/portal_box.ts";
import { angleVectors } from "../../../src/sim/mathlib.ts";

// a wall portal at the origin facing +x, its hole 128 square
const wall = {
  origin: [0, 0, 64],
  right: [0, -1, 0],
  up: [0, 0, 1],
  left: -64,
  rightEdge: 64,
  top: 64,
  bottom: -64,
};
// 90 by about 74 degrees, a 16:9 view's
const TAN_X = 1;
const TAN_Y = 0.5625;

Deno.test("a portal's surface is a box only while the eye is in its hole", () => {
  const depth = portalBoxDepth([3, 10, 90], wall, TAN_X, TAN_Y);
  assert(depth > VIEW_NEAR * Math.sqrt(1 + TAN_X ** 2 + TAN_Y ** 2));
  assertEquals(portalBoxDepth([0, 10, 90], wall, TAN_X, TAN_Y), depth);
  assertEquals(portalBoxDepth([depth, 0, 64], wall, TAN_X, TAN_Y), 0, "far");
  assertEquals(portalBoxDepth([-1, 0, 64], wall, TAN_X, TAN_Y), 0, "behind");
  assertEquals(portalBoxDepth([2, 70, 64], wall, TAN_X, TAN_Y), 0, "beside");
  assertEquals(portalBoxDepth([2, 0, 130], wall, TAN_X, TAN_Y), 0, "above");
});

Deno.test("the box keeps the far side past the near plane", () => {
  const corners = new Float32Array(24);
  const forward = new Float32Array(3);
  const right = new Float32Array(3);
  const up = new Float32Array(3);
  const dir = [0, 0, 0];
  // eyes in the hole, as a walk or a stop leaves them, looking in and aside
  for (const d of [3, 1, 0.25]) {
    for (const yaw of [180, 110, 250]) {
      for (const pitch of [0, 30]) {
        const eye = [d, 20, 110]; // 18 below the hole's top edge, 20 aside
        const depth = portalBoxDepth(eye, wall, TAN_X, TAN_Y);
        assert(depth > 0, `in the hole at ${d}`);
        portalBoxCorners(corners, wall, depth);
        // the box in world space: x from -depth to 0, y and z the hole's
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < 8; k++) {
          for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], corners[k * 3 + i]);
            max[i] = Math.max(max[i], corners[k * 3 + i]);
          }
        }
        assertEquals([min[0], max[0]], [Math.fround(-depth), 0]);
        assertEquals([min[1], max[1], min[2], max[2]], [-64, 64, 0, 128]);

        angleVectors(new Float32Array([pitch, yaw, 0]), forward, right, up);
        let through = 0;
        for (let sx = -1; sx <= 1; sx += 0.1) {
          for (let sy = -1; sy <= 1; sy += 0.1) {
            for (let i = 0; i < 3; i++) {
              dir[i] = forward[i] + right[i] * sx * TAN_X +
                up[i] * sy * TAN_Y;
            }
            if (dir[0] >= 0) continue; // never reaches the plane
            // where the ray crosses the plane, and whether the hole is there
            const tPlane = -eye[0] / dir[0];
            const y = eye[1] + dir[1] * tPlane;
            const z = eye[2] + dir[2] * tPlane;
            if (y < min[1] || y > max[1] || z < min[2] || z > max[2]) continue;
            // a ray seen past the near plane is one a depth past it: dir's
            // forward part is 1, so t is the depth
            if (tPlane >= VIEW_NEAR) continue; // the quad isn't clipped there
            // where it leaves the box (its back or a side)
            let tExit = (-depth - eye[0]) / dir[0];
            for (const i of [1, 2]) {
              if (dir[i] > 0) {
                tExit = Math.min(tExit, (max[i] - eye[i]) / dir[i]);
              }
              if (dir[i] < 0) {
                tExit = Math.min(tExit, (min[i] - eye[i]) / dir[i]);
              }
            }
            through++;
            // within the near plane only where the eye is that close to a
            // side, where the wall beside the hole is clipped too
            const toSide = Math.min(
              max[1] - eye[1],
              eye[1] - min[1],
              max[2] - eye[2],
              eye[2] - min[2],
            );
            if (toSide >= depth) {
              assert(
                tExit >= VIEW_NEAR,
                `eye ${d} yaw ${yaw} pitch ${pitch}: ${tExit} at ${sx},${sy}`,
              );
            }
          }
        }
        assert(through > 0, `rays the near plane cut at ${d} ${yaw}`);
      }
    }
  }
});
