/**
 * Console tab completion (`TabCompleter`), combining johnfitz/QuakeSpasm prefix
 * completion with Ironwail's command-argument completion (not in id's
 * `console.c`, whose Tab only completed a command or cvar name). Names match by
 * case-insensitive prefix.
 *
 * Origin: QuakeSpasm Quake/console.c; Ironwail Quake/console.c
 *
 * @module
 */

import {
  createKeyTables,
  Key_KeynumToString,
  Key_LineString,
  type key_tables_t,
  MAXCMDLINE,
} from "../keys/key_tables.ts";
import { createKeyState, type key_state_t } from "../keys/key_state.ts";
import { CommandLine } from "./cmd_args.ts";
import type { cmd_function_t, cmdalias_t } from "./cmd_state.ts";
import type { cvar_t } from "./cvar_registry.ts";

/** Ironwail's `tab_t`: a single tab-completion match. */
export interface tab_t {
  /** Matched command, cvar, alias, or argument name. */
  name: string;
  /** Label shown after the name (`"cvar"`, `"command"`, a key binding), or null. */
  type: string | null;
}

/** Lookup, edit-line, and output sources for `TabCompleter`. */
export interface TabCompleterSources {
  /** Finds a registered cvar by exact name, or null if absent. */
  findVar: (name: string) => cvar_t | null;
  /** Iterates all registered cvars. */
  cvars: () => Iterable<cvar_t>;
  /** Iterates all registered commands. */
  commands: () => Iterable<cmd_function_t>;
  /** Iterates all defined aliases. */
  aliases: () => Iterable<cmdalias_t>;
  /** Lists files in `dir` matching extension `ext` and minimum byte size `minsize`. */
  listFiles: (dir: string, ext: string, minsize: number) => string[];
  /** Prints tab-completion match listings without triggering a screen redraw. */
  safePrintf: (fmt: string, ...args: unknown[]) => void;
  /** Key/edit-line state read and updated during tab completion. */
  keyState: key_state_t;
  /** Console edit-line ring buffer (`key_lines`). */
  keyLines: readonly Uint8Array[];
  /** Keybinding table (`keybindings`, length 256) inspected by `bind`/`unbind` completion. */
  keyBindings: readonly (string | null)[];
}

const EMPTY_LIST: readonly never[] = [];
const NOOP_PRINTF = (): void => {};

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

/**
 * QuakeSpasm/Ironwail console tab-completion state and cycling logic.
 * Instantiable for isolated testing; `ConsoleHost` owns the live instance.
 */
export class TabCompleter {
  /** Word prefix being cycled through; empty before the first Tab press. */
  key_tabpartial = "";
  /** Start offset of the completed word in the active edit line (QuakeSpasm's static `c`). */
  tab_start = 0;
  /** Argument count up to the cursor, counting a trailing empty argument after a space. */
  tab_argc = 0;
  /** Current sorted list of matching completions. */
  readonly tablist: tab_t[] = [];
  /** Longest common prefix across all matches (QuakeSpasm bash-style completion). */
  bash_partial = "";
  /** True when the current tab list contains only a single match. */
  bash_singlematch = true;
  readonly #sources: TabCompleterSources;
  readonly #parseLine: CommandLine;

  /** Creates a tab completer using optional source overrides for isolated testing. */
  constructor(sources?: Partial<TabCompleterSources>) {
    let defaultTables: key_tables_t | null = null;
    const getDefaultTables = (): key_tables_t => {
      if (defaultTables === null) defaultTables = createKeyTables();
      return defaultTables;
    };
    this.#sources = {
      findVar: sources?.findVar ?? (() => null),
      cvars: sources?.cvars ?? (() => EMPTY_LIST),
      commands: sources?.commands ?? (() => EMPTY_LIST),
      aliases: sources?.aliases ?? (() => EMPTY_LIST),
      listFiles: sources?.listFiles ?? (() => []),
      safePrintf: sources?.safePrintf ?? NOOP_PRINTF,
      keyState: sources?.keyState ?? createKeyState(),
      keyLines: sources?.keyLines ?? getDefaultTables().key_lines,
      keyBindings: sources?.keyBindings ?? getDefaultTables().keybindings,
    };
    this.#parseLine = new CommandLine(this.#sources.safePrintf);
  }

  /** Clears the active completion cycle so the next Tab starts a fresh search. */
  reset(): void {
    this.key_tabpartial = "";
  }

  /** Empties the candidate list and resets bash-style prefix tracking. */
  clearList(): void {
    this.tablist.length = 0;
    this.bash_partial = "";
    this.bash_singlematch = true;
  }

  /**
   * Adds `name` to the sorted match list if it begins with `partial`
   * (QuakeSpasm `console.c` `Con_AddToTabList`). `type` is printed after the
   * name in the listing (`"cvar"`, `"command"`, a key binding), or null.
   */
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
      let commonLen = 0;
      while (
        commonLen < max &&
        this.bash_partial[commonLen].toLowerCase() ===
          name[commonLen].toLowerCase()
      ) {
        commonLen++;
      }
      this.bash_partial = this.bash_partial.substring(0, commonLen);
    }

    this.tablist.splice(insert, 0, { name, type });
  }

  /**
   * Tokenizes the command containing the cursor, starting from the last `;` or
   * quote, so argument completers know the active command and argument index
   * (Ironwail `console.c` `ParseCommand`).
   */
  parseCommand(): void {
    const keyState = this.#sources.keyState;
    const str = Key_LineString(
      this.#sources.keyLines[keyState.edit_line],
      1,
    ).substring(
      0,
      keyState.key_linepos - 1,
    );
    let cmdStart = 0;
    let quote = -1;

    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      if (ch === 34) { // '"'
        if (quote === -1) {
          quote = cmdStart; // save previous command boundary
          cmdStart = i + 1; // new command
        } else {
          cmdStart = quote; // restore saved cursor
          quote = -1;
        }
      } else if (ch === 59) { // ';'
        cmdStart = i + 1;
      } else if (
        quote === -1 && ch === 47 && i + 1 < str.length &&
        str.charCodeAt(i + 1) === 47
      ) {
        break;
      }
    }

    while (cmdStart < str.length && str.charCodeAt(cmdStart) === 32) {
      cmdStart++;
    }

    const buf = str.substring(cmdStart);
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

    const bindings = this.#sources.keyBindings;
    for (let i = 0; i < 256; i++) {
      const name = Key_KeynumToString(i);
      if (name !== "<UNKNOWN KEYNUM>") {
        const binding = bindings[i];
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

    const bindings = this.#sources.keyBindings;
    for (let i = 0; i < 256; i++) {
      const binding = bindings[i];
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

  /**
   * Populates `tablist` for `partial`, delegating to cvar or command argument
   * completers when the cursor is past the command name (QuakeSpasm / Ironwail
   * `console.c` `BuildTabList`).
   */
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
          cvar.completion(cvar, partial, (entry, p, type) => {
            this.add(entry, p, type);
          });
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

  /**
   * Completes the word at the console cursor (QuakeSpasm / Ironwail `console.c`
   * `Con_TabComplete`). The first Tab lists all matches and expands to their
   * longest common prefix; subsequent Tabs cycle forward (or backward with Shift).
   */
  complete(): void {
    const keyState = this.#sources.keyState;
    const line = this.#sources.keyLines[keyState.edit_line];

    // if editline is empty, return
    if (line[1] === 0) {
      return;
    }

    // get partial string (space -> cursor)
    if (
      this.key_tabpartial.length === 0 ||
      this.tab_start > keyState.key_linepos
    ) {
      // first time through, find new insert point. (Otherwise, use previous.)
      // work back from cursor until you find a space, quote, semicolon, or prompt
      let cursor = keyState.key_linepos - 1;
      while (
        cursor > 0 && line[cursor] !== 32 && line[cursor] !== 34 &&
        line[cursor] !== 59
      ) {
        cursor--;
      }
      this.tab_start = cursor + 1;
    }

    let partialEnd = keyState.key_linepos;
    // trim trailing space because it screws up string comparisons
    if (partialEnd > this.tab_start && line[partialEnd - 1] === 32) {
      partialEnd--;
    }
    const partial = partialEnd > this.tab_start ?
      String.fromCharCode(...line.subarray(this.tab_start, partialEnd)) :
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
      match = keyState.shift_down === true ?
        this.tablist[n - 1].name :
        this.tablist[0].name;
      for (let i = 0; i < n; i++) {
        if (this.tablist[i].name.toLowerCase() === partialLower) {
          match = keyState.shift_down === true ?
            this.tablist[(i + n - 1) % n].name :
            this.tablist[(i + 1) % n].name;
          break;
        }
      }
    }

    // insert new match into edit line, then the chars after the cursor
    const rest = match + Key_LineString(line, keyState.key_linepos);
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

    keyState.key_linepos = linepos;
  }
}
