// The skeleton helpers of skeleton.ts a program's skeletons rest on: which
// pose an explicit frame is, the matrices an animation gives each bone, and
// how bones in a program's hands become the skin matrices the renderer draws.

import { assertEqual, assertExists, assertNear } from "../../support/assert.ts";
import { aliasOf, skelOf } from "../../support/model_parts.ts";
import { iqmDefaultModel, writeIqm } from "../../support/iqm_writer.ts";
import { modLoadIQMModel } from "../../../src/sim/model/iqm.ts";
import { Model } from "../../../src/sim/model/types.ts";
import type { AliasHdr } from "../../../src/sim/model/types_alias.ts";
import {
  skelBoneRelations,
  skelBonesToSkin,
  skelExplicitPose,
  SkelFrameState,
  skelInverseBind,
} from "../../../src/sim/model/skeleton.ts";

function load(m = iqmDefaultModel()): AliasHdr {
  const mod = new Model();
  mod.name = "progs/skel.iqm";
  mod.needload = true;
  const bytes = writeIqm(m);
  modLoadIQMModel(
    mod,
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  );
  return aliasOf(mod.cache.data);
}

Deno.test("an explicit frame's pose follows the animation's time, a held one clamps", () => {
  const hdr = load(); // "walk": poses 0 and 1, 0.2 s each, looping
  assertEqual(skelExplicitPose(hdr, 0, 0), 0, "the start");
  assertEqual(skelExplicitPose(hdr, 0, 0.25), 1, "the next pose");
  assertEqual(skelExplicitPose(hdr, 0, 0.45), 0, "round again");
  assertEqual(skelExplicitPose(hdr, 0, 4.1), 0, "far round");
  assertEqual(skelExplicitPose(hdr, 0, -0.25), 1, "before it, as a count");
  assertEqual(skelExplicitPose(hdr, 9, 0.25), 1, "an unknown frame plays 0");
  assertEqual(skelExplicitPose(hdr, -1, 0.25), 1, "so does a negative one");
  assertEqual(skelExplicitPose(hdr, 0, NaN), 0, "a time that is no number");

  const once = iqmDefaultModel();
  once.anims[0].flags = 0;
  const held = load(once);
  assertEqual(skelExplicitPose(held, 0, 0.25), 1, "in it");
  assertEqual(skelExplicitPose(held, 0, 40), 1, "holds its last pose");
  assertEqual(skelExplicitPose(held, 0, -3), 0, "and its first before it");
});

Deno.test("the relative matrices of an animation are blended per frame group, the base group first", () => {
  const model = load();
  const skel = skelOf(model);
  const fs = new SkelFrameState();
  const out = new Float32Array(2 * 12).fill(-1);

  // the whole model from pose 0
  skelBoneRelations(skel, model, fs, 0, 2, out);
  assertNear(out[3], 0, 1e-6, "root x");
  assertNear(out[12 + 11], 10, 1e-6, "head z");

  // 0.2 s in is the second pose; halfway to it between frames is a half
  fs.reg.time1 = 0.2;
  skelBoneRelations(skel, model, fs, 0, 2, out);
  assertNear(out[3], 5, 1e-6, "root x, pose 1");
  fs.reg.time1 = 0;
  fs.reg.time2 = 0.2;
  fs.reg.lerp = 0.5;
  skelBoneRelations(skel, model, fs, 0, 2, out);
  assertNear(out[3], 2.5, 1e-6, "root x, halfway");

  // the bones before the base bone follow the base group
  fs.reg.lerp = 0;
  fs.endbone = 1;
  fs.base.time1 = 0.2;
  skelBoneRelations(skel, model, fs, 0, 2, out);
  assertNear(out[3], 5, 1e-6, "root from the base group");
  fs.endbone = 0;
  skelBoneRelations(skel, model, fs, 0, 2, out);
  assertNear(out[3], 0, 1e-6, "root from the other");

  // only the range asked for is written
  out.fill(-1);
  skelBoneRelations(skel, model, fs, 1, 2, out);
  assertEqual(out[0], -1, "the root is as it was");
  assertNear(out[12 + 11], 10, 1e-6, "the head is not");
  // a model with no relative poses gives none
  const { relposes: _, ...unposed } = skel;
  assertEqual(
    skelBoneRelations(unposed, model, fs, 0, 2, out),
    false,
    "no poses",
  );
});

Deno.test("relative bones are posed under their parents and drawn from the bind pose, absolute ones as they are", () => {
  const skel = skelOf(load());
  const out = new Float32Array(24);

  // the bind pose is no movement
  assertExists(skel.relposes);
  const bind = new Float32Array(skel.relposes.subarray(0, 24));
  skelBonesToSkin(skel, bind, 2, false, out);
  for (let j = 0; j < 2; j++) {
    for (let k = 0; k < 12; k++) {
      const identity = k === 0 || k === 5 || k === 10 ? 1 : 0;
      assertNear(out[j * 12 + k], identity, 1e-6, "bind " + j + "," + k);
    }
  }

  // the root turned a quarter about z and moved 1 on x; the head 10 on x and
  // 10 up from it: it is at (1, 10, 10), where the root's turn puts the 10
  const turn = [0, -1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0];
  const bones = new Float32Array([
    ...turn,
    1,
    0,
    0,
    10,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    10,
  ]);
  skelBonesToSkin(skel, bones, 2, false, out);
  assertNear(out[1], -1, 1e-6, "the root's turn");
  assertNear(out[3], 1, 1e-6, "root x");
  assertNear(out[12 + 1], -1, 1e-6, "the head turns with it");
  assertNear(out[12 + 3], 1, 1e-6, "head x");
  assertNear(out[12 + 7], 10, 1e-6, "head y");
  assertNear(out[12 + 11], 0, 1e-6, "head z: the bind pose's 10 taken off");

  // the same pose given whole: the head's turn is its own
  const absolute = new Float32Array([
    ...turn,
    ...[1, 0, 0, 1, 0, 1, 0, 10, 0, 0, 1, 10],
  ]);
  skelBonesToSkin(skel, absolute, 2, true, out);
  assertNear(out[12 + 1], 0, 1e-6, "the head is not turned");
  assertNear(out[12 + 3], 1, 1e-6, "head x");
  assertNear(out[12 + 7], 10, 1e-6, "head y");
  assertNear(out[12 + 11], 0, 1e-6, "head z");

  // a skeleton of fewer bones leaves the rest at the bind pose
  out.fill(7);
  skelBonesToSkin(skel, bones, 1, false, out);
  assertNear(out[3], 1, 1e-6, "the root is posed");
  assertEqual(out[12], 1, "the head's identity");
  assertEqual(out[12 + 3], 0, "no offset");
  assertEqual(out[12 + 11], 0, "no lift");
});

Deno.test("a model's inverse bind is each bone's bind pose undone, and kept", () => {
  const skel = skelOf(load());
  const inverse = skelInverseBind(skel);
  assertNear(inverse[12 + 11], -10, 1e-6, "the head's 10 up, undone");
  assertEqual(skelInverseBind(skel), inverse, "the same one again");
});
