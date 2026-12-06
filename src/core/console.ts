/// <reference lib="dom" />
// Origin: WinQuake/console.c; WinQuake/console.h; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
// developer console

import { URL_SAFE } from "../platform/trust.ts";
import {
  INPUT_RegisterPort,
  key_console,
  key_game,
  key_message,
} from "../platform/input_port.ts";
import { HOSTHIDDEN_RegisterPort } from "../platform/host_hidden_port.ts";
import { Storage_SetSetting } from "../platform/storage_port.ts";
import { STORAGE_RegisterPort } from "../platform/userdata_port.ts";

import {
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_TokenizeString,
} from "./cmd.ts";
import { Cvar_FindVar, Cvar_RegisterVariable } from "./cvar.ts";
import {
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  keybindings,
  MAXCMDLINE,
} from "./key_tables.ts";
import { COM_ListFiles } from "./pak.ts";
import { con_state } from "./con_state.ts";
import { key_state } from "./key_state.ts";
import { game_client_state } from "./game_client.ts";
import { cvar_state } from "./cvar_state.ts";
import { cmd_state } from "./cmd_state.ts";

// CONSOLE CONSTANTS

const CON_TEXTSIZE = 16384;
const NUM_CON_TIMES = 4;

// CONSOLE STATE

// con_linewidth, con_forcedup, con_totallines, con_backscroll, con_vislines,
// con_initialized and con_notifylines are con_state's (con_state.ts)

const con_cursorspeed = 4;

let con_current = 0; // where next message will be printed
let con_x = 0; // offset in current line for next print
let con_text: number[] | null = null; // allocated by Con_Init

const con_notifytime = {
  name: "con_notifytime",
  string: "3",
  value: 3,
  flags: URL_SAFE,
}; // seconds

const con_times = new Float32Array(NUM_CON_TIMES); // realtime time the line was generated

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
  scr_disabled_for_loading?: boolean;
}

let _cls: ConClientStatic = { state: 0, signon: 0 };
let _realVid: ConVid = { width: 640, height: 480 };
let _Draw_GetVirtualWidth = () => _realVid.width;
let _Draw_GetVirtualHeight = () => _realVid.height;
const _vid = {
  get width() {
    return _Draw_GetVirtualWidth();
  },
  get height() {
    return _Draw_GetVirtualHeight();
  },
};
let _getRealtime = () => 0;
let _scr_disabled_for_loading = false;
let _developer = { value: 0 };
let _Draw_Character: ((x: number, y: number, num: number) => void) | null =
  null;
let _Draw_String: ((x: number, y: number, str: string) => void) | null = null;
let _Draw_ConsoleBackground: ((lines: number) => void) | null = null;
let _S_LocalSound: ((name: string) => void) | null = null;

// Static variable for Con_Print
let cr = false;

export function Con_SetExternals(externals: ConExternals): void {
  if (externals.cls) _cls = externals.cls;
  if (externals.vid) _realVid = externals.vid;
  if (externals.Draw_GetVirtualWidth) {
    _Draw_GetVirtualWidth = externals.Draw_GetVirtualWidth;
  }
  if (externals.Draw_GetVirtualHeight) {
    _Draw_GetVirtualHeight = externals.Draw_GetVirtualHeight;
  }
  if (externals.getRealtime) _getRealtime = externals.getRealtime;
  if (externals.developer) _developer = externals.developer;
  if (externals.Draw_Character) _Draw_Character = externals.Draw_Character;
  if (externals.Draw_String) _Draw_String = externals.Draw_String;
  if (externals.Draw_ConsoleBackground) {
    _Draw_ConsoleBackground = externals.Draw_ConsoleBackground;
  }
  if (externals.S_LocalSound) _S_LocalSound = externals.S_LocalSound;
  if (externals.scr_disabled_for_loading !== undefined) {
    _scr_disabled_for_loading = externals.scr_disabled_for_loading;
  }
}

export function Con_ToggleConsole_f(): void {
  const client = game_client_state.client;
  if (key_state.key_dest === key_console) {
    if (_cls.state === 2) { // ca_connected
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
  con_times.fill(0);
}

export function Con_Clear_f(): void {
  if (con_text) {
    for (let i = 0; i < CON_TEXTSIZE; i++) {
      con_text[i] = 32; // ' '
    }
  }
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
  const width = con_state.con_linewidth;
  const total = con_state.con_totallines;
  let text = "";
  let started = false; // skip initial empty lines
  for (let l = Math.max(0, con_current - total + 1); l <= con_current; l++) {
    const start = (l % total) * width;
    let end = width;
    while (end > 0 && con_text![start + end - 1] === 32) end--;
    if (end === 0 && started === false) continue;
    started = true;
    for (let x = 0; x < end; x++) {
      text += String.fromCharCode(con_text![start + x] & 0x7f);
    }
    text += "\n";
  }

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
  for (let i = 0; i < NUM_CON_TIMES; i++) {
    con_times[i] = 0;
  }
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
  let width = (_vid.width >> 3) - 2;

  if (width === con_state.con_linewidth) {
    return;
  }

  if (width < 1) {
    // video hasn't been initialized yet
    width = 38;
    con_state.con_linewidth = width;
    con_state.con_totallines = Math.floor(
      CON_TEXTSIZE / con_state.con_linewidth,
    );

    if (con_text) {
      for (let i = 0; i < CON_TEXTSIZE; i++) {
        con_text[i] = 32; // ' '
      }
    }
  } else {
    const oldwidth = con_state.con_linewidth;
    con_state.con_linewidth = width;
    const oldtotallines = con_state.con_totallines;
    con_state.con_totallines = Math.floor(
      CON_TEXTSIZE / con_state.con_linewidth,
    );
    let numlines = oldtotallines;

    if (con_state.con_totallines < numlines) {
      numlines = con_state.con_totallines;
    }

    let numchars = oldwidth;

    if (con_state.con_linewidth < numchars) {
      numchars = con_state.con_linewidth;
    }

    const tbuf = new Array(CON_TEXTSIZE);
    for (let i = 0; i < CON_TEXTSIZE; i++) {
      tbuf[i] = con_text![i]; // Con_Init runs this branch only after allocating
    }

    for (let i = 0; i < CON_TEXTSIZE; i++) {
      con_text![i] = 32; // ' '
    }

    for (let i = 0; i < numlines; i++) {
      for (let j = 0; j < numchars; j++) {
        con_text![
          (con_state.con_totallines - 1 - i) * con_state.con_linewidth + j
        ] = tbuf[
          ((con_current - i + oldtotallines) %
              oldtotallines) * oldwidth + j
        ];
      }
    }

    Con_ClearNotify();
  }

  con_state.con_backscroll = 0;
  con_current = con_state.con_totallines - 1;
}

export function Con_Init(): void {
  con_text = new Array(CON_TEXTSIZE);
  for (let i = 0; i < CON_TEXTSIZE; i++) {
    con_text[i] = 32; // ' '
  }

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

function Con_Linefeed(): void {
  con_x = 0;
  con_current++;

  const linewidth = con_state.con_linewidth;
  const start = (con_current % con_state.con_totallines) * linewidth;
  for (let i = 0; i < linewidth; i++) {
    con_text![start + i] = 32; // ' '
  }
}

// Con_Print
//
// Handles cursor positioning, line wrapping, etc
// All console printing must go through this in order to be logged to disk
// If no console is visible, the notify window will pop up.

// Web-only: src/games/quake/agent/agent_core.ts sees every console line (null
// when no agent is attached)
let con_agent_hook: ((txt: string) => void) | null = null;
export function Con_SetAgentHook(fn: ((txt: string) => void) | null): void {
  con_agent_hook = fn;
}

export function Con_Print(txt: string): void {
  if (con_agent_hook !== null) con_agent_hook(txt);

  con_state.con_backscroll = 0;

  // Nothing this loop calls (Con_Linefeed, _getRealtime) resizes the console
  const linewidth = con_state.con_linewidth;
  const totallines = con_state.con_totallines;
  let pos = 0;
  let mask = 0;

  if (txt.charCodeAt(0) === 1) {
    mask = 128; // go to colored text
    // play talk wav
    if (_S_LocalSound) _S_LocalSound("misc/talk.wav");
    pos++;
  } else if (txt.charCodeAt(0) === 2) {
    mask = 128; // go to colored text
    pos++;
  }

  while (pos < txt.length) {
    const c = txt.charCodeAt(pos);

    // count word length
    let l;
    for (l = 0; l < linewidth; l++) {
      if (pos + l >= txt.length || txt.charCodeAt(pos + l) <= 32) {
        break;
      }
    }

    // word wrap
    if (
      l !== linewidth && (con_x + l > linewidth)
    ) {
      con_x = 0;
    }

    pos++;

    if (cr) {
      con_current--;
      cr = false;
    }

    if (con_x === 0) {
      Con_Linefeed();
      // mark time for transparent overlay
      if (con_current >= 0) {
        const rt = _getRealtime();
        con_times[con_current % NUM_CON_TIMES] = rt;
      }
    }

    if (c === 10) { // '\n'
      // Also set timestamp when newline is processed (ensures notify works even with unusual message flow)
      if (con_current >= 0) {
        const rt = _getRealtime();
        if (rt > 0) {
          con_times[con_current % NUM_CON_TIMES] = rt;
        }
      }
      con_x = 0;
    } else if (c === 13) { // '\r'
      con_x = 0;
      cr = true;
    } else {
      // display character and advance
      const y = con_current % totallines;
      con_text![y * linewidth + con_x] = c | mask;
      con_x++;
      if (con_x >= linewidth) {
        con_x = 0;
      }
    }
  }
}

// Con_Printf
//
// Handles cursor positioning, line wrapping, etc
let inupdate = false;

export function Con_Printf(...args: [fmt: string, ...unknown[]]): void {
  // Format the message - simple concatenation since JS doesn't have vsprintf
  let msg = "";
  if (args.length === 1) {
    msg = String(args[0]);
  } else {
    // Simple printf-style formatting
    msg = _sprintf(args[0], ...args.slice(1));
  }

  if (!con_state.con_initialized) {
    return;
  }

  // write it to the scrollable buffer
  Con_Print(msg);

  // update the screen if the console is displayed
  if (_cls.signon !== 4 && !_scr_disabled_for_loading) { // SIGNONS = 4
    // protect against infinite loop if something in SCR_UpdateScreen calls Con_Printf
    if (!inupdate) {
      inupdate = true;
      try {
        const client = game_client_state.client;
        if (client !== null) client.updateScreen();
      } finally {
        // web: a throw here doesn't end the program (host_guard.ts)
        inupdate = false;
      }
    }
  }
}

/** A Con_Printf that only shows up if the "developer" cvar is set */
export function Con_DPrintf(...args: [fmt: string, ...unknown[]]): void {
  if (!_developer.value) {
    return; // don't confuse non-developers with techie stuff...
  }

  Con_Printf(...args);
}

/** Okay to call even when the screen can't be updated */
export function Con_SafePrintf(
  ...args: [fmt: string, ...unknown[]]
): void {
  const temp = _scr_disabled_for_loading;
  _scr_disabled_for_loading = true;
  Con_Printf(...args);
  _scr_disabled_for_loading = temp;
}

// TAB COMPLETION
//
// johnfitz/QuakeSpasm, with Ironwail's argument completion. Not in id's
// console.c, whose Tab only completed a command or cvar name. Names match by
// prefix, ignoring case (QS compares case, Ironwail ignores it and matches
// anywhere in the name).

let key_tabpartial = ""; // the word being cycled through; empty on the first Tab
let tab_start = 0; // QS's static c: where that word starts in the edit line
let tab_argc = 0; // arguments up to the cursor, counting an empty one after a space

// tablist is kept sorted by name
/** Ironwail's tab_t: a tab completion match */
interface tab_t {
  name: string;
  /** shown after the name ("cvar", "command", a key's binding), or null */
  type: string | null;
}

const tablist: tab_t[] = [];

// bash_partial is the string that can be expanded,
// aka Linux Bash shell. -- S.A.
let bash_partial = "";
let bash_singlematch = true;

export function Con_ResetTabComplete(): void {
  key_tabpartial = "";
}

function Con_Match(str: string, partial: string): boolean {
  return str.length >= partial.length &&
    str.substring(0, partial.length).toLowerCase() === partial.toLowerCase();
}

// Con_AddToTabList -- johnfitz
//
// Adds name to the matches if it starts with partial. type is shown after it in
// the list ('cvar', 'command', a key's binding), or null for none.
export function Con_AddToTabList(
  name: string,
  partial: string,
  type: string | null,
): void {
  if (!Con_Match(name, partial)) {
    return;
  }

  let insert = 0;
  for (; insert < tablist.length; insert++) {
    if (tablist[insert].name === name) {
      return; // avoid duplicates (Ironwail)
    }
    if (name < tablist[insert].name) {
      break;
    }
  }

  if (tablist.length === 0) {
    bash_partial = name;
  } else {
    bash_singlematch = false;
    // find max common between bash_partial and name
    let n = 0;
    while (
      n < bash_partial.length && n < name.length &&
      bash_partial.charAt(n).toLowerCase() === name.charAt(n).toLowerCase()
    ) {
      n++;
    }
    bash_partial = bash_partial.substring(0, n);
  }

  tablist.splice(insert, 0, { name: name, type: type });
}

// ParseCommand -- Ironwail
//
// Tokenizes the command the cursor is in, from the last ';' or quote, so the
// argument completions below know which command and argument they are in
function ParseCommand(): void {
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
  tab_argc = Cmd_Argc();
  // last arg should always be the one we're trying to complete,
  // so we add a new empty one if the command ends with a space
  if (buf.length > 0 && buf.charAt(buf.length - 1) === " ") {
    tab_argc++;
  }
}

function CompleteFileList(
  partial: string,
  dir: string,
  ext: string,
  minsize: number,
): void {
  const names = COM_ListFiles(dir, ext, minsize);
  for (let i = 0; i < names.length; i++) {
    Con_AddToTabList(names[i], partial, null);
  }
}

// maps over 32k, so not id's b_*.bsp item models (Ironwail ExtraMaps_Init);
// LibreQuake's item models are up to 42k and are listed
function CompleteMaps(partial: string): boolean {
  if (tab_argc < 3) {
    CompleteFileList(partial, "maps", "bsp", 32 * 1024);
  }
  return true;
}

function CompleteDemos(partial: string): boolean {
  if (tab_argc < 3) {
    CompleteFileList(partial, "", "dem", 0);
  }
  return true;
}

function CompleteBindKeys(partial: string): boolean {
  // fall back to default tab completion after 1st arg (key name)
  if (tab_argc > 2) {
    return false;
  }

  for (let i = 0; i < 256; i++) {
    const name = Key_KeynumToString(i);
    if (name !== "<UNKNOWN KEYNUM>") {
      Con_AddToTabList(name, partial, keybindings[i] ? keybindings[i] : null);
    }
  }

  return true;
}

function CompleteUnbindKeys(partial: string): boolean {
  // disable completion after 1st arg (key name)
  if (tab_argc > 2) {
    return true;
  }

  for (let i = 0; i < 256; i++) {
    if (keybindings[i]) {
      const name = Key_KeynumToString(i);
      if (name !== "<UNKNOWN KEYNUM>") {
        Con_AddToTabList(name, partial, keybindings[i]);
      }
    }
  }

  return true;
}

// Ironwail's table, less game (no mod list here), load and save (the saves
// are in localStorage) and sky
const arg_completion_types = [
  { command: "map", fn: CompleteMaps },
  { command: "changelevel", fn: CompleteMaps },
  { command: "record", fn: CompleteDemos },
  { command: "playdemo", fn: CompleteDemos },
  { command: "timedemo", fn: CompleteDemos },
  { command: "bind", fn: CompleteBindKeys },
  { command: "unbind", fn: CompleteUnbindKeys },
];

// BuildTabList -- johnfitz
function BuildTabList(partial: string): void {
  tablist.length = 0;
  bash_partial = "";
  bash_singlematch = true;

  ParseCommand();

  if (tab_argc >= 2) {
    const name = Cmd_Argv(0);
    const cvar = Cvar_FindVar(name);
    if (cvar !== null) {
      // cvars can only have one argument
      if (tab_argc === 2 && typeof cvar.completion === "function") {
        cvar.completion(cvar, partial);
      }
      return;
    }

    for (let i = 0; i < arg_completion_types.length; i++) {
      // arg_completion contains a command we can complete the arguments
      // for (like "map") and a list of all the maps.
      if (name.toLowerCase() === arg_completion_types[i].command) {
        if (arg_completion_types[i].fn(partial)) {
          return;
        }
        break;
      }
    }
  }

  if (partial.length === 0) {
    return;
  }

  for (let cvar = cvar_state.cvar_vars; cvar !== null; cvar = cvar.next) {
    Con_AddToTabList(cvar.name, partial, "cvar");
  }

  for (let cmd = cmd_state.cmd_functions; cmd !== null; cmd = cmd.next) {
    Con_AddToTabList(cmd.name, partial, "command");
  }

  for (let alias = cmd_state.cmd_alias; alias !== null; alias = alias.next) {
    Con_AddToTabList(alias.name, partial, "alias");
  }
}

function Con_PrintTabList(): void {
  Con_SafePrintf("\n");
  for (let i = 0; i < tablist.length; i++) {
    const t = tablist[i];
    Con_SafePrintf(
      "   " + t.name + (t.type !== null ? " (" + t.type + ")" : "") + "\n",
    );
  }

  Con_SafePrintf("\n");
}

// Con_TabComplete -- johnfitz
//
// The first Tab lists every match and extends the word to their longest common
// prefix; further Tabs cycle through the matches (Shift+Tab backwards).
export function Con_TabComplete(): void {
  const line = key_lines[key_state.edit_line];

  // if editline is empty, return
  if (line[1] === 0) {
    return;
  }

  // get partial string (space -> cursor)
  if (key_tabpartial.length === 0 || tab_start > key_state.key_linepos) {
    // first time through, find new insert point. (Otherwise, use previous.)
    // work back from cursor until you find a space, quote, semicolon, or prompt
    let c = key_state.key_linepos - 1;
    while (c > 0 && line[c] !== 32 && line[c] !== 34 && line[c] !== 59) {
      c--;
    }
    tab_start = c + 1;
  }

  let partial = "";
  for (let i = tab_start; i < key_state.key_linepos; i++) {
    partial += String.fromCharCode(line[i]);
  }

  // trim trailing space becuase it screws up string comparisons
  if (partial.length > 0 && partial.charAt(partial.length - 1) === " ") {
    partial = partial.substring(0, partial.length - 1);
  }

  // find a match
  let match;
  if (key_tabpartial.length === 0) {
    // first time through
    key_tabpartial = partial;
    BuildTabList(key_tabpartial);

    if (tablist.length === 0) {
      return;
    }

    // print list if length > 1
    if (tablist.length > 1) {
      Con_PrintTabList();
    }

    // First time, just show maximum matching chars -- S.A.
    match = bash_singlematch ? tablist[0].name : bash_partial;
  } else {
    BuildTabList(key_tabpartial);

    if (tablist.length === 0) {
      return;
    }

    // find current match -- can't save a pointer because the list will be rebuilt each time
    const n = tablist.length;
    match = key_state.shift_down ? tablist[n - 1].name : tablist[0].name;
    for (let i = 0; i < n; i++) {
      if (tablist[i].name.toLowerCase() === partial.toLowerCase()) {
        match = key_state.shift_down ?
          tablist[(i + n - 1) % n].name :
          tablist[(i + 1) % n].name;
        break;
      }
    }
  }

  // insert new match into edit line, then the chars after the cursor
  const rest = match + Key_LineString(line, key_state.key_linepos);
  let end = tab_start;
  for (let i = 0; i < rest.length && end < MAXCMDLINE - 1; i++) {
    line[end++] = rest.charCodeAt(i);
  }
  line[end] = 0;

  let linepos = Math.min(tab_start + match.length, end); // set new cursor position

  // if cursor is at end of string, let's append a space to make life easier
  if (linepos < MAXCMDLINE - 1 && line[linepos] === 0 && bash_singlematch) {
    line[linepos] = 32; // ' '
    linepos++;
    line[linepos] = 0;
    key_tabpartial = ""; // restart cycle (Ironwail)
    tab_start = linepos;
  }

  key_state.key_linepos = linepos;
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

  if (!_Draw_Character) return;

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
    _Draw_Character((i + 1) << 3, y, text[ofs + i]);
  }

  // draw the cursor
  const blink = Math.floor(_getRealtime() * con_cursorspeed) & 1;
  const x = (key_state.key_linepos - ofs + 1) << 3;
  if (key_state.key_insert && text[key_state.key_linepos] === 0) {
    _Draw_Character(x, y, 10 + blink);
  } else if (blink !== 0) {
    _Draw_Character(x, y, key_state.key_insert ? 11 : 95); // '_'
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

/** CSS pixels at the window top covered by the touch controls; set by touch.ts */
let con_notify_top_css = 0;

/** Keep the notify lines below `css_px` CSS pixels from the window top */
export function Con_SetNotifyTop(css_px: number): void {
  con_notify_top_css = css_px;
}

/** Draws the last few lines of output transparently over the game top */
export function Con_DrawNotify(): void {
  if (!_Draw_Character) return;

  // Deviation from the C: the touch controls' top buttons would hide the
  // notify lines (pickup messages), so start below them
  let v = 0;
  if (
    con_notify_top_css > 0 && typeof window !== "undefined" &&
    window.innerHeight > 0
  ) {
    v = Math.ceil(
      con_notify_top_css * _Draw_GetVirtualHeight() / window.innerHeight,
    );
  }
  const realtime = _getRealtime();
  const linewidth = con_state.con_linewidth;
  const totallines = con_state.con_totallines;

  for (let i = con_current - NUM_CON_TIMES + 1; i <= con_current; i++) {
    if (i < 0) {
      continue;
    }

    const time = con_times[i % NUM_CON_TIMES];
    if (time === 0) {
      continue;
    }

    const age = realtime - time;
    if (age > con_notifytime.value) {
      continue;
    }

    const textStart = (i % totallines) * linewidth;

    for (let x = 0; x < linewidth; x++) {
      _Draw_Character((x + 1) << 3, v, con_text![textStart + x]);
    }

    v += 8;
  }

  if (key_state.key_dest === key_message) {
    if (_Draw_String) _Draw_String(8, v, "say:");

    if (_Draw_Character) {
      let x = 0;
      for (; x < key_state.chat_buffer.length; x++) {
        _Draw_Character((x + 5) << 3, v, key_state.chat_buffer.charCodeAt(x));
      }

      _Draw_Character(
        (x + 5) << 3,
        v,
        10 + (Math.floor(realtime * con_cursorspeed) & 1),
      );
    }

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
  if (_Draw_ConsoleBackground) _Draw_ConsoleBackground(lines);

  // draw the text
  con_state.con_vislines = lines;

  const rows = (lines - 16) >> 3; // rows of text to draw
  let y = lines - 16 - (rows << 3); // may start slightly negative
  const linewidth = con_state.con_linewidth;
  const totallines = con_state.con_totallines;
  const backscroll = con_state.con_backscroll;

  for (let i = con_current - rows + 1; i <= con_current; i++, y += 8) {
    let j = i - backscroll;
    if (j < 0) {
      j = 0;
    }

    const textStart = (j % totallines) * linewidth;

    if (_Draw_Character) {
      for (let x = 0; x < linewidth; x++) {
        _Draw_Character((x + 1) << 3, y, con_text![textStart + x]);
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
            str = val != null ? String(val) : "";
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
            const n = isNaN(num) ? 0 : num;
            str = String(Math.abs(n));
            if (n < 0) str = "-" + str;
            else if (plusSign) str = "+" + str;
            else if (spaceSign) str = " " + str;
            break;
          }
          case "f": {
            const val = args[argIdx++];
            const num = Number(val);
            const n = isNaN(num) ? 0.0 : num;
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
            const n = isNaN(num) ? 0 : (num >>> 0);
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
            str = String.fromCharCode(val != null ? Number(val) : 0);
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
