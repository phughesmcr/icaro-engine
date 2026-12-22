// clAttachEntities: an attached entity goes where its parent puts it.

import { assertEquals } from "@std/assert";
import { Entity } from "../../src/sim/entity_types.ts";
import { mod_alias, mod_brush } from "../../src/sim/model/types.ts";
import {
  EFLAGS_EXTERIORMODEL,
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETMOVE,
} from "../../src/sim/limits.ts";
import {
  cl,
  clEnsureEntities,
  clEntities,
  clVisedicts,
} from "../../src/client/session.ts";
import { clState } from "../../src/client/client_state.ts";
import { clAttachEntities } from "../../src/client/attach.ts";

const BRUSH = { type: mod_brush } as never;
const ALIAS = { type: mod_alias } as never;

function near(a: number, b: number, why: string): void {
  if (Math.abs(a - b) > 1e-3) {
    throw new Error(`${why}: expected ${b}, got ${a}`);
  }
}

// entities 1 to 6 with a model each, none attached
function setup(): Entity[] {
  clEnsureEntities(16);
  cl.numEntities = 8;
  cl.viewentity = 1;
  for (let i = 0; i < 8; i++) {
    const ent = clEntities[i];
    ent.model = i === 0 ? null : BRUSH;
    ent.tagEntity = 0;
    ent.tagIndex = 0;
    ent.eflags = 0;
    ent.origin.fill(0);
    ent.angles.fill(0);
  }
  clVisedicts.fill(null);
  clState.clNumvisedicts = 0;
  return clEntities;
}

function show(...nums: number[]): void {
  nums.forEach((n, i) => clVisedicts[i] = clEntities[n]);
  clState.clNumvisedicts = nums.length;
}

const visible = (): number[] =>
  clVisedicts.slice(0, clState.clNumvisedicts).map((e) =>
    clEntities.indexOf(e!)
  );

const lights: number[] = [];
const placed = (_e: Entity, n: number): void => {
  lights.push(n);
};

Deno.test("an attached entity is offset in its parent's axes and turns with it", () => {
  const e = setup();
  e[2].origin.set([100, 0, 0]);
  e[2].angles.set([0, 90, 0]);
  e[3].origin.set([10, 0, 0]);
  e[3].angles.set([0, 10, 0]);
  e[3].tagEntity = 2;
  show(2, 3);
  lights.length = 0;
  clAttachEntities(false, placed);
  // the parent faces +y: the forward offset goes along it
  near(e[3].origin[0], 100, "x");
  near(e[3].origin[1], 10, "y");
  near(e[3].angles[1], 100, "yaw");
  assertEquals(lights, [3], "the lights of an attached entity follow it");
  assertEquals(e[3].eflags, 0);
  near(e[2].origin[0], 100, "the parent doesn't move");
});

Deno.test("a pitched parent tilts the child's offset, and alias pitch is the other way round", () => {
  const e = setup();
  e[2].angles.set([-90, 0, 0]); // facing up in a brush's convention
  e[3].origin.set([10, 0, 0]);
  e[3].tagEntity = 2;
  show(2, 3);
  clAttachEntities(false, placed);
  near(e[3].origin[2], 10, "up");
  const f = setup();
  f[2].model = ALIAS;
  f[2].angles.set([90, 0, 0]); // an alias model's pitch is inverted
  f[3].origin.set([10, 0, 0]);
  f[3].tagEntity = 2;
  show(2, 3);
  clAttachEntities(false, placed);
  near(f[3].origin[2], 10, "up, for an alias parent");
});

Deno.test("a chain follows each parent's own place, whichever is drawn first", () => {
  for (const order of [[2, 3, 4], [4, 3, 2]]) {
    const e = setup();
    e[2].origin.set([100, 0, 0]);
    e[3].origin.set([10, 0, 0]);
    e[3].tagEntity = 2;
    e[4].origin.set([1, 0, 0]);
    e[4].tagEntity = 3;
    show(...order);
    clAttachEntities(false, placed);
    near(e[3].origin[0], 110, "the child");
    near(e[4].origin[0], 111, "the grandchild, order " + order);
  }
});

Deno.test("an entity whose parent isn't there is not drawn, and the rest keep their order", () => {
  const e = setup();
  e[3].tagEntity = 2;
  e[2].model = null; // not in the snapshot, or without a model
  e[5].tagEntity = 4;
  e[6].tagEntity = 200; // past the entities
  show(2, 3, 4, 5, 6, 7);
  clAttachEntities(false, placed);
  assertEquals(visible(), [2, 4, 5, 7], "3 and 6 are gone");
  assertEquals(clVisedicts[4], null, "the gap is closed");
});

Deno.test("a loop of attachments, and a chain that is too long, are not drawn", () => {
  const e = setup();
  e[2].tagEntity = 3;
  e[3].tagEntity = 2;
  e[4].tagEntity = 4;
  show(2, 3, 4);
  clAttachEntities(false, placed);
  assertEquals(visible(), []);
  // a chain of eleven
  const f = setup();
  clEnsureEntities(20);
  cl.numEntities = 14;
  for (let i = 2; i <= 12; i++) {
    clEntities[i].model = BRUSH;
    clEntities[i].tagEntity = i + 1;
  }
  clEntities[13].model = BRUSH;
  clEntities[13].tagEntity = 0;
  show(2);
  clAttachEntities(false, placed);
  assertEquals(visible(), [], "twelve steps to the top");
  clEntities[3].tagEntity = 0; // now one step above 2
  show(2);
  clAttachEntities(false, placed);
  assertEquals(visible(), [2]);
  void f;
});

Deno.test("what is attached to the view entity is hidden in the first person only", () => {
  const e = setup();
  e[3].tagEntity = 1;
  e[4].tagEntity = 3; // a chain to it
  e[5].tagEntity = 2;
  show(3, 4, 5);
  clAttachEntities(false, placed);
  assertEquals(e[3].eflags, EFLAGS_EXTERIORMODEL);
  assertEquals(e[4].eflags, EFLAGS_EXTERIORMODEL, "through a chain");
  assertEquals(e[5].eflags, 0, "another parent");
  clAttachEntities(true, placed);
  assertEquals(e[3].eflags, 0, "drawn with the player in the chase camera");
  assertEquals(e[4].eflags, 0);
});

Deno.test("with nothing attached the pass changes nothing", () => {
  const e = setup();
  e[2].origin.set([1, 2, 3]);
  show(2, 3);
  lights.length = 0;
  clAttachEntities(false, placed);
  assertEquals(visible(), [2, 3]);
  assertEquals([...e[2].origin], [1, 2, 3]);
  assertEquals(lights, []);
});

Deno.test("a parent above cl.numEntities, spawned at run time, still carries its child", () => {
  const e = setup();
  cl.numEntities = 4; // packet entities don't raise it
  e[10].model = BRUSH;
  e[10].origin.set([100, 0, 0]);
  e[3].origin.set([0, 0, 40]);
  e[3].tagEntity = 10;
  show(10, 3);
  clAttachEntities(false, placed);
  assertEquals(visible(), [10, 3]);
  near(e[3].origin[0], 100, "x");
  near(e[3].origin[2], 40, "z");
});

Deno.test("a child slides with a stepping parent (r_lerpmove)", () => {
  const e = setup();
  e[2].lerpflags = LERP_MOVESTEP | LERP_FINISH;
  e[2].lerpfinish = 7.5;
  e[3].tagEntity = 2;
  e[4].tagEntity = 3; // a chain: the top parent's slide
  e[5].tagEntity = 6; // a parent that doesn't step
  e[4].lerpflags = LERP_MOVESTEP;
  e[5].lerpflags = LERP_MOVESTEP;
  show(2, 3, 4, 5, 6);
  clAttachEntities(false, placed);
  assertEquals(e[3].lerpflags & LERP_MOVESTEP, LERP_MOVESTEP);
  assertEquals(e[3].slideInherit, true);
  assertEquals(e[3].slideFinish, 7.5);
  assertEquals(e[3].lerpfinish, 0, "its own animation timing is left alone");
  assertEquals(e[3].lerpflags & LERP_FINISH, 0);
  assertEquals(e[4].lerpflags & LERP_MOVESTEP, LERP_MOVESTEP, "the chain");
  assertEquals(e[5].lerpflags & LERP_MOVESTEP, 0, "a parent that doesn't step");
});

Deno.test("a teleport of the parent resets the child's slide, and its own animation timing is kept", () => {
  const e = setup();
  e[2].lerpflags = LERP_MOVESTEP | LERP_RESETMOVE;
  e[3].tagEntity = 2;
  e[3].lerpflags = LERP_FINISH;
  e[3].lerpfinish = 3;
  show(2, 3);
  clAttachEntities(false, placed);
  assertEquals(e[3].lerpflags & LERP_RESETMOVE, LERP_RESETMOVE);
  assertEquals(e[3].lerpflags & LERP_FINISH, LERP_FINISH);
  assertEquals(e[3].lerpfinish, 3);
  assertEquals(e[3].slideFinish, 0, "the parent has no LERP_FINISH");
});

Deno.test("a reset of any parent in the chain resets the child's slide", () => {
  const e = setup();
  e[2].lerpflags = LERP_MOVESTEP; // the top parent steps and did not teleport
  e[3].tagEntity = 2;
  e[3].lerpflags = LERP_RESETMOVE; // the middle one was just attached
  e[4].tagEntity = 3;
  e[5].tagEntity = 4;
  show(2, 3, 4, 5);
  clAttachEntities(false, placed);
  assertEquals(e[4].lerpflags & LERP_RESETMOVE, LERP_RESETMOVE, "its parent");
  assertEquals(
    e[5].lerpflags & LERP_RESETMOVE,
    LERP_RESETMOVE,
    "its grandparent",
  );
  assertEquals(e[2].lerpflags & LERP_RESETMOVE, 0, "the top is left alone");
});

Deno.test("the callback drops an entity its effect replaces", () => {
  const e = setup();
  e[3].tagEntity = 2;
  show(2, 3);
  clAttachEntities(false, (_e, n) => n !== 3);
  assertEquals(visible(), [2]);
});
