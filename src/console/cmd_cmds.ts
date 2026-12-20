/**
 * Built-in console commands of the command system (`exec`, `echo`, `alias`,
 * `unalias`, `unaliasall`, `cmdlist`, `apropos`/`find`, `stuffcmds`, `wait`),
 * `cmd` (forward to server) stays in `cmd_system.ts`.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import { comLoadFileAsString } from "../fs/game_files.ts";
import { comArgsState } from "./args_state.ts";
import {
  type CmdAddCommand,
  cmdIsReservedName,
  cmdState,
} from "./cmd_state.ts";
import { cvarState } from "./cvar_state.ts";
import { conPrintf, conSafePrintf } from "./print.ts";

/** See `CMD_MAX_ALIAS_EXPANSIONS` (`cmd_system.ts`): each self-exec reloads and prints its file. */
export const CMD_MAX_EXECS = 256;

/** Longest alias name, exclusive (`MAX_ALIAS_NAME`). */
const MAX_ALIAS_NAME = 32;

/** The text of a script `exec` runs, through the game's fallback and the exec filter. */
function readScript(file: string): string | null {
  let fileText = comLoadFileAsString(file);
  // Ironwail: the 2021 re-release's id1/pak0.pak has no default.cfg, so run
  // the embedded one instead (the game module's default_cfg.ts)
  if (
    fileText === null && file === "default.cfg" &&
    cmdState.gameDefaultCfg !== null
  ) {
    fileText = cmdState.gameDefaultCfg;
  }
  if (cmdState.execFilter !== null) {
    fileText = cmdState.execFilter(file, fileText);
  }
  return fileText;
}

/** Counts an `exec` toward the frame's limit; false once it is over. */
function countExec(file: string): boolean {
  // Not in C: a runaway exec loop ends (CMD_MAX_ALIAS_EXPANSIONS)
  if (cmdState.executeDepth > 0 && ++cmdState.execs > CMD_MAX_EXECS) {
    if (cmdState.execs === CMD_MAX_EXECS + 1) {
      conPrintf(
        "More than %d execs run in one frame: skipping %s and the rest " +
          "(exec loop?)\n",
        CMD_MAX_EXECS,
        file,
      );
    }
    return false;
  }
  return true;
}

/** Executes a script file from the game data (`exec`). */
function execF(): void {
  if (cmdState.line.argc !== 2) {
    conPrintf("exec <filename> : execute a script file\n");
    return;
  }

  const file = cmdState.line.argv(1);
  const fileText = readScript(file);
  if (fileText === null) {
    conPrintf(`couldn't exec ${file}\n`);
    return;
  }

  if (countExec(file) === false) {
    return;
  }

  conPrintf(`execing ${file}\n`);

  cmdState.cbuf.insertText(fileText, file.toLowerCase());
}

/** Prints the rest of the command line to the console (`echo`). */
function echoF(): void {
  for (let i = 1; i < cmdState.line.argc; i++) {
    conPrintf(`${cmdState.line.argv(i)} `);
  }
  conPrintf("\n");
}

/** Creates, prints, or lists console aliases (`alias`). */
function aliasF(): void {
  const argc = cmdState.line.argc;
  if (argc === 1) {
    // Ironwail's listing, newest first
    const aliases = Array.from(cmdState.aliasIndex.values());
    for (let i = aliases.length - 1; i >= 0; i--) {
      conSafePrintf("   %s: %s", aliases[i].name, aliases[i].value);
    }
    if (aliases.length > 0) {
      conSafePrintf("%i alias command(s)\n", aliases.length);
    } else {
      conSafePrintf("no alias commands found\n");
    }
    return;
  }

  // johnfitz: "alias name" prints that alias, in Ironwail's format. id's
  // C would set it to an empty string.
  if (argc === 2) {
    const alias = cmdState.aliasIndex.get(cmdState.line.argv(1));
    if (alias !== undefined) {
      conSafePrintf("   %s: %s", alias.name, alias.value);
    }
    return;
  }

  const aliasName = cmdState.line.argv(1);
  if (aliasName.length >= MAX_ALIAS_NAME) {
    conPrintf("Alias name is too long\n");
    return;
  }

  // copy the rest of the command line (keeping C's trailing space)
  const parts: string[] = [];
  for (let i = 2; i < argc; i++) {
    parts.push(cmdState.line.argv(i));
  }
  const cmd = `${parts.join(" ")} \n`;

  // if the alias already exists, reuse it in place
  const existing = cmdState.aliasIndex.get(aliasName);
  if (existing !== undefined) {
    existing.value = cmd;
    return;
  }

  cmdState.aliasIndex.set({ name: aliasName, value: cmd });
}

/** Deletes a single console alias by name (`unalias`, QuakeSpasm `cmd.c`). */
function unaliasF(): void {
  if (cmdState.line.argc !== 2) {
    conPrintf("unalias <name> : delete alias\n");
    return;
  }

  const name = cmdState.line.argv(1);
  if (cmdState.aliasIndex.delete(name) === true) {
    return;
  }

  conPrintf(`No alias named ${name}\n`);
}

/** Prints registered commands in alphabetical order, optionally filtered by prefix (`cmdlist`). */
function cmdListF(): void {
  const partial = cmdState.line.argc > 1 ? cmdState.line.argv(1) : null;

  const names: string[] = [];
  for (const name of cmdState.cmdFunctions.keys()) {
    if (cmdIsReservedName(name)) continue;
    if (partial === null || name.startsWith(partial)) {
      names.push(name);
    }
  }
  names.sort();

  for (const name of names) {
    conSafePrintf(`   ${name}\n`);
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  conSafePrintf(`${names.length} commands${suffix}\n`);
}

/**
 * Lists all commands and cvars containing `substr`, ignoring case; also what a
 * typed unknown command prints (Ironwail `Cmd_ListAllContaining`).
 */
export function cmdListAllContaining(substr: string): void {
  const needle = substr.toLowerCase();
  let hits = 0;

  const names: string[] = [];
  for (const name of cmdState.cmdFunctions.keys()) {
    if (cmdIsReservedName(name)) continue;
    if (name.toLowerCase().includes(needle)) {
      names.push(name);
    }
  }
  names.sort();
  for (const name of names) {
    hits++;
    conSafePrintf(`   ${name}\n`);
  }

  const vars = [];
  for (const cvar of cvarState.cvarVars.values()) {
    if (cvar.name.toLowerCase().includes(needle)) {
      vars.push(cvar);
    }
  }
  vars.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const cvar of vars) {
    hits++;
    conSafePrintf(`   ${cvar.name} (current value: "${cvar.string}")\n`);
  }

  const plural = hits === 1 ? "" : "s";
  if (hits === 0) {
    conSafePrintf(`no cvars/commands contain '${substr}'\n`);
  } else {
    conSafePrintf(
      `${hits} cvar${plural}/command${plural} containing '${substr}'\n`,
    );
  }
}

/** Searches commands and cvars for a substring (`apropos` / `find`, Ironwail `cmd.c`). */
function aproposF(): void {
  const substr = cmdState.line.argv(1);
  if (substr === "") {
    conPrintf(
      `${
        cmdState.line.argv(0)
      } <substring> : search through commands and cvars for the given substring\n`,
    );
    return;
  }

  cmdListAllContaining(substr);
}

/** Adds `+` command-line parameters as buffered script statements (`stuffcmds`). */
function stuffCmdsF(): void {
  if (cmdState.line.argc !== 1) {
    conPrintf("stuffcmds : execute command line parameters\n");
    return;
  }

  // build the combined string to parse from
  const comArgs = comArgsState;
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
    cmdState.cbuf.insertText(cmds.join(""), "console");
  }
}

/**
 * Registers the built-in commands (WinQuake `Cmd_Init`, plus johnfitz and
 * Ironwail's `cmdlist`, `unalias`, `unaliasall`, `apropos` and `find`).
 */
export function cmdRegisterBuiltins(
  addCommand: CmdAddCommand,
): void {
  addCommand("stuffcmds", () => stuffCmdsF());
  addCommand("exec", () => execF());
  addCommand("echo", () => echoF());
  addCommand("alias", () => aliasF());
  addCommand("wait", () => cmdState.cbuf.wait());

  // johnfitz / Ironwail
  addCommand("cmdlist", () => cmdListF());
  addCommand("unalias", () => unaliasF());
  addCommand("unaliasall", () => cmdState.aliasIndex.clear());
  const apropos = (): void => aproposF();
  addCommand("apropos", apropos);
  addCommand("find", apropos);
}
