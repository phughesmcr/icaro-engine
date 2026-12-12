// Origin: FTEQW engine/client/pr_clcmd.c; FTEQW engine/client/pr_csqc.c
/**
 * The blob forms of the info builtins (`FTE_INFOBLOBS`): `getplayerkeyblob`,
 * `getlocaluserinfoblob`, `setlocaluserinfoblob` and `serverkeyblob`. They
 * give a key's bytes to a pointer the program holds (`int size` returned; the
 * pointer may be null to ask only the size), or take them from one.
 *
 * Deviations: Icaro's info keys are text (NetQuake has no binary keys), so a
 * blob is a value's UTF-8 bytes, and `setlocaluserinfoblob` reads its bytes
 * as UTF-8 text, at most 1024 of them, and applies the rules of
 * `setlocaluserinfo` to it. The program's pointer is checked as it is written,
 * so a bad one stops the program as any store through it does. The extension
 * is not offered by `checkextension`: FTEQW offers it only when the server
 * speaks a protocol extension Icaro's server has no counterpart of
 * (`forceinfokeyblob` has no client meaning, as in FTEQW's client).
 *
 * @module
 */

import { conPrintf } from "../common/con_print.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import { prPtrGetU8, prPtrSetU8 } from "../progs/pr_pointer.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prSetGlobalInt,
} from "../progs/progs.ts";
import { type Builtin, qcvm } from "../progs/progs_state.ts";
import { csqcLocalInfo, csqcSetLocalInfo } from "./cl_csqc_info.ts";

/** The most bytes `setlocaluserinfoblob` reads */
const MAX_BLOB = 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

/** Where the values come from: the program's loader gives the two it owns */
const sources = {
  playerKey: ((_slot: number, _key: string) => null) as (
    slot: number,
    key: string,
  ) => string | null,
  serverKey: ((_key: string) => null) as (key: string) => string | null,
};

/** Sets where `getplayerkeyblob` and `serverkeyblob` read, when a program loads */
export function csqcBlobLoad(
  playerKey: (slot: number, key: string) => string | null,
  serverKey: (key: string) => string | null,
): void {
  sources.playerKey = playerKey;
  sources.serverKey = serverKey;
}

/** An optional integer argument: 0 when the call has fewer arguments */
function argInt(n: number): number {
  return qcvm.prArgc > n ? prGlobalInt(OFS_PARM0 + 3 * n) : 0;
}

/** Gives value's bytes to the pointer (when it isn't null), and its size */
function give(value: string | null, ptr: number, size: number): void {
  const bytes = encoder.encode(value ?? "");
  let n = bytes.length;
  if (ptr !== 0) {
    n = Math.min(n, Math.max(0, size));
    for (let i = 0; i < n; i++) prPtrSetU8(ptr + i, bytes[i]);
  }
  prSetGlobalInt(OFS_RETURN, n);
}

/**
 * int(float player, string key, optional void *out, int size) getplayerkeyblob
 * @see FTEQW engine/client/pr_csqc.c PF_cs_getplayerkeyblob
 */
function pfGetplayerkeyblob(): void {
  give(
    sources.playerKey(
      Math.trunc(prGlobalFloat(OFS_PARM0)),
      prGlobalString(OFS_PARM1),
    ),
    argInt(2),
    argInt(3),
  );
}

/** Whether the seat is the only one Icaro has; else the program is told */
function seatZero(name: string): boolean {
  if (Math.trunc(prGlobalFloat(OFS_PARM0)) === 0) return true;
  conPrintf("%s: invalid seat\n", name);
  prSetGlobalInt(OFS_RETURN, 0);
  return false;
}

/**
 * int(float seat, string key, optional void *out, int size) getlocaluserinfoblob
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_getlocaluserinfoblob
 */
function pfGetlocaluserinfoblob(): void {
  if (seatZero("getlocaluserinfoblob") === false) return;
  give(
    csqcLocalInfo(prGlobalString(OFS_PARM1)),
    argInt(2),
    argInt(3),
  );
}

/**
 * void(float seat, string key, void *data, int size) setlocaluserinfoblob;
 * with three arguments the value is a string, as `setlocaluserinfo`.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_setlocaluserinfo
 */
function pfSetlocaluserinfoblob(): void {
  if (seatZero("setlocaluserinfoblob") === false) return;
  const key = prGlobalString(OFS_PARM1);
  if (qcvm.prArgc < 4) {
    csqcSetLocalInfo(key, prGlobalString(OFS_PARM2));
    return;
  }
  const ptr = prGlobalInt(OFS_PARM2);
  const size = Math.min(Math.max(0, prGlobalInt(OFS_PARM3)), MAX_BLOB);
  if (ptr === 0 && size > 0) {
    conPrintf("setlocaluserinfoblob: invalid pointer\n");
    return;
  }
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = prPtrGetU8(ptr + i);
  csqcSetLocalInfo(key, decoder.decode(bytes));
}

/**
 * int(string key, optional void *out, int size) serverkeyblob
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_serverkeyblob
 */
function pfServerkeyblob(): void {
  give(
    sources.serverKey(prGlobalString(OFS_PARM0)),
    argInt(1),
    argInt(2),
  );
}

/** The builtins of this file: FTEQW binds them by name */
export const csqcBlobRows: [string, Builtin, number][] = [
  ["getplayerkeyblob", pfGetplayerkeyblob, 0],
  ["getlocaluserinfoblob", pfGetlocaluserinfoblob, 0],
  ["setlocaluserinfoblob", pfSetlocaluserinfoblob, 0],
  ["serverkeyblob", pfServerkeyblob, 0],
];
