/**
 * C-API facade (`Cmd_*`, `Cbuf_*`): the command line and buffer accessors,
 * and the command system's functions from `cmd_system.ts`.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import { cmdState, LOCALCMD_SOURCE } from "./cmd_state.ts";
import { CMD_MARK_CSQC, CMD_MARK_SERVER } from "./cbuf.ts";

export {
  cbufAddText,
  cbufExecute,
  cbufInsertText,
  cmdAddCommand,
  cmdAliasExists,
  cmdClientNames,
  cmdExecuteString,
  cmdExists,
  cmdFindCommand,
  cmdForwardToServer,
  cmdFromServer,
  cmdInit,
  cmdRemoveCommand,
  cmdServerMayRun,
  cmdSetExecFilter,
  cmdSetLocalcmdHook,
  cmdSetQcConsoleHook,
  cmdTextSource,
} from "./cmd_system.ts";

/**
 * Resets the default command buffer and clears any pending `wait` (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cbuf_Init
 */
export function cbufInit(): void {
  cmdState.cbuf.init();
}

/**
 * Web-only: adds whole lines of text from a remote server (`svc_stufftext`), or
 * those the player's own server hands to the page (`source` LOCALCMD_SOURCE),
 * each marked so that only `SERVER_OK` commands and cvars run (`cmdServerMayRun`).
 */
export function cbufAddServerText(text: string, source?: string): void {
  cmdState.cbuf.addMarkedText(text, CMD_MARK_SERVER, source);
}

/**
 * Web-only: `cbufAddServerText` for a CSQC program's `localcmd` where the
 * server isn't the player's own: `"cmd"` runs too.
 */
export function cbufAddUntrustedQCText(text: string): void {
  cmdState.cbuf.addMarkedText(text, CMD_MARK_CSQC);
}

/** Web-only: drops the `localcmd` lines that haven't run yet, as their game has ended. */
export function cbufDropLocalcmd(): void {
  cmdState.cbuf.dropSource(LOCALCMD_SOURCE);
}

/** Web-only: true when no command text is waiting (`host.ts`, startup configs). */
export function cbufIsEmpty(): boolean {
  return cmdState.cbuf.isEmpty();
}

/**
 * Returns the number of tokens parsed from the current command line (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Argc
 */
export function cmdArgc(): number {
  return cmdState.line.argc;
}

/**
 * Returns token `arg` from the current command line, or `""` when out of range (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Argv
 */
export function cmdArgv(arg: number): string {
  return cmdState.line.argv(arg);
}

/**
 * Returns the raw argument string after the command name, or null if none (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Args
 */
export function cmdArgs(): string | null {
  return cmdState.line.args;
}

/**
 * Parses the given string into command line tokens (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_TokenizeString
 */
export function cmdTokenizeString(text: string): void {
  cmdState.line.tokenize(text);
}
