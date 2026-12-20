/**
 * Console commands for inspecting and mutating cvars (`cvarlist`, `toggle`,
 * `cycle`, `cycleback`, `inc`, `reset`, `resetall`, `resetcfg`, `set`, `seta`).
 *
 * Origin: QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
 *
 * @module
 */

import { qAtof } from "../util/tokenize.ts";
import { type CmdAddCommand, cmdState } from "./cmd_state.ts";
import {
  type Cvar,
  cvarCreate,
  cvarFindVar,
  cvarReset,
  cvarSet,
  cvarSetValue,
  cvarSortedList,
  cvarTextSource,
  cvarVariableValue,
} from "./cvar_registry.ts";
import { conPrintf } from "./print.ts";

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
function cvarSetF(): void {
  // q2: set name value flags
  // dp: set name value description
  // fte: set name some freeform value with spaces or whatever //description
  // to avoid politics, its easier to just stick with name+value only.
  const cmdName = cmdState.line.argv(0);
  const varname = cmdState.line.argv(1);
  const varvalue = cmdState.line.argv(2);
  if (cmdState.line.argc < 3) {
    conPrintf(`${cmdName} <cvar> <value>\n`);
    return;
  }
  if (cmdState.line.argc > 3) {
    // dp conflicts with fte/q2. play safe
    conPrintf(`Warning: ${cmdName} "${varname}" command with extra args\n`);
    return;
  }

  const cvar = cvarCreate(varname, varvalue);
  if (cvar === null) {
    conPrintf(`${cmdName}: "${varname}" is a command\n`);
    return;
  }
  if (cmdName.toLowerCase() === "seta") {
    cvar.archive = true;
    cvar.seta = true;
  }
  cvarSet(cvar.name, varvalue, { source: cvarTextSource() });
}

/**
 * Lists registered cvars and their values, optionally filtered by prefix (`cvarlist`, QuakeSpasm `cvar.c`).
 * Prints through `Con_SafePrintf`, so the listing doesn't redraw the screen per
 * line while signing on (QuakeSpasm 13f16f2 and Ironwail d5979e2 agree).
 * @see QuakeSpasm Quake/cvar.c Cvar_List_f
 */
function cvarListF(
  safePrintf: (fmt: string, ...args: unknown[]) => void,
): void {
  const partial = cmdState.line.argc > 1 ? cmdState.line.argv(1) : null;

  let count = 0;
  for (const cvar of cvarSortedList()) {
    if (partial !== null && cvar.name.startsWith(partial) === false) {
      continue;
    }
    const arch = cvar.archive === true ? "*" : " ";
    const srv = cvar.server === true ? "s" : " ";
    safePrintf(`${arch}${srv} ${cvar.name} "${cvar.string}"\n`);
    count++;
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  safePrintf(`${count} cvars${suffix}\n`);
}

/**
 * Increments a cvar by 1 or a specified amount (`inc`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Inc_f
 */
function cvarIncF(): void {
  const argc = cmdState.line.argc;
  if (argc === 2) {
    const name = cmdState.line.argv(1);
    cvarSetValue(name, cvarVariableValue(name) + 1, {
      source: cvarTextSource(),
    });
  } else if (argc === 3) {
    const name = cmdState.line.argv(1);
    cvarSetValue(
      name,
      cvarVariableValue(name) + qAtof(cmdState.line.argv(2)),
      { source: cvarTextSource() },
    );
  } else {
    conPrintf("inc <cvar> [amount] : increment cvar\n");
  }
}

/**
 * Toggles a boolean cvar between `"0"` and `"1"` (`toggle`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Toggle_f
 */
function cvarToggleF(): void {
  if (cmdState.line.argc !== 2) {
    conPrintf("toggle <cvar> : toggle cvar\n");
    return;
  }
  const name = cmdState.line.argv(1);
  cvarSet(name, cvarVariableValue(name) !== 0 ? "0" : "1", {
    source: cvarTextSource(),
  });
}

/**
 * Cycles a cvar forward (`cycle`) or backward (`cycleback`) through a list of values (QuakeSpasm / Ironwail `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Cycle_f
 */
function cvarCycleF(): void {
  const argc = cmdState.line.argc;
  if (argc < 3) {
    conPrintf(
      `${
        cmdState.line.argv(0)
      } <cvar> <value list>: cycle cvar through a list of values\n`,
    );
    return;
  }

  const name = cmdState.line.argv(1);
  const cvar = cvarFindVar(name);
  if (cvar === null) {
    conPrintf(`Cvar "${name}" not found\n`);
    return;
  }

  // loop through the args until you find one that matches the current cvar value.
  // yes, this will get stuck on a list that contains the same value twice.
  // it's not worth dealing with, and i'm not even sure it can be dealt with.
  let i: number;
  if (cmdState.line.argv(0).toLowerCase() === "cycle") { // forward
    for (i = 2; i < argc; i++) {
      if (cvarHasValue(cvar, cmdState.line.argv(i))) {
        break;
      }
    }
    if (++i >= argc) {
      i = 2;
    }
  } else { // backward
    for (i = argc - 1; i >= 2; i--) {
      if (cvarHasValue(cvar, cmdState.line.argv(i))) {
        break;
      }
    }
    if (--i < 2) {
      i = argc - 1;
    }
  }

  cvarSet(cvar.name, cmdState.line.argv(i), { source: cvarTextSource() });
}

/**
 * Resets a single cvar to its default value (`reset`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_Reset_f
 */
function cvarResetF(): void {
  if (cmdState.line.argc !== 2) {
    conPrintf("reset <cvar> : reset cvar to default\n");
    return;
  }
  const name = cmdState.line.argv(1);
  cvarReset(name, { source: cvarTextSource() });
}

/**
 * Resets every registered cvar to its default value (`resetall`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_ResetAll_f
 */
function cvarResetAllF(): void {
  const source = cvarTextSource();
  for (const cvar of cvarSortedList()) {
    cvarReset(cvar.name, { source });
  }
}

/**
 * Resets all archived cvars saved by `config.cfg` (`resetcfg`, QuakeSpasm `cvar.c`).
 * @see QuakeSpasm Quake/cvar.c Cvar_ResetCfg_f
 */
function cvarResetCfgF(): void {
  const source = cvarTextSource();
  for (const cvar of cvarSortedList()) {
    if (cvar.archive === true) {
      cvarReset(cvar.name, { source });
    }
  }
}

/**
 * Registers the cvar console commands (Ironwail Cvar_Init; id's cvar.c has
 * none).
 */
export function cvarRegisterCommands(
  addCommand: CmdAddCommand,
  safePrintf: (fmt: string, ...args: unknown[]) => void,
): void {
  const cycle = (): void => cvarCycleF();
  const set = (): void => cvarSetF();
  addCommand("cvarlist", () => cvarListF(safePrintf));
  addCommand("toggle", () => cvarToggleF());
  addCommand("cycle", cycle);
  addCommand("cycleback", cycle);
  addCommand("inc", () => cvarIncF());
  addCommand("reset", () => cvarResetF());
  addCommand("resetall", () => cvarResetAllF());
  addCommand("resetcfg", () => cvarResetCfgF());
  addCommand("set", set); // Quakespasm-Spiked
  addCommand("seta", set); // Quakespasm-Spiked
}
