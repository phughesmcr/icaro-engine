/**
 * CSQC, the HUD set: Ironwail (3fa96fe) host.c CL_LoadCSProgs, pr_cmds.c's
 * client builtins and their rows of the builtin table, and the CSQC calls of
 * sbar.c Sbar_Draw and Sbar_IntermissionOverlay. The design, with the trust
 * rules for a server that isn't the player's own, is
 * docs/design/csqc-design-2026-12.md.
 *
 * Every call into the program switches to the client's VM and back
 * (prSwitchQCVM), and none is made unless the server's VM is active and idle:
 * the console redraws the screen while a program or the server runs.
 *
 * Origin: Ironwail Quake/host.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/sbar.c
 *
 * @module
 */

import {
  cbufAddText,
  cbufAddUntrustedQCText,
  cmdAddCommand,
  cmdAliasExists,
  cmdArgv,
  cmdFindCommand,
  cmdRemoveCommand,
} from "../console/cmd.ts";
import { conDPrintf, conPrintf } from "../common/con_print.ts";
import { cvarSet, cvarSetFromServer } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { cvarState } from "../console/cvar_state.ts";
import {
  MAX_SCOREBOARD,
  SOLID_BSP,
  STAT_TOTALMONSTERS,
} from "../common/engine_defs.ts";
import { STAT_TOTALSECRETS, VERSION } from "../common/engine_defs.ts";
import {
  drawCachePicQC,
  drawCharacterEx,
  drawClearCachePicQC,
  drawFillEx,
  drawGetStringWidth,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawMarkupStringEx,
  drawRawStringEx,
  drawResetClipping,
  drawSetClipRect,
  drawSubPicScaled,
  type GLPic,
  PICFLAG_AUTO,
  PICFLAG_BLOCK,
  PICFLAG_NOLOAD,
} from "../draw/gl_draw.ts";
import { hostTiming } from "../host/host_state.ts";
import { comLoadFile } from "../pak/pak.ts";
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
  edFindFunction,
  edFindGlobal,
  prEnableAutocvars,
  prLoadClientProgs,
} from "../progs/pr_edict.ts";
import { prExecuteProgram } from "../progs/pr_exec.ts";
import {
  prAppendString,
  prEdictNum,
  prGetString,
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "../progs/progs.ts";
import {
  type Builtin,
  clQcvm,
  prClearProgs,
  prGlobalStruct,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../progs/progs_state.ts";
import { GAME_COOP } from "../common/protocol_defs.ts";
import { qAtof } from "../common/parse.ts";
import { d8to24table } from "../../platform/vid_state.ts";
import { cl } from "./client.ts";
import { clStuffTextIsLocal } from "./cl_parse.ts";
import { clState } from "./cl_state.ts";
import { MAX_BUILTINS } from "../progs/pr_builtins.ts";

/** host.c: blocks the loading of any csqc modules */
export const cl_nocsqc = new Cvar("cl_nocsqc", "0");

// Ironwail's MAX_BUILTINS: every slot is filled, PF_Fixme where nothing is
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
function csqcSortFrags(): void {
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
function csqcIsTrusted(): boolean {
  return csqc.trusted === true && clStuffTextIsLocal() === true;
}

// builtins -- Ironwail pr_cmds.c

/**
 * break #6. Deviation: prints; Ironwail's crashes on purpose
 * @see Ironwail Quake/pr_cmds.c PF_break
 */
function pfClBreak(): void {
  conPrintf("break statement\n");
}

/**
 * localcmd #46. A server that isn't the player's own gets whole lines only,
 * run as its stuffed text is, with "cmd" allowed.
 * @see Ironwail Quake/pr_cmds.c PF_localcmd
 */
function pfClLocalcmd(): void {
  const str = prGlobalString(OFS_PARM0);
  if (csqcIsTrusted()) {
    cbufAddText(str);
    return;
  }

  const text = csqc.cmdline + str;
  const end = text.lastIndexOf("\n") + 1;
  if (end > 0) cbufAddUntrustedQCText(text.substring(0, end));
  csqc.cmdline = text.substring(end);
  if (csqc.cmdline.length > MAX_CSQC_CMD_LINE) {
    conDPrintf("CSQC: localcmd line too long\n");
    csqc.cmdline = "";
  }
}

/**
 * cvar_set #72, as a stuffed command for a server that isn't ours
 * @see Ironwail Quake/pr_cmds.c PF_cvar_set
 */
function pfClCvarSet(): void {
  const name = prGlobalString(OFS_PARM0);
  const value = prGlobalString(OFS_PARM1);
  if (csqcIsTrusted()) {
    cvarSet(name, value);
  } else {
    cvarSetFromServer(name, value);
  }
}

/** A registered command: this set has no CSQC_ConsoleCommand to take it */
function csqcCommand(): void {
  conPrintf('gamecode not running, cannot "%s"\n', cmdArgv(0));
}

/** Whether a command, alias or cvar has name, in any case */
function csqcNameTaken(name: string): boolean {
  if (cmdFindCommand(name) !== null || cmdAliasExists(name)) return true;

  const lower = name.toLowerCase();
  for (const v of cvarState.cvarVars.values()) {
    if (v.name.toLowerCase() === lower) return true;
  }
  return false;
}

/**
 * registercommand #352. Deviation: refuses an existing name in any case (a
 * command runs in any case, so "Bind" would take bind's place), is capped,
 * and the command is removed with the program.
 * @see Ironwail Quake/pr_cmds.c PF_cl_registercommand
 */
function pfClRegistercommand(): void {
  const name = prGlobalString(OFS_PARM0);
  if (
    name === "" || /[\s";]/.test(name) ||
    csqc.commands.length >= MAX_CSQC_COMMANDS || csqcNameTaken(name)
  ) {
    conDPrintf("CSQC: can't register command %s\n", name);
    return;
  }

  cmdAddCommand(name, csqcCommand);
  csqc.commands.push(name);
}

/**
 * drawcharacter #320 (pos, char, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawcharacter
 */
function pfClDrawcharacter(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  drawCharacterEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    prGlobalFloat(OFS_PARM1) & 0xff,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawrawstring #321 (pos, text, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawrawstring
 */
function pfClDrawrawstring(): void {
  const text = prGlobalString(OFS_PARM1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  drawRawStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawstring #326: drawrawstring with the \1 and \2 colour prefix
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawstring
 */
function pfClDrawstring(): void {
  const text = prGlobalString(OFS_PARM1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  drawMarkupStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * stringwidth #327 (text, usecolours, fontsize='8 8')
 * @see Ironwail Quake/pr_cmds.c PF_cl_stringwidth
 */
function pfClStringwidth(): void {
  const charWidth = qcvm.prArgc > 2 ? prGlobalVector(OFS_PARM2)[0] : 8;
  prSetGlobalFloat(
    OFS_RETURN,
    drawGetStringWidth(
      prGlobalString(OFS_PARM0),
      prGlobalFloat(OFS_PARM1) !== 0,
      charWidth,
    ),
  );
}

function csqcPic(parm: number): GLPic | null {
  return drawCachePicQC(prGlobalString(parm), PICFLAG_AUTO);
}

/**
 * drawpic #322 (pos, pic, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawpic
 */
function pfClDrawpic(): void {
  const pic = csqcPic(OFS_PARM1);
  if (pic === null) return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  drawSubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    0,
    0,
    1,
    1,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawsubpic #328 (pos, size, pic, srcpos, srcsize, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawsubpic
 */
function pfClDrawsubpic(): void {
  const pic = csqcPic(OFS_PARM2);
  if (pic === null) return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM1);
  const srcpos = prGlobalVector(OFS_PARM3);
  const srcsize = prGlobalVector(OFS_PARM4);
  drawSubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    srcpos[0],
    srcpos[1],
    srcsize[0],
    srcsize[1],
    prGlobalVector(OFS_PARM5),
    prGlobalFloat(OFS_PARM6),
  );
}

/**
 * drawfill #323 (pos, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawfill
 */
function pfClDrawfill(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM1);
  drawFillEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    prGlobalVector(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
}

/**
 * drawsetcliparea #324 (x, y, width, height)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawsetclip
 */
function pfClDrawsetcliparea(): void {
  drawSetClipRect(
    prGlobalFloat(OFS_PARM0),
    prGlobalFloat(OFS_PARM1),
    prGlobalFloat(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
}

/**
 * iscachedpic #316
 * @see Ironwail Quake/pr_cmds.c PF_cl_iscachedpic
 */
function pfClIscachedpic(): void {
  const pic = drawCachePicQC(prGlobalString(OFS_PARM0), PICFLAG_NOLOAD);
  prSetGlobalFloat(OFS_RETURN, pic !== null ? 1 : 0);
}

/**
 * precache_pic #317 (name, flags): the name, or null if it can't block
 * @see Ironwail Quake/pr_cmds.c PF_cl_precachepic
 */
function pfClPrecachePic(): void {
  const flags = qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) >>> 0 : 0;
  const name = prGlobalInt(OFS_PARM0);
  const pic = drawCachePicQC(prGlobalString(OFS_PARM0), flags);
  prSetGlobalInt(
    OFS_RETURN,
    pic === null && (flags & PICFLAG_BLOCK) !== 0 ? 0 : name,
  );
}

/**
 * drawgetimagesize #318
 * @see Ironwail Quake/pr_cmds.c PF_cl_getimagesize
 */
function pfClDrawgetimagesize(): void {
  const pic = csqcPic(OFS_PARM0);
  const ret = prGlobalVector(OFS_RETURN);
  ret[0] = pic !== null ? pic.width : 0;
  ret[1] = pic !== null ? pic.height : 0;
  ret[2] = 0;
}

/** A stat number from a float parm, or -1 out of range */
function csqcStatNum(): number {
  const n = Math.trunc(prGlobalFloat(OFS_PARM0));
  return n >= 0 && n < cl.stats.length ? n : -1;
}

/**
 * getstati #330: the stat's integer, as the bits of the return
 * @see Ironwail Quake/pr_cmds.c PF_cl_getstat_int
 */
function pfClGetstati(): void {
  const n = csqcStatNum();
  prSetGlobalInt(OFS_RETURN, n < 0 ? 0 : cl.stats[n]);
}

/**
 * getstatf #331 (stnum, firstbit, bitcount)
 * @see Ironwail Quake/pr_cmds.c PF_cl_getstat_float
 */
function pfClGetstatf(): void {
  const n = csqcStatNum();
  if (n < 0) {
    prSetGlobalFloat(OFS_RETURN, 0);
  } else if (qcvm.prArgc > 1) {
    const first = prGlobalFloat(OFS_PARM1) | 0;
    const count = qcvm.prArgc > 2 ? prGlobalFloat(OFS_PARM2) | 0 : 1;
    const mask = count >= 32 ? -1 : (1 << count) - 1;
    prSetGlobalFloat(OFS_RETURN, (cl.stats[n] >> first) & mask);
  } else {
    prSetGlobalFloat(OFS_RETURN, cl.statsf[n]);
  }
}

/**
 * getstats #332
 * @see Ironwail Quake/pr_cmds.c PF_cl_getstat_string
 */
function pfClGetstats(): void {
  const n = csqcStatNum();
  const s = n < 0 ? "" : cl.statss[n];
  prSetGlobalInt(OFS_RETURN, s === "" ? 0 : prSetTempString(s));
}

/** C's "%g" for the values here */
function csqcFormatG(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** "r g b" in 0..1 of a palette colour */
function csqcPaletteRGB(index: number): string {
  const c = d8to24table[index];
  return csqcFormatG((c & 0xff) / 255) + " " +
    csqcFormatG(((c >> 8) & 0xff) / 255) +
    " " + csqcFormatG(((c >> 16) & 0xff) / 255);
}

/** pr_cmds.c PF_cl_playerkey_internal */
function csqcPlayerKey(player: number, key: string): string | null {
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
      return csqcFormatG(s.entertime);
    case "topcolor_rgb":
      return csqcPaletteRGB((s.colors & 0xf0) + 8);
    case "bottomcolor_rgb":
      return csqcPaletteRGB(((s.colors & 0x0f) << 4) + 8);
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

/**
 * getplayerkeyvalue #348
 * @see Ironwail Quake/pr_cmds.c PF_cl_playerkey_s
 */
function pfClGetplayerkeyvalue(): void {
  const s = csqcPlayerKey(
    Math.trunc(prGlobalFloat(OFS_PARM0)),
    prGlobalString(OFS_PARM1),
  );
  prSetGlobalInt(OFS_RETURN, s === null ? 0 : prSetTempString(s));
}

/**
 * getplayerkeyfloat
 * @see Ironwail Quake/pr_cmds.c PF_cl_playerkey_f
 */
function pfClGetplayerkeyfloat(): void {
  const s = csqcPlayerKey(
    Math.trunc(prGlobalFloat(OFS_PARM0)),
    prGlobalString(OFS_PARM1),
  );
  prSetGlobalFloat(OFS_RETURN, s === null ? 0 : qAtof(s));
}

/**
 * The client's rows of Ironwail's builtin table: its PF_BOTH and PF_CSQC
 * ones. A number of 0 counts down from MAX_BUILTINS - 2, in this order, and
 * is reached by name ("= #0"). Every other number is pfFixme.
 */
const csqcRows: [string, Builtin, number][] = [
  ["break", pfClBreak, 6],
  ["random", pf.pfRandom, 7],
  ["normalize", pf.pfNormalize, 9],
  ["vlen", pf.pfVlen, 12],
  ["vectoyaw", pf.pfVectoyaw, 13],
  ["dprint", pf.pfDprint, 25],
  ["ftos", pf.pfFtos, 26],
  ["vtos", pf.pfVtos, 27],
  ["traceon", pf.pfTraceon, 29],
  ["traceoff", pf.pfTraceoff, 30],
  ["rint", pf.pfRint, 36],
  ["floor", pf.pfFloor, 37],
  ["ceil", pf.pfCeil, 38],
  ["fabs", pf.pfFabs, 43],
  ["cvar", pf.pfCvar, 45],
  ["localcmd", pfClLocalcmd, 46],
  ["vectoangles", pf.pfVectoangles, 51],
  ["sin", pf.pfSin, 60],
  ["cos", pf.pfCos, 61],
  ["sqrt", pf.pfSqrt, 62],
  ["etos", pf.pfEtos, 65],
  ["cvar_set", pfClCvarSet, 72],
  ["stof", pf.pfStof, 81],
  ["min", pf.pfMin, 94],
  ["max", pf.pfMax, 95],
  ["bound", pf.pfBound, 96],
  ["pow", pf.pfPow, 97],
  ["checkextension", pf.pfCheckextension, 99],
  ["strlen", pf.pfStrlen, 114],
  ["strcat", pf.pfStrcat, 115],
  ["substring", pf.pfSubstring, 116],
  ["stov", pf.pfStov, 117],
  ["strzone", pf.pfStrzone, 118],
  ["strunzone", pf.pfStrunzone, 119],
  ["str2chr", pf.pfStr2chr, 222],
  ["chr2str", pf.pfChr2str, 223],
  ["strconv", pf.pfStrconv, 224],
  ["mod", pf.pfMod, 245],
  ["ftoi", pf.pfFtoi, 0],
  ["itof", pf.pfItof, 0],
  ["checkcommand", pf.pfCheckcommand, 294],
  ["iscachedpic", pfClIscachedpic, 316],
  ["precache_pic", pfClPrecachePic, 317],
  ["drawgetimagesize", pfClDrawgetimagesize, 318],
  ["drawcharacter", pfClDrawcharacter, 320],
  ["drawrawstring", pfClDrawrawstring, 321],
  ["drawpic", pfClDrawpic, 322],
  ["drawfill", pfClDrawfill, 323],
  ["drawsetcliparea", pfClDrawsetcliparea, 324],
  ["drawresetcliparea", drawResetClipping, 325],
  ["drawstring", pfClDrawstring, 326],
  ["stringwidth", pfClStringwidth, 327],
  ["drawsubpic", pfClDrawsubpic, 328],
  ["getstati", pfClGetstati, 330],
  ["getstatf", pfClGetstatf, 331],
  ["getstats", pfClGetstats, 332],
  ["getplayerkeyvalue", pfClGetplayerkeyvalue, 348],
  ["getplayerkeyfloat", pfClGetplayerkeyfloat, 0],
  ["registercommand", pfClRegistercommand, 352],
  ["vectorvectors", pf.pfVectorvectors, 432],
  ["tokenize", pf.pfTokenize, 441],
  ["argv", pf.pfArgV, 442],
  ["argc", pf.pfArgC, 0],
  ["asin", pf.pfAsin, 471],
  ["acos", pf.pfAcos, 472],
  ["atan", pf.pfAtan, 473],
  ["atan2", pf.pfAtan2, 474],
  ["tan", pf.pfTan, 475],
  ["tokenize_console", pf.pfTokenizeConsole, 514],
  ["sprintf", pf.pfSprintf, 627],
  // Quakespasm-Spiked's, offered by FTE_QC_CROSSPRODUCT
  ["crossproduct", pf.pfCrossproduct, 0],
];

let csqcBuiltinTable: Builtin[] | null = null;
const csqcBuiltinNumbers = new Map<string, number>();

// built at the first load, not at import: the modules it names are in cycles
function csqcBuiltins(): Builtin[] {
  if (csqcBuiltinTable !== null) return csqcBuiltinTable;

  const table = new Array<Builtin>(MAX_BUILTINS).fill(pf.pfFixme);
  let next = MAX_BUILTINS - 2;
  for (const [name, func, number] of csqcRows) {
    const n = number !== 0 ? number : next--;
    table[n] = func;
    csqcBuiltinNumbers.set(name, n);
  }
  csqcBuiltinTable = table;
  return table;
}

/** prInitBuiltins for the client's VM, which is active */
function csqcInitBuiltins(): void {
  qcvm.prBuiltins = csqcBuiltins();
  qcvm.prNumbuiltins = MAX_BUILTINS;

  // "= #0": no statements, parms or locals, bound by name
  const functions = qcvm.prFunctions;
  for (let i = 1; i < functions.length; i++) {
    const f = functions[i];
    if (f.firstStatement !== 0 || f.parmStart !== 0 || f.locals !== 0) {
      continue;
    }
    const number = csqcBuiltinNumbers.get(prGetString(f.sName));
    if (number !== undefined) f.firstStatement = -number;
  }
}

// loading -- host.c CL_LoadCSProgs

/** The active VM's function number of name, or 0 */
function csqcFunction(name: string): number {
  const f = edFindFunction(name);
  return f !== null ? qcvm.prFunctions.indexOf(f) : 0;
}

/** The offset of the active VM's float global name, or -1 */
function csqcFloatGlobal(name: string): number {
  const g = edFindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === ev_float ? g.ofs : -1;
}

function csqcSetGlobal(ofs: number, value: number): void {
  if (ofs >= 0) qcvm.prGlobalsFloat[ofs] = value;
}

/** True when a call into the program may be made now */
function csqcCanCall(): boolean {
  return qcvm === svQcvm && svQcvm.prDepth === 0;
}

/**
 * Runs fnum in the client's VM, which is active. Anything thrown (a run
 * error's hostError included) unloads the program without running it again.
 */
function csqcExecute(fnum: number): void {
  try {
    prExecuteProgram(fnum);
  } catch (e) {
    clClearCSProgs();
    throw e;
  }
}

/**
 * host.c CL_LoadCSProgs, from CL_SignonReply. Deviation: a client with no
 * renderer (the headless host, agents) loads none.
 * @see Ironwail Quake/host.c CL_LoadCSProgs
 */
export function clLoadCSProgs(): void {
  clShutdownCSProgs();

  // only try to use csqc if qc extensions are enabled
  if (
    pf.pr_checkextension.value === 0 || cl_nocsqc.value !== 0 ||
    clState.clRenderer === null
  ) {
    return;
  }

  clLoadCSProgsFrom(comLoadFile);
}

/**
 * clLoadCSProgs's file choice and setup, reading files with read. Returns
 * whether a program was loaded.
 */
export function clLoadCSProgsFrom(
  read: (filename: string) => ArrayBuffer | null,
): boolean {
  clShutdownCSProgs();
  if (csqcCanCall() === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    // only a progs with CSQC_DrawHud is of use: else it is a (misnamed)
    // server progs, or a full csqc one, which isn't supported
    let usable = prLoadClientProgs(read("csprogs.dat"), "csprogs.dat") &&
      (csqcFunction("CSQC_DrawHud") !== 0 ||
        csqcFunction("CSQC_DrawScores") !== 0);
    if (usable === false) {
      usable = prLoadClientProgs(read("progs.dat"), "progs.dat") &&
        csqcFunction("CSQC_DrawHud") !== 0;
    }
    if (usable === false || csqcFunction("CSQC_DrawHud") === 0) {
      prClearProgs(clQcvm);
      return false;
    }

    csqc.active = true;
    csqc.trusted = clStuffTextIsLocal();
    drawClearCachePicQC();
    csqcInitBuiltins();
    prEnableAutocvars();
    // checkextension's DP_ENT_ALPHA and DP_ENT_SCALE (Quakespasm-Spiked
    // pfCheckextension reads cl.protocol on a client)
    qcvm.protocol = cl.protocol;

    csqc.drawhud = csqcFunction("CSQC_DrawHud");
    csqc.drawscores = csqcFunction("CSQC_DrawScores");
    csqc.shutdown = csqcFunction("CSQC_Shutdown");
    csqc.cltime = csqcFloatGlobal("cltime");
    csqc.clframetime = csqcFloatGlobal("clframetime");
    csqc.intermission = csqcFloatGlobal("intermission");
    csqc.intermission_time = csqcFloatGlobal("intermission_time");
    csqc.player_localentnum = csqcFloatGlobal("player_localentnum");

    csqcSetWorld();

    const init = csqcFunction("CSQC_Init");
    if (init !== 0) {
      prSetGlobalFloat(OFS_PARM0, 0);
      prSetGlobalInt(OFS_PARM1, prAppendString("Icaro"));
      prSetGlobalFloat(OFS_PARM2, VERSION); // Icaro has no engine version number
      csqcExecute(init);
    }
    return true;
  } finally {
    prSwitchQCVM(null);
  }
}

/** The globals and worldspawn fields set once, before CSQC_Init */
function csqcSetWorld(): void {
  const worldmodel = cl.worldmodel;
  const modelname = worldmodel !== null ? worldmodel.name : "";
  const g = prGlobalStruct();

  csqcSetGlobal(csqcFloatGlobal("maxclients"), cl.maxclients);
  g.time = cl.time;
  g.mapname = prAppendString(
    modelname.replace(/^maps\//, "").replace(/\.bsp$/, ""),
  );
  g.total_monsters = cl.stats[STAT_TOTALMONSTERS];
  g.total_secrets = cl.stats[STAT_TOTALSECRETS];
  g.deathmatch = cl.gametype;
  g.coop = cl.gametype === GAME_COOP && cl.maxclients !== 1 ? 1 : 0;
  // a guess, but important for scoreboards
  csqcSetGlobal(csqcFloatGlobal("player_localnum"), cl.viewentity - 1);

  const world = prEdictNum(0);
  world.v.solid = SOLID_BSP;
  world.v.modelindex = 1;
  world.v.model = prAppendString(modelname);
  if (worldmodel !== null) {
    world.v.mins.set(worldmodel.mins);
    world.v.maxs.set(worldmodel.maxs);
  }
  world.v.message = prAppendString(cl.levelname);
}

// unloading

/**
 * Runs CSQC_Shutdown if a call may be made, and unloads the program. Safe with
 * none loaded. Called from CL_ClearState and Host_ClearMemory as Ironwail
 * does, and (deviation) from clDisconnect before the server's cvar changes
 * are undone, so that a cvar_set there is undone too.
 */
export function clShutdownCSProgs(): void {
  const shutdown = csqc.shutdown;
  csqc.shutdown = 0; // never twice, whatever it does

  try {
    if (shutdown !== 0 && clQcvm.progs !== null && csqcCanCall()) {
      prSwitchQCVM(clQcvm);
      try {
        csqcExecute(shutdown);
      } finally {
        prSwitchQCVM(null);
      }
    }
  } finally {
    clClearCSProgs();
  }
}

/**
 * Unloads without running any of the program: after an error in it, or once
 * hostError has cleared its VM.
 */
export function clClearCSProgs(): void {
  if (csqc.active === false) return;
  csqc.active = false;

  if (clQcvm.progs !== null) prClearProgs(clQcvm);
  for (const name of csqc.commands) cmdRemoveCommand(name);
  csqc.commands.length = 0;
  csqc.cmdline = "";
  csqc.trusted = false;
  csqc.drawhud = csqc.drawscores = csqc.shutdown = 0;
  drawResetClipping();
  drawClearCachePicQC();
}

// the calls -- sbar.c Sbar_Draw and Sbar_IntermissionOverlay

/** Whether a client program with CSQC_DrawHud is loaded: the HUD is its own */
export function clHasCSQCHud(): boolean {
  return csqc.drawhud !== 0 && clQcvm.progs !== null;
}

/** Whether CSQC_DrawHud can run now */
export function clCanDrawCSQCHud(): boolean {
  return clHasCSQCHud() && csqcCanCall();
}

/** Whether CSQC_DrawScores is there and can run now */
export function clCanDrawCSQCScores(): boolean {
  return csqc.drawscores !== 0 && clQcvm.progs !== null && csqcCanCall();
}

/** The globals set before each draw call; the client's VM is active */
function csqcSetFrame(): void {
  csqcSetGlobal(csqc.cltime, hostTiming.realtime);
  csqcSetGlobal(csqc.clframetime, hostTiming.hostFrametime);
  csqcSetGlobal(csqc.player_localentnum, cl.viewentity);
  const g = prGlobalStruct();
  g.time = cl.time;
  g.frametime = hostTiming.hostFrametime;
  csqcSortFrags();
}

/** (virtsize, showscores), written again for each call */
function csqcSetDrawParms(showscores: boolean): void {
  const size = prGlobalVector(OFS_PARM0);
  size[0] = drawGetVirtualWidth();
  size[1] = drawGetVirtualHeight();
  size[2] = 0;
  prSetGlobalFloat(OFS_PARM1, showscores ? 1 : 0);
}

/**
 * CSQC_DrawHud, then CSQC_DrawScores unless a menu is open, on the current
 * canvas. Check clCanDrawCSQCHud first. Returns whether the program has
 * CSQC_DrawScores; without it the engine draws its own scores.
 */
export function clDrawCSQCHud(
  showscores: boolean,
  menuOpen: boolean,
): boolean {
  const drawscores = csqc.drawscores;

  prSwitchQCVM(clQcvm);
  try {
    csqcSetFrame();
    csqcSetDrawParms(showscores);
    csqcExecute(csqc.drawhud);
    if (drawscores !== 0 && menuOpen === false) {
      csqcSetDrawParms(showscores);
      csqcExecute(drawscores);
    }
  } finally {
    prSwitchQCVM(null);
    drawResetClipping(); // a clip area ends with the program's drawing
  }
  return drawscores !== 0;
}

/** CSQC_DrawScores at intermission. Check clCanDrawCSQCScores first */
export function clDrawCSQCIntermission(showscores: boolean): void {
  prSwitchQCVM(clQcvm);
  try {
    csqcSetFrame();
    csqcSetGlobal(csqc.intermission, cl.intermission);
    csqcSetGlobal(csqc.intermission_time, cl.completedTime);
    csqcSetDrawParms(showscores);
    csqcExecute(csqc.drawscores);
  } finally {
    prSwitchQCVM(null);
    drawResetClipping();
  }
}
