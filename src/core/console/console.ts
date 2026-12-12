/**
 * Thin C-API facade (`Con_*`) delegating to `defaultConsole.con`
 * (`console_system.ts`) and registering console print hooks on the input,
 * storage, and host-hidden platform ports.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import { inputRegisterPort } from "../../platform/ports/input_port.ts";
import { hostHiddenRegisterPort } from "../../platform/ports/host_hidden_port.ts";
import { storageRegisterPort } from "../../platform/ports/userdata_port.ts";
import type { ConExternals } from "./console_host.ts";
import { conDebugStart } from "./con_debug.ts";
import { defaultConsole } from "./console_system.ts";

/** Replaces any provided console external callbacks or state references. */
export function conSetExternals(externals: ConExternals): void {
  defaultConsole.con.setExternals(externals);
}

/**
 * Toggles the console open or closed (WinQuake / QuakeSpasm `console.c`).
 * When closing while connected, clears the edit line and resets history and tab completion.
 * @see WinQuake/console.c Con_ToggleConsole_f
 */
export function conToggleConsoleF(): void {
  defaultConsole.con.toggleConsole();
}

/**
 * Clears the console scrollback text (`clear` command, WinQuake `console.c`).
 * @see WinQuake/console.c Con_Clear_f
 */
export function conClearF(): void {
  defaultConsole.con.clear();
}

/**
 * Clears all active top-of-screen notify timestamps (WinQuake `console.c`).
 * @see WinQuake/console.c Con_ClearNotify
 */
export function conClearNotify(): void {
  defaultConsole.con.clearNotify();
}

/**
 * Switches keyboard input into global chat (`messagemode`, WinQuake `console.c`).
 * @see WinQuake/console.c Con_MessageMode_f
 */
export function conMessageModeF(): void {
  defaultConsole.con.messageMode();
}

/**
 * Switches keyboard input into team chat (`messagemode2`, WinQuake `console.c`).
 * @see WinQuake/console.c Con_MessageMode2_f
 */
export function conMessageMode2F(): void {
  defaultConsole.con.messageMode2();
}

/**
 * Reformats the console scrollback buffer if the line width has changed (WinQuake `console.c`).
 * @see WinQuake/console.c Con_CheckResize
 */
export function conCheckResize(): void {
  defaultConsole.con.checkResize();
}

/**
 * Initializes the console buffer, `con_notifytime`, and console commands (WinQuake `console.c`).
 * @see WinQuake/console.c Con_Init
 */
export function conInit(externals?: ConExternals): void {
  conDebugStart();
  defaultConsole.con.init(externals);
}

/** Web-only: registers or clears the agent callback notified on every `conPrint` call. */
export function conSetAgentHook(fn: ((txt: string) => void) | null): void {
  defaultConsole.con.setAgentHook(fn);
}

/**
 * Appends a pre-formatted string directly to the console buffer (WinQuake `console.c`).
 * @see WinQuake/console.c Con_Print
 */
export function conPrint(txt: string): void {
  defaultConsole.con.print(txt);
}

/**
 * Formats and prints a message to the console (WinQuake `console.c`).
 * Triggers an immediate screen update while signing on unless suppressed by `conSafePrintf`.
 * @see WinQuake/console.c Con_Printf
 */
export function conPrintf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.printf(...args);
}

/**
 * A `conPrintf` that only shows up if the `developer` cvar is set.
 * @see WinQuake/console.c Con_DPrintf
 */
export function conDPrintf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.dprintf(...args);
}

/**
 * Okay to call even when the screen can't be updated.
 * @see WinQuake/console.c Con_SafePrintf
 */
export function conSafePrintf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.safePrintf(...args);
}

/** Resets the console's tab-completion cycle (QuakeSpasm `console.c`). */
export function conResetTabComplete(): void {
  defaultConsole.con.resetTabComplete();
}

/**
 * Adds a completion candidate to the active tab-completion list (QuakeSpasm `console.c`).
 * @see Ironwail Quake/console.c Con_AddToTabList
 */
export function conAddToTabList(
  name: string,
  partial: string,
  type: string | null,
): void {
  defaultConsole.con.addToTabList(name, partial, type);
}

/**
 * Runs tab completion on the current console edit line (QuakeSpasm / Ironwail `console.c`).
 * @see QuakeSpasm Quake/console.c Con_TabComplete
 */
export function conTabComplete(): void {
  defaultConsole.con.tabComplete();
}

/**
 * QuakeSpasm: scrolls the console back (`lines > 0`) or forward.
 * @see Ironwail Quake/console.c Con_Scroll
 */
export function conScroll(lines: number): void {
  defaultConsole.con.scroll(lines);
}

/** Keep the notify lines below `cssPx` CSS pixels from the window top. */
export function conSetNotifyTop(cssPx: number): void {
  defaultConsole.con.setNotifyTop(cssPx);
}

/**
 * Draws the last few lines of output transparently over the game top.
 * @see WinQuake/console.c Con_DrawNotify
 */
export function conDrawNotify(): void {
  defaultConsole.con.drawNotify();
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 * @see WinQuake/console.c Con_DrawConsole
 */
export function conDrawConsole(lines: number, drawinput: boolean): void {
  defaultConsole.con.drawConsole(lines, drawinput);
}

/**
 * Prints a framed startup notification box to the console (WinQuake `console.c`).
 * @see WinQuake/console.c Con_NotifyBox
 */
export function conNotifyBox(text: string): void {
  defaultConsole.con.notifyBox(text);
}

inputRegisterPort({
  conPrintf,
  conSetNotifyTop,
});

storageRegisterPort({
  conPrintf,
});

hostHiddenRegisterPort({
  conPrintf,
});
