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
  KEY_COUNT,
  keyKeynumToString,
  keyLineString,
  type KeyTables,
  MAXCMDLINE,
} from "./keys/tables.ts";
import { createKeyState, type KeyState } from "./keys/key_state.ts";
import { CommandLine } from "./cmd_args.ts";
import {
  type CmdAlias,
  type CmdFunction,
  cmdIsReservedName,
} from "./cmd_state.ts";
import type { Cvar } from "./cvar_registry.ts";

/**
 * Ironwail's `Tab`: a single tab-completion match.
 * @see QuakeSpasm Quake/console.c tab_t
 */
export interface Tab {
  /** Matched command, cvar, alias, or argument name. */
  name: string;
  /** Label shown after the name (`"cvar"`, `"command"`, a key binding), or null. */
  type: string | null;
}

/** Lookup, edit-line, and output sources for `TabCompleter`. */
interface TabCompleterSources {
  /** Finds a registered cvar by exact name, or null if absent. */
  findVar: (name: string) => Cvar | null;
  /** Iterates all registered cvars. */
  cvars: () => Iterable<Cvar>;
  /** Iterates all registered commands. */
  commands: () => Iterable<CmdFunction>;
  /** Iterates all defined aliases. */
  aliases: () => Iterable<CmdAlias>;
  /** Lists files in `dir` matching extension `ext` and minimum byte size `minsize`. */
  listFiles: (dir: string, ext: string, minsize: number) => string[];
  /** Prints tab-completion match listings without triggering a screen redraw. */
  safePrintf: (fmt: string, ...args: unknown[]) => void;
  /** Characters in a console line (`con_linewidth`). */
  lineWidth: () => number;
  /** The `con_maxcols` value. */
  maxCols: () => number;
  /** Key/edit-line state read and updated during tab completion. */
  keyState: KeyState;
  /** Console edit-line ring buffer (`keyLines`). */
  keyLines: readonly Uint8Array[];
  /** Keybinding table (`keybindings`, length 256) inspected by `bind`/`unbind` completion. */
  keyBindings: readonly (string | null)[];
}

const EMPTY_LIST: readonly never[] = [];
const NOOP_PRINTF = (): void => {};
// a completer without a console: conInit's 320 pixels
const DEFAULT_LINE_WIDTH = 38;

function matchesPrefixLower(str: string, partialLower: string): boolean {
  const len = partialLower.length;
  if (str.length < len) return false;
  if (len === 0) return true;
  return str.substring(0, len).toLowerCase() === partialLower;
}

function lowerBound(list: readonly Tab[], name: string): number {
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
  /**
   * Word prefix being cycled through; empty before the first Tab press.
   * @see QuakeSpasm Quake/console.c key_tabpartial
   */
  keyTabPartial = "";
  /** Start offset of the completed word in the active edit line (QuakeSpasm's static `c`). */
  tabStart = 0;
  /** Argument count up to the cursor, counting a trailing empty argument after a space. */
  tabArgc = 0;
  /** Current sorted list of matching completions. */
  readonly tablist: Tab[] = [];
  /**
   * Longest common prefix across all matches (QuakeSpasm bash-style completion).
   * @see QuakeSpasm Quake/console.c bash_partial
   */
  bashPartial = "";
  /**
   * True when the current tab list contains only a single match.
   * @see QuakeSpasm Quake/console.c bash_singlematch
   */
  bashSingleMatch = true;
  readonly #sources: TabCompleterSources;
  readonly #parseLine: CommandLine;

  /** Creates a tab completer using optional source overrides for isolated testing. */
  constructor(sources?: Partial<TabCompleterSources>) {
    let defaultTables: KeyTables | null = null;
    const getDefaultTables = (): KeyTables => {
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
      lineWidth: sources?.lineWidth ?? (() => DEFAULT_LINE_WIDTH),
      maxCols: sources?.maxCols ?? (() => 0),
      keyState: sources?.keyState ?? createKeyState(),
      keyLines: sources?.keyLines ?? getDefaultTables().keyLines,
      keyBindings: sources?.keyBindings ?? getDefaultTables().keybindings,
    };
    this.#parseLine = new CommandLine();
  }

  /** Clears the active completion cycle so the next Tab starts a fresh search. */
  reset(): void {
    this.keyTabPartial = "";
  }

  /** Empties the candidate list and resets bash-style prefix tracking. */
  clearList(): void {
    this.tablist.length = 0;
    this.bashPartial = "";
    this.bashSingleMatch = true;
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
      this.bashPartial = name;
    } else {
      this.bashSingleMatch = false;
      // find max common between bashPartial and name
      const max = Math.min(this.bashPartial.length, name.length);
      let commonLen = 0;
      while (
        commonLen < max &&
        this.bashPartial[commonLen].toLowerCase() ===
          name[commonLen].toLowerCase()
      ) {
        commonLen++;
      }
      this.bashPartial = this.bashPartial.substring(0, commonLen);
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
    const str = keyLineString(
      this.#sources.keyLines[keyState.editLine],
      1,
    ).substring(
      0,
      keyState.keyLinePos - 1,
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
    this.tabArgc = this.#parseLine.argc;
    // last arg should always be the one we're trying to complete,
    // so we add a new empty one if the command ends with a space
    if (buf.length > 0 && buf.charCodeAt(buf.length - 1) === 32) {
      this.tabArgc++;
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
    if (this.tabArgc < 3) {
      this.#completeFileList(partialLower, "maps", "bsp", 32 * 1024);
    }
    return true;
  }

  #completeDemos(partialLower: string): boolean {
    if (this.tabArgc < 3) {
      this.#completeFileList(partialLower, "", "dem", 0);
    }
    return true;
  }

  #completeBindKeys(partialLower: string): boolean {
    // fall back to default tab completion after 1st arg (key name)
    if (this.tabArgc > 2) {
      return false;
    }

    const bindings = this.#sources.keyBindings;
    for (let i = 0; i < KEY_COUNT; i++) {
      const name = keyKeynumToString(i);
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
    if (this.tabArgc > 2) {
      return true;
    }

    const bindings = this.#sources.keyBindings;
    for (let i = 0; i < KEY_COUNT; i++) {
      const binding = bindings[i];
      if (binding !== null && binding.length > 0) {
        const name = keyKeynumToString(i);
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

    if (this.tabArgc >= 2) {
      const name = this.#parseLine.argv(0);
      const cvar = this.#sources.findVar(name);
      if (cvar !== null) {
        // cvars can only have one argument
        if (this.tabArgc === 2 && typeof cvar.completion === "function") {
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
      if (cmdIsReservedName(cmd.name)) continue;
      this.#addWithLower(cmd.name, partialLower, "command");
    }

    for (const alias of this.#sources.aliases()) {
      this.#addWithLower(alias.name, partialLower, "alias");
    }
  }

  /**
   * Prints the matches in columns, a single one under six matches.
   * @see Ironwail Quake/console.c Con_PrintTabList
   */
  #printList(): void {
    const safePrintf = this.#sources.safePrintf;
    const matches = this.tablist.map((t) =>
      t.type !== null ? `${t.name} (${t.type})` : t.name
    );
    let longest = 0;
    for (const match of matches) longest = Math.max(longest, match.length);

    // indented, at least 8 wide, rounded up to a multiple of 4
    const width = (Math.max(longest + 3, 8) + 3) & ~3;
    let cols = Math.trunc(
      Math.max(this.#sources.lineWidth(), width) / width,
    );
    const maxCols = this.#sources.maxCols();
    if (maxCols >= 1) cols = Math.min(cols, Math.trunc(maxCols));
    if (matches.length < 6) cols = 1;

    safePrintf("\n");
    // a row per call: the same text as Ironwail's cell by cell
    let row = "";
    for (let i = 0; i < matches.length; i++) {
      if ((i + 1) % cols === 0 || i === matches.length - 1) {
        safePrintf("%s\n", `${row}   ${matches[i]}`);
        row = "";
      } else {
        row += `   ${matches[i].padEnd(width - 3)}`;
      }
    }
    safePrintf("\n");
  }

  /**
   * Completes the word at the console cursor (QuakeSpasm / Ironwail `console.c`
   * `conTabComplete`). The first Tab lists all matches and expands to their
   * longest common prefix; subsequent Tabs cycle forward (or backward with Shift).
   */
  complete(): void {
    const keyState = this.#sources.keyState;
    const line = this.#sources.keyLines[keyState.editLine];

    // if editline is empty, return
    if (line[1] === 0) {
      return;
    }

    // get partial string (space -> cursor)
    if (
      this.keyTabPartial.length === 0 ||
      this.tabStart > keyState.keyLinePos
    ) {
      // first time through, find new insert point. (Otherwise, use previous.)
      // work back from cursor until you find a space, quote, semicolon, or prompt
      let cursor = keyState.keyLinePos - 1;
      while (
        cursor > 0 && line[cursor] !== 32 && line[cursor] !== 34 &&
        line[cursor] !== 59
      ) {
        cursor--;
      }
      this.tabStart = cursor + 1;
    }

    let partialEnd = keyState.keyLinePos;
    // trim trailing space because it screws up string comparisons
    if (partialEnd > this.tabStart && line[partialEnd - 1] === 32) {
      partialEnd--;
    }
    const partial = partialEnd > this.tabStart ?
      String.fromCharCode(...line.subarray(this.tabStart, partialEnd)) :
      "";

    // find a match
    let match: string;
    if (this.keyTabPartial.length === 0) {
      // first time through
      this.keyTabPartial = partial;
      this.buildList(this.keyTabPartial);

      if (this.tablist.length === 0) {
        return;
      }

      // print list if length > 1
      if (this.tablist.length > 1) {
        this.#printList();
      }

      // First time, just show maximum matching chars -- S.A.
      match = this.bashSingleMatch ? this.tablist[0].name : this.bashPartial;
    } else {
      this.buildList(this.keyTabPartial);

      if (this.tablist.length === 0) {
        return;
      }

      // find current match -- can't save a pointer because the list will be rebuilt each time
      const n = this.tablist.length;
      const partialLower = partial.toLowerCase();
      match = keyState.shiftDown === true ?
        this.tablist[n - 1].name :
        this.tablist[0].name;
      for (let i = 0; i < n; i++) {
        if (this.tablist[i].name.toLowerCase() === partialLower) {
          match = keyState.shiftDown === true ?
            this.tablist[(i + n - 1) % n].name :
            this.tablist[(i + 1) % n].name;
          break;
        }
      }
    }

    // insert new match into edit line, then the chars after the cursor
    const rest = match + keyLineString(line, keyState.keyLinePos);
    let end = this.tabStart;
    for (let i = 0; i < rest.length && end < MAXCMDLINE - 1; i++) {
      line[end++] = rest.charCodeAt(i);
    }
    line[end] = 0;

    let linepos = Math.min(this.tabStart + match.length, end); // set new cursor position

    // if cursor is at end of string, let's append a space to make life easier
    if (
      linepos < MAXCMDLINE - 1 && line[linepos] === 0 &&
      this.bashSingleMatch === true
    ) {
      line[linepos] = 32; // ' '
      linepos++;
      line[linepos] = 0;
      this.keyTabPartial = ""; // restart cycle (Ironwail)
      this.tabStart = linepos;
    }

    keyState.keyLinePos = linepos;
  }
}
