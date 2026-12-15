// frontend/debug_view.ts: the boxes r_showbboxes lists and when r_showtris
// draws.

import { assertEquals } from "@std/assert";
import type {
  LineList,
  Scene,
} from "../../../src/platform/ports/scene_port.ts";
import type {
  DebugServerView,
  RenderFrame,
} from "../../../src/platform/ports/render_port.ts";
import {
  vidXRDefaults,
  vidXRInstall,
} from "../../../src/platform/vid_state.ts";
import { mod_alias, mod_brush } from "../../../src/sim/model/types.ts";
import {
  debugViewFill,
  r_showbboxes,
  r_showtris,
} from "../../../src/render/frontend/debug_view.ts";
import { r_drawentities } from "../../../src/render/frontend/refdef.ts";
import { frustum } from "../../../src/render/frontend/view_frustum.ts";

interface TestEdict {
  free: boolean;
  numLeafs: number;
  leafnums: Int32Array;
  v: Record<string, Float32Array | number>;
}
let edicts: TestEdict[];
let active: boolean;
let maxclients: number;
let reserved: number[];
let asked: number[][];
const view = { showTris: 0 };
let lines: LineList;

function edict(x: number, size: number, leaf: number, modelindex = 0) {
  const ed: TestEdict = {
    free: false,
    numLeafs: 1,
    leafnums: Int32Array.of(leaf),
    v: {
      origin: Float32Array.of(x, 0, 0),
      mins: Float32Array.of(-size, -size, 0),
      maxs: Float32Array.of(size, size, size),
      view_ofs: Float32Array.of(0, 0, 22),
      health: 0,
      modelindex,
    },
  };
  edicts.push(ed);
  return ed;
}
const server = {
  active: () => active,
  player: () => edicts[1],
  numEdicts: () => edicts.length,
  edict: (i: number) => edicts[i],
  model: (i: number) =>
    [null, { type: mod_brush }, { type: mod_alias }][i] ?? null,
  fatPVS: (org: Float32Array) => {
    asked.push([...org]);
    return Uint8Array.of(0b0010); // leaf 1
  },
} as unknown as DebugServerView;

function fill(sv: DebugServerView | null = server): number {
  debugViewFill(
    { tables: { view, lines } } as unknown as Scene,
    { maxclients } as unknown as RenderFrame,
    sv,
  );
  return lines.count;
}

function setUp(): void {
  edicts = [];
  active = true;
  maxclients = 1;
  reserved = [];
  asked = [];
  // all that is ahead of x = 0 is in view
  for (const plane of frustum) {
    plane.normal.set([1, 0, 0]);
    plane.dist = 0;
    plane.signbits = 0;
    plane.type = 0;
  }
  const list = {
    position: new Float32Array(0),
    color: new Uint32Array(0),
    count: 7, // the last view's
    reserve(n: number) {
      reserved.push(n);
      const { position, color } = list;
      list.position = new Float32Array(n * 6);
      list.color = new Uint32Array(n);
      list.position.set(position);
      list.color.set(color);
    },
  };
  lines = list;
  r_showbboxes.value = 1;
  edict(0, 0, 0); // the world
  edict(10, 16, 1); // the player
}
function tearDown(): void {
  r_showbboxes.value = 0;
  r_showtris.value = 0;
  r_drawentities.value = 1;
  vidXRInstall(vidXRDefaults);
}

function it(name: string, run: () => void): void {
  Deno.test(`debugViewFill ${name}`, () => {
    setUp();
    try {
      run();
    } finally {
      tearDown();
    }
  });
}

it("lists a box's twelve edges in its model's colour, not the player's", () => {
  edict(100, 8, 1, 1);
  edict(200, 8, 1, 2).v.health = 5;
  assertEquals(fill(), 24);
  const xs = new Set<number>();
  for (let i = 0; i < 12; i++) {
    xs.add(lines.position[i * 6]).add(lines.position[i * 6 + 3]);
    // an edge runs along one axis
    const moved = [0, 1, 2].filter((k) =>
      lines.position[i * 6 + k] !== lines.position[i * 6 + 3 + k]
    );
    assertEquals(moved.length, 1);
  }
  assertEquals([...xs].sort(), [108, 92]);
  assertEquals([lines.color[0], lines.color[11]], [0x7fff8080, 0x7fff8080]);
  assertEquals(lines.color[12], 0x7f0000ff, "alive");
});

it("draws a point entity as a cross, culled as a 16-unit box", () => {
  edict(-7, 0, 1);
  assertEquals(fill(), 3);
  assertEquals([...lines.position.subarray(0, 6)], [-15, 0, 0, 1, 0, 0]);
  edicts[2].v.origin = Float32Array.of(-9, 0, 0);
  assertEquals(fill(), 0, "behind the eye");
});

it("leaves out free edicts", () => {
  edict(100, 8, 1).free = true;
  assertEquals(fill(), 0);
});

it("shows what the player's fat PVS has in mode 2", () => {
  edict(100, 8, 1);
  edict(100, 8, 2);
  edict(100, 8, 2).numLeafs = 0;
  assertEquals([fill(), asked], [36, []], "all in mode 1");
  r_showbboxes.value = -2;
  assertEquals(fill(), 24, "the one in leaf 1 and the one in none");
  assertEquals(asked, [[10, 0, 22]], "from the player's eye");
  assertEquals(lines.color[0], 0x7fffffff, "white");
});

it("grows the list, keeping what it holds", () => {
  for (let i = 0; i < 300; i++) edict(100 + i, 8, 1);
  assertEquals(fill(), 3600);
  assertEquals(reserved.length, 2);
  assertEquals(lines.position[0], 108, "the first box");
  assertEquals(lines.position[299 * 72], 407, "the last");
});

it("is empty with the cvar off, no server, more players or in WebXR", () => {
  edict(100, 8, 1);
  r_showbboxes.value = 0;
  assertEquals(fill(), 0);
  r_showbboxes.value = 1;
  assertEquals(fill(null), 0);
  active = false;
  assertEquals(fill(), 0);
  active = true;
  r_drawentities.value = 0;
  assertEquals(fill(), 0);
  r_drawentities.value = 1;
  maxclients = 2;
  assertEquals(fill(), 0);
  maxclients = 1;
  vidXRInstall({ ...vidXRDefaults, isXRActive: () => true });
  assertEquals(fill(), 0);
  vidXRInstall(vidXRDefaults);
  assertEquals(fill(), 12);
});

it("gives r_showtris's mode, off with more players and in WebXR", () => {
  const mode = () => {
    fill(null);
    return view.showTris;
  };
  r_showtris.value = 2;
  assertEquals(mode(), 2);
  maxclients = 2;
  assertEquals(mode(), 0);
  maxclients = 1;
  vidXRInstall({ ...vidXRDefaults, isXRActive: () => true });
  assertEquals(mode(), 0);
});
