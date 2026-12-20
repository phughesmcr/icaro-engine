/**
 * The QuakeC interpreter: runs a function of the active VM's program
 * (prExecuteProgram), and aborts one with a trace (prRunError).
 *
 * Origin: WinQuake/pr_exec.c
 *
 * @module
 */

import { conPrintf } from "../console/print.ts";
import {
  LOCALSTACK_SIZE,
  MAX_STACK_DEPTH,
  prGlobalStruct,
  prHostError,
  PRVectorRangeError,
  type Qcvm,
  qcvm,
  svServer,
} from "./progs.ts";
import { PRBadEdictError, prEdictTable, prProgToEdict } from "./edict_mem.ts";
import { prGetString, prStrcmpOfs, prStringIsEmpty } from "./progs_strings.ts";
import {
  OFS_PARM0,
  OFS_RETURN,
  OP_CALL0,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
  OP_STORE_F,
  OP_STORE_FNC,
  OPX_COUNT,
} from "./opcodes.ts";
import type { DFunction } from "./opcodes.ts";
import * as opcodes from "./opcodes.ts";
import { prExecExt } from "./exec_ext.ts";
import { PRPointerError, prPtrEdict } from "./pointer.ts";
import {
  edPrint,
  prGlobalString,
  prGlobalStringNoContents,
} from "./value_print.ts";
import { ss_active } from "../sim/edict_constants.ts";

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

// the names of FTE's opcodes, and Icaro's OPX_ ones, past id's: built when a
// trace or an error first prints one
let extOpnames: Map<number, string> | null = null;

/**
 * An opcode's name as a trace prints it: id's table for its own, and the
 * names opcodes.ts gives FTE's and Icaro's (OP_ADD_I, OPX_ADDRESS) past them.
 * undefined for a number that is none, such as a version 6 program's opcode
 * past id's with 0x10000 set (prHideExtendedOps). Not in C, which has only id's.
 */
export function prOpName(op: number): string | undefined {
  if (op >= 0 && op < prOpnames.length) return prOpnames[op];
  if (extOpnames === null) {
    extOpnames = new Map();
    for (const [key, value] of Object.entries(opcodes)) {
      const name = /^OPX?_([A-Z0-9_]+)$/.exec(key);
      if (
        typeof value !== "number" || name === null || key === "OPX_COUNT" ||
        extOpnames.has(value)
      ) {
        continue;
      }
      extOpnames.set(value, name[1]);
    }
  }
  return extOpnames.get(op);
}

/**
 * Prints statement s, or nothing for a number outside the program.
 * @see WinQuake/pr_exec.c PR_PrintStatement
 */
function prPrintStatement(s: number): void {
  const code = qcvm.prCode;
  const o = s * 4;
  // Not in C, which reads past the statements: a program that ran off their
  // end has no statement to print (FTEQW's printer checks the index)
  if (o < 0 || o >= code.length) return;
  const op = code[o], a = code[o + 1], b = code[o + 2], c = code[o + 3];
  let line = "";

  const name = prOpName(op);
  if (name !== undefined) {
    line += name;
    while (line.length < 10) {
      line += " ";
    }
  }

  if (op === OP_IF || op === OP_IFNOT) {
    line += prGlobalString(a) + "branch " + b;
  } else if (op === OP_GOTO) {
    line += "branch " + a;
  } else if (op >= OP_STORE_F && op <= OP_STORE_FNC) {
    line += prGlobalString(a);
    line += prGlobalStringNoContents(b);
  } else {
    if (a !== 0) {
      line += prGlobalString(a);
    }
    if (b !== 0) {
      line += prGlobalString(b);
    }
    if (c !== 0) {
      line += prGlobalStringNoContents(c);
    }
  }

  conPrintf("%s\n", line);
}

/** @see WinQuake/pr_exec.c PR_StackTrace */
function prStackTrace(): void {
  const { prStack, prDepth, prXfunction } = qcvm;
  if (prDepth === 0) {
    conPrintf("<NO STACK>\n");
    return;
  }

  prStack[prDepth].f = prXfunction;

  for (let i = prDepth; i >= 0; i--) {
    const f = prStack[i].f;

    if (f === null) {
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
  prPrintStatement(qcvm.prXstatement);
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

/**
 * A frame's locals that the stack no longer holds. Thrown by prLeaveFunction,
 * which doesn't know the statement that returned, for prRun to make a
 * prRunError at it.
 */
class PRStackError extends Error {}

/** @see WinQuake/pr_exec.c PR_LeaveFunction */
function prLeaveFunction(): number {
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
    // prRun's catch reports it: the statement counter is a local there, and
    // prXstatement holds the last call's or error's
    throw new PRStackError("PR_ExecuteProgram: locals stack underflow\n");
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
 * Cold path, for prRun's catch and prExecuteProgram's direct builtin call:
 * turn an error a builtin or opcode threw for a bad edict, pointer, vector
 * offset or locals stack into a PR_RunError. Any other error returns, for the
 * caller to rethrow.
 */
function prRunErrorFromThrow(e: unknown): void {
  if (
    e instanceof PRBadEdictError || e instanceof PRPointerError ||
    e instanceof PRVectorRangeError || e instanceof PRStackError
  ) {
    prRunError(e.message);
  }
}

/**
 * Cold path for prExecuteProgram. If the statement that threw is an edict
 * opcode with an edict number outside sv.edicts, abort it with prRunError.
 * Any other TypeError (from a builtin, say) is left for the caller to rethrow.
 */
function prCheckBadEdict(): void {
  const code = qcvm.prCode;
  const o = qcvm.prXstatement * 4;
  if (o < 0 || o >= code.length) {
    return;
  }

  const op = code[o];
  let n: number;
  switch (op) {
    case 30: // OP_ADDRESS
    case 300: // OPX_ADDRESS (a version 7 progs' OP_ADDRESS)
    case 126: // OP_LOAD_I (FTE), which shares OP_LOAD_F's case
    case 153: // OP_LOAD_P (FTE)
    case 24: // OP_LOAD_F
    case 25: // OP_LOAD_V
    case 28: // OP_LOAD_FLD
    case 27: // OP_LOAD_ENT
    case 26: // OP_LOAD_S
    case 29: // OP_LOAD_FNC
      n = qcvm.prGlobalsInt[code[o + 1]];
      break;

    case 37: // OP_STOREP_F
    case 38: // OP_STOREP_V
    case 40: // OP_STOREP_ENT
    case 41: // OP_STOREP_FLD
    case 39: // OP_STOREP_S
    case 42: // OP_STOREP_FNC
      n = (qcvm.prGlobalsInt[code[o + 2]] >> 16) & 0xFFFF;
      break;

    case 60: // OP_STATE
      n = prGlobalStruct().self;
      break;

    default:
      return;
  }

  // with no map there is no edict to name (prEdicts() would throw a plain Error
  // here, and replace the TypeError)
  const edicts = prEdictTable().edicts;
  if (edicts === null || edicts[n] === undefined) {
    prRunError("bad edict number " + n);
  }
}

/**
 * Whether OP_CASE's value, the global a, equals the switch's, the global ref,
 * under the comparison kind its SWITCH named: float, vector, string, or an int
 * (entity, function, OP_SWITCH_I).
 * @see FTEQW engine/qclib/pr_exec.c casecmp
 */
function prCaseMatches(
  vm: Qcvm,
  kind: number,
  ref: number,
  a: number,
): boolean {
  const gi = vm.prGlobalsInt;
  const gf = vm.prGlobalsFloat;
  switch (kind) {
    case 0:
      return gf[ref] === gf[a];
    case 1:
      return gf[ref] === gf[a] && gf[ref + 1] === gf[a + 1] &&
        gf[ref + 2] === gf[a + 2];
    case 2:
      return prStrcmpOfs(gi[ref], gi[a]) === 0;
    default:
      return gi[ref] === gi[a];
  }
}

/**
 * Whether the switch's value is in OP_CASERANGE's range, the globals a to b.
 * A string has no range.
 * @see FTEQW engine/qclib/pr_exec.c casecmprange
 */
function prCaseInRange(
  vm: Qcvm,
  kind: number,
  ref: number,
  a: number,
  b: number,
): boolean {
  const gi = vm.prGlobalsInt;
  const gf = vm.prGlobalsFloat;
  switch (kind) {
    case 0:
      return gf[ref] >= gf[a] && gf[ref] <= gf[b];
    case 1:
      for (let i = 0; i < 3; i++) {
        if (!(gf[ref + i] >= gf[a + i] && gf[ref + i] <= gf[b + i])) {
          return false;
        }
      }
      return true;
    case 2:
      throw new PRPointerError("OP_CASERANGE type not supported");
    default:
      return gi[ref] >= gi[a] && gi[ref] <= gi[b];
  }
}

/**
 * The interpretation main loop: runs the active VM's function fnum.
 *
 * Port addition: in C a bad edict number in OP_LOAD_*, OP_STOREP_*,
 * OP_ADDRESS (a version 7 progs' OPX_ADDRESS) or OP_STATE reads or writes stray memory (Ironwail range-checks
 * only under PARANOID). A number below sv.maxEdicts is not bad: as in C it
 * reads a zeroed edict (PROG_TO_EDICT grows sv.edicts). For a negative one,
 * or one at or past sv.maxEdicts, sv.edicts[ n ] is undefined and the opcode
 * throws a TypeError, which hostFrame rethrows and the room dies. Turn that
 * into a PR_RunError (a Host_Error, as Ironwail's PARANOID NUM_FOR_EDICT
 * check does). A builtin's edict argument, and an edict opcode of FTE's
 * (OP_THINKTIME, OP_STOREF_*, OP_LOAD_I64), do the same: prBuiltinEdict throws a
 * PRBadEdictError. The check runs only after a throw, so the interpreter
 * loop pays nothing for it. The loop keeps its statement counter in a local
 * and writes prXstatement only where something reads it (a call, an error,
 * this check), so its catch block stores the counter before running the check.
 * @see WinQuake/pr_exec.c PR_ExecuteProgram
 */
export function prExecuteProgram(fnum: number): void {
  // the active VM: a builtin that switches (prSwitchQCVM) switches back
  // before it returns
  const vm = qcvm;

  // Not in C, which reads before the table for a negative number (FTEQW
  // checks it)
  if (fnum <= 0 || fnum >= vm.prFunctions.length) {
    // Not in C, which prints stray memory: a self that names no edict isn't
    // printed, so the hostError below comes out rather than a TypeError
    const self = prGlobalStruct().self;
    if (self !== 0) {
      const ed = prProgToEdict(self);
      if (ed !== undefined) {
        edPrint(ed);
      }
    }
    prHostError("PR_ExecuteProgram: NULL function");
  }

  const f = vm.prFunctions[fnum];

  // Not in id's, whose callers only reach QuakeC: a function bound to a
  // builtin (an extension function a progs declares as `= #n`) runs it
  // directly, as FTEQW does. The call's argument count is not changed.
  // @see FTEQW engine/qclib/pr_exec.c PR_ExecuteProgram
  if (f.firstStatement < 0) {
    const i = -f.firstStatement;
    if (i >= vm.prNumbuiltins) {
      prHostError("PR_ExecuteProgram: bad builtin call number");
    }
    // The call is outside prRun's try, so it gets the same conversion of a
    // bad edict, pointer or vector into a PR_RunError (FTEQW's builtins call
    // PR_RunError themselves; id's, QuakeSpasm's and Ironwail's have no such
    // entry). The try is here, not in the opcode loop. A TypeError is not
    // converted: there is no statement to check.
    try {
      vm.prBuiltins[i]();
    } catch (e) {
      // At the top level there is no statement of its own: don't print the
      // last one that ran. Inside a builtin's nested call, the calling
      // statement is the one to print.
      if (vm.prDepth === 0) {
        vm.prXstatement = -1;
      }
      prRunErrorFromThrow(e);
      throw e;
    }
    vm.prAbort = false; // abort or sleep: there is no frame of its to end
    return;
  }

  // make a stack frame
  const exitdepth = vm.prDepth;
  const exitlocals = vm.localstackUsed;
  const exitfunction = vm.prXfunction;

  prRun(prEnterFunction(f), exitdepth, exitlocals, exitfunction);
}

/**
 * The interpretation main loop, from statement s (the one before the first to
 * run) in the frames above exitdepth, until they have all returned.
 * prExecuteProgram enters a function and runs it; a thread (thread.ts)
 * enters its frames and runs from where they stopped.
 * @see WinQuake/pr_exec.c PR_ExecuteProgram
 */
export function prRun(
  s: number,
  exitdepth: number,
  exitlocals: number,
  exitfunction: DFunction | null,
): void {
  // the active VM: a builtin that switches (prSwitchQCVM) switches back
  // before it returns
  const vm = qcvm;

  // Deliberate deviation from id (100000): Quakespasm-Spiked's 0x10000000
  // statements before "runaway loop error", for mods with big loops
  // (Ironwail stops at 0x1000000)
  let runaway = 0x10000000;
  vm.prTrace = false;

  // the call a builtin that ends it (abort, sleep) ends
  const exitOuter = vm.prExitDepth;
  vm.prExitDepth = exitdepth;

  // The VM state the loop reads, in locals (qcvm's fields, progs.ts).
  // None of these change while a program runs: prLoadProgs and
  // svSpawnServer, which replace them, can't run from QuakeC. prTrace and
  // prXfunction can, so trace and xf are re-read where they may change.
  const gf = vm.prGlobalsFloat;
  const gi = vm.prGlobalsInt;
  const code = vm.prCode;
  const globalStruct = vm.prGlobalStruct!;
  const prFunctions = vm.prFunctions;
  const prBuiltins = vm.prBuiltins;
  const prNumbuiltins = vm.prNumbuiltins;
  const prNumfunctions = prFunctions.length;
  // prEdictTable (edict_mem.ts), inline: Server for the server's VM
  const sv = vm.edictTable !== null ? vm.edictTable : svServer();
  const edicts = sv.edicts!; // grows in place (edGrowEdicts)
  let xf = vm.prXfunction!; // prXfunction, which only prEnterFunction and prLeaveFunction change
  // prTrace, which only the traceon and traceoff builtins change (and a
  // nested prExecuteProgram, which clears it), so it's re-read after a builtin
  let trace = false;
  // the switch a program is in: how its CASEs compare, and the global they
  // compare with (a SWITCH is followed at once by its CASEs)
  let swKind = 0;
  let swRef = 0;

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
        prPrintStatement(s);
      }

      // The case labels are integer literals, not the OP_ constants, so V8
      // compiles the switch to a jump table. An imported constant is not a
      // literal to it and turns the switch into a chain of comparisons.
      // tests/vm/exec_test.ts checks each label against opcodes.ts.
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
          gf[stC] = prStringIsEmpty(gi[stA]) ? 1 : 0;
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

        case 113: // OP_STORE_I
        case 152: // OP_STORE_P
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
          const ed = prProgToEdict(gi[stA]);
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

        case 126: // OP_LOAD_I
        case 153: // OP_LOAD_P
        case 24: // OP_LOAD_F
        case 28: // OP_LOAD_FLD
        case 27: // OP_LOAD_ENT
        case 26: // OP_LOAD_S
        case 29: { // OP_LOAD_FNC
          let ed = edicts[gi[stA]];
          if (ed === undefined) ed = prProgToEdict(gi[stA]);
          gi[stC] = ed._intView[gi[stB]];
          break;
        }

        case 25: { // OP_LOAD_V
          let ed = edicts[gi[stA]];
          if (ed === undefined) ed = prProgToEdict(gi[stA]);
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
        case 59: // OP_CALL8
        case 105: // OP_CALL1H
        case 106: // OP_CALL2H
        case 107: // OP_CALL3H
        case 108: // OP_CALL4H
        case 109: // OP_CALL5H
        case 110: // OP_CALL6H
        case 111: // OP_CALL7H
        case 112: { // OP_CALL8H
          vm.prXstatement = s;
          const callOp = code[o];
          if (callOp < 105) {
            vm.prArgc = callOp - OP_CALL0;
          } else {
            // Hexen II's convention: the statement holds the first parms
            vm.prArgc = callOp - 104;
            gi[OFS_PARM0] = gi[stB];
            gi[OFS_PARM0 + 1] = gi[stB + 1];
            gi[OFS_PARM0 + 2] = gi[stB + 2];
            if (callOp > 105) {
              gi[OFS_PARM0 + 3] = gi[stC];
              gi[OFS_PARM0 + 4] = gi[stC + 1];
              gi[OFS_PARM0 + 5] = gi[stC + 2];
            }
          }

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
            if (vm.prAbort) {
              // abort or sleep: the call is over, and its frames unwind as
              // if they had returned
              vm.prAbort = false;
              while (vm.prDepth > exitdepth) {
                prLeaveFunction();
              }
              return;
            }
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

        // FTE's opcodes (opcodes.ts): the integer ones run here, the rest in
        // exec_ext.ts
        case 116: // OP_ADD_I
          gi[stC] = gi[stA] + gi[stB];
          break;
        case 119: // OP_SUB_I
          gi[stC] = gi[stA] - gi[stB];
          break;
        case 132: // OP_MUL_I
          gi[stC] = Math.imul(gi[stA], gi[stB]);
          break;
        case 130: // OP_BITAND_I
          gi[stC] = gi[stA] & gi[stB];
          break;
        case 131: // OP_BITOR_I
          gi[stC] = gi[stA] | gi[stB];
          break;
        case 140: // OP_BITXOR_I
          gi[stC] = gi[stA] ^ gi[stB];
          break;
        case 141: // OP_RSHIFT_I
          gi[stC] = gi[stA] >> gi[stB];
          break;
        case 142: // OP_LSHIFT_I
          gi[stC] = gi[stA] << gi[stB];
          break;
        case 134: // OP_EQ_I
          gi[stC] = gi[stA] === gi[stB] ? 1 : 0;
          break;
        case 135: // OP_NE_I
          gi[stC] = gi[stA] !== gi[stB] ? 1 : 0;
          break;
        case 138: // OP_NOT_I
          gi[stC] = gi[stA] === 0 ? 1 : 0;
          break;
        case 161: // OP_LE_I
          gi[stC] = gi[stA] <= gi[stB] ? 1 : 0;
          break;
        case 162: // OP_GE_I
          gi[stC] = gi[stA] >= gi[stB] ? 1 : 0;
          break;
        case 163: // OP_LT_I
          gi[stC] = gi[stA] < gi[stB] ? 1 : 0;
          break;
        case 164: // OP_GT_I
          gi[stC] = gi[stA] > gi[stB] ? 1 : 0;
          break;
        case 122: // OP_CONV_ITOF
          gf[stC] = gi[stA];
          break;
        case 123: // OP_CONV_FTOI
          gi[stC] = gf[stA];
          break;

        // an empty string is true: only a null one isn't (FTE's OP_IF_S)
        case 137: // OP_IF_S
          if (gi[stA] !== 0) {
            s += stB - 1;
          }
          break;
        case 136: // OP_IFNOT_S
          if (gi[stA] === 0) {
            s += stB - 1;
          }
          break;
        case 217: // OP_IF_F
          if ((gi[stA] & 0x7FFFFFFF) !== 0) {
            s += stB - 1;
          }
          break;
        case 218: // OP_IFNOT_F
          if ((gi[stA] & 0x7FFFFFFF) === 0) {
            s += stB - 1;
          }
          break;

        // switch: a SWITCH names the value and how a CASE compares to it,
        // and each CASE reads the value again
        case 98: // OP_SWITCH_F
        case 99: // OP_SWITCH_V
        case 100: // OP_SWITCH_S
        case 101: // OP_SWITCH_E
        case 102: // OP_SWITCH_FNC
          swKind = code[o] - 98;
          swRef = stA;
          s += stB - 1;
          break;
        case 215: // OP_SWITCH_I
          swKind = 3;
          swRef = stA;
          s += stB - 1;
          break;
        case 103: // OP_CASE
          if (prCaseMatches(vm, swKind, swRef, stA)) {
            s += stB - 1;
          }
          break;
        case 104: // OP_CASERANGE
          if (prCaseInRange(vm, swKind, swRef, stA, stB)) {
            s += stC - 1;
          }
          break;

        case 211: // OP_BOUNDCHECK: b is the bound and c the lowest value
          if (gi[stA] >>> 0 < stC >>> 0 || gi[stA] >>> 0 >= stB >>> 0) {
            vm.prXstatement = s;
            prRunError(
              "Progs boundcheck failed. Value is " + gi[stA] +
                ". Must be " + (stC >>> 0) + "<=value<" + (stB >>> 0),
            );
          }
          break;

        // a byte pointer to a field, and a store through one with an index
        // (the program's opcodes 30 and 38 were rewritten when it loaded)
        case 300: { // OPX_ADDRESS
          const ed = prProgToEdict(gi[stA]);
          if (ed === edicts[0] && sv.state === ss_active) {
            vm.prXstatement = s;
            prRunError("assignment to world entity");
          }
          gi[stC] = prPtrEdict(ed.index, gi[stB] << 2);
          break;
        }

        case 60: { // OP_STATE
          const ed = prProgToEdict(globalStruct.self);
          ed.v.nextthink = globalStruct.time + 0.1;
          if (gf[stA] !== ed.v.frame) {
            ed.v.frame = gf[stA];
          }

          ed.v.think = gi[stB];
          break;
        }

        default:
          vm.prXstatement = s;
          if (code[o] > 65 && code[o] < OPX_COUNT) {
            prExecExt(vm, code[o], stA, stB, stC);
            break;
          }
          // a version 6 program's opcode past id's has 0x10000 set (prHideExtendedOps)
          prRunError(
            "Bad opcode " + (code[o] >= 0x10000 ? code[o] & 0xFFFF : code[o]),
          );
      }
    }
  } catch (e) {
    // the statement that threw is s, whatever prXstatement last held
    vm.prXstatement = s;
    if (e instanceof TypeError) {
      prCheckBadEdict();
    } else {
      prRunErrorFromThrow(e);
    }
    throw e;
  } finally {
    // Unwind, however the program ended. id's C leaves the locals of a program
    // that failed on the stack for good, and Ironwail until Host_ClearMemory
    // clears the VM. An exception that isn't a hostError, which the browser's
    // frame loop survives (host_guard.ts), would leave the calls there too.
    vm.prDepth = exitdepth;
    vm.localstackUsed = exitlocals;
    vm.prXfunction = exitfunction;
    vm.prExitDepth = exitOuter;
  }
}
