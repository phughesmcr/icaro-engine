// Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
// developer console

import { URL_SAFE } from "../../platform/trust.ts";
import {
  INPUT_RegisterPort,
  key_console,
  key_game,
  key_message,
} from "../../platform/input_port.ts";
import { HOSTHIDDEN_RegisterPort } from "../../platform/host_hidden_port.ts";
import { Storage_SetSetting } from "../../platform/storage_port.ts";
import { STORAGE_RegisterPort } from "../../platform/userdata_port.ts";

import { Cmd_AddCommand } from "./cmd.ts";
import { Cvar_RegisterVariable, cvar_t } from "./cvar.ts";
import { key_lines } from "../key_tables.ts";
import { ca_connected, SIGNONS } from "../client_host.ts";
import { con_state } from "./con_state.ts";
import { key_state } from "../key_state.ts";
import { game_client_state } from "../game_client.ts";
import { _sprintf } from "./sprintf.ts";
import { ConsoleBuffer } from "./con_buffer.ts";
import { type tab_t, TabCompleter } from "./con_tab.ts";
import {
  conDrawConsole,
  type ConDrawExternals,
  conDrawNotify,
  conNotifyBox,
  conScroll,
  defaultViewportHeightCss,
} from "./con_draw.ts";

export { _sprintf, ConsoleBuffer, type tab_t, TabCompleter };

// CONSOLE STATE

// con_linewidth, con_forcedup, con_totallines, con_backscroll, con_vislines,
// con_initialized and con_notifylines are con_state's (con_state.ts)

const con_notifytime = new cvar_t(
  "con_notifytime",
  "3",
  false,
  false,
  URL_SAFE,
); // seconds

const conBuf = new ConsoleBuffer();

// Cross-reference to other systems (set via Con_SetExternals to avoid circular imports)

/** The parts of the client's cls the console reads */
export interface ConClientStatic {
  state: number;
  signon: number;
}

/** A width and height, in pixels */
export interface ConVid {
  width: number;
  height: number;
}

/** What Con_SetExternals takes; each field it is given replaces the default */
export interface ConExternals {
  cls?: ConClientStatic;
  vid?: ConVid;
  Draw_GetVirtualWidth?: () => number;
  Draw_GetVirtualHeight?: () => number;
  getViewportHeightCss?: () => number;
  downloadTextFile?: (filename: string, text: string) => void;
  getRealtime?: () => number;
  developer?: { value: number };
  Draw_Character?: (x: number, y: number, num: number) => void;
  Draw_String?: (x: number, y: number, str: string) => void;
  Draw_ConsoleBackground?: (lines: number) => void;
  S_LocalSound?: (name: string) => void;
}

interface GlobalDocumentLike {
  document?: {
    createElement(tag: string): {
      href: string;
      download: string;
      click(): void;
    };
  };
}

function defaultDownloadTextFile(filename: string, text: string): void {
  const doc = (globalThis as unknown as GlobalDocumentLike).document;
  if (doc === undefined) return;
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

interface ConExternalsResolved extends ConDrawExternals {
  cls: ConClientStatic;
  realVid: ConVid;
  Draw_GetVirtualWidth: () => number;
  downloadTextFile: (filename: string, text: string) => void;
  developer: { value: number };
  S_LocalSound: ((name: string) => void) | null;
}

const ext: ConExternalsResolved = {
  cls: { state: 0, signon: 0 },
  realVid: { width: 640, height: 480 },
  Draw_GetVirtualWidth: (): number => ext.realVid.width,
  Draw_GetVirtualHeight: (): number => ext.realVid.height,
  getViewportHeightCss: defaultViewportHeightCss,
  downloadTextFile: defaultDownloadTextFile,
  getRealtime: (): number => 0,
  developer: { value: 0 },
  Draw_Character: null,
  Draw_String: null,
  Draw_ConsoleBackground: null,
  S_LocalSound: null,
};

interface ConRuntimeState {
  // Private redraw-suppression guard for Con_SafePrintf (separate from scr_state.scr_disabled_for_loading)
  safePrint: boolean;
  // Re-entrancy guard for Con_Printf -> updateScreen
  inUpdate: boolean;
  // Web-only: src/core/agent/agent_core.ts sees every console line (null when no agent is attached)
  agentHook: ((txt: string) => void) | null;
  // CSS pixels at the window top covered by the touch controls; set by touch.ts
  notifyTopCss: number;
}

const runtime: ConRuntimeState = {
  safePrint: false,
  inUpdate: false,
  agentHook: null,
  notifyTopCss: 0,
};

export function Con_SetExternals(externals: ConExternals): void {
  if (externals.cls !== undefined) ext.cls = externals.cls;
  if (externals.vid !== undefined) ext.realVid = externals.vid;
  if (externals.Draw_GetVirtualWidth !== undefined) {
    ext.Draw_GetVirtualWidth = externals.Draw_GetVirtualWidth;
  }
  if (externals.Draw_GetVirtualHeight !== undefined) {
    ext.Draw_GetVirtualHeight = externals.Draw_GetVirtualHeight;
  }
  if (externals.getViewportHeightCss !== undefined) {
    ext.getViewportHeightCss = externals.getViewportHeightCss;
  }
  if (externals.downloadTextFile !== undefined) {
    ext.downloadTextFile = externals.downloadTextFile;
  }
  if (externals.getRealtime !== undefined) {
    ext.getRealtime = externals.getRealtime;
  }
  if (externals.developer !== undefined) ext.developer = externals.developer;
  if (externals.Draw_Character !== undefined) {
    ext.Draw_Character = externals.Draw_Character;
  }
  if (externals.Draw_String !== undefined) {
    ext.Draw_String = externals.Draw_String;
  }
  if (externals.Draw_ConsoleBackground !== undefined) {
    ext.Draw_ConsoleBackground = externals.Draw_ConsoleBackground;
  }
  if (externals.S_LocalSound !== undefined) {
    ext.S_LocalSound = externals.S_LocalSound;
  }
}

export function Con_ToggleConsole_f(): void {
  const client = game_client_state.client;
  if (key_state.key_dest === key_console) {
    if (ext.cls.state === ca_connected) {
      key_state.key_dest = key_game;

      key_lines[key_state.edit_line][1] = 0; // clear any typing
      key_state.key_linepos = 1;
      key_state.history_line = key_state.edit_line; // johnfitz -- it should also return you to the bottom of the command history
      Con_ResetTabComplete();
    } else if (client !== null) {
      client.menuMain();
    }
  } else {
    key_state.key_dest = key_console;
  }

  if (client !== null) client.endLoadingPlaque();
  conBuf.clearNotify();
}

export function Con_Clear_f(): void {
  conBuf.clear();
}

/**
 * Icaro only: the settings-store key prefix of the text files the player writes
 * from the console, followed by the lowercased file name: condump.txt here and
 * writeconfig's *.cfg (host.ts, which exec reads back, and which puts a game
 * directory other than id1 before the name). They are kept where
 * saves are: browser storage or the desktop host's settings file. The
 * headless host's storage is in memory, so they last only for its run.
 */
export const USER_FILE_PREFIX = "icaro_file_";

/**
 * QuakeSpasm console.c Con_Dump_f (johnfitz, from Quake 2). C writes
 * <gamedir>/condump.txt; here it is a user file, and a browser also downloads
 * it, since nothing else shows a player what is in storage.
 */
function Con_Dump_f(): void {
  const text = conBuf.dumpText(con_state);

  if (Storage_SetSetting(`${USER_FILE_PREFIX}condump.txt`, text) === false) {
    Con_Printf("ERROR: couldn't open file %s.\n", "condump.txt");
    return;
  }

  ext.downloadTextFile("condump.txt", text);

  Con_Printf("Dumped console text to %s.\n", "condump.txt");
}

export function Con_ClearNotify(): void {
  conBuf.clearNotify();
}

export function Con_MessageMode_f(): void {
  key_state.key_dest = key_message;
  key_state.team_message = false;
}

export function Con_MessageMode2_f(): void {
  key_state.key_dest = key_message;
  key_state.team_message = true;
}

/** If the line width has changed, reformat the buffer. */
export function Con_CheckResize(): void {
  conBuf.resize(con_state, ext.Draw_GetVirtualWidth());
}

export function Con_Init(externals?: ConExternals): void {
  if (externals !== undefined) {
    Con_SetExternals(externals);
  }
  conBuf.clear();

  con_state.con_linewidth = -1;
  Con_CheckResize();

  Con_Printf("Console initialized.\n");

  // register our commands
  Cvar_RegisterVariable(con_notifytime);

  Cmd_AddCommand("toggleconsole", Con_ToggleConsole_f);
  Cmd_AddCommand("messagemode", Con_MessageMode_f);
  Cmd_AddCommand("messagemode2", Con_MessageMode2_f);
  Cmd_AddCommand("clear", Con_Clear_f);
  Cmd_AddCommand("condump", Con_Dump_f);
  con_state.con_initialized = true;
}

export function Con_SetAgentHook(fn: ((txt: string) => void) | null): void {
  runtime.agentHook = fn;
}

export function Con_Print(txt: string): void {
  if (runtime.agentHook !== null) runtime.agentHook(txt);
  conBuf.print(con_state, txt, ext.getRealtime, ext.S_LocalSound);
}

export function Con_Printf(...args: [fmt: string, ...unknown[]]): void {
  // Format the message - simple concatenation since JS doesn't have vsprintf
  const msg = args.length === 1 ?
    String(args[0]) :
    _sprintf(args[0], ...args.slice(1));

  if (con_state.con_initialized === false) {
    return;
  }

  // write it to the scrollable buffer
  Con_Print(msg);

  // update the screen if the console is displayed
  if (ext.cls.signon !== SIGNONS && runtime.safePrint === false) {
    // protect against infinite loop if something in SCR_UpdateScreen calls Con_Printf
    if (runtime.inUpdate === false) {
      runtime.inUpdate = true;
      try {
        const client = game_client_state.client;
        if (client !== null) client.updateScreen();
      } finally {
        // web: a throw here doesn't end the program (host_guard.ts)
        runtime.inUpdate = false;
      }
    }
  }
}

/** A Con_Printf that only shows up if the "developer" cvar is set */
export function Con_DPrintf(...args: [fmt: string, ...unknown[]]): void {
  if (ext.developer.value === 0) {
    return; // don't confuse non-developers with techie stuff...
  }

  Con_Printf(...args);
}

/** Okay to call even when the screen can't be updated */
export function Con_SafePrintf(
  ...args: [fmt: string, ...unknown[]]
): void {
  const prev = runtime.safePrint;
  runtime.safePrint = true;
  try {
    Con_Printf(...args);
  } finally {
    runtime.safePrint = prev;
  }
}

const tab = new TabCompleter({ safePrintf: Con_SafePrintf });

export function Con_ResetTabComplete(): void {
  tab.reset();
}

export function Con_AddToTabList(
  name: string,
  partial: string,
  type: string | null,
): void {
  tab.add(name, partial, type);
}

export function Con_TabComplete(): void {
  tab.complete();
}

/** QuakeSpasm: scrolls the console back (lines > 0) or forward */
export function Con_Scroll(lines: number): void {
  conScroll(con_state, ext.Draw_GetVirtualHeight(), lines);
}

/** Keep the notify lines below `css_px` CSS pixels from the window top */
export function Con_SetNotifyTop(css_px: number): void {
  runtime.notifyTopCss = css_px;
}

/** Draws the last few lines of output transparently over the game top */
export function Con_DrawNotify(): void {
  conDrawNotify(
    conBuf,
    con_state,
    ext,
    runtime.notifyTopCss,
    con_notifytime.value,
  );
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 */
export function Con_DrawConsole(lines: number, drawinput: boolean): void {
  conDrawConsole(conBuf, con_state, ext, lines, drawinput);
}

export function Con_NotifyBox(text: string): void {
  conNotifyBox(Con_Printf, text);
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
