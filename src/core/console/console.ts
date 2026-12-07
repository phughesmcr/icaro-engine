/// <reference lib="dom" />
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

import {
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_TokenizeString,
} from "./cmd.ts";
import { Cvar_FindVar, Cvar_RegisterVariable, cvar_t } from "./cvar.ts";
import {
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  keybindings,
  MAXCMDLINE,
} from "../key_tables.ts";
import { COM_ListFiles } from "../pak.ts";
import { ca_connected, SIGNONS } from "../client_host.ts";
import { con_state, type con_state_t } from "./con_state.ts";
import { key_state } from "../key_state.ts";
import { game_client_state } from "../game_client.ts";
import { cvar_state } from "./cvar_state.ts";
import { cmd_state } from "./cmd_state.ts";

// CONSOLE CONSTANTS

const CON_TEXTSIZE = 16384;
const NUM_CON_TIMES = 4;

// CONSOLE STATE

// con_linewidth, con_forcedup, con_totallines, con_backscroll, con_vislines,
// con_initialized and con_notifylines are con_state's (con_state.ts)

const con_cursorspeed = 4;

const con_notifytime = new cvar_t(
  "con_notifytime",
  "3",
  false,
  false,
  URL_SAFE,
); // seconds

/**
 * Scrollback ring buffer, cursor, and notify timestamps for the console.
 * Instantiable for isolated testing; `console.ts` owns the default instance.
 */
export class ConsoleBuffer {
  readonly text = new Uint8Array(CON_TEXTSIZE).fill(32); // ' '
  readonly times = new Float32Array(NUM_CON_TIMES); // realtime time the line was generated
  current = 0; // where next message will be printed
  x = 0; // offset in current line for next print
  cr = false; // pending carriage return from '\r'

  clear(): void {
    this.text.fill(32); // ' '
  }

  clearNotify(): void {
    this.times.fill(0);
  }

  linefeed(state: con_state_t): void {
    this.x = 0;
    this.current++;

    const linewidth = state.con_linewidth;
    const start = (this.current % state.con_totallines) * linewidth;
    this.text.fill(32, start, start + linewidth); // ' '
  }

  resize(state: con_state_t, vidWidth: number): void {
    let width = (vidWidth >> 3) - 2;

    if (width === state.con_linewidth) {
      return;
    }

    if (width < 1) {
      // video hasn't been initialized yet
      width = 38;
      state.con_linewidth = width;
      state.con_totallines = Math.floor(
        CON_TEXTSIZE / state.con_linewidth,
      );
      this.text.fill(32); // ' '
    } else {
      const oldwidth = state.con_linewidth;
      state.con_linewidth = width;
      const oldtotallines = state.con_totallines;
      state.con_totallines = Math.floor(
        CON_TEXTSIZE / state.con_linewidth,
      );
      let numlines = oldtotallines;

      if (state.con_totallines < numlines) {
        numlines = state.con_totallines;
      }

      let numchars = oldwidth;

      if (state.con_linewidth < numchars) {
        numchars = state.con_linewidth;
      }

      const tbuf = this.text.slice();
      this.text.fill(32); // ' '

      for (let i = 0; i < numlines; i++) {
        for (let j = 0; j < numchars; j++) {
          this.text[
            (state.con_totallines - 1 - i) * state.con_linewidth + j
          ] = tbuf[
            ((this.current - i + oldtotallines) %
                oldtotallines) * oldwidth + j
          ];
        }
      }

      this.clearNotify();
    }

    state.con_backscroll = 0;
    this.current = state.con_totallines - 1;
  }

  print(
    state: con_state_t,
    txt: string,
    getRealtime: () => number,
    playSound: ((name: string) => void) | null,
  ): void {
    state.con_backscroll = 0;

    // Nothing this loop calls (linefeed, getRealtime) resizes the console
    const linewidth = state.con_linewidth;
    const totallines = state.con_totallines;
    if (linewidth <= 0 || totallines <= 0) return;

    let pos = 0;
    let mask = 0;

    if (txt.charCodeAt(0) === 1) {
      mask = 128; // go to colored text
      // play talk wav
      if (playSound !== null) playSound("misc/talk.wav");
      pos++;
    } else if (txt.charCodeAt(0) === 2) {
      mask = 128; // go to colored text
      pos++;
    }

    while (pos < txt.length) {
      const c = txt.charCodeAt(pos);

      // count word length
      let l: number;
      for (l = 0; l < linewidth; l++) {
        if (pos + l >= txt.length || txt.charCodeAt(pos + l) <= 32) {
          break;
        }
      }

      // word wrap
      if (l !== linewidth && this.x + l > linewidth) {
        this.x = 0;
      }

      pos++;

      if (this.cr) {
        this.current--;
        this.cr = false;
      }

      if (this.x === 0) {
        this.linefeed(state);
        // mark time for transparent overlay
        if (this.current >= 0) {
          const rt = getRealtime();
          this.times[this.current % NUM_CON_TIMES] = rt;
        }
      }

      if (c === 10) { // '\n'
        // Also set timestamp when newline is processed (ensures notify works even with unusual message flow)
        if (this.current >= 0) {
          const rt = getRealtime();
          if (rt > 0) {
            this.times[this.current % NUM_CON_TIMES] = rt;
          }
        }
        this.x = 0;
      } else if (c === 13) { // '\r'
        this.x = 0;
        this.cr = true;
      } else {
        // display character and advance
        const y = this.current % totallines;
        this.text[y * linewidth + this.x] = c | mask;
        this.x++;
        if (this.x >= linewidth) {
          this.x = 0;
        }
      }
    }
  }

  dumpText(state: con_state_t): string {
    const width = state.con_linewidth;
    const total = state.con_totallines;
    let text = "";
    let started = false; // skip initial empty lines
    for (
      let l = Math.max(0, this.current - total + 1);
      l <= this.current;
      l++
    ) {
      const start = (l % total) * width;
      let end = width;
      while (end > 0 && this.text[start + end - 1] === 32) end--;
      if (end === 0 && started === false) continue;
      started = true;
      for (let x = 0; x < end; x++) {
        text += String.fromCharCode(this.text[start + x] & 0x7f);
      }
      text += "\n";
    }
    return text;
  }
}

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
  getRealtime?: () => number;
  developer?: { value: number };
  Draw_Character?: (x: number, y: number, num: number) => void;
  Draw_String?: (x: number, y: number, str: string) => void;
  Draw_ConsoleBackground?: (lines: number) => void;
  S_LocalSound?: (name: string) => void;
}

interface ConExternalsResolved {
  cls: ConClientStatic;
  realVid: ConVid;
  Draw_GetVirtualWidth: () => number;
  Draw_GetVirtualHeight: () => number;
  getRealtime: () => number;
  developer: { value: number };
  Draw_Character: ((x: number, y: number, num: number) => void) | null;
  Draw_String: ((x: number, y: number, str: string) => void) | null;
  Draw_ConsoleBackground: ((lines: number) => void) | null;
  S_LocalSound: ((name: string) => void) | null;
}

const ext: ConExternalsResolved = {
  cls: { state: 0, signon: 0 },
  realVid: { width: 640, height: 480 },
  Draw_GetVirtualWidth: (): number => ext.realVid.width,
  Draw_GetVirtualHeight: (): number => ext.realVid.height,
  getRealtime: (): number => 0,
  developer: { value: 0 },
  Draw_Character: null,
  Draw_String: null,
  Draw_ConsoleBackground: null,
  S_LocalSound: null,
};

const _vid = {
  get width(): number {
    return ext.Draw_GetVirtualWidth();
  },
  get height(): number {
    return ext.Draw_GetVirtualHeight();
  },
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

  if (Storage_SetSetting(USER_FILE_PREFIX + "condump.txt", text) === false) {
    Con_Printf("ERROR: couldn't open file %s.\n", "condump.txt");
    return;
  }

  if (typeof document !== "undefined") {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "condump.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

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
  conBuf.resize(con_state, _vid.width);
}

export function Con_Init(): void {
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

// Con_Print
//
// Handles cursor positioning, line wrapping, etc
// All console printing must go through this in order to be logged to disk
// If no console is visible, the notify window will pop up.

export function Con_SetAgentHook(fn: ((txt: string) => void) | null): void {
  runtime.agentHook = fn;
}

export function Con_Print(txt: string): void {
  if (runtime.agentHook !== null) runtime.agentHook(txt);
  conBuf.print(con_state, txt, ext.getRealtime, ext.S_LocalSound);
}

// Con_Printf
//
// Handles cursor positioning, line wrapping, etc
export function Con_Printf(...args: [fmt: string, ...unknown[]]): void {
  // Format the message - simple concatenation since JS doesn't have vsprintf
  let msg = "";
  if (args.length === 1) {
    msg = String(args[0]);
  } else {
    // Simple printf-style formatting
    msg = _sprintf(args[0], ...args.slice(1));
  }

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

// TAB COMPLETION
//
// johnfitz/QuakeSpasm, with Ironwail's argument completion. Not in id's
// console.c, whose Tab only completed a command or cvar name. Names match by
// prefix, ignoring case (QS compares case, Ironwail ignores it and matches
// anywhere in the name).

/** Ironwail's tab_t: a tab completion match */
export interface tab_t {
  name: string;
  /** shown after the name ("cvar", "command", a key's binding), or null */
  type: string | null;
}

function Con_Match(str: string, partial: string): boolean {
  return str.length >= partial.length &&
    str.substring(0, partial.length).toLowerCase() === partial.toLowerCase();
}

/**
 * QuakeSpasm/Ironwail console tab-completion state and cycling logic.
 * Instantiable for isolated testing; `console.ts` owns the default instance.
 */
export class TabCompleter {
  key_tabpartial = ""; // the word being cycled through; empty on the first Tab
  tab_start = 0; // QS's static c: where that word starts in the edit line
  tab_argc = 0; // arguments up to the cursor, counting an empty one after a space
  // tablist is kept sorted by name
  readonly tablist: tab_t[] = [];
  // bash_partial is the string that can be expanded, aka Linux Bash shell. -- S.A.
  bash_partial = "";
  bash_singlematch = true;

  reset(): void {
    this.key_tabpartial = "";
  }

  clearList(): void {
    this.tablist.length = 0;
    this.bash_partial = "";
    this.bash_singlematch = true;
  }

  // Con_AddToTabList -- johnfitz
  //
  // Adds name to the matches if it starts with partial. type is shown after it
  // in the list ('cvar', 'command', a key's binding), or null for none.
  add(name: string, partial: string, type: string | null): void {
    if (!Con_Match(name, partial)) {
      return;
    }

    let insert = 0;
    for (; insert < this.tablist.length; insert++) {
      if (this.tablist[insert].name === name) {
        return; // avoid duplicates (Ironwail)
      }
      if (name < this.tablist[insert].name) {
        break;
      }
    }

    if (this.tablist.length === 0) {
      this.bash_partial = name;
    } else {
      this.bash_singlematch = false;
      // find max common between bash_partial and name
      let n = 0;
      while (
        n < this.bash_partial.length && n < name.length &&
        this.bash_partial.charAt(n).toLowerCase() ===
          name.charAt(n).toLowerCase()
      ) {
        n++;
      }
      this.bash_partial = this.bash_partial.substring(0, n);
    }

    this.tablist.splice(insert, 0, { name: name, type: type });
  }

  // ParseCommand -- Ironwail
  //
  // Tokenizes the command the cursor is in, from the last ';' or quote, so the
  // argument completions below know which command and argument they are in
  parseCommand(): void {
    const str = Key_LineString(key_lines[key_state.edit_line], 1).substring(
      0,
      key_state.key_linepos - 1,
    );
    let ret = 0;
    let quote = -1;

    for (let i = 0; i < str.length; i++) {
      const c = str.charAt(i);
      if (c === '"') {
        if (quote === -1) {
          quote = ret; // save previous command boundary
          ret = i + 1; // new command
        } else {
          ret = quote; // restore saved cursor
          quote = -1;
        }
      } else if (c === ";") {
        ret = i + 1;
      } else if (quote === -1 && c === "/" && str.charAt(i + 1) === "/") {
        break;
      }
    }

    while (str.charAt(ret) === " ") {
      ret++;
    }

    const buf = str.substring(ret);
    Cmd_TokenizeString(buf);
    this.tab_argc = Cmd_Argc();
    // last arg should always be the one we're trying to complete,
    // so we add a new empty one if the command ends with a space
    if (buf.length > 0 && buf.charAt(buf.length - 1) === " ") {
      this.tab_argc++;
    }
  }

  private completeFileList(
    partial: string,
    dir: string,
    ext: string,
    minsize: number,
  ): void {
    const names = COM_ListFiles(dir, ext, minsize);
    for (let i = 0; i < names.length; i++) {
      this.add(names[i], partial, null);
    }
  }

  // maps over 32k, so not id's b_*.bsp item models (Ironwail ExtraMaps_Init);
  // LibreQuake's item models are up to 42k and are listed
  private completeMaps(partial: string): boolean {
    if (this.tab_argc < 3) {
      this.completeFileList(partial, "maps", "bsp", 32 * 1024);
    }
    return true;
  }

  private completeDemos(partial: string): boolean {
    if (this.tab_argc < 3) {
      this.completeFileList(partial, "", "dem", 0);
    }
    return true;
  }

  private completeBindKeys(partial: string): boolean {
    // fall back to default tab completion after 1st arg (key name)
    if (this.tab_argc > 2) {
      return false;
    }

    for (let i = 0; i < 256; i++) {
      const name = Key_KeynumToString(i);
      if (name !== "<UNKNOWN KEYNUM>") {
        this.add(name, partial, keybindings[i] ? keybindings[i] : null);
      }
    }

    return true;
  }

  private completeUnbindKeys(partial: string): boolean {
    // disable completion after 1st arg (key name)
    if (this.tab_argc > 2) {
      return true;
    }

    for (let i = 0; i < 256; i++) {
      if (keybindings[i]) {
        const name = Key_KeynumToString(i);
        if (name !== "<UNKNOWN KEYNUM>") {
          this.add(name, partial, keybindings[i]);
        }
      }
    }

    return true;
  }

  // Ironwail's table, less game (no mod list here), load and save (the saves
  // are in localStorage) and sky
  private completeArg(command: string, partial: string): boolean {
    switch (command) {
      case "map":
      case "changelevel":
        return this.completeMaps(partial);
      case "record":
      case "playdemo":
      case "timedemo":
        return this.completeDemos(partial);
      case "bind":
        return this.completeBindKeys(partial);
      case "unbind":
        return this.completeUnbindKeys(partial);
      default:
        return false;
    }
  }

  // BuildTabList -- johnfitz
  buildList(partial: string): void {
    this.clearList();
    this.parseCommand();

    if (this.tab_argc >= 2) {
      const name = Cmd_Argv(0);
      const cvar = Cvar_FindVar(name);
      if (cvar !== null) {
        // cvars can only have one argument
        if (this.tab_argc === 2 && typeof cvar.completion === "function") {
          cvar.completion(cvar, partial);
        }
        return;
      }

      if (this.completeArg(name.toLowerCase(), partial)) {
        return;
      }
    }

    if (partial.length === 0) {
      return;
    }

    for (const cvar of cvar_state.cvar_vars.values()) {
      this.add(cvar.name, partial, "cvar");
    }

    for (const cmd of cmd_state.cmd_functions.values()) {
      this.add(cmd.name, partial, "command");
    }

    for (const alias of cmd_state.cmd_alias.values()) {
      this.add(alias.name, partial, "alias");
    }
  }

  private printList(): void {
    Con_SafePrintf("\n");
    for (let i = 0; i < this.tablist.length; i++) {
      const t = this.tablist[i];
      Con_SafePrintf(
        "   " + t.name + (t.type !== null ? " (" + t.type + ")" : "") + "\n",
      );
    }

    Con_SafePrintf("\n");
  }

  // Con_TabComplete -- johnfitz
  //
  // The first Tab lists every match and extends the word to their longest
  // common prefix; further Tabs cycle through the matches (Shift+Tab backwards).
  complete(): void {
    const line = key_lines[key_state.edit_line];

    // if editline is empty, return
    if (line[1] === 0) {
      return;
    }

    // get partial string (space -> cursor)
    if (
      this.key_tabpartial.length === 0 ||
      this.tab_start > key_state.key_linepos
    ) {
      // first time through, find new insert point. (Otherwise, use previous.)
      // work back from cursor until you find a space, quote, semicolon, or prompt
      let c = key_state.key_linepos - 1;
      while (c > 0 && line[c] !== 32 && line[c] !== 34 && line[c] !== 59) {
        c--;
      }
      this.tab_start = c + 1;
    }

    let partial = "";
    for (let i = this.tab_start; i < key_state.key_linepos; i++) {
      partial += String.fromCharCode(line[i]);
    }

    // trim trailing space becuase it screws up string comparisons
    if (partial.length > 0 && partial.charAt(partial.length - 1) === " ") {
      partial = partial.substring(0, partial.length - 1);
    }

    // find a match
    let match: string;
    if (this.key_tabpartial.length === 0) {
      // first time through
      this.key_tabpartial = partial;
      this.buildList(this.key_tabpartial);

      if (this.tablist.length === 0) {
        return;
      }

      // print list if length > 1
      if (this.tablist.length > 1) {
        this.printList();
      }

      // First time, just show maximum matching chars -- S.A.
      match = this.bash_singlematch ? this.tablist[0].name : this.bash_partial;
    } else {
      this.buildList(this.key_tabpartial);

      if (this.tablist.length === 0) {
        return;
      }

      // find current match -- can't save a pointer because the list will be rebuilt each time
      const n = this.tablist.length;
      match = key_state.shift_down ?
        this.tablist[n - 1].name :
        this.tablist[0].name;
      for (let i = 0; i < n; i++) {
        if (this.tablist[i].name.toLowerCase() === partial.toLowerCase()) {
          match = key_state.shift_down ?
            this.tablist[(i + n - 1) % n].name :
            this.tablist[(i + 1) % n].name;
          break;
        }
      }
    }

    // insert new match into edit line, then the chars after the cursor
    const rest = match + Key_LineString(line, key_state.key_linepos);
    let end = this.tab_start;
    for (let i = 0; i < rest.length && end < MAXCMDLINE - 1; i++) {
      line[end++] = rest.charCodeAt(i);
    }
    line[end] = 0;

    let linepos = Math.min(this.tab_start + match.length, end); // set new cursor position

    // if cursor is at end of string, let's append a space to make life easier
    if (
      linepos < MAXCMDLINE - 1 && line[linepos] === 0 && this.bash_singlematch
    ) {
      line[linepos] = 32; // ' '
      linepos++;
      line[linepos] = 0;
      this.key_tabpartial = ""; // restart cycle (Ironwail)
      this.tab_start = linepos;
    }

    key_state.key_linepos = linepos;
  }
}

const tab = new TabCompleter();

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

// DRAWING

/**
 * The input line scrolls horizontally if typing goes beyond the right edge.
 * QuakeSpasm draws the text and then the cursor over it, so the cursor can sit
 * inside the line; id's version wrote the cursor into key_lines. At the end of
 * the line in insert mode the cursor blinks as in id's; elsewhere it is drawn
 * over the character on alternate frames, a block in insert mode and an
 * underscore in overwrite mode (QS has pictures for these).
 */
function Con_DrawInput(): void {
  if (key_state.key_dest !== key_console && !con_state.con_forcedup) {
    return; // don't draw anything
  }

  if (ext.Draw_Character === null) return;

  const text = key_lines[key_state.edit_line];
  const y = con_state.con_vislines - 16;

  // prestep if horizontally scrolling
  let ofs = 0;
  if (key_state.key_linepos >= con_state.con_linewidth) {
    ofs = 1 + key_state.key_linepos - con_state.con_linewidth;
  }

  // draw input string
  for (
    let i = 0;
    i < con_state.con_linewidth && ofs + i < MAXCMDLINE && text[ofs + i] !== 0;
    i++
  ) {
    ext.Draw_Character((i + 1) << 3, y, text[ofs + i]);
  }

  // draw the cursor
  const blink = Math.floor(ext.getRealtime() * con_cursorspeed) & 1;
  const x = (key_state.key_linepos - ofs + 1) << 3;
  if (key_state.key_insert && text[key_state.key_linepos] === 0) {
    ext.Draw_Character(x, y, 10 + blink);
  } else if (blink !== 0) {
    ext.Draw_Character(x, y, key_state.key_insert ? 11 : 95); // '_'
  }
}

/** QuakeSpasm: scrolls the console back (lines > 0) or forward */
export function Con_Scroll(lines: number): void {
  let bs = con_state.con_backscroll + lines;
  const maxscroll = con_state.con_totallines - (_vid.height >> 3) - 1;
  if (bs > maxscroll) {
    bs = maxscroll;
  }
  if (bs < 0) {
    bs = 0;
  }
  con_state.con_backscroll = bs;
}

/** Keep the notify lines below `css_px` CSS pixels from the window top */
export function Con_SetNotifyTop(css_px: number): void {
  runtime.notifyTopCss = css_px;
}

/** Draws the last few lines of output transparently over the game top */
export function Con_DrawNotify(): void {
  if (ext.Draw_Character === null) return;

  // Deviation from the C: the touch controls' top buttons would hide the
  // notify lines (pickup messages), so start below them
  let v = 0;
  if (
    runtime.notifyTopCss > 0 && typeof window !== "undefined" &&
    window.innerHeight > 0
  ) {
    v = Math.ceil(
      runtime.notifyTopCss * ext.Draw_GetVirtualHeight() / window.innerHeight,
    );
  }
  const realtime = ext.getRealtime();
  const linewidth = con_state.con_linewidth;
  const totallines = con_state.con_totallines;

  for (
    let i = conBuf.current - NUM_CON_TIMES + 1;
    i <= conBuf.current;
    i++
  ) {
    if (i < 0) {
      continue;
    }

    const time = conBuf.times[i % NUM_CON_TIMES];
    if (time === 0) {
      continue;
    }

    const age = realtime - time;
    if (age > con_notifytime.value) {
      continue;
    }

    const textStart = (i % totallines) * linewidth;

    for (let x = 0; x < linewidth; x++) {
      ext.Draw_Character((x + 1) << 3, v, conBuf.text[textStart + x]);
    }

    v += 8;
  }

  if (key_state.key_dest === key_message) {
    if (ext.Draw_String !== null) ext.Draw_String(8, v, "say:");

    let x = 0;
    for (; x < key_state.chat_buffer.length; x++) {
      ext.Draw_Character((x + 5) << 3, v, key_state.chat_buffer.charCodeAt(x));
    }

    ext.Draw_Character(
      (x + 5) << 3,
      v,
      10 + (Math.floor(realtime * con_cursorspeed) & 1),
    );

    v += 8;
  }

  if (v > con_state.con_notifylines) {
    con_state.con_notifylines = v;
  }
}

/**
 * Draws the console with the solid background
 * The typing input line at the bottom should only be drawn if typing is allowed
 */
export function Con_DrawConsole(lines: number, drawinput: boolean): void {
  if (lines <= 0) {
    return;
  }

  // draw the background
  if (ext.Draw_ConsoleBackground !== null) ext.Draw_ConsoleBackground(lines);

  // draw the text
  con_state.con_vislines = lines;

  const rows = (lines - 16) >> 3; // rows of text to draw
  let y = lines - 16 - (rows << 3); // may start slightly negative
  const linewidth = con_state.con_linewidth;
  const totallines = con_state.con_totallines;
  const backscroll = con_state.con_backscroll;

  for (
    let i = conBuf.current - rows + 1;
    i <= conBuf.current;
    i++, y += 8
  ) {
    let j = i - backscroll;
    if (j < 0) {
      j = 0;
    }

    const textStart = (j % totallines) * linewidth;

    if (ext.Draw_Character !== null) {
      for (let x = 0; x < linewidth; x++) {
        ext.Draw_Character((x + 1) << 3, y, conBuf.text[textStart + x]);
      }
    }
  }

  // draw the input prompt, user text, and cursor if desired
  if (drawinput) {
    Con_DrawInput();
  }
}

export function Con_NotifyBox(text: string): void {
  // during startup for sound / cd warnings
  Con_Printf(
    "\n\n\x1d\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1f\n",
  );
  Con_Printf(text);
  Con_Printf("Press a key.\n");
  Con_Printf(
    "\x1d\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1f\n",
  );

  // In browser, we can't block. This would need to be async.
  // For now, just print the notification.
}

// INTERNAL HELPERS

// sprintf implementation supporting width, precision, and flags for Quake format strings
export function _sprintf(fmt: string, ...args: unknown[]): string {
  if (typeof fmt !== "string") return String(fmt);

  let result = "";
  let argIdx = 0;
  let i = 0;

  while (i < fmt.length) {
    if (fmt[i] === "%" && i + 1 < fmt.length) {
      i++;

      // Parse flags: -, +, 0, space, #
      let leftAlign = false;
      let zeroPad = false;
      let plusSign = false;
      let spaceSign = false;

      let parsing = true;
      while (i < fmt.length && parsing) {
        switch (fmt[i]) {
          case "-":
            leftAlign = true;
            i++;
            break;
          case "0":
            zeroPad = true;
            i++;
            break;
          case "+":
            plusSign = true;
            i++;
            break;
          case " ":
            spaceSign = true;
            i++;
            break;
          case "#":
            i++;
            break; // ignore # flag
          default:
            parsing = false;
            break;
        }
      }

      // Parse width
      let width = 0;
      while (i < fmt.length && fmt[i] >= "0" && fmt[i] <= "9") {
        width = width * 10 + (fmt.charCodeAt(i) - 48);
        i++;
      }

      // Parse precision
      let precision = -1;
      if (i < fmt.length && fmt[i] === ".") {
        i++;
        precision = 0;
        while (i < fmt.length && fmt[i] >= "0" && fmt[i] <= "9") {
          precision = precision * 10 + (fmt.charCodeAt(i) - 48);
          i++;
        }
      }

      // Parse conversion specifier
      let str = "";
      if (i < fmt.length) {
        switch (fmt[i]) {
          case "s": {
            const val = args[argIdx++];
            str = val !== null && val !== undefined ? String(val) : "";
            if (precision >= 0 && str.length > precision) {
              str = str.substring(0, precision);
            }
            break;
          }
          case "d":
          case "i": {
            // C converts to int, which truncates toward zero
            const val = args[argIdx++];
            const num = Math.trunc(Number(val));
            const n = Number.isNaN(num) ? 0 : num;
            str = String(Math.abs(n));
            if (n < 0) str = "-" + str;
            else if (plusSign) str = "+" + str;
            else if (spaceSign) str = " " + str;
            break;
          }
          case "f": {
            const val = args[argIdx++];
            const num = Number(val);
            const n = Number.isNaN(num) ? 0.0 : num;
            const prec = precision >= 0 ? precision : 6;
            str = n.toFixed(prec);
            if (plusSign && n >= 0) str = "+" + str;
            else if (spaceSign && n >= 0) str = " " + str;
            break;
          }
          case "u":
          case "x":
          case "X": {
            // unsigned 32-bit, as the C int argument is reinterpreted
            const val = args[argIdx++];
            const num = Math.trunc(Number(val));
            const n = Number.isNaN(num) ? 0 : (num >>> 0);
            if (fmt[i] === "u") {
              str = String(n);
            } else if (fmt[i] === "x") {
              str = n.toString(16);
            } else {
              str = n.toString(16).toUpperCase();
            }
            break;
          }
          case "c": {
            const val = args[argIdx++];
            str = String.fromCharCode(
              val !== null && val !== undefined ? Number(val) : 0,
            );
            break;
          }
          case "%":
            str = "%";
            break;
          default:
            str = fmt[i];
            break;
        }
      }

      // Apply width padding
      if (width > 0 && str.length < width) {
        const padChar = (zeroPad && !leftAlign) ? "0" : " ";
        const padLen = width - str.length;
        const padding = padChar.repeat(padLen);
        if (leftAlign) {
          str = str + padding;
        } else {
          // For zero-padded negative numbers, put '-' before zeros
          if (zeroPad && str.length > 0 && str[0] === "-") {
            str = "-" + padding + str.substring(1);
          } else {
            str = padding + str;
          }
        }
      }

      result += str;
      i++;
    } else {
      result += fmt[i];
      i++;
    }
  }

  return result;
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
