// A program's skeleton objects (skeleton_object.ts): the pool, building bones
// from an animation, and the pose an entity is given.

import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import { required } from "../../support/required.ts";
import { writeIqm } from "../../support/iqm_writer.ts";
import { modLoadIQMModel } from "../../../src/sim/model/iqm.ts";
import { Model } from "../../../src/sim/model/types.ts";
import { SkelFrameState } from "../../../src/sim/model/skeleton.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import {
  csqcSkelClear,
  csqcSkelEntityPose,
  MAX_SKEL_OBJECTS,
  SKEL_ABSOLUTE,
  SKEL_RELATIVE,
  skelObjBuild,
  skelObjCreate,
  skelObjFree,
  skelObjGet,
  skelOfModel,
} from "../../../src/client/csqc/skeleton_object.ts";

function load() {
  const mod = new Model();
  mod.name = "progs/skelobj.iqm";
  mod.needload = true;
  const bytes = writeIqm();
  modLoadIQMModel(
    mod,
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  );
  return mod;
}

function withPool(fn: () => void) {
  csqcSkelClear();
  try {
    fn();
  } finally {
    csqcSkelClear();
  }
}

Deno.test("skeleton objects: a handle is a slot and one, a freed one is gone", () =>
  withPool(() => {
    const a = required(skelObjCreate(2));
    const b = required(skelObjCreate(2));
    assertEqual(a.handle, 1, "slot 0 is 1: 0 is none");
    assertEqual(b.handle, 2);
    assert(skelObjGet(1) === a && skelObjGet(2) === b, "found by handle");
    assertEqual(skelObjGet(0), null, "0 is none");
    assertEqual(skelObjGet(3), null, "never made");
    assertEqual(skelObjGet(MAX_SKEL_OBJECTS + 1), null, "past the pool");
    assertEqual(skelObjGet(-1), null, "negative");
    assertEqual(skelObjGet(NaN), null, "not a number");
    assertEqual(a.type, SKEL_RELATIVE, "relative until made otherwise");
    assertEqual(a.bones.length >= 24, true, "room for its bones");

    a.bones.fill(3);
    skelObjFree(a);
    assertEqual(skelObjGet(1), null, "freed");
    const c = required(skelObjCreate(2));
    assert(c === a, "the freed one, with as many bones, is used again");
    assertEqual(c.bones[0], 0, "its bones are zeroed");

    // a bigger skeleton grows the slot's storage; the count is bounded
    skelObjFree(c);
    const big = required(skelObjCreate(5));
    assertEqual(big.bones.length >= 60, true, "grown");
    assertEqual(skelObjCreate(0), null, "no bones");
    assertEqual(skelObjCreate(100000), null, "too many");
    assertEqual(skelObjCreate(NaN), null, "not a number");
  }));

Deno.test("skeleton objects: the pool fills and says so", () =>
  withPool(() => {
    for (let i = 0; i < MAX_SKEL_OBJECTS; i++) {
      assert(skelObjCreate(1) !== null, "slot " + i);
    }
    assertEqual(skelObjCreate(1), null, "full");
    skelObjFree(required(skelObjGet(7)));
    assertEqual(skelObjCreate(1)?.handle, 7, "the one freed");
    csqcSkelClear();
    assertEqual(skelObjGet(1), null, "cleared at a program's end");
  }));

Deno.test("an object is built from the animation by what it keeps, what it takes and the bones it covers", () =>
  withPool(() => {
    const model = load();
    const fs = new SkelFrameState();
    fs.reg.time1 = 0.2; // pose 1: the root 5 along
    const obj = required(skelObjCreate(2));
    const x = () => obj.bones[3];

    assert(skelObjBuild(obj, model, fs, 0, 1, 0, 2), "replaced");
    assertNear(x(), 5, 1e-6, "from the animation");
    assertNear(obj.bones[12 + 11], 10, 1e-6, "the head's lift");

    assert(skelObjBuild(obj, model, fs, 0.5, 0.5, 0, 2), "blended");
    assertNear(x(), 5, 1e-6, "half of 5 and half of 5");
    fs.reg.time1 = 0;
    assert(skelObjBuild(obj, model, fs, 0.5, 0.5, 0, 2), "blended again");
    assertNear(x(), 2.5, 1e-6, "half of 5 and half of 0");
    assertNear(obj.bones[12 + 11], 10, 1e-6, "the head's half and half");

    assert(skelObjBuild(obj, model, fs, 1, 1, 0, 2), "added to what is there");
    assertNear(x(), 2.5, 1e-6, "all of both: 2.5 and 0");
    assertNear(obj.bones[12 + 11], 20, 1e-6, "the head twice");

    // a range: the head only, the root as it was
    fs.reg.time1 = 0.2;
    assert(skelObjBuild(obj, model, fs, 0, 1, 1, 2), "the head only");
    assertNear(x(), 2.5, 1e-6, "root untouched");
    assertNear(obj.bones[12 + 11], 10, 1e-6, "head replaced");

    // nothing kept, nothing taken: the bones are zero
    assert(skelObjBuild(obj, model, fs, 0, 0, 0, 2), "zeroed");
    assertEqual(obj.bones.slice(0, 24).every((v) => v === 0), true, "zero");

    // a last bone of nothing, or past the end, is the end; a first before 0
    // is 0
    assert(skelObjBuild(obj, model, fs, 0, 1, -5, -1), "defaults");
    assertNear(x(), 5, 1e-6, "all of it");
  }));

Deno.test("an absolute skeleton is rebuilt whole or not at all", () =>
  withPool(() => {
    const model = load();
    const fs = new SkelFrameState();
    const obj = required(skelObjCreate(2));
    obj.type = SKEL_ABSOLUTE;
    obj.bones.fill(9);
    assertEqual(skelObjBuild(obj, model, fs, 0, 1, 0, 1), false, "a part");
    assertEqual(skelObjBuild(obj, model, fs, 0.5, 0.5, 0, 2), false, "a blend");
    assertEqual(obj.bones[0], 9, "nothing changed");
    assertEqual(obj.type, SKEL_ABSOLUTE);
    assert(skelObjBuild(obj, model, fs, 0, 1, 0, 2), "the whole of it");
    assertEqual(obj.type, SKEL_RELATIVE, "it is relative bones again");
    assertNear(obj.bones[12 + 11], 10, 1e-6);
  }));

Deno.test("an object keeps its extra bones when its model has fewer, and its own model's bones are used", () =>
  withPool(() => {
    const model = load();
    const fs = new SkelFrameState();
    const obj = required(skelObjCreate(3)); // a skeleton from a bigger model
    obj.bones.fill(4);
    assert(skelObjBuild(obj, model, fs, 0.5, 0.5, 0, 3), "built");
    assertNear(obj.bones[24 + 3], 2, 1e-6, "the third is half of what it was");
    assertNear(obj.bones[11 + 12], 7, 1e-6, "the second is half and half");
    assertEqual(skelOfModel(null), null, "no model, no skeleton");
    const plain = new Model();
    assertEqual(skelOfModel(plain), null, "a model without bones");
  }));

Deno.test("an entity is given its skeleton's pose as skin matrices, or the base frame's, or none", () =>
  withPool(() => {
    const model = load();
    const fs = new SkelFrameState();
    const e = new Entity();

    // nothing set: drawn as the model's frames are
    csqcSkelEntityPose(e, model, 0, fs);
    assertEqual(e.skelBones, null, "none");

    // a skeleton: the root moved 5, which the head's skin is too
    const obj = required(skelObjCreate(2));
    fs.reg.time1 = 0.2;
    skelObjBuild(obj, model, fs, 0, 1, 0, 2);
    csqcSkelEntityPose(e, model, obj.handle, fs);
    const skin = () => required(e.skelBones);
    const first = skin();
    assertEqual(first.length, 24, "a matrix a joint");
    assertNear(skin()[3], 5, 1e-6, "root skin x");
    assertNear(skin()[12 + 3], 5, 1e-6, "head skin x");
    assertNear(skin()[12 + 11], 0, 1e-6, "head skin z");
    csqcSkelEntityPose(e, model, obj.handle, fs);
    assert(e.skelBones === first, "the same array again");

    // the skeleton is copied: the program changing it later changes nothing
    obj.bones[3] = 50;
    assertNear(skin()[3], 5, 1e-6, "as it was added");

    // a handle that is gone is no skeleton
    skelObjFree(obj);
    csqcSkelEntityPose(e, model, obj.handle, fs);
    assertEqual(e.skelBones, null, "freed");

    // a base bone: the animation, the bones before it from the base frame
    fs.endbone = 1;
    fs.base.time1 = 0.2;
    fs.reg.time1 = 0;
    csqcSkelEntityPose(e, model, 0, fs);
    assertNear(skin()[3], 5, 1e-6, "root from the base frame");
    assertNear(skin()[12 + 3], 5, 1e-6, "the head follows it");

    // a model with no bones takes none
    csqcSkelEntityPose(e, new Model(), 1, fs);
    assertEqual(e.skelBones, null, "no skeleton in the model");
  }));
