// Origin: FTEQW engine/client/pr_csqc.c; FTEQW engine/client/cl_parse.c
/**
 * The client program's view of the player and the page (PR 26 of the full
 * CSQC): the entry points FTEQW calls when something about the connection
 * changes (`CSQC_WorldLoaded`, `CSQC_PlayerInfoChanged`,
 * `CSQC_ServerInfoChanged`, `CSQC_RendererRestarted`, `CSQC_Parse_SetAngles`
 * and `GameCommand`, which the `cl_cmd` command calls), and the builtins
 * `getlocaluserinfo`, `setlocaluserinfo`, `clipboard_set`, `setwindowcaption`
 * and `CL_RotateMoves`.
 *
 * Deviations from FTEQW:
 * - NetQuake has no userinfo string. The local player's info is what the
 *   `name`, `color` and `rate` commands keep: `name`, `topcolor`,
 *   `bottomcolor`, `team` (the bottom colour plus one) and `rate`. A program
 *   that is the player's own files may set `name`, `topcolor`, `bottomcolor`
 *   and `rate` (through those commands, with what they ask of the server); a
 *   downloaded program may set none, and no program a key starting with `*`.
 * - `CSQC_ServerInfoChanged` (FTEQW's) runs when the signon is done and for
 *   each later `//svi` and `//fullserverinfo` line: Quakespasm-Spiked has
 *   no such entry point.
 * - `CSQC_Parse_SetAngles` is for the server's own program (as the other
 *   entry points that steer the game). Icaro's revision 9 turns the moves for
 *   a teleport itself (`clTeleportNote`), so on that connection
 *   `CL_RotateMoves` does nothing and returns 0: a program that rotates the
 *   moves for the same turn would turn them twice. The engine's own turn of
 *   the moves is made whatever the program answers.
 * - `clipboard_set` works only while a key press is handed to the program
 *   (`CSQC_InputEvent`), because the browser asks for a user gesture, and
 *   takes at most 16 KB. `setwindowcaption` is cut to 64 characters, with no
 *   control characters, and the title is put back when the program unloads.
 * - `con_*` and `CSQC_ConsoleLink` are `console.ts`, the blob forms of
 *   the info builtins `blob.ts`, `getlocationname` `location.ts`
 *   and `getplayerstat` `program.ts`. `CSIE_PASTE` is not built: FTEQW's code
 *   for it in the client program is commented out (its menu program's is
 *   live), so no client program has seen it.
 *
 * @module
 */

import { conPrintf } from "../../console/print.ts";
import { PROTOCOL_ICARO } from "../../net/protocol/protocol_defs.ts";
import { cmdAddCommand, cmdArgs, cmdRemoveCommand } from "../../console/cmd.ts";
import { cmdExecuteString } from "../../console/cmd.ts";
import {
  cvarSet,
  cvarVariableString,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { colorCvarValue } from "../../console/player_args.ts";
import { shellPort } from "../../platform/ports/shell_port.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  type Builtin,
  clQcvm,
  prGlobalFloat,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSwitchQCVM,
  qcvm,
} from "../../vm/progs.ts";
import { prGlobalString, prSetTempString } from "../../vm/progs_strings.ts";
import { clRotateMoves } from "../predict/prediction.ts";
import { clState } from "../client_state.ts";
import { cl, cls } from "../session.ts";

/** The most text `clipboard_set` takes */
const MAX_CLIPBOARD = 16384;
/** The longest window caption */
const MAX_CAPTION = 64;
/** The longest name the `name` command keeps */
const MAX_NAME = 15;

interface InfoState {
  worldloaded: number;
  playerinfo: number;
  serverinfo: number;
  rendererrestarted: number;
  gamecommand: number;
  parse_setangles: number;
  /** The program is the server's own */
  full: boolean;
  /** The program came over the connection */
  downloaded: boolean;
  /** A key press is being handed to the program */
  inKeyPress: boolean;
  /** The program set the window caption */
  captioned: boolean;
  execute: (fnum: number) => void;
  canHook: (fnum: number) => boolean;
}

const info: InfoState = {
  worldloaded: 0,
  playerinfo: 0,
  serverinfo: 0,
  rendererrestarted: 0,
  gamecommand: 0,
  parse_setangles: 0,
  full: false,
  downloaded: false,
  inKeyPress: false,
  captioned: false,
  execute: () => {},
  canHook: () => false,
};

const RENDERER_DESCRIPTION = "Icaro";

/**
 * Finds the entry points in the loaded program. `execute` runs one (and
 * unloads the program if it fails), `canHook` is whether the VM may be called.
 */
export function csqcInfoLoad(
  find: (name: string) => number,
  full: boolean,
  downloaded: boolean,
  execute: (fnum: number) => void,
  canHook: (fnum: number) => boolean,
): void {
  info.worldloaded = find("CSQC_WorldLoaded");
  info.playerinfo = find("CSQC_PlayerInfoChanged");
  info.serverinfo = find("CSQC_ServerInfoChanged");
  info.rendererrestarted = find("CSQC_RendererRestarted");
  info.gamecommand = find("GameCommand");
  info.parse_setangles = full ? find("CSQC_Parse_SetAngles") : 0;
  info.full = full;
  info.downloaded = downloaded;
  info.execute = execute;
  info.canHook = canHook;
  if (info.gamecommand !== 0) cmdAddCommand("cl_cmd", clCmdF);
  clState.csqcPlayerInfoChanged = info.playerinfo !== 0 ?
    csqcPlayerInfoChanged :
    null;
  clState.csqcServerInfoChanged = info.serverinfo !== 0 ?
    csqcServerInfoChanged :
    null;
  clState.csqcParseSetAngles = info.parse_setangles !== 0 ?
    csqcParseSetAngles :
    null;
}

/** Forgets the program's entry points, and puts the window title back */
export function csqcInfoClear(): void {
  if (info.gamecommand !== 0) cmdRemoveCommand("cl_cmd");
  info.worldloaded = info.playerinfo = info.serverinfo = 0;
  info.rendererrestarted = info.gamecommand = info.parse_setangles = 0;
  info.full = info.downloaded = info.inKeyPress = false;
  clState.csqcPlayerInfoChanged = null;
  clState.csqcServerInfoChanged = null;
  clState.csqcParseSetAngles = null;
  if (info.captioned) {
    info.captioned = false;
    shellPort.setTitle(null);
  }
}

// Calls an entry point with its arguments set by `args`; its answer
function call(fnum: number, args: (() => void) | null): boolean {
  if (info.canHook(fnum) === false) return false;
  prSwitchQCVM(clQcvm);
  try {
    if (args !== null) args();
    info.execute(fnum);
    return prGlobalFloat(OFS_RETURN) !== 0;
  } finally {
    prSwitchQCVM(null);
  }
}

/**
 * CSQC_RendererRestarted(string description) and CSQC_WorldLoaded(): after
 * CSQC_Init, as FTEQW's load runs them. The world is loaded by then (a program
 * is loaded for each level).
 * @see FTEQW engine/client/pr_csqc.c CSQC_RendererRestarted
 * @see FTEQW engine/client/pr_csqc.c CSQC_WorldLoaded
 */
export function csqcInfoStart(): void {
  // the program's VM is the active one while it loads: no switch
  if (info.rendererrestarted !== 0) {
    prSetGlobalInt(OFS_PARM0, prSetTempString(RENDERER_DESCRIPTION));
    info.execute(info.rendererrestarted);
  }
  if (info.worldloaded !== 0 && clQcvm.progs !== null) {
    info.execute(info.worldloaded);
  }
}

/**
 * CSQC_RendererRestarted(description): the render targets the program drew to
 * are gone (the graphics context came back). Called when the context is
 * restored; a program that loads is told by csqcInfoStart.
 * @see FTEQW engine/client/pr_csqc.c CSQC_RendererRestarted
 */
export function csqcRendererRestarted(): void {
  call(info.rendererrestarted, () => {
    prSetGlobalInt(OFS_PARM0, prSetTempString(RENDERER_DESCRIPTION));
  });
}

/**
 * clState.csqcPlayerInfoChanged: CSQC_PlayerInfoChanged(float player) when a
 * player's name or colours change (NetQuake's userinfo)
 * @see FTEQW engine/client/pr_csqc.c CSQC_PlayerInfoChanged
 */
function csqcPlayerInfoChanged(slot: number): void {
  call(info.playerinfo, () => prSetGlobalFloat(OFS_PARM0, slot));
}

/**
 * CSQC_ServerInfoChanged(): what serverkey answers changed. Called when the
 * signon is done (clCSQCSignonBegun) and when the server's rules change.
 * @see FTEQW engine/client/pr_csqc.c CSQC_ServerInfoChanged
 */
function csqcServerInfoChanged(): void {
  call(info.serverinfo, null);
}

/**
 * clState.csqcParseSetAngles: CSQC_Parse_SetAngles(vector newangle, float
 * wasdelta); true when the program set the view itself and the engine leaves
 * it. `angles` are the view's new angles, or the change when `wasdelta`.
 * @see FTEQW engine/client/pr_csqc.c CSQC_Parse_SetAngles
 */
function csqcParseSetAngles(
  angles: ArrayLike<number>,
  wasdelta: boolean,
): boolean {
  return call(info.parse_setangles, () => {
    const v = prGlobalVector(OFS_PARM0);
    v[0] = angles[0];
    v[1] = angles[1];
    v[2] = angles[2];
    prSetGlobalFloat(OFS_PARM1, wasdelta ? 1 : 0);
  });
}

/**
 * cl_cmd <text>: GameCommand(text), the program's own console command, as
 * FTEQW's and DarkPlaces'
 * @see FTEQW engine/client/pr_csqc.c CSQC_GameCommand_f
 */
function clCmdF(): void {
  call(info.gamecommand, () => {
    prSetGlobalInt(OFS_PARM0, prSetTempString(cmdArgs() ?? ""));
  });
}

/**
 * Runs `fn` while a key press is handed to the program: the one time
 * `clipboard_set` is allowed
 */
export function csqcInfoKeyPress<T>(down: boolean, fn: () => T): T {
  const was = info.inKeyPress;
  info.inKeyPress = down;
  try {
    return fn();
  } finally {
    info.inKeyPress = was;
  }
}

// the player's own info

/** The value of a local userinfo key, or "" for one NetQuake doesn't have */
export function csqcLocalInfo(key: string): string {
  switch (key) {
    case "name":
      return cvarVariableString("_cl_name");
    case "topcolor":
      return String(colorCvarValue(cvarVariableString("topcolor")));
    case "bottomcolor":
      return String(colorCvarValue(cvarVariableString("bottomcolor")));
    case "team":
      return String(colorCvarValue(cvarVariableString("bottomcolor")) + 1);
    case "rate":
      return String(cvarVariableValue("_cl_rate") | 0);
    default:
      return "";
  }
}

/**
 * string(float seat, string key) getlocaluserinfo
 * @see FTEQW engine/client/pr_csqc.c PF_cl_getlocaluserinfo
 */
function pfGetlocaluserinfo(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(csqcLocalInfo(prGlobalString(OFS_PARM1))),
  );
}

// a name that the `name` command takes whole: no quote, semicolon or control
// character in it, and no longer than it keeps
function cleanName(value: string): string {
  let out = "";
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    if (c < 32 || c === 127 || ch === '"' || ch === ";" || ch === "\\") {
      continue;
    }
    if (out.length >= MAX_NAME) break;
    out += ch;
  }
  return out;
}

// a colour or rate: digits only, as a number
function cleanNumber(value: string): number | null {
  return /^\s*\d{1,5}\s*$/.test(value) ? parseInt(value, 10) : null;
}

/**
 * Whether a program may set a local userinfo key: those NetQuake keeps, never
 * one that starts with `*`, and none for a downloaded program (the server's
 * code, not the player's)
 */
function mayChange(key: string): boolean {
  if (info.downloaded || key.startsWith("*")) return false;
  return key === "name" || key === "topcolor" || key === "bottomcolor" ||
    key === "rate";
}

/**
 * void(float seat, string key, string value) setlocaluserinfo. The commands
 * `name`, `color` and `rate` do the work, as the player typing them would; a
 * key or value they would not take is ignored.
 * @see FTEQW engine/client/pr_csqc.c PF_cl_setlocaluserinfo
 */
function pfSetlocaluserinfo(): void {
  csqcSetLocalInfo(prGlobalString(OFS_PARM1), prGlobalString(OFS_PARM2));
}

/**
 * Sets a local userinfo key as `setlocaluserinfo` does, and its blob form
 * (`setlocaluserinfoblob`) with the bytes as text.
 */
export function csqcSetLocalInfo(rawKey: string, value: string): void {
  const key = rawKey.toLowerCase();
  if (mayChange(key) === false) {
    conPrintf('setlocaluserinfo: "%s" can\'t be set by the program\n', key);
    return;
  }
  switch (key) {
    case "name": {
      const name = cleanName(value);
      if (name !== "") cmdExecuteString('name "' + name + '"');
      break;
    }
    case "topcolor": {
      const n = cleanNumber(value);
      if (n !== null) cvarSet("topcolor", String(n));
      break;
    }
    case "bottomcolor": {
      const n = cleanNumber(value);
      if (n !== null) cvarSet("bottomcolor", String(n));
      break;
    }
    case "rate": {
      const n = cleanNumber(value);
      if (n !== null) cmdExecuteString("rate " + n);
      break;
    }
  }
}

// the page

/**
 * void(string text) clipboard_set: only while a key press is handed to the
 * program (the browser asks for a gesture), and at most 16 KB. The program
 * can't read the clipboard.
 * @see FTEQW engine/client/pr_csqc.c PF_cl_clipboard_set
 */
function pfClipboardSet(): void {
  if (info.inKeyPress === false) {
    conPrintf("clipboard_set: only from a key press\n");
    return;
  }
  const text = prGlobalString(OFS_PARM0);
  if (text.length > MAX_CLIPBOARD) {
    conPrintf("clipboard_set: too much text\n");
    return;
  }
  shellPort.setClipboard(text);
}

/**
 * void(string caption) setwindowcaption: the page's title, with no control
 * characters, 64 characters at most; "" puts the title back
 * @see FTEQW engine/client/pr_csqc.c PF_cl_setwindowcaption
 */
function pfSetwindowcaption(): void {
  let caption = "";
  for (const ch of prGlobalString(OFS_PARM0)) {
    const c = ch.codePointAt(0)!;
    if (c < 32 || c === 127) continue;
    if (caption.length + ch.length > MAX_CAPTION) break;
    caption += ch;
  }
  if (caption === "") {
    info.captioned = false;
    shellPort.setTitle(null);
    return;
  }
  info.captioned = true;
  shellPort.setTitle(caption);
}

/**
 * float(vector rotation, optional float seat) CL_RotateMoves #638. 1 when it
 * turned the moves, 0 when it did not (see the file's deviations).
 * @see FTEQW engine/client/pr_csqc.c PF_cl_RotateMoves
 */
function pfClRotatemoves(): void {
  const seat = qcvm.prArgc > 1 ? Math.trunc(prGlobalFloat(OFS_PARM1)) : 0;
  if (
    seat !== 0 || (cl.protocol === PROTOCOL_ICARO && cls.demoplayback === false)
  ) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }
  clRotateMoves(prGlobalVector(OFS_PARM0));
  prSetGlobalFloat(OFS_RETURN, 1);
}

/** The builtins this file adds: name, function and number (0: by name) */
export const csqcInfoRows: [string, Builtin, number][] = [
  ["getlocaluserinfo", pfGetlocaluserinfo, 0],
  ["setlocaluserinfo", pfSetlocaluserinfo, 0],
  ["clipboard_set", pfClipboardSet, 0],
  ["setwindowcaption", pfSetwindowcaption, 0],
  ["CL_RotateMoves", pfClRotatemoves, 638],
];
