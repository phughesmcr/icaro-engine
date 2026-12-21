// render/frontend/view_passes.ts: which passes a view has, and the camera,
// tables and state each is drawn with, against a Scene that only records them.

import { assertEquals, assertThrows } from "@std/assert";
import {
  vidXRDefaults,
  vidXRInstall,
} from "../../../src/platform/vid_state.ts";
import { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import {
  mod_alias,
  mod_brush,
  type Model,
} from "../../../src/sim/model/types.ts";
import {
  SURF_DRAWSKY,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
} from "../../../src/sim/model/types_brush.ts";
import {
  INSTANCE_ALIAS,
  INSTANCE_BRUSH,
  INSTANCE_MIRROR_ONLY,
  INSTANCE_VIEWMODEL,
  type Scene,
  type ScenePass,
} from "../../../src/platform/ports/scene_port.ts";
import type {
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "../../../src/platform/ports/view_port.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../../../src/sim/model/bspfile.ts";
import { r_showbboxes } from "../../../src/render/frontend/debug_view.ts";
import {
  INSTANCE_CAPACITY,
  newCoronaList,
  newDlightList,
  newInstanceTable,
  newViewRecord,
} from "../../../src/render/shared/tables.ts";
import {
  gl_overbright,
  r_fullbright,
  r_pos,
} from "../../../src/render/shared/cvars.ts";
import {
  type PassesState,
  posLine,
  viewPassesDraw,
} from "../../../src/render/frontend/view_passes.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import {
  lightmapState,
  rLightmapChangesLoad,
} from "../../../src/render/frontend/lightmap.ts";
import { stainChangedSurfaces } from "../../../src/fx/stain.ts";
import { instancesNewMap } from "../../../src/render/frontend/instances.ts";
import { MAX_DLIGHTS } from "../../../src/sim/limits.ts";
import { DLight, Efrag, Entity } from "../../../src/sim/entity_types.ts";
import { r_enhancedmodels } from "../../../src/sim/model/alias.ts";
import { cl, clDlights, clEntities } from "../../../src/client/session.ts";
import {
  particles as scripted,
  pscriptClearParticles,
  pscriptParseParticleEffectFile,
  pscriptRunEffect,
} from "../../../src/fx/particle_script.ts";
import { r_part_rain, r_part_rain_quantity } from "../../../src/fx/surface.ts";
import {
  rClearParticles,
  rParticleExplosion,
} from "../../../src/fx/particles.ts";
import { dlightState } from "../../../src/render/frontend/dynamic_light.ts";
import {
  gl_flashblend,
  r_drawentities,
  r_drawviewmodel,
  r_norefresh,
  rOrigin,
  vpn,
} from "../../../src/render/frontend/refdef.ts";
import { r_mirroralpha } from "../../../src/render/shared/cvars.ts";
import { skyroom, skyroomPass } from "../../../src/render/frontend/sky_room.ts";
import { makeBrushModel } from "../../support/brush_model.ts";

interface Drawn {
  pass: ScenePass;
  skyMask: boolean;
  /** view.inLiquid */
  inLiquid: boolean;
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
  /** The instance rows' entities, by name. */
  rows: string[];
  /** The particles in the pools: UNSTEPPED until fx's step writes them. */
  particles: number;
}

const UNSTEPPED = 999;

// The plane x = 0, the skyroom in front and the view behind; neither leaf's PVS
// sees the other. On the plane, a sky and a wall in each leaf; under water, so
// that they show from both sides.
const plane = { normal: [1, 0, 0], type: 0 };
const names = ["room sky", "room wall", "main sky", "main wall"];
const wallSurfaces = names.map((name, i) => ({
  flags: (i % 2 === 0 ? SURF_DRAWSKY : 0) | SURF_UNDERWATER,
  styles: [255, 255, 255, 255],
  texinfo: { texture: { name, animTotal: 0 } },
  plane,
}));
// the leafs' numbers; WALL, in no node, is a solid one that main sees
const ROOM = 1, MAIN = 2, WALL = 3;
const leafs = [
  { contents: CONTENTS_EMPTY, visofs: 0, surfaces: wallSurfaces.slice(0, 2) },
  { contents: CONTENTS_WATER, visofs: 1, surfaces: wallSurfaces.slice(2) },
];
const worldmodel = makeBrushModel({
  name: "maps/passes.bsp",
  type: mod_brush,
  root: { plane, children: [leafs[0], leafs[1]], numsurfaces: names.length },
  leafs: [null, ...leafs, { contents: CONTENTS_SOLID, visofs: 1 }],
  numleafs: 2,
  visdata: Uint8Array.of(0b01, 0b10),
  surfaces: wallSurfaces,
  textures: [],
});
const surfaces = worldmodel.surfaces!;
const textureOf = (surf: number) =>
  worldmodel.texinfo!.texture[surfaces.texinfo[surf]]!;
const world = { worldmodel } as unknown as RenderWorld;

// a brush entity's model: one face, turned to -x
const brushModel = makeBrushModel({
  type: mod_brush,
  mins: Float32Array.of(-8, -8, -8),
  maxs: Float32Array.of(8, 8, 8),
  radius: 14,
  surfaces: [{ flags: SURF_PLANEBACK, styles: [255, 255, 255, 255], plane }],
});
const brushFlags = brushModel.surfaces!.flags;
const aliasModel = {
  type: mod_alias,
  name: "progs/a.mdl",
  flags: 0,
  maxs: [16, 16, 16],
  cache: {
    data: Object.assign(new AliasHdr(), {
      numframes: 1,
      numposes: 1,
      posedata: [],
      frames: [{ firstpose: 0, numposes: 1 }],
    }),
  },
} as unknown as Model;

function entity(model: Model, origin: number[]): Entity {
  const e = new Entity();
  e.model = model;
  e.origin.set(origin);
  return e;
}

const OLD_FLASHBLEND = gl_flashblend.value;
const OLD_ENHANCED = r_enhancedmodels.value;

let state: PassesState;
let frame: RenderFrame;
let drawn: Drawn[];
/** As each pass was drawn: the view's full light and the stains not yet filled. */
let lightsDrawn: [number, number][] = [];
let scene: Scene;

function view(): Scene["tables"]["view"] {
  return scene.tables.view;
}

function draw(): Drawn[] {
  drawn = [];
  viewPassesDraw(scene, state, frame, world, null);
  return drawn;
}

function setUp(): void {
  gl_flashblend.value = 0;
  brushFlags[0] = SURF_PLANEBACK;
  worldmodel.textures = [];
  worldmodel.entities = "";
  r_mirroralpha.value = 1;
  r_drawentities.value = 1;
  r_drawviewmodel.value = 1;
  r_enhancedmodels.value = 0;
  surfaces.flags[2] |= SURF_DRAWSKY;
  drawn = [];
  surfaces.visframe.fill(-1);
  worldmodel.leafs!.visframe.fill(0);
  state = {
    rWorldEntity: { model: worldmodel } as PassesState["rWorldEntity"],
    rFrameCount: 10,
    rVisFrameCount: 20,
    rViewLeaf: MAIN,
    rOldViewLeaf: -1,
    mirrortexturenum: -1,
    cBrushPolys: 99,
  };
  frame = {
    numvisedicts: 3,
    visedicts: [null, null, null],
    viewent: entity(aliasModel, [0, 0, 0]),
    viewentity: 1,
    drawviewmodel: false,
    skycameraon: false,
    skycamera: Float32Array.of(64, 5, 6),
    skyspin: Float32Array.of(0, 0, 1, 90),
    dlights: Array.from({ length: MAX_DLIGHTS }, () => new DLight()),
    vBlend: new Float32Array(4),
    lightstyles: [],
    maxclients: 1,
    time: 2,
    oldtime: 1.9,
    sv_gravity: 800,
  } as unknown as RenderFrame;
  // a static entity in each leaf
  worldmodel.leafs!.efrags = [ROOM, MAIN].reduce((heads, leaf) => {
    heads[leaf] = new Efrag();
    heads[leaf].entity = entity({ type: -1 } as unknown as Model, [0, 0, 0]);
    return heads;
  }, [] as Efrag[]);
  const record = newViewRecord();
  const list = () => ({ index: new Int32Array(names.length), count: 0 });
  const table = {
    surfaceVisible: new Uint8Array(names.length),
    visibleChanged: false,
    sky: list(),
    mirror: list(),
  };
  record.fovX = 90;
  record.fovY = 74;
  record.origin.set([-32, 8, 24]);
  record.angles.set([0, 30, 0]);
  rOrigin.set([-31, 8, 24]); // WebXR's head, or the body
  const instances = newInstanceTable(INSTANCE_CAPACITY);
  const particles = {
    position: new Float32Array(3 * 4096),
    color: new Uint8Array(4 * 4096),
    count: UNSTEPPED,
  };
  scene = {
    tables: {
      view: record,
      materials: {},
      world: table,
      instances,
      particles,
      coronas: newCoronaList(),
      dlights: newDlightList(),
      lines: {
        count: 0,
        color: new Uint32Array(64),
        position: new Float32Array(64 * 6),
        reserve: () => {},
      },
    },
    readHeadPose: () => -1, // outside WebXR
    draw(pass: ScenePass) {
      lightsDrawn.push([record.fullLight, stainChangedSurfaces.length]);
      drawn.push({
        pass,
        skyMask: record.skyMask,
        inLiquid: record.inLiquid,
        origin: [...record.origin],
        yaw: Math.round(record.angles[1]),
        faces: Math.round(Math.atan2(vpn[1], vpn[0]) * 180 / Math.PI),
        eye: [...rOrigin],
        leaf: ["", "room", "main"][state.rViewLeaf],
        shown: names.filter((_, i) => table.surfaceVisible[i] !== 0),
        sky: [...table.sky.index.subarray(0, table.sky.count)],
        visedicts: frame.numvisedicts,
        polys: pass === "view" ? view().brushPolys : state.cBrushPolys,
        lights: dlightState.dlightFrameCount,
        roomFrame: skyroomPass.frame,
        rows: rowNames(),
        particles: particles.count,
      });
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
  skyroomPass.frame = -1;
  rOrigin.fill(0);
  dlightState.dlightFrameCount = 0;
  r_enhancedmodels.value = OLD_ENHANCED;
  rClearParticles();
  instancesNewMap(newInstanceTable(1));
}

/** The kind of each row of the instance table. */
function rowNames(): string[] {
  const t = scene.tables.instances;
  return Array.from({ length: t.count }, (_, i) => {
    if ((t.flags[i] & INSTANCE_VIEWMODEL) !== 0) return "weapon";
    if ((t.flags[i] & INSTANCE_MIRROR_ONLY) !== 0) return "mirror body";
    if (t.kind[i] === INSTANCE_BRUSH) return "brush";
    return t.kind[i] === INSTANCE_ALIAS ? "alias" : "other";
  });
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
    inLiquid: true,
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
    rows: [],
    particles: 0,
  }]);
  assertEquals(skyroomPass.visible, true, "it saw sky");
});

it("draws the skyroom from its camera, then the view from its own", () => {
  assertEquals(draw(), [{
    pass: "skyroom",
    skyMask: false,
    inLiquid: true,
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
    rows: [],
    particles: UNSTEPPED,
  }, {
    pass: "view",
    skyMask: true,
    inLiquid: true,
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
    rows: [],
    particles: 0,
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
  assertEquals(state.rViewLeaf, MAIN);
  assertEquals(state.rOldViewLeaf, -1, "its leaves are marked again");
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
});

it("keeps the surfaces' change until the renderer has shown it", () => {
  surfaces.flags[2] &= ~SURF_DRAWSKY; // no skyroom: each view is from one leaf
  draw();
  const { world: table } = scene.tables;
  for (const changed of [false, true]) {
    table.visibleChanged = changed;
    draw();
    assertEquals(table.visibleChanged, changed, "nothing new was marked");
  }
});

it("fills the view's coronas and blend before the skyroom, by the view's eye", () => {
  gl_flashblend.value = 1;
  try {
    const light = new DLight();
    light.origin.set([-31, 8, 24]); // around the view's eye
    light.radius = 100;
    light.die = 11;
    (frame as unknown as { dlights: DLight[] }).dlights = [light];
    frame.vBlend.set([0, 0, 1, 0.5]);
    const blends: string[] = [];
    const record = scene.draw;
    scene.draw = (pass) => {
      blends.push(view().vBlend[3].toFixed(3));
      record(pass);
    };
    draw();
    assertEquals(blends, ["0.515", "0.515"]);
    assertEquals(frame.vBlend[3], 0.5, "the client's is left");
  } finally {
    gl_flashblend.value = 0;
  }
});

it("lists the dynamic lights only for a map built for r_dlightpixel", () => {
  const light = new DLight();
  light.origin.set([-31, 8, 24]);
  light.radius = 100;
  light.die = 11;
  (frame as unknown as { dlights: DLight[] }).dlights = [light];
  const lights = () => scene.tables.dlights;
  try {
    lightmapState.pixel = false;
    lights().count = 5;
    draw();
    assertEquals(lights().count, 0, "the old way: none are listed");

    lightmapState.pixel = true;
    draw();
    assertEquals(lights().count, 1, "per pixel: the live one");
    assertEquals(lights().data[3], 100, "with its radius");
  } finally {
    lightmapState.pixel = false;
    lights().count = 0;
  }
});

it("lists the debug boxes by the view's frustum", () => {
  const box = (x: number, y: number) => ({
    free: false,
    numLeafs: 0,
    leafnums: new Int32Array(0),
    v: {
      origin: Float32Array.of(x, y, 24),
      mins: new Float32Array(3),
      maxs: new Float32Array(3),
      view_ofs: new Float32Array(3),
      health: 0,
      modelindex: 0,
    },
  });
  // the view faces 30 degrees, the skyroom's camera 120
  const edicts = [box(0, 0), box(64, 62), box(-131, 180)];
  const server = {
    active: () => true,
    player: () => null,
    numEdicts: () => edicts.length,
    edict: (i: number) => edicts[i],
    model: () => null,
    fatPVS: () => new Uint8Array(0),
  } as unknown as DebugServerView;
  r_showbboxes.value = 1;
  try {
    viewPassesDraw(scene, state, frame, world, server);
    assertEquals(drawn.map((d) => d.pass), ["skyroom", "view"]);
    const { lines } = scene.tables;
    assertEquals(lines.count, 3, "one cross");
    assertEquals([...lines.position.subarray(0, 2)], [56, 62]);
    viewPassesDraw(scene, state, frame, world, null);
    assertEquals(lines.count, 0, "none without the server");
  } finally {
    r_showbboxes.value = 0;
  }
});

it("clears the last view's sky mask", () => {
  draw();
  assertEquals(view().skyMask, true);
  skyroom.enabled = false;
  assertEquals(draw()[0].skyMask, false);
});

it("notes the sky of the view alone, from outside a solid leaf", () => {
  surfaces.flags[2] &= ~SURF_DRAWSKY;
  draw(); // the room's own sky doesn't count
  assertEquals(skyroomPass.visible, false);

  surfaces.flags[2] |= SURF_DRAWSKY;
  // an eye in the wall, whose leaf's PVS has the view's leaf
  state.rViewLeaf = WALL;
  brushFlags[0] |= SURF_DRAWSKY;
  frame.visedicts[0] = entity(brushModel, [64, 62, 24]);
  const [, view] = [...draw(), ...draw()];
  assertEquals(view.sky, [2], "the sky is drawn");
  assertEquals(skyroomPass.visible, false, "from a solid leaf");
});

it("notes a brush entity's sky, the view's alone", () => {
  surfaces.flags[2] &= ~SURF_DRAWSKY;
  brushFlags[0] |= SURF_DRAWSKY;
  // ahead of the view's eye, then of the skyroom's and above the view
  frame.visedicts[0] = entity(brushModel, [64, 62, 24]);
  draw();
  assertEquals(skyroomPass.visible, true, "the view's");
  frame.visedicts[1] = entity(brushModel, [-9000, 0, 0]);
  draw();
  assertEquals(skyroomPass.visible, true, "not the last one's to say");
  frame.visedicts[0].origin.set([130, 217, 300]);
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
  surfaces.flags[2] &= ~SURF_DRAWSKY;
  draw();
  assertEquals(skyroomPass.visible, true, "no sky there");

  surfaces.flags[2] |= SURF_DRAWSKY;
  skyroomPass.visible = false;
  brushFlags[0] |= SURF_DRAWSKY;
  frame.visedicts[0] = entity(brushModel, [64, 62, 24]);
  draw();
  assertEquals(skyroomPass.visible, false, "sky there");
});

it("passes a refused view on, with no skyroom", () => {
  r_norefresh.value = 1;
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(view().refused, true);
  r_norefresh.value = 0;
  draw();
  assertEquals(view().refused, false, "the next view is drawn");
  (state as { rWorldEntity: unknown }).rWorldEntity = { model: null };
  assertEquals(draw().map((d) => d.pass), ["view"]);
  assertEquals(view().refused, true);
  assertEquals(skyroomPass.visible, true, "nothing was seen");
});

it("lists each pass's entities, the weapon and the mirror's body in the view's", () => {
  frame.visedicts[0] = entity(aliasModel, [10, 0, 0]);
  frame.visedicts[1] = entity(brushModel, [3000, 1800, 0]);
  (frame as { drawviewmodel: boolean }).drawviewmodel = true;
  const player = entity(aliasModel, [0, 0, 0]);
  const entities = [new Entity(), player];
  const withBody = { worldmodel, entities } as unknown as RenderWorld;

  const rows = () => {
    drawn = [];
    viewPassesDraw(scene, state, frame, withBody, null);
    return drawn.map((d) => d.rows);
  };
  assertEquals(rows(), [["alias", "brush"], ["alias", "brush", "weapon"]]);

  // a view into a target has the weapon its frame asks for too
  view().viewtarget = 3;
  assertEquals(rows()[1], ["alias", "brush", "weapon"]);
  view().viewtarget = -1;

  // a mirror in the view's leaf
  worldmodel.textures = [textureOf(3)];
  (state as { mirrortexturenum: number }).mirrortexturenum = 0;
  r_mirroralpha.value = 0.5;
  assertEquals(rows(), [
    ["alias", "brush"],
    ["alias", "brush", "weapon", "mirror body"],
  ]);
});

it("culls the brush entities by each pass's camera", () => {
  skyroom.origin.set([1000, 8, 24, 0]);
  view().angles.set([0, 0, 0]); // along +x
  frame.visedicts[0] = entity(brushModel, [500, 8, 24]);
  frame.visedicts[1] = entity(brushModel, [-500, 8, 24]);
  const [room, main] = draw();
  assertEquals([room.rows, main.rows], [[], ["brush"]]);
  assertEquals([room.polys, main.polys], [1, 3], "a wall each, and its face");
});

it("steps the particles once a frame, at its first view on the screen", () => {
  rParticleExplosion(new Float32Array(3));
  const { particles } = scene.tables;
  const steps = () => {
    particles.count = UNSTEPPED;
    return draw().map((d) => d.particles !== UNSTEPPED);
  };
  assertEquals(steps(), [false, true], "after the skyroom's pass");
  assertEquals(particles.count > 0, true, "the live ones are written");

  view().viewsdrawn = 1;
  assertEquals(steps(), [false, false], "a later view");
  view().viewsdrawn = 0;
  view().viewtarget = 3;
  assertEquals(steps(), [false, false], "a view into a target");
  view().viewtarget = -1;
  view().drawworld = false;
  assertEquals(steps(), [true], "a view without the world");
  r_norefresh.value = 1;
  assertEquals(steps(), [false], "a refused view");
});

// What each pass is drawn with: its rows' red light (over 200, as id's shade)
// and shadedots rows.
function lights(world: RenderWorld): { shade: number[]; dots: number[] }[] {
  const t = scene.tables.instances;
  const seen: { shade: number[]; dots: number[] }[] = [];
  const record = scene.draw;
  scene.draw = (pass) => {
    seen.push({
      shade: Array.from(
        { length: t.count },
        (_, i) => Math.round(t.shade[i * 3] * 200),
      ),
      dots: [...t.shadedots.subarray(0, t.count)],
    });
    record(pass);
  };
  try {
    viewPassesDraw(scene, state, frame, world, null);
  } finally {
    scene.draw = record;
  }
  return seen;
}

it("lights each pass's alias rows, the weapon's and the mirror body's too", () => {
  // a map with light, and none under these entities
  const lit = { ...worldmodel, lightdata: new Uint8Array(1), visdata: null };
  const player = entity(aliasModel, [0, 0, 0]);
  player._entityIndex = 1;
  const entities = [new Entity(), player];
  const withBody = { worldmodel: lit, entities } as unknown as RenderWorld;
  frame.visedicts[0] = entity(aliasModel, [10, 0, 0]);
  frame.visedicts[0].angles[1] = 90;
  frame.visedicts[1] = entity(brushModel, [3000, 1800, 0]);
  (frame as { drawviewmodel: boolean }).drawviewmodel = true;
  worldmodel.textures = [textureOf(3)];
  lit.textures = worldmodel.textures;
  (state as { mirrortexturenum: number }).mirrortexturenum = 0;
  r_mirroralpha.value = 0.5;
  assertEquals(lights(withBody), [
    { shade: [0, 0], dots: [4, -1] },
    // the gun's floor is 24 a channel, a player's 8
    { shade: [0, 0, 24, 8], dots: [4, -1, 0, 0] },
  ]);
});

// Makes one of the world's walls a ceiling around (x, 0, 128) that drips
function ceiling(wall: number, at: number): void {
  const corners = [[-64, -64], [64, -64], [64, 64], [-64, 64]];
  const texture = textureOf(wall);
  Object.assign(worldmodel, {
    entities: `{\n"_texpart_${texture.name}" "drip"\n}\n`,
    textures: [texture],
    surfedges: new Int32Array([0, 1, 2, 3]),
    edges: new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0]),
    vertexes: new Float32Array(corners.flatMap(([x, y]) => [at + x, y, 128])),
  });
  surfaces.firstedge[wall] = 0;
  surfaces.numedges[wall] = 4;
}

// Runs fn with the ceiling's drops of this kind falling in `map`
function withRain(drop: string, fn: () => void, map = worldmodel): void {
  const oldEntity = clEntities[0];
  const oldCount = cl.numEntities;
  const oldRain = [r_part_rain.value, r_part_rain_quantity.value];
  const random = Math.random;
  try {
    r_part_rain.value = 1; // their defaults, which registration would set
    r_part_rain_quantity.value = 1;
    // the configs load for this world first, dropping the types
    pscriptRunEffect(map, "none", new Float32Array(3), null, 1, 1);
    pscriptParseParticleEffectFile(
      "test",
      `r_part drip\n{\ncount 1\nrainfrequency 100\n${drop}\n}\n`,
    );
    clEntities[0] = entity(map, [0, 0, 0]);
    cl.numEntities = 1;
    Math.random = () => 0.5; // a drop within 768 units of the eye is kept
    fn();
  } finally {
    Math.random = random;
    clEntities[0] = oldEntity;
    cl.numEntities = oldCount;
    [r_part_rain.value, r_part_rain_quantity.value] = oldRain;
    for (const light of clDlights) light.die = 0;
    pscriptClearParticles();
  }
}

it("rains from a surface only the skyroom saw, by its camera", () => {
  // the room's wall, far from the view, over the room's camera
  ceiling(1, 3000);
  withRain("die 5", () => {
    const drops = () => {
      scripted.count = 0;
      draw();
      (frame as { time: number }).time += 0.5;
      draw();
      return scripted.count > 0;
    };
    skyroom.origin.set([3000, 0, 0, 0]);
    assertEquals(drops(), true, "under it");
    skyroom.origin.set([1500, 0, 0, 0]);
    assertEquals(drops(), false, "too far");
    skyroom.enabled = false;
    assertEquals(drops(), false, "no skyroom: not seen");
  });
});

it("lights the view's rows by a light the particles' step starts, in the same frame", () => {
  ceiling(3, 0);
  const lit = { ...worldmodel, lightdata: new Uint8Array(1), visdata: null };
  const litWorld = { worldmodel: lit } as unknown as RenderWorld;
  frame.visedicts[0] = entity(aliasModel, [0, 0, 100]);
  (frame as { dlights: readonly DLight[] }).dlights = clDlights;
  withRain("lightradius 300\nlighttime 9\nlightrgb 1 1 1", () => {
    lights(litWorld); // the first step only takes the time
    (frame as { time: number }).time += 0.5;
    const burning = () => clDlights.some((l) => l.die >= frame.time);
    assertEquals(burning(), false, "no light before the frame");
    const [room, main] = lights(litWorld);
    assertEquals(burning(), true, "the step started one");
    assertEquals(room.shade, [0], "the skyroom was drawn before it");
    assertEquals(main.shade, [96], "full light");
  }, lit);
});

Deno.test("r_pos prints the origin and angles truncated, as Ironwail", () => {
  assertEquals(r_pos.string, "0", "off by default");
  assertEquals(
    posLine([480.9, -1.5, 24.2], [10.7, -90.9, 0]),
    "x 480 y -1 z 24 (pitch 10 yaw -90 roll 0)\n",
    "(int) casts truncate toward zero",
  );
});

it("prints r_pos' line after a view on the screen only", () => {
  const printed: string[] = [];
  const entities = [new Entity()];
  entities[0].origin.set([1, 2, 3]);
  (frame as { viewentity: number }).viewentity = 0;
  const withEntities = { worldmodel, entities } as unknown as RenderWorld;
  const drawView = () => {
    printed.length = 0;
    viewPassesDraw(scene, state, frame, withEntities, null);
    return printed.length;
  };
  conSetPrintFunctions((s: string) => printed.push(s), null);
  skyroom.enabled = false;
  const old = r_pos.value;
  try {
    assertEquals(drawView(), 0, "r_pos 0");
    r_pos.value = 1;
    assertEquals(drawView(), 1);
    assertEquals(printed[0].startsWith("x 1 y 2 z 3 (pitch "), true);
    view().viewtarget = 3;
    assertEquals(drawView(), 0, "a view into a target");
    view().viewtarget = -1;
    r_norefresh.value = 1;
    assertEquals(drawView(), 0, "a refused view");
  } finally {
    r_pos.value = old;
    conSetPrintFunctions(null, null);
  }
});

it("fills the light and the stains before each pass is drawn", () => {
  const old = [r_fullbright.value, gl_overbright.value];
  gl_overbright.value = 0; // full light is 1, not the half that 1 doubles
  rLightmapChangesLoad({ rows: new Uint8Array(256), dirty: new Uint8Array(1) });
  try {
    for (const value of [1, 0]) {
      r_fullbright.value = value;
      worldmodel.lightdata = new Uint8Array(1);
      lightsDrawn = [];
      stainChangedSurfaces.push(0);
      draw();
      assertEquals(lightsDrawn, [[value, 0], [value, 0]]);
    }
    skyroom.enabled = false;
    lightsDrawn = [];
    stainChangedSurfaces.push(0);
    draw();
    assertEquals(lightsDrawn, [[0, 0]], "the view alone");
  } finally {
    stainChangedSurfaces.length = 0;
    [r_fullbright.value, gl_overbright.value] = old;
    worldmodel.lightdata = null;
  }
});
