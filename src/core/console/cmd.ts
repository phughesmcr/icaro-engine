/**
 * Thin C-API facade (`Cmd_*`, `Cbuf_*`) delegating to `defaultConsole.cmds`
 * (`console_system.ts`) and registering command hooks on the input and storage
 * platform ports.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import type { TrustFlags } from "../../platform/trust.ts";
import { inputRegisterPort } from "../../platform/ports/input_port.ts";
import { storageRegisterPort } from "../../platform/ports/userdata_port.ts";
import {
  type CmdExecutionContext,
  type CmdFunction,
  type CmdSource,
  srcCommand,
  type XCommand,
} from "./cmd_state.ts";
import { type CbufRunLine, CMD_MARK_CSQC, CMD_MARK_SERVER } from "./cbuf.ts";
import type { CmdExecFilter } from "./cmd_system.ts";
import { defaultConsole } from "./console_system.ts";

/**
 * Resets the default command buffer and clears any pending `wait` (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cbuf_Init
 */
export function cbufInit(): void {
  defaultConsole.cmds.cbuf.init();
}

/**
 * Adds command text at the end of the buffer. `source` is Icaro's addition:
 * the file the text is from, if any.
 * @see WinQuake/cmd.c Cbuf_AddText
 */
export function cbufAddText(text: string, source = "console"): void {
  defaultConsole.cmds.cbuf.addText(text, source);
}

/**
 * Web-only: adds whole lines of text from a remote server (`svc_stufftext`),
 * each marked so that only `SERVER_OK` commands and cvars run (`cmdServerMayRun`).
 */
export function cbufAddServerText(text: string): void {
  defaultConsole.cmds.cbuf.addMarkedText(text, CMD_MARK_SERVER);
}

/**
 * Web-only: `cbufAddServerText` for a CSQC program's `localcmd` where the
 * server isn't the player's own: `"cmd"` runs too (`docs/design/csqc-design-2026-12.md`).
 */
export function cbufAddUntrustedQCText(text: string): void {
  defaultConsole.cmds.cbuf.addMarkedText(text, CMD_MARK_CSQC);
}

/**
 * Adds command text immediately after the current command and appends a `\n`.
 * Without `source`, inherits the running command's text source (an alias expansion).
 * @see WinQuake/cmd.c Cbuf_InsertText
 */
export function cbufInsertText(text: string, source?: string): void {
  defaultConsole.cmds.insertText(text, source);
}

/** Web-only: true when no command text is waiting (`host.ts`, startup configs). */
export function cbufIsEmpty(): boolean {
  return defaultConsole.cmds.cbuf.isEmpty();
}

/**
 * Executes queued commands from the command buffer (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cbuf_Execute
 */
export function cbufExecute(runLine?: CbufRunLine): void {
  defaultConsole.cmds.cbufExecute(runLine);
}

/** Web-only: whether the command running now came from a remote server. */
export function cmdFromServer(): boolean {
  return defaultConsole.cmds.fromServer();
}

/**
 * Web-only: who the command running now came from, as `Cvar.source` records
 * it: `"stuffcmd"` for a remote server's, else the file `exec` read it from,
 * else `"console"`.
 */
export function cmdTextSource(): string {
  return defaultConsole.cmds.textSource();
}

/**
 * Returns the number of tokens parsed from the current command line (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Argc
 */
export function cmdArgc(): number {
  return defaultConsole.cmds.line.argc;
}

/**
 * Returns token `arg` from the current command line, or `""` when out of range (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Argv
 */
export function cmdArgv(arg: number): string {
  return defaultConsole.cmds.line.argv(arg);
}

/**
 * Returns the raw argument string after the command name, or null if none (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Args
 */
export function cmdArgs(): string | null {
  return defaultConsole.cmds.line.args;
}

/**
 * Parses the given string into command line tokens (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_TokenizeString
 */
export function cmdTokenizeString(text: string): void {
  defaultConsole.cmds.line.tokenize(text);
}

/**
 * Returns the position (1 to `argc - 1`) in the command's argument list where
 * `parm` appears, or 0 if not present (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_CheckParm
 */
export function cmdCheckParm(parm: string | null): number {
  return defaultConsole.cmds.line.checkParm(parm);
}

/**
 * Returns true if a command with the exact name `cmdName` is registered (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Exists
 */
export function cmdExists(cmdName: string): boolean {
  return defaultConsole.cmds.exists(cmdName);
}

/**
 * Web-only: the names of the commands registered with `CLIENT_OK` (read-only;
 * `sv_user.ts` `svClientCommandAllowed` matches them as prefixes).
 */
export function cmdClientNames(): readonly string[] {
  return defaultConsole.cmds.clientNames();
}

/**
 * Registers the command system's commands. `defaultCfg` is the game's fallback
 * `default.cfg` (`GameModule.defaultCfg`), run by `exec default.cfg` when no
 * pak has one (Icaro addition to WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_Init
 */
export function cmdInit(defaultCfg: string | null = null): void {
  defaultConsole.cmds.init(defaultCfg);
}

/**
 * Registers a console command. `flags` (web-only, default 0: untrusted) says
 * who other than the player may run it: `SERVER_OK` and `CLIENT_OK`.
 * @see WinQuake/cmd.c Cmd_AddCommand
 */
export function cmdAddCommand(
  cmdName: string,
  fn: XCommand | null,
  flags: TrustFlags = 0,
  qcInterceptable = false,
): void {
  defaultConsole.cmds.addCommand(cmdName, fn, flags, qcInterceptable);
}

/**
 * Not in C: sets the client program's CSQC_ConsoleCommand, which a command
 * added with `qcInterceptable` is offered first (null: none).
 * @see Quakespasm-Spiked Quake/cmd.c Cmd_ExecuteString
 */
export function cmdSetQcConsoleHook(
  hook: ((text: string) => boolean) | null,
): void {
  defaultConsole.cmds.setQcConsoleHook(hook);
}

/**
 * Not in C: removes a command a CSQC program registered (`cl_csqc.ts`). Only
 * one with no flags: `CLIENT_OK` names are also listed apart.
 * @see Ironwail Quake/cmd.c Cmd_RemoveCommand
 */
export function cmdRemoveCommand(cmdName: string): void {
  defaultConsole.cmds.removeCommand(cmdName);
}

/**
 * Web-only: whether a remote server's stuffcmd may run `name`, a command or a
 * cvar (`SERVER_OK`).
 */
export function cmdServerMayRun(name: string): boolean {
  return defaultConsole.cmds.serverMayRun(name);
}

/**
 * Ironwail's `Cmd_FindCommand` (`cmd.c`): the command with this name, matched
 * case-insensitively, or null. id's `Cmd_Exists` matches case.
 * @see Ironwail Quake/cmd.c Cmd_FindCommand
 */
export function cmdFindCommand(cmdName: string): CmdFunction | null {
  return defaultConsole.cmds.findCommand(cmdName);
}

/**
 * Ironwail's `Cmd_AliasExists` (`cmd.c`): whether an alias has this name,
 * matched case-insensitively.
 * @see Ironwail Quake/cmd.c Cmd_AliasExists
 */
export function cmdAliasExists(aliasname: string): boolean {
  return defaultConsole.cmds.aliasExists(aliasname);
}

/**
 * Returns the most recently registered command whose name starts with `partial`,
 * or null if none matches (WinQuake `cmd.c` `Cmd_CompleteCommand`).
 * @see WinQuake/cmd.c Cmd_CompleteCommand
 */
export function cmdCompleteCommand(partial: string): string | null {
  return defaultConsole.cmds.completeCommand(partial);
}

/**
 * Tokenizes and executes a single command line as a command, alias, or cvar
 * (WinQuake / QuakeSpasm `cmd.c` `Cmd_ExecuteString`).
 * @see WinQuake/cmd.c Cmd_ExecuteString
 */
export function cmdExecuteString(
  text: string,
  src: CmdSource = srcCommand,
  ctx?: Partial<CmdExecutionContext>,
): void {
  defaultConsole.cmds.executeString(text, src, ctx);
}

/** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
export function cmdSetExecFilter(filter: CmdExecFilter | null): void {
  defaultConsole.cmds.setExecFilter(filter);
}

/**
 * Sends the entire command line over to the server (WinQuake `cmd.c`).
 * @see WinQuake/cmd.c Cmd_ForwardToServer
 */
export function cmdForwardToServer(): void {
  defaultConsole.cmds.forwardToServer();
}

inputRegisterPort({
  cbufAddText,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
});

storageRegisterPort({
  cbufAddText,
  cmdAddCommand,
});
