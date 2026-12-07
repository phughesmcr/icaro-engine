/**
 * Thin C-API facade (`Con_*`) delegating to `defaultConsole.con`
 * (`console_system.ts`) and registering console print hooks on the input,
 * storage, and host-hidden platform ports.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import { HOSTHIDDEN_RegisterPort } from "../../platform/host_hidden_port.ts";
import { STORAGE_RegisterPort } from "../../platform/userdata_port.ts";
import { sprintf } from "./sprintf.ts";
import { ConsoleBuffer } from "./con_buffer.ts";
import { type tab_t, TabCompleter } from "./con_tab.ts";
import {
  type ConClientStatic,
  type ConExternals,
  ConsoleHost,
  type ConVid,
  USER_FILE_PREFIX,
} from "./console_host.ts";
import { ConsoleSystem, defaultConsole } from "./console_system.ts";

export {
  type ConClientStatic,
  type ConExternals,
  ConsoleBuffer,
  ConsoleHost,
  ConsoleSystem,
  type ConVid,
  defaultConsole,
  sprintf,
  type tab_t,
  TabCompleter,
  USER_FILE_PREFIX,
};

/** Replaces any provided console external callbacks or state references. */
export function Con_SetExternals(externals: ConExternals): void {
  defaultConsole.con.setExternals(externals);
}

/**
 * Toggles the console open or closed (WinQuake / QuakeSpasm `console.c`).
 * When closing while connected, clears the edit line and resets history and tab completion.
 */
export function Con_ToggleConsole_f(): void {
  defaultConsole.con.toggleConsole();
}

/** Clears the console scrollback text (`clear` command, WinQuake `console.c`). */
export function Con_Clear_f(): void {
  defaultConsole.con.clear();
}

/** Clears all active top-of-screen notify timestamps (WinQuake `console.c`). */
export function Con_ClearNotify(): void {
  defaultConsole.con.clearNotify();
}

/** Switches keyboard input into global chat (`messagemode`, WinQuake `console.c`). */
export function Con_MessageMode_f(): void {
  defaultConsole.con.messageMode();
}

/** Switches keyboard input into team chat (`messagemode2`, WinQuake `console.c`). */
export function Con_MessageMode2_f(): void {
  defaultConsole.con.messageMode2();
}

/** Reformats the console scrollback buffer if the line width has changed (WinQuake `console.c`). */
export function Con_CheckResize(): void {
  defaultConsole.con.checkResize();
}

/** Initializes the console buffer, `con_notifytime`, and console commands (WinQuake `console.c`). */
export function Con_Init(externals?: ConExternals): void {
  defaultConsole.con.init(externals);
}

/** Web-only: registers or clears the agent callback notified on every `Con_Print` call. */
export function Con_SetAgentHook(fn: ((txt: string) => void) | null): void {
  defaultConsole.con.setAgentHook(fn);
}

/** Appends a pre-formatted string directly to the console buffer (WinQuake `console.c`). */
export function Con_Print(txt: string): void {
  defaultConsole.con.print(txt);
}

/**
 * Formats and prints a message to the console (WinQuake `console.c`).
 * Triggers an immediate screen update while signing on unless suppressed by `Con_SafePrintf`.
 */
export function Con_Printf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.printf(...args);
}

/** A `Con_Printf` that only shows up if the `developer` cvar is set. */
export function Con_DPrintf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.dprintf(...args);
}

/** Okay to call even when the screen can't be updated. */
export function Con_SafePrintf(...args: [fmt: string, ...unknown[]]): void {
  defaultConsole.con.safePrintf(...args);
}

/** Resets the console's tab-completion cycle (QuakeSpasm `console.c`). */
export function Con_ResetTabComplete(): void {
  defaultConsole.con.resetTabComplete();
}

/** Adds a completion candidate to the active tab-completion list (QuakeSpasm `console.c`). */
export function Con_AddToTabList(
  name: string,
  partial: string,
  type: string | null,
): void {
  defaultConsole.con.addToTabList(name, partial, type);
}

/** Runs tab completion on the current console edit line (QuakeSpasm / Ironwail `console.c`). */
export function Con_TabComplete(): void {
  defaultConsole.con.tabComplete();
}

/** QuakeSpasm: scrolls the console back (`lines > 0`) or forward. */
export function Con_Scroll(lines: number): void {
  defaultConsole.con.scroll(lines);
}

/** Keep the notify lines below `css_px` CSS pixels from the window top. */
export function Con_SetNotifyTop(css_px: number): void {
  defaultConsole.con.setNotifyTop(css_px);
}

/** Draws the last few lines of output transparently over the game top. */
export function Con_DrawNotify(): void {
  defaultConsole.con.drawNotify();
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 */
export function Con_DrawConsole(lines: number, drawinput: boolean): void {
  defaultConsole.con.drawConsole(lines, drawinput);
}

/** Prints a framed startup notification box to the console (WinQuake `console.c`). */
export function Con_NotifyBox(text: string): void {
  defaultConsole.con.notifyBox(text);
}

INPUT_RegisterPort({
  conPrintf: Con_Printf,
  conSetNotifyTop: Con_SetNotifyTop,
});

STORAGE_RegisterPort({
  conPrintf: Con_Printf,
});

HOSTHIDDEN_RegisterPort({
  conPrintf: Con_Printf,
});
