// frontend/coronas.ts: which dynamic lights gl_flashblend draws as coronas,
// and the blend of those around the eye.

import { assertAlmostEquals, assertEquals } from "@std/assert";
import type { ViewRecord } from "../../../src/platform/ports/scene_port.ts";
import type { RenderFrame } from "../../../src/platform/ports/render_port.ts";
import { DLight } from "../../../src/sim/entity_types.ts";
import { MAX_DLIGHTS } from "../../../src/sim/limits.ts";
import {
  coronasFill,
  gl_dlightcap,
  rDlightCap,
} from "../../../src/render/frontend/coronas.ts";
import { newCoronaList } from "../../../src/render/shared/tables.ts";
import { dlightState } from "../../../src/render/frontend/dynamic_light.ts";
import { gl_flashblend } from "../../../src/render/frontend/refdef.ts";

const list = newCoronaList();
const view = { vBlend: new Float32Array(4) };
const shifts = new Float32Array(4);
let dlights: DLight[];

function light(i: number, x: number, radius: number): DLight {
  const l = dlights[i];
  l.origin[0] = x;
  l.radius = radius;
  l.die = 11;
  return l;
}
function fill(): void {
  const frame = { time: 10, dlights, vBlend: shifts };
  coronasFill(
    list,
    view as unknown as ViewRecord,
    frame as unknown as RenderFrame,
    70,
    [0, 0, 0],
  );
}

function setUp(): void {
  dlights = Array.from({ length: MAX_DLIGHTS }, () => new DLight());
  gl_flashblend.value = 1;
  shifts.fill(0);
  list.count = 5; // the last view's
  dlightState.dlightFrameCount = 0;
}
function tearDown(): void {
  gl_flashblend.value = 0;
  gl_dlightcap.value = 64;
}

function it(name: string, run: () => void): void {
  Deno.test(`coronasFill ${name}`, () => {
    setUp();
    try {
      run();
    } finally {
      tearDown();
    }
  });
}

it("lists a light's origin, size and colour", () => {
  light(3, 500, 200);
  light(7, 600, 100).color.set([0.25, 0.5, 1]);
  fill();
  assertEquals(list.count, 2);
  assertEquals([...list.origin.subarray(0, 6)], [500, 0, 0, 600, 0, 0]);
  assertAlmostEquals(list.radius[0], 70, 1e-5);
  assertAlmostEquals(list.radius[1], 35, 1e-5);
  const orange = [1, 0xaa / 255, 0x44 / 255];
  for (let i = 0; i < 3; i++) {
    assertAlmostEquals(list.color[i], orange[i], 1e-6, "a white light's");
  }
  assertEquals([...list.color.subarray(3, 6)], [0.25, 0.5, 1]);
  assertEquals([...view.vBlend], [0, 0, 0, 0]);
});

it("leaves out dead lights and those that reach nothing", () => {
  light(0, 500, 200).die = 9.9;
  light(1, 500, 0);
  light(2, 500, 30).minlight = 30;
  light(3, 500, 200).die = 10; // dies at the end of this frame
  fill();
  assertEquals(list.count, 1);
});

it("blends a light around the eye over the colour shifts, with no corona", () => {
  shifts.set([0, 0, 1, 0.5]);
  light(0, 34, 100); // reaches 35
  fill();
  assertEquals(list.count, 0);
  // a2 = 0.03: a = 0.5 + 0.03 * 0.5, and a2 / a of the light's colour
  const a = 0.515;
  const part = 0.03 / a;
  const blend = [part, part * 0.5, 1 - part, a];
  for (let i = 0; i < 4; i++) {
    assertAlmostEquals(view.vBlend[i], blend[i], 1e-6);
  }
  assertEquals([...shifts], [0, 0, 1, 0.5], "the client's are its own");

  fill();
  assertAlmostEquals(view.vBlend[3], a, 1e-6, "from the shifts each view");

  dlights[0].origin[0] = 35;
  fill();
  assertEquals([list.count, view.vBlend[3]], [1, 0.5], "at its edge");
});

it("stops at gl_dlightcap, counting the lights around the eye", () => {
  light(0, 0, 100);
  for (let i = 1; i < 6; i++) light(i, 500, 100);
  gl_dlightcap.value = 3;
  fill();
  assertEquals(list.count, 2);
  gl_dlightcap.value = 500;
  assertEquals(rDlightCap(), MAX_DLIGHTS);
  fill();
  assertEquals(list.count, 5);
});

it("stamps the lights' frame, so the world's old marks read as unlit", () => {
  fill();
  assertEquals(dlightState.dlightFrameCount, 71);
});

it("only copies the colour shifts with gl_flashblend 0", () => {
  gl_flashblend.value = 0;
  shifts.set([1, 0, 0, 0.25]);
  light(0, 0, 100);
  light(1, 500, 100);
  fill();
  assertEquals(list.count, 0);
  assertEquals([...view.vBlend], [1, 0, 0, 0.25]);
  assertEquals(dlightState.dlightFrameCount, 0, "rPushDlights's to set");
});

Deno.test("R_DlightCap clamps gl_dlightcap between 1 and MAX_DLIGHTS", () => {
  const oldCap = gl_dlightcap.value;
  try {
    for (
      const [val, expected] of [
        [0, 1],
        [-5, 1],
        [1, 1],
        [4, 4],
        [10, 10],
        [64, 64],
        [500, 64],
      ]
    ) {
      gl_dlightcap.value = val;
      assertEquals(rDlightCap(), expected, "cap for " + val);
    }
  } finally {
    gl_dlightcap.value = oldCap;
  }
});
