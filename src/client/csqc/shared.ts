/**
 * The common builtins in the client program's table (PR 15): the string,
 * math, tokenizer, buffer, hash table, JSON, digest and info builtins the
 * server's table has or Quakespasm-Spiked and FTEQW give both VMs. They are
 * `src/vm/builtins/` (core, math, strings, tokenize, cvars), `shared_builtins.ts`, `string_buffer.ts` and `json.ts`'s,
 * shared with the server; the few here need the client (`registercvar`'s cap,
 * `gettime`'s client clock and `getresolution`).
 *
 * Not built: `base64encode`, `base64decode` and `createbuffer` (they take and
 * give QuakeC pointers, which this VM has not until version 7 programs, PR
 * 27), `gettimed` (a double), `cvars_haveunsaved`, `buf_loadfile` and
 * `buf_writefile` (files, PR 23), and `strippedstringlen` and
 * `decolorizedstring`, which no reference engine has.
 *
 * Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c
 *
 * @module
 */

import { conDPrintf } from "../../console/print.ts";
import { cvarCreate, cvarFindVar } from "../../console/cvar.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { sysFloatTime } from "../../platform/sys.ts";
import { vid } from "../../platform/vid_state.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../vm/opcodes.ts";
import * as pfCvars from "../../vm/builtins/cvars.ts";
import * as pfMath from "../../vm/builtins/math.ts";
import * as pfStrings from "../../vm/builtins/strings.ts";
import * as pfTokenize from "../../vm/builtins/tokenize.ts";
import * as pc from "../../vm/shared_builtins.ts";
import * as sb from "../../vm/string_buffer.ts";
import * as pj from "../../vm/json.ts";
import {
  prGlobalFloat,
  prGlobalVector,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { cl } from "../session.ts";

type Builtin = () => void;

/** Cvars one program may register. Deviation: Quakespasm-Spiked has no cap. */
const MAX_CSQC_CVARS = 256;

let registered = 0;

/**
 * Forgets what the program registered. What its builtins hold (buffers, hash
 * tables, JSON) is the VM's, and goes with prClearProgs.
 */
export function clCSQCCommonClear(): void {
  registered = 0;
}

/**
 * float(string name, string value) registercvar = #93: 1 for a new cvar, 0
 * for one that exists (left as it is) or a name that can't be one.
 * Deviation: capped, and the DarkPlaces flags are ignored (no cvar a program
 * makes is saved or sent); Quakespasm-Spiked reads the value from the name's
 * argument and returns nothing.
 * @see FTEQW engine/common/pr_bgcmd.c PF_registercvar
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_registercvar
 */
function pfClRegistercvar(): void {
  const name = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, 0);
  if (name === "" || /[\s";]/.test(name)) return;
  if (cvarFindVar(name) !== null) return;
  if (registered >= MAX_CSQC_CVARS) {
    conDPrintf("CSQC: can't register cvar %s\n", name);
    return;
  }
  const value = qcvm.prArgc > 1 ? prGlobalString(OFS_PARM1) : "";
  if (cvarCreate(name, value) !== null) {
    registered++;
    prSetGlobalFloat(OFS_RETURN, 1);
  }
}

/**
 * float(optional float timetype) gettime = #519, `gettimef` by name: 0 the
 * time at the frame's start, 1 the time now, 5 the client's time. Other
 * types are 0's (Quakespasm-Spiked prints a note).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gettimef
 */
function pfClGettime(): void {
  const type = qcvm.prArgc > 0 ? Math.trunc(prGlobalFloat(OFS_PARM0)) : 0;
  let t: number;
  switch (type) {
    case 1:
      t = sysFloatTime();
      break;
    case 5:
      t = cl.time;
      break;
    default:
      t = hostTiming.realtime;
  }
  prSetGlobalFloat(OFS_RETURN, t);
}

// Quakespasm-Spiked's list of video modes
const MODES = [
  [640, 480],
  [800, 600],
  [1024, 768],
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
];

/**
 * vector(float mode, optional float forfullscreen) getresolution = #608: the
 * mode's size, or for -1 the size of the canvas; z is the pixel aspect, 1
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getresolution
 */
function pfClGetresolution(): void {
  const mode = Math.trunc(prGlobalFloat(OFS_PARM0));
  const r = prGlobalVector(OFS_RETURN);
  if (mode === -1) {
    r[0] = vid.width;
    r[1] = vid.height;
    r[2] = vid.width > 0 && vid.height > 0 ? 1 : 0;
  } else if (mode >= 0 && mode < MODES.length) {
    r[0] = MODES[mode][0];
    r[1] = MODES[mode][1];
    r[2] = 1;
  } else {
    r[0] = r[1] = r[2] = 0;
  }
}

/** The rows for the program's builtin table: name, builtin, number */
export const csqcCommonRows: [string, Builtin, number][] = [
  ["coredump", pc.pfCoredump, 28],
  ["eprint", pc.pfEprint, 31],
  ["randomvec", pfMath.pfRandomvec, 91],
  ["registercvar", pfClRegistercvar, 93],
  ["instr", pc.pfInstr, 206],
  ["bitshift", pc.pfBitshift, 218],
  ["strstrofs", pfStrings.pfStrstrofs, 221],
  ["strpad", pfStrings.pfStrpad, 225],
  ["infoadd", pfCvars.pfInfoadd, 226],
  ["infoget", pfCvars.pfInfoget, 227],
  ["strcmp", pfStrings.pfStrncmp, 228],
  ["strncmp", pfStrings.pfStrncmp, 228],
  ["strcasecmp", pfStrings.pfStrncasecmp, 229],
  ["strncasecmp", pfStrings.pfStrncasecmp, 230],
  ["calltimeofday", pc.pfCalltimeofday, 231],
  ["rotatevectorsbyangle", pc.pfRotatevectorsbyangle, 235],
  ["rotatevectorsbyvectors", pc.pfRotatevectorsbyvectors, 236],
  ["stoi", pfStrings.pfStoi, 259],
  ["itos", pfStrings.pfItos, 260],
  ["stoh", pfStrings.pfStoh, 261],
  ["htos", pfStrings.pfHtos, 262],
  ["hash_createtab", sb.pfHashCreatetab, 287],
  ["hash_destroytab", sb.pfHashDestroytab, 288],
  ["hash_add", sb.pfHashAdd, 289],
  ["hash_get", sb.pfHashGet, 290],
  ["hash_delete", sb.pfHashDelete, 291],
  ["hash_getkey", sb.pfHashGetkey, 292],
  ["hash_getcb", sb.pfHashGetcb, 293],
  ["argescape", pc.pfArgescape, 295],
  ["cvar_string", pfCvars.pfCvarString, 448],
  ["buf_create", sb.pfBufCreate, 460],
  ["buf_del", sb.pfBufDel, 461],
  ["buf_getsize", sb.pfBufGetsize, 462],
  ["buf_copy", sb.pfBufCopy, 463],
  ["buf_sort", sb.pfBufSort, 464],
  ["buf_implode", sb.pfBufImplode, 465],
  ["bufstr_get", sb.pfBufstrGet, 466],
  ["bufstr_set", sb.pfBufstrSet, 467],
  ["bufstr_add", sb.pfBufstrAdd, 468],
  ["bufstr_free", sb.pfBufstrFree, 469],
  ["strlennocol", pfStrings.pfStrlennocol, 476],
  ["strdecolorize", pfStrings.pfStrdecolorize, 477],
  ["strftime", pfStrings.pfStrftime, 478],
  ["tokenizebyseparator", pfTokenize.pfTokenizebyseparator, 479],
  ["strtolower", pfStrings.pfStrtolower, 480],
  ["strtoupper", pfStrings.pfStrtoupper, 481],
  ["cvar_defstring", pfCvars.pfCvarDefstring, 482],
  ["strreplace", pfStrings.pfStrreplace, 484],
  ["strireplace", pfStrings.pfStrireplace, 485],
  ["crc16", pc.pfCrc16, 494],
  ["cvar_type", pfCvars.pfCvarType, 495],
  ["uri_escape", pc.pfUriEscape, 510],
  ["uri_unescape", pc.pfUriUnescape, 511],
  ["argv_start_index", pc.pfArgvStartIndex, 515],
  ["argv_end_index", pc.pfArgvEndIndex, 516],
  ["buf_cvarlist", sb.pfBufCvarlist, 517],
  ["cvar_description", pc.pfCvarDescription, 518],
  ["gettime", pfClGettime, 519],
  ["gettimef", pfClGettime, 0],
  ["log", pc.pfLogarithm, 532],
  ["logarithm", pc.pfLogarithm, 0],
  ["bufstr_find", sb.pfBufstrFind, 537],
  ["callfunction", pc.pfCallfunction, 605],
  ["isfunction", pc.pfIsfunction, 607],
  ["getresolution", pfClGetresolution, 608],
  ["digest_hex", pc.pfDigestHex, 639],
  ["strtrim", pc.pfStrtrim, 0],
  ["checkbuiltin", pc.pfCheckbuiltin, 0],
  ["tokenize_menuqc", pfTokenize.pfTokenize, 0],
  ["ftou", pc.pfFtou, 0],
  ["utof", pc.pfUtof, 0],
  ["json_parse", pj.pfJsonParse, 0],
  ["json_free", pj.pfJsonFree, 0],
  ["json_get_value_type", pj.pfJsonGetValueType, 0],
  ["json_get_integer", pj.pfJsonGetInteger, 0],
  ["json_get_float", pj.pfJsonGetFloat, 0],
  ["json_get_string", pj.pfJsonGetString, 0],
  ["json_get_name", pj.pfJsonGetName, 0],
  ["json_get_length", pj.pfJsonGetLength, 0],
  ["json_get_child_at_index", pj.pfJsonGetChildAtIndex, 0],
  ["json_find_object_child", pj.pfJsonFindObjectChild, 0],
];
