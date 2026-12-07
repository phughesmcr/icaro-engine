// Origin: QuakeSpasm Quake/cvar.c; Ironwail Quake/cvar.c; Quakespasm-Spiked Quake/cvar.c
// Console commands for inspecting and mutating cvars (cvarlist, toggle, cycle,
// cycleback, inc, reset, resetall, resetcfg, set, seta).

import { Q_atof } from "../sz.ts";
import { Con_Printf } from "../com_args.ts";
import { Cmd_Argc, Cmd_Argv, Cmd_TextSource } from "./cmd_args.ts";
import type { cmd_add_command_t } from "./cmd_state.ts";
import type { cvar_t, CvarSetOptions } from "./cvar.ts";

/** Operations provided by `cvar.ts` so `cvar_cmds.ts` stays cycle-free. */
export interface CvarCommandOps {
  findVar(name: string): cvar_t | null;
  variableValue(name: string): number;
  set(name: string, value: string, options?: CvarSetOptions): void;
  setValue(name: string, value: number, options?: CvarSetOptions): void;
  create(name: string, value: string): cvar_t | null;
  reset(name: string, options?: CvarSetOptions): void;
  sortedList(): cvar_t[];
}

// Cvar_HasValue
//
// Ironwail: a value that reads as a number (sscanf "%f") matches the cvar's
// value, anything else its string. Compared as floats, as C does. Unlike
// sscanf, this doesn't read inf, nan or hex as numbers; those compare as
// strings.
const CVAR_FLOAT_PREFIX = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/;

export function Cvar_HasValue(_var: cvar_t, value: string): boolean {
  const m = CVAR_FLOAT_PREFIX.exec(value);
  if (m !== null) {
    return Math.fround(parseFloat(m[0])) === Math.fround(_var.value);
  }
  return value === _var.string;
}

/**
 * Cvar_Set_f -- spike (Quakespasm-Spiked): the set and seta commands. Both
 * create the cvar if it is missing; seta also archives it. Takes a name and
 * a value only, as Quakespasm-Spiked does. Its setfl is not ported: the
 * userinfo and serverinfo flags it sets don't exist here.
 */
function Cvar_Set_f(ops: CvarCommandOps): void {
  // q2: set name value flags
  // dp: set name value description
  // fte: set name some freeform value with spaces or whatever //description
  // to avoid politics, its easier to just stick with name+value only.
  const cmdName = Cmd_Argv(0);
  const varname = Cmd_Argv(1);
  const varvalue = Cmd_Argv(2);
  if (Cmd_Argc() < 3) {
    Con_Printf(`${cmdName} <cvar> <value>\n`);
    return;
  }
  if (Cmd_Argc() > 3) {
    // dp conflicts with fte/q2. play safe
    Con_Printf(`Warning: ${cmdName} "${varname}" command with extra args\n`);
    return;
  }

  const _var = ops.create(varname, varvalue);
  if (_var === null) {
    Con_Printf(`${cmdName}: "${varname}" is a command\n`);
    return;
  }
  if (cmdName.toLowerCase() === "seta") {
    _var.archive = true;
    _var.seta = true;
  }
  ops.set(_var.name, varvalue, { source: Cmd_TextSource() });
}

// Cvar_List_f -- johnfitz
function Cvar_List_f(ops: CvarCommandOps): void {
  const partial = Cmd_Argc() > 1 ? Cmd_Argv(1) : null;

  let count = 0;
  for (const _var of ops.sortedList()) {
    if (partial !== null && _var.name.startsWith(partial) === false) {
      continue;
    }
    const arch = _var.archive === true ? "*" : " ";
    const srv = _var.server === true ? "s" : " ";
    Con_Printf(`${arch}${srv} ${_var.name} "${_var.string}"\n`);
    count++;
  }

  const suffix = partial !== null ? ` beginning with "${partial}"` : "";
  Con_Printf(`${count} cvars${suffix}\n`);
}

// Cvar_Inc_f -- johnfitz
function Cvar_Inc_f(ops: CvarCommandOps): void {
  const argc = Cmd_Argc();
  if (argc === 2) {
    const name = Cmd_Argv(1);
    ops.setValue(name, ops.variableValue(name) + 1, {
      source: Cmd_TextSource(),
    });
  } else if (argc === 3) {
    const name = Cmd_Argv(1);
    ops.setValue(name, ops.variableValue(name) + Q_atof(Cmd_Argv(2)), {
      source: Cmd_TextSource(),
    });
  } else {
    Con_Printf("inc <cvar> [amount] : increment cvar\n");
  }
}

// Cvar_Toggle_f -- johnfitz
function Cvar_Toggle_f(ops: CvarCommandOps): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("toggle <cvar> : toggle cvar\n");
    return;
  }
  const name = Cmd_Argv(1);
  ops.set(name, ops.variableValue(name) !== 0 ? "0" : "1", {
    source: Cmd_TextSource(),
  });
}

// Cvar_Cycle_f -- johnfitz
//
// cycle and cycleback
function Cvar_Cycle_f(ops: CvarCommandOps): void {
  const argc = Cmd_Argc();
  if (argc < 3) {
    Con_Printf(
      `${
        Cmd_Argv(0)
      } <cvar> <value list>: cycle cvar through a list of values\n`,
    );
    return;
  }

  const name = Cmd_Argv(1);
  const _var = ops.findVar(name);
  if (_var === null) {
    Con_Printf(`Cvar "${name}" not found\n`);
    return;
  }

  // loop through the args until you find one that matches the current cvar value.
  // yes, this will get stuck on a list that contains the same value twice.
  // it's not worth dealing with, and i'm not even sure it can be dealt with.
  let i: number;
  if (Cmd_Argv(0).toLowerCase() === "cycle") { // forward
    for (i = 2; i < argc; i++) {
      if (Cvar_HasValue(_var, Cmd_Argv(i))) {
        break;
      }
    }
    if (++i >= argc) {
      i = 2;
    }
  } else { // backward
    for (i = argc - 1; i >= 2; i--) {
      if (Cvar_HasValue(_var, Cmd_Argv(i))) {
        break;
      }
    }
    if (--i < 2) {
      i = argc - 1;
    }
  }

  ops.set(_var.name, Cmd_Argv(i), { source: Cmd_TextSource() });
}

// Cvar_Reset_f -- johnfitz
function Cvar_Reset_f(ops: CvarCommandOps): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("reset <cvar> : reset cvar to default\n");
    return;
  }
  const name = Cmd_Argv(1);
  ops.reset(name, { source: Cmd_TextSource() });
}

// Cvar_ResetAll_f -- johnfitz
function Cvar_ResetAll_f(ops: CvarCommandOps): void {
  const source = Cmd_TextSource();
  for (const _var of ops.sortedList()) {
    ops.reset(_var.name, { source });
  }
}

// Cvar_ResetCfg_f -- QuakeSpasm
//
// Resets the archived cvars, the ones a config saves
function Cvar_ResetCfg_f(ops: CvarCommandOps): void {
  const source = Cmd_TextSource();
  for (const _var of ops.sortedList()) {
    if (_var.archive === true) {
      ops.reset(_var.name, { source });
    }
  }
}

/**
 * Registers the cvar console commands (Ironwail Cvar_Init; id's cvar.c has
 * none).
 */
export function Cvar_RegisterCommands(
  addCommand: cmd_add_command_t,
  ops: CvarCommandOps,
): void {
  const cycle = (): void => Cvar_Cycle_f(ops);
  const set = (): void => Cvar_Set_f(ops);
  addCommand("cvarlist", () => Cvar_List_f(ops));
  addCommand("toggle", () => Cvar_Toggle_f(ops));
  addCommand("cycle", cycle);
  addCommand("cycleback", cycle);
  addCommand("inc", () => Cvar_Inc_f(ops));
  addCommand("reset", () => Cvar_Reset_f(ops));
  addCommand("resetall", () => Cvar_ResetAll_f(ops));
  addCommand("resetcfg", () => Cvar_ResetCfg_f(ops));
  addCommand("set", set); // Quakespasm-Spiked
  addCommand("seta", set); // Quakespasm-Spiked
}
