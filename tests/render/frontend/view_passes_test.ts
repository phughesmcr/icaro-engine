// render/frontend/view_passes.ts: which passes a view has, and the camera and
// state each is drawn with, against a Scene that only records them.

import { assertEquals, assertThrows } from "@std/assert";
import {
  vidXRDefaults,
  vidXRInstall,
} from "../../../src/platform/vid_state.ts";
import {
  type MLeaf,
  type Model,
  SURF_DRAWSKY,
  SURF_UNDERWATER,
} from "../../../src/sim/model/types.ts";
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
  type PassesState,
  viewPassesDraw,
} from "../../../src/render/frontend/view_passes.ts";
import { newViewRecord } from "../../../src/render/frontend/view_record.ts";
import { dlightState } from "../../../src/render/frontend/dynamic_light.ts";
import {
  gl_flashblend,
  r_norefresh,
  rOrigin,
  vpn,
} from "../../../src/render/frontend/refdef.ts";
import { skyroom, skyroomPass } from "../../../src/render/frontend/sky_room.ts";

interface Drawn {
  pass: ScenePass;
  skyMask: boolean;
  /** view.contents */
  contents: number;
  origin: number[];
  yaw: number;
  /** The yaw of the view's vectors: viewSetup ran for this camera. */
  faces: number;
  eye: number[];
  leaf: string;
  /** The world's surfaces shown: those of the pass's own leaf. */
  shown: string[];
  /** The sky surfaces the pass reaches. */
  sky: number[];
  /** With the static entity of the pass's leaf: the walk ran first. */
  visedicts: number;
  /** r_speeds' count. */
  polys: number;
  /** The frame the dynamic lights are marked for. */
  lights: number;
  roomFrame: number;
}

// The plane x = 0, the skyroom in front and the view behind; neither leaf's PVS
// sees the other. On the plane, a sky and a wall in each leaf; under water, so
// that they show from both sides.
const minmaxs = new Float32Array([-4096, -4096, -4096, 4096, 4096, 4096]);
const surface = (flags: number, name: string) => ({
  flags: flags | SURF_UNDERWATER,
  styles: [255],
  visframe: -1,
  lightmaptexturenum: -1,
  dlightframe: -1,
  texinfo: { texture: { name, animTotal: 0 } },
});
const surfaces = [
  surface(SURF_DRAWSKY, "room sky"),
  surface(0, "room wall"),
  surface(SURF_DRAWSKY, "main sky"),
  surface(0, "main wall"),
];
const makeLeaf = (name: string, contents: number, bit: number) => ({
  name,
  contents,
  minmaxs,
  visframe: 0,
  compressedVis: Uint8Array.of(1 << bit),
  compressedVisOffset: 0,
  firstmarksurface: surfaces.slice(bit * 2, bit * 2 + 2),
  nummarksurfaces: 2,
  parent: null as unknown,
  efrags: null as unknown,
});
const room = makeLeaf("room", CONTENTS_EMPTY, 0);
const main = makeLeaf("main", CONTENTS_WATER, 1);
const solid = { name: "solid", contents: CONTENTS_SOLID, minmaxs };
const node = {
  contents: 0,
  minmaxs,
  visframe: 0,
  parent: null,
  plane: { normal: [1, 0, 0], dist: 0, type: 0 },
  children: [room, main],
  firstsurface: 0,
  numsurfaces: surfaces.length,
};
room.parent = node;
main.parent = node;
const worldmodel = {
  nodes: [node],
  numleafs: 2,
  leafs: [solid, room, main],
  surfaces,
  numsurfaces: surfaces.length,
  firstmodelsurface: 0,
  nummodelsurfaces: surfaces.length,
  textures: [],
} as unknown as Model;
const world = { worldmodel } as unknown as RenderWorld;

const asLeaf = (leaf: unknown) => leaf as MLeaf;

const OLD_FLASHBLEND = gl_flashblend.value;

let state: PassesState;
let frame: RenderFrame;
let drawn: Drawn[];
/** Whether a brush entity of the pass shows a sky. */
let brushSky: (pass: ScenePass) => boolean;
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
  brushSky = () => false;
  surfaces[2].flags |= SURF_DRAWSKY;
  drawn = [];
  for (const s of surfaces) s.visframe = -1;
  state = {
    rWorldEntity: { model: worldmodel } as PassesState["rWorldEntity"],
    rFrameCount: 10,
    rVisFrameCount: 20,
    rViewLeaf: asLeaf(main),
    rOldViewLeaf: null,
    mirrortexturenum: -1,
    cBrushPolys: 99,
    cAliasPolys: 99,
  };
  frame = {
    numvisedicts: 3,
    visedicts: [],
    skycameraon: false,
    skycamera: Float32Array.of(64, 5, 6),
    skyspin: Float32Array.of(0, 0, 1, 90),
    dlights: [],
    lightstyles: [],
    maxclients: 1,
    time: 2,
  } as unknown as RenderFrame;
  // a static entity in each leaf
  for (const leaf of [room, main]) {
    leaf.visframe = 0;
    leaf.efrags = {
      entity: { visframe: -1, model: { type: 0 } },
      leafnext: null,
    };
  }
  const record = newViewRecord();
  const list = () => ({ index: new Int32Array(surfaces.length), count: 0 });
  const table = {
    surfaceVisible: new Uint8Array(surfaces.length),
    visibleChanged: false,
    sky: list(),
    mirror: list(),
  };
  record.origin.set([-32, 8, 24]);
  record.angles.set([0, 30, 0]);
  rOrigin.set([-31, 8, 24]); // WebXR's head, or the body
  scene = {
    tables: { view: record, materials: {}, world: table },
    readHeadPose: () => -1, // outside WebXR
    draw(pass: ScenePass) {
      drawn.push({
        pass,
        skyMask: record.skyMask,
        contents: record.contents,
        origin: [...record.origin],
        yaw: Math.round(record.angles[1]),
        faces: Math.round(Math.atan2(vpn[1], vpn[0]) * 180 / Math.PI),
        eye: [...rOrigin],
        leaf: (state.rViewLeaf as unknown as { name: string }).name,
        shown: surfaces.filter((_s, i) => table.surfaceVisible[i] !== 0)
          .map((s) => s.texinfo.texture.name),
        sky: [...table.sky.index.subarray(0, table.sky.count)],
        visedicts: frame.numvisedicts,
        polys: state.cBrushPolys,
        lights: dlightState.dlightFrameCount,
        roomFrame: skyroomPass.frame,
      });
      if (brushSky(pass)) skyroomPass.seen = true;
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
    faces: 30,
    eye: [-31, 8, 24],
    leaf: "main",
    shown: ["main sky", "main wall"],
    sky: [2],
    visedicts: 4,
    polys: 1,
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
    faces: 30,
    eye: [100, 200, 300],
    leaf: "room",
    shown: ["room sky", "room wall"],
    sky: [0],
    visedicts: 4,
    polys: 1,
    lights: 11,
    roomFrame: -1,
  }, {
    pass: "view",
    skyMask: true,
    contents: CONTENTS_WATER,
    origin: [-32, 8, 24],
    yaw: 30,
    faces: 30,
    eye: [-31, 8, 24],
    leaf: "main",
    shown: ["main sky", "main wall"],
    sky: [2],
    visedicts: 4,
    polys: 2,
    lights: 12,
    roomFrame: 11,
  }]);
  assertEquals([...skyroomPass.eye], [100, 200, 300], "for its rain");
});

it("puts the view's camera back when the skyroom's pass throws", () => {
  const was = scene.draw;
  scene.draw = (pass) => {
    was(pass);
    throw new Error("lost device");
  };
  assertThrows(draw, Error, "lost device");
  assertEquals(drawn.map((d) => d.pass), ["skyroom"]);
  assertEquals([...view().origin], [-32, 8, 24]);
  assertEquals(Math.round(view().angles[1]), 30);
  assertEquals([...rOrigin], [-31, 8, 24]);
  assertEquals(state.rViewLeaf === asLeaf(main), true);
  assertEquals(state.rOldViewLeaf, null, "its leaves are marked again");
  assertEquals(frame.numvisedicts, 3);
});

it("draws no skyroom in WebXR", () => {
  vidXRInstall({ ...vidXRDefaults, isXRActive: () => true });
  try {
    assertEquals(draw().map((d) => [d.pass, d.skyMask]), [["view", false]]);
  } finally {
    vidXRInstall(vidXRDefaults);
  }
});

it("turns a program's sky camera and draws it without a map's skyroom", () => {
  skyroom.enabled = false;
  (frame as { skycameraon: boolean }).skycameraon = true;
  const [first, second] = draw();
  assertEquals(first.pass, "skyroom");
  assertEquals(first.origin, [64, 5, 6]);
  assertEquals([first.yaw, first.faces], [120, 120]);
  assertEquals([second.yaw, second.faces], [30, 30], "the view's own");
});

it("draws no skyroom until a view has seen sky, nor without the world", () => {
  skyroomPass.visible = false;
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(draw().map((d) => d.pass), ["skyroom", "view"], "a view late");
  view().drawworld = false;
  assertEquals(draw().map((d) => d.pass), ["view"]);
});

it("lists and marks nothing for a view without the world", () => {
  draw();
  const marks = state.rVisFrameCount;
  scene.tables.world.visibleChanged = false;
  scene.tables.world.mirror.count = 1;
  view().drawworld = false;
  const [only] = draw();
  assertEquals([only.sky, only.polys], [[], 0]);
  assertEquals(scene.tables.world.mirror.count, 0, "no mirror either");
  assertEquals(state.rVisFrameCount, marks, "the marks are left as they are");
  assertEquals(scene.tables.world.visibleChanged, false);
  assertEquals(state.cAliasPolys, 0);
});

it("clears the last view's sky mask", () => {
  draw();
  assertEquals(view().skyMask, true);
  skyroom.enabled = false;
  assertEquals(draw()[0].skyMask, false);
});

it("notes the sky of the view alone, from outside a solid leaf", () => {
  surfaces[2].flags &= ~SURF_DRAWSKY;
  draw(); // the room's own sky doesn't count
  assertEquals(skyroomPass.visible, false);

  surfaces[2].flags |= SURF_DRAWSKY;
  // an eye in the wall, whose leaf's PVS has the view's leaf
  state.rViewLeaf = asLeaf({ ...main, contents: CONTENTS_SOLID });
  brushSky = () => true;
  const [, view] = [...draw(), ...draw()];
  assertEquals(view.sky, [2], "the sky is drawn");
  assertEquals(skyroomPass.visible, false, "from a solid leaf");
});

it("notes a brush entity's sky, the view's alone", () => {
  surfaces[2].flags &= ~SURF_DRAWSKY;
  brushSky = (pass) => pass === "view";
  draw();
  assertEquals(skyroomPass.visible, true, "the view's");
  brushSky = (pass) => pass === "skyroom";
  draw();
  assertEquals(skyroomPass.visible, false, "the skyroom's");
});

it("notes the world's sky though the view's draw throws", () => {
  skyroomPass.visible = false;
  scene.draw = () => {
    throw new Error("lost device");
  };
  assertThrows(draw, Error, "lost device");
  assertEquals(skyroomPass.visible, true);
});

it("doesn't take what a view into a target saw for the screen's", () => {
  view().viewtarget = 4;
  surfaces[2].flags &= ~SURF_DRAWSKY;
  draw();
  assertEquals(skyroomPass.visible, true, "no sky there");

  surfaces[2].flags |= SURF_DRAWSKY;
  skyroomPass.visible = false;
  brushSky = () => true;
  draw();
  assertEquals(skyroomPass.visible, false, "sky there");
});

it("passes a refused view on, with no skyroom", () => {
  r_norefresh.value = 1;
  assertEquals(draw().map((d) => d.pass), ["view"]);
  r_norefresh.value = 0;
  (state as { rWorldEntity: unknown }).rWorldEntity = { model: null };
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(skyroomPass.visible, true, "nothing was seen");
});
