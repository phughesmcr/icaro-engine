// edict.ts, edict_text.ts and edict_mem.ts: edicts, their lookup and indices, and edParseGlobals.

import { assertEqual, assertThrows } from "../support/assert.ts";
import {
  edAlloc,
  edFindField,
  edFindFieldOffset,
  edFindFunction,
  edFindGlobal,
  edFree,
} from "../../src/vm/edict.ts";
import {
  edNewString,
  edParseEdict,
  edParseEpair,
  edParseGlobals,
  edPrintEdictF,
  edWrite,
  edWriteGlobals,
} from "../../src/vm/edict_text.ts";
import { prAllocEdicts, prLoadProgs } from "../../src/vm/progs_init.ts";
import {
  edPrint,
  prGlobalString,
  prGlobalStringNoContents,
  prUglyValueString,
  prValueString,
} from "../../src/vm/value_print.ts";
import {
  clQcvm,
  prNewEdictTable,
  progsDeps,
  prSwitchQCVM,
  qcvm,
} from "../../src/vm/progs.ts";
import { prEdictNum, prNumForEdict } from "../../src/vm/edict_mem.ts";
import { prGetString, prSetStringsData } from "../../src/vm/progs_strings.ts";
import * as pr from "../../src/vm/progs_strings.ts";
import { newServer, serverState } from "../support/server_state.ts";
// registers the effect keys' hook
import "../../src/server/builtins/particles.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  DFunction,
  ev_ext_integer,
  ev_field,
  ev_float,
  ev_function,
  ev_pointer,
  ev_vector,
} from "../../src/vm/opcodes.ts";
import type { Server } from "../../src/server/state.ts";
import { zeroedGlobals, zeroedWords } from "../support/vm_words.ts";
import { clearLink, insertLinkBefore, Link } from "../../src/sim/link.ts";
import { cmdTokenizeString } from "../../src/console/cmd.ts";
import * as common from "../../src/console/print.ts";
import "../../src/server/physics.ts";
import "../../src/host/startup.ts";
await import("../support/server_calls.ts");

Deno.test("ED_Alloc never reuses reserved client edicts", () => {
  const oldSV = serverState.sv;
  const server = newServer({
    maxEdicts: 10,
    numEdicts: 6,
    time: 10,
    reservedEdicts: 5, // the world and 4 clients
    edicts: prAllocEdicts(10, 105, 10),
  });

  server.edicts[2].free = true;
  server.edicts[2].freetime = 0;
  server.edicts[5].free = true;
  server.edicts[5].freetime = 0;

  try {
    serverState.sv = server;

    const allocated = edAlloc();
    if (allocated.index !== 5) {
      throw new Error(`expected edict 5, got ${allocated.index}`);
    }
    if (server.edicts[2].free !== true) {
      throw new Error("reserved client edict 2 was reused");
    }
    if (server.edicts[5].free) {
      throw new Error("allocated edict 5 was not activated");
    }
    if (server.numEdicts !== 6) {
      throw new Error(`expected 6 edicts, got ${server.numEdicts}`);
    }
  } finally {
    serverState.sv = oldSV;
  }
});

// String table: "\0alpha\0beta\0alpha\0"
const strings = new TextEncoder().encode("\0alpha\0beta\0alpha\0");

const ALPHA = 1, BETA = 7, ALPHA2 = 12;

function def(sName: number, ofs: number): DDef {
  const d = new DDef();
  d.sName = sName;
  d.ofs = ofs;
  return d;
}

function func(sName: number): DFunction {
  const f = new DFunction();
  f.sName = sName;
  return f;
}

Deno.test("ED_Find* give the first def of a name and follow a reloaded progs", () => {
  const old = {
    fields: qcvm.prFielddefs,
    globals: qcvm.prGlobaldefs,
    functions: qcvm.prFunctions,
    strings: qcvm.prStringsData,
  };

  try {
    pr.prSetStringsData(strings);
    qcvm.prFielddefs = [def(BETA, 10), def(ALPHA, 20), def(ALPHA2, 30)];
    qcvm.prGlobaldefs = [def(BETA, 10), def(ALPHA, 20), def(ALPHA2, 30)];
    const functions = [func(BETA), func(ALPHA), func(ALPHA2)];
    qcvm.prFunctions = functions;

    if (edFindField("alpha")?.ofs !== 20) {
      throw new Error("field: first duplicate must win");
    }
    if (edFindField("beta")?.ofs !== 10) throw new Error("field beta");
    if (edFindField("gamma") !== null) {
      throw new Error("field: a missing name gives null");
    }
    if (edFindGlobal("alpha")?.ofs !== 20) {
      throw new Error("global: first duplicate must win");
    }
    if (edFindGlobal("gamma") !== null) {
      throw new Error("global: a missing name gives null");
    }
    if (edFindFunction("alpha") !== functions[1]) {
      throw new Error("function: first duplicate must win");
    }
    if (edFindFunction("gamma") !== null) {
      throw new Error("function: a missing name gives null");
    }

    // a new progs replaces the tables
    qcvm.prFielddefs = [def(ALPHA, 99)];
    if (edFindField("alpha")?.ofs !== 99) {
      throw new Error("field index went stale after a reload");
    }
    if (edFindField("beta") !== null) {
      throw new Error("stale field index still finds beta");
    }
  } finally {
    pr.prSetStringsData(old.strings);
    qcvm.prFielddefs = old.fields;
    qcvm.prGlobaldefs = old.globals;
    qcvm.prFunctions = old.functions;
  }
});

// Assertions on pr_edict.c's null results and the locals around them: names
// the lookups and parsers find or miss, the "angle" key hack, when edAlloc
// reuses a freed edict, and a missing progs.dat.
// string table offsets
const STRINGS = "\0angles\0origin\0g\0fn\0";

const S_ANGLES = 1;

const S_ORIGIN = 8;

const S_G = 15;

const S_FN = 17;

// Runs fn on a progs with two vector fields, one float global and one
// function, then restores the VM. fn gets what was printed.
function withVM(fn: (printed: string[]) => void): void {
  const saved = {
    prFielddefs: qcvm.prFielddefs,
    prFunctions: qcvm.prFunctions,
    prGlobaldefs: qcvm.prGlobaldefs,
    prGlobals: qcvm.prGlobals,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStringsData: qcvm.prStringsData,
    sv: serverState.sv,
  };
  const printed: string[] = [];
  common.conSetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    prSetStringsData(new TextEncoder().encode(STRINGS));
    qcvm.prFielddefs = [
      { type: 0, ofs: 0, sName: 0 },
      { type: ev_vector, ofs: 1, sName: S_ANGLES },
      { type: ev_vector, ofs: 4, sName: S_ORIGIN },
    ];
    qcvm.prGlobaldefs = [{ type: ev_float, ofs: 28, sName: S_G }];
    qcvm.prFunctions = [func(0), func(S_FN)];
    qcvm.prGlobals = zeroedWords(32);
    qcvm.prGlobals.setFloat(28, 2);
    fn(printed);
  } finally {
    prSetStringsData(saved.prStringsData);
    qcvm.prFielddefs = saved.prFielddefs;
    qcvm.prFunctions = saved.prFunctions;
    qcvm.prGlobaldefs = saved.prGlobaldefs;
    qcvm.prGlobals = saved.prGlobals;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    serverState.sv = saved.sv;
    common.conSetPrintFunctions(null, null);
  }
}

Deno.test("ED_FindFieldOffset gives a field's offset, or -1 without one", () => {
  withVM(() => {
    assertEqual(edFindFieldOffset("nope_field"), -1, "missing");
    assertEqual(edFindFieldOffset("origin"), 4, "origin");
  });
});

Deno.test("values of a type the engine can't show print as a bad type", () => {
  withVM(() => {
    const ed = prAllocEdicts(1, 8)[0];
    const show = (type: number) =>
      prValueString(type, ed._fieldAccessor, 0) + "|" +
      prUglyValueString(type, ed._fieldAccessor, 0);
    assertEqual(show(ev_pointer), "pointer|bad type 7", "pointer");
    assertEqual(show(9 | DEF_SAVEGLOBAL), "bad type 9|bad type 9", "unknown");
  });
});

Deno.test("PR_GlobalString and PR_GlobalStringNoContents mark an unknown offset", () => {
  withVM(() => {
    assertEqual(prGlobalString(5), "5(???)".padEnd(20) + " ", "unknown");
    assertEqual(
      prGlobalStringNoContents(5),
      "5(???)".padEnd(20) + " ",
      "unknown, no contents",
    );
    assertEqual(
      prGlobalString(28),
      "28(g)  2.0".padEnd(20) + " ",
      "known",
    );
    assertEqual(
      prGlobalStringNoContents(28),
      "28(g)".padEnd(20) + " ",
      "known, no contents",
    );
  });
});

Deno.test("ED_ParseEpair finds field and function names or returns false", () => {
  withVM((printed) => {
    const ed = prAllocEdicts(1, 8)[0];
    assertEqual(
      edParseEpair(
        ed._fieldAccessor,
        { type: ev_field, ofs: 0, sName: 0 },
        "nope",
      ),
      false,
      "field",
    );
    assertEqual(
      edParseEpair(
        ed._fieldAccessor,
        { type: ev_function, ofs: 0, sName: 0 },
        "nope",
      ),
      false,
      "function",
    );
    assertEqual(
      edParseEpair(
        ed._fieldAccessor,
        { type: ev_function, ofs: 0, sName: 0 },
        "fn",
      ),
      true,
      "known function",
    );
    assertEqual(ed._fieldAccessor.getInt32(0), 1, "function number");
    // a field value is the global that holds the field's offset
    qcvm.prGlobalsInt = new Int32Array([0, 0, 0, 0, 123]);
    assertEqual(
      edParseEpair(
        ed._fieldAccessor,
        { type: ev_field, ofs: 1, sName: 0 },
        "origin",
      ),
      true,
      "known field",
    );
    assertEqual(ed._fieldAccessor.getInt32(1), 123, "field value");
    assertEqual(
      printed.join("|"),
      "Can't find field %s\n nope|Can't find function %s\n nope",
      "messages",
    );
  });
});

Deno.test("ED_ParseGlobals raises a Host_Error when a known global fails to parse", () => {
  withVM(() => {
    qcvm.prGlobaldefs = [{ type: ev_function, ofs: 0, sName: S_G }];
    const errors: string[] = [];
    const oldHostError = progsDeps.hostError;
    progsDeps.hostError = (message) => {
      errors.push(message);
      throw new Error("host error");
    };
    try {
      try {
        edParseGlobals('"g" "nope" }');
      } catch (e) {
        if (!(e instanceof Error) || e.message !== "host error") throw e;
      }
      assertEqual(errors.join("|"), "ED_ParseGlobals: parse error", "error");
    } finally {
      progsDeps.hostError = oldHostError;
    }
  });
});

Deno.test('ED_ParseEdict turns "angle" into a yaw and leaves the next key alone', () => {
  withVM(() => {
    const edicts = prAllocEdicts(2, 8);
    serverState.sv = newServer({ edicts, numEdicts: edicts.length });
    const ent = edicts[1];
    edParseEdict('"angle" "90" "origin" "1 2 3" }', ent);
    const f = (ofs: number) => ent._fieldAccessor.getFloat(ofs);
    assertEqual([f(1), f(2), f(3)].join(" "), "0 90 0", "angles");
    assertEqual([f(4), f(5), f(6)].join(" "), "1 2 3", "origin");
    assertEqual(ent.free, false, "in use");

    edParseEdict("}", ent);
    assertEqual(ent.free, true, "an empty dictionary frees the edict");
  });
});

Deno.test("ED_Alloc reuses a freed edict only after half a second", () => {
  withVM(() => {
    const edicts = prAllocEdicts(8, 8, 8);
    const fake = newServer({
      edicts,
      numEdicts: 4,
      maxEdicts: 8,
      time: 10,
      reservedEdicts: 2,
    });
    serverState.sv = fake;
    edicts[2].free = true;
    edicts[2].freetime = 9.8; // too recent
    edicts[3].free = true;
    edicts[3].freetime = 9;
    assertEqual(edAlloc(), edicts[3], "reused");
    assertEqual(edicts[3].free, false, "cleared");
    assertEqual(fake.numEdicts, 4, "no growth");
    assertEqual(edAlloc(), edicts[4], "appended");
    assertEqual(fake.numEdicts, 5, "grown");
  });
});

Deno.test("PR_LoadProgs raises a Sys_Error when progs.dat is missing", () => {
  const consoleError = console.error;
  console.error = () => {};
  try {
    let message = null;
    try {
      prLoadProgs(null);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    assertEqual(message, "PR_LoadProgs: couldn't load progs.dat", "error");
  } finally {
    console.error = consoleError;
  }
});

// ED_ParseGlobals returns the text after the globals block (Ironwail), so
// hostLoadgameF can go on to parse the edicts from there.
Deno.test("ED_ParseGlobals returns the text after the closing brace", () => {
  const printed: string[] = [];
  common.conSetPrintFunctions(
    (fmt, ...args) => printed.push(fmt.replace("%s", String(args[0]))),
    () => {},
  );
  try {
    // no global defs: every key is reported and skipped
    const rest = edParseGlobals('"a" "1"\n"b" "x } y"\n}\n{ "c" "d" }');
    assertEqual(rest?.trim(), '{ "c" "d" }', "rest");
    assertEqual(
      printed.join(""),
      "'a' is not a global\n'b' is not a global\n",
      "unknown keys",
    );
  } finally {
    common.conSetPrintFunctions(null, null);
  }
});

Deno.test("ED_ParseGlobals raises a Host_Error on EOF or a } in the value position", () => {
  const errors: string[] = [];
  const oldHostError = progsDeps.hostError;
  progsDeps.hostError = (message) => {
    errors.push(message);
    throw new Error("host error");
  };
  common.conSetPrintFunctions(() => {}, () => {});
  try {
    for (const text of ['"a" "1"\n', '"a"\n', '"a" }\n']) {
      assertThrows(
        () => edParseGlobals(text),
        /^host error$/,
        `Host_Error for ${JSON.stringify(text)}`,
      );
    }

    assertEqual(
      errors.join("|"),
      "ED_ParseEntity: EOF without closing brace|ED_ParseEntity: EOF without closing brace|ED_ParseEntity: closing brace without data",
      "errors",
    );
  } finally {
    progsDeps.hostError = oldHostError;
    common.conSetPrintFunctions(null, null);
  }
});

Deno.test("prEdictNum grows a table over its block, and raises Host_Error as prNumForEdict does", () => {
  const oldProgsSV = serverState.sv;
  const errors: string[] = [];
  const oldHostError = progsDeps.hostError;
  progsDeps.hostError = (message) => {
    errors.push(message);
    throw new Error("Host_Error: " + message);
  };

  try {
    // the records view rows of one block; rows past it are the edict's own
    const grown = prAllocEdicts(2, 5, 10);
    serverState.sv = newServer({
      numEdicts: 2,
      maxEdicts: 12,
      edicts: grown,
    });
    assertEqual(grown.block.capacity, 10, "capacity rows");
    grown[1]._fieldAccessor.setFloat(4, 7);
    assertEqual(grown.block.floats[1 * 5 + 4], 7, "row 1");
    prEdictNum(11); // grows the records to 12
    grown[9]._fieldAccessor.setInt32(0, 3);
    assertEqual(grown.block.ints[9 * 5], 3, "a grown edict's row");
    assertEqual(
      grown[10]._fieldBuffer === grown.block.ints.buffer,
      false,
      "own",
    );
    assertEqual(grown[11]._fieldAccessor._length, 5, "own words");
    assertEqual(grown.block.floats[0], 0, "the world's row untouched");

    const edicts = prAllocEdicts(2, 105);
    serverState.sv = newServer({ numEdicts: 1, maxEdicts: 2, edicts });

    let threw = false;
    try {
      prEdictNum(2);
    } catch {
      threw = true;
    }

    assertEqual(threw, true, "prEdictNum threw");
    assertEqual(errors[0], "prEdictNum: bad number 2", "prEdictNum message");

    threw = false;
    try {
      prNumForEdict(edicts[1]);
    } catch {
      threw = true;
    }

    assertEqual(threw, true, "prNumForEdict threw");
    assertEqual(
      errors[1],
      "prNumForEdict: bad pointer",
      "prNumForEdict message",
    );
  } finally {
    progsDeps.hostError = oldHostError;
    serverState.sv = oldProgsSV;
  }
});

Deno.test("ED_Free unlinks the edict from the area node list", () => {
  const oldSV = serverState.sv;
  const edicts = prAllocEdicts(4, 105);
  const head = new Link();
  clearLink(head);

  try {
    serverState.sv = newServer({
      time: 5,
      numEdicts: 4,
      maxEdicts: 4,
      edicts,
    });
    insertLinkBefore(edicts[2].area, head);
    assertEqual(head.next, edicts[2].area, "linked before free");

    edFree(edicts[2]);

    assertEqual(head.next, head, "list empty after free");
    assertEqual(edicts[2].free, true, "edict freed");
    edFree(edicts[3]); // never linked: must not throw
  } finally {
    serverState.sv = oldSV;
  }
});

Deno.test("ED_NewString keeps bytes >= 0x80 as single bytes", () => {
  const oldStrings = qcvm.prStringsData;

  try {
    prSetStringsData(new Uint8Array([0]));
    const gold = "\xc7\xef\xec\xe4\\nx";
    const ofs = edNewString(gold);
    assertEqual(prGetString(ofs), "\xc7\xef\xec\xe4\nx", "round trip");
    assertEqual(qcvm.prStringsSize, 1 + 6 + 1, "one byte per character");
  } finally {
    prSetStringsData(oldStrings);
  }
});

Deno.test("ED_NewString grows the string table geometrically and keeps earlier offsets", () => {
  const oldStrings = qcvm.prStringsData;

  try {
    prSetStringsData(new Uint8Array([0, 0x41, 0]));
    const offsets = [];
    let reallocations = 0;
    let buffer = qcvm.prStringsData;
    for (let i = 0; i < 1000; i++) {
      offsets.push(edNewString("str" + i));
      if (qcvm.prStringsData !== buffer) {
        reallocations++;
        buffer = qcvm.prStringsData;
      }
    }

    assertEqual(prGetString(1), "A", "original strings survive growth");
    for (let i = 0; i < offsets.length; i++) {
      assertEqual(prGetString(offsets[i]), "str" + i, "string " + i);
    }
    assertEqual(
      offsets[1],
      offsets[0] + "str0".length + 1,
      "strings are packed",
    );
    assertEqual(
      reallocations <= 14,
      true,
      "reallocations are logarithmic, got " + reallocations,
    );
    assertEqual(
      prGetString(qcvm.prStringsSize),
      "",
      "spare capacity reads as empty",
    );
  } finally {
    prSetStringsData(oldStrings);
  }
});

Deno.test("a string read again is what its bytes are now", () => {
  const old = { strings: qcvm.prStringsData, tempOfs: qcvm.prStringTempOfs };

  try {
    const temps = pr.STRINGTEMP_BUFFERS * pr.STRINGTEMP_LENGTH;
    prSetStringsData(new Uint8Array(temps));
    qcvm.prStringTempOfs = 0;

    // more strings than are remembered, in buffers used over and over
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 5000; i++) {
        const ofs = pr.prSetTempString("str" + i);
        assertEqual(prGetString(ofs), "str" + i, "a temp string");
        assertEqual(prGetString(ofs), "str" + i, "and again");
      }
    }

    const zoned = pr.prZoneString("first");
    assertEqual(prGetString(zoned), "first", "zoned");
    pr.prUnzoneString(zoned);
    assertEqual(prGetString(zoned), "", "freed");
    assertEqual(pr.prZoneString("other"), zoned, "the block is used again");
    assertEqual(prGetString(zoned), "other", "its new string");
    qcvm.prStringsData[zoned] = 0xef;
    assertEqual(prGetString(zoned), "\xefther", "a byte written in place");
    assertEqual(prGetString(zoned + 1), "ther", "from inside a string");

    const long = "x".repeat(500);
    const ofs = pr.prSetTempString(long + "a");
    assertEqual(prGetString(ofs), long + "a", "a long string");
    qcvm.prStringsData[ofs + 500] = 0x62;
    assertEqual(prGetString(ofs), long + "b", "a long string changed");
  } finally {
    pr.prClearZoneStrings();
    prSetStringsData(old.strings);
    qcvm.prStringTempOfs = old.tempOfs;
  }
});

// id's prUglyValueString writes "%f", and edParseEpair reads it with atof
Deno.test("saved floats are written as %f and read back", () => {
  const accessor = prAllocEdicts(1, 105)[0]._fieldAccessor;
  const cases: [value: number, text: string][] = [
    [0.1, "0.100000"],
    [1e-7, "0.000000"],
    [100, "100.000000"],
    [-0, "-0.000000"],
    [Infinity, "inf"],
    [-Infinity, "-inf"],
  ];
  const def = Object.assign(new DDef(), { type: ev_float });
  for (const [value, text] of cases) {
    accessor.setFloat(0, value);
    assertEqual(prUglyValueString(ev_float, accessor, 0), text, "written");
    edParseEpair(accessor, def, text);
    const back = value === 1e-7 ? 0 : Math.fround(value);
    assertEqual(Object.is(accessor.getFloat(0), back), true, "read " + text);
  }
});

Deno.test("a savegame keeps effect numbers for progs without the fields", () => {
  withVM(() => {
    const edicts = prAllocEdicts(3, 8);
    serverState.sv = newServer({ edicts, numEdicts: edicts.length });
    edParseEdict('"traileffectnum" "3" "emiteffectnum" "4" }', edicts[1]);
    const lines: string[] = [];
    qcvm.prFielddefs = [{ type: 0, ofs: 0, sName: 0 }];
    edWrite(lines, edicts[1]);
    assertEqual(
      lines.join(" "),
      '{ "traileffectnum" "3" "emiteffectnum" "4" }',
      "written",
    );
    edParseEdict(lines.slice(1).join("\n"), edicts[2]);
    assertEqual(edicts[2].traileffectnum, 3, "read back");
    assertEqual(edicts[2].emiteffectnum, 4, "read back");
  });
});

// QSS's and FTEQW's PR_UglyValueString write ev_integer as "%i" and their
// type_size counts one slot for it, so ED_Write keeps it
Deno.test("an integer field survives write and parse, and one of an unknown type is left out", () => {
  withVM((printed) => {
    prSetStringsData(new TextEncoder().encode("\0score\0odd\0"));
    qcvm.prFielddefs = [
      { type: 0, ofs: 0, sName: 0 },
      { type: ev_ext_integer, ofs: 6, sName: 1 },
      { type: 9, ofs: 7, sName: 7 },
    ];
    const edicts = prAllocEdicts(3, 8);
    serverState.sv = newServer({ edicts, numEdicts: edicts.length });

    // -5, and a pattern that is a NaN as a float
    for (const value of [-5, 0x7fc00001, 7]) {
      edicts[1]._fieldAccessor.setInt32(6, value);
      const lines: string[] = [];
      edWrite(lines, edicts[1]);
      assertEqual(lines.join(" "), '{ "score" "' + value + '" }', "written");
      edParseEdict(lines.slice(1).join("\n"), edicts[2]);
      assertEqual(edicts[2]._fieldAccessor.getInt32(6), value, "read back");
    }

    // a field of a type no EType has is left out of a save and of ED_Print,
    // as Ironwail does
    edicts[1]._fieldAccessor.setInt32(6, 0);
    edicts[1]._fieldAccessor.setInt32(7, 1);
    const lines: string[] = [];
    edWrite(lines, edicts[1]);
    assertEqual(lines.join(" "), "{ }", "unknown type written");
    printed.length = 0;
    edPrint(edicts[1]);
    assertEqual(
      printed.some((l) => l.includes("odd")),
      false,
      "unknown printed",
    );

    // ED_Print shows the integer
    edicts[1]._fieldAccessor.setInt32(6, -5);
    printed.length = 0;
    edPrint(edicts[1]);
    assertEqual(
      printed.some((l) => l.includes("score") && l.includes("-5")),
      true,
      "printed",
    );
  });
});

Deno.test("an integer is printed as %i and read as atoi", () => {
  withVM(() => {
    const accessor = prAllocEdicts(1, 8)[0]._fieldAccessor;
    const def = Object.assign(new DDef(), { type: ev_ext_integer, ofs: 2 });
    accessor.setInt32(2, -7);
    assertEqual(prValueString(ev_ext_integer, accessor, 2), "-7", "value");
    assertEqual(prUglyValueString(ev_ext_integer, accessor, 2), "-7", "ugly");
    const cases: [text: string, value: number][] = [
      ["+5", 5],
      [" 12", 12],
      ["5.9", 5],
      ["abc", 0],
      ["", 0],
      ["4294967295", -1],
      ["2147483648", -2147483648],
    ];
    for (const [text, value] of cases) {
      accessor.setInt32(2, 99);
      edParseEpair(accessor, def, text);
      assertEqual(accessor.getInt32(2), value, "read " + text);
    }
  });
});

// QSS's and FTEQW's ED_WriteGlobals save integer globals too
Deno.test("an integer global is saved and read back", () => {
  withVM(() => {
    prSetStringsData(new TextEncoder().encode("\0count\0"));
    const globals = prAllocEdicts(1, 8)[0]._fieldAccessor;
    qcvm.prGlobals = globals;
    qcvm.prGlobaldefs = [{
      type: ev_ext_integer | DEF_SAVEGLOBAL,
      ofs: 3,
      sName: 1,
    }];
    globals.setInt32(3, -123456);
    const lines: string[] = [];
    edWriteGlobals(lines);
    assertEqual(lines.join(" "), '{ "count" "-123456" }', "written");

    globals.setInt32(3, 0);
    edParseGlobals(lines.slice(1).join("\n"));
    assertEqual(globals.getInt32(3), -123456, "read back");
  });
});

/**
 * A server table of `capacity` rows, as svSpawnServer makes one: slots 0
 * (world) and 1 (the one client) taken, numEdicts 2. fn gets the table and a
 * clock to set sv.time with.
 */
function withSlots(
  capacity: number,
  fn: (table: Server, at: (time: number) => void) => void,
): void {
  const oldSV = serverState.sv;
  const table = newServer({
    edicts: prAllocEdicts(capacity, 105, capacity),
    numEdicts: 2,
    maxEdicts: capacity,
    reservedEdicts: 2,
  });
  serverState.sv = table;
  try {
    return fn(table, (time) => table.time = time);
  } finally {
    serverState.sv = oldSV;
  }
}

Deno.test("ED_Alloc: a freed edict is reused at once in the first 2 s, else after 0.5 s", () => {
  withSlots(16, (table, at) => {
    at(1);
    const e = edAlloc();
    assertEqual(e.index, 2, "appended after the client");
    edFree(e);
    assertEqual(edAlloc(), e, "reused at once while freetime < 2");

    at(10);
    edFree(e);
    at(10.5);
    assertEqual(edAlloc().index, 3, "0.5 s on, still vetoed: appended");
    at(10.51);
    assertEqual(edAlloc(), e, "past 0.5 s, reused");
    assertEqual(table.numEdicts, 4, "no growth for the reuse");
  });
});

Deno.test("ED_Alloc: a reused edict keeps what isn't a field, and its fields are zeroed", () => {
  withSlots(16, (_table, at) => {
    at(1);
    const e = edAlloc();
    e.v.health = 50;
    edFree(e);
    e.baseline.modelindex = 7;
    e.numLeafs = 3;
    assertEqual(edAlloc(), e, "reused");
    assertEqual(e.v.health, 0, "fields zeroed (ED_ClearEdict)");
    assertEqual(e.baseline.modelindex, 7, "baseline kept");
    assertEqual(e.numLeafs, 3, "leafs kept");
  });
});

Deno.test("ED_Free twice: the second only moves freetime, and the slot stays free", () => {
  withSlots(16, (_table, at) => {
    at(1);
    const e = edAlloc();
    at(3);
    edFree(e);
    at(5);
    edFree(e);
    assertEqual(e.freetime, 5, "freetime from the second");
    assertEqual(e.free, true, "free");
    at(5.4);
    assertEqual(edAlloc().index, 3, "the second free's time vetoes it");
  });
});

Deno.test("ED_Alloc: never past numEdicts, and the error at max_edicts", () => {
  withSlots(32, (table, at) => {
    // churn: free every third edict at times the veto passes or doesn't
    const live = [];
    for (let step = 0; step < 200; step++) {
      at(2 + step * 0.1);
      if (step % 3 === 2 && live.length > 0) {
        edFree(live.splice(step % live.length, 1)[0]);
        continue;
      }
      const before = table.numEdicts;
      if (before === table.maxEdicts) break; // the rest is below
      const e = edAlloc();
      assertEqual(e.index <= before, true, `step ${step}: ${e.index}`);
      assertEqual(e.index >= 2, true, `step ${step}: reserved`);
      live.push(e);
    }
    // fill the rest, then one more is the error
    const errors: string[] = [];
    const oldHostError = progsDeps.hostError;
    progsDeps.hostError = (m) => {
      errors.push(m);
      throw new Error(m);
    };
    try {
      at(1000);
      for (let i = 0; i < 64 && errors.length === 0; i++) {
        try {
          edAlloc();
        } catch (e) {
          if (errors.length === 0) throw e;
        }
      }
    } finally {
      progsDeps.hostError = oldHostError;
    }
    assertEqual(errors[0], "ED_Alloc: no free edicts (max_edicts is 32)");
    assertEqual(table.numEdicts, 32, "full");
  });
});

// CSQC's delay runs on the program's time, not the server's
Deno.test("ED_Alloc in CSQC times the reuse delay by the program's time", () => {
  const oldSV = serverState.sv;
  const oldTable = clQcvm.edictTable;
  const oldGlobals = clQcvm.prGlobalStruct;
  const table = {
    ...prNewEdictTable(),
    edicts: prAllocEdicts(1, 105, 8),
    numEdicts: 1,
    maxEdicts: 8,
  };
  const globals = zeroedGlobals();
  globals.time = 10;
  serverState.sv = newServer({ time: 1e9 }); // a server clock far past the delay
  clQcvm.edictTable = table;
  clQcvm.prGlobalStruct = globals;
  prSwitchQCVM(clQcvm);
  try {
    const e = edAlloc();
    assertEqual(e.index, 1, "appended after the world");
    edFree(e);
    assertEqual(e.freetime, 10, "freed at the program's time");
    globals.time = 10.5;
    assertEqual(edAlloc().index, 2, "0.5 s on, still vetoed: appended");
    globals.time = 10.51;
    assertEqual(edAlloc(), e, "past 0.5 s, reused");
  } finally {
    prSwitchQCVM(null);
    clQcvm.edictTable = oldTable;
    clQcvm.prGlobalStruct = oldGlobals;
    serverState.sv = oldSV;
  }
});

// id's ED_PrintEdict_f checks only the number's top; Ironwail's and
// Quakespasm-Spiked's also refuse a negative one
Deno.test("the edict command refuses a number outside the edicts", () => {
  const oldSV = serverState.sv;
  const printed: string[] = [];
  const oldHostError = progsDeps.hostError;
  progsDeps.hostError = (message) => {
    throw new Error("Host_Error: " + message);
  };
  common.conSetPrintFunctions((fmt) => printed.push(fmt), () => {});
  try {
    serverState.sv = newServer({
      numEdicts: 3,
      maxEdicts: 3,
      edicts: prAllocEdicts(3, 5),
    });
    for (const arg of ["-1", "-100", "3", "99"]) {
      printed.length = 0;
      cmdTokenizeString("edict " + arg);
      edPrintEdictF();
      assertEqual(printed.join(), "Bad edict number\n", arg);
    }
  } finally {
    common.conSetPrintFunctions(null, null);
    progsDeps.hostError = oldHostError;
    serverState.sv = oldSV;
  }
});
