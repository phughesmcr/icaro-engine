// exec.ts: the QuakeC interpreter's opcodes and addresses.

import { assert, assertExists } from "../support/assert.ts";
import { prExecuteProgram, prOpName, prRunError } from "../../src/vm/exec.ts";
import { Edict, PRBadEdictError } from "../../src/vm/edict_mem.ts";
import { newServer, serverState } from "../support/server_state.ts";
import {
  type Builtin,
  prGlobalStruct,
  progsDeps,
  prProfile,
  qcvm,
} from "../../src/vm/progs.ts";
import {
  prGetString,
  prSetStringsData,
  prSetTempString,
  prZoneString,
} from "../../src/vm/progs_strings.ts";
import {
  DFunction,
  ev_entity,
  ev_float,
  ev_function,
  ev_string,
  OP_ADD_F,
  OP_ADD_I,
  OP_ADD_PIW,
  OP_ADDRESS,
  OP_CALL0,
  OP_CALL1,
  OP_CASE,
  OP_CASERANGE,
  OP_CONV_ITOF,
  OP_DIV_I,
  OP_DONE,
  OP_EQ_S,
  OP_GLOBALADDRESS,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  OP_LOAD_I64,
  OP_LOADP_C,
  OP_LOADP_F,
  OP_LOADP_I,
  OP_LOADP_I64,
  OP_LOADP_U8,
  OP_LOADP_V,
  OP_LT,
  OP_MUL_F,
  OP_MUL_I,
  OP_MUL_V,
  OP_NE_S,
  OP_POP,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_I,
  OP_STORE_S,
  OP_STOREF_F,
  OP_STOREF_I64,
  OP_STOREF_V,
  OP_STOREP_C,
  OP_STOREP_F,
  OP_STOREP_I,
  OP_STOREP_V,
  OP_SUB_I,
  OP_SWITCH_I,
  OP_THINKTIME,
} from "../../src/vm/opcodes.ts";
import * as pr_comp from "../../src/vm/opcodes.ts";
import { ss_active, ss_loading } from "../../src/sim/edict_constants.ts";
import * as common from "../../src/console/print.ts";
import { prLoadProgs } from "../../src/vm/progs_init.ts";
import {
  type BuildOptions,
  ProgsWriter,
  type Statement,
  statementCode,
} from "../support/synthetic_progs.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
import {
  pfMemalloc,
  pfMemcpy,
  pfMemfill8,
  pfMemfree,
  pfMemgetval,
  pfMemptradd,
  pfMemsetval,
} from "../../src/vm/builtins/memalloc.ts";
import {
  prHeapAlloc,
  prPtrCheckVector,
  prPtrGetInt,
  prPtrGetU8,
  prPtrSetInt,
  prPtrSetU8,
  PTR_GLOBALS,
  PTR_HEAP,
} from "../../src/vm/pointer.ts";
import {
  MAX_THREADS,
  prThreadsClear,
  prThreadsLoad,
  prThreadsRun,
  prThreadsSave,
} from "../../src/vm/thread.ts";
import { pfFixme } from "../../src/vm/builtins/core.ts";
import { prInitBuiltins } from "../../src/server/builtins/server_builtins.ts";

await import("../support/server_calls.ts");

function expectHostError(action: () => void, expectedMessage: string): void {
  const sentinel = new Error("Host_Error sentinel");
  let actualMessage: string | null = null;
  let caught: unknown = null;

  const oldHostError = progsDeps.hostError;
  progsDeps.hostError = (message) => {
    actualMessage = message;
    throw sentinel;
  };

  try {
    action();
  } catch (error) {
    caught = error;
  } finally {
    progsDeps.hostError = oldHostError;
  }

  if (caught !== sentinel) {
    throw new Error(`expected Host_Error sentinel, got ${caught}`);
  }
  if (actualMessage !== expectedMessage) {
    throw new Error(`expected ${expectedMessage}, got ${actualMessage}`);
  }
}

Deno.test("QuakeC runtime failures use Host_Error", () => {
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldCode = qcvm.prCode;
  const oldXStatement = qcvm.prXstatement;

  try {
    qcvm.prCode = statementCode([{ op: 0, a: 0, b: 0, c: 0 }]);
    qcvm.prXstatement = 0;
    expectHostError(
      () => prRunError("bad opcode 99"),
      "Program error",
    );

    qcvm.prGlobalStruct = zeroedGlobals();
    expectHostError(
      () => prExecuteProgram(0),
      "PR_ExecuteProgram: NULL function",
    );
  } finally {
    qcvm.prGlobalStruct = oldGlobalStruct;
    qcvm.prCode = oldCode;
    qcvm.prXstatement = oldXStatement;
  }
});

const opcodes = new Map<string, unknown>(Object.entries(pr_comp));

/** A function bound to builtin `number` */
function boundTo(number: number): DFunction {
  return Object.assign(new DFunction(), { firstStatement: -number });
}

// The interpreter switches (exec.ts for id's opcodes and the hot FTE ones,
// exec_ext.ts for the rest of FTE's) use integer literals for their case
// labels (V8 only builds a jump table for those), each with its OP_ name in a
// comment. Check every label against opcodes.ts, so a renumbered opcode can't
// go unnoticed.
function switchCases(file: string, head: RegExp): string[] {
  const source = Deno.readTextFileSync(
    new URL("../../src/vm/" + file, import.meta.url),
  );

  // the body of the switch, by brace matching. The patterns allow any
  // spacing, so they hold with or without deno fmt's layout
  const at = source.search(head);
  if (at < 0) {
    throw new Error(file + ": interpreter switch not found");
  }
  const open = source.indexOf("{", at);
  let depth = 0, close = open;
  for (; close < source.length; close++) {
    if (source[close] === "{") depth++;
    else if (source[close] === "}" && --depth === 0) break;
  }

  const body = source.slice(open, close);

  // every case must be an integer literal labelled with its OP_ name
  const cases = (body.match(/^\s*case\b[^\n]*/gm) ?? []).map((l) => l.trim());
  const found: string[] = [];
  for (const line of cases) {
    const m = /^case (\d+):\s*\{?\s*\/\/ (OPX?_\w+)/.exec(line);
    if (m === null) {
      throw new Error(`case without an OP_ label: ${line}`);
    }
    const want = opcodes.get(m[2]);
    if (want !== Number(m[1])) {
      throw new Error(`case ${m[1]} is labelled ${m[2]}, which is ${want}`);
    }
    found.push(m[2]);
  }
  return found;
}

// what a progs with FTE's opcodes may not use: refused when it loads
// (prExtendStatements)
const REFUSED = new Set([
  "OP_CSTATE",
  "OP_CWSTATE",
  "OP_GADDRESS",
  "OP_UNUSED",
  "OP_PUSH",
  "OP_POP",
]);

Deno.test("the interpreter's case labels match the OP_ constants in pr_comp.ts", () => {
  const seen = new Set();
  for (
    const name of [
      ...switchCases("exec.ts", /switch\s*\(\s*code\[\s*o\s*\]\s*\)/),
      ...switchCases("exec_ext.ts", /switch\s*\(\s*op\s*\)/),
    ]
  ) {
    if (seen.has(name)) {
      throw new Error(`${name} has two cases`);
    }
    seen.add(name);
  }

  // and every opcode opcodes.ts defines must have one, or be refused at load
  for (const name of Object.keys(pr_comp)) {
    if (name.startsWith("OP_") && !seen.has(name) && !REFUSED.has(name)) {
      throw new Error(`${name} has no case in the interpreter switch`);
    }
  }
  for (const name of REFUSED) {
    if (seen.has(name)) {
      throw new Error(`${name} is refused at load but has a case`);
    }
  }
});

// OP_EQ_S and OP_NE_S compare the table bytes. strcmp over prGetString
// gives the reference result for every pair, including offsets outside the table.
Deno.test("OP_EQ_S and OP_NE_S compare strings in the table", () => {
  const saved = {
    prFunctions: qcvm.prFunctions,
    prStringsData: qcvm.prStringsData,
    prCode: qcvm.prCode,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prTrace: qcvm.prTrace,
    prXfunction: qcvm.prXfunction,
    prXstatement: qcvm.prXstatement,
  };
  const text = ["", "a", "ab", "abc", "abd", "b", "\xe9", "e", "abc"];
  const bytes: number[] = [];
  const offsets = [];
  for (const s of text) {
    offsets.push(bytes.length);
    for (let i = 0; i < s.length; i++) {
      bytes.push(s.charCodeAt(i));
    }
    bytes.push(0);
  }

  // a string running to the end of the table with no NUL, and bad offsets
  const unterminated = bytes.length;
  bytes.push(0x61, 0x62);
  offsets.push(unterminated, -4, bytes.length, bytes.length + 50);

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const gf = new Float32Array(globalsBuffer);
  const gi = new Int32Array(globalsBuffer);
  const fn = new DFunction();

  try {
    qcvm.prFunctions = [new DFunction(), fn];
    prSetStringsData(new Uint8Array(bytes));
    qcvm.prGlobalsFloat = gf;
    qcvm.prGlobalsInt = gi;
    qcvm.prTrace = false;
    qcvm.prCode = statementCode([
      { op: OP_EQ_S, a: 30, b: 31, c: 32 },
      { op: OP_NE_S, a: 30, b: 31, c: 33 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);

    const str = (o: number) => {
      let r = "";
      if (o < 0 || o >= bytes.length) return r;
      for (let i = o; i < bytes.length && bytes[i] !== 0; i++) {
        r += String.fromCharCode(bytes[i]);
      }
      return r;
    };

    const cmp = (a: string, b: string) => {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) {
        const d = a.charCodeAt(i) - b.charCodeAt(i);
        if (d !== 0) return d < 0 ? -1 : 1;
      }

      return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
    };

    for (const a of offsets) {
      for (const b of offsets) {
        gi[30] = a;
        gi[31] = b;
        prExecuteProgram(1);
        const c = cmp(str(a), str(b));
        if (gf[32] !== (c === 0 ? 1 : 0)) {
          throw new Error(`EQ_S ${a} ${b}: got ${gf[32]}`);
        }
        if (gf[33] !== c) {
          throw new Error(`NE_S ${a} ${b}: got ${gf[33]}, want ${c}`);
        }
      }
    }
  } finally {
    qcvm.prFunctions = saved.prFunctions;
    prSetStringsData(saved.prStringsData);
    qcvm.prCode = saved.prCode;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prTrace = saved.prTrace;
    qcvm.prXfunction = saved.prXfunction;
    qcvm.prXstatement = saved.prXstatement;
  }
});

Deno.test("OP_ADDRESS rejects assignments to the active world entity", () => {
  const oldFunctions = qcvm.prFunctions;
  const oldStringsData = qcvm.prStringsData;
  const oldCode = qcvm.prCode;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldTrace = qcvm.prTrace;
  const oldXFunction = qcvm.prXfunction;
  const oldXStatement = qcvm.prXstatement;
  const oldSV = serverState.sv;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const server = newServer({
    active: true,
    state: ss_loading,
    edicts: [new Edict(0, 8), new Edict(1, 8)],
  });
  const testFunction = new DFunction();

  const entityGlobal = 28;
  const fieldGlobal = 29;
  const addressGlobal = 30;
  globalsInt[entityGlobal] = 0;
  globalsInt[fieldGlobal] = 7;

  try {
    qcvm.prFunctions = [new DFunction(), testFunction];
    prSetStringsData(new Uint8Array([0]));
    qcvm.prCode = statementCode([
      { op: OP_ADDRESS, a: entityGlobal, b: fieldGlobal, c: addressGlobal },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    qcvm.prGlobalsFloat = globalsFloat;
    qcvm.prGlobalsInt = globalsInt;
    serverState.sv = server;

    prExecuteProgram(1);
    if (globalsInt[addressGlobal] !== 7) {
      throw new Error("world address was blocked while the server was loading");
    }

    server.state = ss_active;
    globalsInt[entityGlobal] = 1;
    globalsInt[addressGlobal] = 0;
    prExecuteProgram(1);
    if (globalsInt[addressGlobal] !== ((1 << 16) | 7)) {
      throw new Error("active non-world address was blocked");
    }

    globalsInt[entityGlobal] = 0;
    globalsInt[addressGlobal] = 0x12345678;
    const sentinel = new Error("Host_Error sentinel");
    let hostMessage = null;
    let caught = null;
    const oldHostError = progsDeps.hostError;
    progsDeps.hostError = (message) => {
      hostMessage = message;
      throw sentinel;
    };

    try {
      prExecuteProgram(1);
    } catch (error) {
      caught = error;
    } finally {
      progsDeps.hostError = oldHostError;
    }

    if (caught !== sentinel) {
      throw new Error(`expected Host_Error sentinel, got ${caught}`);
    }
    if (hostMessage !== "Program error") {
      throw new Error(`expected Program error, got ${hostMessage}`);
    }
    if (globalsInt[addressGlobal] !== 0x12345678) {
      throw new Error("active world address was written before the error");
    }
  } finally {
    qcvm.prFunctions = oldFunctions;
    prSetStringsData(oldStringsData);
    qcvm.prCode = oldCode;
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    qcvm.prTrace = oldTrace;
    qcvm.prXfunction = oldXFunction;
    qcvm.prXstatement = oldXStatement;
    serverState.sv = oldSV;
  }
});

/**
 * Loads p as the server's progs, runs body with what the console printed, and
 * puts back the VM's functions and statements
 */
function withProgs(
  p: ProgsWriter,
  body: (printed: string[]) => void,
  options: Partial<BuildOptions> = {},
): void {
  const CRC = 5927;
  const saved = {
    crc: prProfile.headerCrc,
    functions: qcvm.prFunctions,
    code: qcvm.prCode,
    xstatement: qcvm.prXstatement,
    sv: serverState.sv,
  };
  const printed: string[] = [];
  common.conSetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(p.build({ crc: CRC, ...options }));
    serverState.sv = newServer({
      edicts: [],
      numEdicts: 0,
      maxEdicts: 0,
      state: 0,
    });
    body(printed);
  } finally {
    common.conSetPrintFunctions(null, null);
    prProfile.headerCrc = saved.crc;
    qcvm.prFunctions = saved.functions;
    qcvm.prCode = saved.code;
    qcvm.prXstatement = saved.xstatement;
    serverState.sv = saved.sv;
  }
}

// id's OP_CALL checks only for function 0; FTEQW's execloop.h checks the
// table's end too
Deno.test("OP_CALL of a function number outside the table is a PR_RunError", () => {
  const p = new ProgsWriter();
  const callers: Record<string, number> = {};
  for (
    const [name, value] of [["nullfn", 0], ["badfn", 99], [
      "negfn",
      -1,
    ]] as const
  ) {
    const ofs = p.global(name, ev_function);
    p.globals.push({ ofs, int: value });
    callers[name] = p.function("call_" + name, {}, () => [
      [OP_CALL0, ofs],
      [OP_DONE],
    ]).number;
  }

  withProgs(p, (printed) => {
    for (
      const [name, message] of [
        ["nullfn", "NULL function"],
        ["badfn", "bad function number 99"],
        ["negfn", "bad function number -1"],
      ]
    ) {
      printed.length = 0;
      expectHostError(() => prExecuteProgram(callers[name]), "Program error");
      const out = printed.join("\n");
      assert(out.includes(message), name + ": " + out);
      assert(out.includes("(" + name + ")"), name + " statement: " + out);
    }
  });
});

Deno.test("PR_ExecuteProgram of a negative function number is a NULL function", () => {
  const p = new ProgsWriter();
  p.function("f", {}, () => [[OP_DONE]]);
  withProgs(p, () => {
    for (const fnum of [-1, -5, 2, 1000]) {
      expectHostError(
        () => prExecuteProgram(fnum),
        "PR_ExecuteProgram: NULL function",
      );
    }
  });
});

Deno.test("a NULL function with a self that names no edict is still a Host_Error", () => {
  const p = new ProgsWriter();
  p.function("f", {}, () => [[OP_DONE]]);
  withProgs(p, () => {
    for (const self of [-1, 5, 1 << 20]) {
      prGlobalStruct().self = self;
      expectHostError(
        () => prExecuteProgram(0),
        "PR_ExecuteProgram: NULL function",
      );
    }
    prGlobalStruct().self = 0;
  });
});

// PR_EnterFunction's stack overflow ran PR_StackTrace one frame past the stack
// and died with a TypeError before Host_Error
Deno.test("runaway recursion is a stack overflow PR_RunError, not a TypeError", () => {
  const p = new ProgsWriter();
  const recg = p.int(0);
  const rec = p.function("rec", {}, () => [
    [OP_CALL0, recg],
    [OP_DONE],
  ]);
  p.globals.push({ ofs: recg, int: rec.number });

  withProgs(p, (printed) => {
    expectHostError(() => prExecuteProgram(rec.number), "Program error");
    const out = printed.join("\n");
    assert(out.includes("stack overflow"), out);
    assert(out.includes("rec"), "stack trace: " + out);
    assert(qcvm.prDepth === 0, "stack dumped");
    // the frames left behind don't stop the next call
    qcvm.localstackUsed = 0;
    expectHostError(() => prExecuteProgram(rec.number), "Program error");
  });
});

// a function with no OP_DONE runs off the end of the statements
Deno.test("running off the end of the statements still reports the error", () => {
  const p = new ProgsWriter();
  const x = p.float(1);
  // traced runs unterminated, the last function, with traceon: the trace
  // has no statement to print either
  const traceon = p.builtin("traceon", 29);
  const traced = p.function("traced", {}, () => [
    [OP_CALL0, traceon],
    [OP_GOTO, 1],
  ]);
  const f = p.function("unterminated", {}, () => [[OP_ADD_F, x, x, x]]);
  withProgs(p, (printed) => {
    prInitBuiltins();
    for (
      const [fn, name] of [[f, "unterminated"], [traced, "traced"]] as const
    ) {
      printed.length = 0;
      expectHostError(() => prExecuteProgram(fn.number), "Program error");
      const out = printed.join("\n");
      assert(out.includes("Bad opcode undefined"), out);
      assert(out.includes(name), "stack trace: " + out);
    }
  });
});

// Quakespasm-Spiked pr_exec.c PR_ExecuteProgram: 0x10000000 statements
Deno.test("a loop of more than 0x1000000 statements finishes", () => {
  const p = new ProgsWriter();
  const count = p.float(0);
  const one = p.float(1);
  const limit = p.float(0x600000); // three statements a count
  const below = p.float(0);
  const f = p.function("big", {}, () => [
    [OP_ADD_F, count, one, count],
    [OP_LT, count, limit, below],
    [OP_IF, below, -2],
    [OP_DONE],
  ]);

  withProgs(p, () => {
    prExecuteProgram(f.number);
    assert(qcvm.prGlobalsFloat[count] === 0x600000, "loop ran out");
  });
});

// WinQuake/pr_exec.c OP_MUL_V adds floats: 2^24 + 1 + 1 stays 2^24
Deno.test("OP_MUL_V rounds each product and sum to float32", () => {
  const p = new ProgsWriter();
  const a = p.float(16777216);
  p.float(1);
  p.float(1);
  const b = p.float(1);
  p.float(1);
  p.float(1);
  const dot = p.float(0);
  const f = p.function("dot", {}, () => [[OP_MUL_V, a, b, dot], [OP_DONE]]);

  withProgs(p, () => {
    prExecuteProgram(f.number);
    assert(qcvm.prGlobalsFloat[dot] === 16777216, "rounded as it adds");
  });
});

// FTEQW's version 7: the statements and defs are 16 or 32 bits wide, and the
// opcodes past id's are FTE's
Deno.test("a version 7 progs runs FTE's integer opcodes, at both widths", () => {
  for (const bits of [16, 32] as const) {
    const p = new ProgsWriter();
    const a = p.int(-7);
    const b = p.int(2);
    const sum = p.int(0);
    const diff = p.int(0);
    const prod = p.int(0);
    const quot = p.int(0);
    const copy = p.int(0);
    const asFloat = p.float(0);
    const f = p.function("ints", {}, () => [
      [OP_ADD_I, a, b, sum],
      [OP_SUB_I, a, b, diff],
      [OP_MUL_I, a, b, prod],
      [OP_DIV_I, a, b, quot],
      [OP_STORE_I, a, copy],
      [OP_CONV_ITOF, a, 0, asFloat],
      [OP_DONE],
    ]);

    withProgs(p, () => {
      assert(qcvm.progs?.version === 7, "version");
      assert(qcvm.progs?.bits === bits, "bits");
      prExecuteProgram(f.number);
      const gi = qcvm.prGlobalsInt;
      assert(gi[sum] === -5, bits + " sum");
      assert(gi[diff] === -9, bits + " diff");
      assert(gi[prod] === -14, bits + " product");
      assert(gi[quot] === -3, bits + " truncating quotient: " + gi[quot]);
      assert(gi[copy] === -7, bits + " store");
      assert(qcvm.prGlobalsFloat[asFloat] === -7, bits + " convert");
    }, { bits });
  }
});

Deno.test("a version 7 progs the VM can't run is refused when it loads", () => {
  const refuse = (
    p: ProgsWriter,
    options: Partial<BuildOptions>,
    message: string,
  ) => {
    expectHostError(
      () => withProgs(p, () => {}, options),
      message,
    );
  };
  const plain = () => {
    const p = new ProgsWriter();
    p.function("f", {}, () => [[OP_DONE]]);
    return p;
  };

  refuse(
    plain(),
    { bits: 16, secondary: 0x12345678 },
    "progs.dat is a version 7 progs this engine can't run (not FTE's)",
  );
  refuse(
    plain(),
    { bits: 16, compressed: 1 },
    "progs.dat has compressed blocks, which are not supported",
  );
  refuse(
    plain(),
    { version: 8 },
    "progs.dat has wrong version number (8 should be 6 or 7)",
  );

  // an opcode the VM has no meaning for, past the one it runs or refused
  // a 32-bit opcode is unsigned
  for (const op of [OP_POP, 282, 5000, 0x80000000]) {
    const p = new ProgsWriter();
    p.function("f", {}, () => [[op], [OP_DONE]]);
    refuse(
      p,
      { bits: 32 },
      "progs.dat statement 1: " +
        (op === OP_POP ?
          "opcode " + op + " is not supported" :
          "unknown opcode " + op),
    );
  }
});

// pointers are byte addresses over the globals, an edict's fields and the
// blocks memalloc made; every other number is an error
const RET = 1; // OFS_RETURN
const PARM0 = 4; // OFS_PARM0

Deno.test("pointer opcodes reach the globals and memalloc's blocks", () => {
  const p = new ProgsWriter();
  const zero = p.int(0);
  const one = p.int(1);
  const target = p.int(0);
  const value = p.int(1234);
  const ptr = p.int(0);
  const ptr2 = p.int(0);
  const readback = p.int(0);
  const size = p.int(64);
  const block = p.int(0);
  const byteValue = p.float(200);
  const byteIndex = p.float(1); // LOADP_C's index is a float
  const byteBack = p.float(0);
  const byteBack2 = p.int(0);
  const vec = p.global("vec", 0, 3);
  p.globals.push({ ofs: vec, float: 1 }, { ofs: vec + 1, float: 2 }, {
    ofs: vec + 2,
    float: 3,
  });
  const vecBack = p.global("vecback", 0, 3);
  const vecptr = p.int(0);
  const memalloc = p.builtin("memalloc", 384);
  const memfree = p.builtin("memfree", 385);
  const f = p.function("pointers", {}, () => [
    // a pointer to a global, written and read through
    [OP_GLOBALADDRESS, target, zero, ptr],
    [OP_STOREP_I, value, ptr, zero],
    [OP_LOADP_I, ptr, zero, readback],
    // the next word, by index: a pointer and an index in words
    [OP_ADD_PIW, ptr, one, ptr2],
    [OP_LOADP_I, ptr2, zero, byteBack2],
    // a heap block, as bytes and words
    [OP_STORE_I, size, PARM0],
    [OP_CALL1, memalloc],
    [OP_STORE_I, RET, block],
    [OP_STOREP_C, byteValue, block, one],
    [OP_LOADP_C, block, byteIndex, byteBack],
    // a vector through the block
    [OP_GLOBALADDRESS, vec, zero, vecptr],
    [OP_LOADP_V, vecptr, zero, vecBack],
    [OP_STORE_I, block, 4],
    [OP_CALL1, memfree],
    [OP_DONE],
  ]);

  withProgs(p, () => {
    prInitBuiltins();
    prExecuteProgram(f.number);
    const gi = qcvm.prGlobalsInt;
    assert(gi[target] === 1234, "stored through the pointer");
    assert(gi[readback] === 1234, "read through the pointer");
    assert(gi[ptr2] - gi[ptr] === 4, "an index counts words");
    assert(qcvm.prGlobalsFloat[byteBack] === 200, "a byte of the block");
    assert(
      qcvm.prGlobalsFloat[vecBack + 2] === 3 &&
        qcvm.prGlobalsFloat[vecBack] === 1,
      "a vector",
    );
    assert(gi[block] !== 0, "memalloc's block");
  }, { bits: 16 });
});

Deno.test("a pointer outside the memory a program owns is a PR_RunError", () => {
  const bad: [what: string, address: number][] = [
    ["null", 0],
    ["a negative address", -4],
    ["the end of the address space", 0x7fffffff],
    ["past the globals", 0x10000000 + 0x0ffffff0],
    ["an unknown region", 0x40000000],
    ["an edict that doesn't exist", 0x80000000 | 0x3fff0000],
    ["an unallocated heap block", 0x20000000 + 8],
  ];
  const kinds: [
    kind: string,
    build: (ptr: number, zero: number, out: number) => Statement,
  ][] = [
    ["LOADP_I", (ptr, zero, out) => [OP_LOADP_I, ptr, zero, out]],
    ["LOADP_F", (ptr, zero, out) => [OP_LOADP_F, ptr, zero, out]],
    ["LOADP_C", (ptr, zero, out) => [OP_LOADP_C, ptr, zero, out]],
    ["LOADP_U8", (ptr, zero, out) => [OP_LOADP_U8, ptr, zero, out]],
    ["LOADP_V", (ptr, zero, out) => [OP_LOADP_V, ptr, zero, out]],
    ["LOADP_I64", (ptr, zero, out) => [OP_LOADP_I64, ptr, zero, out]],
    ["STOREP_I", (ptr, zero, out) => [OP_STOREP_I, out, ptr, zero]],
    ["STOREP_F", (ptr, _zero, out) => [OP_STOREP_F, out, ptr]],
    ["STOREP_C", (ptr, zero, out) => [OP_STOREP_C, out, ptr, zero]],
    ["STOREP_V", (ptr, zero, out) => [OP_STOREP_V, out, ptr, zero]],
    ["ADD_PIW", (ptr, zero, out) => [OP_ADD_PIW, ptr, zero, out]],
  ];
  for (const [kind, build] of kinds) {
    for (const [what, address] of bad) {
      if (kind === "ADD_PIW") continue; // forms an address, reads nothing
      const p = new ProgsWriter();
      const zero = p.int(0);
      const ptr = p.int(address);
      const out = p.global("out", 0, 3);
      const f = p.function("bad", {}, () => [build(ptr, zero, out), [OP_DONE]]);
      withProgs(p, (printed) => {
        printed.length = 0;
        expectHostError(
          () => prExecuteProgram(f.number),
          "Program error",
        );
        assert(
          /bad pointer (read|write)|edict -?\d+ is out of reach/.test(
            printed.join("\n"),
          ),
          kind + " " + what + ": " + printed.join("\n"),
        );
      }, { bits: 16 });
    }
  }
});

Deno.test("fork, sleep and abort run a call later, and end it", () => {
  const p = new ProgsWriter();
  const zero = p.float(0);
  const one = p.float(1);
  const half = p.float(0.5);
  const forked = p.float(0);
  const slept = p.float(0);
  const after = p.float(0);
  const nested = p.float(0);
  const fork = p.builtin("fork", 210);
  const sleep = p.builtin("sleep", 212);
  const abort = p.builtin("abort", 211);
  const ret = 1; // OFS_RETURN
  const parm0 = 4;

  // fork returns 0 to the caller and 1 to the thread
  const forker = p.function("forker", {}, () => [
    [OP_STORE_F, half, parm0],
    [OP_CALL1, fork],
    [OP_IF, ret, 3],
    [OP_STORE_F, one, after], // the caller's side
    [OP_DONE],
    [OP_STORE_F, one, forked], // the thread's side
    [OP_DONE],
  ]);
  const sleeper = p.function("sleeper", {}, () => [
    [OP_STORE_F, half, parm0],
    [OP_CALL1, sleep],
    [OP_STORE_F, one, slept],
    [OP_DONE],
  ]);
  const inner = p.function("inner", {}, () => [
    [OP_CALL1, abort],
    [OP_STORE_F, one, nested], // not reached
    [OP_DONE],
  ]);
  const outer = p.function("outer", {}, () => [
    [OP_CALL0, inner.global],
    [OP_STORE_F, one, nested], // not reached either
    [OP_DONE],
  ]);
  void zero;

  withProgs(p, () => {
    prInitBuiltins();
    const gf = qcvm.prGlobalsFloat;
    const globals = prGlobalStruct();
    globals.time = 10;

    prExecuteProgram(forker.number);
    assert(gf[after] === 1 && gf[forked] === 0, "the caller went on");
    prThreadsRun();
    assert(gf[forked] === 0, "not before its delay");
    globals.time = 10.6;
    prThreadsRun();
    assert(gf[forked] === 1, "the thread ran after it");
    assert(qcvm.prThreads.length === 0, "and is gone");

    globals.time = 20;
    prExecuteProgram(sleeper.number);
    assert(gf[slept] === 0, "the rest waits");
    globals.time = 20.4;
    prThreadsRun();
    assert(gf[slept] === 0, "still");
    globals.time = 20.5;
    prThreadsRun();
    assert(gf[slept] === 1, "then runs");

    prExecuteProgram(outer.number);
    assert(gf[nested] === 0, "abort ends the parents' statements too");
    assert(qcvm.prDepth === 0, "and leaves no frame");
  }, { bits: 16 });
});

// A thread that wakes, forks a long-delay copy and sleeps again must meet the
// cap: prThreadsRun parks the waiting threads while it runs, and the cap has
// to count them, not just the threads made during the run
Deno.test("the thread cap counts the threads a running thread leaves waiting", () => {
  const p = new ProgsWriter();
  const zero = p.float(0);
  const far = p.float(1000);
  const parm0 = 4;
  const fork = p.builtin("fork", 210);
  const sleep = p.builtin("sleep", 212);
  const waker = p.function("waker", {}, () => [
    [OP_STORE_F, zero, parm0],
    [OP_CALL1, sleep],
    // each time it wakes: a long-delay copy, then back to sleep
    [OP_STORE_F, far, parm0],
    [OP_CALL1, fork],
    [OP_STORE_F, zero, parm0],
    [OP_CALL1, sleep],
    [OP_DONE],
  ]);

  withProgs(p, (printed) => {
    prInitBuiltins();
    const globals = prGlobalStruct();
    globals.time = 10;
    prExecuteProgram(waker.number);
    assert(qcvm.prThreads.length === 1, "the waker sleeps");

    // the rest of the cap, waiting a long time
    const parked = qcvm.prThreads[0];
    for (let i = 1; i < MAX_THREADS; i++) {
      qcvm.prThreads.push({ ...parked, resumeTime: 1e9 });
    }
    qcvm.prThreads[0] = { ...parked, resumeTime: 10 };

    expectHostError(() => prThreadsRun(), "Program error");
    assert(printed.join("\n").includes("too many threads"), printed.join("\n"));
    assert(
      qcvm.prThreads.length <= MAX_THREADS,
      "the cap held: " + qcvm.prThreads.length,
    );
    qcvm.prThreads.length = 0;
  }, { bits: 16 });
});

Deno.test("OP_SWITCH_I jumps to the OP_CASE or OP_CASERANGE that holds its value", () => {
  const p = new ProgsWriter();
  const value = p.int(0);
  const five = p.int(5);
  const low = p.int(10);
  const high = p.int(20);
  const out = p.int(0);
  const ids = [p.int(1), p.int(2), p.int(3)];
  const f = p.function("switcher", {}, () => [
    [OP_SWITCH_I, value, 2],
    [OP_DONE],
    [OP_CASE, five, 4], // to statement 6
    [OP_CASERANGE, low, high, 5], // to statement 8
    [OP_GOTO, 7], // the default, statement 11
    [OP_DONE],
    [OP_STORE_I, ids[0], out],
    [OP_DONE],
    [OP_STORE_I, ids[1], out],
    [OP_DONE],
    [OP_DONE],
    [OP_STORE_I, ids[2], out],
    [OP_DONE],
  ]);

  for (const bits of [16, 32] as const) {
    withProgs(p, () => {
      const gi = qcvm.prGlobalsInt;
      for (const [v, want] of [[5, 1], [10, 2], [20, 2], [15, 2], [9, 3]]) {
        gi[out] = 0;
        gi[value] = v;
        prExecuteProgram(f.number);
        assert(gi[out] === want, bits + ": " + v + " went to " + gi[out]);
      }
    }, { bits });
  }
});

Deno.test("the memory builtins fill, copy and index a block, and refuse past the heap", () => {
  const p = new ProgsWriter();
  p.function("f", {}, () => [[OP_DONE]]);
  withProgs(p, () => {
    const gi = qcvm.prGlobalsInt;
    const gf = qcvm.prGlobalsFloat;
    const call = (fn: Builtin, argc: number) => {
      qcvm.prArgc = argc;
      fn();
    };

    gi[4] = 64; // parm0
    call(pfMemalloc, 1);
    const block = gi[1]; // OFS_RETURN
    assert(block !== 0, "allocated");

    // memfill8(dst, val, size)
    gi[4] = block;
    gi[7] = 0xab;
    gi[10] = 16;
    call(pfMemfill8, 3);
    gi[4] = block;
    gf[7] = 1;
    call(pfMemgetval, 2);
    assert(gi[1] === (0xabababab | 0), "filled: " + gi[1].toString(16));

    // memsetval, then memcpy of it to the block's second half
    gi[4] = block;
    gf[7] = 0;
    gi[10] = 77;
    call(pfMemsetval, 3);
    gi[4] = block; // dst
    gi[7] = block; // src
    gi[10] = 8;
    gi[13] = 0; // from the start
    gi[16] = 32; // to byte 32
    call(pfMemcpy, 5);
    gi[4] = block;
    gf[7] = 8;
    call(pfMemgetval, 2);
    assert(gi[1] === 77, "copied: " + gi[1]);

    // memptradd by whole words only
    gi[4] = block;
    gf[7] = 8;
    call(pfMemptradd, 2);
    assert(gi[1] === block + 8, "pointer add");
    gf[7] = 6;
    let failed = false;
    try {
      call(pfMemptradd, 2);
    } catch {
      failed = true;
    }
    assert(failed, "an offset that is not a word");

    // past the heap's end (a block's neighbours are the program's, as in FTE)
    gi[4] = block;
    gf[7] = 1 << 22; // 16 MiB on
    let failed2 = false;
    try {
      call(pfMemgetval, 2);
    } catch {
      failed2 = true;
    }
    assert(failed2, "read past the heap");

    gi[4] = block;
    call(pfMemfree, 1);
    assert(qcvm.prHeapBlocks.size === 0, "freed");
  }, { bits: 16 });
});

Deno.test("a pointer may reach the last word of its region, and no further", () => {
  const p = new ProgsWriter();
  p.function("f", {}, () => [[OP_DONE]]);
  withProgs(p, () => {
    const refused = (action: () => void, what: string) => {
      let caught: unknown = null;
      try {
        action();
      } catch (e) {
        caught = e;
      }
      assert(
        caught instanceof Error && /bad pointer/.test(caught.message),
        what,
      );
    };

    // the globals
    const end = PTR_GLOBALS + qcvm.prGlobalsInt.length * 4;
    prPtrSetInt(end - 4, 7);
    assert(prPtrGetInt(end - 4) === 7, "the last global");
    refused(() => prPtrGetInt(end), "one past the globals");
    refused(() => prPtrSetInt(end, 1), "a write one past the globals");
    prPtrCheckVector(end - 12, true);
    refused(() => prPtrCheckVector(end - 8, false), "a vector over the end");
    refused(() => prPtrGetInt(end - 2), "a word over the end");

    // the heap
    const block = prHeapAlloc(16);
    const top = PTR_HEAP + qcvm.prHeap.length;
    prPtrSetInt(top - 4, 9);
    assert(prPtrGetInt(top - 4) === 9, "the heap's last word");
    refused(() => prPtrGetInt(top), "one past the heap");
    refused(() => prPtrCheckVector(top - 8, true), "a vector over the heap");
    assert(prPtrGetU8(block) === 0, "a new block is zeroed");

    // a string of the program's is read-only
    assert(prPtrGetU8(1) === prPtrGetU8(1), "reads a string");
    refused(() => prPtrSetU8(1, 65), "a write to a program's string");
    refused(() => prPtrGetU8(qcvm.prStringsSize), "one past the strings");
  }, { bits: 16 });
});

Deno.test("a thread keeps the locals of every call it was in, recursion included", () => {
  const p = new ProgsWriter();
  const one = p.float(1);
  const two = p.float(2);
  const ten = p.float(10);
  const half = p.float(0.5);
  const cnt = p.float(0);
  const acc = p.float(0);
  const flag = p.float(0);
  const sleep = p.builtin("sleep", 212);
  const recg = p.int(0);
  const rec = p.function("rec", { locals: 1 }, ([r]) => [
    [OP_STORE_F, cnt, r],
    [OP_ADD_F, cnt, one, cnt],
    [OP_LT, cnt, two, flag],
    [OP_IFNOT, flag, 4],
    [OP_CALL0, recg],
    [OP_GOTO, 4],
    [OP_DONE],
    [OP_STORE_F, half, 4],
    [OP_CALL1, sleep],
    [OP_MUL_F, acc, ten, acc],
    [OP_ADD_F, acc, r, acc],
    [OP_DONE],
  ]);
  p.globals.push({ ofs: recg, int: rec.number });

  withProgs(p, () => {
    prInitBuiltins();
    const gf = qcvm.prGlobalsFloat;
    prGlobalStruct().time = 5;
    prExecuteProgram(rec.number);
    assert(gf[acc] === 0, "the call went to sleep");
    assert(qcvm.prDepth === 0, "and left no frame");

    // the locals the sleep call's frames held, not what the slot holds now
    gf[cnt] = 0;
    prGlobalStruct().time = 5.5;
    prThreadsRun();
    assert(gf[acc] === 10, "accumulated " + gf[acc]);
    assert(qcvm.prDepth === 0 && qcvm.localstackUsed === 0, "frames unwound");
  }, { bits: 16 });
});

// Quakespasm-Spiked and Ironwail run id's opcodes only; FTE's are version 7's
Deno.test("a version 6 progs has no opcode past id's", () => {
  const p = new ProgsWriter();
  const a = p.int(5);
  const b = p.int(0);
  const f = p.function("f", {}, () => [[OP_STORE_I, a, b], [OP_DONE]]);
  withProgs(p, (printed) => {
    expectHostError(() => prExecuteProgram(f.number), "Program error");
    assert(printed.join("\n").includes("Bad opcode 113"), printed.join("\n"));
    assert(qcvm.prGlobalsInt[b] === 0, "nothing was stored");
  });

  // and a version 7 progs does
  withProgs(p, () => {
    prExecuteProgram(f.number);
    assert(qcvm.prGlobalsInt[b] === 5, "stored");
  }, { bits: 16 });
});

Deno.test("abort returns its argument to the engine, and sleep returns 0", () => {
  const p = new ProgsWriter();
  const seven = p.float(7);
  const zero = p.float(0);
  const abort = p.builtin("abort", 211);
  const sleep = p.builtin("sleep", 212);
  const quit = p.function("quit", {}, () => [
    [OP_STORE_F, seven, 4],
    [OP_CALL1, abort],
    [OP_DONE],
  ]);
  const nap = p.function("nap", {}, () => [
    [OP_STORE_F, zero, 4],
    [OP_CALL1, sleep],
    [OP_DONE],
  ]);
  withProgs(p, () => {
    prInitBuiltins();
    prExecuteProgram(quit.number);
    assert(qcvm.prGlobalsFloat[1] === 7, "abort(7)");
    qcvm.prGlobalsFloat[1] = 3;
    prExecuteProgram(nap.number);
    assert(qcvm.prGlobalsFloat[1] === 0, "sleep");
    qcvm.prThreads.length = 0;
  }, { bits: 16 });
});

// FTEQW's PR_ExecuteProgram: a function whose first statement is negative is
// a builtin, and the engine's call runs it without a frame
Deno.test("PR_ExecuteProgram runs a function bound to a builtin", () => {
  const saved = {
    prFunctions: qcvm.prFunctions,
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
  };
  const depth = qcvm.prDepth;
  let ran = 0;
  try {
    qcvm.prFunctions = [new DFunction(), boundTo(2)];
    qcvm.prBuiltins = [pfFixme, pfFixme, () => {
      ran++;
      qcvm.prAbort = true; // as abort or sleep leave it
    }];
    qcvm.prNumbuiltins = 3;
    prExecuteProgram(1);
    assert(ran === 1, "the builtin ran " + ran + " times");
    assert(qcvm.prDepth === depth, "no frame left behind");
    assert(qcvm.prAbort === false, "the abort outlived the call");
  } finally {
    qcvm.prAbort = false;
    Object.assign(qcvm, saved);
  }
});

// The engine's call of a function bound to a builtin runs outside prRun's try,
// so it converts the engine's own errors to a PR_RunError itself
Deno.test("a bound builtin that throws a bad edict is a PR_RunError, not an uncaught throw", () => {
  const p = new ProgsWriter();
  p.function("filler", {}, () => [[OP_DONE]]);
  withProgs(p, (printed) => {
    const saved = {
      prFunctions: qcvm.prFunctions,
      prBuiltins: qcvm.prBuiltins,
      prNumbuiltins: qcvm.prNumbuiltins,
    };
    try {
      qcvm.prFunctions = [new DFunction(), boundTo(1), boundTo(2)];
      qcvm.prBuiltins = [pfFixme, () => {
        throw new PRBadEdictError(9999);
      }, () => {
        throw new TypeError("not an engine error");
      }];
      qcvm.prNumbuiltins = 3;
      printed.length = 0;
      expectHostError(() => prExecuteProgram(1), "Program error");
      assert(
        printed.join("\n").includes("bad edict number 9999"),
        printed.join("\n"),
      );
      assert(qcvm.prDepth === 0, "stack dumped");

      let caught = null;
      try {
        prExecuteProgram(2);
      } catch (error) {
        caught = error;
      }
      assert(caught instanceof TypeError, "a TypeError is rethrown: " + caught);
    } finally {
      Object.assign(qcvm, saved);
    }
  });
});

// A bad edict number is a PR_RunError in a version 6 progs (prCheckBadEdict)
// and in a version 7 one, whose edict opcodes are not id's
Deno.test("a version 7 progs' opcode on an edict that doesn't exist is a PR_RunError", () => {
  const kinds: [
    kind: string,
    build: (ent: number, field: number, out: number) => Statement,
  ][] = [
    ["ADDRESS", (ent, field, out) => [OP_ADDRESS, ent, field, out]],
    ["THINKTIME", (ent, field) => [OP_THINKTIME, ent, field, 0]],
    ["STOREF_F", (ent, field, out) => [OP_STOREF_F, ent, field, out]],
    ["STOREF_V", (ent, field, out) => [OP_STOREF_V, ent, field, out]],
    ["STOREF_I64", (ent, field, out) => [OP_STOREF_I64, ent, field, out]],
    ["LOAD_I64", (ent, field, out) => [OP_LOAD_I64, ent, field, out]],
  ];
  for (const bits of [undefined, 16] as const) {
    for (const [kind, build] of kinds) {
      // an OP_ADDRESS is the only one of these in a version 6 progs
      if (bits === undefined && kind !== "ADDRESS") continue;
      for (const num of [5, -1]) {
        const p = new ProgsWriter();
        const ent = p.int(num);
        const field = p.int(4);
        const out = p.global("out", 0, 3);
        const f = p.function("bad", {}, () => [
          build(ent, field, out),
          [OP_DONE],
        ]);
        withProgs(p, (printed) => {
          printed.length = 0;
          expectHostError(() => prExecuteProgram(f.number), "Program error");
          const out = printed.join("\n");
          assert(
            out.includes("bad edict number " + num),
            "v" + (bits === undefined ? 6 : 7) + " " + kind + " " + num + ": " +
              out,
          );
        }, bits === undefined ? {} : { bits });
      }
    }
  }
});

/**
 * A progs whose function "boom" calls a builtin that runs fn, as a builtin
 * that fails would, with the VM's builtin table put back afterwards
 */
function withThrowingBuiltin(
  fn: Builtin,
  body: (fnum: number, printed: string[]) => void,
): void {
  const p = new ProgsWriter();
  const boom = p.builtin("boom", 1);
  const f = p.function("caller", {}, () => [[OP_CALL0, boom], [OP_DONE]]);
  withProgs(p, (printed) => {
    const saved = {
      builtins: qcvm.prBuiltins,
      numbuiltins: qcvm.prNumbuiltins,
    };
    qcvm.prBuiltins = [pfFixme, fn];
    qcvm.prNumbuiltins = 2;
    try {
      body(f.number, printed);
    } finally {
      Object.assign(qcvm, {
        prBuiltins: saved.builtins,
        prNumbuiltins: saved.numbuiltins,
      });
    }
  });
}

// getVector's range check is the engine's own; a def that reaches it with a bad
// offset is refused when the progs loads (progs_load.ts), so what remains is a
// program's builtin handed an offset it never checked
Deno.test("a vector read outside its words is a PR_RunError", () => {
  withThrowingBuiltin(() => {
    qcvm.prGlobals.getVector(qcvm.prGlobalsInt.length);
  }, (fnum, printed) => {
    expectHostError(() => prExecuteProgram(fnum), "Program error");
    assert(
      /getVector: offset \d+ is outside \d+ words/.test(printed.join("\n")),
      printed.join("\n"),
    );
  });
});

// V8's RangeError is also a JS stack overflow or a bad array length: an engine
// bug, not a program's, which a Host_Error would hide as "Program error"
Deno.test("a RangeError that is not a vector's still escapes the interpreter", () => {
  withThrowingBuiltin(() => {
    throw new RangeError("Maximum call stack size exceeded");
  }, (fnum) => {
    let caught: unknown = null;
    try {
      prExecuteProgram(fnum);
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof RangeError, "rethrown: " + caught);
    assert(
      caught instanceof Error &&
        caught.message === "Maximum call stack size exceeded",
      "as it was",
    );
  });
});

// The locals' stack underflow was reported at the statement the last call or
// error left in prXstatement, not at the one that returned
Deno.test("a locals stack underflow names the statement that returned", () => {
  const p = new ProgsWriter();
  const clobber = p.builtin("clobber", 1);
  const f = p.function("leaks", { locals: 2 }, () => [
    [OP_CALL0, clobber],
    [OP_DONE],
  ]);
  withProgs(p, (printed) => {
    const saved = {
      builtins: qcvm.prBuiltins,
      numbuiltins: qcvm.prNumbuiltins,
    };
    // as a builtin that ran QuakeC and left the VM's stack short would
    qcvm.prBuiltins = [pfFixme, () => {
      qcvm.localstackUsed = 0;
    }];
    qcvm.prNumbuiltins = 2;
    try {
      printed.length = 0;
      expectHostError(() => prExecuteProgram(f.number), "Program error");
      const out = printed.join("\n");
      assert(out.includes("locals stack underflow"), out);
      assert(out.includes("DONE"), "the returning statement: " + out);
      assert(!out.includes("CALL0"), "not the call before it: " + out);
    } finally {
      Object.assign(qcvm, {
        prBuiltins: saved.builtins,
        prNumbuiltins: saved.numbuiltins,
      });
    }
  });
});

Deno.test("every opcode the interpreter runs has a name in a trace", () => {
  const unnamed = [];
  for (const [name, value] of Object.entries(pr_comp)) {
    if (typeof value !== "number" || !/^OPX?_[A-Z0-9_]+$/.test(name)) continue;
    if (name === "OPX_COUNT" || value >= pr_comp.OPX_COUNT) continue;
    if (prOpName(value) === undefined || prOpName(value) === "") {
      unnamed.push(name + "=" + value);
    }
  }
  assert(unnamed.length === 0, "unnamed: " + unnamed.join(" "));
  // id's names stay as the C prints them, INDIRECT for each load
  assert(prOpName(pr_comp.OP_LOAD_F) === "INDIRECT", "id's names");
  assert(prOpName(pr_comp.OP_STOREP_V) === "STOREP_V", "STOREP_V");
  assert(prOpName(pr_comp.OPX_ADDRESS) === "ADDRESS", "a v7 ADDRESS");
  assert(prOpName(pr_comp.OPX_STOREP_V) === "STOREP_V", "a v7 STOREP_V");
  assert(prOpName(pr_comp.OP_ADD_I) === "ADD_I", "FTE's ADD_I");
  assert(prOpName(0x10000 | 70) === undefined, "a hidden v6 opcode");
});

Deno.test("a trace of a version 7 progs names each statement's opcode", () => {
  const p = new ProgsWriter();
  const a = p.int(5);
  const b = p.int(2);
  const sum = p.int(0);
  const traceon = p.builtin("traceon", 1);
  const f = p.function("traced", {}, () => [
    [OP_CALL0, traceon],
    [OP_ADD_I, a, b, sum],
    [OP_MUL_I, a, b, sum],
    [OP_DONE],
  ]);
  withProgs(p, (printed) => {
    const saved = {
      builtins: qcvm.prBuiltins,
      numbuiltins: qcvm.prNumbuiltins,
    };
    qcvm.prBuiltins = [pfFixme, () => {
      qcvm.prTrace = true;
    }];
    qcvm.prNumbuiltins = 2;
    try {
      printed.length = 0;
      prExecuteProgram(f.number);
      const out = printed.join("\n");
      for (const name of ["ADD_I", "MUL_I", "DONE"]) {
        assert(out.includes(name), name + " in the trace: " + out);
      }
    } finally {
      qcvm.prTrace = false;
      Object.assign(qcvm, {
        prBuiltins: saved.builtins,
        prNumbuiltins: saved.numbuiltins,
      });
    }
  }, { bits: 16 });
});

// A sleeping thread in a savegame: a program with a string and an entity in
// its locals, which wakes after the save is made and loaded again
function sleeperProgs(
  extra = false,
  mode: "typed" | "none" | "mixed" = "typed",
) {
  const p = new ProgsWriter();
  const half = p.float(0.5);
  const out = p.global("out", ev_string);
  const outEnt = p.global("outent", ev_entity);
  const done = p.float(0);
  const sleep = p.builtin("sleep", 212);
  const slots: number[] = [];
  const f = p.function("sleeper", { locals: 3 }, (s): Statement[] => {
    slots.push(...s);
    if (mode !== "none") {
      p.globaldefs.push({ type: ev_string, ofs: s[0], name: p.string("str") });
    }
    if (mode === "mixed") {
      p.globaldefs.push({ type: ev_float, ofs: s[0], name: p.string("flt") });
    }
    p.globaldefs.push({ type: ev_entity, ofs: s[1], name: p.string("ent") });
    const repeated: Statement[] = extra ? [[OP_STORE_F, s[2], done]] : [];
    return [
      [OP_STORE_F, half, 4], // OFS_PARM0
      [OP_CALL1, sleep],
      [OP_STORE_S, s[0], out],
      [OP_STORE_ENT, s[1], outEnt],
      [OP_STORE_F, s[2], done],
      ...repeated,
      [OP_DONE],
    ];
  });
  return { p, out, outEnt, done, slots, f };
}

Deno.test("a savegame keeps a string local that no def types, and a float that shares a string's slot", () => {
  for (const mode of ["none", "mixed"] as const) {
    const a = sleeperProgs(false, mode);
    const lines: string[] = [];
    withProgs(a.p, () => {
      prInitBuiltins();
      prGlobalStruct().time = 10;
      const word = mode === "none" ?
        prSetTempString("untyped text") :
        new Int32Array(new Float32Array([7.5]).buffer)[0];
      qcvm.prGlobalsInt[a.slots[0]] = word;
      prExecuteProgram(a.f.number);
      prThreadsSave(lines);
      const text = lines.some((l) => l.includes('"untyped text"'));
      assert(
        text === (mode === "none"),
        mode + ": text saved only for a string",
      );
    }, { bits: 16 });
    withProgs(sleeperProgs(false, mode).p, () => {
      prInitBuiltins();
      prThreadsClear();
      prThreadsLoad(lines, 10);
      assert(qcvm.prThreads.length === 1, mode + ": it is back");
      const w = qcvm.prThreads[0].frames[0].locals[0];
      if (mode === "none") {
        assert(prGetString(w) === "untyped text", "the string came back");
      } else {
        assert(
          new Float32Array(new Int32Array([w]).buffer)[0] === 7.5,
          "the float kept",
        );
      }
    }, { bits: 16 });
  }
});

Deno.test("a savegame keeps an integer in an untyped local that is not a string's start", () => {
  const a = sleeperProgs(false, "none");
  const lines: string[] = [];
  let word = 0;
  withProgs(a.p, () => {
    prInitBuiltins();
    prGlobalStruct().time = 10;
    // inside a string that is not empty, but not at its start
    word = prSetTempString("some text") + 3;
    qcvm.prGlobalsInt[a.slots[0]] = word;
    prExecuteProgram(a.f.number);
    prThreadsSave(lines);
  }, { bits: 16 });
  withProgs(sleeperProgs(false, "none").p, () => {
    prInitBuiltins();
    prThreadsClear();
    prThreadsLoad(lines, 10);
    assert(qcvm.prThreads.length === 1, "it is back");
    assert(qcvm.prThreads[0].frames[0].locals[0] === word, "the integer kept");
  }, { bits: 16 });
});

Deno.test("a savegame saves an empty zoned or temp string in an untyped local as text", () => {
  for (const kind of ["zoned", "temp"]) {
    const a = sleeperProgs(false, "none");
    const lines: string[] = [];
    let word = 0;
    withProgs(a.p, () => {
      prInitBuiltins();
      prGlobalStruct().time = 10;
      prZoneString("some text");
      word = kind === "zoned" ? prZoneString("") : prSetTempString("");
      qcvm.prGlobalsInt[a.slots[0]] = word;
      prExecuteProgram(a.f.number);
      prThreadsSave(lines);
    }, { bits: 16 });
    const frame = lines.find((l) => l.startsWith("qc.frame "))!;
    assert(
      frame.includes(' ""'),
      kind + " empty string saved as text: " + frame,
    );
    // still asleep at the next save: it must not become a raw offset
    const again: string[] = [];
    withProgs(sleeperProgs(false, "none").p, () => {
      prInitBuiltins();
      prThreadsClear();
      prThreadsLoad(lines, 10);
      const back = qcvm.prThreads[0].frames[0].locals[0];
      assert(back !== 0, kind + " empty string isn't the null one, for `if`");
      assert(prGetString(back) === "", kind + " empty string comes back");
      prThreadsSave(again);
    }, { bits: 16 });
    assert(
      again.find((l) => l.startsWith("qc.frame ")) === frame,
      kind + " second save: " + again.join("|"),
    );
  }
});

Deno.test("a savegame keeps a sleeping thread, with its strings and entities", () => {
  const a = sleeperProgs();
  const lines: string[] = [];
  withProgs(a.p, () => {
    prInitBuiltins();
    const gi = qcvm.prGlobalsInt;
    const globals = prGlobalStruct();
    globals.time = 10;
    globals.self = 3;
    globals.other = 4;
    gi[a.slots[0]] = prSetTempString("temp string");
    gi[a.slots[1]] = 5;
    qcvm.prGlobalsFloat[a.slots[2]] = 0.125;
    prExecuteProgram(a.f.number);
    assert(qcvm.prThreads.length === 1, "it sleeps");
    prThreadsSave(lines);
    assert(lines.some((l) => l.startsWith("qc.progs ")), "names the program");
    assert(
      lines.some((l) => l.includes('"temp string"')),
      "a temp string is saved as its text",
    );
    assert(lines.every((l) => !l.includes("*/") && !/[\n\r]/.test(l)), "safe");
  }, { bits: 16 });

  // the same program, a new run: the string table has other strings in it
  withProgs(sleeperProgs().p, () => {
    prInitBuiltins();
    for (let i = 0; i < 300; i++) prSetTempString("other " + i);
    prThreadsClear();
    prThreadsLoad(lines, 10);
    assert(qcvm.prThreads.length === 1, "it is back");
    const globals = prGlobalStruct();
    globals.time = 10.4;
    prThreadsRun();
    assert(qcvm.prGlobalsInt[a.out] === 0, "not before its time");
    globals.time = 10.5;
    globals.self = 1;
    prThreadsRun();
    assert(qcvm.prThreads.length === 0, "gone");
    assert(
      prGetString(qcvm.prGlobalsInt[a.out]) === "temp string",
      "the string",
    );
    assert(qcvm.prGlobalsInt[a.outEnt] === 5, "the entity");
    assert(qcvm.prGlobalsFloat[a.done] === 0.125, "the float, bit for bit");
    assert(globals.self === 1, "self put back after the thread");
  }, { bits: 16 });

  // another program: its function and statement numbers mean nothing
  withProgs(sleeperProgs(true).p, () => {
    prThreadsClear();
    prThreadsLoad(lines, 10);
    assert(qcvm.prThreads.length === 0, "dropped for a program that differs");
  }, { bits: 16 });
});

Deno.test("a savegame's damaged thread is dropped and the others stay", () => {
  const a = sleeperProgs();
  const save: string[] = [];
  withProgs(a.p, () => {
    prInitBuiltins();
    prGlobalStruct().time = 10;
    prExecuteProgram(a.f.number);
    prThreadsSave(save);
  }, { bits: 16 });
  const progs = save.find((l) => l.startsWith("qc.progs "));
  const head = save.find((l) => l.startsWith("qc.thread "));
  const frame = save.find((l) => l.startsWith("qc.frame "));
  assertExists(progs, "names the program");
  assertExists(head, "a thread");
  assertExists(frame, "its frame");
  const parts = frame.split(" ");
  const variants = {
    "a function that is not there": [
      head,
      ["qc.frame", 9999, ...parts.slice(2)].join(" "),
    ],
    "a builtin": [head, ["qc.frame", 1, ...parts.slice(2)].join(" ")],
    "a statement past the end": [
      head,
      ["qc.frame", parts[1], 999999, ...parts.slice(3)].join(" "),
    ],
    "too few locals": [head, parts.slice(0, -1).join(" ")],
    "a word that is not hex": [head, [...parts.slice(0, -1), "xyz"].join(" ")],
    "a string where none is": [
      head,
      [...parts.slice(0, 4), '"s"', parts[5]].join(" "),
    ],
    "an entity the game lacks": [
      head,
      [...parts.slice(0, 4), "0000ffff", parts[5]].join(" "),
    ],
    "a self the game lacks": [
      head.replace(/^(qc.thread \S+) \d+/, "$1 99"),
      frame,
    ],
    "no frames": [head.replace(/ 1$/, " 0")],
    "too many frames": [head.replace(/ 1$/, " 2"), frame],
    "a wake time that is no number": [
      head.replace(/^qc.thread \S+/, "qc.thread soon"),
      frame,
    ],
    "a head with no fields": ["qc.thread", frame],
  };
  for (const [what, damaged] of Object.entries(variants)) {
    withProgs(sleeperProgs().p, () => {
      prThreadsClear();
      // a whole thread follows, to show the damage does not end the load
      prThreadsLoad([progs, ...damaged, head, frame], 10);
      assert(qcvm.prThreads.length === 1, what + ": only the good one stays");
    }, { bits: 16 });
  }
  withProgs(sleeperProgs().p, () => {
    prThreadsClear();
    prThreadsLoad(save.filter((l) => !l.startsWith("qc.progs ")), 10);
    assert(qcvm.prThreads.length === 0, "no program named: none loaded");
  }, { bits: 16 });
});
