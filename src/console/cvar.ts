/**
 * Thin C-API facade (`Cvar_*`) delegating to `defaultConsole.cvars`
 * (`console_system.ts`) and registering cvar hooks on the input and storage
 * platform ports.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import type { CmdAddCommand, CmdExecutionContext } from "./cmd_state.ts";
import {
  Cvar,
  type CvarCompletion,
  type CvarSetOptions,
} from "./cvar_registry.ts";
import { type CvarDesc } from "../platform/vid_state.ts";
import { defaultConsole } from "./console_system.ts";

/** Registers or clears the callback used to broadcast `server`-flagged cvar changes to clients. */
export function cvarSetServerBroadcast(
  fn: ((msg: string) => void) | null,
): void {
  defaultConsole.cvars.setServerBroadcast(fn);
}

/** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`edict.ts`). */
export function cvarSetAutocvarCallback(
  fn: ((variable: Cvar) => void) | null,
): void {
  defaultConsole.cvars.setAutocvarCallback(fn);
}

/**
 * Web-only: registers or clears the callback invoked when any cvar's value
 * changes (the server Worker's cvar mirror).
 */
export function cvarSetChangeListener(
  fn: ((variable: Cvar) => void) | null,
): void {
  defaultConsole.cvars.setChangeListener(fn);
}

/**
 * Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`).
 * @see WinQuake/cvar.c Cvar_FindVar
 */
export function cvarFindVar(varName: string): Cvar | null {
  return defaultConsole.cvars.findVar(varName);
}

/**
 * Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`).
 * @see WinQuake/cvar.c Cvar_VariableValue
 */
export function cvarVariableValue(varName: string): number {
  return defaultConsole.cvars.variableValue(varName);
}

/**
 * Returns a cvar's string value, or `""` if not registered (WinQuake `cvar.c`).
 * @see WinQuake/cvar.c Cvar_VariableString
 */
export function cvarVariableString(varName: string): string {
  return defaultConsole.cvars.variableString(varName);
}

/**
 * Ironwail: sets the function that lists a cvar's values for console tab
 * completion.
 * @see Ironwail Quake/cvar.c Cvar_SetCompletion
 */
export function cvarSetCompletion(
  variable: Cvar,
  func: CvarCompletion,
): void {
  defaultConsole.cvars.setCompletion(variable, func);
}

/**
 * Web-only: puts back every cvar a remote server changed, and forgets which of
 * its blocked lines printed a notice (`clDisconnect`).
 */
export function cvarRestoreServerChanges(): void {
  defaultConsole.cvars.restoreServerChanges();
  defaultConsole.cmds.forgetBlockedServerNames();
}

/**
 * Web-only: sets a cvar for a remote server outside the command buffer (CSQC
 * `cvar_set`), allowing only `SERVER_OK` cvars without saving them.
 */
export function cvarSetFromServer(varName: string, value: string): void {
  defaultConsole.cvars.setFromServer(varName, value);
}

/**
 * Updates a registered cvar's string and parsed numeric value (WinQuake
 * `cvar.c` `Cvar_Set`).
 * @see WinQuake/cvar.c Cvar_Set
 */
export function cvarSet(
  varName: string,
  value: string,
  options?: CvarSetOptions,
): void {
  defaultConsole.cvars.set(varName, value, options);
}

/**
 * Sets a cvar even if it is read-only (QuakeSpasm `cvar.c` `Cvar_SetROM`).
 * @see QuakeSpasm Quake/cvar.c Cvar_SetROM
 */
export function cvarSetROM(varName: string, value: string): void {
  defaultConsole.cvars.setRom(varName, value);
}

/**
 * Web-only: sets a `URL_SAFE` cvar for this page load without saving it
 * (`cvarSetTransient`).
 */
export function cvarSetTransient(varName: string, value: string): void {
  defaultConsole.cvars.setTransient(varName, value);
}

/** Web-only: a value nothing saves, until restored or written over. */
export function cvarSetTemporary(varName: string, value: string): void {
  defaultConsole.cvars.setTemporary(varName, value);
}

/** Web-only: puts back what cvarSetTemporary changed. */
export function cvarRestoreTemporary(varName: string): void {
  defaultConsole.cvars.restoreTemporary(varName);
}

/** Web-only: whether cvarSetTemporary's value is still in the cvar. */
export function cvarHoldsTemporary(varName: string): boolean {
  return defaultConsole.cvars.holdsTemporary(varName);
}

/**
 * Formats a numeric value cleanly (no `.0` on integers, no trailing fractional
 * zeros) and assigns it via `Cvar_Set` (QuakeSpasm / Ironwail `cvar.c`).
 * @see WinQuake/cvar.c Cvar_SetValue
 */
export function cvarSetValue(
  varName: string,
  value: number,
  options?: CvarSetOptions,
): void {
  defaultConsole.cvars.setValue(varName, value, options);
}

/**
 * Adds a freestanding variable to the variable list (WinQuake `cvar.c`).
 * @see WinQuake/cvar.c Cvar_RegisterVariable
 */
export function cvarRegisterVariable(desc: CvarDesc): void {
  defaultConsole.cvars.registerVariable(desc);
}

/**
 * Creates a user-defined cvar if it does not already exist, returning null if
 * the name is a command (Quakespasm-Spiked `Cvar_Create`).
 * @see Ironwail Quake/cvar.c Cvar_Create
 */
export function cvarCreate(name: string, value: string): Cvar | null {
  return defaultConsole.cvars.create(name, value);
}

/**
 * Handles variable inspection and changing from the console (WinQuake `cvar.c`).
 * @see WinQuake/cvar.c Cvar_Command
 */
export function cvarCommand(ctx?: CmdExecutionContext): boolean {
  return defaultConsole.cvars.command(ctx);
}

/**
 * Writes lines containing archived variables (and `seta` prefixes for
 * user-defined/seta cvars), sorted by name (Ironwail `cvar.c`).
 * @see WinQuake/cvar.c Cvar_WriteVariables
 */
export function cvarWriteVariables(): string {
  return defaultConsole.cvars.writeVariables();
}

/**
 * Resets a cvar to its registered `default_string` (QuakeSpasm `cvar.c` `Cvar_Reset`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Reset
 */
export function cvarReset(name: string, options?: CvarSetOptions): void {
  defaultConsole.cvars.resetVariable(name, options);
}

/** Returns all registered cvars sorted lexicographically by name (matching Ironwail's list order). */
export function cvarSortedList(): Cvar[] {
  return defaultConsole.cvars.sortedList();
}

/**
 * Registers the cvar console commands (`cvarlist`, `toggle`, `cycle`, `inc`,
 * `reset*`, `set`/`seta`, Ironwail `cvar.c`). Retained for Ironwail/QuakeSpasm
 * API parity: `cmdInit` (`CommandSystem.init`) already registers these
 * commands, so calling `cvarInit` again triggers duplicate-command warnings.
 * @see QuakeSpasm Quake/cvar.c Cvar_Init
 */
export function cvarInit(addCommand: CmdAddCommand): void {
  defaultConsole.cvars.registerCommands(addCommand);
}
