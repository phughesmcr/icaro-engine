// Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/common.c

/**
 * Builtins that both of Quakespasm-Spiked's and FTEQW's VMs have and the
 * server's table has not: `coredump` and `eprint` (id's, moved here from
 * `src/server/builtins/server_builtins.ts` so the client's table can have them), the string and
 * math extras, `callfunction`, `digest_hex`, the URI and tokenizer helpers.
 * They act on the active VM only (progs.ts) and not on the world.
 * @module
 */

import { crcBlock } from "../util/crc.ts";
import { bytesToHex, digestBytes } from "../util/digest.ts";
import { angleVectors } from "../sim/mathlib.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
  OFS_RETURN,
} from "./opcodes.ts";
import { pfFixme, pfVarString } from "./builtins/core.ts";
import { edFindFunctionIndex } from "./edict.ts";
import { edPrintEdicts, edPrintNum } from "./edict_text.ts";
import { prExecuteProgram } from "./exec.ts";
import { prGlobalEdictNum } from "./edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "./progs.ts";
import { prGlobalString, prSetTempString } from "./progs_strings.ts";
/** @see WinQuake/pr_cmds.c PF_coredump */
export function pfCoredump(): void {
  edPrintEdicts();
}

/** @see WinQuake/pr_cmds.c PF_eprint */
export function pfEprint(): void {
  edPrintNum(prGlobalEdictNum(OFS_PARM0));
}

// C's int of a float: truncated, wrapped to 32 bits
function toInt(f: number): number {
  return Number.isFinite(f) ? Math.trunc(f) | 0 : 0;
}

/**
 * float(float number, float quantity) bitshift = #218: left for a positive
 * quantity, right (arithmetic) for a negative. Deviation: 32 or more places
 * give 0 (or -1 for a negative number shifted right); the C's is undefined.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_bitshift
 */
export function pfBitshift(): void {
  const n = toInt(prGlobalFloat(OFS_PARM0));
  const q = toInt(prGlobalFloat(OFS_PARM1));
  let r: number;
  if (q < 0) r = q <= -32 ? (n < 0 ? -1 : 0) : n >> -q;
  else r = q >= 32 ? 0 : n << q;
  prSetGlobalFloat(OFS_RETURN, r);
}

/**
 * float(float v, optional float base) log = #532, `logarithm` by name: the
 * natural logarithm, or to the base
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_Logarithm
 */
export function pfLogarithm(): void {
  let r = Math.log(prGlobalFloat(OFS_PARM0));
  if (qcvm.prArgc > 1) r /= Math.log(prGlobalFloat(OFS_PARM1));
  prSetGlobalFloat(OFS_RETURN, r);
}

/**
 * __uint(float) ftou, by name: the number as the bits of an unsigned int
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_ftou
 */
export function pfFtou(): void {
  const f = prGlobalFloat(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, Number.isFinite(f) ? Math.trunc(f) >>> 0 : 0);
}

/**
 * float(__uint, optional float shift, optional float count) utof, by name:
 * the bits of an unsigned int as a number; FTEQW's extra arguments take
 * count bits from shift
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_utof
 * @see FTEQW engine/common/pr_bgcmd.c PF_utof
 */
export function pfUtof(): void {
  let v = prGlobalInt(OFS_PARM0) >>> 0;
  if (qcvm.prArgc > 2) {
    const shift = toInt(prGlobalFloat(OFS_PARM1)) & 31;
    const count = toInt(prGlobalFloat(OFS_PARM2));
    v >>>= shift;
    if (count < 32) v &= (1 << Math.max(0, count)) - 1;
    v >>>= 0;
  }
  prSetGlobalFloat(OFS_RETURN, v);
}

/**
 * string(string input, string token, ...) instr = #206: what is left of the
 * input from the first place the token is, or null. Not Quakespasm-Spiked's
 * (it has none).
 * @see FTEQW engine/common/pr_bgcmd.c PF_instr
 */
export function pfInstr(): void {
  const s = prGlobalString(OFS_PARM0);
  const at = s.indexOf(pfVarString(1));
  prSetGlobalInt(OFS_RETURN, at < 0 ? 0 : prSetTempString(s.substring(at)));
}

/**
 * string(string) strtrim: without its leading and trailing spaces, tabs and
 * line ends
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_strtrim
 */
export function pfStrtrim(): void {
  const s = prGlobalString(OFS_PARM0);
  let a = 0;
  let b = s.length;
  const white = (c: string) =>
    c === " " || c === "\t" || c === "\n" || c === "\r";
  while (a < b && white(s[a])) a++;
  while (b > a && white(s[b - 1])) b--;
  prSetGlobalInt(OFS_RETURN, prSetTempString(s.substring(a, b)));
}

/**
 * string(string) argescape = #295: the string quoted so that it is one
 * token. Text with a quote or a line end gets `\"`-quoting with C escapes,
 * as FTEQW's COM_QuotedString. QuakeC's tokenizers and the console's
 * command line (cbuf included) read that form back, so the string
 * round-trips (Deviation: Quakespasm-Spiked's tokenizer reads no escapes).
 * @see FTEQW engine/common/common.c COM_QuotedString
 */
export function pfArgescape(): void {
  const s = prGlobalString(OFS_PARM0);
  let out: string;
  if (/[\r\n"]/.test(s)) {
    const escapes: Record<string, string> = {
      "\n": "\\n",
      "\r": "\\r",
      "\t": "\\t",
      "'": "\\'",
      '"': '\\"',
      "\\": "\\\\",
      $: "\\$",
    };
    out = '\\"' + s.replace(/[\n\r\t'"\\$]/g, (c) => escapes[c]) + '"';
  } else {
    out = '"' + s + '"';
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

function bytesOf(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/**
 * float(float caseinsensitive, string s, ...) crc16 = #494: Quake's CRC-16
 * of the strings joined
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_crc16
 */
export function pfCrc16(): void {
  let s = pfVarString(1);
  if (prGlobalFloat(OFS_PARM0) !== 0) {
    s = s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  }
  prSetGlobalFloat(OFS_RETURN, crcBlock(bytesOf(s)));
}

/**
 * string(string digest, string data, ...) digest_hex = #639: the lowercase
 * hex of the digest of the strings joined, or null for a digest it hasn't.
 * Deviation: Quakespasm-Spiked has MD4 and CRC16 only, in capitals; this is
 * FTEQW's set and case.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_digest_hex
 * @see FTEQW engine/common/pr_bgcmd.c PF_digest_hex
 */
export function pfDigestHex(): void {
  const digest = digestBytes(
    prGlobalString(OFS_PARM0),
    bytesOf(pfVarString(1)),
  );
  prSetGlobalInt(
    OFS_RETURN,
    digest === null ? 0 : prSetTempString(bytesToHex(digest)),
  );
}

/**
 * string(string) uri_escape = #510: every byte but letters, digits and
 * `._-` as `%XX`
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_uri_escape
 */
export function pfUriEscape(): void {
  const s = prGlobalString(OFS_PARM0);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/[A-Za-z0-9._-]/.test(c)) out += c;
    else {
      out += "%" + (s.charCodeAt(i) & 0xff).toString(16).toUpperCase()
        .padStart(2, "0");
    }
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/**
 * string(string) uri_unescape = #511: `%XX` as the byte; a `%` without two
 * hex digits stays, and `+` is not a space
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_uri_unescape
 */
export function pfUriUnescape(): void {
  const s = prGlobalString(OFS_PARM0);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const hex = s[i] === "%" ? s.substring(i + 1, i + 3) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      out += String.fromCharCode(parseInt(hex, 16));
      i += 2;
    } else {
      out += s[i];
    }
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

function tokenOffset(ends: boolean): void {
  const tokens = qcvm.qctoken;
  let idx = toInt(prGlobalFloat(OFS_PARM0));
  if (idx < 0) idx += tokens.length;
  const offsets = ends ? qcvm.qctokenEnd : qcvm.qctokenStart;
  prSetGlobalFloat(
    OFS_RETURN,
    idx < 0 || idx >= tokens.length ? -1 : offsets[idx],
  );
}

/**
 * float(float idx) argv_start_index = #515: where token idx starts in the
 * last tokenized string, or -1
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_argv_start_index
 */
export function pfArgvStartIndex(): void {
  tokenOffset(false);
}

/**
 * float(float idx) argv_end_index = #516: where token idx ends, or -1
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_argv_end_index
 */
export function pfArgvEndIndex(): void {
  tokenOffset(true);
}

/**
 * string(string cvarname) cvar_description = #518: null, as Quakespasm-Spiked
 * (the cvars have no descriptions)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cvar_description
 */
export function pfCvarDescription(): void {
  prSetGlobalInt(OFS_RETURN, 0);
}

/**
 * void(..., string funcname) callfunction = #605: the function by that name,
 * with the arguments before it; nothing if the program has none, or it is a
 * builtin
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_callfunction
 */
export function pfCallfunction(): void {
  const argc = qcvm.prArgc;
  if (argc < 1) return;
  const name = prGlobalString(OFS_PARM0 + (argc - 1) * 3);
  const fnum = edFindFunctionIndex(name);
  if (fnum <= 0 || qcvm.prFunctions[fnum].firstStatement <= 0) return;
  qcvm.prArgc = argc - 1;
  try {
    prExecuteProgram(fnum);
  } finally {
    qcvm.prArgc = argc;
  }
}

/**
 * float(string funcname) isfunction = #607
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_isfunction
 */
export function pfIsfunction(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    edFindFunctionIndex(prGlobalString(OFS_PARM0)) > 0 ? 1 : 0,
  );
}

/**
 * float(function) checkbuiltin: whether calling the function would run
 * something: a builtin that is bound, or QuakeC with statements
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkbuiltin
 */
export function pfCheckbuiltin(): void {
  const fnum = prGlobalInt(OFS_PARM0);
  let ok = false;
  if (fnum > 0 && fnum < qcvm.prFunctions.length) {
    const first = qcvm.prFunctions[fnum].firstStatement;
    if (first > 0) ok = true;
    else if (first < 0 && -first < qcvm.prBuiltins.length) {
      const b = qcvm.prBuiltins[-first];
      ok = b !== undefined && b !== pfFixme;
    }
  }
  prSetGlobalFloat(OFS_RETURN, ok ? 1 : 0);
}

const TOD_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TOD_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * void() calltimeofday = #231: calls the program's `timeofday(sec, min, hour,
 * day, mon, year, str)` with the local time, the month from 0
 * @see FTEQW engine/common/pr_bgcmd.c PF_calltimeofday
 */
export function pfCalltimeofday(): void {
  const fnum = edFindFunctionIndex("timeofday");
  if (fnum <= 0 || qcvm.prFunctions[fnum].firstStatement <= 0) return;
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  prSetGlobalFloat(OFS_PARM0, d.getSeconds());
  prSetGlobalFloat(OFS_PARM1, d.getMinutes());
  prSetGlobalFloat(OFS_PARM2, d.getHours());
  prSetGlobalFloat(OFS_PARM3, d.getDate());
  prSetGlobalFloat(OFS_PARM4, d.getMonth());
  prSetGlobalFloat(OFS_PARM5, d.getFullYear());
  prSetGlobalInt(
    OFS_PARM6,
    prSetTempString(
      `${TOD_DAYS[d.getDay()]} ${TOD_MONTHS[d.getMonth()]} ${
        two(d.getDate())
      }, ` +
        `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ` +
        d.getFullYear(),
    ),
  );
  const argc = qcvm.prArgc;
  qcvm.prArgc = 7;
  try {
    prExecuteProgram(fnum);
  } finally {
    qcvm.prArgc = argc;
  }
}

// the 3x3 matrix product a * b, rows of vectors, into out
function concat(a: number[][], b: number[][], out: number[][]): void {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
}

// rotatevectorsby*'s scratch: the matrix, the view's vectors as one, and the
// product; and the angles and their vectors
const rotTrans = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
const rotSrc = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
const rotRes = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
const rotAngles = new Float32Array(3);
const rotForward = new Float32Array(3);
const rotRight = new Float32Array(3);
const rotUp = new Float32Array(3);

// rows forward, right, up into m, the right row negated as FTEQW stores it
function setRows(
  m: number[][],
  forward: Float32Array,
  right: Float32Array,
  up: Float32Array,
): void {
  for (let i = 0; i < 3; i++) {
    m[0][i] = forward[i];
    m[1][i] = -right[i];
    m[2][i] = up[i];
  }
}

// turns v_forward, v_right and v_up by rotTrans
function rotateVectors(): void {
  const g = prGlobalStruct();
  setRows(rotSrc, g.v_forward, g.v_right, g.v_up);
  concat(rotTrans, rotSrc, rotRes);
  for (let i = 0; i < 3; i++) {
    g.v_forward[i] = rotRes[0][i];
    g.v_right[i] = -rotRes[1][i];
    g.v_up[i] = rotRes[2][i];
  }
}

/**
 * void(vector angle) rotatevectorsbyangle = #235: v_forward, v_right and
 * v_up turned by the angles (pitch as a model's, upside down)
 * @see FTEQW engine/common/pr_bgcmd.c PF_rotatevectorsbyangles
 */
export function pfRotatevectorsbyangle(): void {
  const a = prGlobalVector(OFS_PARM0);
  rotAngles[0] = -a[0];
  rotAngles[1] = a[1];
  rotAngles[2] = a[2];
  angleVectors(rotAngles, rotForward, rotRight, rotUp);
  setRows(rotTrans, rotForward, rotRight, rotUp);
  rotateVectors();
}

/**
 * void(vector fwd, vector right, vector up) rotatevectorsbyvectors = #236
 * @see FTEQW engine/common/pr_bgcmd.c PF_rotatevectorsbymatrix
 */
export function pfRotatevectorsbyvectors(): void {
  setRows(
    rotTrans,
    prGlobalVector(OFS_PARM0),
    prGlobalVector(OFS_PARM1),
    prGlobalVector(OFS_PARM2),
  );
  rotateVectors();
}
