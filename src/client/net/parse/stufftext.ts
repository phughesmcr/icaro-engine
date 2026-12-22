// Origin: WinQuake/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Ironwail Quake/cl_main.c; Quakespasm-Spiked Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_main.c
// svc_stufftext: whole lines to the command buffer, and Ironwail's stat lines
// and Quakespasm-Spiked's serverinfo lines.

import { MAX_CL_STATS } from "../../../sim/limits.ts";
import { MAX_SERVERINFO_STRING } from "../../../sim/serverinfo.ts";
import { infoSetKey } from "../../../console/info_string.ts";
import {
  cbufAddServerText,
  cbufAddText,
  cmdAliasExists,
  cmdFindCommand,
} from "../../../console/cmd.ts";
import { cvarFindVar } from "../../../console/cvar.ts";
import { cl, cls } from "../../session.ts";
import { SIGNONS } from "../../../host/client_port.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { clState } from "../../client_state.ts";
import { localServer } from "../../../host/local_server.ts";
import { qFloatToInt } from "../../../vm/qc_sprintf.ts";
import { netIsLocalClientSocket } from "../../../net/transports.ts";

// clParseStuffText
//
// QuakeSpasm/Ironwail: svc_stufftext text is held until a whole line has
// arrived, then each complete line goes to the command buffer. In id's C the
// text went straight to Cbuf_AddText, and Cbuf_Execute ran whatever was there,
// so a command split across two messages ran half-way. Ironwail's "//" and
// ProQuake handling is not ported: lines go to Cbuf_AddText as in id.
// The exceptions are Ironwail's "//st", "//sts" and "//v_water" and
// Quakespasm-Spiked's "//fullserverinfo" and "//svi" (clTakeServerLines),
// which only set client state and never reach the command
// buffer, from any server. Other "//" lines still do, where they are comments.
//
// Deviation (web-only): only the player's own local server is trusted. Lines
// from a remote host or a demo go to cbufAddServerText, which runs only the
// commands cmd.ts allows and keeps the cvars they change out of the saved
// config.
export let clStuffcmdbuf = "";
let clStuffcmdbufLocal = false; // whose text clStuffcmdbuf holds

/**
 * Web-only: whether stuffed text comes from this browser's own server, a
 * single-player game or a room it hosts, both reached over the loopback
 */
export function clStuffTextIsLocal(): boolean {
  return cls.demoplayback === false && localServer().active === true &&
    netIsLocalClientSocket(cls.netcon) === true;
}

/** @see Ironwail Quake/cl_parse.c CL_ParseStuffText */
export function clParseStuffText(msg: string): void {
  // a fragment never completes a line from another source
  const local = clStuffTextIsLocal();
  if (local !== clStuffcmdbufLocal) {
    clStuffcmdbuf = "";
    clStuffcmdbufLocal = local;
  }

  // q_strlcat into the 1024-byte cl.stuffcmdbuf truncates the same way
  clStuffcmdbuf = (clStuffcmdbuf + msg).substring(0, 1023);
  const end = clStuffcmdbuf.lastIndexOf("\n");
  if (end === -1) {
    return;
  }

  let text = clStuffcmdbuf.substring(0, end + 1);
  clStuffcmdbuf = clStuffcmdbuf.substring(end + 1);
  if (text.includes("//")) {
    text = clTakeServerLines(text);
    if (text.length === 0) {
      return;
    }
  }

  const csqc = clState.csqcParseStuffCmd;
  if (csqc === null) {
    clAddStuffedText(text, local);
    return;
  }

  // QSS runs each line as it is read and gives CSQC the ones nothing answers
  // to, so a line is queued before the next goes to the program, in order
  let queued = "";
  let pos = 0;
  while (pos < text.length) {
    const end = text.indexOf("\n", pos) + 1;
    const line = text.substring(pos, end);
    pos = end;
    if (clStuffLineIsKnown(line) === true) {
      queued += line;
      continue;
    }
    if (queued !== "") {
      clAddStuffedText(queued, local);
      queued = "";
    }
    if (csqc(line) === false) queued = line;
  }
  if (queued !== "") clAddStuffedText(queued, local);
}

function clAddStuffedText(text: string, local: boolean): void {
  if (local === true) {
    cbufAddText(text);
  } else {
    cbufAddServerText(text);
  }
}

/**
 * Whether a stuffed line starts with a command, cvar or alias, as QSS's
 * Cmd_ExecuteString finds one ("//" lines are tried without the slashes).
 * Not in C: the line isn't run here, the command buffer does.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStuffText
 */
function clStuffLineIsKnown(line: string): boolean {
  let start = 0;
  while (start < line.length && line.charCodeAt(start) <= 32) start++;
  if (line.startsWith("//", start)) start += 2;
  let end = start;
  while (end < line.length && line.charCodeAt(end) > 32 && line[end] !== ";") {
    end++;
  }
  const name = line.substring(start, end);
  if (name === "") return true; // nothing to run: not the program's either
  return cmdFindCommand(name) !== null || cmdAliasExists(name) ||
    cvarFindVar(name) !== null;
}

// clReadStatToken's token, and where it stopped
let clStatToken = "";
let clStatPos = 0;

/**
 * Reads the next token of a "//st" line from clStatPos into clStatToken,
 * and returns false at the end of the line. A quoted token may hold newlines,
 * as Ironwail's COM_Parse reads it. Deviation: Ironwail goes on to treat the
 * lines inside it as further stuffed lines; here they are only the string's.
 */
function clReadStatToken(text: string): boolean {
  let pos = clStatPos;
  while (
    pos < text.length && text[pos] !== "\n" && text.charCodeAt(pos) <= 32
  ) {
    pos++;
  }
  if (
    pos >= text.length || text[pos] === "\n" || text.startsWith("//", pos)
  ) {
    clStatPos = pos;
    return false;
  }

  if (text[pos] === '"') {
    let close = text.indexOf('"', pos + 1);
    let after = close + 1;
    if (close === -1) { // unterminated: the string ends with its line
      close = text.indexOf("\n", pos + 1);
      if (close === -1) close = text.length;
      after = close;
    }
    clStatToken = text.substring(pos + 1, close);
    clStatPos = after;
    return true;
  }

  const start = pos;
  while (pos < text.length && text.charCodeAt(pos) > 32) {
    pos++;
  }
  clStatToken = text.substring(start, pos);
  clStatPos = pos;
  return true;
}

/** C's atof, for what "%i" and "%g" write: exponents, inf and nan included */
function clStatValue(token: string): number {
  const value = parseFloat(token);
  if (!Number.isNaN(value)) return value;
  const lower = token.toLowerCase();
  if (lower.includes("nan")) return NaN;
  if (lower.startsWith("inf") || lower.startsWith("+inf")) return Infinity;
  if (lower.startsWith("-inf")) return -Infinity;
  return 0;
}

/**
 * Ironwail cl_main.c CL_SetStat_f ("st") and CL_SetStatString_f ("sts"):
 * pairs of a stat number and its value, the rest of the line.
 */
function clSetStatLine(text: string, isString: boolean): void {
  while (clReadStatToken(text)) {
    const num = clStatToken;
    if (!clReadStatToken(text)) return; // a number without a value
    const stnum = parseInt(num, 10) || 0; // atoi
    // Ironwail Host_Errors here too
    if (stnum < 0 || stnum >= MAX_CL_STATS) {
      clientHostCalls.hostError(
        (isString ? "CL_SetStatString_f" : "CL_SetStat_f") + ": stnum(" +
          stnum + ") >= MAX_CL_STATS",
      );
    }
    if (isString) {
      cl.statss[stnum] = clStatToken;
    } else {
      const value = clStatValue(clStatToken);
      cl.statsf[stnum] = value;
      cl.stats[stnum] = qFloatToInt(value);
    }
  }
}

/**
 * Ironwail cl_main.c V_Water_f, the argument of "//v_water": forces the
 * underwater sound filter on (nonzero) or off. Without one, nothing changes.
 */
function clSetWaterLine(text: string): void {
  if (clReadStatToken(text)) {
    cl.forceunderwater = (parseInt(clStatToken, 10) || 0) !== 0; // atoi
  }
}

/**
 * Quakespasm-Spiked's "//fullserverinfo" (the whole serverinfo, which
 * replaces the client's copy) and "//svi" (one key and its value).
 * @see Quakespasm-Spiked Quake/cl_main.c CL_ServerExtension_FullServerinfo_f
 * @see Quakespasm-Spiked Quake/cl_main.c CL_ServerExtension_ServerinfoUpdate_f
 */
function clSetServerinfoLine(text: string, update: boolean): void {
  const first = clReadStatToken(text) ? clStatToken : ""; // Cmd_Argv(1)
  if (update === false) {
    // Q_strncpy into the 8192-byte cl.serverinfo
    cl.serverinfo = first.substring(0, MAX_SERVERINFO_STRING - 1);
    clServerinfoChanged();
    return;
  }
  const value = clReadStatToken(text) ? clStatToken : "";
  cl.serverinfo = infoSetKey(
    cl.serverinfo,
    MAX_SERVERINFO_STRING,
    first,
    value,
  );
  clServerinfoChanged();
}

/**
 * CSQC_ServerInfoChanged for a change once the client has joined; before that
 * clCSQCSignonBegun makes the one call.
 * @see FTEQW engine/client/cl_main.c CL_CheckServerInfo
 */
function clServerinfoChanged(): void {
  if (cls.signon === SIGNONS && clState.csqcServerInfoChanged !== null) {
    clState.csqcServerInfoChanged();
  }
}

/**
 * Applies the "//st", "//sts" and "//v_water" lines of whole lines of stuffed
 * text and returns the rest, in order. Ironwail runs them as server commands
 * (Cmd_ExecuteString with src_server), so a ";" doesn't end one.
 */
function clTakeServerLines(text: string): string {
  let rest = "";
  let pos = 0;
  while (pos < text.length) {
    let end = text.indexOf("\n", pos);
    if (end === -1) end = text.length;

    if (text.startsWith("//", pos)) {
      clStatPos = pos + 2;
      if (clReadStatToken(text)) {
        const name = clStatToken.toLowerCase();
        if (name === "st" || name === "sts") {
          clSetStatLine(text, name === "sts");
          // a quoted string may have run past this line's end
          end = text.indexOf("\n", clStatPos);
          pos = end === -1 ? text.length : end + 1;
          continue;
        }
        if (name === "v_water") {
          clSetWaterLine(text);
          pos = end + 1;
          continue;
        }
        if (name === "fullserverinfo" || name === "svi") {
          clSetServerinfoLine(text, name === "svi");
          end = text.indexOf("\n", clStatPos);
          pos = end === -1 ? text.length : end + 1;
          continue;
        }
      }
    }

    rest += text.substring(pos, end + 1);
    pos = end + 1;
  }
  return rest;
}

// Ironwail clears cl.stuffcmdbuf with the rest of client_state_t
export function clClearStuffText(): void {
  clStuffcmdbuf = "";
}
