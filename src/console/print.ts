/**
 * Console print forwarders (`conSetPrintFunctions`, `conPrintf`,
 * `conWarning`, `conDPrintf`) routed through `sys.ts` to break the
 * `cmd`/`common`/`cvar`/`pak` import cycle.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import {
  type PrintFn,
  sysConDPrintf,
  sysConPrintf,
  sysSetConPrintFunctions,
} from "../platform/sys.ts";
import { conState } from "./console_state.ts";

/** Registers the real `conPrintf` and `conDPrintf` implementations (`console.ts`). */
export function conSetPrintFunctions(
  conPrintf: PrintFn | null,
  conDPrintf: PrintFn | null,
): void {
  sysSetConPrintFunctions(conPrintf, conDPrintf);
}

/**
 * Prints formatted text to the console, falling back to `sysPrintf` before init.
 * @see WinQuake/console.c Con_Printf
 */
export function conPrintf(fmt: string, ...args: unknown[]): void {
  sysConPrintf(fmt, ...args);
}

/**
 * QuakeSpasm and Ironwail `console.c` `Con_Warning`: prints a coloured
 * `"Warning: "` (`\x02` mark) and then the message separately so only the
 * prefix is coloured. Both go through `conPrintf`.
 * @see QuakeSpasm Quake/console.c Con_Warning
 */
export function conWarning(fmt: string, ...args: unknown[]): void {
  conPrintf("\x02Warning: ");
  conPrintf(fmt, ...args);
}

/**
 * Prints formatted developer-only debug text to the console when registered.
 * @see WinQuake/console.c Con_DPrintf
 */
export function conDPrintf(fmt: string, ...args: unknown[]): void {
  sysConDPrintf(fmt, ...args);
}

/**
 * `conPrintf` without redrawing the screen for the line, for long listings.
 * @see WinQuake/console.c Con_SafePrintf
 */
export function conSafePrintf(fmt: string, ...args: unknown[]): void {
  const prev = conState.conSafePrint;
  conState.conSafePrint = true;
  try {
    conPrintf(fmt, ...args);
  } finally {
    conState.conSafePrint = prev;
  }
}
