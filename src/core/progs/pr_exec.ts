/**
 * The QuakeC interpreter: runs a function of the active VM's program
 * (PR_ExecuteProgram), and aborts one with a trace (PR_RunError).
 *
 * Origin: WinQuake/pr_exec.c
 *
 * @module
 */

import { Con_Printf } from "../common/common.ts";
import {
  PR_BadEdictError,
  PR_Edicts,
  PR_GetString,
  PR_HostError,
  PR_strcmp_ofs,
  PROG_TO_EDICT,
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
import type { dfunction_t, dstatement_t } from "./pr_comp.ts";
import {
  LOCALSTACK_SIZE,
  MAX_STACK_DEPTH,
  PR_GlobalStruct,
  qcvm,
} from "./progs_state.ts";
import {
  ED_Print,
  PR_GlobalString,
  PR_GlobalStringNoContents,
} from "./pr_print.ts";
import { ss_active } from "../server/server.ts";
import { SV_Server } from "../host/server_context.ts";

const pr_opnames = [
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

export function PR_PrintStatement(s: dstatement_t): void {
  let line = "";

  if (s.op < pr_opnames.length) {
    line += pr_opnames[s.op];
    while (line.length < 10) {
      line += " ";
    }
  }

  if (s.op === OP_IF || s.op === OP_IFNOT) {
    line += PR_GlobalString(s.a) + "branch " + s.b;
  } else if (s.op === OP_GOTO) {
    line += "branch " + s.a;
  } else if (s.op >= OP_STORE_F && s.op <= OP_STORE_FNC) {
    line += PR_GlobalString(s.a);
    line += PR_GlobalStringNoContents(s.b);
  } else {
    if (s.a !== 0) {
      line += PR_GlobalString(s.a);
    }
    if (s.b !== 0) {
      line += PR_GlobalString(s.b);
    }
    if (s.c !== 0) {
      line += PR_GlobalStringNoContents(s.c);
    }
  }

  Con_Printf("%s\n", line);
}

export function PR_StackTrace(): void {
  const { pr_stack, pr_depth, pr_xfunction } = qcvm;
  if (pr_depth === 0) {
    Con_Printf("<NO STACK>\n");
    return;
  }

  pr_stack[pr_depth].f = pr_xfunction;

  for (let i = pr_depth; i >= 0; i--) {
    const f = pr_stack[i].f;

    if (!f) {
      Con_Printf("<NO FUNCTION>\n");
    } else {
      Con_Printf("%12s : %s\n", PR_GetString(f.s_file), PR_GetString(f.s_name));
    }
  }
}

/** Aborts the currently executing function */
export function PR_RunError(message: string): never {
  // Not in C, which reads past the statements: a program that ran off their
  // end has no statement to print (FTEQW's printer checks the index)
  const st = qcvm.pr_statements[qcvm.pr_xstatement];
  if (st !== undefined) {
    PR_PrintStatement(st);
  }
  PR_StackTrace();
  Con_Printf("%s\n", message);

  qcvm.pr_depth = 0; // dump the stack so host_error can shutdown functions

  PR_HostError("Program error");
}

/** Returns the new program statement counter */
export function PR_EnterFunction(f: dfunction_t): number {
  const vm = qcvm;
  const pr_stack = vm.pr_stack;
  pr_stack[vm.pr_depth].s = vm.pr_xstatement;
  pr_stack[vm.pr_depth].f = vm.pr_xfunction;
  vm.pr_depth++;

  if (vm.pr_depth >= MAX_STACK_DEPTH) {
    PR_RunError("stack overflow");
  }

  // save off any locals that the new function steps on
  const c = f.locals;
  const localstack = vm.localstack;
  const localstack_used = vm.localstack_used;
  if (localstack_used + c > LOCALSTACK_SIZE) {
    PR_RunError("PR_ExecuteProgram: locals stack overflow\n");
  }

  const gi = vm.pr_globals_int;
  for (let i = 0; i < c; i++) {
    localstack[localstack_used + i] = gi[f.parm_start + i];
  }
  vm.localstack_used = localstack_used + c;

  // copy parameters
  let o = f.parm_start;
  for (let i = 0; i < f.numparms; i++) {
    for (let j = 0; j < f.parm_size[i]; j++) {
      gi[o] = gi[OFS_PARM0 + i * 3 + j];
      o++;
    }
  }

  vm.pr_xfunction = f;
  return f.first_statement - 1; // offset the s++
}

export function PR_LeaveFunction(): number {
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  const vm = qcvm;
  if (vm.pr_depth <= 0) {
    PR_HostError("prog stack underflow");
  }

  // restore locals from the stack
  const xf = vm.pr_xfunction!;
  const c = xf.locals;
  const localstack = vm.localstack;
  const localstack_used = vm.localstack_used -= c;
  if (localstack_used < 0) {
    PR_RunError("PR_ExecuteProgram: locals stack underflow\n");
  }

  const gi = vm.pr_globals_int;
  const parm_start = xf.parm_start;
  for (let i = 0; i < c; i++) {
    gi[parm_start + i] = localstack[localstack_used + i];
  }

  // up stack
  const pr_depth = --vm.pr_depth;
  vm.pr_xfunction = vm.pr_stack[pr_depth].f;
  return vm.pr_stack[pr_depth].s;
}

/**
 * Cold path for PR_ExecuteProgram. If the statement that threw is an edict
 * opcode with an edict number outside sv.edicts, abort it with PR_RunError.
 * Any other TypeError (from a builtin, say) is left for the caller to rethrow.
 */
function PR_CheckBadEdict(): void {
  const st = qcvm.pr_statements[qcvm.pr_xstatement];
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
      n = qcvm.pr_globals_int[st.a];
      break;

    case 37: // OP_STOREP_F
    case 38: // OP_STOREP_V
    case 40: // OP_STOREP_ENT
    case 41: // OP_STOREP_FLD
    case 39: // OP_STOREP_S
    case 42: // OP_STOREP_FNC
      n = (qcvm.pr_globals_int[st.b] >> 16) & 0xFFFF;
      break;

    case 60: // OP_STATE
      n = PR_GlobalStruct().self;
      break;

    default:
      return;
  }

  if (PR_Edicts()[n] === undefined) {
    PR_RunError("bad edict number " + n);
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
 * and writes pr_xstatement only where something reads it (a call, an error,
 * this check), so its catch block stores the counter before running the check.
 */
export function PR_ExecuteProgram(fnum: number): void {
  let s: number;
  let runaway: number;
  // the active VM: a builtin that switches (PR_SwitchQCVM) switches back
  // before it returns
  const vm = qcvm;

  // Not in C, which reads before the table for a negative number (FTEQW
  // checks it)
  if (fnum <= 0 || fnum >= vm.pr_functions.length) {
    // Not in C, which prints stray memory: a self that names no edict isn't
    // printed, so the Host_Error below comes out rather than a TypeError
    const self = PR_GlobalStruct().self;
    if (self !== 0) {
      const ed = PROG_TO_EDICT(self);
      if (ed !== undefined) {
        ED_Print(ed);
      }
    }
    PR_HostError("PR_ExecuteProgram: NULL function");
  }

  const f = vm.pr_functions[fnum];

  // Deliberate deviation from id (100000): Quakespasm-Spiked's 0x10000000
  // statements before "runaway loop error", for mods with big loops
  // (Ironwail stops at 0x1000000)
  runaway = 0x10000000;
  vm.pr_trace = false;

  // make a stack frame
  const exitdepth = vm.pr_depth;
  const exitlocals = vm.localstack_used;
  const exitfunction = vm.pr_xfunction;

  s = PR_EnterFunction(f);

  // The VM state the loop reads, in locals (qcvm's fields, progs_state.ts).
  // None of these change while a program runs: PR_LoadProgs and
  // SV_SpawnServer, which replace them, can't run from QuakeC. pr_trace and
  // pr_xfunction can, so trace and xf are re-read where they may change.
  const gf = vm.pr_globals_float;
  const gi = vm.pr_globals_int;
  const code = vm.pr_code;
  const pr_global_struct = vm.pr_global_struct!;
  const pr_functions = vm.pr_functions;
  const pr_builtins = vm.pr_builtins;
  const pr_numbuiltins = vm.pr_numbuiltins;
  const pr_numfunctions = pr_functions.length;
  // PR_EdictTable (progs.ts), inline: server_t for the server's VM
  const sv = vm.edict_table !== null ? vm.edict_table : SV_Server();
  const edicts = sv.edicts!; // grows in place (ED_GrowEdicts)
  let xf = vm.pr_xfunction!; // pr_xfunction, which only PR_EnterFunction and PR_LeaveFunction change
  // pr_trace, which only the traceon and traceoff builtins change (and a
  // nested PR_ExecuteProgram, which clears it), so it's re-read after a builtin
  let trace = false;

  // pr_xstatement is only read by PR_EnterFunction, PR_RunError, a builtin
  // and the catch below, so it is stored at those points, not per statement.
  try {
    while (true) {
      s++; // next statement

      const o = s << 2;
      const stA = code[o + 1];
      const stB = code[o + 2];
      const stC = code[o + 3];

      if (!--runaway) {
        vm.pr_xstatement = s;
        PR_RunError("runaway loop error");
      }

      xf.profile++;

      if (trace) {
        vm.pr_xstatement = s;
        // past the end, the default case's PR_RunError reports it
        if (s < vm.pr_statements.length) {
          PR_PrintStatement(vm.pr_statements[s]);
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
          gf[stC] = (gi[stA] === 0 || vm.pr_strings_data[gi[stA]] === 0) ?
            1 :
            0;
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
          gf[stC] = PR_strcmp_ofs(gi[stA], gi[stB]) === 0 ? 1 : 0;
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
          gf[stC] = PR_strcmp_ofs(gi[stA], gi[stB]);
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
            vm.pr_xstatement = s;
            PR_RunError("assignment to world entity");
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
          vm.pr_xstatement = s;
          vm.pr_argc = code[o] - OP_CALL0;

          // Not in C, which checks only for 0 and reads past the table:
          // FTEQW's execloop.h also checks the table's end. One unsigned
          // compare for both: 0 and negative numbers wrap past the end.
          const callee = gi[stA];
          if ((callee - 1) >>> 0 >= pr_numfunctions - 1) {
            PR_RunError(
              callee === 0 ? "NULL function" : "bad function number " + callee,
            );
          }

          const newf = pr_functions[callee];

          if (newf.first_statement < 0) {
            // negative statements are built in functions
            const i = -newf.first_statement;
            if (i >= pr_numbuiltins) {
              PR_RunError("Bad builtin call number");
            }
            pr_builtins[i]();
            trace = vm.pr_trace;
            break;
          }

          s = PR_EnterFunction(newf);
          xf = vm.pr_xfunction!;
          break;
        }

        case 0: // OP_DONE
        case 43: // OP_RETURN
          gi[OFS_RETURN] = gi[stA];
          gi[OFS_RETURN + 1] = gi[stA + 1];
          gi[OFS_RETURN + 2] = gi[stA + 2];

          s = PR_LeaveFunction();
          if (vm.pr_depth === exitdepth) {
            return; // all done
          }
          xf = vm.pr_xfunction!;
          break;

        case 60: { // OP_STATE
          const ed = PROG_TO_EDICT(pr_global_struct.self);
          ed.v.nextthink = pr_global_struct.time + 0.1;
          if (gf[stA] !== ed.v.frame) {
            ed.v.frame = gf[stA];
          }

          ed.v.think = gi[stB];
          break;
        }

        default:
          vm.pr_xstatement = s;
          PR_RunError("Bad opcode " + code[o]);
      }
    }
  } catch (e) {
    // the statement that threw is s, whatever pr_xstatement last held
    vm.pr_xstatement = s;
    if (e instanceof TypeError) {
      PR_CheckBadEdict();
    } else if (e instanceof PR_BadEdictError) {
      PR_RunError(e.message);
    }
    throw e;
  } finally {
    // Unwind, however the program ended. id's C leaves the locals of a program
    // that failed on the stack for good, and Ironwail until Host_ClearMemory
    // clears the VM. An exception that isn't a Host_Error, which the browser's
    // frame loop survives (host_guard.ts), would leave the calls there too.
    vm.pr_depth = exitdepth;
    vm.localstack_used = exitlocals;
    vm.pr_xfunction = exitfunction;
  }
}
