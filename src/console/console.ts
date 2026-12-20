/**
 * Console functions (`Con_*`) over `conState`: the scrollback buffer, notify
 * lines, tab completion, chat and console key destinations, drawing, and the
 * `toggleconsole`, `messagemode`, `messagemode2`, `clear` and `condump`
 * commands.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import { conDebugPort } from "../platform/ports/condebug_port.ts";
import { storageSetSetting } from "../platform/ports/storage_port.ts";
import { URL_SAFE } from "../platform/trust.ts";
import { key_console, key_game, key_message } from "../platform/key_codes.ts";
import { ca_connected, SIGNONS } from "../host/client_port.ts";
import { gameClientState } from "../host/game_client.ts";
import { comListFiles } from "../fs/game_files.ts";
import { keyState } from "./keys/key_state.ts";
import { conState, USER_FILE_PREFIX } from "./console_state.ts";
import { sprintf } from "./sprintf.ts";
import { TabCompleter } from "./tab_complete.ts";
import {
  conDrawConsole as drawConsole,
  type ConDrawExternals,
  conDrawNotify as drawNotify,
  conNotifyBox as drawNotifyBox,
  conScroll as scrollBy,
  conScrollTop as scrollToTop,
} from "./console_draw.ts";
import { Cvar, cvarFindVar, cvarRegisterVariable } from "./cvar_registry.ts";
import { cvarState } from "./cvar_state.ts";
import { cmdAddCommand } from "./cmd_system.ts";
import { cmdState } from "./cmd_state.ts";
import { conDebugStart } from "./debug.ts";

/** Subset of client static state (`cls`) inspected by the console. */
interface ConClientStatic {
  /** Client connection state (`ca_dedicated`, `ca_disconnected`, `ca_connected`). */
  state: number;
  /** Client signon stage (`SIGNONS` when fully connected and rendering). */
  signon: number;
  /** True while a demo plays back. */
  demoplayback: boolean;
}

/** Video dimensions in pixels. */
interface ConVid {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** External callbacks and state passed to `conSetExternals` or `conInit`. */
export interface ConExternals {
  /** Client connection/signon state (`cls`). */
  cls?: ConClientStatic;
  /** Physical video size fallback when `drawGetVirtualWidth`/`Height` are unset. */
  vid?: ConVid;
  /** Returns virtual 2D width in Quake pixels for line-width calculations. */
  drawGetVirtualWidth?: () => number;
  /** Returns virtual 2D height in Quake pixels for scrollback bounds and notify scaling. */
  drawGetVirtualHeight?: () => number;
  /** Returns browser viewport height in CSS pixels for touch-control notify offset. */
  getViewportHeightCss?: () => number;
  /** Triggers a text file download in the browser for `condump`. */
  downloadTextFile?: (filename: string, text: string) => void;
  /** Returns engine realtime in seconds for notify timestamps and cursor blink. */
  getRealtime?: () => number;
  /** `developer` cvar reference gating `conDPrintf`. */
  developer?: { value: number };
  /** Draws a single 8x8 font glyph at `(x, y)`. */
  drawCharacter?: (x: number, y: number, num: number) => void;
  /** Draws a string at `(x, y)`. */
  drawString?: (x: number, y: number, str: string) => void;
  /** Draws the console background down to `lines` pixels. */
  drawConsoleBackground?: (lines: number) => void;
  /** Sets the alpha of the 2D drawing that follows (fading notify lines). */
  drawSetAlpha?: (alpha: number) => void;
  /** Plays a local UI sound (used for `\x01` chat prefix in `conPrint`). */
  sLocalSound?: (name: string) => void;
}

/** Fully populated external callbacks and state read by the console. */
interface ConExternalsResolved extends ConDrawExternals {
  /** Client connection/signon state (`cls`). */
  cls: ConClientStatic;
  /** Fallback video dimensions when virtual size getters are unset. */
  realVid: ConVid;
  /** Returns virtual 2D width in Quake pixels. */
  drawGetVirtualWidth: () => number;
  /** Triggers a text file download in the browser for `condump`. */
  downloadTextFile: (filename: string, text: string) => void;
  /** `developer` cvar reference gating `dprintf`. */
  developer: { value: number };
  /** Plays a local UI sound (used for `\x01` chat prefix in `print`), or null. */
  sLocalSound: ((name: string) => void) | null;
}

const notifytime = new Cvar("con_notifytime", "3", false, false, URL_SAFE);
const notifycenter = new Cvar("con_notifycenter", "0", true);
const notifyfade = new Cvar("con_notifyfade", "0", true);
const notifyfadetime = new Cvar("con_notifyfadetime", "0.5", true);
const maxcols = new Cvar("con_maxcols", "0", true);

const ext: ConExternalsResolved = {
  cls: { state: 0, signon: 0, demoplayback: false },
  realVid: { width: 640, height: 480 },
  drawGetVirtualWidth: (): number => ext.realVid.width,
  drawGetVirtualHeight: (): number => ext.realVid.height,
  getViewportHeightCss: (): number => 0,
  downloadTextFile: (): void => {},
  getRealtime: (): number => 0,
  developer: { value: 0 },
  drawCharacter: null,
  drawString: null,
  drawConsoleBackground: null,
  drawSetAlpha: null,
  sLocalSound: null,
};

const tab = new TabCompleter({
  findVar: (name: string) => cvarFindVar(name),
  cvars: () => cvarState.cvarVars.values(),
  commands: () => cmdState.cmdFunctions.values(),
  aliases: () => cmdState.cmdAlias.values(),
  listFiles: comListFiles,
  safePrintf: (fmt: string, ...args: unknown[]) => conSafePrintf(fmt, ...args),
  keyState,
  lineWidth: () => conState.conLineWidth,
  maxCols: () => maxcols.value,
});

/** Replaces any provided console external callbacks or state references. */
export function conSetExternals(externals: ConExternals): void {
  if (externals.cls !== undefined) ext.cls = externals.cls;
  if (externals.vid !== undefined) ext.realVid = externals.vid;
  if (externals.drawGetVirtualWidth !== undefined) {
    ext.drawGetVirtualWidth = externals.drawGetVirtualWidth;
  }
  if (externals.drawGetVirtualHeight !== undefined) {
    ext.drawGetVirtualHeight = externals.drawGetVirtualHeight;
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
  if (externals.drawCharacter !== undefined) {
    ext.drawCharacter = externals.drawCharacter;
  }
  if (externals.drawString !== undefined) ext.drawString = externals.drawString;
  if (externals.drawConsoleBackground !== undefined) {
    ext.drawConsoleBackground = externals.drawConsoleBackground;
  }
  if (externals.drawSetAlpha !== undefined) {
    ext.drawSetAlpha = externals.drawSetAlpha;
  }
  if (externals.sLocalSound !== undefined) {
    ext.sLocalSound = externals.sLocalSound;
  }
}

/**
 * Toggles the console open or closed (WinQuake / QuakeSpasm `console.c`).
 * When closing while connected, clears the edit line and resets history and tab completion.
 * @see WinQuake/console.c Con_ToggleConsole_f
 */
export function conToggleConsoleF(): void {
  const client = gameClientState.client;
  if (keyState.keyDest === key_console) {
    conState.conBackscroll = 0; // johnfitz -- toggleconsole should return you to the bottom of the scrollback
    if (ext.cls.state === ca_connected) {
      keyState.keyDest = key_game;

      keyState.keyLines[keyState.editLine][1] = 0; // clear any typing
      keyState.keyLinePos = 1;
      keyState.historyLine = keyState.editLine; // johnfitz -- it should also return you to the bottom of the command history
      conResetTabComplete();
    } else if (client !== null) {
      client.menuMain();
    }
  } else {
    keyState.keyDest = key_console;
  }

  if (client !== null) client.endLoadingPlaque();
  conState.conBuffer.clearNotify();
}

/**
 * Clears the console scrollback text (`clear` command, WinQuake `console.c`).
 * @see WinQuake/console.c Con_Clear_f
 */
export function conClearF(): void {
  conState.conBuffer.clear();
  conState.conBackscroll = 0; // johnfitz -- if console is empty, being scrolled up is confusing
}

/**
 * Saves the scrollback text to `condump.txt` in settings storage and triggers
 * a browser download (`condump`, QuakeSpasm `console.c` `Con_Dump_f`).
 * @see QuakeSpasm Quake/console.c Con_Dump_f
 */
function conDumpF(): void {
  const text = conState.conBuffer.dumpText(conState);

  if (storageSetSetting(`${USER_FILE_PREFIX}condump.txt`, text) === false) {
    conPrintf("ERROR: couldn't open file %s.\n", "condump.txt");
    return;
  }

  ext.downloadTextFile("condump.txt", text);

  conPrintf("Dumped console text to %s.\n", "condump.txt");
}

/**
 * Clears all active top-of-screen notify timestamps (WinQuake `console.c`).
 * @see WinQuake/console.c Con_ClearNotify
 */
export function conClearNotify(): void {
  conState.conBuffer.clearNotify();
}

/**
 * Switches keyboard input into global chat, when connected and not playing a
 * demo (`messagemode`, WinQuake `console.c`).
 * @see QuakeSpasm Quake/console.c Con_MessageMode_f
 */
export function conMessageModeF(): void {
  if (ext.cls.state !== ca_connected || ext.cls.demoplayback === true) return;
  keyState.keyDest = key_message;
  keyState.teamMessage = false;
}

/**
 * Switches keyboard input into team chat, when connected and not playing a
 * demo (`messagemode2`, WinQuake `console.c`).
 * @see QuakeSpasm Quake/console.c Con_MessageMode2_f
 */
export function conMessageMode2F(): void {
  if (ext.cls.state !== ca_connected || ext.cls.demoplayback === true) return;
  keyState.keyDest = key_message;
  keyState.teamMessage = true;
}

/**
 * Reformats the console scrollback buffer if the line width has changed (WinQuake `console.c`).
 * @see WinQuake/console.c Con_CheckResize
 */
export function conCheckResize(): void {
  conState.conBuffer.resize(conState, ext.drawGetVirtualWidth());
}

/**
 * Initializes the console buffer, `con_notifytime`, and console commands (WinQuake `console.c`).
 * @see WinQuake/console.c Con_Init
 */
export function conInit(externals?: ConExternals): void {
  conDebugStart();
  if (externals !== undefined) conSetExternals(externals);
  conState.conBuffer.clear();

  conState.conLineWidth = -1;
  conCheckResize();

  // WinQuake console.c prints before con_initialized = true so the
  // scrollback buffer starts clean.
  conPrintf("Console initialized.\n");

  // register our commands
  cvarRegisterVariable(notifytime);
  cvarRegisterVariable(notifycenter);
  cvarRegisterVariable(notifyfade);
  cvarRegisterVariable(notifyfadetime);
  cvarRegisterVariable(maxcols);

  cmdAddCommand("toggleconsole", conToggleConsoleF);
  cmdAddCommand("messagemode", conMessageModeF);
  cmdAddCommand("messagemode2", conMessageMode2F);
  cmdAddCommand("clear", conClearF);
  cmdAddCommand("condump", conDumpF);
  conState.conInitialized = true;
}

/** Web-only: registers or clears the agent callback notified on every `conPrint` call. */
export function conSetAgentHook(fn: ((txt: string) => void) | null): void {
  conState.conAgentHook = fn;
}

/**
 * Appends a pre-formatted string directly to the console buffer (WinQuake `console.c`).
 * @see WinQuake/console.c Con_Print
 */
export function conPrint(txt: string): void {
  if (conState.conAgentHook !== null) conState.conAgentHook(txt);
  conState.conBuffer.print(
    conState,
    txt,
    ext.getRealtime,
    ext.sLocalSound,
    ext.drawGetVirtualHeight(),
  );
}

/**
 * Formats and prints a message to the console (WinQuake `console.c`).
 * Requires `conInit` to have run first (`conInitialized` gate) before output
 * writes to the scrollback buffer. Triggers an immediate screen update while
 * signing on unless suppressed by `conSafePrintf`.
 * @see WinQuake/console.c Con_Printf
 */
export function conPrintf(...args: [fmt: string, ...unknown[]]): void {
  const msg = args.length === 1 ?
    String(args[0]) :
    sprintf(args[0], ...args.slice(1));

  // log all messages to file (-condebug), before the initialized gate
  const logSink = conDebugPort.sink;
  if (logSink !== null) logSink(msg);

  if (conState.conInitialized === false) {
    return;
  }

  // write it to the scrollable buffer
  conPrint(msg);

  // update the screen if the console is displayed
  if (ext.cls.signon !== SIGNONS && conState.conSafePrint === false) {
    // protect against infinite loop if something in scrUpdateScreen calls conPrintf
    if (conState.conInUpdate === false) {
      conState.conInUpdate = true;
      try {
        const client = gameClientState.client;
        if (client !== null) client.updateScreen();
      } finally {
        // web: a throw here doesn't end the program (host_guard.ts)
        conState.conInUpdate = false;
      }
    }
  }
}

/**
 * A `conPrintf` that only shows up if the `developer` cvar is set.
 * @see WinQuake/console.c Con_DPrintf
 */
export function conDPrintf(...args: [fmt: string, ...unknown[]]): void {
  if (ext.developer.value === 0) {
    return; // don't confuse non-developers with techie stuff...
  }

  conPrintf(...args);
}

/**
 * Okay to call even when the screen can't be updated.
 * @see WinQuake/console.c Con_SafePrintf
 */
export function conSafePrintf(...args: [fmt: string, ...unknown[]]): void {
  const prev = conState.conSafePrint;
  conState.conSafePrint = true;
  try {
    conPrintf(...args);
  } finally {
    conState.conSafePrint = prev;
  }
}

/** Resets the console's tab-completion cycle (QuakeSpasm `console.c`). */
export function conResetTabComplete(): void {
  tab.reset();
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
  tab.add(name, partial, type);
}

/**
 * Runs tab completion on the current console edit line (QuakeSpasm / Ironwail `console.c`).
 * @see QuakeSpasm Quake/console.c Con_TabComplete
 */
export function conTabComplete(): void {
  tab.complete();
}

/**
 * QuakeSpasm: scrolls the console back (`lines > 0`) or forward.
 * @see Ironwail Quake/console.c Con_Scroll
 */
export function conScroll(lines: number): void {
  scrollBy(conState, ext.drawGetVirtualHeight(), lines);
}

/**
 * Scrolls the console back to its oldest text (`Ctrl+Home`).
 * @see Ironwail Quake/keys.c Key_Console
 */
export function conScrollTop(): void {
  scrollToTop(conState.conBuffer, conState, ext.drawGetVirtualHeight());
}

/** Keep the notify lines below `cssPx` CSS pixels from the window top. */
export function conSetNotifyTop(cssPx: number): void {
  conState.conNotifyTopCss = cssPx;
}

/**
 * Draws the last few lines of output transparently over the game top.
 * @see WinQuake/console.c Con_DrawNotify
 */
export function conDrawNotify(): void {
  drawNotify(
    conState.conBuffer,
    conState,
    ext,
    conState.conNotifyTopCss,
    notifytime.value,
    keyState,
    Math.max(notifyfade.value * notifyfadetime.value, 0),
    notifycenter.value !== 0,
  );
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 * @see WinQuake/console.c Con_DrawConsole
 */
export function conDrawConsole(lines: number, drawinput: boolean): void {
  drawConsole(conState.conBuffer, conState, ext, lines, drawinput, keyState);
}

/**
 * Prints a framed startup notification box to the console (WinQuake `console.c`).
 * @see WinQuake/console.c Con_NotifyBox
 */
export function conNotifyBox(text: string): void {
  drawNotifyBox(conPrintf, text);
}
