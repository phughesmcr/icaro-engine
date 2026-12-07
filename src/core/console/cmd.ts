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
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import { STORAGE_RegisterPort } from "../../platform/userdata_port.ts";
import {
  type cmd_function_t,
  type cmd_source_t,
  type CmdExecutionContext,
  src_client,
  src_command,
  type xcommand_t,
} from "./cmd_state.ts";
import {
  type CbufRunLine,
  CMD_MARK_CSQC,
  CMD_MARK_SERVER,
  CommandBuffer,
} from "./cbuf.ts";
import { CommandLine } from "./cmd_args.ts";
import { type CmdExecFilter, CommandSystem } from "./cmd_system.ts";
import { defaultConsole } from "./console_system.ts";

export {
  type cmd_source_t,
  type CmdExecFilter,
  type CmdExecutionContext,
  CommandBuffer,
  CommandLine,
  CommandSystem,
  src_client,
  src_command,
  type TrustFlags,
};

/** Resets the default command buffer and clears any pending `wait` (WinQuake `cmd.c`). */
export function Cbuf_Init(): void {
  defaultConsole.cmds.cbuf.init();
}

/**
 * Adds command text at the end of the buffer. `source` is Icaro's addition:
 * the file the text is from, if any.
 */
export function Cbuf_AddText(text: string, source = "console"): void {
  defaultConsole.cmds.cbuf.addText(text, source);
}

/**
 * Web-only: adds whole lines of text from a remote server (`svc_stufftext`),
 * each marked so that only `SERVER_OK` commands and cvars run (`Cmd_ServerMayRun`).
 */
export function Cbuf_AddServerText(text: string): void {
  defaultConsole.cmds.cbuf.addMarkedText(text, CMD_MARK_SERVER);
}

/**
 * Web-only: `Cbuf_AddServerText` for a CSQC program's `localcmd` where the
 * server isn't the player's own: `"cmd"` runs too (`docs/design/csqc-design-2026-12.md`).
 */
export function Cbuf_AddUntrustedQCText(text: string): void {
  defaultConsole.cmds.cbuf.addMarkedText(text, CMD_MARK_CSQC);
}

/**
 * Adds command text immediately after the current command and appends a `\n`.
 * Without `source`, inherits the running command's text source (an alias expansion).
 */
export function Cbuf_InsertText(text: string, source?: string): void {
  defaultConsole.cmds.insertText(text, source);
}

/** Web-only: true when no command text is waiting (`host.ts`, startup configs). */
export function Cbuf_IsEmpty(): boolean {
  return defaultConsole.cmds.cbuf.isEmpty();
}

/** Causes execution of the remainder of the command buffer to wait a frame. */
export function Cbuf_Wait(): void {
  defaultConsole.cmds.cbuf.wait();
}

/** Executes queued commands from the command buffer (WinQuake `cmd.c`). */
export function Cbuf_Execute(runLine?: CbufRunLine): void {
  defaultConsole.cmds.cbufExecute(runLine);
}

/** Web-only: whether the command running now came from a remote server. */
export function Cmd_FromServer(): boolean {
  return defaultConsole.cmds.fromServer();
}

/**
 * Web-only: who the command running now came from, as `cvar_t.source` records
 * it: `"stuffcmd"` for a remote server's, else the file `exec` read it from,
 * else `"console"`.
 */
export function Cmd_TextSource(): string {
  return defaultConsole.cmds.textSource();
}

/** Returns the number of tokens parsed from the current command line (WinQuake `cmd.c`). */
export function Cmd_Argc(): number {
  return defaultConsole.cmds.line.argc;
}

/** Returns token `arg` from the current command line, or `""` when out of range (WinQuake `cmd.c`). */
export function Cmd_Argv(arg: number): string {
  return defaultConsole.cmds.line.argv(arg);
}

/** Returns the raw argument string after the command name, or null if none (WinQuake `cmd.c`). */
export function Cmd_Args(): string | null {
  return defaultConsole.cmds.line.args;
}

/** Parses the given string into command line tokens (WinQuake `cmd.c`). */
export function Cmd_TokenizeString(text: string): void {
  defaultConsole.cmds.line.tokenize(text);
}

/**
 * Returns the position (1 to `argc - 1`) in the command's argument list where
 * `parm` appears, or 0 if not present (WinQuake `cmd.c`).
 */
export function Cmd_CheckParm(parm: string | null): number {
  return defaultConsole.cmds.line.checkParm(parm);
}

/** Returns true if a command with the exact name `cmd_name` is registered (WinQuake `cmd.c`). */
export function Cmd_Exists(cmd_name: string): boolean {
  return defaultConsole.cmds.exists(cmd_name);
}

/**
 * Web-only: the names of the commands registered with `CLIENT_OK` (read-only;
 * `sv_user.ts` `SV_ClientCommandAllowed` matches them as prefixes).
 */
export function Cmd_ClientNames(): readonly string[] {
  return defaultConsole.cmds.clientNames();
}

/**
 * Registers the command system's commands. `defaultCfg` is the game's fallback
 * `default.cfg` (`GameModule.defaultCfg`), run by `exec default.cfg` when no
 * pak has one (Icaro addition to WinQuake `cmd.c`).
 */
export function Cmd_Init(defaultCfg: string | null = null): void {
  defaultConsole.cmds.init(defaultCfg);
}

/**
 * Registers a console command. `flags` (web-only, default 0: untrusted) says
 * who other than the player may run it: `SERVER_OK` and `CLIENT_OK`.
 */
export function Cmd_AddCommand(
  cmd_name: string,
  fn: xcommand_t | null,
  flags: TrustFlags = 0,
): void {
  defaultConsole.cmds.addCommand(cmd_name, fn, flags);
}

/**
 * Not in C: removes a command a CSQC program registered (`cl_csqc.ts`). Only
 * one with no flags: `CLIENT_OK` names are also listed apart.
 */
export function Cmd_RemoveCommand(cmd_name: string): void {
  defaultConsole.cmds.removeCommand(cmd_name);
}

/**
 * Web-only: whether a remote server's stuffcmd may run `name`, a command or a
 * cvar (`SERVER_OK`).
 */
export function Cmd_ServerMayRun(name: string): boolean {
  return defaultConsole.cmds.serverMayRun(name);
}

/**
 * Ironwail's `Cmd_FindCommand` (`cmd.c`): the command with this name, matched
 * case-insensitively, or null. id's `Cmd_Exists` matches case.
 */
export function Cmd_FindCommand(cmd_name: string): cmd_function_t | null {
  return defaultConsole.cmds.findCommand(cmd_name);
}

/**
 * Ironwail's `Cmd_AliasExists` (`cmd.c`): whether an alias has this name,
 * matched case-insensitively.
 */
export function Cmd_AliasExists(aliasname: string): boolean {
  return defaultConsole.cmds.aliasExists(aliasname);
}

/**
 * Returns the most recently registered command whose name starts with `partial`,
 * or null if none matches (WinQuake `cmd.c` `Cmd_CompleteCommand`).
 */
export function Cmd_CompleteCommand(partial: string): string | null {
  return defaultConsole.cmds.completeCommand(partial);
}

/**
 * Tokenizes and executes a single command line as a command, alias, or cvar
 * (WinQuake / QuakeSpasm `cmd.c` `Cmd_ExecuteString`).
 */
export function Cmd_ExecuteString(
  text: string,
  src: cmd_source_t = src_command,
  ctx?: Partial<CmdExecutionContext>,
): void {
  defaultConsole.cmds.executeString(text, src, ctx);
}

/** Web-only: registers a filter (`host.ts`) that injects web defaults and saved configs into `exec`. */
export function Cmd_SetExecFilter(filter: CmdExecFilter | null): void {
  defaultConsole.cmds.setExecFilter(filter);
}

/** Sends the entire command line over to the server (WinQuake `cmd.c`). */
export function Cmd_ForwardToServer(): void {
  defaultConsole.cmds.forwardToServer();
}

INPUT_RegisterPort({
  cbufAddText: Cbuf_AddText,
  cmdAddCommand: Cmd_AddCommand,
  cmdArgc: Cmd_Argc,
  cmdArgv: Cmd_Argv,
});

STORAGE_RegisterPort({
  cbufAddText: Cbuf_AddText,
  cmdAddCommand: Cmd_AddCommand,
});
