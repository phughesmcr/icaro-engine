// A client program built against FTE's or DarkPlaces' CSQC header
// (src/vm/layout.ts): its system globals and fields are where its
// compiler put them, and the engine finds them by name.

import { assert, assertEqual, assertThrows } from "../support/assert.ts";
import * as common from "../../src/console/print.ts";
import {
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
  OP_ADDRESS,
  OP_CALL1,
  OP_DONE,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STOREP_F,
} from "../../src/vm/opcodes.ts";
import {
  edAlloc,
  edFindFieldOffset,
  edFindFunctionIndex,
} from "../../src/vm/edict.ts";
import {
  prAllocClientEdicts,
  prLoadClientProgs,
  prLoadProgs,
} from "../../src/vm/progs_init.ts";
import { pfFixme } from "../../src/vm/builtins/core.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { pfSleep, prThreadsRun } from "../../src/vm/thread.ts";
import {
  prHeaderKind,
  PROGHEADER_CRC_DP_CSQC,
  PROGHEADER_CRC_FTE_CSQC,
} from "../../src/vm/layout.ts";
import {
  clQcvm,
  prClearProgs,
  prGlobalStruct,
  prProfile,
  prSwitchQCVM,
  qcvm,
} from "../../src/vm/progs.ts";
import { prEdictToProg } from "../../src/vm/edict_mem.ts";
import { ENTVARS_COUNT } from "../../src/vm/entvars.ts";
import { ProgsWriter } from "../support/synthetic_progs.ts";

const printed: string[] = [];
common.conSetPrintFunctions(
  (fmt, ...args) => {
    let i = 0;
    printed.push(String(fmt).replace(/%[si]/g, () => String(args[i++])));
  },
  () => {},
);

const CRC = 5927;
const CANARY = 0x5ca1ab1e;
// progdefs.h: where the profile's header puts what the engine reads
const NQ_NEXTTHINK = 46;
const NQ_ORIGIN = 10;
const NQ_MODEL = 29;

/** The system globals layoutProgs declares */
type SystemGlobal = "time" | "v_forward" | "self" | "frametime" | "other";

/**
 * A csprogs whose globals and fields are in an order of their own. Its main
 * writes nextthink, origin_y and a field of its own on self, and copies time
 * to result. `lacks` leaves a global out.
 */
function layoutProgs(
  crc: number,
  { lacks = [], wrongType = false }: {
    lacks?: readonly SystemGlobal[];
    wrongType?: boolean;
  } = {},
) {
  const p = new ProgsWriter();
  // fields: out of order, and the std ones nowhere near their offsets
  p.field("custom", ev_float, 3);
  p.field("nextthink", ev_float, 7);
  p.field("origin", ev_vector, 20);
  p.field("origin_x", ev_float, 20);
  p.field("origin_y", ev_float, 21);
  p.field("origin_z", ev_float, 22);
  p.field("frame", ev_float, 9);
  // a std name of another type isn't the engine's field
  p.field("model", wrongType ? ev_float : ev_string, 10);
  p.field("think", ev_function, 11);

  const fieldGlobal = (name: string, ofs: number) => {
    const g = p.global("." + name, ev_field);
    p.globals.push({ ofs: g, int: ofs });
    return g;
  };
  const customField = fieldGlobal("custom", 3);
  // a second def of the same global (as a vector's `_x`): relocated once
  p.globaldefs.push({
    type: ev_field,
    ofs: customField,
    name: p.string(".custom2"),
  });
  const nextthinkField = fieldGlobal("nextthink", 7);
  const originYField = fieldGlobal("origin_y", 21);

  // the system globals, in the order a header of its own would declare them
  // 0 for one it lacks
  const globals: Record<SystemGlobal, number> = {
    time: 0,
    v_forward: 0,
    self: 0,
    frametime: 0,
    other: 0,
  };
  const declare = (name: SystemGlobal, type: number, size = 1) => {
    if (!lacks.includes(name)) globals[name] = p.global(name, type, size);
  };
  declare("time", ev_float);
  declare("v_forward", ev_vector, 3);
  declare("self", ev_entity);
  declare("frametime", ev_float);
  declare("other", ev_entity);

  const result = p.global("result", ev_float);
  const pointer = p.global("pointer");
  const five = p.float(5);
  const seven = p.float(7);
  const nine = p.float(9);

  p.function("main", {}, () => [
    [OP_ADDRESS, globals.self, nextthinkField, pointer],
    [OP_STOREP_F, five, pointer],
    [OP_ADDRESS, globals.self, originYField, pointer],
    [OP_STOREP_F, seven, pointer],
    [OP_ADDRESS, globals.self, customField, pointer],
    [OP_STOREP_F, nine, pointer],
    [OP_STORE_F, globals.time, result],
    [OP_DONE],
  ]);
  return { data: p.build({ crc, entityfields: 40 }), globals, result };
}

/** Loads data into the client's VM, which is active for body */
function inClient(
  data: ArrayBuffer,
  body: (loaded: boolean) => void,
): void {
  const saved = prProfile.headerCrc;
  prProfile.headerCrc = CRC;
  printed.length = 0;
  prSwitchQCVM(clQcvm);
  try {
    const loaded = prLoadClientProgs(data, "csprogs.dat");
    // as an accepted program's (clLoadCSProgsFrom)
    if (loaded === true) prAllocClientEdicts();
    return body(loaded);
  } finally {
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    prProfile.headerCrc = saved;
  }
}

Deno.test("a header kind is known by its CRC", () => {
  assertEqual(prHeaderKind(CRC, CRC), "profile", "the profile's");
  assertEqual(prHeaderKind(PROGHEADER_CRC_FTE_CSQC, CRC), "fte", "FTE's");
  assertEqual(prHeaderKind(PROGHEADER_CRC_DP_CSQC, CRC), "dp", "DarkPlaces'");
  assertEqual(prHeaderKind(54730, CRC), null, "QuakeWorld's");
  assertEqual(prHeaderKind(10020, CRC), null, "MenuQC's");
  assertEqual(prHeaderKind(60055, CRC), "fte", "a mod's own system defs");
});

for (
  const [crc, kind] of [[22390, "fte"], [52195, "dp"]] as const
) {
  Deno.test(`a ${kind} header's system fields and globals are found by name`, () => {
    const progs = layoutProgs(crc);
    inClient(progs.data, (loaded) => {
      assertEqual(loaded, true, "loads");
      assertEqual(qcvm.prHeaderKind, kind, "kind");
      assert(
        (qcvm.progs?.entityfields ?? 0) >= ENTVARS_COUNT,
        "room for EntVars",
      );

      // fields: the std ones at EntVars' offsets, the program's own after
      assertEqual(edFindFieldOffset("nextthink"), NQ_NEXTTHINK, "nextthink");
      assertEqual(edFindFieldOffset("origin"), NQ_ORIGIN, "origin");
      assertEqual(edFindFieldOffset("origin_z"), NQ_ORIGIN + 2, "origin_z");
      assertEqual(edFindFieldOffset("model"), NQ_MODEL, "model");
      assert(edFindFieldOffset("custom") >= ENTVARS_COUNT, "custom");

      // the NQ offsets of the globals hold canaries the engine must not touch
      const ints = qcvm.prGlobalsInt;
      for (let i = 28; i < 92; i++) ints[i] = CANARY;
      const ent = edAlloc();
      const struct = prGlobalStruct();
      struct.self = prEdictToProg(ent);
      struct.time = 12.5;
      struct.frametime = 0.25;
      struct.v_forward.set([1, 2, 3]);
      assertEqual(qcvm.prGlobalsFloat[progs.globals.time], 12.5, "time");
      assertEqual(qcvm.prGlobalsFloat[progs.globals.frametime], 0.25, "dt");
      assertEqual(
        qcvm.prGlobalsFloat[progs.globals.v_forward + 2],
        3,
        "v_forward",
      );
      assertEqual(ints[progs.globals.self], prEdictToProg(ent), "self");
      assertEqual(struct.self, prEdictToProg(ent), "self read back");

      // a program's writes through its own field offsets reach EntVars
      prExecuteProgram(edFindFunctionIndex("main"));
      assertEqual(ent.v.nextthink, 5, "nextthink");
      assertEqual(ent.v.origin[1], 7, "origin_y");
      assertEqual(
        ent._fieldAccessor.getFloat(edFindFieldOffset("custom")),
        9,
        "custom",
      );
      assertEqual(qcvm.prGlobalsFloat[progs.result], 12.5, "time read");

      for (let i = 28; i < 92; i++) {
        assertEqual(ints[i], CANARY, `the NQ global ${i} was touched`);
      }
    });
  });
}

Deno.test("a std field name of another type is the program's own field", () => {
  inClient(layoutProgs(22390, { wrongType: true }).data, (loaded) => {
    assertEqual(loaded, true, "loads");
    assert(edFindFieldOffset("model") >= ENTVARS_COUNT, "moved past EntVars");
    const ed = edAlloc();
    assertEqual(ed.v.model, 0, "EntVars' model is not the program's float");
  });
});

Deno.test("a global the header lacks is a spare slot", () => {
  const progs = layoutProgs(52195, { lacks: ["v_forward", "frametime"] });
  inClient(progs.data, (loaded) => {
    assertEqual(loaded, true, "loads");
    const ints = qcvm.prGlobalsInt;
    for (let i = 28; i < 92; i++) ints[i] = CANARY;
    const struct = prGlobalStruct();
    struct.v_forward.set([4, 5, 6]);
    struct.frametime = 0.5;
    assertEqual(struct.v_forward[1], 5, "the spare slot holds a vector");
    assertEqual(struct.frametime, 0.5, "and a float");
    for (let i = 28; i < 92; i++) {
      assertEqual(ints[i], CANARY, `the NQ global ${i} was touched`);
    }
    assertEqual(
      qcvm.prGlobalsFloat[progs.globals.time],
      0,
      "the program's own are not written",
    );
  });
});

Deno.test("a header without self or time is refused", () => {
  for (const name of ["self", "time"] as const) {
    const progs = layoutProgs(22390, { lacks: [name] });
    // main reads the one it lacks, so the file is built without main's use
    inClient(progs.data, (loaded) => {
      assertEqual(loaded, false, `no ${name}`);
      assertEqual(qcvm.progs, null, `${name}: unloaded`);
    });
    assert(printed.join("").includes(`no global ${name}`), name);
  }
});

Deno.test("only the client takes FTE's and DarkPlaces' headers", () => {
  const data = layoutProgs(22390).data;
  assertThrows(
    () => {
      const saved = prProfile.headerCrc;
      prProfile.headerCrc = CRC;
      try {
        prLoadProgs(data);
      } finally {
        prProfile.headerCrc = saved;
      }
    },
    /system vars have been modified/,
    "the server",
  );
});

Deno.test("a thread wakes with the self and time of a header of its own", () => {
  const p = new ProgsWriter();
  p.field("nextthink", ev_float, 7);
  const time = p.global("time", ev_float);
  const self = p.global("self", ev_entity);
  p.global("other", ev_entity);
  const seen = p.global("seen", ev_entity);
  const half = p.float(0.5);
  const sleep = p.builtin("sleep", 212);
  const sleeper = p.function("sleeper", {}, () => [
    [OP_STORE_F, half, 4],
    [OP_CALL1, sleep],
    [OP_STORE_ENT, self, seen],
    [OP_DONE],
  ]);
  void time;
  inClient(p.build({ crc: 52195, entityfields: 40 }), (loaded) => {
    assertEqual(loaded, true, "loads");
    qcvm.prBuiltins = new Array(256).fill(pfFixme);
    qcvm.prBuiltins[212] = pfSleep;
    qcvm.prNumbuiltins = 256;
    const ints = qcvm.prGlobalsInt;
    for (let i = 28; i < 92; i++) ints[i] = CANARY;
    const struct = prGlobalStruct();
    const first = edAlloc();
    const second = edAlloc();
    struct.self = prEdictToProg(first);
    struct.time = 20;
    prExecuteProgram(edFindFunctionIndex("sleeper"));
    assertEqual(ints[seen], 0, "the rest waits");
    struct.self = prEdictToProg(second);
    struct.time = 20.5;
    prThreadsRun();
    assertEqual(ints[seen], prEdictToProg(first), "with the self it slept as");
    assertEqual(struct.self, prEdictToProg(second), "and puts the caller back");
    void sleeper;
    for (let i = 28; i < 92; i++) {
      assertEqual(ints[i], CANARY, `the NQ global ${i} was touched`);
    }
  });
});
