/**
 * The opcodes of FTE's compiler that don't change the flow of a program:
 * integer, unsigned, 64-bit and double arithmetic, conversions, bit fields,
 * array and pointer loads and stores. The interpreter (exec.ts) runs the
 * hot ones itself and sends the rest here; a program of id's opcodes never
 * reaches this file. A pointer here is pointer.ts's, so each access is
 * checked against the VM's memory and an access that isn't throws a
 * PRPointerError, which the interpreter turns into a program error.
 *
 * Origin: FTEQW engine/qclib/execloop.h
 *
 * @module
 */

import { sysRandom } from "../platform/sys.ts";
import { prBuiltinEdict } from "./edict_mem.ts";
import { type Qcvm } from "./progs.ts";
import {
  PRPointerError,
  prPtrCheckVector,
  prPtrGetInt,
  prPtrGetU16,
  prPtrGetU8,
  prPtrSetInt,
  prPtrSetU16,
  prPtrSetU8,
  PTR_GLOBALS,
} from "./pointer.ts";

// Scratch, so no instruction allocates: a float and an int over the same
// bytes, a double and its two words, and the result of a 64-bit operation
const scratchInt = new Int32Array(2);
const scratchFloat = new Float32Array(scratchInt.buffer);
const scratchDouble = new Float64Array(1);
const scratchDoubleInt = new Int32Array(scratchDouble.buffer);
let lo = 0;
let hi = 0;

function bad(what: string, index: number): never {
  throw new PRPointerError("bad " + what + " (index " + index + ")");
}

/** The float whose bits are the int v */
function bitsToFloat(v: number): number {
  scratchInt[0] = v;
  return scratchFloat[0];
}

/** The high 32 bits of the product of two unsigned 32-bit numbers */
function mulHigh(a: number, b: number): number {
  const a0 = a & 0xFFFF;
  const a1 = a >>> 16;
  const b0 = b & 0xFFFF;
  const b1 = b >>> 16;
  const low = a0 * b0;
  const mid1 = a1 * b0 + (low >>> 16);
  const mid2 = a0 * b1 + (mid1 & 0xFFFF);
  return a1 * b1 + (mid1 >>> 16) + (mid2 >>> 16);
}

/**
 * hi:lo = a / b for unsigned 64-bit a and b, by shift and subtract. FTE's C
 * faults on a zero divisor; here the quotient is 0, as OP_DIV_I's is.
 */
function divU64(aLo: number, aHi: number, bLo: number, bHi: number): void {
  lo = 0;
  hi = 0;
  if ((bLo | bHi) === 0) return;
  if (aHi === 0 && bHi === 0) {
    lo = Math.floor((aLo >>> 0) / (bLo >>> 0)) | 0;
    return;
  }
  let rLo = 0;
  let rHi = 0;
  let qLo = 0;
  let qHi = 0;
  for (let i = 63; i >= 0; i--) {
    // r = (r << 1) | bit i of a
    rHi = (rHi << 1) | (rLo >>> 31);
    rLo = (rLo << 1) | ((i >= 32 ? aHi >>> (i - 32) : aLo >>> i) & 1);
    // if r >= b: r -= b, set bit i of q
    if (
      (rHi >>> 0) > (bHi >>> 0) ||
      (rHi === bHi && (rLo >>> 0) >= (bLo >>> 0))
    ) {
      const borrow = (rLo >>> 0) < (bLo >>> 0) ? 1 : 0;
      rLo = (rLo - bLo) | 0;
      rHi = (rHi - bHi - borrow) | 0;
      if (i >= 32) qHi |= 1 << (i - 32);
      else qLo |= 1 << i;
    }
  }
  lo = qLo;
  hi = qHi;
}

/** hi:lo = a / b for signed 64-bit a and b */
function divI64(aLo: number, aHi: number, bLo: number, bHi: number): void {
  const aNeg = aHi < 0;
  const bNeg = bHi < 0;
  if (aNeg) {
    aLo = -aLo | 0;
    aHi = ~aHi + (aLo === 0 ? 1 : 0) | 0;
  }
  if (bNeg) {
    bLo = -bLo | 0;
    bHi = ~bHi + (bLo === 0 ? 1 : 0) | 0;
  }
  divU64(aLo, aHi, bLo, bHi);
  if (aNeg !== bNeg) {
    lo = -lo | 0;
    hi = ~hi + (lo === 0 ? 1 : 0) | 0;
  }
}

/** hi:lo = the double d, truncated, modulo 2^64 */
function doubleToI64(d: number): void {
  const t = Math.trunc(d);
  if (!Number.isFinite(t)) {
    lo = 0;
    hi = 0;
    return;
  }
  const high = Math.floor(t / 4294967296);
  lo = (t - high * 4294967296) | 0;
  hi = high | 0;
}

function getDouble(gi: Int32Array, x: number): number {
  scratchDoubleInt[0] = gi[x];
  scratchDoubleInt[1] = gi[x + 1];
  return scratchDouble[0];
}

function setDouble(gi: Int32Array, x: number, d: number): void {
  scratchDouble[0] = d;
  gi[x] = scratchDoubleInt[0];
  gi[x + 1] = scratchDoubleInt[1];
}

function setI64(gi: Int32Array, x: number): void {
  gi[x] = lo;
  gi[x + 1] = hi;
}

/** Whether a 64-bit a is less than b, signed or unsigned */
function lessI64(
  aLo: number,
  aHi: number,
  bLo: number,
  bHi: number,
  unsigned: boolean,
): boolean {
  if (aHi !== bHi) {
    return unsigned ? (aHi >>> 0) < (bHi >>> 0) : aHi < bHi;
  }
  return (aLo >>> 0) < (bLo >>> 0);
}

/**
 * Runs the opcode op with the operands a, b and c on the VM's globals.
 * @see FTEQW engine/qclib/execloop.h reeval (the opcode switch)
 */
export function prExecExt(
  vm: Qcvm,
  op: number,
  a: number,
  b: number,
  c: number,
): void {
  const gi = vm.prGlobalsInt;
  const gf = vm.prGlobalsFloat;

  // The case labels are integer literals, as exec.ts's are, and
  // tests/vm/exec_test.ts checks each against opcodes.ts.
  switch (op) {
    // read-modify-write of a global (the Hexen II operators)
    case 66: // OP_MULSTORE_F
      gf[b] *= gf[a];
      break;
    case 67: { // OP_MULSTORE_VF
      const f = gf[a];
      gf[b] *= f;
      gf[b + 1] *= f;
      gf[b + 2] *= f;
      break;
    }
    case 70: // OP_DIVSTORE_F
      gf[b] /= gf[a];
      break;
    case 72: // OP_ADDSTORE_F
      gf[b] += gf[a];
      break;
    case 73: // OP_ADDSTORE_V
      gf[b] += gf[a];
      gf[b + 1] += gf[a + 1];
      gf[b + 2] += gf[a + 2];
      break;
    case 76: // OP_SUBSTORE_F
      gf[b] -= gf[a];
      break;
    case 77: // OP_SUBSTORE_V
      gf[b] -= gf[a];
      gf[b + 1] -= gf[a + 1];
      gf[b + 2] -= gf[a + 2];
      break;
    case 88: // OP_BITSETSTORE_F
      gf[b] = (gf[b] | 0) | (gf[a] | 0);
      break;
    case 90: // OP_BITCLRSTORE_F
      gf[b] = (gf[b] | 0) & ~(gf[a] | 0);
      break;

    // the same through a pointer in b, whose result goes to c
    case 68: { // OP_MULSTOREP_F
      const p = gi[b];
      const v = bitsToFloat(prPtrGetInt(p)) * gf[a];
      scratchFloat[0] = v;
      prPtrSetInt(p, scratchInt[0]);
      gf[c] = v;
      break;
    }
    case 69: // OP_MULSTOREP_VF
    case 75: // OP_ADDSTOREP_V
    case 79: { // OP_SUBSTOREP_V
      const p = gi[b];
      prPtrCheckVector(p, true);
      for (let i = 0; i < 3; i++) {
        const old = bitsToFloat(prPtrGetInt(p + i * 4));
        const v = op === 69 ?
          old * gf[a] :
          op === 75 ?
          old + gf[a + i] :
          old - gf[a + i];
        scratchFloat[0] = v;
        prPtrSetInt(p + i * 4, scratchInt[0]);
        gf[c + i] = v;
      }
      break;
    }
    case 71: // OP_DIVSTOREP_F
    case 74: // OP_ADDSTOREP_F
    case 78: { // OP_SUBSTOREP_F
      const p = gi[b];
      const old = bitsToFloat(prPtrGetInt(p));
      const v = op === 71 ? old / gf[a] : op === 74 ? old + gf[a] : old - gf[a];
      scratchFloat[0] = v;
      prPtrSetInt(p, scratchInt[0]);
      gf[c] = scratchFloat[0];
      break;
    }
    case 89: // OP_BITSETSTOREP_F
    case 91: { // OP_BITCLRSTOREP_F
      const p = gi[b];
      const old = bitsToFloat(prPtrGetInt(p)) | 0;
      scratchFloat[0] = op === 89 ? old | (gf[a] | 0) : old & ~(gf[a] | 0);
      prPtrSetInt(p, scratchInt[0]);
      break;
    }

    // Hexen II's bounds-checked arrays: a is the first element, and the slot
    // before it holds the last index
    case 80: // OP_FETCH_GBL_F
    case 82: // OP_FETCH_GBL_S
    case 83: // OP_FETCH_GBL_E
    case 84: { // OP_FETCH_GBL_FNC
      const i = Math.trunc(gf[b]);
      if (a < 1 || i >>> 0 > gi[a - 1] >>> 0) bad("array index", i);
      gi[c] = gi[a + i];
      break;
    }
    case 81: { // OP_FETCH_GBL_V
      const i = Math.trunc(gf[b]);
      if (a < 1 || i >>> 0 > gi[a - 1] >>> 0) bad("array index", i);
      gi[c] = gi[a + i * 3];
      gi[c + 1] = gi[a + i * 3 + 1];
      gi[c + 2] = gi[a + i * 3 + 2];
      break;
    }

    case 87: { // OP_THINKTIME: a.nextthink = time + b
      const ed = prBuiltinEdict(gi[a]);
      ed.v.nextthink = vm.prGlobalStruct!.time + gf[b];
      break;
    }

    case 92: // OP_RAND0
      gf[c] = sysRandom();
      break;
    case 93: // OP_RAND1
      gf[c] = sysRandom() * gf[a];
      break;
    case 94: // OP_RAND2
      gf[c] = gf[a] + sysRandom() * (gf[b] - gf[a]);
      break;
    case 95: // OP_RANDV0
      gf[c] = sysRandom();
      gf[c + 1] = sysRandom();
      gf[c + 2] = sysRandom();
      break;
    case 96: // OP_RANDV1
      gf[c] = sysRandom() * gf[a];
      gf[c + 1] = sysRandom() * gf[a + 1];
      gf[c + 2] = sysRandom() * gf[a + 2];
      break;
    case 97: // OP_RANDV2
      gf[c] = gf[a] + sysRandom() * (gf[b] - gf[a]);
      gf[c + 1] = gf[a + 1] + sysRandom() * (gf[b + 1] - gf[a + 1]);
      gf[c + 2] = gf[a + 2] + sysRandom() * (gf[b + 2] - gf[a + 2]);
      break;

    // integer and float mixtures
    case 114: // OP_STORE_IF
      gf[b] = gi[a];
      break;
    case 115: // OP_STORE_FI
      gi[b] = gf[a];
      break;
    case 117: // OP_ADD_FI
      gf[c] = gf[a] + gi[b];
      break;
    case 118: // OP_ADD_IF
      gf[c] = gi[a] + gf[b];
      break;
    case 120: // OP_SUB_FI
      gf[c] = gf[a] - gi[b];
      break;
    case 121: // OP_SUB_IF
      gf[c] = gi[a] - gf[b];
      break;
    case 133: // OP_DIV_I
      // FTE's: 0 for a zero divisor, and INT_MAX for INT_MIN / -1
      gi[c] = gi[b] === 0 ?
        0 :
        gi[b] === -1 && gi[a] === -2147483648 ?
        2147483647 :
        (gi[a] / gi[b]) | 0;
      break;
    case 227: // OP_DIV_U
      gi[c] = gi[b] === 0 ? 0 : ((gi[a] >>> 0) / (gi[b] >>> 0)) | 0;
      break;
    case 139: // OP_DIV_VF
      gf[c] = gf[a] / gf[b];
      gf[c + 1] = gf[a + 1] / gf[b];
      gf[c + 2] = gf[a + 2] / gf[b];
      break;
    case 228: // OP_RSHIFT_U
      gi[c] = gi[a] >>> gi[b];
      break;
    case 165: // OP_LE_IF
      gi[c] = gi[a] <= gf[b] ? 1 : 0;
      break;
    case 166: // OP_GE_IF
      gi[c] = gi[a] >= gf[b] ? 1 : 0;
      break;
    case 167: // OP_LT_IF
      gi[c] = gi[a] < gf[b] ? 1 : 0;
      break;
    case 168: // OP_GT_IF
      gi[c] = gi[a] > gf[b] ? 1 : 0;
      break;
    case 169: // OP_LE_FI
      gi[c] = gf[a] <= gi[b] ? 1 : 0;
      break;
    case 170: // OP_GE_FI
      gi[c] = gf[a] >= gi[b] ? 1 : 0;
      break;
    case 171: // OP_LT_FI
      gi[c] = gf[a] < gi[b] ? 1 : 0;
      break;
    case 172: // OP_GT_FI
      gi[c] = gf[a] > gi[b] ? 1 : 0;
      break;
    case 173: // OP_EQ_IF
      gi[c] = gi[a] === gf[b] ? 1 : 0;
      break;
    case 174: // OP_EQ_FI
      gi[c] = gf[a] === gi[b] ? 1 : 0;
      break;
    case 195: // OP_NE_IF
      gi[c] = gi[a] !== gf[b] ? 1 : 0;
      break;
    case 196: // OP_NE_FI
      gi[c] = gf[a] !== gi[b] ? 1 : 0;
      break;
    case 225: // OP_LE_U
      gi[c] = (gi[a] >>> 0) <= (gi[b] >>> 0) ? 1 : 0;
      break;
    case 226: // OP_LT_U
      gi[c] = (gi[a] >>> 0) < (gi[b] >>> 0) ? 1 : 0;
      break;
    case 175: // OP_ADD_SF
      gi[c] = gi[a] + (gf[b] | 0);
      break;
    case 176: // OP_SUB_S
      gi[c] = gi[a] - gi[b];
      break;
    case 179: // OP_MUL_IF
      gf[c] = gi[a] * gf[b];
      break;
    case 180: // OP_MUL_FI
      gf[c] = gf[a] * gi[b];
      break;
    case 181: // OP_MUL_VI
      gf[c] = gf[a] * gi[b];
      gf[c + 1] = gf[a + 1] * gi[b];
      gf[c + 2] = gf[a + 2] * gi[b];
      break;
    case 182: // OP_MUL_IV
      gf[c] = gi[a] * gf[b];
      gf[c + 1] = gi[a] * gf[b + 1];
      gf[c + 2] = gi[a] * gf[b + 2];
      break;
    case 183: // OP_DIV_IF
      gf[c] = gi[a] / gf[b];
      break;
    case 184: // OP_DIV_FI
      gf[c] = gf[a] / gi[b];
      break;
    case 185: // OP_BITAND_IF
      gi[c] = gi[a] & (gf[b] | 0);
      break;
    case 186: // OP_BITOR_IF
      gi[c] = gi[a] | (gf[b] | 0);
      break;
    case 187: // OP_BITAND_FI
      gi[c] = (gf[a] | 0) & gi[b];
      break;
    case 188: // OP_BITOR_FI
      gi[c] = (gf[a] | 0) | gi[b];
      break;
    case 189: // OP_AND_I
      gi[c] = gi[a] !== 0 && gi[b] !== 0 ? 1 : 0;
      break;
    case 190: // OP_OR_I
      gi[c] = gi[a] !== 0 || gi[b] !== 0 ? 1 : 0;
      break;
    case 191: // OP_AND_IF
      gi[c] = gi[a] !== 0 && gf[b] !== 0 ? 1 : 0;
      break;
    case 192: // OP_OR_IF
      gi[c] = gi[a] !== 0 || gf[b] !== 0 ? 1 : 0;
      break;
    case 193: // OP_AND_FI
      gi[c] = gf[a] !== 0 && gi[b] !== 0 ? 1 : 0;
      break;
    case 194: // OP_OR_FI
      gi[c] = gf[a] !== 0 || gi[b] !== 0 ? 1 : 0;
      break;
    case 276: // OP_CONV_UF
      gf[c] = gi[a] >>> 0;
      break;
    case 277: // OP_CONV_FU
      gi[c] = gf[a];
      break;

    // bit fields: b is the width in its low 8 bits and the start above them
    case 273: { // OP_BITEXTEND_I
      const w = gi[b] & 0xFF;
      const s = (gi[b] >>> 8) & 0xFF;
      gi[c] = (gi[a] << (32 - w - s)) >> (32 - w);
      break;
    }
    case 274: { // OP_BITEXTEND_U
      const w = gi[b] & 0xFF;
      const s = (gi[b] >>> 8) & 0xFF;
      gi[c] = (gi[a] << (32 - w - s)) >>> (32 - w);
      break;
    }
    case 275: { // OP_BITCOPY_I
      const w = gi[b] & 0xFF;
      const s = (gi[b] >>> 8) & 0xFF;
      const m = w >= 32 ? -1 : (1 << w) - 1;
      gi[c] = (gi[c] & ~(m << s)) | ((gi[a] & m) << s);
      break;
    }

    // arrays of globals
    case 144: // OP_ADD_PIW: a pointer and an index in words
      gi[c] = gi[a] + Math.imul(gi[b], 4);
      break;
    case 143: // OP_GLOBALADDRESS: the address of global a, plus b words
      gi[c] = PTR_GLOBALS + ((a + gi[b]) << 2);
      break;
    case 145: // OP_LOADA_F
    case 147: // OP_LOADA_S
    case 148: // OP_LOADA_ENT
    case 149: // OP_LOADA_FLD
    case 150: // OP_LOADA_FNC
    case 151: { // OP_LOADA_I
      const i = a + gi[b];
      if (i >>> 0 >= gi.length) bad("array read", gi[b]);
      gi[c] = gi[i];
      break;
    }
    case 146: { // OP_LOADA_V
      const i = a + gi[b];
      if (i >>> 0 >= gi.length - 2) bad("array read", gi[b]);
      gi[c] = gi[i];
      gi[c + 1] = gi[i + 1];
      gi[c + 2] = gi[i + 2];
      break;
    }
    case 250: { // OP_LOADA_I64
      const i = a + gi[b];
      if (i >>> 0 >= gi.length - 1) bad("array read", gi[b]);
      gi[c] = gi[i];
      gi[c + 1] = gi[i + 1];
      break;
    }
    case 197: // OP_GSTOREP_I
    case 198: // OP_GSTOREP_F
    case 199: // OP_GSTOREP_ENT
    case 200: // OP_GSTOREP_FLD
    case 201: // OP_GSTOREP_S
    case 202: { // OP_GSTOREP_FNC
      const i = gi[b];
      if (i >>> 0 >= gi.length) bad("indexed global write", i);
      gi[i] = gi[a];
      break;
    }
    case 203: { // OP_GSTOREP_V
      const i = gi[b];
      if (i >>> 0 >= gi.length - 2) bad("indexed global write", i);
      gi[i] = gi[a];
      gi[i + 1] = gi[a + 1];
      gi[i + 2] = gi[a + 2];
      break;
    }
    case 205: // OP_GLOAD_I
    case 206: // OP_GLOAD_F
    case 207: // OP_GLOAD_FLD
    case 208: // OP_GLOAD_ENT
    case 209: // OP_GLOAD_S
    case 210: { // OP_GLOAD_FNC
      const i = gi[a];
      if (i >>> 0 >= gi.length) bad("indexed global read", i);
      gi[c] = gi[i];
      break;
    }
    case 216: { // OP_GLOAD_V
      const i = gi[a];
      if (i >>> 0 >= gi.length - 2) bad("indexed global read", i);
      gi[c] = gi[i];
      gi[c + 1] = gi[i + 1];
      gi[c + 2] = gi[i + 2];
      break;
    }

    // a field of an entity by number (not through a pointer)
    case 220: // OP_STOREF_F
    case 221: // OP_STOREF_S
    case 222: { // OP_STOREF_I
      const iv = prBuiltinEdict(gi[a])._intView;
      if (gi[b] >>> 0 >= iv.length) bad("field", gi[b]);
      iv[gi[b]] = gi[c];
      break;
    }
    case 219: { // OP_STOREF_V
      const iv = prBuiltinEdict(gi[a])._intView;
      if (gi[b] >>> 0 >= iv.length - 2) bad("field", gi[b]);
      iv[gi[b]] = gi[c];
      iv[gi[b] + 1] = gi[c + 1];
      iv[gi[b] + 2] = gi[c + 2];
      break;
    }
    case 248: { // OP_STOREF_I64
      const iv = prBuiltinEdict(gi[a])._intView;
      if (gi[b] >>> 0 >= iv.length - 1) bad("field", gi[b]);
      iv[gi[b]] = gi[c];
      iv[gi[b] + 1] = gi[c + 1];
      break;
    }

    // loads through a pointer in a: b is an index, in words but for the bytes
    // and shorts
    case 154: // OP_LOADP_F
    case 156: // OP_LOADP_S
    case 157: // OP_LOADP_ENT
    case 158: // OP_LOADP_FLD
    case 159: // OP_LOADP_FNC
    case 160: // OP_LOADP_I
      gi[c] = prPtrGetInt(gi[a] + Math.imul(gi[b], 4));
      break;
    case 155: { // OP_LOADP_V: the index is in words, not in vectors
      const p = gi[a] + Math.imul(gi[b], 4);
      prPtrCheckVector(p, false);
      gi[c] = prPtrGetInt(p);
      gi[c + 1] = prPtrGetInt(p + 4);
      gi[c + 2] = prPtrGetInt(p + 8);
      break;
    }
    case 251: { // OP_LOADP_I64
      const p = gi[a] + Math.imul(gi[b], 4);
      const first = prPtrGetInt(p);
      gi[c + 1] = prPtrGetInt(p + 4);
      gi[c] = first;
      break;
    }
    case 124: // OP_LOADP_ITOF
      gf[c] = prPtrGetInt(gi[a]);
      break;
    case 125: // OP_LOADP_FTOI
      gi[c] = bitsToFloat(prPtrGetInt(gi[a]));
      break;
    case 178: // OP_LOADP_C: a float result, a float index
      gf[c] = prPtrGetU8(gi[a] + (gf[b] | 0));
      break;
    case 224: // OP_LOADP_U8
      gi[c] = prPtrGetU8(gi[a] + gi[b]);
      break;
    case 272: // OP_LOADP_I8
      gi[c] = (prPtrGetU8(gi[a] + gi[b]) << 24) >> 24;
      break;
    case 271: // OP_LOADP_U16
      gi[c] = prPtrGetU16(gi[a] + gi[b] * 2);
      break;
    case 270: // OP_LOADP_I16
      gi[c] = (prPtrGetU16(gi[a] + gi[b] * 2) << 16) >> 16;
      break;

    // stores through a pointer in b: c is the index
    case 127: // OP_STOREP_I
      prPtrSetInt(gi[b] + Math.imul(gi[c], 4), gi[a]);
      break;
    case 128: // OP_STOREP_IF
      scratchFloat[0] = gi[a];
      prPtrSetInt(gi[b] + Math.imul(gi[c], 4), scratchInt[0]);
      break;
    case 129: // OP_STOREP_FI
      prPtrSetInt(gi[b] + Math.imul(gi[c], 4), gf[a] | 0);
      break;
    case 301: { // OPX_STOREP_V (FTE's OP_STOREP_V)
      const p = gi[b] + Math.imul(gi[c], 4);
      prPtrCheckVector(p, true);
      prPtrSetInt(p, gi[a]);
      prPtrSetInt(p + 4, gi[a + 1]);
      prPtrSetInt(p + 8, gi[a + 2]);
      break;
    }
    case 247: { // OP_STOREP_I64
      const p = gi[b] + Math.imul(gi[c], 4);
      prPtrSetInt(p + 4, gi[a + 1]);
      prPtrSetInt(p, gi[a]);
      break;
    }
    case 177: // OP_STOREP_C
      prPtrSetU8(gi[b] + gi[c], gf[a] | 0);
      break;
    case 223: // OP_STOREP_I8
      prPtrSetU8(gi[b] + gi[c], gi[a]);
      break;
    case 269: // OP_STOREP_I16
      prPtrSetU16(gi[b] + gi[c] * 2, gi[a]);
      break;

    // 64-bit integers, in two words each
    case 229: { // OP_ADD_I64
      const sum = (gi[a] >>> 0) + (gi[b] >>> 0);
      lo = sum | 0;
      hi = (gi[a + 1] + gi[b + 1] + (sum > 0xFFFFFFFF ? 1 : 0)) | 0;
      setI64(gi, c);
      break;
    }
    case 230: { // OP_SUB_I64
      const diff = (gi[a] >>> 0) - (gi[b] >>> 0);
      lo = diff | 0;
      hi = (gi[a + 1] - gi[b + 1] - (diff < 0 ? 1 : 0)) | 0;
      setI64(gi, c);
      break;
    }
    case 231: // OP_MUL_I64
      lo = Math.imul(gi[a], gi[b]);
      hi = (mulHigh(gi[a] >>> 0, gi[b] >>> 0) + Math.imul(gi[a], gi[b + 1]) +
        Math.imul(gi[a + 1], gi[b])) | 0;
      setI64(gi, c);
      break;
    case 232: // OP_DIV_I64
      divI64(gi[a], gi[a + 1], gi[b], gi[b + 1]);
      setI64(gi, c);
      break;
    case 244: // OP_DIV_U64
      divU64(gi[a], gi[a + 1], gi[b], gi[b + 1]);
      setI64(gi, c);
      break;
    case 233: // OP_BITAND_I64
      lo = gi[a] & gi[b];
      hi = gi[a + 1] & gi[b + 1];
      setI64(gi, c);
      break;
    case 234: // OP_BITOR_I64
      lo = gi[a] | gi[b];
      hi = gi[a + 1] | gi[b + 1];
      setI64(gi, c);
      break;
    case 235: // OP_BITXOR_I64
      lo = gi[a] ^ gi[b];
      hi = gi[a + 1] ^ gi[b + 1];
      setI64(gi, c);
      break;
    case 236: { // OP_LSHIFT_I64I
      const n = gi[b] & 63;
      const l = gi[a];
      const h = gi[a + 1];
      if (n === 0) {
        lo = l;
        hi = h;
      } else if (n < 32) {
        lo = l << n;
        hi = (h << n) | (l >>> (32 - n));
      } else {
        lo = 0;
        hi = l << (n - 32);
      }
      setI64(gi, c);
      break;
    }
    case 237: // OP_RSHIFT_I64I
    case 245: { // OP_RSHIFT_U64I
      const n = gi[b] & 63;
      const l = gi[a];
      const h = gi[a + 1];
      const signed = op === 237;
      if (n === 0) {
        lo = l;
        hi = h;
      } else if (n < 32) {
        lo = (l >>> n) | (h << (32 - n));
        hi = signed ? h >> n : h >>> n;
      } else {
        lo = signed ? h >> (n - 32) : h >>> (n - 32);
        hi = signed ? h >> 31 : 0;
      }
      setI64(gi, c);
      break;
    }
    case 238: // OP_LE_I64
      gi[c] = lessI64(gi[b], gi[b + 1], gi[a], gi[a + 1], false) ? 0 : 1;
      break;
    case 239: // OP_LT_I64
      gi[c] = lessI64(gi[a], gi[a + 1], gi[b], gi[b + 1], false) ? 1 : 0;
      break;
    case 242: // OP_LE_U64
      gi[c] = lessI64(gi[b], gi[b + 1], gi[a], gi[a + 1], true) ? 0 : 1;
      break;
    case 243: // OP_LT_U64
      gi[c] = lessI64(gi[a], gi[a + 1], gi[b], gi[b + 1], true) ? 1 : 0;
      break;
    case 240: // OP_EQ_I64
      gi[c] = gi[a] === gi[b] && gi[a + 1] === gi[b + 1] ? 1 : 0;
      break;
    case 241: // OP_NE_I64
      gi[c] = gi[a] !== gi[b] || gi[a + 1] !== gi[b + 1] ? 1 : 0;
      break;
    case 246: // OP_STORE_I64
      gi[b] = gi[a];
      gi[b + 1] = gi[a + 1];
      break;
    case 249: { // OP_LOAD_I64
      const iv = prBuiltinEdict(gi[a])._intView;
      const i = gi[b];
      if (i >>> 0 >= iv.length - 1) bad("field", i);
      gi[c] = iv[i];
      gi[c + 1] = iv[i + 1];
      break;
    }
    case 252: // OP_CONV_UI64
      gi[c] = gi[a];
      gi[c + 1] = 0;
      break;
    case 253: // OP_CONV_II64
      gi[c] = gi[a];
      gi[c + 1] = gi[a] >> 31;
      break;
    case 254: // OP_CONV_I64I
      gi[c] = gi[a];
      break;
    case 257: // OP_CONV_I64F
      gf[c] = gi[a + 1] * 4294967296 + (gi[a] >>> 0);
      break;
    case 280: // OP_CONV_U64F
      gf[c] = (gi[a + 1] >>> 0) * 4294967296 + (gi[a] >>> 0);
      break;
    case 258: // OP_CONV_FI64
    case 281: // OP_CONV_FU64
      doubleToI64(gf[a]);
      setI64(gi, c);
      break;

    // doubles, in two words each
    case 255: // OP_CONV_FD
      setDouble(gi, c, gf[a]);
      break;
    case 256: // OP_CONV_DF
      gf[c] = getDouble(gi, a);
      break;
    case 259: // OP_CONV_I64D
      setDouble(gi, c, gi[a + 1] * 4294967296 + (gi[a] >>> 0));
      break;
    case 278: // OP_CONV_U64D
      setDouble(gi, c, (gi[a + 1] >>> 0) * 4294967296 + (gi[a] >>> 0));
      break;
    case 260: // OP_CONV_DI64
    case 279: // OP_CONV_DU64
      doubleToI64(getDouble(gi, a));
      setI64(gi, c);
      break;
    case 261: // OP_ADD_D
      setDouble(gi, c, getDouble(gi, a) + getDouble(gi, b));
      break;
    case 262: // OP_SUB_D
      setDouble(gi, c, getDouble(gi, a) - getDouble(gi, b));
      break;
    case 263: // OP_MUL_D
      setDouble(gi, c, getDouble(gi, a) * getDouble(gi, b));
      break;
    case 264: // OP_DIV_D
      setDouble(gi, c, getDouble(gi, a) / getDouble(gi, b));
      break;
    case 265: // OP_LE_D
      gi[c] = getDouble(gi, a) <= getDouble(gi, b) ? 1 : 0;
      break;
    case 266: // OP_LT_D
      gi[c] = getDouble(gi, a) < getDouble(gi, b) ? 1 : 0;
      break;
    case 267: // OP_EQ_D
      gi[c] = getDouble(gi, a) === getDouble(gi, b) ? 1 : 0;
      break;
    case 268: // OP_NE_D
      gi[c] = getDouble(gi, a) !== getDouble(gi, b) ? 1 : 0;
      break;

    default:
      throw new PRPointerError("bad opcode " + op);
  }
}
