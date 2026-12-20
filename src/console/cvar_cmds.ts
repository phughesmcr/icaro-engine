/**
 * Console commands for inspecting and mutating cvars (`cvarlist`, `toggle`,
 * `cycle`, `cycleback`, `inc`, `reset`, `resetall`, `resetcfg`, `set`, `seta`),
 * decoupled from `CvarRegistry` via `CvarCommandOps` to stay cycle-free and
 * free of module globals.
 *
 * Origin: QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import { qAtof } from "../util/tokenize.ts";
import type { CmdAddCommand } from "./cmd_state.ts";
import type { Cvar, CvarSource } from "./cvar_registry.ts";

/** Operations provided by `CvarRegistry` so `cvar_cmds.ts` stays cycle-free and instance-scoped. */
export interface CvarCommandOps {
  /** Looks up a registered cvar by exact name, or returns null. */
  findVar(name: string): Cvar | null;
  /** Returns a cvar's numeric value, or 0 if unregistered. */
  variableValue(name: string): number;
  /** Sets a cvar's string value with an optional recorded source label. */
  set(name: string, value: string, source?: CvarSource): void;
  /** Formats and sets a cvar's numeric value with an optional recorded source label. */
  setValue(name: string, value: number, source?: CvarSource): void;
  /** Creates a user-defined cvar if missing, or returns null if `name` is a command. */
  create(name: string, value: string): Cvar | null;
  /** Resets a cvar to its registered default value with an optional recorded source label. */
  reset(name: string, source?: CvarSource): void;
  /** Returns all registered cvars sorted lexicographically by name. */
  sortedList(): Cvar[];
  /** Returns the number of tokens on the active command line. */
  argc(): number;
  /** Returns token `arg` from the active command line, or `""` when out of range. */
  argv(arg: number): string;
  /** Returns the origin label for the running command (`"stuffcmd"`, filename, or `"console"`). */
  textSource(): string;
  /** Prints console output for the owning console system. */
  printf(fmt: string, ...args: unknown[]): void;
  /** Prints without redrawing the screen (`Con_SafePrintf`), for long listings. */
  safePrintf(fmt: string, ...args: unknown[]): void;
}

const CVAR_FLOAT_PREFIX = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/;

/**
 * Returns true if `value` matches `variable` (Ironwail `cvar.c` `Cvar_HasValue`).
 * Numeric strings compare as float32 against `variable.value`; non-numeric
 * strings (including `inf`, `nan`, and hex) compare against `variable.string`.
 * @see Ironwail Quake/cvar.c Cvar_HasValue
 */
function cvarHasValue(variable: Cvar, value: string): boolean {
  const m = CVAR_FLOAT_PREFIX.exec(value);
  if (m !== null) {
    return Math.fround(parseFloat(m[0])) === Math.fround(variable.value);
  }
  return value === variable.string;
}

/**
 * Handles the `set` and `seta` commands (Quakespasm-Spiked `cvar.c`
 * `cvarSetF`). Creates the cvar if missing and archives it for `seta`;
 * accepts name and value only (`setfl` flags are not ported).
 * @see Quakespasm-Spiked Quake/cvar.c Cvar_Set_f
 */
function cvarSetF(ops: CvarCommandOps): void {
  // q2: set name value flags
  // dp: set name value description
  // fte: set name some freeform value with spaces or whatever //description
  // to avoid politics, its easier to just stick with name+value only.
  const cmdName = ops.argv(0);
  const varname = ops.argv(1);
  const varvalue = ops.argv(2);
  if (ops.argc() < 3) {
    ops.printf(`${cmdName} <cvar> <value>\n`);
    return;
  }
  if (ops.argc() > 3) {
    // dp conflicts with fte/q2. play safe
    ops.printf(`Warning: ${cmdName} "${varname}" command with extra args\n`);
    return;
  }

  const cvar = ops.create(varname, varvalue);
  if (cvar === null) {
    ops.printf(`${cmdName}: "${varname}" is a command\n`);
    return;
  }
  if (cmdName.toLowerCase() === "seta") {
    cvar.archive = true;
    cvar.seta = true;
  }
  ops.set(cvar.name, varvalue, ops.textSource());
}

/**
 * Lists registered cvars and their values, optionally filtered by prefix (`cvarlist`, QuakeSpasm `cvar.c`).
 * Prints through `Con_SafePrintf`, so the listing doesn't redraw the screen per
 * line while signing on (QuakeSpasm 13f16f2 and Ironwail d5979e2 agree).
 * @see QuakeSpasm Quake/cvar.c Cvar_List_f
 */
function cvarListF(ops: CvarCommandOps): void {
  const partial = ops.argc() > 1 ? ops.argv(1) : null;

  let count = 0;
  for (const cvar of ops.sortedList()) {
    if (partial !== null && cvar.name.startsWith(partial) === false) {
      continue;
    }
    const arch = cvar.archive === true ? "*" : " ";
    const srv = cvar.server === true ? "s" : " ";
    ops.safePrintf(`${arch}${srv} ${cvar.name} "${cvar.string}"\n`);
    count++;
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  ops.safePrintf(`${count} cvars${suffix}\n`);
}

/**
 * Increments a cvar by 1 or a specified amount (`inc`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Inc_f
 */
function cvarIncF(ops: CvarCommandOps): void {
  const argc = ops.argc();
  if (argc === 2) {
    const name = ops.argv(1);
    ops.setValue(name, ops.variableValue(name) + 1, ops.textSource());
  } else if (argc === 3) {
    const name = ops.argv(1);
    ops.setValue(
      name,
      ops.variableValue(name) + qAtof(ops.argv(2)),
      ops.textSource(),
    );
  } else {
    ops.printf("inc <cvar> [amount] : increment cvar\n");
  }
}

/**
 * Toggles a boolean cvar between `"0"` and `"1"` (`toggle`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Toggle_f
 */
function cvarToggleF(ops: CvarCommandOps): void {
  if (ops.argc() !== 2) {
    ops.printf("toggle <cvar> : toggle cvar\n");
    return;
  }
  const name = ops.argv(1);
  ops.set(name, ops.variableValue(name) !== 0 ? "0" : "1", ops.textSource());
}

/**
 * Cycles a cvar forward (`cycle`) or backward (`cycleback`) through a list of values (QuakeSpasm / Ironwail `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Cycle_f
 */
function cvarCycleF(ops: CvarCommandOps): void {
  const argc = ops.argc();
  if (argc < 3) {
    ops.printf(
      `${
        ops.argv(0)
      } <cvar> <value list>: cycle cvar through a list of values\n`,
    );
    return;
  }

  const name = ops.argv(1);
  const cvar = ops.findVar(name);
  if (cvar === null) {
    ops.printf(`Cvar "${name}" not found\n`);
    return;
  }

  // loop through the args until you find one that matches the current cvar value.
  // yes, this will get stuck on a list that contains the same value twice.
  // it's not worth dealing with, and i'm not even sure it can be dealt with.
  let i: number;
  if (ops.argv(0).toLowerCase() === "cycle") { // forward
    for (i = 2; i < argc; i++) {
      if (cvarHasValue(cvar, ops.argv(i))) {
        break;
      }
    }
    if (++i >= argc) {
      i = 2;
    }
  } else { // backward
    for (i = argc - 1; i >= 2; i--) {
      if (cvarHasValue(cvar, ops.argv(i))) {
        break;
      }
    }
    if (--i < 2) {
      i = argc - 1;
    }
  }

  ops.set(cvar.name, ops.argv(i), ops.textSource());
}

/**
 * Resets a single cvar to its default value (`reset`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Reset_f
 */
function cvarResetF(ops: CvarCommandOps): void {
  if (ops.argc() !== 2) {
    ops.printf("reset <cvar> : reset cvar to default\n");
    return;
  }
  const name = ops.argv(1);
  ops.reset(name, ops.textSource());
}

/**
 * Resets every registered cvar to its default value (`resetall`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_ResetAll_f
 */
function cvarResetAllF(ops: CvarCommandOps): void {
  const source = ops.textSource();
  for (const cvar of ops.sortedList()) {
    ops.reset(cvar.name, source);
  }
}

/**
 * Resets all archived cvars saved by `config.cfg` (`resetcfg`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_ResetCfg_f
 */
function cvarResetCfgF(ops: CvarCommandOps): void {
  const source = ops.textSource();
  for (const cvar of ops.sortedList()) {
    if (cvar.archive === true) {
      ops.reset(cvar.name, source);
    }
  }
}

/**
 * Registers the cvar console commands (Ironwail Cvar_Init; id's cvar.c has
 * none).
 */
export function cvarRegisterCommands(
  addCommand: CmdAddCommand,
  ops: CvarCommandOps,
): void {
  const cycle = (): void => cvarCycleF(ops);
  const set = (): void => cvarSetF(ops);
  addCommand("cvarlist", () => cvarListF(ops));
  addCommand("toggle", () => cvarToggleF(ops));
  addCommand("cycle", cycle);
  addCommand("cycleback", cycle);
  addCommand("inc", () => cvarIncF(ops));
  addCommand("reset", () => cvarResetF(ops));
  addCommand("resetall", () => cvarResetAllF(ops));
  addCommand("resetcfg", () => cvarResetCfgF(ops));
  addCommand("set", set); // Quakespasm-Spiked
  addCommand("seta", set); // Quakespasm-Spiked
}
