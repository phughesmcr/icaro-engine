/**
 * Console print forwarders (`Con_SetPrintFunctions`, `conPrintf`,
 * `Con_Warning`, `conDPrintf`) routed through `sys.ts` to break the
 * `cmd`/`common`/`cvar`/`pak` import cycle.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import {
  type PrintFn,
  Sys_ConDPrintf,
  Sys_ConPrintf,
  Sys_SetConPrintFunctions,
} from "../../platform/sys.ts";

export type { PrintFn };

/** Registers the real `conPrintf` and `conDPrintf` implementations (`console.ts`). */
export function Con_SetPrintFunctions(
  conPrintf: PrintFn | null,
  conDPrintf: PrintFn | null,
): void {
  Sys_SetConPrintFunctions(conPrintf, conDPrintf);
}

/**
 * Prints formatted text to the console, falling back to `Sys_Printf` before init.
 * @see WinQuake/console.c Con_Printf
 */
export function conPrintf(fmt: string, ...args: unknown[]): void {
  Sys_ConPrintf(fmt, ...args);
}

/**
 * QuakeSpasm and Ironwail `console.c` `Con_Warning`: prints a coloured
 * `"Warning: "` (`\x02` mark) and then the message separately so only the
 * prefix is coloured. Both go through `conPrintf`.
 */
export function Con_Warning(fmt: string, ...args: unknown[]): void {
  conPrintf("\x02Warning: ");
  conPrintf(fmt, ...args);
}

/**
 * Prints formatted developer-only debug text to the console when registered.
 * @see WinQuake/console.c Con_DPrintf
 */
export function conDPrintf(fmt: string, ...args: unknown[]): void {
  Sys_ConDPrintf(fmt, ...args);
}
