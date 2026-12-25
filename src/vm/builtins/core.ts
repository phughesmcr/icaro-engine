/**
 * The QuakeC builtins Ironwail (3fa96fe) gives to both its server and client
 * VMs (PF_BOTH in pr_builtindefs), with what they need: the ones that are none
 * of math.ts, strings.ts, tokenize.ts, cvars.ts or extensions.ts, and the
 * helpers those share. None of them acts on the world or on clients; what they
 * keep (tokens, temp and zoned strings) and the edicts etos numbers are the
 * active VM's (progs.ts). The builtin table is
 * src/server/builtins/server_builtins.ts and the server-only builtins are in
 * src/server/builtins/; the client may not import them.
 *
 * Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Ironwail Quake/pr_exec.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/common.c
 *
 * @module
 */

import { conDPrintf, conPrintf } from "../../console/print.ts";
import {
  locFormat,
  locGetString,
  locHasPlaceholders,
} from "../../console/loc.ts";
import { OFS_PARM0, OFS_RETURN } from "../opcodes.ts";
import { prSetGlobalFloat, qcvm } from "../progs.ts";
import { prGlobalString } from "../progs_strings.ts";
import { prRunError } from "../exec.ts";
import {
  cbufAddText,
  cmdAliasExists,
  cmdFindCommand,
} from "../../console/cmd.ts";
import { LOCALCMD_SOURCE } from "../../console/cmd_state.ts";
import { cvarFindVar } from "../../console/cvar.ts";

/** Ironwail's MAX_BUILTINS: the size of a builtin table. */
export const MAX_BUILTINS = 1280;

// BUILT-IN FUNCTIONS

// Ironwail pr_cmds.c PF_GetStringArg: argument idx after the format string,
// localized
/** @see QuakeSpasm Quake/pr_cmds.c PF_GetStringArg */
function pfGetStringArg(idx: number, offset: number): string {
  idx += offset;
  if (idx < 0 || idx >= qcvm.prArgc) {
    return "";
  }
  return locGetString(prGlobalString(OFS_PARM0 + idx * 3));
}

// Ironwail's PF_VarString: resolves 2021 rerelease "$key" strings, and fills
// "{}"/"{N}" placeholders in a localized format string with the arguments that
// follow it. With no localization loaded it only concatenates, as WinQuake.
/** @see WinQuake/pr_cmds.c PF_VarString */
export function pfVarString(first: number): string {
  if (first >= qcvm.prArgc) {
    return "";
  }

  const format = locGetString(prGlobalString(OFS_PARM0 + first * 3));
  if (locHasPlaceholders(format)) {
    return locFormat(format, pfGetStringArg, first + 1);
  }

  // Use array.join() instead of string concatenation to avoid O(n²) allocations
  const parts = [format];
  for (let i = first + 1; i < qcvm.prArgc; i++) {
    parts.push(locGetString(prGlobalString(OFS_PARM0 + i * 3)));
  }

  return parts.join("");
}

/**
 * break()
 * @see WinQuake/pr_cmds.c PF_break
 */
export function pfBreak(): void {
  conPrintf("break statement\n");
  // In C this dumps to debugger; in JS we just log
  // deno-lint-ignore no-debugger
  debugger;
}

/**
 * Sends text to the server's command buffer
 *
 * localcmd (string)
 * @see WinQuake/pr_cmds.c PF_localcmd
 */
export function pfLocalcmd(): void {
  const str = prGlobalString(OFS_PARM0);
  cbufAddText(str, LOCALCMD_SOURCE);
}

/** @see WinQuake/pr_cmds.c PF_dprint */
export function pfDprint(): void {
  conDPrintf("%s", pfVarString(0));
}

/** @see WinQuake/pr_cmds.c PF_traceon */
export function pfTraceon(): void {
  qcvm.prTrace = true;
}

/** @see WinQuake/pr_cmds.c PF_traceoff */
export function pfTraceoff(): void {
  qcvm.prTrace = false;
}

// Ironwail's Con_Warning and Con_DWarning
export function pfWarning(msg: string): void {
  conPrintf("%s", "Warning: " + msg);
}

export function pfDWarning(msg: string): void {
  conDPrintf("%s", "Warning: " + msg);
}

/**
 * float(string name) checkcommand = #294: 1 for a command, 2 for an alias, 3
 * for a cvar, 0 for none. Commands and aliases match case-insensitively, as
 * Ironwail's Cmd_Exists and Cmd_AliasExists.
 * @see Ironwail Quake/pr_cmds.c PF_checkcommand
 */
export function pfCheckcommand(): void {
  const name = prGlobalString(OFS_PARM0);
  if (cmdFindCommand(name) !== null) {
    prSetGlobalFloat(OFS_RETURN, 1);
  } else if (cmdAliasExists(name)) {
    prSetGlobalFloat(OFS_RETURN, 2);
  } else if (cvarFindVar(name) !== null) {
    prSetGlobalFloat(OFS_RETURN, 3);
  } else {
    prSetGlobalFloat(OFS_RETURN, 0);
  }
}

/**
 * void(string s, ...) print = #339: to the console, developer or not
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_print
 */
export function pfPrint(): void {
  for (let i = 0; i < qcvm.prArgc; i++) {
    conPrintf("%s", prGlobalString(OFS_PARM0 + i * 3));
  }
}

/** @see WinQuake/pr_cmds.c PF_Fixme */
export function pfFixme(): void {
  prRunError("unimplemented builtin");
}
