/**
 * Built-in console commands of the command system (`exec`, `echo`, `alias`,
 * `unalias`, `unaliasall`, `cmdlist`, `apropos`/`find`, `stuffcmds`, `wait`),
 * decoupled from `CommandSystem` via `CmdCommandOps` to stay cycle-free and
 * free of module globals. `cmd` (forward to server) stays in `CommandSystem`.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import {
  type CmdAddCommand,
  type CmdAlias,
  cmdIsReservedName,
} from "./cmd_state.ts";
import type { Cvar } from "./cvar_registry.ts";

/** Longest alias name, exclusive (`MAX_ALIAS_NAME`). */
const MAX_ALIAS_NAME = 32;

/** Case-insensitive alias table provided by `CommandSystem`. */
export interface CmdAliasOps {
  /** Looks up an alias by name, ignoring case. */
  get(name: string): CmdAlias | undefined;
  /** Adds an alias, replacing one of the same name. */
  set(entry: CmdAlias): void;
  /** Removes an alias by name; false when there is none. */
  delete(name: string): boolean;
  /** Removes every alias. */
  clear(): void;
  /** Aliases in the order they were created. */
  values(): Iterable<CmdAlias>;
}

/** Operations provided by `CommandSystem` so `cmd_cmds.ts` stays cycle-free and instance-scoped. */
export interface CmdCommandOps {
  /** Returns the number of tokens on the active command line. */
  argc(): number;
  /** Returns token `arg` from the active command line, or `""` when out of range. */
  argv(arg: number): string;
  /** Prints console output for the owning console system. */
  printf(fmt: string, ...args: unknown[]): void;
  /** Prints without redrawing the screen (`Con_SafePrintf`), for listings. */
  safePrintf(fmt: string, ...args: unknown[]): void;
  /** Makes the rest of the command buffer wait a frame. */
  wait(): void;
  /** Inserts `text` at the front of the command buffer, labelled with `source`. */
  insertText(text: string, source: string): void;
  /**
   * Reads script `file` for `exec` from the game data, the game's embedded
   * `default.cfg`, or the exec filter; null when none has it.
   */
  readScript(file: string): string | null;
  /**
   * Counts an `exec` toward the per-frame limit (not in C: a runaway exec loop
   * ends); false, after a notice, when `file` must be skipped.
   */
  countExec(file: string): boolean;
  /** Alias table. */
  aliases: CmdAliasOps;
  /** Names of the registered commands. */
  commandNames(): Iterable<string>;
  /** Registered cvars. */
  cvars(): Iterable<Cvar>;
  /** Command-line arguments (`com_argv`, `com_argc`) that `stuffcmds` reads. */
  comArgs(): {
    readonly comArgc: number;
    readonly comArgv: readonly (string | null | undefined)[];
  };
}

/** Executes a script file from the game data (`exec`). */
function execF(ops: CmdCommandOps): void {
  if (ops.argc() !== 2) {
    ops.printf("exec <filename> : execute a script file\n");
    return;
  }

  const file = ops.argv(1);
  const fileText = ops.readScript(file);
  if (fileText === null) {
    ops.printf(`couldn't exec ${file}\n`);
    return;
  }

  if (ops.countExec(file) === false) {
    return;
  }

  ops.printf(`execing ${file}\n`);

  ops.insertText(fileText, file.toLowerCase());
}

/** Prints the rest of the command line to the console (`echo`). */
function echoF(ops: CmdCommandOps): void {
  for (let i = 1; i < ops.argc(); i++) {
    ops.printf(`${ops.argv(i)} `);
  }
  ops.printf("\n");
}

/** Creates, prints, or lists console aliases (`alias`). */
function aliasF(ops: CmdCommandOps): void {
  const argc = ops.argc();
  if (argc === 1) {
    // Ironwail's listing, newest first
    const aliases = Array.from(ops.aliases.values());
    for (let i = aliases.length - 1; i >= 0; i--) {
      ops.safePrintf("   %s: %s", aliases[i].name, aliases[i].value);
    }
    if (aliases.length > 0) {
      ops.safePrintf("%i alias command(s)\n", aliases.length);
    } else {
      ops.safePrintf("no alias commands found\n");
    }
    return;
  }

  // johnfitz: "alias name" prints that alias, in Ironwail's format. id's
  // C would set it to an empty string.
  if (argc === 2) {
    const alias = ops.aliases.get(ops.argv(1));
    if (alias !== undefined) {
      ops.safePrintf("   %s: %s", alias.name, alias.value);
    }
    return;
  }

  const aliasName = ops.argv(1);
  if (aliasName.length >= MAX_ALIAS_NAME) {
    ops.printf("Alias name is too long\n");
    return;
  }

  // copy the rest of the command line (keeping C's trailing space)
  const parts: string[] = [];
  for (let i = 2; i < argc; i++) {
    parts.push(ops.argv(i));
  }
  const cmd = `${parts.join(" ")} \n`;

  // if the alias already exists, reuse it in place
  const existing = ops.aliases.get(aliasName);
  if (existing !== undefined) {
    existing.value = cmd;
    return;
  }

  ops.aliases.set({ name: aliasName, value: cmd });
}

/** Deletes a single console alias by name (`unalias`, QuakeSpasm `cmd.c`). */
function unaliasF(ops: CmdCommandOps): void {
  if (ops.argc() !== 2) {
    ops.printf("unalias <name> : delete alias\n");
    return;
  }

  const name = ops.argv(1);
  if (ops.aliases.delete(name) === true) {
    return;
  }

  ops.printf(`No alias named ${name}\n`);
}

/** Prints registered commands in alphabetical order, optionally filtered by prefix (`cmdlist`). */
function cmdListF(ops: CmdCommandOps): void {
  const partial = ops.argc() > 1 ? ops.argv(1) : null;

  const names: string[] = [];
  for (const name of ops.commandNames()) {
    if (cmdIsReservedName(name)) continue;
    if (partial === null || name.startsWith(partial)) {
      names.push(name);
    }
  }
  names.sort();

  for (const name of names) {
    ops.safePrintf(`   ${name}\n`);
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  ops.safePrintf(`${names.length} commands${suffix}\n`);
}

/**
 * Lists all commands and cvars containing `substr`, ignoring case; also what a
 * typed unknown command prints (Ironwail `Cmd_ListAllContaining`).
 */
export function cmdListAllContaining(ops: CmdCommandOps, substr: string): void {
  const needle = substr.toLowerCase();
  let hits = 0;

  const names: string[] = [];
  for (const name of ops.commandNames()) {
    if (cmdIsReservedName(name)) continue;
    if (name.toLowerCase().includes(needle)) {
      names.push(name);
    }
  }
  names.sort();
  for (const name of names) {
    hits++;
    ops.safePrintf(`   ${name}\n`);
  }

  const vars = [];
  for (const cvar of ops.cvars()) {
    if (cvar.name.toLowerCase().includes(needle)) {
      vars.push(cvar);
    }
  }
  vars.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const cvar of vars) {
    hits++;
    ops.safePrintf(`   ${cvar.name} (current value: "${cvar.string}")\n`);
  }

  const plural = hits === 1 ? "" : "s";
  if (hits === 0) {
    ops.safePrintf(`no cvars/commands contain '${substr}'\n`);
  } else {
    ops.safePrintf(
      `${hits} cvar${plural}/command${plural} containing '${substr}'\n`,
    );
  }
}

/** Searches commands and cvars for a substring (`apropos` / `find`, Ironwail `cmd.c`). */
function aproposF(ops: CmdCommandOps): void {
  const substr = ops.argv(1);
  if (substr === "") {
    ops.printf(
      `${
        ops.argv(0)
      } <substring> : search through commands and cvars for the given substring\n`,
    );
    return;
  }

  cmdListAllContaining(ops, substr);
}

/** Adds `+` command-line parameters as buffered script statements (`stuffcmds`). */
function stuffCmdsF(ops: CmdCommandOps): void {
  if (ops.argc() !== 1) {
    ops.printf("stuffcmds : execute command line parameters\n");
    return;
  }

  // build the combined string to parse from
  const comArgs = ops.comArgs();
  const args: string[] = [];
  for (let i = 1; i < comArgs.comArgc; i++) {
    const arg = comArgs.comArgv[i];
    if (arg === null || arg === undefined) {
      continue; // NEXTSTEP nulls out -NXHost
    }
    args.push(arg);
  }

  if (args.length === 0) {
    return;
  }

  const text = args.join(" ");

  // pull out the commands
  const cmds: string[] = [];
  const len = text.length;
  for (let i = 0; i < len - 1; i++) {
    if (text.charCodeAt(i) === 43) { // '+'
      i++;

      let j = i;
      while (j < len) {
        const ch = text.charCodeAt(j);
        if (ch === 43 || ch === 45) break; // '+' or '-'
        j++;
      }

      cmds.push(text.slice(i, j), "\n");
      i = j - 1;
    }
  }

  if (cmds.length > 0) {
    // the command line's, not quake.rc's, which runs stuffcmds
    ops.insertText(cmds.join(""), "console");
  }
}

/**
 * Registers the built-in commands (WinQuake `Cmd_Init`, plus johnfitz and
 * Ironwail's `cmdlist`, `unalias`, `unaliasall`, `apropos` and `find`).
 */
export function cmdRegisterBuiltins(
  addCommand: CmdAddCommand,
  ops: CmdCommandOps,
): void {
  addCommand("stuffcmds", () => stuffCmdsF(ops));
  addCommand("exec", () => execF(ops));
  addCommand("echo", () => echoF(ops));
  addCommand("alias", () => aliasF(ops));
  addCommand("wait", () => ops.wait());

  // johnfitz / Ironwail
  addCommand("cmdlist", () => cmdListF(ops));
  addCommand("unalias", () => unaliasF(ops));
  addCommand("unaliasall", () => ops.aliases.clear());
  const apropos = (): void => aproposF(ops);
  addCommand("apropos", apropos);
  addCommand("find", apropos);
}
