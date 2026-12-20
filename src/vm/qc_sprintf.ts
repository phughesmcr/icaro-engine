/**
 * PF_sprintf_internal (Ironwail Quake/pr_cmds.c, from DarkPlaces' VM_sprintf),
 * plus the C printf conversions it hands to q_snprintf. Not in id's Quake: this
 * backs the sprintf (#627) extension builtin.
 *
 * Origin: Ironwail Quake/pr_cmds.c
 *
 * @module
 */

import { conWarning } from "../console/print.ts";
import { prGetString } from "./progs_strings.ts";
import { qcvm } from "./progs.ts";
import { OFS_PARM0 } from "./opcodes.ts";
import {
  EXP_EXACT_MAX,
  FIXED_EXACT_MAX,
  formatDoubleExp,
  formatDoubleFixed,
} from "./value_print.ts";

const PRINTF_ALTERNATE = 1;
const PRINTF_ZEROPAD = 2;
const PRINTF_LEFT = 4;
const PRINTF_SPACEPOSITIVE = 8;
const PRINTF_SIGNPOSITIVE = 16;

// C's (int) and (unsigned int) casts of a float. Out-of-range values are
// undefined in C; x86 gives INT_MIN for (int), so we do too. This is not what
// the interpreter does: OP_CONV_FTOI, OP_BITAND and OP_BITOR wrap with ToInt32
// (see exec.ts), so QuakeC's `(float)` to int conversion and this one differ
// for values outside the int range.
export function qFloatToInt(f: number): number {
  if (!(f > -2147483649 && f < 2147483648)) {
    return -2147483648;
  }
  return Math.trunc(f) | 0;
}

function qFloatToUint(f: number): number {
  if (!Number.isFinite(f)) {
    return 0;
  }
  return Number(BigInt.asUintN(32, BigInt(Math.trunc(f))));
}

// C formats into a fixed buffer, so a huge width or precision is just cut
// off. A run longer than any output buffer leaves nothing after it visible,
// so cap each run here rather than build a string of that size (or throw
// RangeError past the JS string limit).
const FILL_MAX = 65536;

function fill(ch: string, n: number): string {
  return ch.repeat(Math.min(n, FILL_MAX));
}

function pad(s: string, width: number, flags: number): string {
  if (s.length >= width) {
    return s;
  }
  if (flags & PRINTF_LEFT) {
    return s + fill(" ", width - s.length);
  }
  return fill(" ", width - s.length) + s;
}

// sign, then zeros up to width, then digits (C's '0' flag)
function padNumber(
  sign: string,
  prefix: string,
  digits: string,
  width: number,
  flags: number,
  zeroAllowed: boolean,
): string {
  const len = sign.length + prefix.length + digits.length;
  if (
    (flags & PRINTF_ZEROPAD) && !(flags & PRINTF_LEFT) && zeroAllowed &&
    len < width
  ) {
    return sign + prefix + fill("0", width - len) + digits;
  }
  return pad(sign + prefix + digits, width, flags);
}

function signOf(negative: boolean, flags: number): string {
  if (negative) {
    return "-";
  }
  if (flags & PRINTF_SIGNPOSITIVE) {
    return "+";
  }
  if (flags & PRINTF_SPACEPOSITIVE) {
    return " ";
  }
  return "";
}

// %f body for a non-negative finite value. Beyond a double's 1074 decimals
// the digits are all zeros, so only the zeros are repeated.
function fixedDigits(v: number, prec: number): string {
  const p = Math.min(prec, FIXED_EXACT_MAX);
  return formatDoubleFixed(v, p) + fill("0", prec - p);
}

// %e body for a non-negative finite value: mantissa and a two-digit exponent
function expDigits(v: number, prec: number, upper: boolean): string {
  const p = Math.min(prec, EXP_EXACT_MAX);
  let s = formatDoubleExp(v, p);
  if (prec > p) {
    const e = s.indexOf("e");
    s = s.slice(0, e) + fill("0", prec - p) + s.slice(e);
  }
  return upper ? s.toUpperCase() : s;
}

function stripZeros(s: string): string {
  // remove trailing zeros after a decimal point, and the point if bare
  const e = s.search(/[eE]/);
  let mant = e >= 0 ? s.slice(0, e) : s;
  const rest = e >= 0 ? s.slice(e) : "";
  if (mant.indexOf(".") >= 0) {
    mant = mant.replace(/0+$/, "");
    if (mant.endsWith(".")) {
      mant = mant.slice(0, -1);
    }
  }

  return mant + rest;
}

/**
 * C printf %e %E %f %F %g %G of one double. Rounds as glibc does, from the
 * exact binary value with an exact tie to even (printf("%.0f", 2.5) is "2");
 * JS's toFixed and toExponential round a tie away from zero, so
 * formatDoubleFixed and formatDoubleExp (value_print.ts, which print %f of
 * float32 for ftos) go around them for ties.
 */
export function qFormatFloat(
  conv: string,
  flags: number,
  width: number,
  precision: number,
  v: number,
): string {
  const upper = conv === "E" || conv === "F" || conv === "G";
  const negative = v < 0 || Object.is(v, -0);
  const sign = signOf(negative, flags);

  if (!Number.isFinite(v)) {
    let s = Number.isNaN(v) ? "nan" : "inf";
    if (upper) {
      s = s.toUpperCase();
    }
    return pad(
      (Number.isNaN(v) ? signOf(false, flags) : sign) + s,
      width,
      flags,
    );
  }

  const a = Math.abs(v);
  const prec = precision < 0 ? 6 : precision;
  let body: string;

  switch (conv) {
    case "f":
    case "F":
      body = fixedDigits(a, prec);
      if (prec === 0 && (flags & PRINTF_ALTERNATE)) {
        body += ".";
      }
      break;

    case "e":
    case "E":
      body = expDigits(a, prec, upper);
      if (prec === 0 && (flags & PRINTF_ALTERNATE)) {
        body = body.replace(/[eE]/, ".$&");
      }
      break;

    default: { // g, G
      const P = prec === 0 ? 1 : prec;
      // X is the exponent %e gives at precision P - 1, after rounding
      const es = formatDoubleExp(a, Math.min(P - 1, EXP_EXACT_MAX));
      const X = parseInt(es.slice(es.indexOf("e") + 1), 10);

      if (P > X && X >= -4) {
        body = fixedDigits(a, P - 1 - X);
      } else {
        body = expDigits(a, P - 1, upper);
      }

      if (flags & PRINTF_ALTERNATE) {
        if (body.indexOf(".") < 0) {
          body = body.replace(/([eE]|$)/, ".$1");
        }
      } else {
        body = stripZeros(body);
      }

      break;
    }
  }

  return padNumber(sign, "", body, width, flags, true);
}

/** C printf %d %i (signed) and %o %u %x %X (unsigned) of one 32-bit integer */
function qFormatInt(
  conv: string,
  flags: number,
  width: number,
  precision: number,
  v: number,
): string {
  let negative = false;
  let digits: string;
  let prefix = "";

  switch (conv) {
    case "d":
    case "i":
      negative = v < 0;
      digits = Math.abs(v).toString();
      break;
    case "o":
      digits = v.toString(8);
      break;
    case "u":
      digits = v.toString();
      break;
    case "x":
      digits = v.toString(16);
      break;
    default: // X
      digits = v.toString(16).toUpperCase();
      break;
  }

  if (precision === 0 && v === 0) {
    digits = "";
  }
  if (precision > digits.length) {
    digits = fill("0", precision - digits.length) + digits;
  }

  if (flags & PRINTF_ALTERNATE) {
    if (conv === "o" && digits[0] !== "0") {
      digits = "0" + digits;
    } else if (conv === "x" && v !== 0) {
      prefix = "0x";
    } else if (conv === "X" && v !== 0) {
      prefix = "0X";
    }
  }

  const sign = conv === "d" || conv === "i" ? signOf(negative, flags) : "";
  return padNumber(sign, prefix, digits, width, flags, precision < 0);
}

/**
 * Formats the QuakeC arguments from firstarg on with the format s, and
 * returns the result cut to outbuflen - 1 characters.
 * @see Ironwail Quake/pr_cmds.c PF_sprintf_internal
 */
export function pfSprintfInternal(
  s: string,
  firstarg: number,
  outbuflen: number,
): string {
  let o = "";
  let argpos = firstarg;
  let i = 0;
  const max = outbuflen - 1;

  const GETARG_FLOAT = (a: number): number =>
    (a >= firstarg && a < qcvm.prArgc) ?
      qcvm.prGlobalsFloat[OFS_PARM0 + 3 * a] :
      0;
  const GETARG_INT = (a: number): number =>
    (a >= firstarg && a < qcvm.prArgc) ?
      qcvm.prGlobalsInt[OFS_PARM0 + 3 * a] :
      0;
  const GETARG_STRING = (a: number): string =>
    (a >= firstarg && a < qcvm.prArgc) ?
      prGetString(qcvm.prGlobalsInt[OFS_PARM0 + 3 * a]) :
      "";
  const GETARG_VECTOR = (a: number, j: number): number =>
    (a >= firstarg && a < qcvm.prArgc) ?
      qcvm.prGlobalsFloat[OFS_PARM0 + 3 * a + j] :
      0;
  const GETARG_INTVECTOR = (a: number, j: number): number =>
    (a >= firstarg && a < qcvm.prArgc) ?
      qcvm.prGlobalsInt[OFS_PARM0 + 3 * a + j] :
      0;

  // strtol at i: [ value, index after the digits ]
  const strtol = (): [number, number] => {
    let j = i;
    while (j < s.length && s[j] >= "0" && s[j] <= "9") {
      j++;
    }
    return [parseInt(s.slice(i, j), 10), j];
  };

  const emit = (str: string): void => {
    if (o.length < max) {
      o += str.slice(0, max - o.length);
    }
  };

  finished:
  while (i < s.length) {
    const s0 = i;
    if (s[i] !== "%") {
      emit(s[i]);
      i++;
      continue;
    }

    i++;
    if (s[i] === "%") {
      emit("%");
      i++;
      continue;
    }

    // complete directive format:
    // %3$*1$.*2$ld

    let width = -1;
    let precision = -1;
    let thisarg = -1;
    let flags = 0;
    let isfloat = -1;

    // is number following?
    if (s[i] >= "0" && s[i] <= "9") {
      const [value, err] = strtol();
      width = value;
      if (s[err] === "$") {
        thisarg = width + (firstarg - 1);
        width = -1;
        i = err + 1;
      } else {
        if (s[i] === "0") {
          flags |= PRINTF_ZEROPAD;
          if (width === 0) {
            width = -1; // it was just a flag
          }
        }

        i = err;
      }
    }

    if (width < 0) {
      flagloop:
      for (;;) {
        switch (s[i]) {
          case "#":
            flags |= PRINTF_ALTERNATE;
            break;
          case "0":
            flags |= PRINTF_ZEROPAD;
            break;
          case "-":
            flags |= PRINTF_LEFT;
            break;
          case " ":
            flags |= PRINTF_SPACEPOSITIVE;
            break;
          case "+":
            flags |= PRINTF_SIGNPOSITIVE;
            break;
          default:
            break flagloop;
        }

        i++;
      }

      if (s[i] === "*") {
        i++;
        if (s[i] >= "0" && s[i] <= "9") {
          const [value, err] = strtol();
          if (s[err] !== "$") {
            conWarning(
              "PF_sprintf: invalid format string: " + s.slice(s0) + "\n",
            );
            break finished;
          }

          width = value;
          i = err + 1;
        } else {
          width = argpos++;
        }

        width = qFloatToInt(GETARG_FLOAT(width));
        if (width < 0) {
          flags |= PRINTF_LEFT;
          width = -width;
        }
      } else if (s[i] >= "0" && s[i] <= "9") {
        const [value, err] = strtol();
        width = value;
        i = err;
      }
      // otherwise width stays -1
    }

    if (s[i] === ".") {
      i++;
      if (s[i] === "*") {
        i++;
        if (s[i] >= "0" && s[i] <= "9") {
          const [value, err] = strtol();
          if (s[err] !== "$") {
            conWarning(
              "PF_sprintf: invalid format string: " + s.slice(s0) + "\n",
            );
            break finished;
          }

          precision = value;
          i = err + 1;
        } else {
          precision = argpos++;
        }

        precision = qFloatToInt(GETARG_FLOAT(precision));
      } else if (s[i] >= "0" && s[i] <= "9") {
        const [value, err] = strtol();
        precision = value;
        i = err;
      } else {
        conWarning("PF_sprintf: invalid format string: " + s.slice(s0) + "\n");
        break finished;
      }
    }

    lengthloop:
    for (;;) {
      switch (s[i]) {
        case "h":
          isfloat = 1;
          break;
        case "l":
          isfloat = 0;
          break;
        case "L":
          isfloat = 0;
          break;
        case "j":
          break;
        case "z":
          break;
        case "t":
          break;
        default:
          break lengthloop;
      }

      i++;
    }

    // now s[ i ] is the final directive char and is no longer changed
    let conv = s[i];
    if (conv === "p" || conv === "P") {
      // %p is slightly different from %x.
      // always 8-bytes wide with 0 padding, always ints.
      flags |= PRINTF_ZEROPAD;
      if (width < 0) width = 8;
      if (isfloat < 0) isfloat = 0;
    } else if (conv === "i") {
      // %i defaults to ints, not floats.
      if (isfloat < 0) isfloat = 0;
    }

    // assume floats, not ints.
    if (isfloat < 0) {
      isfloat = 1;
    }

    if (thisarg < 0) {
      thisarg = argpos++;
    }

    if (width < 0) { // not set
      width = 0;
    }

    if (conv === "p") {
      conv = "x";
    } else if (conv === "P") {
      conv = "X";
    }

    switch (conv) {
      case "d":
      case "i":
        emit(
          qFormatInt(
            conv,
            flags,
            width,
            precision,
            isfloat ? qFloatToInt(GETARG_FLOAT(thisarg)) : GETARG_INT(thisarg),
          ),
        );
        break;

      case "o":
      case "u":
      case "x":
      case "X":
        emit(
          qFormatInt(
            conv,
            flags,
            width,
            precision,
            isfloat ?
              qFloatToUint(GETARG_FLOAT(thisarg)) :
              GETARG_INT(thisarg) >>> 0,
          ),
        );
        break;

      case "e":
      case "E":
      case "f":
      case "F":
      case "g":
      case "G":
        emit(
          qFormatFloat(
            conv,
            flags,
            width,
            precision,
            isfloat ? GETARG_FLOAT(thisarg) : GETARG_INT(thisarg),
          ),
        );
        break;

      case "v":
      case "V": {
        const g = conv === "v" ? "g" : "G";
        const parts: string[] = [];
        for (let j = 0; j < 3; j++) {
          parts.push(
            qFormatFloat(
              g,
              flags,
              width,
              precision,
              isfloat ?
                GETARG_VECTOR(thisarg, j) :
                GETARG_INTVECTOR(thisarg, j),
            ),
          );
        }
        emit(parts.join(" "));
        break;
      }

      case "c": {
        const c = isfloat ?
          qFloatToUint(GETARG_FLOAT(thisarg)) :
          GETARG_INT(thisarg) >>> 0;
        emit(pad(String.fromCharCode(c & 0xff), width, flags));
        break;
      }

      case "S": {
        // tokenizable string
        let quotedarg = GETARG_STRING(thisarg);
        if (/["\n\r]/.test(quotedarg) || quotedarg.length + 3 >= 65536) {
          // our escapes suck...
          // Deliberate deviation: Ironwail points quotedarg at "" here
          // but still copies the original length from it, reading
          // past the literal (undefined behaviour); the port quotes
          // an empty string instead
          conWarning(
            "PF_sprintf: unable to safely escape arg: " + s.slice(s0) + "\n",
          );
          quotedarg = "";
        }

        quotedarg = '"' + quotedarg + '"';
        if (precision >= 0) {
          quotedarg = quotedarg.slice(0, precision);
        }
        emit(pad(quotedarg, width, flags));
        break;
      }

      case "s": {
        let str = GETARG_STRING(thisarg);
        if (precision >= 0) {
          str = str.slice(0, precision);
        }
        emit(pad(str, width, flags));
        break;
      }

      default:
        conWarning("PF_sprintf: invalid format string: " + s.slice(s0) + "\n");
        break finished;
    }

    i++;
  }

  return o;
}
