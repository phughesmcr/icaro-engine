// pr_exec.ts: the QuakeC interpreter's opcodes and addresses.
import { assert } from "../../support/assert.js";
import {
  PR_ExecuteProgram,
  PR_RunError,
} from "../../../src/core/progs/pr_exec.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import {
  PR_SetStatements,
  PR_SetStringsData,
} from "../../../src/core/progs/progs.ts";
import { PR_GlobalStruct, qcvm } from "../../../src/core/progs/progs_state.ts";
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
import { PR_LoadProgs } from "../../../src/core/progs/pr_edict.ts";
import { pr_profile } from "../../../src/core/progs/progs.ts";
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
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldStatements = qcvm.pr_statements;
  const oldXStatement = qcvm.pr_xstatement;

  try {
    PR_SetStatements([{ op: 0, a: 0, b: 0, c: 0 }]);
    qcvm.pr_xstatement = 0;
    expectHostError(
      () => PR_RunError("bad opcode 99"),
      "Program error",
    );

    qcvm.pr_global_struct = { self: 0 };
    expectHostError(
      () => PR_ExecuteProgram(0),
      "PR_ExecuteProgram: NULL function",
    );
  } finally {
    qcvm.pr_global_struct = oldGlobalStruct;
    PR_SetStatements(oldStatements);
    qcvm.pr_xstatement = oldXStatement;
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
  const old = qcvm.pr_statements;
  try {
    PR_SetStatements([{ op: 5, a: -3, b: 7, c: 9 }, {
      op: OP_DONE,
      a: 1,
      b: 2,
      c: 3,
    }]);
    const want = [5, -3, 7, 9, OP_DONE, 1, 2, 3];
    if (
      qcvm.pr_code.length !== want.length ||
      want.some((v, i) => qcvm.pr_code[i] !== v)
    ) {
      throw new Error(
        "pr_code does not mirror the statements: " + Array.from(qcvm.pr_code),
      );
    }

    PR_SetStatements([]);
    if (qcvm.pr_code.length !== 0) {
      throw new Error("pr_code should be empty when the statements are");
    }
  } finally {
    PR_SetStatements(old);
  }
});

// OP_EQ_S and OP_NE_S compare the table bytes. strcmp over PR_GetString
// gives the reference result for every pair, including offsets outside the table.
Deno.test("OP_EQ_S and OP_NE_S compare strings in the table", () => {
  const saved = {
    pr_functions: qcvm.pr_functions,
    pr_strings_data: qcvm.pr_strings_data,
    pr_statements: qcvm.pr_statements,
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_trace: qcvm.pr_trace,
    pr_xfunction: qcvm.pr_xfunction,
    pr_xstatement: qcvm.pr_xstatement,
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
    first_statement: 0,
    parm_start: 0,
    locals: 0,
    profile: 0,
    s_name: 0,
    s_file: 0,
    numparms: 0,
    parm_size: [],
  };

  try {
    qcvm.pr_functions = [null, fn];
    PR_SetStringsData(new Uint8Array(bytes));
    qcvm.pr_globals_float = gf;
    qcvm.pr_globals_int = gi;
    qcvm.pr_trace = false;
    PR_SetStatements([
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
        PR_ExecuteProgram(1);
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
    qcvm.pr_functions = saved.pr_functions;
    PR_SetStringsData(saved.pr_strings_data);
    PR_SetStatements(saved.pr_statements);
    qcvm.pr_globals_float = saved.pr_globals_float;
    qcvm.pr_globals_int = saved.pr_globals_int;
    qcvm.pr_trace = saved.pr_trace;
    qcvm.pr_xfunction = saved.pr_xfunction;
    qcvm.pr_xstatement = saved.pr_xstatement;
  }
});

Deno.test("OP_ADDRESS rejects assignments to the active world entity", () => {
  const oldFunctions = qcvm.pr_functions;
  const oldStringsData = qcvm.pr_strings_data;
  const oldStatements = qcvm.pr_statements;
  const oldGlobalsFloat = qcvm.pr_globals_float;
  const oldGlobalsInt = qcvm.pr_globals_int;
  const oldTrace = qcvm.pr_trace;
  const oldXFunction = qcvm.pr_xfunction;
  const oldXStatement = qcvm.pr_xstatement;
  const oldSV = server_context.sv;

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const globalsFloat = new Float32Array(globalsBuffer);
  const globalsInt = new Int32Array(globalsBuffer);
  const world = { index: 0 };
  const entity = { index: 1 };
  const server = { active: true, state: ss_loading, edicts: [world, entity] };
  const testFunction = {
    first_statement: 0,
    parm_start: 0,
    locals: 0,
    profile: 0,
    s_name: 0,
    s_file: 0,
    numparms: 0,
    parm_size: [],
  };

  const entityGlobal = 28;
  const fieldGlobal = 29;
  const addressGlobal = 30;
  globalsInt[entityGlobal] = 0;
  globalsInt[fieldGlobal] = 7;

  try {
    qcvm.pr_functions = [null, testFunction];
    PR_SetStringsData(new Uint8Array([0]));
    PR_SetStatements([
      { op: OP_ADDRESS, a: entityGlobal, b: fieldGlobal, c: addressGlobal },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    qcvm.pr_globals_float = globalsFloat;
    qcvm.pr_globals_int = globalsInt;
    server_context.sv = server;

    PR_ExecuteProgram(1);
    if (globalsInt[addressGlobal] !== 7) {
      throw new Error("world address was blocked while the server was loading");
    }

    server.state = ss_active;
    globalsInt[entityGlobal] = 1;
    globalsInt[addressGlobal] = 0;
    PR_ExecuteProgram(1);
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
      PR_ExecuteProgram(1);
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
    qcvm.pr_functions = oldFunctions;
    PR_SetStringsData(oldStringsData);
    PR_SetStatements(oldStatements);
    qcvm.pr_globals_float = oldGlobalsFloat;
    qcvm.pr_globals_int = oldGlobalsInt;
    qcvm.pr_trace = oldTrace;
    qcvm.pr_xfunction = oldXFunction;
    qcvm.pr_xstatement = oldXStatement;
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
    crc: pr_profile.headerCrc,
    functions: qcvm.pr_functions,
    statements: qcvm.pr_statements,
    xstatement: qcvm.pr_xstatement,
    sv: server_context.sv,
  };
  const printed = [];
  common.Con_SetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    pr_profile.headerCrc = CRC;
    PR_LoadProgs(p.build({ crc: CRC }));
    server_context.sv = { edicts: [], num_edicts: 0, max_edicts: 0, state: 0 };
    body(printed);
  } finally {
    common.Con_SetPrintFunctions(null, null);
    pr_profile.headerCrc = saved.crc;
    qcvm.pr_functions = saved.functions;
    PR_SetStatements(saved.statements);
    qcvm.pr_xstatement = saved.xstatement;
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
      expectHostError(() => PR_ExecuteProgram(callers[name]), "Program error");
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
        () => PR_ExecuteProgram(fnum),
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
      PR_GlobalStruct().self = self;
      expectHostError(
        () => PR_ExecuteProgram(0),
        "PR_ExecuteProgram: NULL function",
      );
    }
    PR_GlobalStruct().self = 0;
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
      expectHostError(() => PR_ExecuteProgram(fn.number), "Program error");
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
    PR_ExecuteProgram(f.number);
    assert(qcvm.pr_globals_float[count] === 0x600000, "loop ran out");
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
    PR_ExecuteProgram(f.number);
    assert(qcvm.pr_globals_float[dot] === 16777216, "rounded as it adds");
  });
});
