/**
 * Thin C-API facade (`Cvar_*`) delegating to `defaultConsole.cvars`
 * (`console_system.ts`) and registering cvar hooks on the input and storage
 * platform ports.
 *
 * Origin: WinQuake/cvar.c; QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import { STORAGE_RegisterPort } from "../../platform/ports/userdata_port.ts";
import type { cmd_add_command_t, CmdExecutionContext } from "./cmd_state.ts";
import {
  type cvar_completion_t,
  cvar_t,
  type CvarDesc,
  type CvarSetOptions,
} from "./cvar_registry.ts";
import { defaultConsole } from "./console_system.ts";

export { cvar_t };

/** Registers or clears the callback used to broadcast `server`-flagged cvar changes to clients. */
export function Cvar_SetServerBroadcast(
  fn: ((msg: string) => void) | null,
): void {
  defaultConsole.cvars.setServerBroadcast(fn);
}

/** Registers or clears the callback invoked when an `autocvar`-flagged cvar changes (`pr_edict.ts`). */
export function Cvar_SetAutocvarCallback(
  fn: ((variable: cvar_t) => void) | null,
): void {
  defaultConsole.cvars.setAutocvarCallback(fn);
}

/**
 * Web-only: registers or clears the callback invoked when any cvar's value
 * changes (the server Worker's cvar mirror).
 */
export function Cvar_SetChangeListener(
  fn: ((variable: cvar_t) => void) | null,
): void {
  defaultConsole.cvars.setChangeListener(fn);
}

/** Finds a registered cvar by exact name, or returns null (WinQuake `cvar.c`). */
export function Cvar_FindVar(var_name: string): cvar_t | null {
  return defaultConsole.cvars.findVar(var_name);
}

/** Returns a cvar's numeric value, or 0 if not registered (WinQuake `cvar.c`). */
export function Cvar_VariableValue(var_name: string): number {
  return defaultConsole.cvars.variableValue(var_name);
}

/** Returns a cvar's string value, or `""` if not registered (WinQuake `cvar.c`). */
export function Cvar_VariableString(var_name: string): string {
  return defaultConsole.cvars.variableString(var_name);
}

/**
 * Returns the most recently registered cvar whose name starts with `partial`,
 * or null if none matches (WinQuake `cvar.c` `Cvar_CompleteVariable`).
 */
export function Cvar_CompleteVariable(partial: string): string | null {
  return defaultConsole.cvars.completeVariable(partial);
}

/**
 * Ironwail: sets the function that lists a cvar's values for console tab
 * completion (`Cvar_SetCompletion`).
 */
export function Cvar_SetCompletion(
  variable: cvar_t,
  func: cvar_completion_t,
): void {
  defaultConsole.cvars.setCompletion(variable, func);
}

/** Web-only: puts back every cvar a remote server changed (`CL_Disconnect`). */
export function Cvar_RestoreServerChanges(): void {
  defaultConsole.cvars.restoreServerChanges();
}

/**
 * Web-only: sets a cvar for a remote server outside the command buffer (CSQC
 * `cvar_set`), allowing only `SERVER_OK` cvars without saving them.
 */
export function Cvar_SetFromServer(var_name: string, value: string): void {
  defaultConsole.cvars.setFromServer(var_name, value);
}

/**
 * Updates a registered cvar's string and parsed numeric value (WinQuake
 * `cvar.c` `Cvar_Set`).
 */
export function Cvar_Set(
  var_name: string,
  value: string,
  options?: CvarSetOptions,
): void {
  defaultConsole.cvars.set(var_name, value, options);
}

/** Sets a cvar even if it is read-only (QuakeSpasm `cvar.c` `Cvar_SetROM`). */
export function Cvar_SetROM(var_name: string, value: string): void {
  defaultConsole.cvars.setRom(var_name, value);
}

/**
 * Web-only: sets a `URL_SAFE` cvar for this page load without saving it
 * (`Cvar_SetTransient`).
 */
export function Cvar_SetTransient(var_name: string, value: string): void {
  defaultConsole.cvars.setTransient(var_name, value);
}

/**
 * Formats a numeric value cleanly (no `.0` on integers, no trailing fractional
 * zeros) and assigns it via `Cvar_Set` (QuakeSpasm / Ironwail `cvar.c`).
 */
export function Cvar_SetValue(
  var_name: string,
  value: number,
  options?: CvarSetOptions,
): void {
  defaultConsole.cvars.setValue(var_name, value, options);
}

/** Adds a freestanding variable to the variable list (WinQuake `cvar.c`). */
export function Cvar_RegisterVariable(desc: CvarDesc): void {
  defaultConsole.cvars.registerVariable(desc);
}

/**
 * Creates a user-defined cvar if it does not already exist, returning null if
 * the name is a command (Quakespasm-Spiked `Cvar_Create`).
 */
export function Cvar_Create(name: string, value: string): cvar_t | null {
  return defaultConsole.cvars.create(name, value);
}

/** Handles variable inspection and changing from the console (WinQuake `cvar.c`). */
export function Cvar_Command(ctx?: CmdExecutionContext): boolean {
  return defaultConsole.cvars.command(ctx);
}

/**
 * Writes lines containing archived variables (and `seta` prefixes for
 * user-defined/seta cvars), sorted by name (Ironwail `cvar.c`).
 */
export function Cvar_WriteVariables(): string {
  return defaultConsole.cvars.writeVariables();
}

/** Resets a cvar to its registered `default_string` (QuakeSpasm `cvar.c` `Cvar_Reset`). */
export function Cvar_Reset(name: string, options?: CvarSetOptions): void {
  defaultConsole.cvars.resetVariable(name, options);
}

/** Returns all registered cvars sorted lexicographically by name (matching Ironwail's list order). */
export function Cvar_SortedList(): cvar_t[] {
  return defaultConsole.cvars.sortedList();
}

/**
 * Registers the cvar console commands (`cvarlist`, `toggle`, `cycle`, `inc`,
 * `reset*`, `set`/`seta`, Ironwail `cvar.c`). Retained for Ironwail/QuakeSpasm
 * API parity: `Cmd_Init` (`CommandSystem.init`) already registers these
 * commands, so calling `Cvar_Init` again triggers duplicate-command warnings.
 */
export function Cvar_Init(addCommand: cmd_add_command_t): void {
  defaultConsole.cvars.registerCommands(addCommand);
}

INPUT_RegisterPort({
  cvarFindVar: Cvar_FindVar,
  cvarRegisterVariable: Cvar_RegisterVariable,
  cvarSetValue: Cvar_SetValue,
});

STORAGE_RegisterPort({
  cvarWriteVariables: Cvar_WriteVariables,
});
