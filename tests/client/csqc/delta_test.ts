// deltalisten and getentity (delta.ts): the engine's entities offered
// to the program's listener, their mirror edicts, and the lerped state the
// program reads back. The programs are built by synthetic_progs.ts and the
// builtins are called through the client VM's table, as the interpreter does.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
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
  csqcDeltaEnd,
  csqcDeltaLoad,
  csqcDeltaStart,
  csqcDeltaUpdate,
  GE_ABSMAX,
  GE_ABSMIN,
  GE_ACTIVE,
  GE_ALPHA,
  GE_EFFECTS,
  GE_FORWARD,
  GE_FRAME,
  GE_MAXENTS,
  GE_MAXS,
  GE_MINS,
  GE_MODELINDEX,
  GE_ORIGIN,
  GE_SCALE,
  GE_SKIN,
  MASK_DELTA,
  RSES_NOLERP,
  RSES_NOLIGHTS,
  RSES_NOTRAILS,
} from "../../../src/client/csqc/delta.ts";
import { clRelinkEntities } from "../../../src/client/connection.ts";
import {
  cl,
  clEntities,
  cls,
  clVisedicts,
} from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { clIcaro } from "../../../src/client/net/parse/state.ts";
import { PROTOCOL_VERSION } from "../../../src/net/protocol/protocol_defs.ts";
import { entAlphaEncode, ENTSCALE_DEFAULT } from "../../../src/sim/limits.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { mod_alias } from "../../../src/sim/model/types.ts";
import {
  ev_float,
  OFS_PARM0,
  OFS_RETURN,
  OP_ADD_F,
  OP_DONE,
  OP_RETURN,
} from "../../../src/vm/opcodes.ts";
import {
  clQcvm,
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
} from "../../../src/vm/progs.ts";
import { prAppendString } from "../../../src/vm/progs_strings.ts";

await TD_WithBasePak((pak) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assert(serverWorker !== null, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

const N = { deltalisten: 371, getentity: 504 };
const F = { drawmask: 110, entnum: 111 };

/**
 * Loads a program with the fields the mirror sets, a listener that counts its
 * calls and its `isnew`s and returns the global `answer`, and a CSQC_Ent_Remove
 * that counts its calls
 */
function load() {
  const w = new ProgsWriter();
  const calls = w.global("n_calls", 2, 1);
  const news = w.global("n_new", 2, 1);
  const removes = w.global("n_removes", 2, 1);
  const answer = w.global("n_answer", 2, 1);
  const one = w.float(1);
  w.field("drawmask", ev_float, F.drawmask);
  w.field("entnum", ev_float, F.entnum);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  // isnew is still in OFS_PARM0: a function with no parms keeps the caller's
  const listener = w.function("listener", {}, () => [
    [OP_ADD_F, calls, one, calls],
    [OP_ADD_F, news, OFS_PARM0, news],
    [OP_RETURN, answer],
  ]);
  w.function(
    "CSQC_Ent_Remove",
    {},
    () => [[OP_ADD_F, removes, one, removes], [OP_DONE]],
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
    listener: listener.number,
    calls: () => clQcvm.prGlobalsFloat[calls],
    news: () => clQcvm.prGlobalsFloat[news],
    removes: () => clQcvm.prGlobalsFloat[removes],
    answer: (v) => {
      clQcvm.prGlobalsFloat[answer] = v;
    },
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

/** Calls builtin num with parms (a number, { i } or { s }), reads the return */
function bi(num, ...parms) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("i" in p) prSetGlobalInt(ofs, p.i);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    clQcvm.prBuiltins[num]();
    const f = clQcvm.prGlobalsFloat;
    return {
      f: prGlobalFloat(OFS_RETURN),
      v: [f[OFS_RETURN], f[OFS_RETURN + 1], f[OFS_RETURN + 2]],
    };
  });
}

const MODEL = { name: "progs/ogre.mdl", type: mod_alias, flags: 0 };
const OTHER = { name: "progs/zombie.mdl", type: mod_alias, flags: 0 };

function withProgram(fn) {
  const program = load();
  const models = [cl.modelPrecache[5], cl.modelPrecache[6]];
  cl.modelPrecache[5] = MODEL;
  cl.modelPrecache[6] = OTHER;
  try {
    return fn(program);
  } finally {
    [cl.modelPrecache[5], cl.modelPrecache[6]] = models;
    clShutdownCSProgs();
  }
}

/** The engine's entity n as the relink leaves it */
function engineEntity(n, model = MODEL) {
  const ent = clEntities[n];
  ent.model = model;
  ent.origin.set([10, 20, 30]);
  ent.angles.set([0, 90, 0]);
  ent.msgOrigins[0].set([12, 22, 32]);
  ent.msgAngles[0].set([0, 100, 0]);
  ent.frame = 3;
  ent.skinnum = 2;
  ent.effects = 0x10;
  ent.alpha = entAlphaEncode(0.5);
  ent.scale = ENTSCALE_DEFAULT * 2;
  return ent;
}

const frame = (fn) =>
  inVM(() => {
    csqcDeltaStart();
    try {
      return fn();
    } finally {
      csqcDeltaEnd();
    }
  });

function mirrorOf(_program, ent, n) {
  return frame(() => csqcDeltaUpdate(ent, n));
}

Deno.test("deltalisten: the listener of a model runs on a mirror edict, isnew first", () =>
  withProgram((p) => {
    const ent = engineEntity(7);
    bi(N.deltalisten, { s: MODEL.name }, { i: p.listener }, 0);
    p.answer(1);
    let mirror = null;
    const took = inVM(() => {
      csqcDeltaStart();
      const r = csqcDeltaUpdate(ent, 7);
      mirror = clQcvm.edictTable.edicts.find((e) =>
        e.free === false && e._floatView[F.entnum] === 7
      );
      csqcDeltaEnd();
      return r;
    });
    assertEqual(took, 1, "a true return means the program draws it");
    assertEqual(p.calls(), 1);
    assertEqual(p.news(), 1, "isnew");
    assert(mirror !== undefined && mirror !== null, "no mirror edict");
    assertEqual(mirror._floatView[F.drawmask], MASK_DELTA);
    assertEqual(mirror.v.origin[0], 10);
    assertEqual(mirror.v.angles[1], 90);
    assertEqual(mirror.v.modelindex, 5);
    assertEqual(mirror.v.frame, 3);
    assertEqual(mirror.v.skin, 2);
    assertEqual(mirror.v.effects, 0x10);

    // the next frame: the same mirror, isnew 0
    frame(() => csqcDeltaUpdate(ent, 7));
    assertEqual(p.calls(), 2);
    assertEqual(p.news(), 1, "not new again");
    assertEqual(mirror.free, false);

    // a false return leaves the entity to the engine
    p.answer(0);
    assertEqual(mirrorOf(p, ent, 7), 0);
  }));

Deno.test("deltalisten: an entity left out of a frame loses its mirror through CSQC_Ent_Remove", () =>
  withProgram((p) => {
    bi(N.deltalisten, { s: "*" }, { i: p.listener }, 0);
    p.answer(1);
    const a = engineEntity(7);
    const b = engineEntity(8, OTHER);
    inVM(() => {
      csqcDeltaStart();
      csqcDeltaUpdate(a, 7);
      csqcDeltaUpdate(b, 8);
      csqcDeltaEnd();
    });
    assertEqual(p.calls(), 2, '"*" listens to every model');
    assertEqual(p.removes(), 0);
    // 8 is gone from the next frame
    inVM(() => {
      csqcDeltaStart();
      csqcDeltaUpdate(a, 7);
      csqcDeltaEnd();
    });
    assertEqual(p.removes(), 1);
    // and back: new again
    inVM(() => {
      csqcDeltaStart();
      csqcDeltaUpdate(b, 8);
      csqcDeltaEnd();
    });
    assertEqual(p.news(), 3, "7 and 8 new, 8 new again");
  }));

Deno.test("deltalisten: a model without a listener, and a flag of RSES_NOLERP", () =>
  withProgram((p) => {
    bi(N.deltalisten, { s: MODEL.name }, { i: p.listener }, RSES_NOLERP);
    p.answer(1);
    const other = engineEntity(9, OTHER);
    assertEqual(mirrorOf(p, other, 9), 0, "no listener for the zombie");
    assertEqual(p.calls(), 0);

    const ent = engineEntity(7);
    let mirror = null;
    inVM(() => {
      csqcDeltaStart();
      csqcDeltaUpdate(ent, 7);
      mirror = clQcvm.edictTable.edicts.find((e) =>
        e.free === false && e._floatView[F.entnum] === 7
      );
      csqcDeltaEnd();
    });
    assertEqual(mirror.v.origin[0], 12, "the server's origin, not the lerped");
    assertEqual(mirror.v.angles[1], 100);
  }));

Deno.test("deltalisten: RSES_NOTRAILS is told with the entity taken, RSES_NOLIGHTS is ignored", () =>
  withProgram((p) => {
    bi(N.deltalisten, { s: MODEL.name }, { i: p.listener }, RSES_NOTRAILS);
    p.answer(1);
    assertEqual(mirrorOf(p, engineEntity(7), 7), 1 | 2, "taken, no trails");
    p.answer(0);
    assertEqual(mirrorOf(p, engineEntity(7), 7), 0, "not taken, no flags");
    bi(N.deltalisten, { s: MODEL.name }, { i: p.listener }, RSES_NOLIGHTS);
    p.answer(1);
    assertEqual(mirrorOf(p, engineEntity(7), 7), 1, "the lights flag is no-op");
  }));

Deno.test("deltalisten: a program that isn't a full one may not listen or read", () =>
  withProgram((p) => {
    inVM(() => csqcDeltaLoad(false));
    bi(N.deltalisten, { s: "*" }, { i: p.listener }, 0);
    p.answer(1);
    const ent = engineEntity(7);
    assertEqual(mirrorOf(p, ent, 7), 0);
    assertEqual(p.calls(), 0);
    cl.numEntities = 10;
    assertEqual(bi(N.getentity, 7, GE_ACTIVE).f, 0);
    assertEqual(bi(N.getentity, 0, GE_MAXENTS).f, 0);
  }));

Deno.test("deltalisten: a bad function number is refused", () =>
  withProgram((p) => {
    bi(N.deltalisten, { s: "*" }, { i: 0 }, 0);
    bi(N.deltalisten, { s: "*" }, { i: 99999 }, 0);
    p.answer(1);
    assertEqual(mirrorOf(p, engineEntity(7), 7), 0);
    assertEqual(p.calls(), 0);
  }));

Deno.test("deltalisten: the relink offers each entity, and the engine doesn't draw the one the program takes", () =>
  withProgram((p) => {
    const saved = {
      maxclients: cl.maxclients,
      viewentity: cl.viewentity,
      numEntities: cl.numEntities,
      mtime: [cl.mtime[0], cl.mtime[1]],
      time: cl.time,
    };
    const demo = cls.demoplayback;
    try {
      cls.demoplayback = false;
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.numEntities = 4;
      cl.mtime[1] = 0.9;
      cl.mtime[0] = 1.0;
      cl.time = 1.0;
      for (const n of [2, 3]) {
        const ent = engineEntity(n, n === 2 ? MODEL : OTHER);
        ent.msgtime = 1.0;
        ent.forcelink = true;
      }
      bi(N.deltalisten, { s: MODEL.name }, { i: p.listener }, 0);
      assert(
        clState.csqcDeltaUpdate !== null,
        "the full program has the hooks",
      );
      p.answer(1);
      clRelinkEntities();
      assertEqual(p.calls(), 1, "only the ogre has a listener");
      const drawn = [];
      for (let i = 0; i < clState.clNumvisedicts; i++) {
        drawn.push(clVisedicts[i]);
      }
      assert(!drawn.includes(clEntities[2]), "the program took the ogre");
      assert(drawn.includes(clEntities[3]), "the zombie is the engine's");

      // not taken: both are drawn
      p.answer(0);
      for (const n of [2, 3]) clEntities[n].msgtime = 1.0;
      clRelinkEntities();
      const again = [];
      for (let i = 0; i < clState.clNumvisedicts; i++) {
        again.push(clVisedicts[i]);
      }
      assert(again.includes(clEntities[2]) && again.includes(clEntities[3]));
    } finally {
      cls.demoplayback = demo;
      cl.maxclients = saved.maxclients;
      cl.viewentity = saved.viewentity;
      cl.numEntities = saved.numEntities;
      cl.mtime[0] = saved.mtime[0];
      cl.mtime[1] = saved.mtime[1];
      cl.time = saved.time;
      clEntities[2].model = null;
      clEntities[3].model = null;
    }
  }));

Deno.test("getentity: an engine entity's lerped state by GE_ number", () =>
  withProgram(() => {
    const ent = engineEntity(7);
    cl.numEntities = 10;
    assertEqual(bi(N.getentity, 0, GE_MAXENTS).f, 10);
    assertEqual(bi(N.getentity, 7, GE_ACTIVE).f, 1);
    assertEqual(bi(N.getentity, 6, GE_ACTIVE).f, 0, "no model, no entity");
    assertEqual(bi(N.getentity, 99, GE_ACTIVE).f, 0, "past the table");
    assertEqual(bi(N.getentity, 7, GE_ORIGIN).v.join(), "10,20,30");
    assertEqual(bi(N.getentity, 7, GE_FRAME).f, 3);
    assertEqual(bi(N.getentity, 7, GE_SKIN).f, 2);
    assertEqual(bi(N.getentity, 7, GE_EFFECTS).f, 0x10);
    assertEqual(bi(N.getentity, 7, GE_SCALE).f, 2);
    assertEqual(bi(N.getentity, 7, GE_MODELINDEX).f, 5);
    // FTE's and DarkPlaces' boxes: the model's, scaled, and at the origin
    ent.model.mins = new Float32Array([-1, -2, -3]);
    ent.model.maxs = new Float32Array([4, 5, 6]);
    assertEqual(bi(N.getentity, 7, GE_MINS).v.join(), "-2,-4,-6");
    assertEqual(bi(N.getentity, 7, GE_MAXS).v.join(), "8,10,12");
    assertEqual(bi(N.getentity, 7, GE_ABSMIN).v.join(), "8,16,24");
    assertEqual(bi(N.getentity, 7, GE_ABSMAX).v.join(), "18,30,42");
    assert(Math.abs(bi(N.getentity, 7, GE_ALPHA).f - 0.5) < 0.01, "alpha");
    // yaw 90: forward is +y (an alias model's pitch is inverted, here 0)
    const fwd = bi(N.getentity, 7, GE_FORWARD).v;
    assert(Math.abs(fwd[0]) < 1e-6 && Math.abs(fwd[1] - 1) < 1e-6, "forward");
    ent.model = null;
  }));
