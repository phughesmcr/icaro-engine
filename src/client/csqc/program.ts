/**
 * CSQC, the HUD set: Ironwail (3fa96fe) host.c CL_LoadCSProgs, pr_cmds.c's
 * client builtins and their rows of the builtin table, and the CSQC calls of
 * sbar.c Sbar_Draw and Sbar_IntermissionOverlay.
 *
 * Every call into the program switches to the client's VM and back
 * (prSwitchQCVM), and none is made unless the server's VM is active and idle:
 * the console redraws the screen while a program or the server runs.
 *
 * Origin: Ironwail Quake/host.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/sbar.c; Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/cl_parse.c; Quakespasm-Spiked Quake/keys.c; Quakespasm-Spiked Quake/cmd.c; Quakespasm-Spiked Quake/view.c
 *
 * @module
 */

import {
  cbufAddText,
  cbufAddUntrustedQCText,
  cmdAddCommand,
  cmdAliasExists,
  cmdFindCommand,
  cmdRemoveCommand,
  cmdSetQcConsoleHook,
} from "../../console/cmd.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import {
  cvarSet,
  cvarSetFromServer,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cvarState } from "../../console/cvar_state.ts";
import {
  MAX_SCOREBOARD,
  SOLID_BSP,
  STAT_TOTALMONSTERS,
} from "../../sim/limits.ts";
import { STAT_TOTALSECRETS, VERSION } from "../../sim/limits.ts";
import {
  PICFLAG_AUTO,
  PICFLAG_BLOCK,
  PICFLAG_NOLOAD,
} from "../../platform/ports/draw_flags.ts";
import type { GLPic } from "../../platform/ports/draw2d_port.ts";
import { ca_connected, SIGNONS } from "../../host/client_port.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { localServer } from "../../host/local_server.ts";
import { keyState } from "../../console/keys/key_state.ts";
import {
  KEY_BINDMAPS,
  KEY_COUNT,
  keybindings,
  keyLayers,
} from "../../console/keys/tables.ts";
import {
  keyKeynumToString,
  keyStringToKeynum,
} from "../../console/keys/tables.ts";
import { keyNativeToQC, keyQCToNative } from "../../console/keys/qc.ts";
import {
  comKeepModels,
  comLoadCsprogs,
  comLoadFile,
} from "../../fs/game_files.ts";
import * as pf from "../../vm/builtins/core.ts";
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
  OFS_PARM7,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  edFindFunction,
  edFindGlobal,
  prAllocClientEdicts,
  prEnableAutocvars,
  prLoadClientProgs,
} from "../../vm/edict.ts";
import { prExecuteProgram } from "../../vm/exec.ts";
import { pfAbort, pfFork, pfSleep, prThreadsRun } from "../../vm/thread.ts";
import {
  pfMemalloc,
  pfMemcpy,
  pfMemfill8,
  pfMemfree,
  pfMemgetval,
  pfMemptradd,
  pfMemsetval,
} from "../../vm/builtins/memalloc.ts";
import {
  type Builtin,
  clQcvm,
  prAppendString,
  prClearProgs,
  prEdictNum,
  prGetString,
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prGlobalStruct,
  prGlobalVector,
  prHostError,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
  prSwitchQCVM,
  qcvm,
  STRINGTEMP_LENGTH,
  svQcvm,
} from "../../vm/progs.ts";
import {
  GAME_COOP,
  GAME_DEATHMATCH,
} from "../../net/protocol/protocol_defs.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import { ComParser, qAtof } from "../../util/tokenize.ts";
import { d8to24table } from "../../platform/vid_state.ts";
import {
  CSIE_KEYDOWN,
  CSIE_KEYUP,
  CSIE_MOUSEABS,
} from "../../platform/key_codes.ts";
import type { Entity } from "../../sim/entity_types.ts";
import { comBlockChecksum } from "../../util/mdfour.ts";
import { msgWriteByte, msgWriteString } from "../../net/msg_write.ts";
import {
  clc_stringcmd,
  PROTOCOL_ICARO,
} from "../../net/protocol/protocol_defs.ts";
import {
  csqcAddEntities,
  csqcEntRows,
  csqcEntsClear,
  csqcEntsInit,
} from "./entities.ts";
import {
  csqcAreaClear,
  csqcAreaLoad,
  csqcAreaSet,
  csqcAreaTake,
} from "./screen_area.ts";
import { csqcAudioClear, csqcAudioRows } from "./audio.ts";
import { scenePolyClear } from "../../render/frontend/scene_poly.ts";
import {
  csqcDeltaActive,
  csqcDeltaClear,
  csqcDeltaEnd,
  csqcDeltaLoad,
  csqcDeltaRows,
  csqcDeltaStart,
  csqcDeltaUpdate,
} from "./delta.ts";
import { csqcFxClear, csqcFxRows, csqcLightsUpdate } from "./effects.ts";
import { csqcDrawFlagged, csqcPolyClear, csqcPolyRows } from "./polygon.ts";
import {
  csqcInputClear,
  csqcInputFromGlobals,
  csqcInputInit,
  csqcInputRows,
  csqcInputToGlobals,
  csqcSetCommandFrames,
  csqcSetViewAngles,
  type InputCmd,
} from "./input.ts";
import {
  csqcView,
  csqcViewAddEntities,
  csqcViewBeginFrame,
  csqcViewBindTarget,
  csqcViewClearScene,
  csqcViewEndFrame,
  csqcViewGetDarkplaces,
  csqcViewProject,
  csqcViewRender,
  csqcViewResetDarkplaces,
  csqcViewScale,
  csqcViewSetDarkplaces,
  csqcViewUnproject,
  VF_ACTIVESEAT,
  VF_AFOV,
  VF_ANGLES,
  VF_ANGLES_X,
  VF_ANGLES_Z,
  VF_CL_VIEWANGLES,
  VF_CL_VIEWANGLES_X,
  VF_CL_VIEWANGLES_Z,
  VF_DRAWCROSSHAIR,
  VF_DRAWENGINESBAR,
  VF_DRAWWORLD,
  VF_FOV,
  VF_FOV_X,
  VF_FOV_Y,
  VF_MAXDIST,
  VF_MIN,
  VF_MIN_X,
  VF_MIN_Y,
  VF_MINDIST,
  VF_ORIGIN,
  VF_ORIGIN_X,
  VF_ORIGIN_Z,
  VF_SCREENPSIZE,
  VF_SCREENVSIZE,
  VF_SIZE,
  VF_SIZE_X,
  VF_SIZE_Y,
  VF_SKYROOM_CAMERA,
  VF_VIEWPORT,
  VF_VRBASEORIENTATION,
} from "./view.ts";
import { csqcBindClear, csqcBindRows } from "./bind.ts";
import {
  csqcTargetClear,
  VF_ENVMAP,
  VF_RT_DESTCOLOUR0,
  VF_RT_SOURCECOLOUR,
} from "./target.ts";
import { csqcSkinRows } from "./skin.ts";
import {
  csqcFontClear,
  csqcFontDraw,
  csqcFontRows,
  csqcFontWidth,
} from "./font.ts";
import { csqcBlobLoad, csqcBlobRows } from "./blob.ts";
import { csqcLocClear, csqcLocRows } from "./location.ts";
import {
  csqcConClear,
  csqcConEvent,
  csqcConLoad,
  csqcConRows,
} from "./console.ts";
import {
  csqcNet,
  csqcNetClear,
  csqcNetEntRemove,
  csqcNetEntUpdate,
  csqcNetLoad,
  csqcNetParseEvent,
  csqcNetParseTempEntity,
  csqcNetRows,
  csqcNetSignonBegun,
} from "./net.ts";
import { clCSQCCommonClear, csqcCommonRows } from "./shared.ts";
import {
  csqcFileRows,
  csqcFilesClear,
  csqcFilesSetDownloaded,
} from "./files.ts";
import { csqcHostcacheClear, csqcHostcacheRows } from "./host_cache.ts";
import {
  csqcUriClear,
  csqcUriDeliver,
  csqcUriLoad,
  csqcUriRows,
  csqcUriWaiting,
} from "./uri.ts";
import {
  csqcInfoClear,
  csqcInfoKeyPress,
  csqcInfoLoad,
  csqcInfoRows,
  csqcInfoStart,
} from "./info.ts";
import { csqcSkelRows } from "./skeleton.ts";
import { clFrame } from "../frame.ts";
import { cl, cls } from "../session.ts";
import { clIcaro } from "../net/parse/state.ts";
import { clStuffTextIsLocal } from "../net/parse/stufftext.ts";
import { csdlFrame, csdlReset, csdlStart } from "../net/csprogs_download.ts";
import { clState } from "../client_state.ts";
import { MAX_BUILTINS } from "../../vm/builtins/core.ts";
import { clientHostCalls } from "../host_calls.ts";
import { csqcDraw } from "./draw_calls.ts";
import { clientScreen } from "../screen_calls.ts";

/** host.c: blocks the loading of any csqc modules */
export const cl_nocsqc = new Cvar("cl_nocsqc", "0");

// Ironwail's MAX_BUILTINS: every slot is filled, PF_Fixme where nothing is
/** Deviation: the most commands a program may register */
const MAX_CSQC_COMMANDS = 128;
/** The longest unfinished localcmd line held for a server that isn't ours */
const MAX_CSQC_CMD_LINE = 4096;
/** Deviation: the most `cmd` lines held until signon ends */
const MAX_CSQC_HELD_CMDS = 64;
/** A line with a `cmd` command in it; quotes are not told apart, so a `cmd` inside one is held too, which only delays it */
const CSQC_CMD_LINE = /(?:^|;)\s*cmd(?:\s|;|$)/i;

// the loaded program: function numbers and global offsets, 0 and -1 for none
const csqc = {
  /** a program is loaded, or one was and has to be tidied up after */
  active: false,
  /** the server was the player's own when the program loaded */
  trusted: false,
  /** the program is the server's own (`csqcIsFull`), else the HUD set only */
  full: false,
  /**
   * the program came from the server over the connection (csprogs_download.ts):
   * the server's code, so it is never trusted, whoever the server is
   */
  downloaded: false,
  parse_stuffcmd: 0,
  drawhud: 0,
  drawscores: 0,
  updateview: 0,
  updateviewloading: 0,
  shutdown: 0,
  consolecommand: 0,
  parse_print: 0,
  parse_centerprint: 0,
  parse_damage: 0,
  event_sound: 0,
  input_frame: 0,
  inputevent: 0,
  cltime: -1,
  /** the float global `drawfont` (DarkPlaces): the font slot drawstring uses */
  drawfont: -1,
  clframetime: -1,
  intermission: -1,
  intermission_time: -1,
  player_localentnum: -1,
  /** registercommand's, removed at unload */
  commands: [] as string[],
  /** localcmd text with no newline yet */
  cmdline: "",
  /** `cmd` lines held until signon ends, and whether each was trusted */
  held: [] as { text: string; trusted: boolean }[],
  /** svc_print text with no line end yet, held for CSQC_Parse_Print */
  printbuffer: "",
};

// sbar.c fragsort and scoreboardlines, for getplayerkeyvalue: the client VM
// sorts for itself, since core may not import the game's status_bar.ts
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
 * Deviation: until signon's last reply a line that runs "cmd" is held, and
 * sent after "begin" (`clCSQCSignonBegun`). Quakespasm-Spiked runs it at once,
 * before "spawn" clears the player's fields, and Arcane Dimensions' `cmd
 * csqcping` is lost.
 * @see Ironwail Quake/pr_cmds.c PF_localcmd
 */
function pfClLocalcmd(): void {
  const str = prGlobalString(OFS_PARM0);
  const trusted = csqcIsTrusted();
  const hold = cls.signon < SIGNONS - 1;
  if (trusted === true && hold === false) {
    // a line left over from the holding is finished first
    cbufAddText(csqc.cmdline + str);
    csqc.cmdline = "";
    return;
  }

  const text = csqc.cmdline + str;
  const end = text.lastIndexOf("\n") + 1;
  if (end > 0) csqcQueueLines(text.substring(0, end), trusted, hold);
  csqc.cmdline = text.substring(end);
  if (csqc.cmdline.length > MAX_CSQC_CMD_LINE) {
    conDPrintf("CSQC: localcmd line too long\n");
    csqc.cmdline = "";
  }
}

/** Queues whole lines of the program's command text, holding the `cmd` ones */
function csqcQueueLines(text: string, trusted: boolean, hold: boolean): void {
  if (hold === false) {
    csqcAddCommandText(text, trusted);
    return;
  }

  let from = 0;
  while (from < text.length) {
    const end = text.indexOf("\n", from) + 1;
    const line = text.substring(from, end);
    from = end;
    if (CSQC_CMD_LINE.test(line) === false) {
      csqcAddCommandText(line, trusted);
    } else if (csqc.held.length >= MAX_CSQC_HELD_CMDS) {
      conDPrintf("CSQC: too many held cmd lines\n");
    } else {
      csqc.held.push({ text: line, trusted });
    }
  }
}

function csqcAddCommandText(text: string, trusted: boolean): void {
  if (trusted === true) cbufAddText(text);
  else cbufAddUntrustedQCText(text);
}

/**
 * `begin` has been sent: the program's held `cmd` lines go after it, in order
 * @see Quakespasm-Spiked Quake/cl_main.c CL_SignonReply
 */
export function clCSQCSignonBegun(): void {
  csqcNetSignonBegun(); // sendevent's, after the begin
  // serverkey's constate is "active" now
  if (clState.csqcServerInfoChanged !== null) clState.csqcServerInfoChanged();
  const held = csqc.held;
  if (held.length === 0) return;
  csqc.held = [];
  for (const line of held) csqcAddCommandText(line.text, line.trusted);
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
 * and the command is removed with the program. A line for it goes to
 * CSQC_ConsoleCommand (Quakespasm-Spiked Cmd_ExecuteString).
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

  // no function: the program's CSQC_ConsoleCommand takes the line, or the
  // dispatcher says gamecode isn't running
  cmdAddCommand(name, null, 0, true);
  csqc.commands.push(name);
}

/**
 * drawcharacter #320 (pos, char, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawcharacter
 */
function pfClDrawcharacter(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  csqcDraw.drawCharacterEx(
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
  if (
    csqcFontDraw(
      csqcDrawfont(),
      pos[0],
      pos[1],
      size[0],
      size[1],
      text,
      prGlobalVector(OFS_PARM3),
      prGlobalFloat(OFS_PARM4),
      0,
    )
  ) return;
  csqcDraw.drawRawStringEx(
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
  const first = text.charCodeAt(0);
  if (
    csqcFontDraw(
      csqcDrawfont(),
      pos[0],
      pos[1],
      size[0],
      size[1],
      text,
      prGlobalVector(OFS_PARM3),
      prGlobalFloat(OFS_PARM4),
      first === 1 || first === 2 ? 1 : 0,
    )
  ) return;
  csqcDraw.drawMarkupStringEx(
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
 * drawcolorcodedstring #326 of a program built for FTE's or DarkPlaces'
 * header, which both give the number to it, where QSS gives it to
 * `drawstring`: (pos, text, size, [rgb,] alpha, flag), the colour being white
 * with five arguments. `^` codes change the colour. Deviation: the flag
 * (additive, modulate) is checked and not drawn with.
 * @see DarkPlaces clvm_cmds.c VM_drawcolorcodedstring
 * @see FTEQW engine/client/pr_csqc.c PF_CL_drawcolouredstring
 */
function pfClDrawcolorcodedstring(): void {
  const six = qcvm.prArgc >= 6;
  const flag = prGlobalFloat(six ? OFS_PARM5 : OFS_PARM4) | 0;
  if (flag < 0 || flag > 3) {
    prSetGlobalFloat(OFS_RETURN, -2);
    return;
  }
  const size = prGlobalVector(OFS_PARM2);
  if (size[0] === 0 || size[1] === 0) {
    prSetGlobalFloat(OFS_RETURN, -3);
    return;
  }
  const text = prGlobalString(OFS_PARM1);
  prSetGlobalFloat(OFS_RETURN, 1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  csqcDraw.drawColorCodedStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    six ? prGlobalVector(OFS_PARM3) : WHITE,
    prGlobalFloat(six ? OFS_PARM4 : OFS_PARM3),
  );
}

const WHITE = new Float32Array([1, 1, 1]);

/**
 * stringwidth #327 (text, usecolours, fontsize='8 8'). With FTE's or
 * DarkPlaces' header, usecolours leaves out the `^` codes.
 * @see Ironwail Quake/pr_cmds.c PF_cl_stringwidth
 */
function pfClStringwidth(): void {
  const charWidth = qcvm.prArgc > 2 ? prGlobalVector(OFS_PARM2)[0] : 8;
  const charHeight = qcvm.prArgc > 2 ? prGlobalVector(OFS_PARM2)[1] : 8;
  const text = prGlobalString(OFS_PARM0);
  const colours = prGlobalFloat(OFS_PARM1) !== 0;
  const first = text.charCodeAt(0);
  const inFont = csqcFontWidth(
    csqcDrawfont(),
    charWidth,
    charHeight,
    text,
    colours && (first === 1 || first === 2) ? 1 : 0,
  );
  if (inFont >= 0) {
    prSetGlobalFloat(OFS_RETURN, inFont);
    return;
  }
  prSetGlobalFloat(
    OFS_RETURN,
    colours && qcvm.prHeaderKind !== "profile" ?
      charWidth * csqcDraw.drawColorCodedLength(text) :
      csqcDraw.drawGetStringWidth(text, colours, charWidth),
  );
}

/** The program's `drawfont`: the font slot drawstring uses (0, the default, if it has none) */
function csqcDrawfont(): number {
  return csqc.drawfont >= 0 ? qcvm.prGlobalsFloat[csqc.drawfont] : 0;
}

function csqcPic(parm: number): GLPic | null {
  return csqcDraw.drawCachePicQC(prGlobalString(parm), PICFLAG_AUTO);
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
  csqcDraw.drawSubPicScaled(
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
  csqcDraw.drawSubPicScaled(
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
  csqcDraw.drawFillEx(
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
  csqcDraw.drawSetClipRect(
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
  const pic = csqcDraw.drawCachePicQC(
    prGlobalString(OFS_PARM0),
    PICFLAG_NOLOAD,
  );
  prSetGlobalFloat(OFS_RETURN, pic !== null ? 1 : 0);
}

/**
 * precache_pic #317 (name, flags): the name, or null if it can't block
 * @see Ironwail Quake/pr_cmds.c PF_cl_precachepic
 */
function pfClPrecachePic(): void {
  const flags = qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) >>> 0 : 0;
  const name = prGlobalInt(OFS_PARM0);
  const pic = csqcDraw.drawCachePicQC(prGlobalString(OFS_PARM0), flags);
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

/** Scratch for the two words of a double */
const statDouble = new Float64Array(1);
const statDoubleWords = new Int32Array(statDouble.buffer);

/**
 * getplayerstat(player, stat, type): a stat read as the type the program
 * names (FTEQW's `ev_*` numbers: 5 to 9 are the integer's bits, 2 a float, 3 a
 * vector of three stats, 10 and 11 two stats as 64 bits, 12 a double, 4 the
 * world). Deviation: the stats of one player are known, the one being
 * watched (`viewentity`); any other player's are 0, as an unknown stat's. The
 * server's stats arrive for no other (FTEQW knows others only in an MVD).
 * @see FTEQW engine/client/pr_csqc.c PF_cs_getplayerstat
 */
function pfClGetplayerstat(): void {
  const player = Math.trunc(prGlobalFloat(OFS_PARM0));
  const stat = Math.trunc(prGlobalFloat(OFS_PARM1));
  let type = Math.trunc(prGlobalFloat(OFS_PARM2));
  const n = cl.stats.length;
  if (player !== cl.viewentity - 1 || stat < 0 || stat >= n) type = 0;
  const word = (i: number): number => (i < n ? cl.stats[i] : 0);
  const wordf = (i: number): number => (i < n ? cl.statsf[i] : 0);
  const ret = prGlobalVector(OFS_RETURN);
  switch (type) {
    case 2: // float
      prSetGlobalFloat(OFS_RETURN, cl.statsf[stat]);
      break;
    case 3: // vector
      ret[0] = wordf(stat);
      ret[1] = wordf(stat + 1);
      ret[2] = wordf(stat + 2);
      break;
    case 5: // field, function, pointer, integer, unsigned
    case 6:
    case 7:
    case 8:
    case 9:
      prSetGlobalInt(OFS_RETURN, cl.stats[stat]);
      break;
    case 10: // 64 bits of two consecutive stats, the first the low word
    case 11:
      prSetGlobalInt(OFS_RETURN, word(stat));
      prSetGlobalInt(OFS_RETURN + 1, word(stat + 1));
      break;
    case 12: // double
      statDouble[0] = cl.statsf[stat];
      prSetGlobalInt(OFS_RETURN, statDoubleWords[0]);
      prSetGlobalInt(OFS_RETURN + 1, statDoubleWords[1]);
      break;
    default: // void, the world and what is out of range
      ret[0] = ret[1] = ret[2] = 0;
  }
}

/** C's "%g" for the values here */
function csqcFormatG(v: number): string {
  return String(Number(v.toPrecision(6)));
}

// csqcPaletteRGB's answers, and the palette entry each was made from
const paletteText = new Array<string>(256).fill("");
const paletteEntry = new Uint32Array(256);

/** "r g b" in 0..1 of a palette colour */
function csqcPaletteRGB(index: number): string {
  const c = d8to24table[index];
  if (paletteText[index] === "" || paletteEntry[index] !== c) {
    paletteEntry[index] = c;
    paletteText[index] = csqcFormatG((c & 0xff) / 255) + " " +
      csqcFormatG(((c >> 8) & 0xff) / 255) +
      " " + csqcFormatG(((c >> 16) & 0xff) / 255);
  }
  return paletteText[index];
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

// console, print and key builtins -- Quakespasm-Spiked pr_ext.c

/** the entity lump getentitytoken is reading, from the world model's */
let entityTokens: ComParser | null = null;

/**
 * string(optional string resetstring) getentitytoken = #355: the next token
 * of the world model's entity lump, or the null string at its end. Any
 * argument starts it again from the lump's start. The token's `\n` is a
 * newline and a lone backslash stays, as ED_NewString makes them.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_getentitytoken
 */
function pfClGetentitytoken(): void {
  if (qcvm.prArgc > 0) {
    const entities = cl.worldmodel?.entities;
    entityTokens = typeof entities === "string" ?
      new ComParser(entities) :
      null;
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  if (entityTokens === null || entityTokens.next() === false) {
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  const token = entityTokens.token;
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(
      token.replace(/\\(.)/gs, (_m, c) => c === "n" ? "\n" : "\\"),
    ),
  );
}

/**
 * cprint #338: the centre print the engine's svc_centerprint makes
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_cprint
 */
function pfClCprint(): void {
  const str = pf.pfVarString(0);
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

/**
 * keynumtostring #340
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_keynumtostring
 */
function pfClKeynumtostring(): void {
  const keynum = keyQCToNative(Math.trunc(prGlobalFloat(OFS_PARM0)));
  prSetGlobalInt(OFS_RETURN, prSetTempString(keyKeynumToString(keynum)));
}

/**
 * stringtokeynum #341. Deviation: an unknown name is -1; Quakespasm-Spiked's
 * Key_NativeToQC turns Key_StringToKeynum's -1 into 1.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_stringtokeynum
 */
function pfClStringtokeynum(): void {
  const native = keyStringToKeynum(prGlobalString(OFS_PARM0));
  prSetGlobalFloat(OFS_RETURN, native < 0 ? -1 : keyNativeToQC(native));
}

/**
 * getkeybind #342. Deviation: the player's binds are bind map 0 (what the
 * program's own layer has there comes first), and the other maps hold only
 * what the program set with `setkeybind`.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getkeybind
 */
function pfClGetkeybind(): void {
  const keynum = keyQCToNative(Math.trunc(prGlobalFloat(OFS_PARM0)));
  let bindmap = qcvm.prArgc <= 1 ? 0 : Math.trunc(prGlobalFloat(OFS_PARM1));
  if (!(bindmap >= 0 && bindmap < KEY_BINDMAPS)) bindmap = 0;
  let bound: string | null = null;
  if (keynum >= 0 && keynum < KEY_COUNT) {
    bound = keyLayers[bindmap][keynum];
    if (bound === null && bindmap === 0) bound = keybindings[keynum];
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(bound ?? ""));
}

/** The native keys whose binding is command, at most max: pr_ext.c's match */
function csqcKeysForCommand(command: string, max: number): number[] {
  const keys: number[] = [];
  const l = command.length;
  const hasSpace = command.includes(" ");
  for (let j = 0; j < KEY_COUNT && keys.length < max; j++) {
    const b = keybindings[j];
    if (b === null || b === undefined || b === "") continue;
    if (!b.startsWith(command)) continue;
    if (b.length === l || (!hasSpace && (b[l] === " " || b[l] === "\t"))) {
      keys.push(j);
    }
  }
  return keys;
}

/**
 * findkeysforcommand #521: up to five key numbers, at least two (-1 pads)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_findkeysforcommand
 */
function pfClFindkeysforcommand(): void {
  const keys = csqcKeysForCommand(prGlobalString(OFS_PARM0), 5);
  const bindmap = qcvm.prArgc > 1 ? Math.trunc(prGlobalFloat(OFS_PARM1)) : 0;
  if (bindmap !== 0) keys.length = 0; // one bind map
  let s = "";
  const count = Math.max(keys.length, 2);
  for (let i = 0; i < count; i++) {
    if (i > 0) s += " ";
    s += i < keys.length ? keyNativeToQC(keys[i]) : -1;
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(s));
}

/**
 * findkeysforcommandex: up to sixteen key names
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_findkeysforcommandex
 */
function pfClFindkeysforcommandex(): void {
  const bindmap = qcvm.prArgc > 1 ? Math.trunc(prGlobalFloat(OFS_PARM1)) : 0;
  const keys = bindmap !== 0 ?
    [] :
    csqcKeysForCommand(prGlobalString(OFS_PARM0), 16);
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(keys.map(keyKeynumToString).join(" ")),
  );
}

/**
 * isdemo #349
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_isdemo
 */
function pfClIsdemo(): void {
  prSetGlobalFloat(OFS_RETURN, cls.demoplayback ? 1 : 0);
}

/**
 * isserver #350: 1 for a server of several players here, 0.5 for one alone,
 * else 0. Deviation: "here" is the browser's own server (clStuffTextIsLocal's
 * rule, which the server's Worker doesn't change), where Quakespasm-Spiked
 * reads sv.active.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_isserver
 */
function pfClIsserver(): void {
  const here = cls.demoplayback === false && localServer().active === true;
  prSetGlobalFloat(OFS_RETURN, here ? (cl.maxclients > 1 ? 1 : 0.5) : 0);
}

/**
 * The value of a serverkey, or null for one the client doesn't know. Icaro
 * has no serverinfo string: constate and what the client state holds.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_serverkey_internal
 */
function csqcServerKey(key: string): string | null {
  switch (key) {
    case "constate":
      if (cls.state !== ca_connected) return "disconnected";
      return cls.signon === SIGNONS ? "active" : "connecting";
    case "deathmatch":
      return cl.gametype === GAME_DEATHMATCH ? "1" : "0";
    case "coop":
      return cl.gametype === GAME_COOP && cl.maxclients !== 1 ? "1" : "0";
    case "maxclients":
      return String(cl.maxclients);
    // the server's csprogs.dat, as Quakespasm-Spiked's serverinfo has them:
    // the hash printed "%#x", and the size
    case "*csprogs":
      return clIcaro.csprogsSize === 0 ?
        "" :
        "0x" + clIcaro.csprogsHash.toString(16);
    case "*csprogssize":
      return clIcaro.csprogsSize === 0 ? "" : String(clIcaro.csprogsSize);
    default:
      return null;
  }
}

/**
 * serverkey #354
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_serverkey_s
 */
function pfClServerkey(): void {
  const s = csqcServerKey(prGlobalString(OFS_PARM0));
  prSetGlobalInt(OFS_RETURN, prSetTempString(s ?? ""));
}

/**
 * serverkeyfloat. FTE's optional second argument is what an unknown key gives.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_serverkey_f
 */
function pfClServerkeyfloat(): void {
  const s = csqcServerKey(prGlobalString(OFS_PARM0));
  prSetGlobalFloat(
    OFS_RETURN,
    s !== null ? qAtof(s) : qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) : 0,
  );
}

/**
 * error #10. The client has no self to dump (only the world edict exists).
 * @see WinQuake/pr_cmds.c PF_error
 */
function pfClError(): void {
  conPrintf(
    "======CSQC ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    pf.pfVarString(0),
  );
  prHostError("Program error");
}

/**
 * objerror #11. Deviation: the client has no entity of its own to free yet,
 * so the program carries on after the message.
 * @see WinQuake/pr_cmds.c PF_objerror
 */
function pfClObjerror(): void {
  conPrintf(
    "======OBJECT ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    pf.pfVarString(0),
  );
}

/**
 * freepic #319. Deviation: nothing is freed; the picture cache is cleared
 * with the program.
 * @see FTEQW engine/client/pr_csqc.c PF_cs_freepic
 */
function pfClFreepic(): void {}

// the view -- Quakespasm-Spiked pr_ext.c

/** puts the program's canvas on the 2D layer, as CSQC_DrawHud's */
function csqcSetCanvas(): void {
  csqcDraw.drawSetCanvasScale(cvarVariableValue("scr_sbarscale"));
}

/**
 * clearscene #300
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_clearscene
 */
function pfClClearscene(): void {
  csqcPolyClear();
  csqcViewClearScene(
    csqcDraw.drawGetVirtualWidth(),
    csqcDraw.drawGetVirtualHeight(),
  );
}

/**
 * addentities #301 (mask)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_addentities
 */
function pfClAddentities(): void {
  const mask = prGlobalFloat(OFS_PARM0) | 0;
  if (mask === 0) return;
  csqcViewAddEntities(mask);
  csqcAddEntities(mask);
}

/**
 * setproperty #303 (property, ...): `setviewprop`
 * Deviation: a program that isn't the server's (`csqc.full === false`) may not
 * write VF_CL_VIEWANGLES, the player's aim, which getproperty already keeps
 * from it. Quakespasm-Spiked and FTEQW gate only the read, though both take
 * CSQC_Input_Frame from such a program so it can't write the input frame. On
 * another's server its localcmd and cvar_set are a server's stuffed text,
 * which can't turn the player either. VF_ORIGIN and VF_ANGLES stay writable:
 * they move only the program's own scene, which a HUD may render.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setproperty
 */
function pfClSetproperty(): void {
  const prop = prGlobalFloat(OFS_PARM0) | 0;
  const v = csqcView;
  const a = prGlobalVector(OFS_PARM1);
  const f = a[0];

  if (
    csqc.full === false && prop >= VF_CL_VIEWANGLES &&
    prop <= VF_CL_VIEWANGLES_Z
  ) {
    conPrintf(
      "PF_setproperty(%i): not allowed to access game properties\n",
      prop,
    );
    return;
  }

  // DarkPlaces' header numbers the fog where FTE's has other properties
  if (qcvm.prHeaderKind === "dp" && csqcViewSetDarkplaces(prop, a)) return;

  switch (prop) {
    case VF_MIN:
      v.minX = a[0];
      v.minY = a[1];
      break;
    case VF_MIN_X:
      v.minX = f;
      break;
    case VF_MIN_Y:
      v.minY = f;
      break;
    case VF_SIZE:
      v.sizeX = a[0];
      v.sizeY = a[1];
      break;
    case VF_SIZE_X:
      v.sizeX = f;
      break;
    case VF_SIZE_Y:
      v.sizeY = f;
      break;
    case VF_VIEWPORT: {
      const size = prGlobalVector(OFS_PARM2);
      v.minX = a[0];
      v.minY = a[1];
      v.sizeX = size[0];
      v.sizeY = size[1];
      break;
    }
    case VF_FOV:
      v.fovX = a[0];
      v.fovY = a[1];
      break;
    case VF_FOV_X:
      v.fovX = f;
      break;
    case VF_FOV_Y:
      v.fovY = f;
      break;
    case VF_ORIGIN:
      v.origin.set(a);
      break;
    case VF_ORIGIN_X:
    case VF_ORIGIN_X + 1:
    case VF_ORIGIN_Z:
      v.origin[prop - VF_ORIGIN_X] = f;
      break;
    case VF_ANGLES:
      v.angles.set(a);
      break;
    case VF_ANGLES_X:
    case VF_ANGLES_X + 1:
    case VF_ANGLES_Z:
      v.angles[prop - VF_ANGLES_X] = f;
      break;
    case VF_DRAWWORLD:
      clFrame.drawworld = f !== 0;
      break;
    case VF_DRAWENGINESBAR:
      v.drawsbar = f !== 0;
      break;
    case VF_DRAWCROSSHAIR:
      v.drawcrosshair = f !== 0;
      break;
    case VF_CL_VIEWANGLES:
      cl.viewangles.set(a);
      break;
    case VF_CL_VIEWANGLES_X:
    case VF_CL_VIEWANGLES_X + 1:
    case VF_CL_VIEWANGLES_Z:
      cl.viewangles[prop - VF_CL_VIEWANGLES_X] = f;
      break;
    case VF_ACTIVESEAT:
      if (f !== 0) conPrintf("VF_ACTIVESEAT: splitscreen not supported\n");
      break;
    case VF_AFOV:
      v.afov = f;
      break;
    case VF_SKYROOM_CAMERA:
      // FTEQW: the skyroom is drawn from this place, whatever the map says,
      // turned by an optional axis and angle
      clFrame.skycamera.set(a);
      if (qcvm.prArgc >= 4) {
        clFrame.skyspin.set(prGlobalVector(OFS_PARM2));
        clFrame.skyspin[3] = prGlobalFloat(OFS_PARM3);
      } else {
        clFrame.skyspin.fill(0);
      }
      clFrame.skycameraon = true;
      break;
    case VF_RT_DESTCOLOUR0:
      csqcViewBindTarget(
        prGlobalString(OFS_PARM1),
        qcvm.prArgc >= 4,
        qcvm.prArgc >= 3 ? prGlobalFloat(OFS_PARM2) : 1,
        qcvm.prArgc >= 4 ? prGlobalVector(OFS_PARM3)[0] : 0,
        qcvm.prArgc >= 4 ? prGlobalVector(OFS_PARM3)[1] : 0,
      );
      break;
    case VF_VRBASEORIENTATION:
      clFrame.vrbaseangles.set(a);
      clFrame.vrbaseorigin.set(prGlobalVector(OFS_PARM2));
      clFrame.vrbaseknown = true;
      break;
    default:
      if (prop >= VF_RT_SOURCECOLOUR && prop <= VF_ENVMAP) {
        // nothing here samples them, or draws into more than one target
        if (v.targetsIgnored === false) {
          v.targetsIgnored = true;
          conPrintf(
            "setviewprop: only VF_RT_DESTCOLOUR0 is drawn into or from\n",
          );
        }
        break;
      }
      conPrintf("PF_m_setproperty: unsupported property %i\n", prop);
      break;
  }
}

/**
 * getproperty #309 (property): a float or a vector, by the property.
 * Deviation: VF_ORIGIN and VF_ANGLES answer in the return value, where
 * Quakespasm-Spiked writes them into the first argument's slot (FTE returns
 * them). The view's origin and angles are the game's, so only the server's own
 * program may read them.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getproperty
 */
function pfClGetproperty(): void {
  const prop = prGlobalFloat(OFS_PARM0) | 0;
  const v = csqcView;
  const ret = prGlobalVector(OFS_RETURN);
  ret[0] = ret[1] = ret[2] = 0;

  if (
    csqc.full === false &&
    ((prop >= VF_ORIGIN && prop <= VF_ANGLES_Z) ||
      (prop >= VF_CL_VIEWANGLES && prop <= VF_CL_VIEWANGLES_Z))
  ) {
    conPrintf(
      "PF_getproperty(%i): not allowed to access game properties\n",
      prop,
    );
    return;
  }

  if (qcvm.prHeaderKind === "dp" && csqcViewGetDarkplaces(prop, ret)) return;

  switch (prop) {
    case VF_MIN:
      ret[0] = v.minX;
      ret[1] = v.minY;
      break;
    case VF_MIN_X:
      ret[0] = v.minX;
      break;
    case VF_MIN_Y:
      ret[0] = v.minY;
      break;
    case VF_SIZE:
      ret[0] = v.sizeX;
      ret[1] = v.sizeY;
      break;
    case VF_SIZE_X:
      ret[0] = v.sizeX;
      break;
    case VF_SIZE_Y:
      ret[0] = v.sizeY;
      break;
    case VF_FOV:
      ret[0] = v.fovX;
      ret[1] = v.fovY;
      break;
    case VF_FOV_X:
      ret[0] = v.fovX;
      break;
    case VF_FOV_Y:
      ret[0] = v.fovY;
      break;
    case VF_ORIGIN:
      ret.set(v.origin);
      break;
    case VF_ORIGIN_X:
    case VF_ORIGIN_X + 1:
    case VF_ORIGIN_Z:
      ret[0] = v.origin[prop - VF_ORIGIN_X];
      break;
    case VF_ANGLES:
      ret.set(v.angles);
      break;
    case VF_ANGLES_X:
    case VF_ANGLES_X + 1:
    case VF_ANGLES_Z:
      ret[0] = v.angles[prop - VF_ANGLES_X];
      break;
    case VF_DRAWWORLD:
      ret[0] = clFrame.drawworld ? 1 : 0;
      break;
    case VF_DRAWENGINESBAR:
      ret[0] = v.drawsbar ? 1 : 0;
      break;
    case VF_DRAWCROSSHAIR:
      ret[0] = v.drawcrosshair ? 1 : 0;
      break;
    case VF_MINDIST:
      ret[0] = 4; // NEARCLIP
      break;
    case VF_MAXDIST:
      ret[0] = cvarVariableValue("gl_farclip");
      break;
    case VF_SKYROOM_CAMERA:
      if (clFrame.skycameraon) ret.set(clFrame.skycamera);
      break;
    case VF_VRBASEORIENTATION:
      if (clFrame.vrbaseknown) ret.set(clFrame.vrbaseangles);
      break;
    case VF_CL_VIEWANGLES:
      ret.set(cl.viewangles);
      break;
    case VF_CL_VIEWANGLES_X:
    case VF_CL_VIEWANGLES_X + 1:
    case VF_CL_VIEWANGLES_Z:
      ret[0] = cl.viewangles[prop - VF_CL_VIEWANGLES_X];
      break;
    case VF_ACTIVESEAT:
      break;
    case VF_AFOV:
      ret[0] = v.afov;
      break;
    case VF_SCREENVSIZE:
      ret[0] = csqcDraw.drawGetVirtualWidth();
      ret[1] = csqcDraw.drawGetVirtualHeight();
      break;
    case VF_SCREENPSIZE: {
      // the canvas is the program's while it draws
      const s = csqcViewScale();
      ret[0] = csqcDraw.drawGetVirtualWidth() * s;
      ret[1] = csqcDraw.drawGetVirtualHeight() * s;
      break;
    }
    default:
      conPrintf("PF_getproperty(%i): unsupported property\n", prop);
      break;
  }
}

/**
 * renderscene #304
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_renderscene
 */
function pfClRenderscene(): void {
  csqcViewRender(csqcSetCanvas);
}

/**
 * project #311 (vector): a world point to the program's pixels
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_project
 */
function pfClProject(): void {
  const p = prGlobalVector(OFS_PARM0);
  csqcViewProject(p[0], p[1], p[2], prGlobalVector(OFS_RETURN));
}

/**
 * unproject #310 (vector): a point of the program's pixels, and depth, to the
 * world
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_unproject
 */
function pfClUnproject(): void {
  const p = prGlobalVector(OFS_PARM0);
  csqcViewUnproject(p[0], p[1], p[2], prGlobalVector(OFS_RETURN));
}

/**
 * The client's rows of Ironwail's builtin table: its PF_BOTH and PF_CSQC
 * ones. A number of 0 counts down from MAX_BUILTINS - 2, in this order, and
 * is reached by name ("= #0"). Every other number is pfFixme.
 */
/**
 * float(string name) builtin_find = #100: the number the program's builtin
 * of that name has, or 0
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_builtinsupported
 */
function pfClBuiltinFind(): void {
  csqcBuiltins();
  prSetGlobalFloat(
    OFS_RETURN,
    csqcBuiltinNumbers.get(prGlobalString(OFS_PARM0)) ?? 0,
  );
}

const csqcRows: [string, Builtin, number][] = [
  ["fork", pfFork, 210], // float(optional float sleeptime)
  ["abort", pfAbort, 211], // void(optional __variant ret)
  ["sleep", pfSleep, 212], // void(float sleeptime)
  ["memalloc", pfMemalloc, 384], // __variant*(int size)
  ["memfree", pfMemfree, 385], // void(__variant *ptr)
  ["memcpy", pfMemcpy, 386], // void(__variant *dst, __variant *src, int size)
  ["memfill8", pfMemfill8, 387], // void(__variant *dst, int val, int size)
  ["memgetval", pfMemgetval, 388], // __variant(__variant *dst, float ofs)
  ["memsetval", pfMemsetval, 389], // void(__variant *dst, float ofs, __variant val)
  ["memptradd", pfMemptradd, 390], // __variant*(__variant *base, int ofs)
  ["break", pfClBreak, 6],
  ["random", pf.pfRandom, 7],
  ["normalize", pf.pfNormalize, 9],
  ["error", pfClError, 10],
  ["objerror", pfClObjerror, 11],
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
  ["builtin_find", pfClBuiltinFind, 100],
  ["strlen", pf.pfStrlen, 114],
  ["strcat", pf.pfStrcat, 115],
  ["substring", pf.pfSubstring, 116],
  ["stov", pf.pfStov, 117],
  ["strzone", pf.pfStrzone, 118],
  ["strunzone", pf.pfStrunzone, 119],
  ["strstrofs", pf.pfStrstrofs, 221],
  ["str2chr", pf.pfStr2chr, 222],
  ["chr2str", pf.pfChr2str, 223],
  ["strconv", pf.pfStrconv, 224],
  ["strpad", pf.pfStrpad, 225],
  ["infoadd", pf.pfInfoadd, 226],
  ["infoget", pf.pfInfoget, 227],
  ["strncmp", pf.pfStrncmp, 228],
  ["strcasecmp", pf.pfStrncasecmp, 229],
  ["strncasecmp", pf.pfStrncasecmp, 230],
  ["mod", pf.pfMod, 245],
  ["ftoi", pf.pfFtoi, 0],
  ["itof", pf.pfItof, 0],
  ["checkcommand", pf.pfCheckcommand, 294],
  ["findkeysforcommand", pfClFindkeysforcommand, 521],
  ["findkeysforcommandex", pfClFindkeysforcommandex, 0],
  ["iscachedpic", pfClIscachedpic, 316],
  ["precache_pic", pfClPrecachePic, 317],
  ["drawgetimagesize", pfClDrawgetimagesize, 318],
  ["freepic", pfClFreepic, 319],
  ["drawcharacter", csqcDrawFlagged(pfClDrawcharacter, 6, OFS_PARM5), 320],
  ["drawrawstring", csqcDrawFlagged(pfClDrawrawstring, 6, OFS_PARM5), 321],
  ["drawpic", csqcDrawFlagged(pfClDrawpic, 6, OFS_PARM5), 322],
  ["drawfill", csqcDrawFlagged(pfClDrawfill, 5, OFS_PARM4), 323],
  ["drawsetcliparea", pfClDrawsetcliparea, 324],
  ["drawresetcliparea", () => csqcDraw.drawResetClipping(), 325],
  ["drawstring", csqcDrawFlagged(pfClDrawstring, 6, OFS_PARM5), 326],
  ["stringwidth", pfClStringwidth, 327],
  ["drawsubpic", csqcDrawFlagged(pfClDrawsubpic, 8, OFS_PARM7), 328],
  ["getstati", pfClGetstati, 330],
  ["getstatf", pfClGetstatf, 331],
  ["getstats", pfClGetstats, 332],
  ["getplayerstat", pfClGetplayerstat, 0],
  ["cprint", pfClCprint, 338],
  ["getentitytoken", pfClGetentitytoken, 355],
  ["print", pf.pfPrint, 339],
  ["keynumtostring", pfClKeynumtostring, 340],
  ["stringtokeynum", pfClStringtokeynum, 341],
  ["getkeybind", pfClGetkeybind, 342],
  ["getplayerkeyvalue", pfClGetplayerkeyvalue, 348],
  ["isdemo", pfClIsdemo, 349],
  ["isserver", pfClIsserver, 350],
  ["serverkey", pfClServerkey, 354],
  ["serverkeyfloat", pfClServerkeyfloat, 0],
  ["getplayerkeyfloat", pfClGetplayerkeyfloat, 0],
  ["registercommand", pfClRegistercommand, 352],
  ["clearscene", pfClClearscene, 300],
  ["addentities", pfClAddentities, 301],
  ["setproperty", pfClSetproperty, 303],
  ["renderscene", pfClRenderscene, 304],
  ["getproperty", pfClGetproperty, 309],
  ["unproject", pfClUnproject, 310],
  ["project", pfClProject, 311],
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
  for (
    const rows of [
      csqcRows,
      csqcEntRows,
      csqcFxRows,
      csqcInputRows,
      csqcNetRows,
      csqcBindRows,
      csqcAudioRows,
      csqcCommonRows,
      csqcFileRows,
      csqcPolyRows,
      csqcFontRows,
      csqcSkinRows,
      csqcDeltaRows,
      csqcUriRows,
      csqcInfoRows,
      csqcConRows,
      csqcBlobRows,
      csqcLocRows,
      csqcSkelRows,
      csqcHostcacheRows,
    ]
  ) {
    for (const [name, func, number] of rows) {
      const n = number !== 0 ? number : next--;
      table[n] = func;
      csqcBuiltinNumbers.set(name, n);
    }
  }
  csqcBuiltinTable = table;
  return table;
}

let csqcForeignTable: Builtin[] | null = null;

/**
 * The table for a program built against FTE's or DarkPlaces' header, which
 * give #326 to `drawcolorcodedstring` where QSS gives it to `drawstring`.
 * Header-dependent numbers are decided here, once, not in each builtin.
 */
function csqcForeignBuiltins(): Builtin[] {
  if (csqcForeignTable === null) {
    csqcForeignTable = csqcBuiltins().slice();
    csqcForeignTable[326] = pfClDrawcolorcodedstring;
  }
  return csqcForeignTable;
}

/** prInitBuiltins for the client's VM, which is active */
function csqcInitBuiltins(): void {
  qcvm.prBuiltins = qcvm.prHeaderKind === "profile" ?
    csqcBuiltins() :
    csqcForeignBuiltins();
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

  clLoadCSProgsFrom((name) =>
    name === "csprogs.dat" ? comLoadCsprogs() : comLoadFile(name)
  );
  // a program of the server's own that this client doesn't have is fetched,
  // and replaces a HUD set it did load (as FTEQW's validate-and-download does)
  if (csqc.full === false) csdlStart();
}

/**
 * Called once a frame (clReadFromServer): loads the server's program once it
 * has been downloaded and checked, as a program that is the server's code.
 */
export function clCsprogsDownloadFrame(): void {
  csdlFrame((program) => {
    if (csqcCanCall() === false || clState.clRenderer === null) return false;
    // web-only: its precache_model reads at once, and a page's stored paks
    // hold no model
    if (comKeepModels() !== null) return false;
    const data = program.buffer.slice(
      program.byteOffset,
      program.byteOffset + program.byteLength,
    ) as ArrayBuffer;
    clLoadCSProgsFrom((name) => name === "csprogs.dat" ? data : null, true);
    return true;
  });
}

/**
 * Called once a frame (clReadFromServer): URI_Get_Callback for the replies
 * that have come to the program's uri_get and uri_post, when it may be called.
 */
export function clCsqcUriFrame(): void {
  if (csqcUriWaiting() === false) return;
  if (clQcvm.progs === null || csqcCanCall() === false) return;
  prSwitchQCVM(clQcvm);
  try {
    csqcUriDeliver();
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * clLoadCSProgs's file choice and setup, reading files with read. Returns
 * whether a program was loaded.
 */
export function clLoadCSProgsFrom(
  read: (filename: string) => ArrayBuffer | null,
  downloaded = false,
): boolean {
  clShutdownCSProgs();
  if (csqcCanCall() === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    // only a progs with CSQC_DrawHud is of use: else it is a (misnamed)
    // server progs, or a full csqc one, which isn't supported
    let data = read("csprogs.dat");
    // (a program the server's own, with CSQC_UpdateView, needs no DrawHud:
    // as in Quakespasm-Spiked, whose own HUD it is)
    let usable = prLoadClientProgs(data, "csprogs.dat") &&
      (csqcFunction("CSQC_DrawHud") !== 0 ||
        csqcFunction("CSQC_DrawScores") !== 0 ||
        (csqcFunction("CSQC_UpdateView") !== 0 && csqcIsFull(data!)));
    if (usable === false) {
      data = read("progs.dat");
      usable = prLoadClientProgs(data, "progs.dat") &&
        csqcFunction("CSQC_DrawHud") !== 0;
    }
    if (
      usable === false ||
      (csqcFunction("CSQC_DrawHud") === 0 &&
        (csqcFunction("CSQC_UpdateView") === 0 || csqcIsFull(data!) === false))
    ) {
      prClearProgs(clQcvm);
      return false;
    }
    prAllocClientEdicts();

    csqc.active = true;
    // a downloaded program is always the server's code, even on the player's
    // own server: it never runs the player's commands
    csqc.downloaded = downloaded;
    csqc.trusted = downloaded === false && clStuffTextIsLocal();
    csqc.full = csqcIsFull(data!);
    csqcDraw.drawClearCachePicQC();
    csqcInitBuiltins();
    prEnableAutocvars();
    // checkextension's DP_ENT_ALPHA and DP_ENT_SCALE (Quakespasm-Spiked
    // pfCheckextension reads cl.protocol on a client)
    qcvm.protocol = cl.protocol;

    csqc.drawhud = csqcFunction("CSQC_DrawHud");
    csqc.drawscores = csqcFunction("CSQC_DrawScores");
    // runs only for the server's own program, which draws the view itself
    csqc.updateview = csqc.full ? csqcFunction("CSQC_UpdateView") : 0;
    csqc.updateviewloading = csqc.full ?
      csqcFunction("CSQC_UpdateViewLoading") :
      0;
    csqc.shutdown = csqcFunction("CSQC_Shutdown");
    csqc.consolecommand = csqcFunction("CSQC_ConsoleCommand");
    csqc.parse_print = csqcFunction("CSQC_Parse_Print");
    csqc.event_sound = csqc.full ? csqcFunction("CSQC_Event_Sound") : 0;
    // changes a move the server runs: only for the server's own program
    csqc.input_frame = csqc.full ? csqcFunction("CSQC_Input_Frame") : 0;
    csqc.parse_centerprint = csqcFunction("CSQC_Parse_CenterPrint");
    csqc.parse_damage = csqcFunction("CSQC_Parse_Damage");
    csqc.inputevent = csqcFunction("CSQC_InputEvent");
    // runs only for the server's own program: it could hide a server's text
    csqc.parse_stuffcmd = csqc.full ? csqcFunction("CSQC_Parse_StuffCmd") : 0;
    csqc.cltime = csqcFloatGlobal("cltime");
    csqc.drawfont = csqcFloatGlobal("drawfont");
    csqc.clframetime = csqcFloatGlobal("clframetime");
    csqc.intermission = csqcFloatGlobal("intermission");
    csqc.intermission_time = csqcFloatGlobal("intermission_time");
    csqc.player_localentnum = csqcFloatGlobal("player_localentnum");
    csqcAreaLoad();

    csqcViewResetDarkplaces();
    csqcSetWorld();
    csqcEntsInit();
    csqcNetLoad(csqcFunction, csqc.full, csqcExecute);
    csqcDeltaLoad(csqc.full);
    const programHash = comBlockChecksum(new Uint8Array(data!));
    csqcUriLoad(csqcFunction, downloaded, programHash, csqcExecute);
    // a downloaded program writes only under data/csqc/<hash>/, with a quota
    csqcFilesSetDownloaded(
      downloaded ? (programHash >>> 0).toString(16) : null,
    );
    csqcInputInit(csqc.full);
    csqcInfoLoad(csqcFunction, csqc.full, downloaded, csqcExecute, csqcCanHook);
    csqcBlobLoad(csqcPlayerKey, csqcServerKey);
    const consoleLink = csqcFunction("CSQC_ConsoleLink");
    csqcConLoad(
      consoleLink === 0 ?
        null :
        (text, info) => csqcConsoleLink(consoleLink, text, info),
      csqcDrawfont,
    );
    csqcSetHooks();

    const init = csqcFunction("CSQC_Init");
    if (init !== 0) {
      prSetGlobalFloat(OFS_PARM0, csqc.full ? 1 : 0);
      prSetGlobalInt(OFS_PARM1, prAppendString("Icaro"));
      prSetGlobalFloat(OFS_PARM2, VERSION); // Icaro has no engine version number
      csqcExecute(init);
    }
    csqcInfoStart(); // CSQC_RendererRestarted, then CSQC_WorldLoaded
    // the server's entities go to a program that says so, as QSS does after
    // CSQC_Init (host.c CL_LoadCSProgs); a demo has no server to tell
    if (csqc.full && cls.demoplayback === false && cls.state === ca_connected) {
      msgWriteByte(cls.message, clc_stringcmd);
      msgWriteString(cls.message, "enablecsqc");
    }
    return true;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * Whether the loaded program is the server's own, so the parts that can
 * steer the game run (the identity check, or any 15, 666 or 999 demo, as in
 * Quakespasm-Spiked, whose streams have no identity to read). Else the HUD set
 * only.
 * @see Quakespasm-Spiked Quake/host.c CL_LoadCSProgs
 */
function csqcIsFull(data: ArrayBuffer): boolean {
  if (cls.demoplayback === true && cl.protocol !== PROTOCOL_ICARO) return true;
  if (clIcaro.csprogsSize === 0) return false;
  const bytes = new Uint8Array(data);
  return bytes.length === clIcaro.csprogsSize &&
    comBlockChecksum(bytes) === clIcaro.csprogsHash;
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
  csdlReset(); // a program on its way is for the connection being left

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
function clClearCSProgs(): void {
  if (csqc.active === false) return;
  csqc.active = false;

  if (clQcvm.progs !== null) prClearProgs(clQcvm);
  csqcAreaClear();
  csqcEntsClear();
  csqcNetClear();
  csqcBindClear();
  csqcDeltaClear();
  csqcUriClear();
  csqcFxClear();
  csqcAudioClear();
  csqcInputClear();
  clCSQCCommonClear();
  csqcFilesClear();
  csqcInfoClear();
  csqcConClear();
  csqcLocClear();
  csqcHostcacheClear();
  csqcPolyClear();
  scenePolyClear();
  csqcTargetClear();
  csqcFontClear();
  clFrame.vrbaseknown = false;
  for (const name of csqc.commands) cmdRemoveCommand(name);
  csqc.commands.length = 0;
  csqc.cmdline = "";
  csqc.held.length = 0;
  csqc.trusted = false;
  csqc.downloaded = false;
  csqc.drawhud = csqc.drawscores = csqc.shutdown = 0;
  csqc.updateview = csqc.updateviewloading = 0;
  csqc.consolecommand = csqc.parse_print = csqc.parse_centerprint = 0;
  csqc.parse_damage = csqc.inputevent = csqc.parse_stuffcmd = 0;
  csqc.event_sound = csqc.input_frame = 0;
  csqc.full = false;
  csqcSetHooks();
  if (csqc.printbuffer !== "") {
    // text held for a line end that won't come
    const held = csqc.printbuffer;
    csqc.printbuffer = "";
    conPrintf("%s", held);
  }
  csqcDraw.drawResetClipping();
  csqcDraw.drawClearCachePicQC();
}

// the hooks -- the program's answers to what the engine does itself

/**
 * Points the engine's console, print, damage and key paths at the loaded
 * program's entry points, or away from them once it is gone
 */
function csqcSetHooks(): void {
  cmdSetQcConsoleHook(csqc.consolecommand !== 0 ? clCSQCConsoleCommand : null);
  clState.csqcParsePrint = csqc.parse_print !== 0 ? csqcParsePrint : null;
  clState.csqcParseCenterPrint = csqc.parse_centerprint !== 0 ?
    csqcParseCenterPrint :
    null;
  clState.csqcParseDamage = csqc.parse_damage !== 0 ? csqcParseDamage : null;
  clState.csqcEventSound = csqc.event_sound !== 0 ? csqcEventSound : null;
  clState.csqcInputFrame = csqc.input_frame !== 0 ? csqcInputFrame : null;
  clState.csqcParseStuffCmd = csqc.parse_stuffcmd !== 0 ?
    csqcParseStuffCmd :
    null;
  clState.csqcEntUpdate = csqcNet.entUpdate !== 0 ? csqcEntUpdateHook : null;
  clState.csqcEntRemove = csqcNet.entUpdate !== 0 ? csqcEntRemoveHook : null;
  clState.csqcDeltaStart = csqc.full ? csqcDeltaStartHook : null;
  clState.csqcDeltaUpdate = csqc.full ? csqcDeltaUpdateHook : null;
  clState.csqcDeltaEnd = csqc.full ? csqcDeltaEndHook : null;
  clState.csqcParseEvent = csqcNet.parseEvent !== 0 ? csqcParseEventHook : null;
  clState.csqcParseTempEntity = csqcNet.parseTempEntity !== 0 ?
    csqcParseTempEntityHook :
    null;
  clState.csqcUpdateView = csqc.updateview !== 0 ? csqcUpdateView : null;
  keyState.csqcKeyHook = csqc.inputevent !== 0 ? csqcKeyEvent : null;
}

/**
 * clState.csqcEntUpdate: CSQC_Ent_Update for the server's entity. The command
 * frames are set first, as this message's svc_moveack is already read: a
 * program predicts its player from the state it reads here, so with the last
 * frame's value it would run again moves that the state includes.
 * Quakespasm-Spiked sets only servercommandframe here, and the other at draw.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseEntitiesUpdate
 */
function csqcEntUpdateHook(entnum: number): void {
  if (csqcCanHook(csqcNet.entUpdate) === false) return;
  prSwitchQCVM(clQcvm);
  try {
    csqcSetCommandFrames();
    csqcNetEntUpdate(entnum);
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcEntRemove: CSQC_Ent_Remove for the server's entity */
function csqcEntRemoveHook(entnum: number): void {
  if (csqcCanHook(csqcNet.entUpdate) === false) return;
  prSwitchQCVM(clQcvm);
  try {
    csqcNetEntRemove(entnum);
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcDeltaStart: a frame's engine entities begin */
function csqcDeltaStartHook(): void {
  if (csqcDeltaActive()) csqcDeltaStart();
}

/**
 * clState.csqcDeltaUpdate: whether the program's `deltalisten` listener draws
 * the engine's entity, so the engine does not
 */
function csqcDeltaUpdateHook(ent: Entity, entnum: number): boolean {
  if (csqcDeltaActive() === false || csqcCanCall() === false) return false;
  prSwitchQCVM(clQcvm);
  try {
    return csqcDeltaUpdate(ent, entnum);
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcDeltaEnd: the mirrors of entities that left the frame go */
function csqcDeltaEndHook(): void {
  if (csqcDeltaActive() === false || csqcCanCall() === false) return;
  prSwitchQCVM(clQcvm);
  try {
    csqcDeltaEnd();
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcParseEvent: CSQC_Parse_Event, which reads its own message */
function csqcParseEventHook(): void {
  if (csqcCanHook(csqcNet.parseEvent) === false) {
    clientHostCalls.hostError("CSQC_Parse_Event: Missing or incompatible CSQC");
  }
  prSwitchQCVM(clQcvm);
  try {
    csqcNetParseEvent();
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcParseTempEntity: CSQC_Parse_TempEntity */
function csqcParseTempEntityHook(): boolean {
  if (csqcCanHook(csqcNet.parseTempEntity) === false) return false;
  prSwitchQCVM(clQcvm);
  try {
    return csqcNetParseTempEntity();
  } finally {
    prSwitchQCVM(null);
  }
}

/** clState.csqcUpdateView: whether the program drew the frame's view */
function csqcUpdateView(): boolean {
  if (clCanUpdateCSQCView() === false) return false;
  csqcLightsUpdate();
  clUpdateCSQCView();
  return true;
}

/** True when a hook may call the program now */
function csqcCanHook(fnum: number): boolean {
  return fnum !== 0 && clQcvm.progs !== null && csqcCanCall();
}

/**
 * CSQC_ConsoleCommand(line): whether the program took the line. The line of
 * a qcinterceptable or registered command (cmd.c Cmd_ExecuteString), or just
 * the command's name from +showscores and -showscores (sbar.c
 * Sbar_CSQCCommand, whose caller ignores the answer).
 * @see Quakespasm-Spiked Quake/cmd.c Cmd_ExecuteString
 */
export function clCSQCConsoleCommand(text: string): boolean {
  if (csqcCanHook(csqc.consolecommand) === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    prSetGlobalInt(OFS_PARM0, prSetTempString(text));
    csqcExecute(csqc.consolecommand);
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * CSQC_Parse_Print(line, level) for each whole line of a server's print, held
 * until it has its line end. False when there is no program to take it.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParsePrint
 */
function csqcParsePrint(msg: string): boolean {
  if (csqcCanHook(csqc.parse_print) === false) {
    // not now: what was held comes out first, then the caller prints msg
    if (csqc.printbuffer !== "") {
      const held = csqc.printbuffer;
      csqc.printbuffer = "";
      conPrintf("%s", held);
    }
    return false;
  }

  csqc.printbuffer += msg;
  while (csqc.printbuffer !== "" && csqc.parse_print !== 0) {
    const buf = csqc.printbuffer;
    const limit = Math.min(buf.length, STRINGTEMP_LENGTH - 1);
    let end = 0;
    for (let i = 0; i < limit; i++) {
      const c = buf.charCodeAt(i);
      if (c === 10 || c === 13) {
        end = i + 1;
        break;
      }
    }
    if (end === 0) {
      if (buf.length < STRINGTEMP_LENGTH - 1) return true; // wait for the rest
      end = limit;
    }

    csqc.printbuffer = buf.substring(end);
    prSwitchQCVM(clQcvm);
    try {
      prSetGlobalInt(OFS_PARM0, prSetTempString(buf.substring(0, end)));
      // a guess at the print level: NQ has none
      prSetGlobalFloat(OFS_PARM1, buf.charCodeAt(0) === 1 ? 3 : 2);
      csqcExecute(csqc.parse_print);
    } finally {
      prSwitchQCVM(null);
    }
  }
  return true;
}

/**
 * CSQC_Parse_CenterPrint(text): true when the program has it; it calls cprint
 * for the engine's own
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseCenterPrint
 */
function csqcParseCenterPrint(msg: string): boolean {
  if (csqcCanHook(csqc.parse_centerprint) === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    prSetGlobalInt(OFS_PARM0, prSetTempString(msg));
    csqcExecute(csqc.parse_centerprint);
  } finally {
    prSwitchQCVM(null);
  }
  return true;
}

/**
 * CSQC_Parse_StuffCmd(text): a stuffed line nothing else answers to, newline
 * put back. The program is expected to localcmd what it doesn't want. True
 * when it has the line (a line too long for a temp string goes on).
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStuffText
 */
function csqcParseStuffCmd(line: string): boolean {
  if (csqcCanHook(csqc.parse_stuffcmd) === false) return false;
  if (line.length >= STRINGTEMP_LENGTH) return false;

  prSwitchQCVM(clQcvm);
  try {
    prSetGlobalInt(OFS_PARM0, prSetTempString(line));
    csqcExecute(csqc.parse_stuffcmd);
  } finally {
    prSwitchQCVM(null);
  }
  return true;
}

/**
 * CSQC_Parse_Damage(save, take, dir): true when the program took the hit
 * @see Quakespasm-Spiked Quake/view.c V_ParseDamage
 */
function csqcParseDamage(
  armor: number,
  blood: number,
  x: number,
  y: number,
  z: number,
): boolean {
  if (csqcCanHook(csqc.parse_damage) === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    prGlobalStruct().time = cl.time;
    prSetGlobalFloat(OFS_PARM0, armor);
    prSetGlobalFloat(OFS_PARM1, blood);
    const dir = prGlobalVector(OFS_PARM2);
    dir[0] = x;
    dir[1] = y;
    dir[2] = z;
    csqcExecute(csqc.parse_damage);
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * CSQC_Event_Sound(entnum, channel, sample, volume, attenuation, origin,
 * pitch, flags) for a sound the server sent: true when the program swallowed
 * it. As in Quakespasm-Spiked the volume is the wire's 0 to 255, the pitch
 * 100 and the flags the message's mask without its low byte, and `self` is
 * not set.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStartSoundPacket
 */
function csqcEventSound(
  entnum: number,
  channel: number,
  sample: string,
  volume: number,
  attenuation: number,
  origin: Float32Array,
  flags: number,
): boolean {
  if (csqcCanHook(csqc.event_sound) === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    prGlobalStruct().time = cl.time;
    if (csqc.player_localentnum >= 0) {
      qcvm.prGlobalsFloat[csqc.player_localentnum] = cl.viewentity;
    }
    prSetGlobalFloat(OFS_PARM0, entnum);
    prSetGlobalFloat(OFS_PARM1, channel);
    prSetGlobalInt(OFS_PARM2, prSetTempString(sample));
    prSetGlobalFloat(OFS_PARM3, volume);
    prSetGlobalFloat(OFS_PARM4, attenuation);
    vectorCopy(origin, prGlobalVector(OFS_PARM5));
    prSetGlobalFloat(OFS_PARM6, 100);
    prSetGlobalFloat(OFS_PARM7, flags);
    prSetGlobalFloat(OFS_RETURN, 0);
    csqcExecute(csqc.event_sound);
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * CSQC_ConsoleLink(text, info): a link of one of the program's consoles was
 * clicked; true when the program took it. Called from `con_input`, inside the
 * program, so the VM is already the client's.
 * @see FTEQW engine/client/pr_csqc.c CSQC_ConsoleLink
 */
function csqcConsoleLink(fnum: number, text: string, info: string): boolean {
  prSetGlobalInt(OFS_PARM0, prSetTempString(text));
  prSetGlobalInt(OFS_PARM1, prSetTempString(info));
  prSetGlobalFloat(OFS_RETURN, 0);
  csqcExecute(fnum);
  return prGlobalFloat(OFS_RETURN) !== 0;
}

/**
 * CSQC_InputEvent(type, key, unicode, 0) for a key press or release: true when
 * the program swallowed it. `unicode` is the character a press types, 0 for a
 * release or a key that types none; deviation: Quakespasm-Spiked always gives 0,
 * FTEQW gives the character, which csqctest's light editor reads to type a
 * value.
 * @see Quakespasm-Spiked Quake/keys.c CSQC_HandleKeyEvent
 * @see FTEQW engine/client/pr_csqc.c CSQC_KeyPress
 */
function csqcKeyEvent(down: boolean, key: number, unicode: number): boolean {
  if (csqcCanHook(csqc.inputevent) === false) return false;

  prSwitchQCVM(clQcvm);
  try {
    prSetGlobalFloat(OFS_PARM0, down ? CSIE_KEYDOWN : CSIE_KEYUP);
    // x: the key, y: its character
    for (let p = 1; p <= 3; p++) {
      const v = prGlobalVector(OFS_PARM0 + p * 3);
      v[0] = p === 1 ? keyNativeToQC(key) : p === 2 ? unicode : 0;
      v[1] = 0;
      v[2] = 0;
    }
    csqcConEvent(
      keyNativeToQC(key),
      0,
      () => csqcInfoKeyPress(down, () => csqcExecute(csqc.inputevent)),
    );
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * CSQC_Input_Frame: the move the client is about to send, in the program's
 * `input_*` globals, which it may change; what it leaves is the move. Full
 * programs only. Quakespasm-Spiked sets no `time` here and sends the view's
 * angles whatever the program makes of `input_angles`; deviation: both are
 * set, as FTEQW does, and the program's angles are sent.
 * @see Quakespasm-Spiked Quake/cl_input.c CL_SendMove
 * @see FTEQW engine/client/pr_csqc.c CSQC_Input_Frame
 */
function csqcInputFrame(cmd: InputCmd): void {
  if (csqcCanHook(csqc.input_frame) === false) return;

  prSwitchQCVM(clQcvm);
  try {
    csqcSetFrame();
    csqcInputToGlobals(cmd);
    csqcExecute(csqc.input_frame);
    csqcInputFromGlobals(cmd);
  } finally {
    prSwitchQCVM(null);
  }
}

const _cursor = new Float32Array(2);

/**
 * CSQC_InputEvent for the mouse (types 2 and 3): the move of the mouse in
 * counts, or the cursor in the 2D surface's own units (width and height are
 * the CSS size of the pointer's surface). True when the program swallowed it.
 * @see Quakespasm-Spiked Quake/in_sdl.c IN_MouseMove
 */
export function csqcMouseEvent(
  type: number,
  a: number,
  b: number,
  width = 0,
  height = 0,
): boolean {
  if (csqc.full === false || csqcCanHook(csqc.inputevent) === false) {
    return false;
  }

  if (type === CSIE_MOUSEABS) {
    if (width <= 0 || height <= 0) return false;
    _cursor[0] = (a * csqcDraw.drawGetVirtualWidth()) / width;
    _cursor[1] = (b * csqcDraw.drawGetVirtualHeight()) / height;
    a = _cursor[0];
    b = _cursor[1];
  }

  prSwitchQCVM(clQcvm);
  try {
    prSetGlobalFloat(OFS_PARM0, type);
    for (let p = 1; p <= 3; p++) {
      const v = prGlobalVector(OFS_PARM0 + p * 3);
      v[0] = p === 1 ? a : p === 2 ? b : 0;
      v[1] = 0;
      v[2] = 0;
    }
    csqcExecute(csqc.inputevent);
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

// the calls -- sbar.c Sbar_Draw and Sbar_IntermissionOverlay

/**
 * Whether the loaded program is the server's own (`csqcIsFull`), so it runs
 * as a full CSQC and not as the HUD set
 */
export function clCSQCIsFull(): boolean {
  return csqc.active === true && csqc.full === true && clQcvm.progs !== null;
}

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
  // Deviation: for every call, not only UpdateView's and the intermission's, so
  // that CSQC_DrawHud sees a cutscene and no old value
  csqcSetGlobal(csqc.intermission, cl.intermission);
  csqcSetGlobal(csqc.intermission_time, cl.completedTime);
  csqcSetCommandFrames();
  // Only the server's program is given the player's aim, which getproperty's
  // VF_CL_VIEWANGLES keeps from a HUD-only one; such a program keeps whatever
  // it holds. As in FTEQW, whose CSQC_FindGlobals unlinks view_angles for a
  // program without game access, and Quakespasm-Spiked, which sets it before
  // CSQC_UpdateView (SCR_UpdateScreen) but not CSQC_DrawHud (Sbar_Draw).
  if (csqc.full === true) csqcSetViewAngles(cl.viewangles);
  const g = prGlobalStruct();
  g.time = cl.time;
  g.frametime = hostTiming.hostFrametime;
  csqcSortFrags();
}

/** (virtsize, showscores), written again for each call */
function csqcSetDrawParms(showscores: boolean): void {
  const size = prGlobalVector(OFS_PARM0);
  size[0] = csqcDraw.drawGetVirtualWidth();
  size[1] = csqcDraw.drawGetVirtualHeight();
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
    csqcAreaSet();
    csqcSetDrawParms(showscores);
    csqcExecute(csqc.drawhud);
    if (drawscores !== 0 && menuOpen === false) {
      csqcSetDrawParms(showscores);
      csqcExecute(drawscores);
    }
    csqcAreaTake();
  } finally {
    prSwitchQCVM(null);
    csqcDraw.drawResetClipping(); // a clip area ends with the program's drawing
  }
  return drawscores !== 0;
}

/**
 * Whether CSQC_UpdateView (or CSQC_UpdateViewLoading, until signon ends)
 * draws the frame: the server's own program, with a world to draw and a call
 * possible now
 * @see Quakespasm-Spiked Quake/gl_screen.c SCR_UpdateScreen
 */
export function clCanUpdateCSQCView(): boolean {
  return csqc.updateview !== 0 && csqc.full && cl.worldmodel !== null &&
    clQcvm.progs !== null && csqcCanCall();
}

/**
 * Runs the frame's view in the program: CSQC_UpdateView(width, height, true),
 * which clears the scene, adds the engine's entities and renders it, then
 * draws its HUD. Check clCanUpdateCSQCView first. The frame's rest (the
 * engine's dialogs, centre print, console, menu) is the caller's.
 * @see Quakespasm-Spiked Quake/gl_screen.c SCR_UpdateScreen
 */
export function clUpdateCSQCView(): void {
  const loading = cls.signon !== SIGNONS && csqc.updateviewloading !== 0;

  prSwitchQCVM(clQcvm);
  csqcSetCanvas();
  try {
    csqcViewBeginFrame();
    csqcSetFrame();
    csqcAreaSet();
    try {
      prThreadsRun(); // before the parms, which a thread may overwrite
    } catch (e) {
      clClearCSProgs();
      throw e;
    }
    prSetGlobalFloat(OFS_PARM0, csqcDraw.drawGetVirtualWidth());
    prSetGlobalFloat(OFS_PARM1, csqcDraw.drawGetVirtualHeight());
    prSetGlobalFloat(OFS_PARM2, 1); // notmenu
    csqcExecute(loading ? csqc.updateviewloading : csqc.updateview);
    csqcAreaTake();
  } finally {
    csqcViewEndFrame();
    prSwitchQCVM(null);
    csqcDraw.drawResetClipping(); // a clip area ends with the program's drawing
    csqcDraw.drawSetCanvasScale(0);
  }
}

/** CSQC_DrawScores at intermission. Check clCanDrawCSQCScores first */
export function clDrawCSQCIntermission(showscores: boolean): void {
  prSwitchQCVM(clQcvm);
  try {
    csqcSetFrame();
    csqcAreaSet();
    csqcSetDrawParms(showscores);
    csqcExecute(csqc.drawscores);
    csqcAreaTake();
  } finally {
    prSwitchQCVM(null);
    csqcDraw.drawResetClipping();
  }
}

/**
 * Whether the loaded program came over the connection (csprogs_download.ts): the
 * server's code, which builtins that reach outside the VM treat as remote
 * whoever the server is
 */
export function csqcIsDownloaded(): boolean {
  return csqc.active === true && csqc.downloaded === true;
}
