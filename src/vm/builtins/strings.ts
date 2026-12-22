/**
 * The QuakeC builtins for strings: building, cutting and comparing them, their
 * conversion to and from numbers (ftos, stof, etos), strconv's character sets,
 * sprintf, the colour markup a string draws without (strdecolorize) and
 * strftime.
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/common.c
 *
 * @module
 */

import { scanComToken } from "../../util/tokenize.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../opcodes.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../progs.ts";
import { prGlobalEdictNum } from "../edict_mem.ts";
import {
  prGlobalString,
  prSetTempString,
  prUnzoneString,
  prZoneString,
  STRINGTEMP_LENGTH,
} from "../progs_strings.ts";
import { pfSprintfInternal, qFloatToInt } from "../qc_sprintf.ts";
import { formatFloat32Fixed, pfFormat51f } from "../value_print.ts";
import { pr_brokenfloatconvert, pr_checkextension } from "../progs_init.ts";
import { pfVarString, pfWarning } from "./core.ts";

/**
 * Prints a float32 (given by its bits) with as many decimals as its exponent
 * can hold, trailing zeros trimmed: 0.25 gives "0.25", 0.1 gives
 * "0.100000001", 1e10 gives "10000000000", and infinity and nan "1.#INF" and
 * "1.#NAN" (with their sign).
 * @see FTEQW engine/common/common.c Q_ftoa
 */
export function floatToString(bits: number): string {
  const sign = bits < 0 ? "-" : "";
  const biased = (bits >>> 23) & 0xff;
  if (biased === 0xff) { // 255 (NaN/Infinity bits)
    return sign + ((bits & 0x7fffff) === 0 ? "1.#INF" : "1.#NAN");
  }

  // convert base 2 to base 10, in float as the C
  let exp = -(biased - 127);
  exp = Math.trunc(Math.fround(exp * Math.fround(0.30102999957)));
  exp += 8;

  if (exp <= 0) return formatFloat32Fixed(bits, 0);
  const str = formatFloat32Fixed(bits, exp);
  // find last significant digit and trim
  let lsig = -1;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0x31 && c <= 0x39) lsig = i; // '1'-'9'
    else if (c === 0x2e) lsig = i - 1; // '.'
  }
  return str.slice(0, lsig + 1);
}

/**
 * ftos: an integer as "%d" (as id), anything else with FTEQW's Q_ftoa
 * (floatToString), or id's "%5.1f" with pr_brokenfloatconvert. Deviation
 * from id, which prints "%5.1f".
 * @see FTEQW engine/common/pr_bgcmd.c PF_ftos
 * @see WinQuake/pr_cmds.c PF_ftos
 */
export function pfFtos(): void {
  const v = prGlobalFloat(OFS_PARM0);
  let str;

  // C's v == (int)v; x86 gives INT_MIN for a float out of int's range
  if (v === (v | 0)) {
    str = String(v | 0); // %d
  } else if (pr_brokenfloatconvert.value !== 0) {
    str = pfFormat51f(v); // %5.1f
  } else {
    str = floatToString(prGlobalInt(OFS_PARM0));
  }

  // Write into the next pr_string_temp buffer (see prSetTempString)
  const ofs = prSetTempString(str);
  prSetGlobalInt(OFS_RETURN, ofs);
}

/**
 * vtos: "'%f %f %f'" as FTEQW, or id's "'%5.1f %5.1f %5.1f'" with
 * pr_brokenfloatconvert (FTEQW's vtos ignores it). Deviation from id.
 * @see FTEQW engine/common/pr_bgcmd.c PF_vtos
 * @see WinQuake/pr_cmds.c PF_vtos
 */
export function pfVtos(): void {
  let str;
  if (pr_brokenfloatconvert.value !== 0) {
    const v = prGlobalVector(OFS_PARM0);
    str = "'" + pfFormat51f(v[0]) + " " + pfFormat51f(v[1]) + " " +
      pfFormat51f(v[2]) + "'";
  } else {
    str = "'" + formatFloat32Fixed(prGlobalInt(OFS_PARM0), 6) + " " +
      formatFloat32Fixed(prGlobalInt(OFS_PARM0 + 1), 6) + " " +
      formatFloat32Fixed(prGlobalInt(OFS_PARM0 + 2), 6) + "'";
  }

  // Write into the next pr_string_temp buffer (see prSetTempString)
  const ofs = prSetTempString(str);
  prSetGlobalInt(OFS_RETURN, ofs);
}

// C's atof: like parseFloat, but 0 where nothing parses
function pfAtof(s: string): number {
  const f = parseFloat(s);
  return Number.isNaN(f) ? 0 : f;
}

// string stuff
/** @see Ironwail Quake/pr_cmds.c PF_strlen */
export function pfStrlen(): void {
  // FIXME: doesn't try to handle utf-8
  prSetGlobalFloat(OFS_RETURN, prGlobalString(OFS_PARM0).length);
}

/** @see Ironwail Quake/pr_cmds.c PF_strcat */
export function pfStrcat(): void {
  let out = "";
  for (let i = 0; i < qcvm.prArgc; i++) {
    out += prGlobalString(OFS_PARM0 + i * 3);
    if (out.length >= STRINGTEMP_LENGTH) {
      pfWarning("PF_strcat: overflow (string truncated)\n");
      break;
    }
  }

  // prSetTempString cuts it to STRINGTEMP_LENGTH - 1, as q_strlcat does
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/** @see Ironwail Quake/pr_cmds.c PF_substring */
export function pfSubstring(): void {
  const s = prGlobalString(OFS_PARM0);
  let start = qFloatToInt(prGlobalFloat(OFS_PARM1));
  let length = qFloatToInt(prGlobalFloat(OFS_PARM2));

  let slen = s.length; // utf-8 should use chars, not bytes.

  if (start < 0) {
    start = slen + start;
  }
  if (length < 0) {
    length = slen - start + (length + 1);
  }
  if (start < 0) {
    // length keeps its value: the clipped part is not taken off it
    start = 0;
  }

  if (start >= slen || length <= 0) {
    prSetGlobalInt(OFS_RETURN, prSetTempString(""));
    return;
  }

  slen -= start;
  if (length > slen) {
    length = slen;
  }

  if (length >= STRINGTEMP_LENGTH) {
    length = STRINGTEMP_LENGTH - 1;
    pfWarning("PF_substring: truncation\n");
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(s.substr(start, length)));
}

/**
 * Copies its arguments, joined, into a string that lasts until strunzone
 * (see prZoneString)
 * @see Ironwail Quake/pr_cmds.c PF_strzone
 */
export function pfStrzone(): void {
  let s = "";
  for (let i = 0; i < qcvm.prArgc; i++) {
    s += prGlobalString(OFS_PARM0 + i * 3);
  }

  prSetGlobalInt(OFS_RETURN, prZoneString(s));
}

/** @see Ironwail Quake/pr_cmds.c PF_strunzone */
export function pfStrunzone(): void {
  const ofs = prGlobalInt(OFS_PARM0);
  if (ofs === 0) {
    return; // don't bug out if they gave a null string
  }

  if (!prUnzoneString(ofs)) {
    pfWarning("PF_strunzone: string wasn't strzoned\n");
  }
}

// should be just \n and 32-127, but we don't actually support any actual
// unicode and we don't really want to make things worse.
/** @see Quakespasm-Spiked Quake/pr_ext.c qc_isascii */
function qcIsascii(u: number): boolean {
  return u < 256;
}

/** @see Ironwail Quake/pr_cmds.c PF_str2chr */
export function pfStr2chr(): void {
  const instr = prGlobalString(OFS_PARM0);
  let ofs = qcvm.prArgc > 1 ? qFloatToInt(prGlobalFloat(OFS_PARM1)) : 0;

  if (ofs < 0) {
    ofs = instr.length + ofs;
  }

  // C: if (ofs && (ofs < 0 || ofs > strlen)) '\0' else instr[ofs], and
  // instr[strlen] is the NUL
  if (ofs < 0 || ofs >= instr.length) {
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    prSetGlobalFloat(OFS_RETURN, instr.charCodeAt(ofs));
  }
}

/** @see Ironwail Quake/pr_cmds.c PF_chr2str */
export function pfChr2str(): void {
  let out = "";
  for (let i = 0; out.length < STRINGTEMP_LENGTH - 6 && i < qcvm.prArgc; i++) {
    // C converts the float to an unsigned int
    const u = qFloatToInt(prGlobalFloat(OFS_PARM0 + i * 3)) >>> 0;
    if (u >= 0xe000 && u < 0xe100) {
      out += String.fromCharCode(u & 0xff); // quake chars.
    } else if (qcIsascii(u)) {
      out += String.fromCharCode(u);
    } else {
      out += "?"; // no unicode support
    }
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrconv_number */
function chrconvNumber(i: number, base: number, conv: number): number {
  i -= base;
  switch (conv) {
    default:
    case 5:
    case 6:
    case 0:
      break;
    case 1:
      base = 48; // '0'
      break;
    case 2:
      base = 48 + 128;
      break;
    case 3:
      base = 48 - 30;
      break;
    case 4:
      base = 48 + 128 - 30;
      break;
  }
  return i + base;
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrconv_punct */
function chrconvPunct(i: number, base: number, conv: number): number {
  i -= base;
  switch (conv) {
    default:
    case 0:
      break;
    case 1:
      base = 0;
      break;
    case 2:
      base = 128;
      break;
  }
  return i + base;
}

// part of pfStrconv
/** @see Quakespasm-Spiked Quake/pr_ext.c chrchar_alpha */
function chrcharAlpha(
  i: number,
  basec: number,
  baset: number,
  convc: number,
  convt: number,
  charnum: number,
): number {
  // convert case and colour seperatly...

  i -= baset + basec;
  switch (convt) {
    default:
    case 0:
      break;
    case 1:
      baset = 0;
      break;
    case 2:
      baset = 128;
      break;

    case 5:
    case 6:
      baset = 128 * ((charnum & 1) === convt - 5 ? 1 : 0);
      break;
  }

  switch (convc) {
    default:
    case 0:
      break;
    case 1:
      basec = 97; // 'a'
      break;
    case 2:
      basec = 65; // 'A'
      break;
  }
  return i + basec + baset;
}

/**
 * FTE_STRINGS: bulk convert a string. change case or colouring.
 *
 * string(float ccase, float redalpha, float redchars, string str, ...) strconv
 * @see Ironwail Quake/pr_cmds.c PF_strconv
 */
export function pfStrconv(): void {
  const ccase = qFloatToInt(prGlobalFloat(OFS_PARM0)); // 0 same, 1 lower, 2 upper
  // 0 same, 1 white, 2 red, 5 alternate, 6 alternate-alternate
  const redalpha = qFloatToInt(prGlobalFloat(OFS_PARM1));
  // 0 same, 1 white, 2 red, 3 redspecial, 4 whitespecial, 5 alternate,
  // 6 alternate-alternate
  const rednum = qFloatToInt(prGlobalFloat(OFS_PARM2));
  const string = pfVarString(3);
  let len = string.length;

  // UTF-8-FIXME: cope with utf+^U etc

  if (len >= STRINGTEMP_LENGTH) {
    len = STRINGTEMP_LENGTH - 1;
  }

  let result = "";
  for (let i = 0; i < len; i++) { // should this be done backwards?
    const c = string.charCodeAt(i);
    let r;
    if (c >= 48 && c <= 57) { // normal numbers...
      r = chrconvNumber(c, 48, rednum);
    } else if (c >= 48 + 128 && c <= 57 + 128) {
      r = chrconvNumber(c, 48 + 128, rednum);
    } else if (c >= 48 + 128 - 30 && c <= 57 + 128 - 30) {
      r = chrconvNumber(c, 48 + 128 - 30, rednum);
    } else if (c >= 48 - 30 && c <= 57 - 30) {
      r = chrconvNumber(c, 48 - 30, rednum);
    } else if (c >= 97 && c <= 122) { // a-z
      r = chrcharAlpha(c, 97, 0, ccase, redalpha, i);
    } else if (c >= 65 && c <= 90) { // A-Z
      r = chrcharAlpha(c, 65, 0, ccase, redalpha, i);
    } else if (c >= 97 + 128 && c <= 122 + 128) {
      r = chrcharAlpha(c, 97, 128, ccase, redalpha, i);
    } else if (c >= 65 + 128 && c <= 90 + 128) {
      r = chrcharAlpha(c, 65, 128, ccase, redalpha, i);
    } else if ((c & 127) < 16 || redalpha === 0) { // special chars..
      r = c;
    } else if (c < 128) {
      r = chrconvPunct(c, 0, redalpha);
    } else {
      r = chrconvPunct(c, 128, redalpha);
    }

    result += String.fromCharCode(r & 0xff); // C stores an unsigned char
  }

  prSetGlobalInt(OFS_RETURN, prSetTempString(result));
}

/** @see Ironwail Quake/pr_cmds.c PF_sprintf */
export function pfSprintf(): void {
  const out = pfSprintfInternal(
    prGlobalString(OFS_PARM0),
    1,
    STRINGTEMP_LENGTH,
  );
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

// conversions (mostly string)
/** @see QW/server/pr_cmds.c PF_stof */
export function pfStof(): void {
  prSetGlobalFloat(OFS_RETURN, pfAtof(prGlobalString(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_stov */
export function pfStov(): void {
  const text = prGlobalString(OFS_PARM0);
  const v = prGlobalVector(OFS_RETURN);
  let pos = 0;
  for (let i = 0; i < 3; i++) {
    const scan = scanComToken(text, pos); // no token at the end: "", so 0
    v[i] = pfAtof(scan.token);
    pos = scan.nextPos === -1 ? text.length : scan.nextPos;
  }
}

/** @see WinQuake/pr_cmds.c PF_etos */
export function pfEtos(): void {
  // yes, this is lame
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString("entity " + prGlobalEdictNum(OFS_PARM0)),
  );
}

/** @see Ironwail Quake/pr_cmds.c PF_ftoi */
export function pfFtoi(): void {
  prSetGlobalInt(OFS_RETURN, qFloatToInt(prGlobalFloat(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_itof */
export function pfItof(): void {
  prSetGlobalFloat(OFS_RETURN, prGlobalInt(OFS_PARM0));
}

// Quakespasm-Spiked's string, cvar and maths extensions (pr_ext.c). Strings
// hold one byte per character, so index and length are the C's.

export const MAXSTRINGLENGTH = STRINGTEMP_LENGTH - 1;

// q_tolower: ASCII only
function prToLower(s: string): string {
  return s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
}

function prToUpper(s: string): string {
  return s.replace(/[a-z]+/g, (c) => c.toUpperCase());
}

// C's atoi, and strtoul with base 16: leading space, a sign, digits (0x
// allowed in hex), 0 for anything else; wrapped to 32 bits
function prParseInt(s: string, radix: 10 | 16): number {
  const m =
    (radix === 10 ?
      /^[\t-\r ]*([+-]?)([0-9]+)/ :
      /^[\t-\r ]*([+-]?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-fA-F]+)/).exec(s);
  if (m === null) return 0;
  let value = 0;
  for (const digit of m[2]) {
    value = (value * radix + parseInt(digit, radix)) >>> 0;
  }
  return (m[1] === "-" ? -value : value) | 0;
}

// compares up to len characters as unsigned bytes, with the end of a string
// as 0 (common.c q_strcasecmp, q_strncasecmp); a negative len is no limit, as
// the C's size_t makes it
function prCompareCase(a: string, b: string, len: number): number {
  a = prToLower(a);
  b = prToLower(b);
  for (let i = 0; len < 0 || i < len; i++) {
    const c1 = i < a.length ? a.charCodeAt(i) : 0;
    const c2 = i < b.length ? b.charCodeAt(i) : 0;
    if (c1 === 0 || c1 !== c2) return c1 - c2;
  }
  return 0;
}

// the s1 offset of strncmp and strncasecmp: a bad one compares from the end.
// The C works out the s2 offset too and then ignores it.
function prCompareOffset(a: string): number {
  const ofs = qcvm.prArgc > 3 ? qFloatToInt(prGlobalFloat(OFS_PARM3)) : 0;
  return ofs < 0 || ofs > a.length ? a.length : ofs;
}

/**
 * float(string s1, string s2, optional float len, ...) strncmp = #228
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strncmp
 */
export function pfStrncmp(): void {
  const a = prGlobalString(OFS_PARM0);
  const b = prGlobalString(OFS_PARM1);
  let equal: boolean;
  if (qcvm.prArgc > 2) {
    const len = qFloatToInt(prGlobalFloat(OFS_PARM2));
    const from = a.substring(prCompareOffset(a));
    equal = len < 0 ?
      from === b :
      from.substring(0, len) === b.substring(0, len);
  } else {
    equal = a === b;
  }
  // Q_strcmp and Q_strncmp answer only 0 or -1
  prSetGlobalFloat(OFS_RETURN, equal ? 0 : -1);
}

/**
 * float(string s1, string s2, ...) strcasecmp = #229, strncasecmp = #230
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strncasecmp
 */
export function pfStrncasecmp(): void {
  const a = prGlobalString(OFS_PARM0);
  const b = prGlobalString(OFS_PARM1);
  if (qcvm.prArgc > 2) {
    const len = qFloatToInt(prGlobalFloat(OFS_PARM2));
    const from = a.substring(prCompareOffset(a));
    prSetGlobalFloat(OFS_RETURN, prCompareCase(from, b, len));
  } else {
    prSetGlobalFloat(OFS_RETURN, prCompareCase(a, b, -1));
  }
}

/**
 * float(string str, string sub, optional float start) strstrofs = #221
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strstrofs
 */
export function pfStrstrofs(): void {
  const str = prGlobalString(OFS_PARM0);
  const sub = prGlobalString(OFS_PARM1);
  const first = qcvm.prArgc > 2 ? qFloatToInt(prGlobalFloat(OFS_PARM2)) : 0;
  const found = first < 0 || first > str.length ? -1 : str.indexOf(sub, first);
  prSetGlobalFloat(OFS_RETURN, found);
}

/**
 * string(float pad, string s, ...) strpad = #225: spaces to the width, on the
 * right, or on the left for a negative width
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strpad
 */
export function pfStrpad(): void {
  let pad = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const src = pfVarString(1);
  const left = pad < 0;
  pad = left ? -pad - src.length : Math.min(pad, MAXSTRINGLENGTH) - src.length;
  const spaces = " ".repeat(Math.max(0, Math.min(pad, MAXSTRINGLENGTH)));
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(left ? spaces + src : src + spaces),
  );
}

/**
 * int(string) stoi = #259
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_stoi
 */
export function pfStoi(): void {
  prSetGlobalInt(OFS_RETURN, prParseInt(prGlobalString(OFS_PARM0), 10));
}

/**
 * string(int) itos = #260
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_itos
 */
export function pfItos(): void {
  prSetGlobalInt(OFS_RETURN, prSetTempString(String(prGlobalInt(OFS_PARM0))));
}

/**
 * int(string) stoh = #261
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_stoh
 */
export function pfStoh(): void {
  prSetGlobalInt(OFS_RETURN, prParseInt(prGlobalString(OFS_PARM0), 16));
}

/**
 * string(int) htos = #262
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_htos
 */
export function pfHtos(): void {
  const hex = (prGlobalInt(OFS_PARM0) >>> 0).toString(16);
  prSetGlobalInt(OFS_RETURN, prSetTempString(hex));
}

/**
 * string(string s, ...) strtolower = #480
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strtolower
 */
export function pfStrtolower(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(prToLower(prGlobalString(OFS_PARM0))),
  );
}

/**
 * string(string s, ...) strtoupper = #481
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strtoupper
 */
export function pfStrtoupper(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(prToUpper(prGlobalString(OFS_PARM0))),
  );
}

// strreplace and strireplace, stopping where the result would no longer fit
function pfReplace(ignoreCase: boolean): void {
  const search = prGlobalString(OFS_PARM0);
  const replace = prGlobalString(OFS_PARM1);
  const subject = prGlobalString(OFS_PARM2);
  if (search === "") {
    prSetGlobalInt(OFS_RETURN, prSetTempString(subject));
    return;
  }
  const needle = ignoreCase ? prToLower(search) : search;
  const haystack = ignoreCase ? prToLower(subject) : subject;
  const limit = STRINGTEMP_LENGTH - replace.length - 2;
  let out = "";
  for (let i = 0; i < subject.length && out.length < limit;) {
    if (haystack.startsWith(needle, i)) {
      out += replace;
      i += search.length;
    } else {
      out += subject[i++];
    }
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/**
 * string(string search, string replace, string subject) strreplace = #484
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strreplace
 */
export function pfStrreplace(): void {
  pfReplace(false);
}

/**
 * string(string search, string replace, string subject) strireplace = #485.
 * Deviation: Quakespasm-Spiked compares the whole search string but limits
 * the result to a pointer's size of characters (a `sizeof` of a `char *`
 * where the buffer was meant).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strireplace
 */
export function pfStrireplace(): void {
  pfReplace(true);
}

// The characters a string draws, without its FTE/DP `^` colour markup; a
// leading \1 or \2 and ^a or ^m set the high bit. Deviation: `^d` draws
// nothing, where Quakespasm-Spiked returns a stray "^" and eats a character.
// Quakespasm-Spiked pr_ext.c PR_Markup_Begin, PR_Markup_Parse
function prDecolorize(text: string): string {
  let mask = 0;
  let i = 0;
  if (text.charCodeAt(0) === 1 || text.charCodeAt(0) === 2) {
    mask = 128;
    i = 1;
  }
  const markup = pr_checkextension.value !== 0;
  const codepoint = (hex: string): number => {
    const c = parseInt(hex === "" ? "0" : hex, 16);
    if (c >= 0xe000 && c <= 0xe0ff) return c & 0xff;
    return c >= 0x20 && c <= 0x7f ? c : 63; // "?"
  };
  const skip = /^\^(?:[0-9hbsrd]|x[0-9a-fA-F]{3}|&[0-9a-fA-F-]{2})/;
  const unicode = /^\^(?:U([0-9a-fA-F]{4})|\{([0-9a-fA-F]*)\}?)/;
  let out = "";
  while (i < text.length) {
    if (markup && text[i] === "^") {
      const rest = text.substring(i);
      const code = skip.exec(rest);
      if (code !== null) {
        if (code[0] === "^d") mask = 0;
        i += code[0].length;
        continue;
      }
      if (rest[1] === "a" || rest[1] === "m") {
        mask ^= 128;
        i += 2;
        continue;
      }
      const u = unicode.exec(rest);
      if (u !== null) {
        const c = codepoint(u[1] ?? u[2]);
        if (c === 0) break;
        out += String.fromCharCode(c);
        i += u[0].length;
        continue;
      }
      if (rest[1] === "^") i++;
    }
    out += String.fromCharCode(text.charCodeAt(i++) | mask);
  }
  return out;
}

/**
 * float(string s) strlennocol = #476
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strlennocol
 */
export function pfStrlennocol(): void {
  prSetGlobalFloat(OFS_RETURN, prDecolorize(prGlobalString(OFS_PARM0)).length);
}

/**
 * string(string s) strdecolorize = #477
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strdecolorize
 */
export function pfStrdecolorize(): void {
  const text = prDecolorize(prGlobalString(OFS_PARM0));
  prSetGlobalInt(OFS_RETURN, prSetTempString(text));
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * C's strftime in the "C" locale, less the ISO week years (%g %G %V) and the
 * week numbers (%U %W), which stay as written.
 */
export function prStrftime(format: string, date: Date, utc: boolean): string {
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const month = utc ? date.getUTCMonth() : date.getMonth();
  const day = utc ? date.getUTCDate() : date.getDate();
  const weekday = utc ? date.getUTCDay() : date.getDay();
  const hours = utc ? date.getUTCHours() : date.getHours();
  const minutes = utc ? date.getUTCMinutes() : date.getMinutes();
  const seconds = utc ? date.getUTCSeconds() : date.getSeconds();
  const pad = (n: number, width = 2, fill = "0") =>
    String(n).padStart(width, fill);
  const offset = utc ? 0 : -date.getTimezoneOffset();

  const convert = (spec: string): string => {
    switch (spec) {
      case "a":
        return WEEKDAYS[weekday].substring(0, 3);
      case "A":
        return WEEKDAYS[weekday];
      case "b":
      case "h":
        return MONTHS[month].substring(0, 3);
      case "B":
        return MONTHS[month];
      case "c":
        return prStrftime("%a %b %e %H:%M:%S %Y", date, utc);
      case "C":
        return pad(Math.floor(year / 100));
      case "d":
        return pad(day);
      case "D":
      case "x":
        return prStrftime("%m/%d/%y", date, utc);
      case "e":
        return pad(day, 2, " ");
      case "F":
        return prStrftime("%Y-%m-%d", date, utc);
      case "H":
        return pad(hours);
      case "I":
        return pad(hours % 12 || 12);
      case "j": {
        const days = (Date.UTC(year, month, day) - Date.UTC(year, 0, 1)) /
          86400000;
        return pad(days + 1, 3);
      }
      case "m":
        return pad(month + 1);
      case "M":
        return pad(minutes);
      case "n":
        return "\n";
      case "p":
        return hours < 12 ? "AM" : "PM";
      case "r":
        return prStrftime("%I:%M:%S %p", date, utc);
      case "R":
        return prStrftime("%H:%M", date, utc);
      case "S":
        return pad(seconds);
      case "t":
        return "\t";
      case "T":
      case "X":
        return prStrftime("%H:%M:%S", date, utc);
      case "u":
        return String(weekday || 7);
      case "w":
        return String(weekday);
      case "y":
        return pad(year % 100);
      case "Y":
        return String(year);
      case "z": {
        const away = Math.abs(offset);
        return (offset < 0 ? "-" : "+") + pad(Math.floor(away / 60)) +
          pad(away % 60);
      }
      case "Z": {
        if (utc) return "GMT";
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZoneName: "short",
        }).formatToParts(date);
        return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
      }
      case "%":
        return "%";
      default:
        return "%" + spec;
    }
  };
  return format.replace(/%([\s\S])/g, (_match, spec) => convert(spec));
}

/**
 * string(float uselocaltime, string format, ...) strftime = #478
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strftime
 */
export function pfStrftime(): void {
  const text = prStrftime(
    prGlobalString(OFS_PARM1),
    new Date(),
    prGlobalFloat(OFS_PARM0) === 0,
  );
  prSetGlobalInt(OFS_RETURN, prSetTempString(text));
}
