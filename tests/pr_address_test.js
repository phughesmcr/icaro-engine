import { PR_ExecuteProgram } from "../src/core/pr_exec.js";
import { server_context } from "../src/core/server_context.ts";
import { OP_ADDRESS, OP_DONE } from "../src/core/pr_comp.js";
import { ss_active, ss_loading } from "../src/core/server/server.ts";
import { PR_SetStatements, PR_SetStringsData } from "../src/core/progs.js";
import { qcvm } from "../src/core/progs_state.ts";
import { TP_InitPrEdict } from "./pr_bind.js";

Deno.test("OP_ADDRESS rejects assignments to the active world entity", () => {
  const oldProgs = qcvm.progs;
  const oldFunctions = qcvm.pr_functions;
  const oldStringsData = qcvm.pr_strings_data;
  const oldStatements = qcvm.pr_statements;
  const oldGlobalsFloat = qcvm.pr_globals_float;
  const oldGlobalsInt = qcvm.pr_globals_int;
  const oldTrace = qcvm.pr_trace;
  const oldXFunction = qcvm.pr_xfunction;
  const oldXStatement = qcvm.pr_xstatement;
  const oldSV = server_context.sv;
  const restorePrEdict = TP_InitPrEdict();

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
    qcvm.progs = { numfunctions: 2 };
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
    qcvm.progs = oldProgs;
    qcvm.pr_functions = oldFunctions;
    PR_SetStringsData(oldStringsData);
    PR_SetStatements(oldStatements);
    qcvm.pr_globals_float = oldGlobalsFloat;
    qcvm.pr_globals_int = oldGlobalsInt;
    qcvm.pr_trace = oldTrace;
    qcvm.pr_xfunction = oldXFunction;
    qcvm.pr_xstatement = oldXStatement;
    server_context.sv = oldSV;
    restorePrEdict();
  }
});
