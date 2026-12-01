// Ported from: WinQuake/common.c -- argv, mission-pack flags, game-dir args,
// and console print forwarders (split from common.js, step 12).

import {
  COM_GameDirIsValid,
  COM_RESERVED_GAMEDIRS,
  type PrintFn,
  Sys_ConDPrintf,
  Sys_ConPrintf,
  Sys_SetConPrintFunctions,
} from "../platform/sys.ts";

export { COM_GameDirIsValid, COM_RESERVED_GAMEDIRS };

export let com_argc = 0;
export let com_argv: readonly string[] = [];

// Set by COM_InitArgv from -rogue, -hipnotic and -quoth, and from -game
export let standard_quake = true;
export let rogue = false;
export let hipnotic = false;

export let com_modified = false;
export function COM_SetModified(modified: boolean): void {
  com_modified = modified;
}

const CMDLINE_LENGTH = 256;
export let com_cmdline = "";

const COM_MISSION_PACK_ARGS: readonly (readonly [string, string])[] = [
  ["-rogue", "rogue"],
  ["-hipnotic", "hipnotic"],
  ["-quoth", "quoth"],
];

/**
 * The game directories a command line (argv, the program's name first)
 * mounts after id1, in order.
 */
export function COM_GameDirArgs(argv: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const [flag, dir] of COM_MISSION_PACK_ARGS) {
    if (argv.indexOf(flag, 1) > 0) dirs.push(dir);
  }
  for (let i = 1; i < argv.length - 1; i++) {
    if (argv[i] !== "-game") continue;
    const dir = argv[i + 1];
    if (COM_GameDirIsValid(dir) === false) continue;
    const lower = dir.toLowerCase();
    if (dirs.some((d) => d.toLowerCase() === lower)) continue;
    dirs.push(dir);
  }
  return dirs;
}

export function COM_InitArgv(argv: readonly string[]): void {
  com_argc = argv.length;
  com_argv = argv;

  let n = "";
  for (let j = 0; j < argv.length; j++) {
    n += argv[j];
    if (n.length >= CMDLINE_LENGTH - 1) {
      n = n.substring(0, CMDLINE_LENGTH - 1);
      break;
    }

    n += " ";
  }

  com_cmdline = n;

  const dirs = COM_GameDirArgs(argv).map((dir) => dir.toLowerCase());
  rogue = dirs.includes("rogue");
  hipnotic = dirs.includes("hipnotic") || dirs.includes("quoth");
  standard_quake = rogue === false && hipnotic === false;
}

export function COM_CheckParm(parm: string): number {
  for (let i = 1; i < com_argc; i++) {
    if (!com_argv[i]) continue;
    if (com_argv[i] === parm) return i;
  }

  return 0;
}

// Console print forwarders routed through sys.ts (breaks cmd/common/cvar/pak cycle)

export function Con_SetPrintFunctions(
  conPrintf: PrintFn | null,
  conDPrintf: PrintFn | null,
): void {
  Sys_SetConPrintFunctions(conPrintf, conDPrintf);
}

export function Con_Printf(fmt: string, ...args: unknown[]): void {
  Sys_ConPrintf(fmt, ...args);
}

export function Con_DPrintf(fmt: string, ...args: unknown[]): void {
  Sys_ConDPrintf(fmt, ...args);
}
