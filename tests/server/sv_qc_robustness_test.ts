// QuakeC VM and server fixes from the second Ironwail review: objerror is not
// fatal, empty float keys parse as 0, bad edict numbers in the interpreter
// become a prRunError, edFieldAtOfs finds .modelindex, unknown map keys go
// to Con_DPrintf, and SV_Move keeps C's by-value trace semantics.

import { assert, assertEqual } from "../support/assert.ts";
import * as common from "../../src/console/print.ts";
import { serverState } from "../support/server_state.ts";
import { CONTENTS_EMPTY } from "../../src/sim/model/bspfile.ts";
import { Model } from "../../src/sim/model/types.ts";
import { prInitBuiltins } from "../../src/server/builtins/server_builtins.ts";
import {
  DFunction,
  ev_entity,
  ev_float,
  ev_string,
  OFS_PARM0,
  OP_ADDRESS,
  OP_CALL0,
  OP_DONE,
  OP_LOAD_F,
  OP_LOAD_I,
  OP_LOAD_P,
  OP_LOAD_V,
  OP_STATE,
  OP_STOREP_F,
} from "../../src/vm/opcodes.ts";
import { edParseEdict, edParseEpair } from "../../src/vm/edict_text.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { ENTVARS_COUNT } from "../../src/vm/entvars.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { edFieldAtOfs } from "../../src/vm/value_print.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { progsDeps, qcvm } from "../../src/vm/progs.ts";
import { prSetStringsData } from "../../src/vm/progs_strings.ts";
import { SOLID_BBOX } from "../../src/sim/limits.ts";
import { sv, svs } from "../../src/server/state.ts";
import { ss_active } from "../../src/sim/edict_constants.ts";
import { svClearWorld, svLinkEdict, svMoveInto } from "../../src/sim/world.ts";
import { MOVE_NORMAL, Trace } from "../../src/sim/trace.ts";
import { svStartSound } from "../../src/server/messages.ts";
import { makeHull } from "../support/hull.ts";
import { withSavedServer } from "../support/sv_client_fixtures.ts";
import { statementCode } from "../support/synthetic_progs.ts";
import { zeroedGlobals } from "../support/vm_words.ts";

const { Room_RunFrame } = await import(
  "../../apps/room-server/game_server.ts"
);
await import("../support/server_calls.ts");

const PF_OBJERROR = 11;

const printed: string[] = [];

const dprinted: string[] = [];

common.conSetPrintFunctions(
  (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
  (fmt, ...args) => dprinted.push([fmt, ...args].join(" ")),
);

// Saves the VM and server state a test changes; returns a restore function.
function saveVM() {
  const saved = {
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
    prFielddefs: qcvm.prFielddefs,
    prFunctions: qcvm.prFunctions,
    prGlobalStruct: qcvm.prGlobalStruct,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prCode: qcvm.prCode,
    prStringsData: qcvm.prStringsData,
    prXfunction: qcvm.prXfunction,
    prXstatement: qcvm.prXstatement,
    progs_sv: serverState.sv,
    svFields: Object.assign({}, sv),
  };

  return () => {
    qcvm.prBuiltins = saved.prBuiltins;
    qcvm.prNumbuiltins = saved.prNumbuiltins;
    qcvm.prFielddefs = saved.prFielddefs;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobalStruct = saved.prGlobalStruct;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prCode = saved.prCode;
    prSetStringsData(saved.prStringsData);
    qcvm.prXfunction = saved.prXfunction;
    qcvm.prXstatement = saved.prXstatement;
    Object.assign(sv, saved.svFields);
    serverState.sv = saved.progs_sv;
  };
}

// A world with no brushes and numEdicts edicts, which it returns
function setupWorld(numEdicts: number): Edict[] {
  const emptyHull = makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: CONTENTS_EMPTY,
    clipnodes: [],
    planes: [],
    clipMins: new Float32Array(3),
  });
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [emptyHull, emptyHull, emptyHull],
    mins: new Float32Array([-4096, -4096, -4096]),
    maxs: new Float32Array([4096, 4096, 4096]),
  });

  sv.edicts = prAllocEdicts(numEdicts, 105);
  sv.numEdicts = numEdicts;
  sv.maxEdicts = numEdicts;
  sv.models = new Array(256).fill(null);
  sv.models[1] = worldmodel;
  sv.worldmodel = worldmodel;
  sv.time = 1;
  serverState.sv = sv;
  svClearWorld(sv.world);
  return sv.edicts;
}

function setupGlobals() {
  const buffer = new ArrayBuffer(128 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new TextEncoder().encode("\0test_fn\0"));
}

// Runs action and returns the hostError message it raised, or null
function hostErrorOf(action: () => void): string | null {
  const sentinel = new Error("Host_Error sentinel");
  let message: string | null = null;
  const old = progsDeps.hostError;
  progsDeps.hostError = (m) => {
    message = m;
    throw sentinel;
  };

  try {
    action();
  } catch (e) {
    if (e !== sentinel) {
      throw e;
    }
  } finally {
    progsDeps.hostError = old;
  }

  return message;
}

function makeFunction(firstStatement: number): DFunction {
  return Object.assign(new DFunction(), { firstStatement, sName: 1 });
}

Deno.test("PF_objerror frees self without ending the level", () => {
  const restore = saveVM();

  try {
    setupWorld(4);
    setupGlobals();
    qcvm.prFielddefs = [];
    qcvm.prGlobalStruct = Object.assign(zeroedGlobals(), { self: 2 });
    qcvm.prXfunction = makeFunction(0);
    prInitBuiltins();
    qcvm.prGlobalsInt[OFS_PARM0] = 1; // "test_fn"

    const message = hostErrorOf(() => qcvm.prBuiltins[PF_OBJERROR]());
    assertEqual(message, null, "objerror raised Host_Error");
    assertEqual(sv.edicts?.[2].free, true, "self freed");
  } finally {
    restore();
  }
});

Deno.test("ED_ParseEpair stores 0 for an empty or non-numeric float, as atof does", () => {
  const restore = saveVM();

  try {
    const ent = setupWorld(2)[1];
    const key = { type: ev_float, ofs: 30, sName: 0 };

    for (
      const [text, want] of [["", 0], ["abc", 0], ["2.5", 2.5], [
        " 7xyz",
        7,
      ]] as const
    ) {
      ent._fieldAccessor.setFloat(30, 99);
      edParseEpair(ent._fieldAccessor, key, text);
      assertEqual(ent._fieldAccessor.getFloat(30), want, `"${text}"`);
    }
  } finally {
    restore();
  }
});

Deno.test("ED_ParseEpair reads a non-numeric entity number as world, as atoi does", () => {
  const restore = saveVM();

  try {
    const ent = setupWorld(4)[1];
    const key = { type: ev_entity, ofs: 30, sName: 0 };

    for (
      const [text, want] of [["", 0], ["abc", 0], ["0x2", 0], ["2", 2], [
        " 3z",
        3,
      ]] as const
    ) {
      ent._fieldAccessor.setInt32(30, 1);
      edParseEpair(ent._fieldAccessor, key, text);
      assertEqual(ent._fieldAccessor.getInt32(30), want, `"${text}"`);
    }
  } finally {
    restore();
  }
});

Deno.test("ED_FieldAtOfs skips the null fielddef and finds .modelindex at offset 0", () => {
  const restore = saveVM();

  try {
    const nullDef = { type: 0, ofs: 0, sName: 0 };
    const modelindex = { type: ev_float, ofs: 0, sName: 1 };
    const origin = { type: ev_float, ofs: 1, sName: 2 };
    qcvm.prFielddefs = [nullDef, modelindex, origin];

    assertEqual(edFieldAtOfs(0), modelindex, "offset 0");
    assertEqual(edFieldAtOfs(1), origin, "offset 1");
    assertEqual(edFieldAtOfs(5), null, "unknown offset");
  } finally {
    restore();
  }
});

Deno.test("ED_ParseEdict reports unknown keys only to developers, and never sky, fog or alpha", () => {
  const restore = saveVM();

  try {
    const edicts = setupWorld(2);
    prSetStringsData(new TextEncoder().encode("\0classname\0"));
    qcvm.prFielddefs = [{ type: 0, ofs: 0, sName: 0 }, {
      type: ev_string,
      ofs: 3,
      sName: 1,
    }];

    printed.length = 0;
    dprinted.length = 0;
    edParseEdict(
      '"classname" "x" "bogus" "1" "sky" "s" "skyfog" "1" "fog" "f" "alpha" "0.5" }',
      edicts[1],
    );

    assertEqual(printed.length, 0, "nothing printed without developer");
    assertEqual(dprinted.length, 1, "one developer message");
    assertEqual(
      dprinted[0].includes("bogus"),
      true,
      "the unknown key is named",
    );
  } finally {
    restore();
  }
});

Deno.test("A bad edict number in an edict opcode is a PR_RunError, not a TypeError", () => {
  const restore = saveVM();

  try {
    setupWorld(4);
    setupGlobals();
    qcvm.prGlobalStruct = zeroedGlobals();
    sv.state = ss_active;
    qcvm.prFunctions = [new DFunction(), makeFunction(0)];

    const ENT = 40, FLD = 41, OUT = 42;
    const programs = [
      [OP_LOAD_F, ENT, FLD, OUT],
      // FTE's, which share the scalar loads' path
      [OP_LOAD_I, ENT, FLD, OUT],
      [OP_LOAD_P, ENT, FLD, OUT],
      [OP_LOAD_V, ENT, FLD, OUT],
      [OP_ADDRESS, ENT, FLD, OUT],
      [OP_STOREP_F, OUT, ENT, 0],
    ];

    for (const [op, a, b, c] of programs) {
      qcvm.prCode = statementCode([{ op, a, b, c }, {
        op: OP_DONE,
        a: 0,
        b: 0,
        c: 0,
      }]);
      qcvm.prGlobalsInt[ENT] = op === OP_STOREP_F ? (99 << 16) | 5 : 99;
      qcvm.prGlobalsInt[FLD] = 5;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        "Program error",
        "op " + op,
      );

      qcvm.prGlobalsInt[ENT] = op === OP_STOREP_F ? (2 << 16) | 5 : 2;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        null,
        "op " + op + " in range",
      );
    }

    qcvm.prCode = statementCode([{ op: OP_STATE, a: OUT, b: 0, c: 0 }, {
      op: OP_DONE,
      a: 0,
      b: 0,
      c: 0,
    }]);
    qcvm.prGlobalStruct.self = 99;
    assertEqual(
      hostErrorOf(() => prExecuteProgram(1)),
      "Program error",
      "OP_STATE",
    );

    // A TypeError thrown by a builtin is not an edict opcode error: rethrown as is
    const builtins = [() => {}, () => {
      throw new TypeError("from a builtin");
    }];
    qcvm.prBuiltins = builtins;
    qcvm.prNumbuiltins = 2;
    qcvm.prFunctions = [new DFunction(), makeFunction(0), makeFunction(-1)];
    qcvm.prCode = statementCode([{ op: OP_CALL0, a: ENT, b: 0, c: 0 }, {
      op: OP_DONE,
      a: 0,
      b: 0,
      c: 0,
    }]);
    qcvm.prGlobalsInt[ENT] = 2;
    let caught = null;
    try {
      hostErrorOf(() => prExecuteProgram(1));
    } catch (e) {
      caught = e;
    }

    assertEqual(
      caught instanceof TypeError,
      true,
      "builtin TypeError rethrown",
    );
  } finally {
    restore();
  }
});

// prGlobalEdict is PROG_TO_EDICT in C, which reads past the edicts; FTEQW maps an
// edict number out of range to the world
Deno.test("A builtin given a bad edict number is a PR_RunError, not a TypeError", () => {
  const restore = saveVM();

  try {
    setupWorld(4);
    setupGlobals();
    qcvm.prGlobalStruct = zeroedGlobals();
    sv.state = ss_active;
    prInitBuiltins();
    const PF_SETORIGIN = 2;
    qcvm.prFunctions = [
      new DFunction(),
      makeFunction(0),
      makeFunction(-PF_SETORIGIN),
    ];
    const FN = 40;
    qcvm.prCode = statementCode([{ op: OP_CALL0, a: FN, b: 0, c: 0 }, {
      op: OP_DONE,
      a: 0,
      b: 0,
      c: 0,
    }]);
    qcvm.prGlobalsInt[FN] = 2;

    for (const n of [99, -1, 1 << 24]) {
      qcvm.prGlobalsInt[OFS_PARM0] = n;
      printed.length = 0;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        "Program error",
        "edict " + n,
      );
      assert(
        printed.some((line) => line.includes("bad edict number " + n)),
        "message for " + n + ": " + printed.join("\n"),
      );
    }

    qcvm.prGlobalsInt[OFS_PARM0] = 2;
    assertEqual(hostErrorOf(() => prExecuteProgram(1)), null, "in range");
  } finally {
    restore();
  }
});

Deno.test("An edict past the allocated ones but below max_edicts reads as zeroed, as in C", () => {
  const restore = saveVM();

  try {
    setupWorld(4);
    sv.maxEdicts = 64; // C allocates all 64; sv.edicts holds 4
    setupGlobals();
    qcvm.prGlobalStruct = zeroedGlobals();
    sv.state = ss_active;
    qcvm.prFunctions = [new DFunction(), makeFunction(0)];

    const ENT = 40, FLD = 41, OUT = 42;
    for (const op of [OP_LOAD_F, OP_LOAD_V, OP_ADDRESS]) {
      qcvm.prCode = statementCode([{ op, a: ENT, b: FLD, c: OUT }, {
        op: OP_DONE,
        a: 0,
        b: 0,
        c: 0,
      }]);
      qcvm.prGlobalsInt[FLD] = 5;
      qcvm.prGlobalsFloat.fill(7, OUT, OUT + 3);

      qcvm.prGlobalsInt[ENT] = 20;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        null,
        "op " + op + " below max_edicts",
      );
      if (op === OP_ADDRESS) {
        assertEqual(
          qcvm.prGlobalsInt[OUT],
          (20 << 16) | 5,
          "address of edict 20",
        );
      } else {
        assertEqual(
          qcvm.prGlobalsFloat[OUT],
          0,
          "op " + op + " reads a zeroed field",
        );
      }
      if (op === OP_LOAD_V) {
        assertEqual(qcvm.prGlobalsFloat[OUT + 2], 0, "vector reads zeroed");
      }
      assertEqual(sv.edicts?.[20].index, 20, "edict 20 allocated");

      qcvm.prGlobalsInt[ENT] = 64;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        "Program error",
        "op " + op + " at max_edicts",
      );
      qcvm.prGlobalsInt[ENT] = -1;
      assertEqual(
        hostErrorOf(() => prExecuteProgram(1)),
        "Program error",
        "op " + op + " negative",
      );
    }

    // OP_STOREP_F through an OP_ADDRESS of a grown edict writes it
    qcvm.prCode = statementCode([
      { op: OP_ADDRESS, a: ENT, b: FLD, c: OUT },
      { op: OP_STOREP_F, a: 43, b: OUT, c: 0 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    qcvm.prGlobalsInt[ENT] = 30;
    qcvm.prGlobalsFloat[43] = 12.5;
    assertEqual(
      hostErrorOf(() => prExecuteProgram(1)),
      null,
      "store to edict 30",
    );
    assertEqual(sv.edicts?.[30]._fieldAccessor.getFloat(5), 12.5, "stored");

    // OP_STATE on a self past the allocated edicts
    qcvm.prCode = statementCode([{ op: OP_STATE, a: OUT, b: FLD, c: 0 }, {
      op: OP_DONE,
      a: 0,
      b: 0,
      c: 0,
    }]);
    qcvm.prGlobalStruct.self = 50;
    assertEqual(
      hostErrorOf(() => prExecuteProgram(1)),
      null,
      "OP_STATE below max_edicts",
    );
    qcvm.prGlobalStruct.self = 64;
    assertEqual(
      hostErrorOf(() => prExecuteProgram(1)),
      "Program error",
      "OP_STATE at max_edicts",
    );

    assertEqual(sv.numEdicts, 4, "num_edicts unchanged");
  } finally {
    restore();
  }
});

Deno.test("SV_Move returns its own trace, clipped to the nearest entity", () => {
  const restore = saveVM();

  try {
    const [, near, far] = setupWorld(4);
    for (const [ent, x] of [[near, 100], [far, 200]] as const) {
      ent.free = false;
      ent.v.solid = SOLID_BBOX;
      ent.v.origin[0] = x;
      ent.v.mins.fill(-8);
      ent.v.maxs.fill(8);
      svLinkEdict(sv.world, ent, false);
    }

    const zero = new Float32Array(3);
    const start = new Float32Array([0, 0, 0]);
    const end = new Float32Array([300, 0, 0]);
    const first = svMoveInto(
      sv.world,
      start,
      zero,
      zero,
      end,
      MOVE_NORMAL,
      null,
      new Trace(),
    );
    assertEqual(first.ent, near, "hit the near box");
    assertEqual(first.endpos[0] < 100, true, "stopped before the near box");
    assertEqual(first.plane.normal[0], -1, "plane normal");

    const back = new Float32Array([150, 0, 0]);
    const second = svMoveInto(
      sv.world,
      back,
      zero,
      zero,
      end,
      MOVE_NORMAL,
      null,
      new Trace(),
    );
    assertEqual(second.ent, far, "second trace hit the far box");
    assertEqual(second !== first, true, "new trace object");
    assertEqual(first.ent, near, "first trace unchanged");
    assertEqual(first.endpos[0] < 100, true, "first endpos unchanged");

    const clear = svMoveInto(
      sv.world,
      start,
      zero,
      zero,
      new Float32Array([0, 50, 0]),
      MOVE_NORMAL,
      null,
      new Trace(),
    );
    assertEqual(clear.fraction, 1, "unobstructed");
    assertEqual(clear.ent, null, "no entity");
  } finally {
    restore();
  }
});

function expectHostError(action: () => void, message: string) {
  let caught: unknown = null;
  try {
    action();
  } catch (error) {
    caught = error;
  }

  assert(
    caught instanceof Error && caught.message === "Host_Error: " + message,
    `expected Host_Error ${message}, got ${caught}`,
  );
}

Deno.test("map and QuakeC errors that Ironwail made recoverable use Host_Error", () => {
  withSavedServer(() => {
    sv.active = false; // no server to shut down
    const [ent] = prAllocEdicts(1, ENTVARS_COUNT);
    expectHostError(
      () => svStartSound(ent, 0, "x.wav", -1, 1),
      "SV_StartSound: volume = -1",
    );
    expectHostError(
      () => svStartSound(ent, 0, "x.wav", 255, 5),
      "SV_StartSound: attenuation = 5",
    );
    expectHostError(
      () => svStartSound(ent, 256, "x.wav", 255, 1),
      "SV_StartSound: channel = 256",
    );
  });
});

Deno.test("Room_RunFrame ends the room on any error, shutting the server down", () => {
  withSavedServer(() => {
    svs.maxclients = 0;
    svs.clients = [];

    sv.active = true;
    assert(Room_RunFrame(() => {}) === false, "a clean frame keeps the room");

    // sysError or a JavaScript error mid-frame leaves sv.active set
    sv.active = true;
    assert(
      Room_RunFrame(() => {
        throw new Error("Sys_Error: test");
      }) === true,
      "a throw ends the room",
    );
    assertEqual(sv.active, false, "the server was shut down");

    // hostError has already shut the server down before throwing
    sv.active = true;
    assert(
      Room_RunFrame(() => {
        sv.active = false;
        throw new Error("Host_Error: test");
      }) === true,
      "a Host_Error ends the room",
    );

    // a level change that fails leaves the server inactive without a throw
    sv.active = true;
    assert(
      Room_RunFrame(() => {
        sv.active = false;
      }) === true,
      "an inactive server ends the room",
    );
  });
});
