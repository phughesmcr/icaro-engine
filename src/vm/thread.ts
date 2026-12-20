/**
 * QuakeC threads, FTE's: `fork` copies the running call's QuakeC frames,
 * `sleep` parks them, and `abort` ends the call. A thread resumes from the
 * statement after the builtin, in a later frame, with the locals it had; the
 * other globals are the program's, shared and live.
 *
 * Deliberate deviations from FTE (common/pr_bgcmd.c): a thread's `other` is
 * the `other` it was made with (FTE saves `self` twice), and none of them
 * outlives the program: they are dropped when one loads, and a save does not
 * keep them.
 *
 * Origin: Icaro; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/qclib/pr_exec.c
 *
 * @module
 */

import { type DFunction, OFS_PARM0, OFS_RETURN } from "./opcodes.ts";
import { prRun, prRunError } from "./exec.ts";
import { LOCALSTACK_SIZE, MAX_STACK_DEPTH, type Qcvm, qcvm } from "./progs.ts";

/** Threads one VM may have waiting */
export const MAX_THREADS = 4096;

/** A QuakeC function's frame in a thread */
interface PrThreadFrame {
  f: DFunction;
  /** the statement it stopped at: its call to a deeper frame, or the builtin */
  s: number;
  /** its locals: the globals from f.parmStart, f.locals of them */
  locals: Int32Array;
}

/**
 * A parked call
 * @see FTEQW engine/qclib/pr_comp.h qcthread_t
 */
export interface PrThread {
  /** the `time` global it wakes at */
  resumeTime: number;
  frames: PrThreadFrame[];
  self: number;
  other: number;
}

/**
 * Copies the frames of the running call into a thread that wakes at
 * resumeTime. The call is the frames above vm.prExitDepth, the top one being
 * the function that called the builtin.
 * @see FTEQW engine/qclib/pr_exec.c PR_ForkStack
 */
function prCapture(vm: Qcvm, resumeTime: number): void {
  // prThreadsRun leaves the slots of the threads it has run in the array
  if (vm.prThreads.length - vm.prThreadsStale >= MAX_THREADS) {
    prRunError("too many threads");
  }

  const count = vm.prDepth - vm.prExitDepth;
  const fs: DFunction[] = new Array(count);
  const ss: number[] = new Array(count);
  let used = 0;
  for (let j = 0; j < count; j++) {
    const top = j === count - 1;
    fs[j] = top ? vm.prXfunction! : vm.prStack[vm.prExitDepth + 1 + j].f!;
    ss[j] = top ? vm.prXstatement : vm.prStack[vm.prExitDepth + 1 + j].s;
    used += fs[j].locals;
  }

  // Each frame entered by saving what its locals' slots held, which is its
  // own caller's locals when it recursed. So a frame's locals are in the copy
  // the next frame of the same function made, or in the globals if none did.
  const gi = vm.prGlobalsInt;
  const base = vm.localstackUsed - used;
  const frames: PrThreadFrame[] = new Array(count);
  const pos: number[] = new Array(count);
  let at = base;
  for (let j = 0; j < count; j++) {
    pos[j] = at;
    at += fs[j].locals;
  }
  for (let j = 0; j < count; j++) {
    const f = fs[j];
    const locals = new Int32Array(f.locals);
    let m = j + 1;
    while (m < count && fs[m].parmStart !== f.parmStart) m++;
    if (m < count) {
      const size = Math.min(f.locals, fs[m].locals);
      locals.set(vm.localstack.subarray(pos[m], pos[m] + size));
    } else {
      locals.set(gi.subarray(f.parmStart, f.parmStart + f.locals));
    }
    frames[j] = { f, s: ss[j], locals };
  }

  const globals = vm.prGlobalStruct!;
  vm.prThreads.push({
    resumeTime,
    frames,
    self: globals.self,
    other: globals.other,
  });
}

/**
 * float(optional float delay) fork = #210: the thread that calls it gets 0 and
 * goes on; a copy of it gets 1, after the delay (0 is the next frame)
 * @see FTEQW engine/common/pr_bgcmd.c PF_Fork
 */
export function pfFork(): void {
  const vm = qcvm;
  // Not FTE's, which reads the server's argument count in the client too
  const delay = vm.prArgc >= 1 ? vm.prGlobalsFloat[OFS_PARM0] : 0;
  prCapture(vm, vm.prGlobalStruct!.time + delay);
  vm.prGlobalsFloat[OFS_RETURN] = 0;
}

/**
 * void(float delay) sleep = #212: ends the call, and the rest of it runs
 * after the delay
 * @see FTEQW engine/common/pr_bgcmd.c PF_Sleep
 */
export function pfSleep(): void {
  const vm = qcvm;
  prCapture(vm, vm.prGlobalStruct!.time + vm.prGlobalsFloat[OFS_PARM0]);
  vm.prAbort = true;

  // what an engine caller of the progs reads back
  vm.prGlobalsInt.fill(0, OFS_RETURN, OFS_RETURN + 3);
}

/**
 * void(optional variant ret) abort = #211: ends the call, which is the whole
 * thread if it is one
 * @see FTEQW engine/common/pr_bgcmd.c PF_Abort
 */
export function pfAbort(): void {
  const vm = qcvm;
  vm.prAbort = true;

  // the value every call it ends returns: its argument, a vector's worth of it
  const gi = vm.prGlobalsInt;
  if (vm.prArgc >= 1) {
    gi.copyWithin(OFS_RETURN, OFS_PARM0, OFS_PARM0 + 3);
  } else {
    gi.fill(0, OFS_RETURN, OFS_RETURN + 3);
  }
}

/**
 * Sets up a thread's frames above the VM's current ones, with the locals
 * they had, and returns the statement to run from. prRun (exec.ts) does the
 * rest, and leaves the frames as it leaves any call's.
 */
export function prThreadEnter(vm: Qcvm, thread: PrThread): number {
  const frames = thread.frames;
  for (let j = 0; j < frames.length; j++) {
    const { f, locals } = frames[j];
    if (vm.prDepth + 1 >= MAX_STACK_DEPTH) {
      prRunError("stack overflow");
    }
    if (vm.localstackUsed + f.locals > LOCALSTACK_SIZE) {
      prRunError("PR_ExecuteProgram: locals stack overflow\n");
    }
    const entry = vm.prStack[vm.prDepth];
    entry.s = j === 0 ? vm.prXstatement : frames[j - 1].s;
    entry.f = j === 0 ? vm.prXfunction : frames[j - 1].f;
    vm.prDepth++;

    // save what the slots hold, as prEnterFunction does, and put the frame's
    // own locals there
    const gi = vm.prGlobalsInt;
    for (let i = 0; i < f.locals; i++) {
      vm.localstack[vm.localstackUsed + i] = gi[f.parmStart + i];
      gi[f.parmStart + i] = locals[i];
    }
    vm.localstackUsed += f.locals;
    vm.prXfunction = f;
  }

  vm.prGlobalsFloat[OFS_RETURN] = 1; // fork's and sleep's return, in the thread
  return frames[frames.length - 1].s;
}

/**
 * Runs the threads of the active VM that are due: each wakes with the `self`
 * and `other` it was made with, and anything it forks or sleeps waits for a
 * later call. Once a frame, after the program's StartFrame, as FTE's
 * PR_RunThreads. A thread's error is the program's.
 * @see FTEQW engine/common/pr_bgcmd.c PR_RunThreads
 */
export function prThreadsRun(): void {
  const vm = qcvm;
  if (vm.prThreads.length === 0) return;

  const globals = vm.prGlobalStruct!;
  const threads = vm.prThreads;
  const count = threads.length; // what a thread forks or sleeps goes after
  const self = globals.self;
  const other = globals.other;

  // The threads still waiting move down in place, so a frame allocates
  // nothing. `kept` is how many there are so far, `done` how many of the
  // first `count` have been looked at; the slots between are stale, and
  // prCapture does not count them against MAX_THREADS.
  let kept = 0;
  let done = 0;
  try {
    while (done < count) {
      const thread = threads[done++];
      if (thread.resumeTime > globals.time) {
        threads[kept++] = thread;
        continue;
      }

      vm.prThreadsStale = done - kept;
      globals.self = thread.self;
      globals.other = thread.other;
      const exitdepth = vm.prDepth;
      const exitlocals = vm.localstackUsed;
      const exitfunction = vm.prXfunction;
      try {
        prRun(prThreadEnter(vm, thread), exitdepth, exitlocals, exitfunction);
      } finally {
        vm.prDepth = exitdepth;
        vm.localstackUsed = exitlocals;
        vm.prXfunction = exitfunction;
      }
    }
  } finally {
    // After an error the thread that raised it is gone and the ones after it
    // still wait, in front of the new ones
    vm.prThreadsStale = 0;
    for (let i = done; i < threads.length; i++) threads[kept++] = threads[i];
    threads.length = kept;
  }

  globals.self = self;
  globals.other = other;
}
