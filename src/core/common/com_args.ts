/**
 * Thin C-API facade for command-line argument parsing (`COM_InitArgv`,
 * `comCheckParm`) and mission-pack / game-directory discovery, owning
 * `defaultComArgs` over `comArgsState` (`src/core/common/com_args_host.ts`).
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

import { comArgsState } from "./com_args_state.ts";
import { CommandArgs } from "./com_args_host.ts";
import type { GameContent, MissionPack } from "../game/game_module.ts";
import { inputRegisterPort } from "../../platform/ports/input_port.ts";

/**
 * Single default `CommandArgs` instance backing the C-named `COM_*` argument
 * facade, bound directly to `comArgsState`.
 */
export const defaultComArgs: CommandArgs = new CommandArgs(comArgsState);

/**
 * Not in C: installs what the engine must know of the content. Entry points
 * call this before `comInitArgv` and `comGameDirArgs`, which read it.
 */
export function comSetContent(content: GameContent | null): void {
  defaultComArgs.setContent(content);
}

/** Returns the active content's mission packs in mount order. */
export function comMissionPacks(): readonly MissionPack[] {
  return defaultComArgs.missionPacks();
}

/** Returns whether `dir` (in lower case) is a registered mission pack directory. */
export function comIsMissionPack(dir: string): boolean {
  return defaultComArgs.isMissionPack(dir);
}

/**
 * Returns the game directories a command line (`argv`, program name first)
 * mounts after the base directory, in mount order.
 */
export function comGameDirArgs(argv: readonly string[]): string[] {
  return defaultComArgs.gameDirArgs(argv);
}

/**
 * Populates `comArgsState` from `argv` (program name first), builds
 * `comCmdLine`, and updates `missionPack` and the active `GameContent`.
 * @see WinQuake/common.c COM_InitArgv
 */
export function comInitArgv(argv: readonly string[]): void {
  defaultComArgs.initArgv(argv);
}

/**
 * Returns the 1-based index of `parm` in `comArgv`, or `0` if not present
 * (WinQuake `common.c` `COM_CheckParm`).
 * @see WinQuake/common.c COM_CheckParm
 */
export function comCheckParm(parm: string): number {
  return defaultComArgs.checkParm(parm);
}

inputRegisterPort({ checkParm: comCheckParm });
