// render/frontend/view_passes.ts: which passes a view has, and the camera and
// state each is drawn with, against a Scene that only records them.

import { assertEquals } from "@std/assert";
import type { MLeaf, Model } from "../../../src/sim/model/types.ts";
import type {
  Scene,
  ScenePass,
} from "../../../src/platform/ports/scene_port.ts";
import type {
  RenderFrame,
  RenderWorld,
} from "../../../src/platform/ports/render_port.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import {
  viewPassesDraw,
  type ViewPassState,
  viewRefused,
} from "../../../src/render/frontend/view_passes.ts";
import { newViewRecord } from "../../../src/render/frontend/view_record.ts";
import { dlightState } from "../../../src/render/frontend/dynamic_light.ts";
import {
  gl_flashblend,
  r_norefresh,
  rOrigin,
} from "../../../src/render/frontend/refdef.ts";
import { skyroom, skyroomPass } from "../../../src/render/frontend/sky_room.ts";

interface Drawn {
  pass: ScenePass;
  skyMask: boolean;
  /** view.contents */
  contents: number;
  origin: number[];
  yaw: number;
  eye: number[];
  leaf: string;
  /** The old view leaf is the new one: its leaves are not marked again. */
  marked: boolean;
  visedicts: number;
  /** The frame the dynamic lights are marked for. */
  lights: number;
  roomFrame: number;
}

// the plane x = 0: the skyroom in front, the view behind
const room = { contents: CONTENTS_EMPTY, name: "room" } as unknown as MLeaf;
const main = { contents: CONTENTS_WATER, name: "main" } as unknown as MLeaf;
const worldmodel = {
  nodes: [{
    contents: 0,
    plane: { normal: [1, 0, 0], dist: 0, type: 0 },
    children: [room, main],
  }],
} as unknown as Model;
const world = { worldmodel } as unknown as RenderWorld;

const OLD_FLASHBLEND = gl_flashblend.value;

let state: ViewPassState & { rFrameCount: number };
let frame: RenderFrame;
let drawn: Drawn[];
/** Whether the view pass meets a sky surface; the skyroom always does. */
let sky: boolean;
let scene: Scene;

function view(): Scene["tables"]["view"] {
  return scene.tables.view;
}

function draw(): Drawn[] {
  drawn = [];
  viewPassesDraw(scene, state, frame, world);
  return drawn;
}

function setUp(): void {
  gl_flashblend.value = 0;
  sky = true;
  drawn = [];
  state = {
    rWorldEntity: { model: worldmodel } as ViewPassState["rWorldEntity"],
    rFrameCount: 10,
    rViewLeaf: main,
    rOldViewLeaf: main,
  };
  frame = {
    numvisedicts: 3,
    skycameraon: false,
    skycamera: Float32Array.of(64, 5, 6),
    skyspin: Float32Array.of(0, 0, 1, 90),
    dlights: [],
    time: 2,
  } as unknown as RenderFrame;
  const record = newViewRecord();
  record.origin.set([-32, 8, 24]);
  record.angles.set([0, 30, 0]);
  rOrigin.set([-31, 8, 24]); // WebXR's head, or the body
  scene = {
    tables: { view: record },
    draw(pass: ScenePass) {
      drawn.push({
        pass,
        skyMask: record.skyMask,
        contents: record.contents,
        origin: [...record.origin],
        yaw: Math.round(record.angles[1]),
        eye: [...rOrigin],
        leaf: (state.rViewLeaf as unknown as { name: string }).name,
        marked: state.rOldViewLeaf === state.rViewLeaf,
        visedicts: frame.numvisedicts,
        lights: dlightState.dlightFrameCount,
        roomFrame: skyroomPass.frame,
      });
      state.rFrameCount++;
      frame.numvisedicts += 5; // the walk's static entities
      if (pass === "skyroom" || sky) skyroomPass.seen = true;
    },
  } as unknown as Scene;
  dlightState.dlightFrameCount = 11; // renderView's rPushDlights
  skyroom.enabled = true;
  skyroom.origin.set([100, 200, 300, 0]);
  skyroom.orientation.set([0, 0, 1, 0]);
  skyroomPass.visible = true;
  skyroomPass.frame = 7;
}

function tearDown(): void {
  gl_flashblend.value = OLD_FLASHBLEND;
  r_norefresh.value = 0;
  skyroom.enabled = false;
  skyroom.origin.fill(0);
  skyroom.orientation.fill(0);
  skyroomPass.visible = false;
  skyroomPass.seen = false;
  skyroomPass.frame = -1;
  rOrigin.fill(0);
  dlightState.dlightFrameCount = 0;
}

/** A test of viewPassesDraw, its state set up before and put back after. */
function it(name: string, fn: () => void): void {
  Deno.test(`viewPassesDraw ${name}`, () => {
    setUp();
    try {
      fn();
    } finally {
      tearDown();
    }
  });
}

it("draws the view alone without a skyroom", () => {
  skyroom.enabled = false;
  assertEquals(draw(), [{
    pass: "view",
    skyMask: false,
    contents: CONTENTS_WATER,
    origin: [-32, 8, 24],
    yaw: 30,
    eye: [-31, 8, 24],
    leaf: "main",
    marked: true,
    visedicts: 3,
    lights: 11,
    roomFrame: -1,
  }]);
  assertEquals(skyroomPass.visible, true, "it saw sky");
});

it("draws the skyroom from its camera, then the view from its own", () => {
  assertEquals(draw(), [{
    pass: "skyroom",
    skyMask: false,
    contents: CONTENTS_WATER,
    origin: [100, 200, 300],
    yaw: 30,
    eye: [100, 200, 300],
    leaf: "room",
    marked: false,
    visedicts: 3,
    lights: 11,
    roomFrame: -1,
  }, {
    pass: "view",
    skyMask: true,
    contents: CONTENTS_WATER,
    origin: [-32, 8, 24],
    yaw: 30,
    eye: [-31, 8, 24],
    leaf: "main",
    marked: false,
    visedicts: 3,
    lights: 12,
    roomFrame: 11,
  }]);
  assertEquals([...skyroomPass.eye], [100, 200, 300], "for its rain");
});

it("turns a program's sky camera and draws it without a map's skyroom", () => {
  skyroom.enabled = false;
  (frame as { skycameraon: boolean }).skycameraon = true;
  const [first, second] = draw();
  assertEquals(first.pass, "skyroom");
  assertEquals(first.origin, [64, 5, 6]);
  assertEquals(first.yaw, 120);
  assertEquals(second.yaw, 30, "the view's own angles again");
});

it("draws no skyroom until a view has seen sky, nor without the world", () => {
  skyroomPass.visible = false;
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(draw().map((d) => d.pass), ["skyroom", "view"], "a view late");
  view().drawworld = false;
  assertEquals(draw().map((d) => d.pass), ["view"]);
});

it("clears the last view's sky mask", () => {
  draw();
  assertEquals(view().skyMask, true);
  skyroom.enabled = false;
  assertEquals(draw()[0].skyMask, false);
});

it("notes the sky of the view alone, from outside a solid leaf", () => {
  sky = false;
  draw(); // the room's own sky doesn't count
  assertEquals(skyroomPass.visible, false);

  sky = true;
  state.rViewLeaf = { contents: CONTENTS_SOLID } as unknown as MLeaf;
  draw();
  assertEquals(skyroomPass.visible, false, "from a solid leaf");
});

it("doesn't take what a view into a target saw for the screen's", () => {
  view().viewtarget = 4;
  sky = false;
  draw();
  assertEquals(skyroomPass.visible, true);
});

it("passes a refused view on, with no skyroom", () => {
  r_norefresh.value = 1;
  assertEquals(draw().map((d) => d.pass), ["view"]);
  r_norefresh.value = 0;
  (state as { rWorldEntity: unknown }).rWorldEntity = { model: null };
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(skyroomPass.visible, true, "nothing was seen");
});

Deno.test("viewRefused: r_norefresh, or no world model", () => {
  const ready = { rWorldEntity: { model: worldmodel } } as Pick<
    ViewPassState,
    "rWorldEntity"
  >;
  assertEquals(viewRefused(ready, world), false);
  assertEquals(viewRefused(ready, null), false);
  assertEquals(
    viewRefused(ready, { worldmodel: null } as unknown as RenderWorld),
    true,
  );
  r_norefresh.value = 1;
  try {
    assertEquals(viewRefused(ready, world), true);
  } finally {
    r_norefresh.value = 0;
  }
});
