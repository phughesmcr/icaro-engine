import { assert } from "../../support/assert.ts";
import { moveSteps } from "../../../src/sim/pmove/move_steps.ts";

Deno.test("a move is halved, in float, until a step is 100 ms or less", () => {
  const cases: [number, number][] = [
    [0, 1],
    [NaN, 1],
    [60, 1],
    [100, 1],
    [100.5, 2],
    [120, 2],
    [200, 2],
    [250.5, 4],
    [255, 4],
    [1000, 16],
  ];
  for (const [msec, steps] of cases) {
    const got = moveSteps(msec);
    assert(got === steps, `${msec} ms: ${got} steps, not ${steps}`);
  }
  // a step is the move over the count, exactly what halving gives
  assert(255 / moveSteps(255) === 63.75, "255 ms's step");
});
