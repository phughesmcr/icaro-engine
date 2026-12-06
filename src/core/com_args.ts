// Origin: WinQuake/common.c; WinQuake/console.c; QuakeSpasm Quake/console.c; Ironwail Quake/console.c
// argv, the content's mission packs, game-dir args, and console print forwarders
// (split from common.ts, step 12).

import {
  COM_GameDirIsValid,
  COM_RESERVED_GAMEDIRS,
  type PrintFn,
  Sys_ConDPrintf,
  Sys_ConPrintf,
  Sys_SetConPrintFunctions,
} from "../platform/sys.ts";
import { com_args_state } from "./com_args_state.ts";
import type { GameContent, MissionPack } from "./game_module.ts";

export { COM_GameDirIsValid, COM_RESERVED_GAMEDIRS };

const CMDLINE_LENGTH = 256;

const NO_PACKS: readonly MissionPack[] = [];

/**
 * Not in C: installs what the engine must know of the content. The entry
 * points call it before COM_InitArgv and COM_GameDirArgs, which read it.
 */
export function COM_SetContent(content: GameContent | null): void {
  com_args_state.content = content;
}

/** The content's mission packs, in mount order */
export function COM_MissionPacks(): readonly MissionPack[] {
  const content = com_args_state.content;
  return content !== null ? content.missionPacks : NO_PACKS;
}

/** Whether `dir`, in lower case, is a mission pack's directory */
export function COM_IsMissionPack(dir: string): boolean {
  return COM_MissionPacks().some((pack) => pack.dir === dir);
}

/**
 * The game directories a command line (argv, the program's name first)
 * mounts after id1, in order.
 */
export function COM_GameDirArgs(argv: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const { dir } of COM_MissionPacks()) {
    if (argv.indexOf("-" + dir, 1) > 0) dirs.push(dir);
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
  com_args_state.com_argc = argv.length;
  com_args_state.com_argv = argv;

  let n = "";
  for (let j = 0; j < argv.length; j++) {
    n += argv[j];
    if (n.length >= CMDLINE_LENGTH - 1) {
      n = n.substring(0, CMDLINE_LENGTH - 1);
      break;
    }

    n += " ";
  }

  com_args_state.com_cmdline = n;

  const dirs = COM_GameDirArgs(argv).map((dir) => dir.toLowerCase());
  // Set from a pack's own argument, and from -game
  com_args_state.mission_pack = dirs.some(COM_IsMissionPack);
  const content = com_args_state.content;
  if (content !== null) content.setGameDirs(dirs);
}

export function COM_CheckParm(parm: string): number {
  const { com_argc, com_argv } = com_args_state;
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

/**
 * QuakeSpasm and Ironwail console.c Con_Warning: a coloured "Warning: " (the
 * \x02 mark) and then the message, printed separately so only the prefix is
 * coloured. The C prints the prefix with Con_SafePrintf; the forwarders have
 * no safe variant, so both go through Con_Printf.
 */
export function Con_Warning(fmt: string, ...args: unknown[]): void {
  Con_Printf("\x02Warning: ");
  Con_Printf(fmt, ...args);
}

export function Con_DPrintf(fmt: string, ...args: unknown[]): void {
  Sys_ConDPrintf(fmt, ...args);
}
