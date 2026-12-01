import { PR_ExecuteProgram, PR_RunError } from "../src/core/pr_exec.js";
import { server_context } from "../src/core/server_context.ts";
import { PR_SetStatements } from "../src/core/progs.js";
import { qcvm } from "../src/core/progs_state.ts";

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
  const oldProgs = qcvm.progs;
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldStatements = qcvm.pr_statements;
  const oldXStatement = qcvm.pr_xstatement;

  try {
    PR_SetStatements([{ op: 0, a: 0, b: 0, c: 0 }]);
    qcvm.pr_xstatement = 0;
    expectHostError(
      () => PR_RunError("bad opcode %i", 99),
      "Program error",
    );

    qcvm.progs = { numfunctions: 1 };
    qcvm.pr_global_struct = { self: 0 };
    expectHostError(
      () => PR_ExecuteProgram(0),
      "PR_ExecuteProgram: NULL function",
    );
  } finally {
    qcvm.progs = oldProgs;
    qcvm.pr_global_struct = oldGlobalStruct;
    PR_SetStatements(oldStatements);
    qcvm.pr_xstatement = oldXStatement;
  }
});
