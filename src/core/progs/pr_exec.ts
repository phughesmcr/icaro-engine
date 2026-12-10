/**
 * The QuakeC interpreter: runs a function of the active VM's program
 * (prExecuteProgram), and aborts one with a trace (prRunError).
 *
 * Origin: WinQuake/pr_exec.c
 *
 * @module
 */

import { conPrintf } from "../common/common.ts";
import {
  PR_BadEdictError,
  prEdicts,
  prGetString,
  prHostError,
  PROG_TO_EDICT,
  prStrcmpOfs,
} from "./progs.ts";
import {
  OFS_PARM0,
  OFS_RETURN,
  OP_CALL0,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  OP_STORE_F,
  OP_STORE_FNC,
} from "./pr_comp.ts";
import type { DFunction, DStatement } from "./pr_comp.ts";
import {
  LOCALSTACK_SIZE,
  MAX_STACK_DEPTH,
  prGlobalStruct,
  qcvm,
} from "./progs_state.ts";
import {
  edPrint,
  prGlobalString,
  prGlobalStringNoContents,
} from "./pr_print.ts";
import { ss_active } from "../server/server.ts";
import { SV_Server } from "../host/server_context.ts";

/** @see WinQuake/pr_exec.c pr_opnames */
const prOpnames = [
  "DONE",
  "MUL_F",
  "MUL_V",
  "MUL_FV",
  "MUL_VF",
  "DIV",
  "ADD_F",
  "ADD_V",
  "SUB_F",
  "SUB_V",
  "EQ_F",
  "EQ_V",
  "EQ_S",
  "EQ_E",
  "EQ_FNC",
  "NE_F",
  "NE_V",
  "NE_S",
  "NE_E",
  "NE_FNC",
  "LE",
  "GE",
  "LT",
  "GT",
  "INDIRECT",
  "INDIRECT",
  "INDIRECT",
  "INDIRECT",
  "INDIRECT",
  "INDIRECT",
  "ADDRESS",
  "STORE_F",
  "STORE_V",
  "STORE_S",
  "STORE_ENT",
  "STORE_FLD",
  "STORE_FNC",
  "STOREP_F",
  "STOREP_V",
  "STOREP_S",
  "STOREP_ENT",
  "STOREP_FLD",
  "STOREP_FNC",
  "RETURN",
  "NOT_F",
  "NOT_V",
  "NOT_S",
  "NOT_ENT",
  "NOT_FNC",
  "IF",
  "IFNOT",
  "CALL0",
  "CALL1",
  "CALL2",
  "CALL3",
  "CALL4",
  "CALL5",
  "CALL6",
  "CALL7",
  "CALL8",
  "STATE",
  "GOTO",
  "AND",
  "OR",
  "BITAND",
  "BITOR",
];

/** @see WinQuake/pr_exec.c PR_PrintStatement */
export function prPrintStatement(s: DStatement): void {
  let line = "";

  if (s.op < prOpnames.length) {
    line += prOpnames[s.op];
    while (line.length < 10) {
      line += " ";
    }
  }

  if (s.op === OP_IF || s.op === OP_IFNOT) {
    line += prGlobalString(s.a) + "branch " + s.b;
  } else if (s.op === OP_GOTO) {
    line += "branch " + s.a;
  } else if (s.op >= OP_STORE_F && s.op <= OP_STORE_FNC) {
    line += prGlobalString(s.a);
    line += prGlobalStringNoContents(s.b);
  } else {
    if (s.a !== 0) {
      line += prGlobalString(s.a);
    }
    if (s.b !== 0) {
      line += prGlobalString(s.b);
    }
    if (s.c !== 0) {
      line += prGlobalStringNoContents(s.c);
    }
  }

  conPrintf("%s\n", line);
}

/** @see WinQuake/pr_exec.c PR_StackTrace */
export function prStackTrace(): void {
  const { prStack, prDepth, prXfunction } = qcvm;
  if (prDepth === 0) {
    conPrintf("<NO STACK>\n");
    return;
  }

  prStack[prDepth].f = prXfunction;

  for (let i = prDepth; i >= 0; i--) {
    const f = prStack[i].f;

    if (!f) {
      conPrintf("<NO FUNCTION>\n");
    } else {
      conPrintf("%12s : %s\n", prGetString(f.sFile), prGetString(f.sName));
    }
  }
}

/**
 * Aborts the currently executing function
 * @see WinQuake/pr_exec.c PR_RunError
 */
export function prRunError(message: string): never {
  // Not in C, which reads past the statements: a program that ran off their
  // end has no statement to print (FTEQW's printer checks the index)
  const st = qcvm.prStatements[qcvm.prXstatement];
  if (st !== undefined) {
    prPrintStatement(st);
  }
  prStackTrace();
  conPrintf("%s\n", message);

  qcvm.prDepth = 0; // dump the stack so host_error can shutdown functions

  prHostError("Program error");
}

/**
 * Returns the new program statement counter
 * @see WinQuake/pr_exec.c PR_EnterFunction
 */
export function prEnterFunction(f: DFunction): number {
  const vm = qcvm;
  const prStack = vm.prStack;
  prStack[vm.prDepth].s = vm.prXstatement;
  prStack[vm.prDepth].f = vm.prXfunction;
  vm.prDepth++;

  if (vm.prDepth >= MAX_STACK_DEPTH) {
    prRunError("stack overflow");
  }

  // save off any locals that the new function steps on
  const c = f.locals;
  const localstack = vm.localstack;
  const localstackUsed = vm.localstackUsed;
  if (localstackUsed + c > LOCALSTACK_SIZE) {
    prRunError("PR_ExecuteProgram: locals stack overflow\n");
  }

  const gi = vm.prGlobalsInt;
  for (let i = 0; i < c; i++) {
    localstack[localstackUsed + i] = gi[f.parmStart + i];
  }
  vm.localstackUsed = localstackUsed + c;

  // copy parameters
  let o = f.parmStart;
  for (let i = 0; i < f.numparms; i++) {
    for (let j = 0; j < f.parmSize[i]; j++) {
      gi[o] = gi[OFS_PARM0 + i * 3 + j];
      o++;
    }
  }

  vm.prXfunction = f;
  return f.firstStatement - 1; // offset the s++
}

/** @see WinQuake/pr_exec.c PR_LeaveFunction */
export function prLeaveFunction(): number {
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  const vm = qcvm;
  if (vm.prDepth <= 0) {
    prHostError("prog stack underflow");
  }

  // restore locals from the stack
  const xf = vm.prXfunction!;
  const c = xf.locals;
  const localstack = vm.localstack;
  const localstackUsed = vm.localstackUsed -= c;
  if (localstackUsed < 0) {
    prRunError("PR_ExecuteProgram: locals stack underflow\n");
  }

  const gi = vm.prGlobalsInt;
  const parmStart = xf.parmStart;
  for (let i = 0; i < c; i++) {
    gi[parmStart + i] = localstack[localstackUsed + i];
  }

  // up stack
  const prDepth = --vm.prDepth;
  vm.prXfunction = vm.prStack[prDepth].f;
  return vm.prStack[prDepth].s;
}

/**
 * Cold path for prExecuteProgram. If the statement that threw is an edict
 * opcode with an edict number outside sv.edicts, abort it with prRunError.
 * Any other TypeError (from a builtin, say) is left for the caller to rethrow.
 */
function prCheckBadEdict(): void {
  const st = qcvm.prStatements[qcvm.prXstatement];
  if (st === undefined) {
    return;
  }

  let n: number;
  switch (st.op) {
    case 30: // OP_ADDRESS
    case 24: // OP_LOAD_F
    case 25: // OP_LOAD_V
    case 28: // OP_LOAD_FLD
    case 27: // OP_LOAD_ENT
    case 26: // OP_LOAD_S
    case 29: // OP_LOAD_FNC
      n = qcvm.prGlobalsInt[st.a];
      break;

    case 37: // OP_STOREP_F
    case 38: // OP_STOREP_V
    case 40: // OP_STOREP_ENT
    case 41: // OP_STOREP_FLD
    case 39: // OP_STOREP_S
    case 42: // OP_STOREP_FNC
      n = (qcvm.prGlobalsInt[st.b] >> 16) & 0xFFFF;
      break;

    case 60: // OP_STATE
      n = prGlobalStruct().self;
      break;

    default:
      return;
  }

  if (prEdicts()[n] === undefined) {
    prRunError("bad edict number " + n);
  }
}

/**
 * The interpretation main loop: runs the active VM's function fnum.
 *
 * Port addition: in C a bad edict number in OP_LOAD_*, OP_STOREP_*,
 * OP_ADDRESS or OP_STATE reads or writes stray memory (Ironwail range-checks
 * only under PARANOID). A number below sv.max_edicts is not bad: as in C it
 * reads a zeroed edict (PROG_TO_EDICT grows sv.edicts). For a negative one,
 * or one at or past sv.max_edicts, sv.edicts[ n ] is undefined and the opcode
 * throws a TypeError, which Host_Frame rethrows and the room dies. Turn that
 * into a PR_RunError (a Host_Error, as Ironwail's PARANOID NUM_FOR_EDICT
 * check does). A builtin's edict argument does the same: G_EDICT throws a
 * PR_BadEdictError. The check runs only after a throw, so the interpreter
 * loop pays nothing for it. The loop keeps its statement counter in a local
 * and writes prXstatement only where something reads it (a call, an error,
 * this check), so its catch block stores the counter before running the check.
 * @see WinQuake/pr_exec.c PR_ExecuteProgram
 */
export function prExecuteProgram(fnum: number): void {
  let s: number;
  let runaway: number;
  // the active VM: a builtin that switches (prSwitchQCVM) switches back
  // before it returns
  const vm = qcvm;

  // Not in C, which reads before the table for a negative number (FTEQW
  // checks it)
  if (fnum <= 0 || fnum >= vm.prFunctions.length) {
    // Not in C, which prints stray memory: a self that names no edict isn't
    // printed, so the Host_Error below comes out rather than a TypeError
    const self = prGlobalStruct().self;
    if (self !== 0) {
      const ed = PROG_TO_EDICT(self);
      if (ed !== undefined) {
        edPrint(ed);
      }
    }
    prHostError("PR_ExecuteProgram: NULL function");
  }

  const f = vm.prFunctions[fnum];

  // Deliberate deviation from id (100000): Quakespasm-Spiked's 0x10000000
  // statements before "runaway loop error", for mods with big loops
  // (Ironwail stops at 0x1000000)
  runaway = 0x10000000;
  vm.prTrace = false;

  // make a stack frame
  const exitdepth = vm.prDepth;
  const exitlocals = vm.localstackUsed;
  const exitfunction = vm.prXfunction;

  s = prEnterFunction(f);

  // The VM state the loop reads, in locals (qcvm's fields, progs_state.ts).
  // None of these change while a program runs: prLoadProgs and
  // SV_SpawnServer, which replace them, can't run from QuakeC. pr_trace and
  // prXfunction can, so trace and xf are re-read where they may change.
  const gf = vm.prGlobalsFloat;
  const gi = vm.prGlobalsInt;
  const code = vm.prCode;
  const globalStruct = vm.prGlobalStruct!;
  const prFunctions = vm.prFunctions;
  const prBuiltins = vm.prBuiltins;
  const prNumbuiltins = vm.prNumbuiltins;
  const prNumfunctions = prFunctions.length;
  // prEdictTable (progs.ts), inline: server_t for the server's VM
  const sv = vm.edictTable !== null ? vm.edictTable : SV_Server();
  const edicts = sv.edicts!; // grows in place (edGrowEdicts)
  let xf = vm.prXfunction!; // prXfunction, which only prEnterFunction and prLeaveFunction change
  // prTrace, which only the traceon and traceoff builtins change (and a
  // nested prExecuteProgram, which clears it), so it's re-read after a builtin
  let trace = false;

  // prXstatement is only read by prEnterFunction, prRunError, a builtin
  // and the catch below, so it is stored at those points, not per statement.
  try {
    while (true) {
      s++; // next statement

      const o = s << 2;
      const stA = code[o + 1];
      const stB = code[o + 2];
      const stC = code[o + 3];

      if (!--runaway) {
        vm.prXstatement = s;
        prRunError("runaway loop error");
      }

      xf.profile++;

      if (trace) {
        vm.prXstatement = s;
        // past the end, the default case's prRunError reports it
        if (s < vm.prStatements.length) {
          prPrintStatement(vm.prStatements[s]);
        }
      }

      // The case labels are integer literals, not the OP_ constants, so V8
      // compiles the switch to a jump table. An imported constant is not a
      // literal to it and turns the switch into a chain of comparisons.
      // tests/core/progs/pr_exec_test.js checks each label against pr_comp.ts.
      switch (code[o]) {
        case 6: // OP_ADD_F
          gf[stC] = gf[stA] + gf[stB];
          break;
        case 7: // OP_ADD_V
          gf[stC] = gf[stA] + gf[stB];
          gf[stC + 1] = gf[stA + 1] + gf[stB + 1];
          gf[stC + 2] = gf[stA + 2] + gf[stB + 2];
          break;

        case 8: // OP_SUB_F
          gf[stC] = gf[stA] - gf[stB];
          break;
        case 9: // OP_SUB_V
          gf[stC] = gf[stA] - gf[stB];
          gf[stC + 1] = gf[stA + 1] - gf[stB + 1];
          gf[stC + 2] = gf[stA + 2] - gf[stB + 2];
          break;

        case 1: // OP_MUL_F
          gf[stC] = gf[stA] * gf[stB];
          break;
        case 2: // OP_MUL_V
          // C's float arithmetic: each product and sum rounds to float32
          // (the store rounds the last)
          gf[stC] = Math.fround(
            Math.fround(gf[stA] * gf[stB]) +
              Math.fround(gf[stA + 1] * gf[stB + 1]),
          ) + Math.fround(gf[stA + 2] * gf[stB + 2]);
          break;
        case 3: // OP_MUL_FV
          gf[stC] = gf[stA] * gf[stB];
          gf[stC + 1] = gf[stA] * gf[stB + 1];
          gf[stC + 2] = gf[stA] * gf[stB + 2];
          break;
        case 4: // OP_MUL_VF
          gf[stC] = gf[stB] * gf[stA];
          gf[stC + 1] = gf[stB] * gf[stA + 1];
          gf[stC + 2] = gf[stB] * gf[stA + 2];
          break;

        case 5: // OP_DIV_F
          gf[stC] = gf[stA] / gf[stB];
          break;

        case 64: // OP_BITAND
          gf[stC] = (gf[stA] | 0) & (gf[stB] | 0);
          break;

        case 65: // OP_BITOR
          gf[stC] = (gf[stA] | 0) | (gf[stB] | 0);
          break;

        case 21: // OP_GE
          gf[stC] = gf[stA] >= gf[stB] ? 1 : 0;
          break;
        case 20: // OP_LE
          gf[stC] = gf[stA] <= gf[stB] ? 1 : 0;
          break;
        case 23: // OP_GT
          gf[stC] = gf[stA] > gf[stB] ? 1 : 0;
          break;
        case 22: // OP_LT
          gf[stC] = gf[stA] < gf[stB] ? 1 : 0;
          break;
        case 62: // OP_AND
          gf[stC] = (gf[stA] !== 0 && gf[stB] !== 0) ? 1 : 0;
          break;
        case 63: // OP_OR
          gf[stC] = (gf[stA] !== 0 || gf[stB] !== 0) ? 1 : 0;
          break;

        case 44: // OP_NOT_F
          gf[stC] = (gf[stA] === 0) ? 1 : 0;
          break;
        case 45: // OP_NOT_V
          gf[stC] = (gf[stA] === 0 && gf[stA + 1] === 0 && gf[stA + 2] === 0) ?
            1 :
            0;
          break;
        case 46: // OP_NOT_S
          gf[stC] = (gi[stA] === 0 || vm.prStringsData[gi[stA]] === 0) ? 1 : 0;
          break;
        case 48: // OP_NOT_FNC
          gf[stC] = (gi[stA] === 0) ? 1 : 0;
          break;
        case 47: // OP_NOT_ENT
          gf[stC] = (gi[stA] === 0) ? 1 : 0;
          // C: (PROG_TO_EDICT(a->edict) == sv.edicts)
          // edict index 0 is the world entity
          break;

        case 10: // OP_EQ_F
          gf[stC] = (gf[stA] === gf[stB]) ? 1 : 0;
          break;
        case 11: // OP_EQ_V
          gf[stC] = (gf[stA] === gf[stB] &&
              gf[stA + 1] === gf[stB + 1] &&
              gf[stA + 2] === gf[stB + 2]) ?
            1 :
            0;
          break;
        case 12: // OP_EQ_S
          gf[stC] = prStrcmpOfs(gi[stA], gi[stB]) === 0 ? 1 : 0;
          break;
        case 13: // OP_EQ_E
          gf[stC] = (gi[stA] === gi[stB]) ? 1 : 0;
          break;
        case 14: // OP_EQ_FNC
          gf[stC] = (gi[stA] === gi[stB]) ? 1 : 0;
          break;

        case 15: // OP_NE_F
          gf[stC] = (gf[stA] !== gf[stB]) ? 1 : 0;
          break;
        case 16: // OP_NE_V
          gf[stC] = (gf[stA] !== gf[stB] ||
              gf[stA + 1] !== gf[stB + 1] ||
              gf[stA + 2] !== gf[stB + 2]) ?
            1 :
            0;
          break;
        case 17: // OP_NE_S
          // C stores strcmp()'s raw result here, not a boolean
          gf[stC] = prStrcmpOfs(gi[stA], gi[stB]);
          break;
        case 18: // OP_NE_E
          gf[stC] = (gi[stA] !== gi[stB]) ? 1 : 0;
          break;
        case 19: // OP_NE_FNC
          gf[stC] = (gi[stA] !== gi[stB]) ? 1 : 0;
          break;

        case 31: // OP_STORE_F
        case 34: // OP_STORE_ENT
        case 35: // OP_STORE_FLD integers
        case 33: // OP_STORE_S
        case 36: // OP_STORE_FNC pointers
          gi[stB] = gi[stA];
          break;
        case 32: // OP_STORE_V
          gi[stB] = gi[stA];
          gi[stB + 1] = gi[stA + 1];
          gi[stB + 2] = gi[stA + 2];
          break;

        case 37: // OP_STOREP_F
        case 40: // OP_STOREP_ENT
        case 41: // OP_STOREP_FLD integers
        case 39: // OP_STOREP_S
        case 42: { // OP_STOREP_FNC pointers
          // b->_int is an edict index + field offset encoded
          // In C: ptr = (eval_t *)((byte *)sv.edicts + b->_int);
          // In JS: we encode as { edictIndex, fieldOfs }
          const addr = gi[stB];
          const edictIndex = (addr >> 16) & 0xFFFF;
          const fieldOfs = addr & 0xFFFF;
          edicts[edictIndex]._intView[fieldOfs] = gi[stA];
          break;
        }

        case 38: { // OP_STOREP_V
          const addr = gi[stB];
          const edictIndex = (addr >> 16) & 0xFFFF;
          const fieldOfs = addr & 0xFFFF;
          const iv = edicts[edictIndex]._intView;
          iv[fieldOfs] = gi[stA];
          iv[fieldOfs + 1] = gi[stA + 1];
          iv[fieldOfs + 2] = gi[stA + 2];
          break;
        }

        case 30: { // OP_ADDRESS
          const ed = PROG_TO_EDICT(gi[stA]);
          if (
            ed === edicts[0] &&
            sv.state === ss_active
          ) {
            vm.prXstatement = s;
            prRunError("assignment to world entity");
          }

          // Encode edict index and field offset into a single int
          // b->_int is the field offset within the edict
          gi[stC] = (ed.index << 16) | (gi[stB] & 0xFFFF);
          break;
        }

        case 24: // OP_LOAD_F
        case 28: // OP_LOAD_FLD
        case 27: // OP_LOAD_ENT
        case 26: // OP_LOAD_S
        case 29: { // OP_LOAD_FNC
          let ed = edicts[gi[stA]];
          if (ed === undefined) ed = PROG_TO_EDICT(gi[stA]);
          gi[stC] = ed._intView[gi[stB]];
          break;
        }

        case 25: { // OP_LOAD_V
          let ed = edicts[gi[stA]];
          if (ed === undefined) ed = PROG_TO_EDICT(gi[stA]);
          const fieldOfs = gi[stB];
          const fv = ed._floatView;
          gf[stC] = fv[fieldOfs];
          gf[stC + 1] = fv[fieldOfs + 1];
          gf[stC + 2] = fv[fieldOfs + 2];
          break;
        }

        case 50: // OP_IFNOT
          if (gi[stA] === 0) {
            s += stB - 1; // offset the s++
          }
          break;

        case 49: // OP_IF
          if (gi[stA] !== 0) {
            s += stB - 1; // offset the s++
          }
          break;

        case 61: // OP_GOTO
          s += stA - 1; // offset the s++
          break;

        case 51: // OP_CALL0
        case 52: // OP_CALL1
        case 53: // OP_CALL2
        case 54: // OP_CALL3
        case 55: // OP_CALL4
        case 56: // OP_CALL5
        case 57: // OP_CALL6
        case 58: // OP_CALL7
        case 59: { // OP_CALL8
          vm.prXstatement = s;
          vm.prArgc = code[o] - OP_CALL0;

          // Not in C, which checks only for 0 and reads past the table:
          // FTEQW's execloop.h also checks the table's end. One unsigned
          // compare for both: 0 and negative numbers wrap past the end.
          const callee = gi[stA];
          if ((callee - 1) >>> 0 >= prNumfunctions - 1) {
            prRunError(
              callee === 0 ? "NULL function" : "bad function number " + callee,
            );
          }

          const newf = prFunctions[callee];

          if (newf.firstStatement < 0) {
            // negative statements are built in functions
            const i = -newf.firstStatement;
            if (i >= prNumbuiltins) {
              prRunError("Bad builtin call number");
            }
            prBuiltins[i]();
            trace = vm.prTrace;
            break;
          }

          s = prEnterFunction(newf);
          xf = vm.prXfunction!;
          break;
        }

        case 0: // OP_DONE
        case 43: // OP_RETURN
          gi[OFS_RETURN] = gi[stA];
          gi[OFS_RETURN + 1] = gi[stA + 1];
          gi[OFS_RETURN + 2] = gi[stA + 2];

          s = prLeaveFunction();
          if (vm.prDepth === exitdepth) {
            return; // all done
          }
          xf = vm.prXfunction!;
          break;

        case 60: { // OP_STATE
          const ed = PROG_TO_EDICT(globalStruct.self);
          ed.v.nextthink = globalStruct.time + 0.1;
          if (gf[stA] !== ed.v.frame) {
            ed.v.frame = gf[stA];
          }

          ed.v.think = gi[stB];
          break;
        }

        default:
          vm.prXstatement = s;
          prRunError("Bad opcode " + code[o]);
      }
    }
  } catch (e) {
    // the statement that threw is s, whatever prXstatement last held
    vm.prXstatement = s;
    if (e instanceof TypeError) {
      prCheckBadEdict();
    } else if (e instanceof PR_BadEdictError) {
      prRunError(e.message);
    }
    throw e;
  } finally {
    // Unwind, however the program ended. id's C leaves the locals of a program
    // that failed on the stack for good, and Ironwail until Host_ClearMemory
    // clears the VM. An exception that isn't a Host_Error, which the browser's
    // frame loop survives (host_guard.ts), would leave the calls there too.
    vm.prDepth = exitdepth;
    vm.localstackUsed = exitlocals;
    vm.prXfunction = exitfunction;
  }
}
