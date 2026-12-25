// The client VM of the CSQC tests: loading a built program, and calling the
// builtins through the VM's table, as the interpreter does.

import { clIcaro } from "../../src/client/net/parse/state.ts";
import { clLoadCSProgsFrom } from "../../src/client/csqc/program.ts";
import { cl, cls } from "../../src/client/session.ts";
import { PROTOCOL_VERSION } from "../../src/net/protocol/protocol_defs.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { OFS_PARM0, OFS_RETURN } from "../../src/vm/opcodes.ts";
import {
  clQcvm,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
} from "../../src/vm/progs.ts";
import { prAppendString, prGetString } from "../../src/vm/progs_strings.ts";
import { assert, assertExists } from "./assert.ts";

/** Loads `data` as a demo's csprogs.dat, which makes it a full program */
export function loadFullProgram(data: ArrayBuffer): void {
  const saved = {
    hash: clIcaro.csprogsHash,
    size: clIcaro.csprogsSize,
    demoplayback: cls.demoplayback,
    protocol: cl.protocol,
  };
  cls.demoplayback = true;
  cl.protocol = PROTOCOL_VERSION;
  try {
    assert(
      clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null),
      "the program didn't load",
    );
  } finally {
    clIcaro.csprogsHash = saved.hash;
    clIcaro.csprogsSize = saved.size;
    cls.demoplayback = saved.demoplayback;
    cl.protocol = saved.protocol;
  }
}

/** Runs fn with the client's VM the current one */
export function inVM<T>(fn: () => T): T {
  prSwitchQCVM(clQcvm);
  try {
    return fn();
  } finally {
    prSwitchQCVM(null);
  }
}

/** A builtin's parameter: a float, or an int or edict, a vector or a string */
export type Parm =
  | number
  | { i: number }
  | { v: ArrayLike<number> }
  | { s: string };

/** Calls `fn` with `parms`; returns what it left in OFS_RETURN, as each type */
export function callWithParms(fn: () => void, ...parms: Parm[]) {
  return inVM(() => {
    parms.forEach((p, k) => {
      const ofs = OFS_PARM0 + k * 3;
      if (typeof p === "number") prSetGlobalFloat(ofs, p);
      else if ("i" in p) prSetGlobalInt(ofs, p.i);
      else if ("v" in p) prGlobalVector(ofs).set(p.v);
      else prSetGlobalInt(ofs, prAppendString(p.s));
    });
    clQcvm.prArgc = parms.length;
    fn();
    return {
      f: prGlobalFloat(OFS_RETURN),
      i: prGlobalInt(OFS_RETURN),
      s: prGetString(prGlobalInt(OFS_RETURN)),
      v: Array.from(prGlobalVector(OFS_RETURN)),
    };
  });
}

/** callWithParms for builtin `num` */
export const callBuiltin = (num: number, ...parms: Parm[]) =>
  callWithParms(clQcvm.prBuiltins[num], ...parms);

/** The number of a builtin the program binds by name */
export function builtinNumber(name: string): number {
  const f = inVM(() =>
    clQcvm.prFunctions.find((f) => prGetString(f.sName) === name)
  );
  assertExists(f, name + " is declared");
  assert(f.firstStatement < 0, name + " is bound");
  return -f.firstStatement;
}

/** Edict `n` of the program */
export function edict(n: number): Edict {
  const { edicts } = clQcvm.edictTable;
  assertExists(edicts, "no program is loaded");
  return edicts[n];
}

/** spawn's number, for every program */
const SPAWN = 14;

/** A new edict of the program's */
export const spawnEdict = (): Edict => edict(callBuiltin(SPAWN).i);

/** The parameter that names `ed` */
export const ref = (ed: Edict): Parm => ({ i: ed.index });
