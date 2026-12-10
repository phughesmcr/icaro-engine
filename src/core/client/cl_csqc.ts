/**
 * CSQC, the HUD set: Ironwail (3fa96fe) host.c CL_LoadCSProgs, pr_cmds.c's
 * client builtins and their rows of the builtin table, and the CSQC calls of
 * sbar.c Sbar_Draw and Sbar_IntermissionOverlay. The design, with the trust
 * rules for a server that isn't the player's own, is
 * docs/design/csqc-design-2026-12.md.
 *
 * Every call into the program switches to the client's VM and back
 * (PR_SwitchQCVM), and none is made unless the server's VM is active and idle:
 * the console redraws the screen while a program or the server runs.
 *
 * Origin: Ironwail Quake/host.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/sbar.c
 *
 * @module
 */

import {
  Cbuf_AddText,
  Cbuf_AddUntrustedQCText,
  Cmd_AddCommand,
  Cmd_AliasExists,
  Cmd_Argv,
  Cmd_FindCommand,
  Cmd_RemoveCommand,
} from "../console/cmd.ts";
import { Con_DPrintf, Con_Printf } from "../common/con_print.ts";
import { Cvar_Set, Cvar_SetFromServer, cvar_t } from "../console/cvar.ts";
import { cvar_state } from "../console/cvar_state.ts";
import {
  MAX_SCOREBOARD,
  SOLID_BSP,
  STAT_TOTALMONSTERS,
} from "../common/engine_defs.ts";
import { STAT_TOTALSECRETS, VERSION } from "../common/engine_defs.ts";
import {
  Draw_CachePicQC,
  Draw_CharacterEx,
  Draw_ClearCachePicQC,
  Draw_FillEx,
  Draw_GetStringWidth,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_MarkupStringEx,
  Draw_RawStringEx,
  Draw_ResetClipping,
  Draw_SetClipRect,
  Draw_SubPicScaled,
  PICFLAG_AUTO,
  PICFLAG_BLOCK,
  PICFLAG_NOLOAD,
  type qpic_t,
} from "../draw/gl_draw.ts";
import { host_timing } from "../host/host_state.ts";
import { COM_LoadFile } from "../pak/pak.ts";
import * as pf from "../progs/pr_builtins.ts";
import {
  DEF_SAVEGLOBAL,
  ev_float,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import {
  ED_FindFunction,
  ED_FindGlobal,
  PR_EnableAutocvars,
  PR_LoadClientProgs,
} from "../progs/pr_edict.ts";
import { PR_ExecuteProgram } from "../progs/pr_exec.ts";
import {
  EDICT_NUM,
  G_FLOAT,
  G_FLOAT_SET,
  G_INT,
  G_INT_SET,
  G_STRING,
  G_VECTOR,
  PR_AppendString,
  PR_GetString,
  PR_SetTempString,
} from "../progs/progs.ts";
import {
  type builtin_t,
  cl_qcvm,
  PR_ClearProgs,
  PR_GlobalStruct,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "../progs/progs_state.ts";
import { GAME_COOP } from "../common/protocol_defs.ts";
import { Q_atof } from "../common/parse.ts";
import { d_8to24table } from "../../platform/vid_state.ts";
import { cl } from "./client.ts";
import { CL_StuffTextIsLocal } from "./cl_parse.ts";
import { cl_state } from "./cl_state.ts";

/** host.c: blocks the loading of any csqc modules */
export const cl_nocsqc = new cvar_t("cl_nocsqc", "0");

// Ironwail's MAX_BUILTINS: every slot is filled, PF_Fixme where nothing is
const MAX_BUILTINS = 1280;
/** Deviation: the most commands a program may register */
const MAX_CSQC_COMMANDS = 128;
/** The longest unfinished localcmd line held for a server that isn't ours */
const MAX_CSQC_CMD_LINE = 4096;

// the loaded program: function numbers and global offsets, 0 and -1 for none
const csqc = {
  /** a program is loaded, or one was and has to be tidied up after */
  active: false,
  /** the server was the player's own when the program loaded */
  trusted: false,
  drawhud: 0,
  drawscores: 0,
  shutdown: 0,
  cltime: -1,
  clframetime: -1,
  intermission: -1,
  intermission_time: -1,
  player_localentnum: -1,
  /** registercommand's, removed at unload */
  commands: [] as string[],
  /** localcmd text with no newline yet (a server that isn't ours) */
  cmdline: "",
};

// sbar.c fragsort and scoreboardlines, for getplayerkeyvalue: the client VM
// sorts for itself, since core may not import the game's sbar.ts
const fragsort = new Int32Array(MAX_SCOREBOARD);
let scoreboardlines = 0;

/** sbar.c Sbar_SortFrags; ties keep the player order */
function CSQC_SortFrags(): void {
  scoreboardlines = 0;
  const scores = cl.scores;

  for (let i = 0; i < cl.maxclients && i < scores.length; i++) {
    const s = scores[i];
    if (s.name === "") continue;

    let j = scoreboardlines++;
    while (j > 0 && scores[fragsort[j - 1]].frags < s.frags) {
      fragsort[j] = fragsort[j - 1];
      j--;
    }
    fragsort[j] = i;
  }
}

/**
 * Whether the server's outputs rules apply to the program's: a server that
 * isn't the player's own, demos included, at load or now
 */
function CSQC_IsTrusted(): boolean {
  return csqc.trusted === true && CL_StuffTextIsLocal() === true;
}

// builtins -- Ironwail pr_cmds.c

/** break #6. Deviation: prints; Ironwail's crashes on purpose */
function PF_cl_break(): void {
  Con_Printf("break statement\n");
}

/**
 * localcmd #46. A server that isn't the player's own gets whole lines only,
 * run as its stuffed text is, with "cmd" allowed.
 */
function PF_cl_localcmd(): void {
  const str = G_STRING(OFS_PARM0);
  if (CSQC_IsTrusted()) {
    Cbuf_AddText(str);
    return;
  }

  const text = csqc.cmdline + str;
  const end = text.lastIndexOf("\n") + 1;
  if (end > 0) Cbuf_AddUntrustedQCText(text.substring(0, end));
  csqc.cmdline = text.substring(end);
  if (csqc.cmdline.length > MAX_CSQC_CMD_LINE) {
    Con_DPrintf("CSQC: localcmd line too long\n");
    csqc.cmdline = "";
  }
}

/** cvar_set #72, as a stuffed command for a server that isn't ours */
function PF_cl_cvar_set(): void {
  const name = G_STRING(OFS_PARM0);
  const value = G_STRING(OFS_PARM1);
  if (CSQC_IsTrusted()) {
    Cvar_Set(name, value);
  } else {
    Cvar_SetFromServer(name, value);
  }
}

/** A registered command: this set has no CSQC_ConsoleCommand to take it */
function CSQC_Command(): void {
  Con_Printf('gamecode not running, cannot "%s"\n', Cmd_Argv(0));
}

/** Whether a command, alias or cvar has name, in any case */
function CSQC_NameTaken(name: string): boolean {
  if (Cmd_FindCommand(name) !== null || Cmd_AliasExists(name)) return true;

  const lower = name.toLowerCase();
  for (const v of cvar_state.cvar_vars.values()) {
    if (v.name.toLowerCase() === lower) return true;
  }
  return false;
}

/**
 * registercommand #352. Deviation: refuses an existing name in any case (a
 * command runs in any case, so "Bind" would take bind's place), is capped,
 * and the command is removed with the program.
 */
function PF_cl_registercommand(): void {
  const name = G_STRING(OFS_PARM0);
  if (
    name === "" || /[\s";]/.test(name) ||
    csqc.commands.length >= MAX_CSQC_COMMANDS || CSQC_NameTaken(name)
  ) {
    Con_DPrintf("CSQC: can't register command %s\n", name);
    return;
  }

  Cmd_AddCommand(name, CSQC_Command);
  csqc.commands.push(name);
}

/** drawcharacter #320 (pos, char, size, rgb, alpha) */
function PF_cl_drawcharacter(): void {
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM2);
  Draw_CharacterEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    G_FLOAT(OFS_PARM1) & 0xff,
    G_VECTOR(OFS_PARM3),
    G_FLOAT(OFS_PARM4),
  );
}

/** drawrawstring #321 (pos, text, size, rgb, alpha) */
function PF_cl_drawrawstring(): void {
  const text = G_STRING(OFS_PARM1);
  if (text === "") return;
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM2);
  Draw_RawStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    G_VECTOR(OFS_PARM3),
    G_FLOAT(OFS_PARM4),
  );
}

/** drawstring #326: drawrawstring with the \1 and \2 colour prefix */
function PF_cl_drawstring(): void {
  const text = G_STRING(OFS_PARM1);
  if (text === "") return;
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM2);
  Draw_MarkupStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    G_VECTOR(OFS_PARM3),
    G_FLOAT(OFS_PARM4),
  );
}

/** stringwidth #327 (text, usecolours, fontsize='8 8') */
function PF_cl_stringwidth(): void {
  const charWidth = qcvm.pr_argc > 2 ? G_VECTOR(OFS_PARM2)[0] : 8;
  G_FLOAT_SET(
    OFS_RETURN,
    Draw_GetStringWidth(
      G_STRING(OFS_PARM0),
      G_FLOAT(OFS_PARM1) !== 0,
      charWidth,
    ),
  );
}

function CSQC_Pic(parm: number): qpic_t | null {
  return Draw_CachePicQC(G_STRING(parm), PICFLAG_AUTO);
}

/** drawpic #322 (pos, pic, size, rgb, alpha) */
function PF_cl_drawpic(): void {
  const pic = CSQC_Pic(OFS_PARM1);
  if (pic === null) return;
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM2);
  Draw_SubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    0,
    0,
    1,
    1,
    G_VECTOR(OFS_PARM3),
    G_FLOAT(OFS_PARM4),
  );
}

/** drawsubpic #328 (pos, size, pic, srcpos, srcsize, rgb, alpha) */
function PF_cl_drawsubpic(): void {
  const pic = CSQC_Pic(OFS_PARM2);
  if (pic === null) return;
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM1);
  const srcpos = G_VECTOR(OFS_PARM3);
  const srcsize = G_VECTOR(OFS_PARM4);
  Draw_SubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    srcpos[0],
    srcpos[1],
    srcsize[0],
    srcsize[1],
    G_VECTOR(OFS_PARM5),
    G_FLOAT(OFS_PARM6),
  );
}

/** drawfill #323 (pos, size, rgb, alpha) */
function PF_cl_drawfill(): void {
  const pos = G_VECTOR(OFS_PARM0);
  const size = G_VECTOR(OFS_PARM1);
  Draw_FillEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    G_VECTOR(OFS_PARM2),
    G_FLOAT(OFS_PARM3),
  );
}

/** drawsetcliparea #324 (x, y, width, height) */
function PF_cl_drawsetcliparea(): void {
  Draw_SetClipRect(
    G_FLOAT(OFS_PARM0),
    G_FLOAT(OFS_PARM1),
    G_FLOAT(OFS_PARM2),
    G_FLOAT(OFS_PARM3),
  );
}

/** iscachedpic #316 */
function PF_cl_iscachedpic(): void {
  const pic = Draw_CachePicQC(G_STRING(OFS_PARM0), PICFLAG_NOLOAD);
  G_FLOAT_SET(OFS_RETURN, pic !== null ? 1 : 0);
}

/** precache_pic #317 (name, flags): the name, or null if it can't block */
function PF_cl_precache_pic(): void {
  const flags = qcvm.pr_argc > 1 ? G_FLOAT(OFS_PARM1) >>> 0 : 0;
  const name = G_INT(OFS_PARM0);
  const pic = Draw_CachePicQC(G_STRING(OFS_PARM0), flags);
  G_INT_SET(
    OFS_RETURN,
    pic === null && (flags & PICFLAG_BLOCK) !== 0 ? 0 : name,
  );
}

/** drawgetimagesize #318 */
function PF_cl_drawgetimagesize(): void {
  const pic = CSQC_Pic(OFS_PARM0);
  const ret = G_VECTOR(OFS_RETURN);
  ret[0] = pic !== null ? pic.width : 0;
  ret[1] = pic !== null ? pic.height : 0;
  ret[2] = 0;
}

/** A stat number from a float parm, or -1 out of range */
function CSQC_StatNum(): number {
  const n = Math.trunc(G_FLOAT(OFS_PARM0));
  return n >= 0 && n < cl.stats.length ? n : -1;
}

/** getstati #330: the stat's integer, as the bits of the return */
function PF_cl_getstati(): void {
  const n = CSQC_StatNum();
  G_INT_SET(OFS_RETURN, n < 0 ? 0 : cl.stats[n]);
}

/** getstatf #331 (stnum, firstbit, bitcount) */
function PF_cl_getstatf(): void {
  const n = CSQC_StatNum();
  if (n < 0) {
    G_FLOAT_SET(OFS_RETURN, 0);
  } else if (qcvm.pr_argc > 1) {
    const first = G_FLOAT(OFS_PARM1) | 0;
    const count = qcvm.pr_argc > 2 ? G_FLOAT(OFS_PARM2) | 0 : 1;
    const mask = count >= 32 ? -1 : (1 << count) - 1;
    G_FLOAT_SET(OFS_RETURN, (cl.stats[n] >> first) & mask);
  } else {
    G_FLOAT_SET(OFS_RETURN, cl.statsf[n]);
  }
}

/** getstats #332 */
function PF_cl_getstats(): void {
  const n = CSQC_StatNum();
  const s = n < 0 ? "" : cl.statss[n];
  G_INT_SET(OFS_RETURN, s === "" ? 0 : PR_SetTempString(s));
}

/** C's "%g" for the values here */
function CSQC_G(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** "r g b" in 0..1 of a palette colour */
function CSQC_PaletteRGB(index: number): string {
  const c = d_8to24table[index];
  return CSQC_G((c & 0xff) / 255) + " " + CSQC_G(((c >> 8) & 0xff) / 255) +
    " " + CSQC_G(((c >> 16) & 0xff) / 255);
}

/** pr_cmds.c PF_cl_playerkey_internal */
function CSQC_PlayerKey(player: number, key: string): string | null {
  if (player < 0 && player >= -scoreboardlines) {
    player = fragsort[-1 - player]; // a place in frag order
  }
  if (!(player >= 0 && player < MAX_SCOREBOARD)) return null;
  // always answered for a valid slot, even an empty one (DP)
  if (key === "viewentity") return String(player + 1);

  const s = player < cl.scores.length ? cl.scores[player] : undefined;
  if (s === undefined || s.name === "") return null;

  switch (key) {
    case "name":
      return s.name;
    case "frags":
      return String(s.frags | 0);
    case "entertime":
      return CSQC_G(s.entertime);
    case "topcolor_rgb":
      return CSQC_PaletteRGB((s.colors & 0xf0) + 8);
    case "bottomcolor_rgb":
      return CSQC_PaletteRGB(((s.colors & 0x0f) << 4) + 8);
    case "topcolor":
      return String((s.colors & 0xf0) >> 4);
    case "bottomcolor":
      return String(s.colors & 0x0f);
    case "team":
      return String((s.colors & 0x0f) + 1);
    default:
      return null; // "ping" and "pl" included
  }
}

/** getplayerkeyvalue #348 */
function PF_cl_getplayerkeyvalue(): void {
  const s = CSQC_PlayerKey(
    Math.trunc(G_FLOAT(OFS_PARM0)),
    G_STRING(OFS_PARM1),
  );
  G_INT_SET(OFS_RETURN, s === null ? 0 : PR_SetTempString(s));
}

/** getplayerkeyfloat */
function PF_cl_getplayerkeyfloat(): void {
  const s = CSQC_PlayerKey(
    Math.trunc(G_FLOAT(OFS_PARM0)),
    G_STRING(OFS_PARM1),
  );
  G_FLOAT_SET(OFS_RETURN, s === null ? 0 : Q_atof(s));
}

/**
 * The client's rows of Ironwail's builtin table: its PF_BOTH and PF_CSQC
 * ones. A number of 0 counts down from MAX_BUILTINS - 2, in this order, and
 * is reached by name ("= #0"). Every other number is PF_Fixme.
 */
const csqc_rows: [string, builtin_t, number][] = [
  ["break", PF_cl_break, 6],
  ["random", pf.PF_random, 7],
  ["normalize", pf.PF_normalize, 9],
  ["vlen", pf.PF_vlen, 12],
  ["vectoyaw", pf.PF_vectoyaw, 13],
  ["dprint", pf.PF_dprint, 25],
  ["ftos", pf.PF_ftos, 26],
  ["vtos", pf.PF_vtos, 27],
  ["traceon", pf.PF_traceon, 29],
  ["traceoff", pf.PF_traceoff, 30],
  ["rint", pf.PF_rint, 36],
  ["floor", pf.PF_floor, 37],
  ["ceil", pf.PF_ceil, 38],
  ["fabs", pf.PF_fabs, 43],
  ["cvar", pf.PF_cvar, 45],
  ["localcmd", PF_cl_localcmd, 46],
  ["vectoangles", pf.PF_vectoangles, 51],
  ["sin", pf.PF_Sin, 60],
  ["cos", pf.PF_Cos, 61],
  ["sqrt", pf.PF_Sqrt, 62],
  ["etos", pf.PF_etos, 65],
  ["cvar_set", PF_cl_cvar_set, 72],
  ["stof", pf.PF_stof, 81],
  ["min", pf.PF_min, 94],
  ["max", pf.PF_max, 95],
  ["bound", pf.PF_bound, 96],
  ["pow", pf.PF_pow, 97],
  ["checkextension", pf.PF_checkextension, 99],
  ["strlen", pf.PF_strlen, 114],
  ["strcat", pf.PF_strcat, 115],
  ["substring", pf.PF_substring, 116],
  ["stov", pf.PF_stov, 117],
  ["strzone", pf.PF_strzone, 118],
  ["strunzone", pf.PF_strunzone, 119],
  ["str2chr", pf.PF_str2chr, 222],
  ["chr2str", pf.PF_chr2str, 223],
  ["strconv", pf.PF_strconv, 224],
  ["mod", pf.PF_mod, 245],
  ["ftoi", pf.PF_ftoi, 0],
  ["itof", pf.PF_itof, 0],
  ["checkcommand", pf.PF_checkcommand, 294],
  ["iscachedpic", PF_cl_iscachedpic, 316],
  ["precache_pic", PF_cl_precache_pic, 317],
  ["drawgetimagesize", PF_cl_drawgetimagesize, 318],
  ["drawcharacter", PF_cl_drawcharacter, 320],
  ["drawrawstring", PF_cl_drawrawstring, 321],
  ["drawpic", PF_cl_drawpic, 322],
  ["drawfill", PF_cl_drawfill, 323],
  ["drawsetcliparea", PF_cl_drawsetcliparea, 324],
  ["drawresetcliparea", Draw_ResetClipping, 325],
  ["drawstring", PF_cl_drawstring, 326],
  ["stringwidth", PF_cl_stringwidth, 327],
  ["drawsubpic", PF_cl_drawsubpic, 328],
  ["getstati", PF_cl_getstati, 330],
  ["getstatf", PF_cl_getstatf, 331],
  ["getstats", PF_cl_getstats, 332],
  ["getplayerkeyvalue", PF_cl_getplayerkeyvalue, 348],
  ["getplayerkeyfloat", PF_cl_getplayerkeyfloat, 0],
  ["registercommand", PF_cl_registercommand, 352],
  ["vectorvectors", pf.PF_vectorvectors, 432],
  ["tokenize", pf.PF_Tokenize, 441],
  ["argv", pf.PF_ArgV, 442],
  ["argc", pf.PF_ArgC, 0],
  ["asin", pf.PF_asin, 471],
  ["acos", pf.PF_acos, 472],
  ["atan", pf.PF_atan, 473],
  ["atan2", pf.PF_atan2, 474],
  ["tan", pf.PF_tan, 475],
  ["tokenize_console", pf.PF_tokenize_console, 514],
  ["sprintf", pf.PF_sprintf, 627],
  // Quakespasm-Spiked's, offered by FTE_QC_CROSSPRODUCT
  ["crossproduct", pf.PF_crossproduct, 0],
];

let csqc_builtins: builtin_t[] | null = null;
const csqc_builtin_numbers = new Map<string, number>();

// built at the first load, not at import: the modules it names are in cycles
function CSQC_Builtins(): builtin_t[] {
  if (csqc_builtins !== null) return csqc_builtins;

  const table = new Array<builtin_t>(MAX_BUILTINS).fill(pf.PF_Fixme);
  let next = MAX_BUILTINS - 2;
  for (const [name, func, number] of csqc_rows) {
    const n = number !== 0 ? number : next--;
    table[n] = func;
    csqc_builtin_numbers.set(name, n);
  }
  csqc_builtins = table;
  return table;
}

/** PR_InitBuiltins for the client's VM, which is active */
function CSQC_InitBuiltins(): void {
  qcvm.pr_builtins = CSQC_Builtins();
  qcvm.pr_numbuiltins = MAX_BUILTINS;

  // "= #0": no statements, parms or locals, bound by name
  const functions = qcvm.pr_functions;
  for (let i = 1; i < functions.length; i++) {
    const f = functions[i];
    if (f.first_statement !== 0 || f.parm_start !== 0 || f.locals !== 0) {
      continue;
    }
    const number = csqc_builtin_numbers.get(PR_GetString(f.s_name));
    if (number !== undefined) f.first_statement = -number;
  }
}

// loading -- host.c CL_LoadCSProgs

/** The active VM's function number of name, or 0 */
function CSQC_Function(name: string): number {
  const f = ED_FindFunction(name);
  return f !== null ? qcvm.pr_functions.indexOf(f) : 0;
}

/** The offset of the active VM's float global name, or -1 */
function CSQC_FloatGlobal(name: string): number {
  const g = ED_FindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === ev_float ? g.ofs : -1;
}

function CSQC_SetGlobal(ofs: number, value: number): void {
  if (ofs >= 0) qcvm.pr_globals_float[ofs] = value;
}

/** True when a call into the program may be made now */
function CSQC_CanCall(): boolean {
  return qcvm === sv_qcvm && sv_qcvm.pr_depth === 0;
}

/**
 * Runs fnum in the client's VM, which is active. Anything thrown (a run
 * error's Host_Error included) unloads the program without running it again.
 */
function CSQC_Execute(fnum: number): void {
  try {
    PR_ExecuteProgram(fnum);
  } catch (e) {
    CL_ClearCSProgs();
    throw e;
  }
}

/**
 * host.c CL_LoadCSProgs, from CL_SignonReply. Deviation: a client with no
 * renderer (the headless host, agents) loads none.
 */
export function CL_LoadCSProgs(): void {
  CL_ShutdownCSProgs();

  // only try to use csqc if qc extensions are enabled
  if (
    pf.pr_checkextension.value === 0 || cl_nocsqc.value !== 0 ||
    cl_state.cl_renderer === null
  ) {
    return;
  }

  CL_LoadCSProgsFrom(COM_LoadFile);
}

/**
 * CL_LoadCSProgs's file choice and setup, reading files with read. Returns
 * whether a program was loaded.
 */
export function CL_LoadCSProgsFrom(
  read: (filename: string) => ArrayBuffer | null,
): boolean {
  CL_ShutdownCSProgs();
  if (CSQC_CanCall() === false) return false;

  PR_SwitchQCVM(cl_qcvm);
  try {
    // only a progs with CSQC_DrawHud is of use: else it is a (misnamed)
    // server progs, or a full csqc one, which isn't supported
    let usable = PR_LoadClientProgs(read("csprogs.dat"), "csprogs.dat") &&
      (CSQC_Function("CSQC_DrawHud") !== 0 ||
        CSQC_Function("CSQC_DrawScores") !== 0);
    if (usable === false) {
      usable = PR_LoadClientProgs(read("progs.dat"), "progs.dat") &&
        CSQC_Function("CSQC_DrawHud") !== 0;
    }
    if (usable === false || CSQC_Function("CSQC_DrawHud") === 0) {
      PR_ClearProgs(cl_qcvm);
      return false;
    }

    csqc.active = true;
    csqc.trusted = CL_StuffTextIsLocal();
    Draw_ClearCachePicQC();
    CSQC_InitBuiltins();
    PR_EnableAutocvars();
    // checkextension's DP_ENT_ALPHA and DP_ENT_SCALE (Quakespasm-Spiked
    // PF_checkextension reads cl.protocol on a client)
    qcvm.protocol = cl.protocol;

    csqc.drawhud = CSQC_Function("CSQC_DrawHud");
    csqc.drawscores = CSQC_Function("CSQC_DrawScores");
    csqc.shutdown = CSQC_Function("CSQC_Shutdown");
    csqc.cltime = CSQC_FloatGlobal("cltime");
    csqc.clframetime = CSQC_FloatGlobal("clframetime");
    csqc.intermission = CSQC_FloatGlobal("intermission");
    csqc.intermission_time = CSQC_FloatGlobal("intermission_time");
    csqc.player_localentnum = CSQC_FloatGlobal("player_localentnum");

    CSQC_SetWorld();

    const init = CSQC_Function("CSQC_Init");
    if (init !== 0) {
      G_FLOAT_SET(OFS_PARM0, 0);
      G_INT_SET(OFS_PARM1, PR_AppendString("Icaro"));
      G_FLOAT_SET(OFS_PARM2, VERSION); // Icaro has no engine version number
      CSQC_Execute(init);
    }
    return true;
  } finally {
    PR_SwitchQCVM(null);
  }
}

/** The globals and worldspawn fields set once, before CSQC_Init */
function CSQC_SetWorld(): void {
  const worldmodel = cl.worldmodel;
  const modelname = worldmodel !== null ? worldmodel.name : "";
  const g = PR_GlobalStruct();

  CSQC_SetGlobal(CSQC_FloatGlobal("maxclients"), cl.maxclients);
  g.time = cl.time;
  g.mapname = PR_AppendString(
    modelname.replace(/^maps\//, "").replace(/\.bsp$/, ""),
  );
  g.total_monsters = cl.stats[STAT_TOTALMONSTERS];
  g.total_secrets = cl.stats[STAT_TOTALSECRETS];
  g.deathmatch = cl.gametype;
  g.coop = cl.gametype === GAME_COOP && cl.maxclients !== 1 ? 1 : 0;
  // a guess, but important for scoreboards
  CSQC_SetGlobal(CSQC_FloatGlobal("player_localnum"), cl.viewentity - 1);

  const world = EDICT_NUM(0);
  world.v.solid = SOLID_BSP;
  world.v.modelindex = 1;
  world.v.model = PR_AppendString(modelname);
  if (worldmodel !== null) {
    world.v.mins.set(worldmodel.mins);
    world.v.maxs.set(worldmodel.maxs);
  }
  world.v.message = PR_AppendString(cl.levelname);
}

// unloading

/**
 * Runs CSQC_Shutdown if a call may be made, and unloads the program. Safe with
 * none loaded. Called from CL_ClearState and Host_ClearMemory as Ironwail
 * does, and (deviation) from CL_Disconnect before the server's cvar changes
 * are undone, so that a cvar_set there is undone too.
 */
export function CL_ShutdownCSProgs(): void {
  const shutdown = csqc.shutdown;
  csqc.shutdown = 0; // never twice, whatever it does

  try {
    if (shutdown !== 0 && cl_qcvm.progs !== null && CSQC_CanCall()) {
      PR_SwitchQCVM(cl_qcvm);
      try {
        CSQC_Execute(shutdown);
      } finally {
        PR_SwitchQCVM(null);
      }
    }
  } finally {
    CL_ClearCSProgs();
  }
}

/**
 * Unloads without running any of the program: after an error in it, or once
 * Host_Error has cleared its VM.
 */
export function CL_ClearCSProgs(): void {
  if (csqc.active === false) return;
  csqc.active = false;

  if (cl_qcvm.progs !== null) PR_ClearProgs(cl_qcvm);
  for (const name of csqc.commands) Cmd_RemoveCommand(name);
  csqc.commands.length = 0;
  csqc.cmdline = "";
  csqc.trusted = false;
  csqc.drawhud = csqc.drawscores = csqc.shutdown = 0;
  Draw_ResetClipping();
  Draw_ClearCachePicQC();
}

// the calls -- sbar.c Sbar_Draw and Sbar_IntermissionOverlay

/** Whether a client program with CSQC_DrawHud is loaded: the HUD is its own */
export function CL_HasCSQCHud(): boolean {
  return csqc.drawhud !== 0 && cl_qcvm.progs !== null;
}

/** Whether CSQC_DrawHud can run now */
export function CL_CanDrawCSQCHud(): boolean {
  return CL_HasCSQCHud() && CSQC_CanCall();
}

/** Whether CSQC_DrawScores is there and can run now */
export function CL_CanDrawCSQCScores(): boolean {
  return csqc.drawscores !== 0 && cl_qcvm.progs !== null && CSQC_CanCall();
}

/** The globals set before each draw call; the client's VM is active */
function CSQC_SetFrame(): void {
  CSQC_SetGlobal(csqc.cltime, host_timing.realtime);
  CSQC_SetGlobal(csqc.clframetime, host_timing.host_frametime);
  CSQC_SetGlobal(csqc.player_localentnum, cl.viewentity);
  const g = PR_GlobalStruct();
  g.time = cl.time;
  g.frametime = host_timing.host_frametime;
  CSQC_SortFrags();
}

/** (virtsize, showscores), written again for each call */
function CSQC_SetDrawParms(showscores: boolean): void {
  const size = G_VECTOR(OFS_PARM0);
  size[0] = Draw_GetVirtualWidth();
  size[1] = Draw_GetVirtualHeight();
  size[2] = 0;
  G_FLOAT_SET(OFS_PARM1, showscores ? 1 : 0);
}

/**
 * CSQC_DrawHud, then CSQC_DrawScores unless a menu is open, on the current
 * canvas. Check CL_CanDrawCSQCHud first. Returns whether the program has
 * CSQC_DrawScores; without it the engine draws its own scores.
 */
export function CL_DrawCSQCHud(
  showscores: boolean,
  menuOpen: boolean,
): boolean {
  const drawscores = csqc.drawscores;

  PR_SwitchQCVM(cl_qcvm);
  try {
    CSQC_SetFrame();
    CSQC_SetDrawParms(showscores);
    CSQC_Execute(csqc.drawhud);
    if (drawscores !== 0 && menuOpen === false) {
      CSQC_SetDrawParms(showscores);
      CSQC_Execute(drawscores);
    }
  } finally {
    PR_SwitchQCVM(null);
    Draw_ResetClipping(); // a clip area ends with the program's drawing
  }
  return drawscores !== 0;
}

/** CSQC_DrawScores at intermission. Check CL_CanDrawCSQCScores first */
export function CL_DrawCSQCIntermission(showscores: boolean): void {
  PR_SwitchQCVM(cl_qcvm);
  try {
    CSQC_SetFrame();
    CSQC_SetGlobal(csqc.intermission, cl.intermission);
    CSQC_SetGlobal(csqc.intermission_time, cl.completed_time);
    CSQC_SetDrawParms(showscores);
    CSQC_Execute(csqc.drawscores);
  } finally {
    PR_SwitchQCVM(null);
    Draw_ResetClipping();
  }
}
