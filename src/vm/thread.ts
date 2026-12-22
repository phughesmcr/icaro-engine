/**
 * QuakeC threads, FTE's: `fork` copies the running call's QuakeC frames,
 * `sleep` parks them, and `abort` ends the call. A thread resumes from the
 * statement after the builtin, in a later frame, with the locals it had; the
 * other globals are the program's, shared and live.
 *
 * Deliberate deviations from FTE (common/pr_bgcmd.c): a thread's `other` is
 * the `other` it was made with (FTE saves `self` twice), and none of them
 * outlives the program: they are dropped when a new one loads. A savegame
 * keeps them (prThreadsSave), for the same program only.
 *
 * Origin: Icaro; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/qclib/pr_exec.c
 *
 * @module
 */

import {
  DEF_SAVEGLOBAL,
  type DFunction,
  ev_entity,
  ev_string,
  OFS_PARM0,
  OFS_RETURN,
} from "./opcodes.ts";
import { prRun, prRunError } from "./exec.ts";
import { LOCALSTACK_SIZE, MAX_STACK_DEPTH, type Qcvm, qcvm } from "./progs.ts";
import {
  prAppendString,
  prGetString,
  prZoneString,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "./progs_strings.ts";
import { conWarning } from "../console/print.ts";
import {
  saveIsString,
  saveParseCount,
  saveParseWord,
  saveQuote,
  saveString,
  saveTokens,
  saveWord,
} from "./save_text.ts";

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

// savegames -- Icaro

/** A drop of everything a new level's spawn functions made */
export function prThreadsClear(): void {
  qcvm.prThreads.length = 0;
  qcvm.prThreadsStale = 0;
}

/**
 * A number that says which program this is: the header's CRC (which is
 * 16 bits), the sizes of its tables, and a hash of its statements and
 * function table. The numbers in a thread (function, statement, local) mean
 * something only in the program that made them.
 */
function progsIdentity(vm: Qcvm): string {
  const h = vm.progs!;
  let hash = 0x811c9dc5;
  const mix = (n: number) => {
    hash = Math.imul(hash ^ n, 0x01000193);
  };
  const code = vm.prCode;
  for (let i = 0; i < code.length; i++) mix(code[i]);
  for (const f of vm.prFunctions) {
    mix(f.firstStatement);
    mix(f.parmStart);
    mix(f.locals);
    mix(f.numparms);
  }
  return [
    vm.prCrc,
    h.numstatements,
    h.numfunctions,
    h.numglobals,
    h.numstrings,
    h.entityfields,
    saveWord(hash),
  ].join("-");
}

const SLOT_STRING = 1;
const SLOT_ENTITY = 2;
const SLOT_OTHER = 4;

/**
 * What the program's defs say each global slot holds: SLOT_STRING and
 * SLOT_ENTITY bits for the slot's defs of those types, SLOT_OTHER for any
 * other. A compiler may give the locals of two functions one slot, so a slot
 * can have more than one.
 */
function slotTypes(vm: Qcvm): Map<number, number> {
  const slots = new Map<number, number>();
  for (const def of vm.prGlobaldefs) {
    const type = def.type & ~DEF_SAVEGLOBAL;
    const bit = type === ev_string ?
      SLOT_STRING :
      type === ev_entity ?
      SLOT_ENTITY :
      SLOT_OTHER;
    slots.set(def.ofs, (slots.get(def.ofs) ?? 0) | bit);
  }
  return slots;
}

/** Characters of strings a load may add to the string table */
const MAX_LOAD_STRING_CHARS = 8 * 1024 * 1024;

/**
 * Adds the savegame lines of the active VM's waiting threads: `qc.progs
 * "<identity>"`, then for each thread `qc.thread <wake time> <self> <other>
 * <frames>` and a `qc.frame <function> <statement> <locals...>` per frame.
 * A local is its 8 hex digits, or, where the program's defs say it is a string
 * that is not in progs.dat's own table (a temp string, a zoned one, one a
 * parse made), the string in quotes: its offset is no use in another run.
 * Entities are numbers that the loaded game keeps, as are the other
 * words. FTEQW has no such lines.
 */
export function prThreadsSave(lines: string[]): void {
  const vm = qcvm;
  if (vm.prThreads.length === 0) return;
  if (vm.prThreadsStale !== 0) {
    // a save from inside prThreadsRun: some slots hold threads that have run
    conWarning("savegame: waiting threads were not saved\n");
    return;
  }
  const slots = slotTypes(vm);
  const numstrings = vm.progs!.numstrings;
  const stringsEnd = vm.prStringsSize;
  const data = vm.prStringsData;
  const functions = new Map<DFunction, number>();
  vm.prFunctions.forEach((f, i) => functions.set(f, i));

  lines.push(`qc.progs ${saveQuote(progsIdentity(vm))}`);
  for (const t of vm.prThreads) {
    lines.push(
      `qc.thread ${t.resumeTime} ${t.self} ${t.other} ${t.frames.length}`,
    );
    for (const frame of t.frames) {
      let line = `qc.frame ${functions.get(frame.f)} ${frame.s}`;
      for (let i = 0; i < frame.locals.length; i++) {
        const w = frame.locals[i];
        const slot = slots.get(frame.f.parmStart + i) ?? 0;
        // a string that is not progs.dat's own (and not 0, the empty one)
        // (a slot with no def at all, as an optimising compiler leaves a
        // local, counts only if the word starts a string, the byte before it
        // is 0, and a non-empty one, or an empty one that is a live zoned
        // string or the start of a temp buffer: an integer in this range that
        // happens to do so is still misread)
        line += w >= numstrings && w < stringsEnd &&
            ((slot & SLOT_STRING) !== 0 ||
              (slot === 0 && data[w - 1] === 0 &&
                (data[w] !== 0 || vm.prZoneLive.has(w) ||
                  (w - numstrings < STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH &&
                    (w - numstrings) % STRINGTEMP_LENGTH === 0)))) ?
          " " + saveQuote(prGetString(w)) :
          " " + saveWord(w);
      }
      lines.push(line);
    }
  }
}

interface ParsedFrame {
  frame: PrThreadFrame;
  /** the locals that are strings to add to the table, and their text */
  strings: [number, string][];
  chars: number;
}

/**
 * Puts back the threads a save's lines hold, in the active VM, which
 * prThreadsClear emptied. They are dropped, with a warning, if the program is
 * not the one that saved them. A thread with a bad line, function, statement,
 * entity or size is dropped too, and the others are kept. `numEdicts` bounds
 * the entities.
 */
export function prThreadsLoad(
  lines: readonly string[],
  numEdicts: number,
): void {
  const vm = qcvm;
  let i = lines.findIndex((l) => l.startsWith("qc.thread "));
  if (i < 0) return;
  const progsLine = lines.find((l) => l.startsWith("qc.progs "));
  const ptok = progsLine === undefined ? null : saveTokens(progsLine);
  if (
    ptok === null || ptok.length !== 2 || !saveIsString(ptok[1]) ||
    saveString(ptok[1]) !== progsIdentity(vm)
  ) {
    conWarning(
      "savegame: waiting threads were not loaded, the program is not the one that saved them\n",
    );
    return;
  }

  const slots = slotTypes(vm);
  const functions = vm.prFunctions;
  const numstatements = vm.progs!.numstatements;

  const parseFrame = (line: string): ParsedFrame | null => {
    const tok = saveTokens(line);
    if (tok === null) return null;
    const fn = saveParseCount(tok[1] ?? "", functions.length - 1);
    const s = saveParseCount(tok[2] ?? "", numstatements - 1);
    if (fn < 1 || s < 0) return null;
    const f = functions[fn];
    // a builtin has no frame, and the locals are as many as the function's
    if (f.firstStatement <= 0 || tok.length !== 3 + f.locals) return null;
    const locals = new Int32Array(f.locals);
    const strings: [number, string][] = [];
    let chars = 0;
    for (let l = 0; l < f.locals; l++) {
      const token = tok[3 + l];
      const slot = slots.get(f.parmStart + l) ?? 0;
      if (saveIsString(token)) {
        if (slot !== 0 && (slot & SLOT_STRING) === 0) return null;
        const text = saveString(token);
        strings.push([l, text]);
        chars += text.length + 1;
        continue;
      }
      const w = saveParseWord(token);
      if (w === null) return null;
      // a slot only an entity is in: it names an edict this game has
      if (slot === SLOT_ENTITY && (w < 0 || w >= numEdicts)) return null;
      locals[l] = w;
    }
    return { frame: { f, s, locals }, strings, chars };
  };

  let dropped = 0;
  let stringChars = 0;
  while (i < lines.length) {
    const head = lines[i++];
    if (!head.startsWith("qc.thread ")) continue;
    const t = saveTokens(head);
    const frameCount = t === null ?
      -1 :
      saveParseCount(t[4] ?? "", MAX_STACK_DEPTH);
    const resumeTime = t === null ? NaN : Number(t[1]);
    const self = t === null ? -1 : saveParseCount(t[2] ?? "", numEdicts - 1);
    const other = t === null ? -1 : saveParseCount(t[3] ?? "", numEdicts - 1);
    let ok = t !== null && t.length === 5 && Number.isFinite(resumeTime) &&
      frameCount >= 1 && frameCount < MAX_STACK_DEPTH - 16 &&
      self >= 0 && other >= 0 && vm.prThreads.length < MAX_THREADS;
    // the frame lines of a thread are read, or passed, whatever its head says
    const parsed: ParsedFrame[] = [];
    let localsUsed = 0;
    let chars = 0;
    while (i < lines.length && lines[i].startsWith("qc.frame ")) {
      const line = lines[i++];
      if (!ok) continue;
      const p = parseFrame(line);
      if (p === null) {
        ok = false;
        continue;
      }
      parsed.push(p);
      localsUsed += p.frame.f.locals;
      chars += p.chars;
    }
    ok = ok && parsed.length === frameCount &&
      localsUsed <= LOCALSTACK_SIZE - 256 &&
      stringChars + chars <= MAX_LOAD_STRING_CHARS;
    if (!ok) {
      dropped++;
      continue;
    }
    stringChars += chars;
    // the strings go in the table only for a thread that is kept
    for (const p of parsed) {
      for (const [l, text] of p.strings) {
        // an empty one as a zoned string, which the next save still knows for
        // a string; not offset 0, the null string, which `if` takes as false
        p.frame.locals[l] = text === "" ?
          prZoneString("") :
          prAppendString(text);
      }
    }
    vm.prThreads.push({
      resumeTime,
      frames: parsed.map((p) => p.frame),
      self,
      other,
    });
  }
  if (dropped > 0) {
    conWarning(
      `savegame: ${dropped} damaged waiting thread(s) were not loaded\n`,
    );
  }
}
