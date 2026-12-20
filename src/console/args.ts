/**
 * Command-line argument parsing (`COM_InitArgv`, `COM_CheckParm`) and
 * mission-pack / game-directory discovery, as functions over `comArgsState`.
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

import { comGameDirIsValid } from "../platform/sys.ts";
import { comArgsState } from "./args_state.ts";
import type { GameContent, MissionPack } from "../game-api/game_module.ts";

const CMDLINE_LENGTH = 256;

const NO_PACKS: readonly MissionPack[] = [];

/**
 * What -safe adds. WinQuake/common.c safeargvs also has -stdvid, -nolan,
 * -nocdaudio and -dibonly: none of them has an effect here.
 * @see WinQuake/common.c safeargvs
 */
const SAFE_ARGV: readonly string[] = ["-nosound", "-nojoy", "-nomouse"];

/**
 * Not in C: installs what the engine must know of the content. Entry points
 * call this before `comInitArgv` and `comGameDirArgs`, which read it.
 */
export function comSetContent(content: GameContent | null): void {
  comArgsState.content = content;
}

/** Returns the active content's mission packs in mount order. */
export function comMissionPacks(): readonly MissionPack[] {
  const content = comArgsState.content;
  return content !== null ? content.missionPacks : NO_PACKS;
}

/** Returns whether `dir` (in lower case) is a registered mission pack directory. */
export function comIsMissionPack(dir: string): boolean {
  return comMissionPacks().some((pack) => pack.dir === dir);
}

/**
 * Returns the game directories a command line (`argv`, program name first)
 * mounts after the base directory, in mount order.
 */
export function comGameDirArgs(argv: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const { dir } of comMissionPacks()) {
    if (argv.indexOf("-" + dir, 1) > 0) dirs.push(dir);
  }
  for (let i = 1; i < argv.length - 1; i++) {
    if (argv[i] !== "-game") continue;
    const dir = argv[i + 1];
    if (comGameDirIsValid(dir) === false) continue;
    const lower = dir.toLowerCase();
    if (dirs.some((d) => d.toLowerCase() === lower)) continue;
    dirs.push(dir);
  }
  return dirs;
}

/**
 * Populates `comArgsState` from `argv` (program name first), builds
 * `comCmdLine`, and updates `missionPack` and the active `GameContent`.
 * @see WinQuake/common.c COM_InitArgv
 */
export function comInitArgv(inArgv: readonly string[]): void {
  // WinQuake/common.c COM_InitArgv: -safe adds the safe-mode switches
  const argv = inArgv.includes("-safe") ? [...inArgv, ...SAFE_ARGV] : inArgv;
  comArgsState.comArgc = argv.length;
  comArgsState.comArgv = argv;

  let n = "";
  for (let j = 0; j < argv.length; j++) {
    n += argv[j];
    if (n.length >= CMDLINE_LENGTH - 1) {
      n = n.substring(0, CMDLINE_LENGTH - 1);
      break;
    }

    n += " ";
  }

  comArgsState.comCmdLine = n;

  // WinQuake/common.c COM_InitFilesystem: -game alone marks the game
  // modified, so a mod with no pak of its own still needs the registered
  // data (comCheckRegistered)
  const game = comCheckParm("-game");
  if (game > 0 && game < argv.length - 1) comArgsState.comModified = true;

  const dirs = comGameDirArgs(argv).map((dir) => dir.toLowerCase());
  // Set from a pack's own argument, and from -game
  comArgsState.missionPack = dirs.some((dir) => comIsMissionPack(dir));
  const content = comArgsState.content;
  if (content !== null) content.setGameDirs(dirs);
}

/**
 * Returns the 1-based index of `parm` in `comArgv`, or `0` if not present
 * (WinQuake `common.c` `COM_CheckParm`).
 * @see WinQuake/common.c COM_CheckParm
 */
export function comCheckParm(parm: string): number {
  const { comArgc, comArgv } = comArgsState;
  for (let i = 1; i < comArgc; i++) {
    const arg: string | undefined = comArgv[i];
    if (arg === undefined || arg.length === 0) continue;
    if (arg === parm) return i;
  }

  return 0;
}
