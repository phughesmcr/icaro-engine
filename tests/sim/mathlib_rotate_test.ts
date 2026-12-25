// Tests for rotatePointAroundVector and its helpers in src/sim/mathlib.ts,
// which
// reuse module-level scratch instead of allocating on every call.

import { assertEqual, assertThrows } from "../support/assert.ts";
import {
  boxOnPlaneSide,
  perpendicularVector,
  qLog2,
  rotatePointAroundVector,
  vectorNormalize,
  vectorScale,
} from "../../src/sim/mathlib.ts";

// Rodrigues' rotation of `p` about unit axis `k` by `deg` degrees, in doubles.
function rodrigues(
  k: ArrayLike<number>,
  p: ArrayLike<number>,
  deg: number,
): number[] {
  const t = deg * Math.PI / 180;
  const c = Math.cos(t), s = Math.sin(t);
  const kp = k[0] * p[0] + k[1] * p[1] + k[2] * p[2];
  const cx = [
    k[1] * p[2] - k[2] * p[1],
    k[2] * p[0] - k[0] * p[2],
    k[0] * p[1] - k[1] * p[0],
  ];
  return [0, 1, 2].map((i) => p[i] * c + cx[i] * s + k[i] * kp * (1 - c));
}

function unit(x: number, y: number, z: number): Float32Array {
  const v = new Float32Array([x, y, z]);
  vectorNormalize(v);
  return v;
}

function assertClose(
  got: Float32Array,
  want: number[],
  label: string,
): void {
  for (let i = 0; i < 3; i++) {
    if (Math.abs(got[i] - want[i]) > 1e-5) {
      throw new Error(`${label}: [${Array.from(got)}] != [${want}]`);
    }
  }
}

// Axes whose smallest component sits at each index, so perpendicularVector
// picks every `pos` in turn.
const CASES: [dir: Float32Array, point: Float32Array, deg: number][] = [
  [unit(0.1, 0.7, 0.7), unit(1, 0.2, -0.3), 37.5],
  [unit(0.6, 0.05, 0.8), unit(-0.4, 1, 0.1), -52],
  [unit(0.3, 0.9, 0.02), unit(0.5, 0.5, 0.7), 90 - 45],
  [unit(0, 0, 1), unit(1, 0, 0), 90],
];

Deno.test("RotatePointAroundVector matches Rodrigues rotation", () => {
  const dst = new Float32Array(3);
  for (const [dir, point, deg] of CASES) {
    rotatePointAroundVector(dst, dir, point, deg);
    assertClose(dst, rodrigues(dir, point, deg), `deg ${deg}`);
  }
});

Deno.test("RotatePointAroundVector gives the same result after other calls", () => {
  const first = CASES.map(([dir, point, deg]) => {
    const dst = new Float32Array(3);
    rotatePointAroundVector(dst, dir, point, deg);
    return dst;
  });

  // Run the cases again in reverse, interleaved with perpendicularVector,
  // so any state left in the shared scratch would show up.
  const tmp = new Float32Array(3);
  for (let n = CASES.length - 1; n >= 0; n--) {
    const [dir, point, deg] = CASES[n];
    perpendicularVector(tmp, point);
    const dst = new Float32Array(3);
    rotatePointAroundVector(dst, dir, point, deg);
    for (let i = 0; i < 3; i++) {
      if (dst[i] !== first[n][i]) {
        throw new Error(
          `case ${n}: [${Array.from(dst)}] != [${Array.from(first[n])}]`,
        );
      }
    }
  }
});

Deno.test("Q_log2 handles non-positive inputs, powers of 2, and non-powers", () => {
  assertEqual(qLog2(-100), 0, "negative value returns 0 without looping");
  assertEqual(qLog2(-1), 0, "-1 returns 0 without looping");
  assertEqual(qLog2(0), 0, "0 returns 0");
  assertEqual(qLog2(1), 0, "1 -> 0");
  assertEqual(qLog2(2), 1, "2 -> 1");
  assertEqual(qLog2(3), 1, "3 -> 1");
  assertEqual(qLog2(4), 2, "4 -> 2");
  assertEqual(qLog2(5), 2, "5 -> 2");
  assertEqual(qLog2(7), 2, "7 -> 2");
  assertEqual(qLog2(8), 3, "8 -> 3");
  assertEqual(qLog2(15), 3, "15 -> 3");
  assertEqual(qLog2(16), 4, "16 -> 4");
  assertEqual(qLog2(255), 7, "255 -> 7");
  assertEqual(qLog2(1024), 10, "1024 -> 10");
  assertEqual(qLog2(0x80000000), 31, "2^31 -> 31 via unsigned shift");
});

Deno.test("VectorNormalize handles zero and non-zero vectors, and VectorScale scales src", () => {
  const zero = new Float32Array([0, 0, 0]);
  assertEqual(vectorNormalize(zero), 0, "zero vector returns 0");
  assertEqual(zero[0], 0, "zero x unchanged");
  assertEqual(zero[1], 0, "zero y unchanged");
  assertEqual(zero[2], 0, "zero z unchanged");

  const v = new Float32Array([3, 4, 0]);
  assertEqual(vectorNormalize(v), 5, "3-4-0 length is 5");
  assertClose(v, [0.6, 0.8, 0], "normalized 3-4-0");

  const out = new Float32Array(3);
  vectorScale([1, -2, 3.5], 2, out);
  assertClose(out, [2, -4, 7], "VectorScale out");
});

Deno.test("BoxOnPlaneSide classifies axial and all 8 signbit general planes", () => {
  // Axial fast paths: type 0 (X), 1 (Y), 2 (Z)
  for (let axis = 0; axis < 3; axis++) {
    const normal = [0, 0, 0];
    normal[axis] = 1;
    const mins = [10, 10, 10];
    const maxs = [20, 20, 20];
    assertEqual(
      boxOnPlaneSide(mins, maxs, { normal, dist: 5, type: axis, signbits: 0 }),
      1,
      `axial ${axis} front`,
    );
    assertEqual(
      boxOnPlaneSide(mins, maxs, { normal, dist: 25, type: axis, signbits: 0 }),
      2,
      `axial ${axis} back`,
    );
    assertEqual(
      boxOnPlaneSide(mins, maxs, { normal, dist: 15, type: axis, signbits: 0 }),
      3,
      `axial ${axis} straddle`,
    );
  }

  // General non-axial cases for all 8 signbit combinations
  const invSqrt3 = 1 / Math.sqrt(3);
  const mins = [-1, -2, -3];
  const maxs = [4, 5, 6];
  for (let signbits = 0; signbits < 8; signbits++) {
    const nx = (signbits & 1) !== 0 ? -invSqrt3 : invSqrt3;
    const ny = (signbits & 2) !== 0 ? -invSqrt3 : invSqrt3;
    const nz = (signbits & 4) !== 0 ? -invSqrt3 : invSqrt3;
    const normal = [nx, ny, nz];

    // Exact extreme dot products across all 8 box corners
    let minDot = Infinity;
    let maxDot = -Infinity;
    for (const x of [mins[0], maxs[0]]) {
      for (const y of [mins[1], maxs[1]]) {
        for (const z of [mins[2], maxs[2]]) {
          const d = nx * x + ny * y + nz * z;
          if (d < minDot) minDot = d;
          if (d > maxDot) maxDot = d;
        }
      }
    }

    assertEqual(
      boxOnPlaneSide(mins, maxs, {
        normal,
        dist: minDot - 1,
        type: 3,
        signbits,
      }),
      1,
      `signbits ${signbits} front`,
    );
    assertEqual(
      boxOnPlaneSide(mins, maxs, {
        normal,
        dist: maxDot + 1,
        type: 3,
        signbits,
      }),
      2,
      `signbits ${signbits} back`,
    );
    assertEqual(
      boxOnPlaneSide(mins, maxs, {
        normal,
        dist: (minDot + maxDot) / 2,
        type: 3,
        signbits,
      }),
      3,
      `signbits ${signbits} straddle`,
    );
  }

  assertThrows(
    () =>
      boxOnPlaneSide(mins, maxs, {
        normal: [1, 0, 0],
        dist: 0,
        type: 3,
        signbits: 8,
      }),
    /BoxOnPlaneSide: Bad signbits/,
    "invalid signbits throws Sys_Error",
  );
});
