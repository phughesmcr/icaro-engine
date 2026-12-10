// pr_exec.ts: the QuakeC interpreter's opcodes and addresses.
import { assert } from "../../support/assert.js";
import {
  prExecuteProgram,
  prRunError,
} from "../../../src/core/progs/pr_exec.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import {
  prSetStatements,
  prSetStringsData,
} from "../../../src/core/progs/progs.ts";
import { prGlobalStruct, qcvm } from "../../../src/core/progs/progs_state.ts";
import {
  ev_function,
  OP_ADD_F,
  OP_ADDRESS,
  OP_CALL0,
  OP_DONE,
  OP_EQ_S,
  OP_GOTO,
  OP_IF,
  OP_LT,
  OP_MUL_V,
  OP_NE_S,
} from "../../../src/core/progs/pr_comp.ts";
import * as pr_comp from "../../../src/core/progs/pr_comp.ts";
import { ss_active, ss_loading } from "../../../src/core/server/server.ts";
import * as common from "../../../src/core/common/common.ts";
import { prLoadProgs } from "../../../src/core/progs/pr_edict.ts";
import { prProfile } from "../../../src/core/progs/progs.ts";
import { ProgsWriter } from "../../support/synthetic_progs.js";
import { PR_InitBuiltins } from "../../../src/core/server/pr_cmds.ts";

function expectHostError(action, expectedMessage) {
  const sentinel = new Error("Host_Error sentinel");
  let actualMessage = null;
  let caught = null;

  const oldHostError = server_context.Host_Error;
  server_context.Host_Error = (message) => {
    actualMessage = message;
    throw sentinel;
  };

  try {
    action();
  } catch (error) {
    caught = error;
  } finally {
    server_context.Host_Error = oldHostError;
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
  const oldStatements = qcvm.prStatements;
  const oldXStatement = qcvm.prXstatement;

  try {
    prSetStatements([{ op: 0, a: 0, b: 0, c: 0 }]);
    qcvm.prXstatement = 0;
    expectHostError(
      () => prRunError("bad opcode 99"),
      "Program error",
    );

    qcvm.prGlobalStruct = { self: 0 };
    expectHostError(
      () => prExecuteProgram(0),
      "PR_ExecuteProgram: NULL function",
    );
  } finally {
    qcvm.prGlobalStruct = oldGlobalStruct;
    prSetStatements(oldStatements);
    qcvm.prXstatement = oldXStatement;
  }
});

// The interpreter switch uses integer literals for its case labels (V8 only
// builds a jump table for those), each with its OP_ name in a comment. Check
// every label against pr_comp.ts, so a renumbered opcode can't go unnoticed.
Deno.test("pr_exec.ts case labels match the OP_ constants in pr_comp.ts", () => {
  const source = Deno.readTextFileSync(
    new URL("../../../src/core/progs/pr_exec.ts", import.meta.url),
  );

  // the body of the interpreter switch, by brace matching. The patterns
  // allow any spacing, so they hold with or without deno fmt's layout
  const at = source.search(/switch\s*\(\s*code\[\s*o\s*\]\s*\)/);
  if (at < 0) {
    throw new Error("interpreter switch not found");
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
  const seen = new Set();
  for (const line of cases) {
    const m = /^case (\d+):\s*\{?\s*\/\/ (OP_\w+)/.exec(line);
    if (m === null) {
      throw new Error(`case without an OP_ label: ${line}`);
    }
    const want = pr_comp[m[2]];
    if (want !== Number(m[1])) {
      throw new Error(`case ${m[1]} is labelled ${m[2]}, which is ${want}`);
    }
    if (seen.has(m[2])) {
      throw new Error(`${m[2]} has two cases`);
    }
    seen.add(m[2]);
  }

  // and every opcode pr_comp.ts defines must have one
  for (const name of Object.keys(pr_comp)) {
    if (name.startsWith("OP_") && !seen.has(name)) {
      throw new Error(`${name} has no case in the interpreter switch`);
    }
  }
});

Deno.test("PR_SetStatements keeps pr_code in step with pr_statements", () => {
  const old = qcvm.prStatements;
  try {
    prSetStatements([{ op: 5, a: -3, b: 7, c: 9 }, {
      op: OP_DONE,
      a: 1,
      b: 2,
      c: 3,
    }]);
    const want = [5, -3, 7, 9, OP_DONE, 1, 2, 3];
    if (
      qcvm.prCode.length !== want.length ||
      want.some((v, i) => qcvm.prCode[i] !== v)
    ) {
      throw new Error(
        "pr_code does not mirror the statements: " + Array.from(qcvm.prCode),
      );
    }

    prSetStatements([]);
    if (qcvm.prCode.length !== 0) {
      throw new Error("pr_code should be empty when the statements are");
    }
  } finally {
    prSetStatements(old);
  }
});

// OP_EQ_S and OP_NE_S compare the table bytes. strcmp over prGetString
// gives the reference result for every pair, including offsets outside the table.
Deno.test("OP_EQ_S and OP_NE_S compare strings in the table", () => {
  const saved = {
    prFunctions: qcvm.prFunctions,
    prStringsData: qcvm.prStringsData,
    prStatements: qcvm.prStatements,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prTrace: qcvm.prTrace,
    prXfunction: qcvm.prXfunction,
    prXstatement: qcvm.prXstatement,
  };
  const text = ["", "a", "ab", "abc", "abd", "b", "\xe9", "e", "abc"];
  const bytes = [];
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
  const fn = {
    firstStatement: 0,
    parmStart: 0,
    locals: 0,
    profile: 0,
    sName: 0,
    sFile: 0,
    numparms: 0,
    parmSize: [],
  };

  try {
    qcvm.prFunctions = [null, fn];
    prSetStringsData(new Uint8Array(bytes));
    qcvm.prGlobalsFloat = gf;
    qcvm.prGlobalsInt = gi;
    qcvm.prTrace = false;
    prSetStatements([
      { op: OP_EQ_S, a: 30, b: 31, c: 32 },
      { op: OP_NE_S, a: 30, b: 31, c: 33 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);

    const str = (o) => {
      let r = "";
      if (o < 0 || o >= bytes.length) return r;
      for (let i = o; i < bytes.length && bytes[i] !== 0; i++) {
        r += String.fromCharCode(bytes[i]);
      }
      return r;
    };

    const cmp = (a, b) => {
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
    prSetStatements(saved.prStatements);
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
  const oldStatements = qcvm.prStatements;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldTrace = qcvm.prTrace;
  const oldXFunction = qcvm.prXfunction;
  const oldXStatement = qcvm.prXstatement;
  const oldSV = server_context.sv;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const world = { index: 0 };
  const entity = { index: 1 };
  const server = { active: true, state: ss_loading, edicts: [world, entity] };
  const testFunction = {
    firstStatement: 0,
    parmStart: 0,
    locals: 0,
    profile: 0,
    sName: 0,
    sFile: 0,
    numparms: 0,
    parmSize: [],
  };

  const entityGlobal = 28;
  const fieldGlobal = 29;
  const addressGlobal = 30;
  globalsInt[entityGlobal] = 0;
  globalsInt[fieldGlobal] = 7;

  try {
    qcvm.prFunctions = [null, testFunction];
    prSetStringsData(new Uint8Array([0]));
    prSetStatements([
      { op: OP_ADDRESS, a: entityGlobal, b: fieldGlobal, c: addressGlobal },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    qcvm.prGlobalsFloat = globalsFloat;
    qcvm.prGlobalsInt = globalsInt;
    server_context.sv = server;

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
    const oldHostError = server_context.Host_Error;
    server_context.Host_Error = (message) => {
      hostMessage = message;
      throw sentinel;
    };

    try {
      prExecuteProgram(1);
    } catch (error) {
      caught = error;
    } finally {
      server_context.Host_Error = oldHostError;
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
    prSetStatements(oldStatements);
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    qcvm.prTrace = oldTrace;
    qcvm.prXfunction = oldXFunction;
    qcvm.prXstatement = oldXStatement;
    server_context.sv = oldSV;
  }
});

/**
 * Loads p as the server's progs, runs body with what the console printed, and
 * puts back the VM's functions and statements
 */
function withProgs(p, body) {
  const CRC = 5927;
  const saved = {
    crc: prProfile.headerCrc,
    functions: qcvm.prFunctions,
    statements: qcvm.prStatements,
    xstatement: qcvm.prXstatement,
    sv: server_context.sv,
  };
  const printed = [];
  common.conSetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(p.build({ crc: CRC }));
    server_context.sv = { edicts: [], num_edicts: 0, max_edicts: 0, state: 0 };
    body(printed);
  } finally {
    common.conSetPrintFunctions(null, null);
    prProfile.headerCrc = saved.crc;
    qcvm.prFunctions = saved.functions;
    prSetStatements(saved.statements);
    qcvm.prXstatement = saved.xstatement;
    server_context.sv = saved.sv;
  }
}

// id's OP_CALL checks only for function 0; FTEQW's execloop.h checks the
// table's end too
Deno.test("OP_CALL of a function number outside the table is a PR_RunError", () => {
  const p = new ProgsWriter();
  const callers = {};
  for (const [name, value] of [["nullfn", 0], ["badfn", 99], ["negfn", -1]]) {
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
    PR_InitBuiltins();
    for (const [fn, name] of [[f, "unterminated"], [traced, "traced"]]) {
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
