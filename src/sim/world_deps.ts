// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world queries: the VM record, EntVars slots and area links the other world files share

import { sysError } from "../platform/sys.ts";
import { Link } from "./link.ts";
import type { prExecuteProgram } from "../vm/exec.ts";
import type { Edict, prEdictToProg, prProgToEdict } from "../vm/edict_mem.ts";
import type { prGetString } from "../vm/progs_strings.ts";
import type { prGlobalStruct } from "../vm/progs.ts";

/**
 * What the world queries call in the VM that owns the world, the server's or
 * CSQC's: touch functions, edict numbers and the extension cvar, and the
 * strings svCheckVelocity names an entity by. src/sim/ may not import
 * src/vm/, so src/wire/world.ts fills this record.
 */
export interface WorldDeps {
  prExecuteProgram: typeof prExecuteProgram;
  prEdictToProg: typeof prEdictToProg;
  prProgToEdict: typeof prProgToEdict;
  prGlobalStruct: typeof prGlobalStruct;
  prGetString: typeof prGetString;
  /** vm/progs_init.ts: 0 turns off the corpse pass-through */
  pr_checkextension: { readonly value: number };
}

function unwired(name: string): never {
  return sysError("%s: the world's VM calls are not wired", name);
}

export const worldDeps: WorldDeps = {
  prExecuteProgram: () => unwired("prExecuteProgram"),
  prEdictToProg: () => unwired("prEdictToProg"),
  prProgToEdict: () => unwired("prProgToEdict"),
  prGlobalStruct: () => unwired("prGlobalStruct"),
  prGetString: () => unwired("prGetString"),
  pr_checkextension: {
    get value(): number {
      return unwired("pr_checkextension");
    },
  },
};

/** Fills worldDeps; the wiring calls it (src/wire/world.ts). */
export function worldInstall(deps: WorldDeps): void {
  Object.assign(worldDeps, deps);
}

// EntVars slots read straight from an edict's typed arrays ( Edict
// _floatView / _intView ) by the walks below. The layout is fixed by
// progdefs.h ( PROGHEADER_CRC ); progdefs.ts has the same numbers in its
// accessors.

export const EV_ABSMIN = 1;
export const EV_ABSMAX = 4;
export const EV_SOLID = 9;
export const EV_SKIN = 31;
export const EV_FLAGS = 76;
export const EV_SIZE = 39;
export const EV_TOUCH = 42;
export const EV_OWNER = 95;

/** Link with the edict svLinkEdict sets on it (EDICT_FROM_AREA) */
export interface AreaLink extends Link {
  _owner?: Edict;
}
