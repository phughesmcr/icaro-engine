import { assert } from "../../support/assert.ts";
import { moveSteps } from "../../../src/sim/pmove/move_steps.ts";

Deno.test("a move is halved, in float, until a step is 50 ms or less", () => {
  const cases: [number, number][] = [
    [0, 1],
    [NaN, 1],
    [30, 1],
    [50, 1],
    [50.5, 2],
    [66.7, 2],
    [100, 2],
    [100.5, 4],
    [200, 4],
    [255, 8],
    [1000, 32],
  ];
  for (const [msec, steps] of cases) {
    const got = moveSteps(msec);
    assert(got === steps, `${msec} ms: ${got} steps, not ${steps}`);
  }
  // a step is the move over the count, exactly what halving gives
  assert(255 / moveSteps(255) === 31.875, "255 ms's step");
});
