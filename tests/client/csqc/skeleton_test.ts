// A program's skeletons and model events (skeleton.ts): the skel_*
// builtins, the three event builtins, and an entity drawn from a skeleton or
// with a base frame. The program is built by synthetic_progs.ts with fields for
// the entity, and the builtins are called through the client VM's table, as
// the interpreter does; the model is an invented IQM in the model table.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import { iqmDefaultModel, writeIqm } from "../../support/iqm_writer.ts";
import {
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import { csqcAddEntities } from "../../../src/client/csqc/entities.ts";
import {
  csqcViewAddEntities,
  csqcViewBeginFrame,
  csqcViewEndFrame,
} from "../../../src/client/csqc/view.ts";
import { cl, cls, clVisedicts } from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { modLoadIQMModel } from "../../../src/sim/model/iqm.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import { Model } from "../../../src/sim/model/types.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import {
  ev_float,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_RETURN,
  OP_ADD_F,
  OP_DONE,
  OP_STORE_F,
} from "../../../src/vm/opcodes.ts";
import {
  prAppendString,
  prGetString,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../../../src/vm/progs.ts";
import {
  clQcvm,
  prGlobalStruct,
  prSwitchQCVM,
} from "../../../src/vm/progs_state.ts";

await TD_WithBasePak((pak) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

// builtin numbers, as the program binds them
const N = {
  setmodelindex: 333,
  spawn: 14,
  skel_create: 263,
  skel_build: 264,
  skel_get_numbones: 265,
  skel_get_bonename: 266,
  skel_get_boneparent: 267,
  skel_find_bone: 268,
  skel_get_bonerel: 269,
  skel_get_boneabs: 270,
  skel_set_bone: 271,
  skel_premul_bone: 272,
  skel_premul_bones: 273,
  skel_copybones: 274,
  skel_delete: 275,
};

// the program's own fields, past the stock entvars
const F = {
  drawmask: 110,
  skeletonindex: 111,
  basebone: 112,
  baseframe: 113,
  baseframe1time: 114,
  frame1time: 115,
};

// where the invented model sits in the server's model table
const SLOT = 3000;

/** The model: "walk" of two 0.2 s poses with two events, and one that holds */
function model() {
  const m = iqmDefaultModel();
  m.events = [
    { anim: 0, t: 0.3, code: 7, data: "late" },
    { anim: 0, t: 0.1, code: 5, data: "early" },
  ];
  const mod = new Model();
  mod.name = "progs/__skeleton.iqm";
  mod.needload = true;
  const bytes = writeIqm(m);
  modLoadIQMModel(
    mod,
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  );
  return mod;
}

/** Loads a program with the fields of F and a function that counts events */
function load() {
  const w = new ProgsWriter();
  const count = w.global("n_events", 2, 1);
  const lastTime = w.global("last_time", 2, 1);
  const lastCode = w.global("last_code", 2, 1);
  const lastData = w.global("last_data", 2, 1);
  const one = w.float(1);
  for (const name of Object.keys(F)) w.field(name, ev_float, F[name]);
  for (
    const name of [
      "skel_postmul_bone",
      "getmodeleventidx",
      "getnextmodelevent",
      "processmodelevents",
    ]
  ) w.builtin(name, 0);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  const onevent = w.function("onevent", {}, () => [
    [OP_STORE_F, OFS_PARM0, lastTime],
    [OP_STORE_F, OFS_PARM1, lastCode],
    [OP_STORE_F, OFS_PARM2, lastData],
    [OP_ADD_F, count, one, count],
    [OP_DONE],
  ]);
  const data = w.build({ crc: PROGHEADER_CRC });
  const saved = [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback];
  const protocol = cl.protocol;
  // a demo's program is full
  cls.demoplayback = true;
  cl.protocol = PROTOCOL_VERSION;
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
  } finally {
    [clIcaro.csprogsHash, clIcaro.csprogsSize, cls.demoplayback] = saved;
    cl.protocol = protocol;
  }
  return {
    onevent: onevent.number,
    events: () => clQcvm.prGlobalsFloat[count],
    lastTime: () => clQcvm.prGlobalsFloat[lastTime],
    lastCode: () => inVM(() => prGlobalInt(lastCode)),
    lastData: () => inVM(() => prGetString(prGlobalInt(lastData))),
  };
}

function inVM(fn) {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * Calls builtin num with parms: a number (float), { i } (int or edict), { v }
 * (vector) or { s } (string). Returns the return value read as a float, an
 * int, a string and a vector.
 */
function bi(num, ...parms) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("i" in p) prSetGlobalInt(ofs, p.i);
      else if ("v" in p) prGlobalVector(ofs).set(p.v);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    clQcvm.prBuiltins[num]();
    return {
      f: prGlobalFloat(OFS_RETURN),
      i: prGlobalInt(OFS_RETURN),
      s: prGetString(prGlobalInt(OFS_RETURN)),
      v: Array.from(prGlobalVector(OFS_RETURN)),
    };
  });
}

/** The number a by-name builtin (`= #0`) was bound to */
function byName(name) {
  const f = inVM(() =>
    clQcvm.prFunctions.find((f) => prGetString(f.sName) === name)
  );
  assert(f !== undefined && f.firstStatement < 0, name + " is bound");
  return -f.firstStatement;
}

const edict = (n) => clQcvm.edictTable.edicts[n];
const spawn = () => edict(bi(N.spawn).i);
const ref = (ed) => ({ i: ed.index });

function withProgram(fn) {
  const program = load();
  const saved = cl.modelPrecache[SLOT];
  cl.modelPrecache[SLOT] = model();
  try {
    return fn(program);
  } finally {
    cl.modelPrecache[SLOT] = saved ?? null;
    clShutdownCSProgs();
  }
}

/** The vectors of the axes a call returned: forward, right, up */
const axes = () =>
  inVM(() => {
    const g = prGlobalStruct();
    return [g.v_forward, g.v_right, g.v_up].map((v) =>
      Array.from(v, (x) => x + 0)
    );
  });

function assertVec(got, want, label) {
  for (let k = 0; k < 3; k++) assertNear(got[k], want[k], 1e-5, label + k);
}

// a skeleton of the model, built from the animation at pose 1
function posed(entity) {
  entity._floatView[F.frame1time] = 0.2;
  const skel = bi(N.skel_build, 0, ref(entity), SLOT, 0, 0, 0).f;
  assert(skel > 0, "built");
  return skel;
}

Deno.test("skel_create and the bone queries: a skeleton of a model's bones, named and parented", () =>
  withProgram(() => {
    const skel = bi(N.skel_create, SLOT).f;
    assertEqual(skel, 1, "the first handle");
    assertEqual(bi(N.skel_get_numbones, skel).f, 2);
    assertEqual(bi(N.skel_get_bonename, skel, 1).s, "root");
    assertEqual(bi(N.skel_get_bonename, skel, 2).s, "head");
    assertEqual(bi(N.skel_get_bonename, skel, 0).i, 0, "0 is no bone");
    assertEqual(bi(N.skel_get_bonename, skel, 3).i, 0, "past the end");
    assertEqual(bi(N.skel_get_boneparent, skel, 1).f, 0, "the root has none");
    assertEqual(bi(N.skel_get_boneparent, skel, 2).f, 1, "the head's is 1");
    assertEqual(bi(N.skel_get_boneparent, skel, 9).f, 0);
    assertEqual(bi(N.skel_find_bone, skel, { s: "head" }).f, 2);
    assertEqual(bi(N.skel_find_bone, skel, { s: "HEAD" }).f, 2, "any case");
    assertEqual(bi(N.skel_find_bone, skel, { s: "tail" }).f, 0, "not there");
    assertEqual(bi(N.skel_get_numbones, 77).f, 0, "a handle never given");

    // a model without bones, or none, gives none
    assertEqual(bi(N.skel_create, 0).f, 0, "no model");
    assertEqual(bi(N.skel_create, 99999).f, 0, "not a model");
    const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
    assertEqual(bi(N.skel_create, i).f, 0, "an .mdl has no bones");

    // another, an absolute one
    assertEqual(bi(N.skel_create, SLOT, 1).f, 2, "the next handle");
  }));

Deno.test("skel_build gives bones from the animation of the entity's frame fields", () =>
  withProgram(() => {
    const e = spawn();
    // from nothing, with no skeleton: one is made
    const skel = posed(e);
    assertEqual(bi(N.skel_get_numbones, skel).f, 2, "made, with the model");
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [5, 0, 0], "root origin");
    assertVec(axes()[0], [1, 0, 0], "forward");
    assertVec(axes()[2], [0, 0, 1], "up");
    assertVec(bi(N.skel_get_bonerel, skel, 2).v, [0, 0, 10], "head origin");

    // the animation at its start, half kept: the root is 2.5 along
    e._floatView[F.frame1time] = 0;
    assertEqual(bi(N.skel_build, skel, ref(e), SLOT, 0.5, 0, 0).f, skel);
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [2.5, 0, 0], "root: 5 and 0");
    // a given addition: all of what is there, none of the animation
    bi(N.skel_build, skel, ref(e), SLOT, 1, 0, 0, 0);
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [2.5, 0, 0], "kept");
    // a range, from the head
    e._floatView[F.frame1time] = 0.2;
    bi(N.skel_build, skel, ref(e), SLOT, 0, 2, 0);
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [2.5, 0, 0], "root left");
    // nothing kept or added zeroes them
    bi(N.skel_build, skel, ref(e), SLOT, 0, 0, 0, 0);
    assertVec(bi(N.skel_get_bonerel, skel, 2).v, [0, 0, 0], "zeroed");

    // not a model with bones, not a skeleton of a build's own
    assertEqual(bi(N.skel_build, skel, ref(e), 0, 0, 0, 0).f, 0, "no model");
    assertEqual(bi(N.skel_build, 40, ref(e), SLOT, 0, 0, 0).f, 0, "no skel");
    // an absolute skeleton is rebuilt whole only
    const abs = bi(N.skel_create, SLOT, 1).f;
    assertEqual(bi(N.skel_build, abs, ref(e), SLOT, 0, 1, 1).f, 0, "a part");
    assertEqual(bi(N.skel_build, abs, ref(e), SLOT, 0, 0, 0).f, abs, "whole");
  }));

Deno.test("skel_get_boneabs puts each bone under its parents, and an absolute skeleton gives them as they are", () =>
  withProgram(() => {
    const e = spawn();
    const skel = posed(e);
    assertVec(bi(N.skel_get_boneabs, skel, 1).v, [5, 0, 0], "root");
    assertVec(bi(N.skel_get_boneabs, skel, 2).v, [5, 0, 10], "head");
    assertVec(bi(N.skel_get_boneabs, skel, 0).v, [0, 0, 0], "no bone");
    assertVec(axes()[0], [1, 0, 0], "no bone is the identity");

    // the bones copied to an absolute skeleton are made absolute, and what
    // each is to its parent is got back
    const abs = bi(N.skel_create, SLOT, 1).f;
    bi(N.skel_copybones, abs, skel, 0, 0);
    assertVec(bi(N.skel_get_boneabs, abs, 2).v, [5, 0, 10], "abs head");
    assertVec(bi(N.skel_get_bonerel, abs, 2).v, [0, 0, 10], "rel to parent");
    assertVec(bi(N.skel_get_bonerel, abs, 1).v, [5, 0, 0], "a root's own");
    // and back is not done
    bi(N.skel_set_bone, skel, 1, { v: [9, 9, 9] });
    bi(N.skel_copybones, skel, abs, 0, 0);
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [9, 9, 9], "not copied");
  }));

Deno.test("skel_set_bone, premul and postmul: the matrix is the origin and axes, v_right reversed", () =>
  withProgram(() => {
    const skel = bi(N.skel_create, SLOT).f;
    // an origin only: the axes are v_forward and its kin
    inVM(() => {
      const g = prGlobalStruct();
      g.v_forward.set([1, 0, 0]);
      g.v_right.set([0, -1, 0]);
      g.v_up.set([0, 0, 1]);
    });
    bi(N.skel_set_bone, skel, 1, { v: [1, 0, 0] });
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [1, 0, 0], "origin");
    assertVec(axes()[1], [0, -1, 0], "right");

    // given axes come back as given
    bi(
      N.skel_set_bone,
      skel,
      2,
      { v: [4, 5, 6] },
      { v: [0, 1, 0] },
      { v: [1, 0, 0] },
      { v: [0, 0, 1] },
    );
    assertVec(bi(N.skel_get_bonerel, skel, 2).v, [4, 5, 6], "origin");
    assertVec(axes()[0], [0, 1, 0], "forward");
    assertVec(axes()[1], [1, 0, 0], "right");
    assertVec(axes()[2], [0, 0, 1], "up");
    // a bone that is not there is left
    bi(N.skel_set_bone, skel, 3, { v: [7, 7, 7] });
    bi(N.skel_set_bone, skel, 0, { v: [7, 7, 7] });
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [1, 0, 0], "bone 1 as set");

    // a quarter turn about z at the origin: before the bone, it turns the
    // bone's offset; after, it turns the bone only
    const turn = [{ v: [0, 0, 0] }, { v: [0, 1, 0] }, { v: [1, 0, 0] }, {
      v: [0, 0, 1],
    }];
    bi(N.skel_premul_bone, skel, 1, ...turn);
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [0, 1, 0], "premul: swung");
    bi(N.skel_set_bone, skel, 1, { v: [1, 0, 0] }); // the identity again
    inVM(() => {
      const g = prGlobalStruct();
      g.v_forward.set([1, 0, 0]);
      g.v_right.set([0, -1, 0]);
      g.v_up.set([0, 0, 1]);
    });
    bi(N.skel_set_bone, skel, 1, { v: [1, 0, 0] });
    bi(byName("skel_postmul_bone"), skel, 1, ...turn);
    assertVec(
      bi(N.skel_get_bonerel, skel, 1).v,
      [1, 0, 0],
      "postmul: in place",
    );
    assertVec(axes()[0], [0, 1, 0], "postmul turned it");

    // premul_bones: each of a range, 0 to 0 all of them
    bi(N.skel_set_bone, skel, 1, { v: [1, 0, 0] });
    inVM(() => {
      const g = prGlobalStruct();
      g.v_forward.set([1, 0, 0]);
      g.v_right.set([0, -1, 0]);
      g.v_up.set([0, 0, 1]);
    });
    bi(N.skel_set_bone, skel, 1, { v: [1, 0, 0] });
    bi(N.skel_set_bone, skel, 2, { v: [2, 0, 0] });
    bi(N.skel_premul_bones, skel, 0, 0, { v: [0, 0, 5] });
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [1, 0, 5], "bone 1 lifted");
    assertVec(bi(N.skel_get_bonerel, skel, 2).v, [2, 0, 5], "so is bone 2");
    bi(N.skel_premul_bones, skel, 2, 3, { v: [0, 0, 5] });
    assertVec(bi(N.skel_get_bonerel, skel, 1).v, [1, 0, 5], "not 1");
    assertVec(bi(N.skel_get_bonerel, skel, 2).v, [2, 0, 10], "2 again");
  }));

Deno.test("skel_copybones copies a range between skeletons and skel_delete frees one", () =>
  withProgram(() => {
    const a = bi(N.skel_create, SLOT).f;
    const b = bi(N.skel_create, SLOT).f;
    bi(N.skel_set_bone, a, 1, { v: [1, 2, 3] });
    bi(N.skel_set_bone, a, 2, { v: [4, 5, 6] });
    bi(N.skel_copybones, b, a, 2, 0);
    assertVec(bi(N.skel_get_bonerel, b, 2).v, [4, 5, 6], "bone 2");
    assertVec(bi(N.skel_get_bonerel, b, 1).v, [0, 0, 0], "not bone 1");
    bi(N.skel_copybones, b, a, 0, 0);
    assertVec(bi(N.skel_get_bonerel, b, 1).v, [1, 2, 3], "bone 1 with all");
    bi(N.skel_copybones, a, a, 0, 0); // onto itself: nothing to do
    bi(N.skel_copybones, 0, a, 0, 0); // a skeleton that is not
    bi(N.skel_copybones, a, 50, 0, 0);

    bi(N.skel_delete, a);
    assertEqual(bi(N.skel_get_numbones, a).f, 0, "gone");
    assertVec(bi(N.skel_get_bonerel, a, 1).v, [0, 0, 0], "no origin");
    assertVec(axes()[0], [1, 0, 0], "the identity");
    bi(N.skel_delete, a); // twice, and one never made
    bi(N.skel_delete, 900);
    assertEqual(bi(N.skel_create, SLOT).f, a, "its handle is used again");
  }));

Deno.test("the model events: by index, the next after a time, and a function called for each in a span", () =>
  withProgram((program) => {
    const idx = byName("getmodeleventidx");
    const next = byName("getnextmodelevent");
    const process = byName("processmodelevents");
    const out = () =>
      inVM(() => ({
        time: prGlobalFloat(OFS_PARM3),
        code: prGlobalInt(OFS_PARM4),
        text: prGetString(prGlobalInt(OFS_PARM5)),
      }));

    // by index, in time order: the file gave them the other way
    assertEqual(bi(idx, SLOT, 0, { i: 0 }).f, 1);
    const o = out();
    assertNear(o.time, 0.1, 1e-6, "first time");
    assertEqual(o.code, 5, "first code");
    assertEqual(o.text, "early", "first text");
    assertEqual(bi(idx, SLOT, 0, { i: 1 }).f, 1);
    assertEqual(out().code, 7, "second");
    assertEqual(bi(idx, SLOT, 0, { i: 2 }).f, 0, "no third");
    assertEqual(bi(idx, SLOT, 0, { i: -1 }).f, 0, "not before the first");
    assertEqual(bi(idx, SLOT, 5, { i: 0 }).f, 0, "no such animation");
    assertEqual(bi(idx, 0, 0, { i: 0 }).f, 0, "no model");

    // the next after a time up to another: its time replaces the first
    const nextEvent = (base, target) => {
      const r = bi(next, SLOT, 0, base, target);
      return inVM(() => ({
        found: r.f,
        time: prGlobalFloat(OFS_PARM2),
        code: prGlobalInt(OFS_PARM4),
        text: prGetString(prGlobalInt(OFS_PARM5)),
      }));
    };
    let n = nextEvent(0, 0.2);
    assertEqual(n.found, 1);
    assertNear(n.time, 0.1, 1e-6, "at its time");
    assertEqual(n.code, 5);
    assertEqual(n.text, "early");
    n = nextEvent(0.1, 0.35); // after the one at 0.1, as the program steps
    assertNear(n.time, 0.3, 1e-6);
    assertEqual(n.code, 7);
    n = nextEvent(0.3, 0.45);
    assertEqual(n.found, 0, "none in a gap");
    assertNear(n.time, 0.45, 1e-6, "its time is the target");
    n = nextEvent(0.3, 0.6); // the loop: 0.4 s long, so 0.5 again
    assertEqual(n.found, 1, "round again");
    assertNear(n.time, 0.5, 1e-6);
    assertEqual(n.code, 5);
    n = nextEvent(0.3, 0.3);
    assertEqual(n.found, 0, "an empty span");
    assertEqual(nextEvent(NaN, 1).found, 0, "not a number");
    assertEqual(nextEvent(0, Infinity).found, 0, "no end");
    assertEqual(nextEvent(-3, 0.2).found, 1, "before the start");

    // a function called for each, and the base time moved to the target
    const call = (base, target, fn = program.onevent) => {
      inVM(() => {
        prSetGlobalFloat(OFS_PARM2, base);
      });
      bi(process, SLOT, 0, base, target, { i: fn });
      return inVM(() => prGlobalFloat(OFS_PARM2));
    };
    assertNear(call(0, 0.4), 0.4, 1e-6, "the target");
    assertEqual(program.events(), 2, "both");
    assertEqual(program.lastCode(), 7, "the last");
    assertEqual(program.lastData(), "late");
    assertNear(program.lastTime(), 0.3, 1e-6);
    call(0.4, 0.8);
    assertEqual(program.events(), 4, "another lap");
    call(0.8, 0.8); // the same time: not the same events twice
    assertEqual(program.events(), 4, "an empty span");
    call(0.1, 0.3);
    assertEqual(program.events(), 5, "from, not to: only the first");
    assertEqual(program.lastCode(), 5);
    call(0, 0.4, 0); // no function
    assertEqual(program.events(), 5, "none to call");
    assertNear(call(0, 40, program.onevent), 40, 1e-6, "long spans end");
    assert(program.events() > 5 && program.events() < 5 + 4096 + 1, "bounded");
    const before = program.events();
    bi(process, 0, 0, 0, 1, { i: program.onevent });
    assertEqual(program.events(), before, "no model: nothing to call");
  }));

// a scene, over three engine entities
function withScene(fn) {
  const engine = [new Entity(), new Entity(), new Entity()];
  const saved = clVisedicts.slice(0, 3);
  const count = clState.clNumvisedicts;
  engine.forEach((e, n) => clVisedicts[n] = e);
  clState.clNumvisedicts = 3;
  csqcViewBeginFrame();
  clState.clNumvisedicts = 0; // clearscene
  try {
    return fn(engine);
  } finally {
    csqcViewEndFrame();
    saved.forEach((e, n) => clVisedicts[n] = e);
    clState.clNumvisedicts = count;
  }
}

Deno.test("an entity is drawn from its skeletonindex's bones, or with its base bones from the base frame", () =>
  withProgram(() =>
    withScene(() => {
      const e = spawn();
      bi(N.setmodelindex, ref(e), SLOT);
      e._floatView[F.drawmask] = 1;
      e.v.frame = 0;

      csqcViewAddEntities(1);
      inVM(() => csqcAddEntities(1));
      const drawn = () => clVisedicts[clState.clNumvisedicts - 1];
      assertEqual(drawn().skelBones, null, "drawn by its frames");

      // a skeleton: the root is 5 along (and the head with it)
      const skel = posed(e);
      e._floatView[F.skeletonindex] = skel;
      e._floatView[F.frame1time] = 0; // the entity's own frame is pose 0
      csqcViewBeginFrame();
      clState.clNumvisedicts = 0;
      inVM(() => csqcAddEntities(1));
      const bones = drawn().skelBones;
      assert(bones !== null && bones.length === 24, "a pose a joint");
      assertNear(bones[3], 5, 1e-6, "root, as skinned");
      assertNear(bones[12 + 3], 5, 1e-6, "head");
      assertNear(bones[12 + 11], 0, 1e-6, "head z");

      // the skeleton is gone: the entity is drawn as its frames are
      bi(N.skel_delete, skel);
      clState.clNumvisedicts = 0;
      inVM(() => csqcAddEntities(1));
      assertEqual(drawn().skelBones, null, "no skeleton");

      // a base bone of 2: the root from the base frame (at pose 1), the rest
      // from the entity's frame (at pose 0): the head's skin is that of the
      // root's
      e._floatView[F.skeletonindex] = 0;
      e._floatView[F.basebone] = 2;
      e._floatView[F.baseframe1time] = 0.2;
      clState.clNumvisedicts = 0;
      inVM(() => csqcAddEntities(1));
      const base = drawn().skelBones;
      assert(base !== null, "posed from its base frame");
      assertNear(base[3], 5, 1e-6, "root from the base frame");
      assertNear(base[12 + 3], 5, 1e-6, "head under it");
      e._floatView[F.basebone] = 0;
      clState.clNumvisedicts = 0;
      inVM(() => csqcAddEntities(1));
      assertEqual(drawn().skelBones, null, "no base bone: no base frame");
    })
  ));
