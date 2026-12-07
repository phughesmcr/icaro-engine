/**
 * Thin C-API facade for command-line argument parsing (`COM_InitArgv`,
 * `COM_CheckParm`) and mission-pack / game-directory discovery, owning
 * `defaultComArgs` over `com_args_state` (`src/core/common/com_args_host.ts`)
 * and re-exporting console print forwarders from
 * `src/core/common/con_print.ts`.
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

import { COM_GameDirIsValid, COM_RESERVED_GAMEDIRS } from "../platform/sys.ts";
import { com_args_state } from "./com_args_state.ts";
import { CommandArgs } from "./common/com_args_host.ts";
import type { GameContent, MissionPack } from "./game_module.ts";

export { COM_GameDirIsValid, COM_RESERVED_GAMEDIRS, CommandArgs };
export type { GameContent, MissionPack };
export {
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  Con_Warning,
  type PrintFn,
} from "./common/con_print.ts";

/**
 * Single default `CommandArgs` instance backing the C-named `COM_*` argument
 * facade, bound directly to `com_args_state`.
 */
export const defaultComArgs: CommandArgs = new CommandArgs(com_args_state);

/**
 * Not in C: installs what the engine must know of the content. Entry points
 * call this before `COM_InitArgv` and `COM_GameDirArgs`, which read it.
 */
export function COM_SetContent(content: GameContent | null): void {
  defaultComArgs.setContent(content);
}

/** Returns the active content's mission packs in mount order. */
export function COM_MissionPacks(): readonly MissionPack[] {
  return defaultComArgs.missionPacks();
}

/** Returns whether `dir` (in lower case) is a registered mission pack directory. */
export function COM_IsMissionPack(dir: string): boolean {
  return defaultComArgs.isMissionPack(dir);
}

/**
 * Returns the game directories a command line (`argv`, program name first)
 * mounts after the base directory, in mount order.
 */
export function COM_GameDirArgs(argv: readonly string[]): string[] {
  return defaultComArgs.gameDirArgs(argv);
}

/**
 * Populates `com_args_state` from `argv` (program name first), builds
 * `com_cmdline`, and updates `mission_pack` and the active `GameContent`.
 */
export function COM_InitArgv(argv: readonly string[]): void {
  defaultComArgs.initArgv(argv);
}

/**
 * Returns the 1-based index of `parm` in `com_argv`, or `0` if not present
 * (WinQuake `common.c` `COM_CheckParm`).
 */
export function COM_CheckParm(parm: string): number {
  return defaultComArgs.checkParm(parm);
}
