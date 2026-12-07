// Origin: QuakeSpasm Quake/console.c; Ironwail Quake/console.c
// Console tab completion (johnfitz/QuakeSpasm, with Ironwail's argument
// completion). Not in id's console.c, whose Tab only completed a command or
// cvar name. Names match by prefix, ignoring case.

import { Con_Printf } from "../com_args.ts";
import {
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  keybindings,
  MAXCMDLINE,
} from "../key_tables.ts";
import { key_state } from "../key_state.ts";
import { COM_ListFiles } from "../pak.ts";
import { CommandLine } from "./cmd_args.ts";
import {
  type cmd_function_t,
  cmd_state,
  type cmdalias_t,
} from "./cmd_state.ts";
import { Cvar_FindVar, type cvar_t } from "./cvar.ts";
import { cvar_state } from "./cvar_state.ts";

/** Ironwail's tab_t: a tab completion match */
export interface tab_t {
  name: string;
  /** shown after the name ("cvar", "command", a key's binding), or null */
  type: string | null;
}

/** Optional lookup and output sources for `TabCompleter` (defaults to engine globals). */
export interface TabCompleterSources {
  findVar: (name: string) => cvar_t | null;
  cvars: () => Iterable<cvar_t>;
  commands: () => Iterable<cmd_function_t>;
  aliases: () => Iterable<cmdalias_t>;
  listFiles: (dir: string, ext: string, minsize: number) => string[];
  safePrintf: (fmt: string, ...args: unknown[]) => void;
}

function matchesPrefixLower(str: string, partialLower: string): boolean {
  const len = partialLower.length;
  if (str.length < len) return false;
  if (len === 0) return true;
  return str.substring(0, len).toLowerCase() === partialLower;
}

function lowerBound(list: readonly tab_t[], name: string): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].name < name) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

const DEFAULT_SOURCES: TabCompleterSources = {
  findVar: Cvar_FindVar,
  cvars: () => cvar_state.cvar_vars.values(),
  commands: () => cmd_state.cmd_functions.values(),
  aliases: () => cmd_state.cmd_alias.values(),
  listFiles: COM_ListFiles,
  safePrintf: Con_Printf,
};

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
  readonly #sources: TabCompleterSources;
  readonly #parseLine = new CommandLine();

  constructor(sources?: Partial<TabCompleterSources>) {
    this.#sources = sources !== undefined ?
      { ...DEFAULT_SOURCES, ...sources } :
      DEFAULT_SOURCES;
  }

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
    this.#addWithLower(name, partial.toLowerCase(), type);
  }

  #addWithLower(
    name: string,
    partialLower: string,
    type: string | null,
  ): void {
    if (matchesPrefixLower(name, partialLower) === false) {
      return;
    }

    const insert = lowerBound(this.tablist, name);
    if (insert < this.tablist.length && this.tablist[insert].name === name) {
      return; // avoid duplicates (Ironwail)
    }

    if (this.tablist.length === 0) {
      this.bash_partial = name;
    } else {
      this.bash_singlematch = false;
      // find max common between bash_partial and name
      const max = Math.min(this.bash_partial.length, name.length);
      let n = 0;
      while (
        n < max &&
        this.bash_partial[n].toLowerCase() === name[n].toLowerCase()
      ) {
        n++;
      }
      this.bash_partial = this.bash_partial.substring(0, n);
    }

    this.tablist.splice(insert, 0, { name, type });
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
      const ch = str.charCodeAt(i);
      if (ch === 34) { // '"'
        if (quote === -1) {
          quote = ret; // save previous command boundary
          ret = i + 1; // new command
        } else {
          ret = quote; // restore saved cursor
          quote = -1;
        }
      } else if (ch === 59) { // ';'
        ret = i + 1;
      } else if (
        quote === -1 && ch === 47 && i + 1 < str.length &&
        str.charCodeAt(i + 1) === 47
      ) {
        break;
      }
    }

    while (ret < str.length && str.charCodeAt(ret) === 32) {
      ret++;
    }

    const buf = str.substring(ret);
    this.#parseLine.tokenize(buf);
    this.tab_argc = this.#parseLine.argc;
    // last arg should always be the one we're trying to complete,
    // so we add a new empty one if the command ends with a space
    if (buf.length > 0 && buf.charCodeAt(buf.length - 1) === 32) {
      this.tab_argc++;
    }
  }

  #completeFileList(
    partialLower: string,
    dir: string,
    ext: string,
    minsize: number,
  ): void {
    const names = this.#sources.listFiles(dir, ext, minsize);
    for (let i = 0; i < names.length; i++) {
      this.#addWithLower(names[i], partialLower, null);
    }
  }

  // maps over 32k, so not id's b_*.bsp item models (Ironwail ExtraMaps_Init);
  // LibreQuake's item models are up to 42k and are listed
  #completeMaps(partialLower: string): boolean {
    if (this.tab_argc < 3) {
      this.#completeFileList(partialLower, "maps", "bsp", 32 * 1024);
    }
    return true;
  }

  #completeDemos(partialLower: string): boolean {
    if (this.tab_argc < 3) {
      this.#completeFileList(partialLower, "", "dem", 0);
    }
    return true;
  }

  #completeBindKeys(partialLower: string): boolean {
    // fall back to default tab completion after 1st arg (key name)
    if (this.tab_argc > 2) {
      return false;
    }

    for (let i = 0; i < 256; i++) {
      const name = Key_KeynumToString(i);
      if (name !== "<UNKNOWN KEYNUM>") {
        const binding = keybindings[i];
        this.#addWithLower(
          name,
          partialLower,
          binding !== null && binding.length > 0 ? binding : null,
        );
      }
    }

    return true;
  }

  #completeUnbindKeys(partialLower: string): boolean {
    // disable completion after 1st arg (key name)
    if (this.tab_argc > 2) {
      return true;
    }

    for (let i = 0; i < 256; i++) {
      const binding = keybindings[i];
      if (binding !== null && binding.length > 0) {
        const name = Key_KeynumToString(i);
        if (name !== "<UNKNOWN KEYNUM>") {
          this.#addWithLower(name, partialLower, binding);
        }
      }
    }

    return true;
  }

  // Ironwail's table, less game (no mod list here), load and save (the saves
  // are in localStorage) and sky
  #completeArg(command: string, partialLower: string): boolean {
    switch (command) {
      case "map":
      case "changelevel":
        return this.#completeMaps(partialLower);
      case "record":
      case "playdemo":
      case "timedemo":
        return this.#completeDemos(partialLower);
      case "bind":
        return this.#completeBindKeys(partialLower);
      case "unbind":
        return this.#completeUnbindKeys(partialLower);
      default:
        return false;
    }
  }

  // BuildTabList -- johnfitz
  buildList(partial: string): void {
    this.clearList();
    this.parseCommand();

    const partialLower = partial.toLowerCase();

    if (this.tab_argc >= 2) {
      const name = this.#parseLine.argv(0);
      const cvar = this.#sources.findVar(name);
      if (cvar !== null) {
        // cvars can only have one argument
        if (this.tab_argc === 2 && typeof cvar.completion === "function") {
          cvar.completion(cvar, partial);
        }
        return;
      }

      if (this.#completeArg(name.toLowerCase(), partialLower) === true) {
        return;
      }
    }

    if (partialLower.length === 0) {
      return;
    }

    for (const cvar of this.#sources.cvars()) {
      this.#addWithLower(cvar.name, partialLower, "cvar");
    }

    for (const cmd of this.#sources.commands()) {
      this.#addWithLower(cmd.name, partialLower, "command");
    }

    for (const alias of this.#sources.aliases()) {
      this.#addWithLower(alias.name, partialLower, "alias");
    }
  }

  #printList(): void {
    const safePrintf = this.#sources.safePrintf;
    safePrintf("\n");
    for (let i = 0; i < this.tablist.length; i++) {
      const t = this.tablist[i];
      const suffix = t.type !== null ? ` (${t.type})` : "";
      safePrintf(`   ${t.name}${suffix}\n`);
    }
    safePrintf("\n");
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

    let partialEnd = key_state.key_linepos;
    // trim trailing space because it screws up string comparisons
    if (partialEnd > this.tab_start && line[partialEnd - 1] === 32) {
      partialEnd--;
    }
    const partial = partialEnd > this.tab_start ?
      String.fromCharCode.apply(null, line.slice(this.tab_start, partialEnd)) :
      "";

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
        this.#printList();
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
      const partialLower = partial.toLowerCase();
      match = key_state.shift_down === true ?
        this.tablist[n - 1].name :
        this.tablist[0].name;
      for (let i = 0; i < n; i++) {
        if (this.tablist[i].name.toLowerCase() === partialLower) {
          match = key_state.shift_down === true ?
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
      linepos < MAXCMDLINE - 1 && line[linepos] === 0 &&
      this.bash_singlematch === true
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
