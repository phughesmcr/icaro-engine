// CSQC's edicts (entities.ts): the program's models, id's entity builtins
// on its own table, its scene entities, attachments and field reflection.
// The programs are built by synthetic_progs.ts and the builtins are called
// through the client VM's table, as the interpreter does; the engine runs
// headless.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertThrows } from "../../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import {
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import {
  csqcAddEntities,
  csqcModel,
  csqcPrecacheModel,
  RF_VIEWMODEL,
} from "../../../src/client/csqc/entities.ts";
import {
  csqcViewAddEntities,
  csqcViewBeginFrame,
  csqcViewEndFrame,
} from "../../../src/client/csqc/view.ts";
import {
  cl,
  clEntities,
  cls,
  clVisedicts,
} from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import {
  EFLAGS_VIEWMODEL,
  entAlphaEncode,
  LERP_EXPLICIT,
} from "../../../src/sim/limits.ts";
import { Entity } from "../../../src/sim/entity_types.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import {
  ev_float,
  ev_function,
  ev_string,
  OFS_PARM0,
  OFS_RETURN,
  OP_ADD_F,
  OP_DONE,
  OP_RETURN,
} from "../../../src/vm/opcodes.ts";
import {
  prAppendString,
  prGetString,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  progsDeps,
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
  makevectors: 1,
  setorigin: 2,
  setsize: 4,
  spawn: 14,
  remove: 15,
  traceline: 16,
  find: 18,
  findradius: 22,
  findbox: 566,
  pointcontents: 41,
  nextent: 47,
  tracebox: 90,
  findfloat: 98,
  touchtriggers: 279,
  setmodelindex: 333,
  modelnameforindex: 334,
  wasfreed: 353,
  copyentity: 400,
  findchain: 402,
  findchainfloat: 403,
  setattachment: 443,
  findflags: 449,
  findchainflags: 450,
  edict_num: 459,
  numentityfields: 496,
  entityfieldname: 497,
  entityfieldtype: 498,
  getentityfieldstring: 499,
  putentityfieldstring: 500,
  num_for_edict: 512,
};

// the program's own fields, past the stock entvars
const F = {
  drawmask: 110,
  alpha: 111,
  frame2: 112,
  lerpfrac: 113,
  renderflags: 114,
  predraw: 115,
  tag_entity: 116,
  tag: 117,
  num: 118,
  frame3: 119,
  lerpfrac3: 120,
};

/** Loads a program with the fields of F, `touched` and `predraw_skip` */
function load() {
  const w = new ProgsWriter();
  const touches = w.global("n_touches", 2, 1);
  const one = w.float(1);
  for (
    const name of [
      "drawmask",
      "alpha",
      "frame2",
      "lerpfrac",
      "frame3",
      "lerpfrac3",
    ]
  ) {
    w.field(name, ev_float, F[name]);
  }
  w.field("renderflags", ev_float, F.renderflags);
  w.field("predraw", ev_function, F.predraw);
  w.field("tag_entity", 4, F.tag_entity);
  w.field("tag", ev_string, F.tag);
  w.field("num", ev_float, F.num);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  const skip = w.function("predraw_skip", {}, () => [[OP_RETURN, w.float(1)]]);
  const touched = w.function(
    "touched",
    {},
    () => [[OP_ADD_F, touches, one, touches], [OP_DONE]],
  );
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
    touches: () => clQcvm.prGlobalsFloat[touches],
    skip: skip.number,
    touched: touched.number,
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
 * (vector) or { s } (string). Returns the return value, read three ways.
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
    };
  });
}

const edict = (n) => clQcvm.edictTable.edicts[n];
const spawn = () => edict(bi(N.spawn).i);
const ref = (ed) => ({ i: ed.index });

function withProgram(fn) {
  const program = load();
  try {
    return fn(program);
  } finally {
    clShutdownCSProgs();
  }
}

Deno.test("csqc models: the server's list first, then the program's own, negated", () =>
  withProgram(() => {
    const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
    assert(i > 1, "the map has a model");
    const name = cl.modelPrecache[i].name;
    inVM(() => {
      assertEqual(csqcPrecacheModel(name), i, "a server's model is its index");
      assertEqual(csqcPrecacheModel(""), 0);
      const saved = cl.modelPrecache[i];
      cl.modelPrecache[i] = null;
      try {
        const own = csqcPrecacheModel(name);
        assert(own < 0, "the program's own model is negative");
        assertEqual(csqcModel(own).name, name);
        assertEqual(csqcPrecacheModel(name), own, "once");
      } finally {
        cl.modelPrecache[i] = saved;
      }
      const none = csqcPrecacheModel("progs/none_such.mdl");
      assert(none < 0 && csqcModel(none) === null, "a missing model is null");
      assertEqual(csqcModel(0), null);
      assertEqual(csqcModel(99999), null);
    });
    const e = spawn();
    bi(N.setmodelindex, ref(e), i);
    assertEqual(e.v.modelindex, i);
    assertEqual(bi(N.modelnameforindex, i).s, name);
    assertEqual(inVM(() => prGetString(e.v.model)), name);
    bi(N.setmodelindex, ref(e), 99999);
    assertEqual(e.v.model, 0, "no model, no name");
  }));

Deno.test("csqc edicts: spawn, remove, find and copy on the program's own table", () =>
  withProgram(() => {
    const a = spawn();
    const b = spawn();
    assertEqual(a.index, 1, "the world is the only one reserved");
    assertEqual(b.index, 2);
    assertEqual(bi(N.num_for_edict, ref(b)).f, 2);
    assertEqual(bi(N.edict_num, 2).i, 2);

    a._intView[F.tag] = inVM(() => prAppendString("red"));
    b._intView[F.tag] = a._intView[F.tag];
    a._floatView[F.num] = 5;
    b._floatView[F.num] = 6;
    assertEqual(bi(N.find, ref(edict(0)), { i: F.tag }, { s: "red" }).i, 1);
    assertEqual(bi(N.find, ref(a), { i: F.tag }, { s: "red" }).i, 2);
    assertEqual(
      bi(N.find, ref(b), { i: F.tag }, { s: "red" }).i,
      0,
      "the world",
    );
    assertEqual(bi(N.findfloat, ref(edict(0)), { i: F.num }, 6).i, 2);
    assertEqual(bi(N.findflags, ref(edict(0)), { i: F.num }, 4).i, 1, "5 & 4");
    assertEqual(
      bi(N.findchain, { i: F.tag }, { s: "red" }).i,
      2,
      "the last is first",
    );
    assertEqual(a.v.chain, 0);
    assertEqual(b.v.chain, 1, "chained through .chain");
    assertEqual(bi(N.nextent, ref(edict(0))).i, 1);
    assertEqual(bi(N.nextent, ref(b)).i, 0, "the world after the last");

    const c = edict(bi(N.copyentity, ref(a)).i);
    assertEqual(c.index, 3);
    assertEqual(c._floatView[F.num], 5, "every field");
    assertEqual(c._intView[F.tag], a._intView[F.tag]);

    bi(N.remove, ref(a));
    assertEqual(bi(N.wasfreed, ref(a)).f, 1);
    assertEqual(bi(N.wasfreed, ref(b)).f, 0);
    assertEqual(
      bi(N.find, ref(edict(0)), { i: F.tag }, { s: "red" }).i,
      2,
      "not a1",
    );
    // the first two seconds of time may reuse a slot at once (ED_Alloc)
    assertEqual(spawn().index, 1);
    bi(N.remove, ref(edict(0)));
    assertEqual(edict(0).free, false, "the world stays");
  }));

Deno.test("csqc edicts: the searches take any start, and chain through .chain or a field", () =>
  withProgram(() => {
    const world = { i: 0 };
    const tag = { i: F.tag }, num = { i: F.num };
    const all = Array.from({ length: 6 }, spawn); // 1 to 6
    const red = inVM(() => prAppendString("red"));
    const red2 = inVM(() => prAppendString("red"));
    for (const n of [1, 3, 5]) edict(n)._intView[F.tag] = red;
    edict(6)._intView[F.tag] = red2;
    all.forEach((e, k) => e._floatView[F.num] = k + 1.5);
    bi(N.remove, ref(edict(3)));

    // the start is the raw number: -1 looks at the world too
    assertEqual(bi(N.find, { i: -1 }, tag, { s: "" }).i, 0, "the world itself");
    assertEqual(bi(N.find, { i: -1 }, tag, { s: "red" }).i, 1);
    edict(0)._floatView[F.num] = 4;
    assertEqual(bi(N.findfloat, { i: -1 }, num, 4).i, 0);
    assertEqual(bi(N.findflags, { i: -1 }, num, 1).i, 1, "1.5 is 1");
    edict(0)._floatView[F.num] = 0;
    for (const start of [6, 7, 5000, 0x7fffffff]) {
      assertEqual(bi(N.find, { i: start }, tag, { s: "" }).i, 0);
      assertEqual(bi(N.findfloat, { i: start }, num, 2.5).i, 0);
      assertEqual(bi(N.findflags, { i: start }, num, 7).i, 0);
    }
    const { hostError } = progsDeps;
    progsDeps.hostError = (message) => {
      throw new Error(message);
    };
    try {
      for (const b of [N.find, N.findfloat, N.findflags]) {
        assertThrows(() => bi(b, { i: -4 }, num, 0), /bad number -3/, "-4");
      }
    } finally {
      progsDeps.hostError = hostError;
    }
    assertEqual(bi(N.find, ref(edict(1)), tag, { s: "red" }).i, 5, "3 is free");
    // a field the program has none of is "", not the next edict's first word
    const past = { i: edict(0)._entityfields };
    edict(2)._intView[0] = red;
    edict(2)._floatView[1] = 8;
    assertEqual(bi(N.find, world, past, { s: "red" }).i, 0);
    assertEqual(bi(N.find, world, past, { s: "" }).i, 1);
    assertEqual(bi(N.findfloat, world, { i: past.i + 1 }, 8).i, 0);
    assertEqual(bi(N.findflags, world, { i: past.i + 1 }, 8).i, 0);

    const chain = (head, next) => {
      const list = [];
      for (let e = head; e !== 0; e = next(edict(e))) list.push(e);
      return list.join();
    };
    const viaChain = (e) => e.v.chain;
    const viaField = (e) => e._intView[F.tag_entity];
    const field = { i: F.tag_entity };
    // the world is never in a chain, so its own link stays
    edict(0)._intView[F.tag] = red;
    edict(0).v.chain = 4;
    assertEqual(chain(bi(N.findchain, tag, { s: "red" }).i, viaChain), "6,5,1");
    assertEqual(
      chain(bi(N.findchain, tag, { s: "red" }, field).i, viaField),
      "6,5,1",
    );
    assertEqual(edict(0).v.chain, 4);
    assertEqual(bi(N.findchain, tag, { s: "blue" }).i, 0, "the world for none");
    assertEqual(chain(bi(N.findchainflags, num, 2).i, viaChain), "6,2");
    assertEqual(
      chain(bi(N.findchainflags, num, 4.5, field).i, viaField),
      "6,5,4",
    );
    edict(2)._floatView[F.num] = 5.5;
    assertEqual(chain(bi(N.findchainfloat, num, 5.5).i, viaChain), "5,2");
    assertEqual(
      chain(bi(N.findchainfloat, num, 5.5, field).i, viaField),
      "5,2",
    );
  }));

Deno.test("csqc world: findbox chains the edicts whose boxes touch it, through .chain or a field", () =>
  withProgram(() => {
    const a = spawn();
    const b = spawn();
    const far = spawn();
    for (const [e, x] of [[a, 0], [b, 20], [far, 500]]) {
      bi(N.setsize, ref(e), { v: [-4, -4, -4] }, { v: [4, 4, 4] });
      bi(N.setorigin, ref(e), { v: [x, 0, 0] });
      e.v.solid = 2;
    }
    bi(N.setorigin, ref(a), { v: [0, 0, 0] });
    const box = [{ v: [-8, -8, -8] }, { v: [24, 8, 8] }];
    const head = bi(N.findbox, ...box);
    // the last found is the head, as findchain's
    assertEqual(head.i, b.index, "head");
    assertEqual(b.v.chain, a.index, "next");
    assertEqual(a.v.chain, 0, "the world ends it");
    // a third argument is the field the chain goes through
    const viaField = bi(N.findbox, ...box, { i: F.tag });
    assertEqual(viaField.i, b.index);
    assertEqual(b._intView[F.tag], a.index, "through the field");
    far.v.solid = 0;
    assertEqual(bi(N.findbox, { v: [490, -8, -8] }, { v: [510, 8, 8] }).i, 0);
  }));

Deno.test("csqc world: setorigin, setsize, traces and pointcontents see the program's edicts", () =>
  withProgram(() => {
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    const at = (x) => ({ v: [start[0] + x, start[1], start[2]] });
    assertEqual(bi(N.pointcontents, at(0)).f, -1, "the map is open here");

    // an entity's owner is 0, the world, so the world as `ignore` skips them all
    const self = spawn();
    const e = spawn();
    bi(N.setsize, ref(e), { v: [-4, -4, -4] }, { v: [4, 4, 4] });
    assertEqual(e.v.size[0], 8);
    e.v.solid = 2; // SOLID_BBOX
    bi(N.setorigin, ref(e), at(8));
    const trace = () =>
      inVM(() => {
        const g = prGlobalStruct();
        return {
          fraction: g.trace_fraction,
          ent: g.trace_ent,
          end: Float32Array.from(g.trace_endpos),
        };
      });
    bi(N.traceline, at(0), at(16), 0, ref(self));
    let t = trace();
    assertEqual(t.ent, e.index, "the entity is hit");
    assert(Math.abs(t.fraction - 0.25) < 1e-2, "fraction " + t.fraction);
    bi(N.traceline, at(0), at(16), 0, ref(e));
    assertEqual(trace().fraction, 1, "the ignored entity is passed");
    bi(N.traceline, at(0), at(16), 1, ref(self));
    assertEqual(trace().fraction, 1, "nomonsters passes a non-BSP entity");
    bi(
      N.tracebox,
      at(0),
      { v: [-1, -1, -1] },
      { v: [1, 1, 1] },
      at(16),
      0,
      ref(self),
    );
    t = trace();
    assertEqual(t.ent, e.index, "tracebox");
    assert(Math.abs(t.fraction - 3 / 16) < 1e-2, "fraction " + t.fraction);
    // a traceline vector with NaN is zeroed, as the server's
    bi(N.traceline, { v: [NaN, 0, 0] }, at(16), 0, ref(self));
    assert(!Number.isNaN(trace().fraction));
    bi(N.remove, ref(e));
    bi(N.traceline, at(0), at(16), 0, ref(self));
    assertEqual(trace().fraction, 1, "a freed entity is unlinked");
  }));

Deno.test("csqc world: touchtriggers runs the touch of the trigger the entity is in", () =>
  withProgram(({ touches, touched }) => {
    const start = clEntities[cl.viewentity].origin;
    const trigger = spawn();
    trigger.v.solid = 1; // SOLID_TRIGGER
    trigger.v.touch = touched;
    bi(N.setsize, ref(trigger), { v: [-16, -16, -16] }, { v: [16, 16, 16] });
    bi(N.setorigin, ref(trigger), { v: [...start] });
    const e = spawn();
    bi(N.setsize, ref(e), { v: [-1, -1, -1] }, { v: [1, 1, 1] });
    bi(N.setorigin, ref(e), { v: [...start] });
    assertEqual(touches(), 0);
    bi(N.touchtriggers, ref(e));
    assertEqual(touches(), 1, "touched");
    bi(N.touchtriggers, ref(e), { v: [start[0] + 4000, start[1], start[2]] });
    assertEqual(touches(), 1, "moved out of it");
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

Deno.test("csqc scene: addentities offers the engine's entities, then the edicts of the mask", () =>
  withProgram(({ skip }) =>
    withScene((engine) => {
      const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
      const e = spawn();
      bi(N.setmodelindex, ref(e), i);
      bi(N.setorigin, ref(e), { v: [1, 2, 3] });
      e.v.skin = 2;
      e.v.frame = 3;
      e.v.angles.set([0, 90, 0]);
      e._floatView[F.drawmask] = 1;
      e._floatView[F.alpha] = 0.5;
      e._floatView[F.frame2] = 4;
      e._floatView[F.lerpfrac] = 1.5;
      e._floatView[F.renderflags] = RF_VIEWMODEL;
      const other = spawn();
      bi(N.setmodelindex, ref(other), i);
      other._floatView[F.drawmask] = 2;

      csqcViewAddEntities(1);
      assertEqual(clState.clNumvisedicts, 3, "the engine's list");
      assert(clVisedicts[1] === engine[1]);
      inVM(() => csqcAddEntities(1));
      assertEqual(clState.clNumvisedicts, 4, "only the mask's edict");
      const ent = clVisedicts[3];
      assertEqual(ent.model.name, cl.modelPrecache[i].name);
      assertEqual(ent.origin[0] + ent.origin[1] + ent.origin[2], 6);
      assertEqual(ent.origin[2], 3);
      assertEqual(ent.angles[1], 90);
      assertEqual(ent.skinnum, 2);
      assertEqual(ent.frame, 3);
      assertEqual(ent.frame2, 4);
      assertEqual(ent.lerpfrac, 1, "lerpfrac is clamped");
      assertEqual(ent.alpha, entAlphaEncode(0.5));
      assertEqual(ent.eflags, EFLAGS_VIEWMODEL);
      assert((ent.lerpflags & LERP_EXPLICIT) !== 0);

      // the same Entity each frame, for the renderer's state on it
      inVM(() => csqcAddEntities(1));
      assert(clVisedicts[4] === ent, "stable");

      // predraw's nonzero return skips the edict
      e._intView[F.predraw] = skip;
      const n = clState.clNumvisedicts;
      inVM(() => csqcAddEntities(1));
      assertEqual(clState.clNumvisedicts, n, "skipped by predraw");
      e._intView[F.predraw] = 0;
      e.free = true;
      inVM(() => csqcAddEntities(1));
      assertEqual(clState.clNumvisedicts, n, "a freed edict is not added");
    })
  ));

Deno.test("csqc scene: a third frame's weight is blended with the heaviest of the others", () =>
  withProgram(() =>
    withScene(() => {
      const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
      const e = spawn();
      bi(N.setmodelindex, ref(e), i);
      e._floatView[F.drawmask] = 1;
      e.v.frame = 1;
      e._floatView[F.frame2] = 2;
      e._floatView[F.frame3] = 3;
      e._floatView[F.lerpfrac] = 0.1;
      e._floatView[F.lerpfrac3] = 0.6;
      csqcViewAddEntities(1);
      inVM(() => csqcAddEntities(1));
      const ent = clVisedicts[clState.clNumvisedicts - 1];
      // weights 0.3, 0.1 and 0.6: the third and the first are blended
      assertEqual(ent.frame, 3);
      assertEqual(ent.frame2, 1);
      assert(Math.abs(ent.lerpfrac - 0.3 / 0.9) < 1e-6, "weight of the second");
      // with no third weight nothing changes
      e._floatView[F.lerpfrac3] = 0;
      inVM(() => csqcAddEntities(1));
      const plain = clVisedicts[clState.clNumvisedicts - 1];
      assertEqual(plain.frame, 1);
      assertEqual(plain.frame2, 2);
    })
  ));

Deno.test("csqc scene: the engine's list is back at the frame's end", () =>
  withProgram(() => {
    let engine;
    withScene((e) => {
      engine = e;
      const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
      const ed = spawn();
      bi(N.setmodelindex, ref(ed), i);
      ed._floatView[F.drawmask] = 1;
      inVM(() => csqcAddEntities(1));
      assert(clVisedicts[0] !== engine[0], "the program's overwrote slot 0");
      csqcViewEndFrame();
      assert(clVisedicts[0] === engine[0], "restored");
      assert(clVisedicts[1] === engine[1] && clVisedicts[2] === engine[2]);
      assertEqual(clState.clNumvisedicts, 3);
    });
  }));

Deno.test("csqc scene: an attached entity is offset in its parent's axes", () =>
  withProgram(() =>
    withScene(() => {
      const i = cl.modelPrecache.findIndex((m, n) => n > 1 && m !== null);
      const parent = spawn();
      const child = spawn();
      parent.v.origin.set([100, 0, 0]);
      parent.v.angles.set([0, 90, 0]);
      child.v.origin.set([10, 0, 0]);
      child.v.angles.set([0, 10, 0]);
      bi(N.setmodelindex, ref(child), i);
      child._floatView[F.drawmask] = 1;
      bi(N.setattachment, ref(child), ref(parent), { s: "" });
      assertEqual(child._intView[F.tag_entity], parent.index);
      inVM(() => csqcAddEntities(1));
      const ent = clVisedicts[0];
      // the parent faces +y: the child's forward offset is along it
      assert(Math.abs(ent.origin[0] - 100) < 1e-3, "x " + ent.origin[0]);
      assert(Math.abs(ent.origin[1] - 10) < 1e-3, "y " + ent.origin[1]);
      assertEqual(ent.angles[1], 100, "the angles add");
    })
  ));

Deno.test("csqc reflection: fields by number, as strings", () =>
  withProgram(() => {
    const count = bi(N.numentityfields).f;
    assert(count > 0);
    let found = -1;
    for (let n = 0; n < count; n++) {
      if (bi(N.entityfieldname, n).s === "num") found = n;
    }
    assert(found > 0, "num is a field");
    assertEqual(bi(N.entityfieldtype, found).f, ev_float);
    const e = spawn();
    assertEqual(
      bi(N.putentityfieldstring, found, ref(e), { s: "7.5" }).f,
      1,
    );
    assertEqual(e._floatView[F.num], 7.5);
    assert(bi(N.getentityfieldstring, found, ref(e)).s.startsWith("7.5"));
    assertEqual(bi(N.entityfieldname, count + 5).i, 0, "out of range");
    assertEqual(bi(N.putentityfieldstring, count + 5, ref(e), { s: "1" }).f, 0);
  }));

// A forced GC needs --expose-gc, which deno test doesn't pass: without it the
// test runs itself again in a deno that has it.
const UNLOAD_TEST =
  "csqc unload: the areanodes let go of the program's word block";
Deno.test(UNLOAD_TEST, async () => {
  const gc = globalThis.gc;
  if (typeof gc !== "function") {
    const out = await new Deno.Command(Deno.execPath(), {
      args: [
        "test",
        "--quiet",
        "--no-check",
        "--v8-flags=--expose-gc",
        "--preload=tests/support/preload.ts",
        "--allow-read",
        "--allow-write",
        "--allow-env=ICARO_DATA,HOME,USERPROFILE",
        "--filter=" + UNLOAD_TEST,
        new URL(import.meta.url).pathname,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(out.stdout) +
      new TextDecoder().decode(out.stderr);
    assert(out.success, text);
    assert(/1 passed/.test(text), text);
    return;
  }
  let freed = false;
  const registry = new FinalizationRegistry(() => freed = true);
  (() => {
    load();
    const start = Float32Array.from(clEntities[cl.viewentity].origin);
    for (let k = 0; k < 4; k++) {
      const e = spawn();
      bi(N.setsize, ref(e), { v: [-4, -4, -4] }, { v: [4, 4, 4] });
      e.v.solid = k === 0 ? 1 : 2; // a SOLID_TRIGGER, then SOLID_BBOXes
      bi(N.setorigin, ref(e), { v: [start[0] + 8 * k, start[1], start[2]] });
    }
    registry.register(clQcvm.edictTable.edicts.block.ints.buffer, "block");
    clShutdownCSProgs();
  })();
  for (let i = 0; i < 10 && freed === false; i++) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert(freed, "the unloaded program's block is still reachable");
});
