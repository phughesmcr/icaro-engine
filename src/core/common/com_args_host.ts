/**
 * Instantiable command-line argument container (`CommandArgs`) backing the
 * C-named `COM_*` argument facade (`src/core/common/com_args.ts`).
 *
 * Origin: WinQuake/common.c
 *
 * @module
 */

import { comGameDirIsValid } from "../../platform/sys.ts";
import { type ComArgsState, createComArgsState } from "./com_args_state.ts";
import type { GameContent, MissionPack } from "../game/game_module.ts";

const CMDLINE_LENGTH = 256;

const NO_PACKS: readonly MissionPack[] = [];

/**
 * What -safe adds. WinQuake/common.c safeargvs also has -stdvid, -nolan,
 * -nocdaudio and -dibonly: none of them has an effect here.
 * @see WinQuake/common.c safeargvs
 */
const SAFE_ARGV: readonly string[] = ["-nosound", "-nojoy", "-nomouse"];

/**
 * Instantiable command-line argument and mission-pack host (`WinQuake/common.c`).
 * Operates exclusively on its own `state` without touching ambient
 * `comArgsState`.
 */
export class CommandArgs {
  /** Backing command-line and registration state. */
  readonly state: ComArgsState;

  /** Creates a `CommandArgs` backed by `state` (defaults to a fresh isolated `ComArgsState`). */
  constructor(state: ComArgsState = createComArgsState()) {
    this.state = state;
  }

  /**
   * Not in C: installs what the engine must know of the content. Entry points
   * call this before `initArgv` and `gameDirArgs`, which read it.
   */
  setContent(content: GameContent | null): void {
    this.state.content = content;
  }

  /** Returns the active content's mission packs in mount order. */
  missionPacks(): readonly MissionPack[] {
    const content = this.state.content;
    return content !== null ? content.missionPacks : NO_PACKS;
  }

  /** Returns whether `dir` (in lower case) is a registered mission pack directory. */
  isMissionPack(dir: string): boolean {
    return this.missionPacks().some((pack) => pack.dir === dir);
  }

  /**
   * Returns the game directories a command line (`argv`, defaulting to
   * `state.comArgv`, program name first) mounts after the base directory, in
   * mount order.
   */
  gameDirArgs(argv: readonly string[] = this.state.comArgv): string[] {
    const dirs: string[] = [];
    for (const { dir } of this.missionPacks()) {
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
   * Populates `state` from `argv` (program name first), builds `comCmdLine`,
   * and updates `missionPack` and the active `GameContent`.
   */
  initArgv(inArgv: readonly string[]): void {
    // WinQuake/common.c COM_InitArgv: -safe adds the safe-mode switches
    const argv = inArgv.includes("-safe") ? [...inArgv, ...SAFE_ARGV] : inArgv;
    this.state.comArgc = argv.length;
    this.state.comArgv = argv;

    let n = "";
    for (let j = 0; j < argv.length; j++) {
      n += argv[j];
      if (n.length >= CMDLINE_LENGTH - 1) {
        n = n.substring(0, CMDLINE_LENGTH - 1);
        break;
      }

      n += " ";
    }

    this.state.comCmdLine = n;

    // WinQuake/common.c COM_InitFilesystem: -game alone marks the game
    // modified, so a mod with no pak of its own still needs the registered
    // data (comCheckRegistered)
    const game = this.checkParm("-game");
    if (game > 0 && game < argv.length - 1) this.state.comModified = true;

    const dirs = this.gameDirArgs(argv).map((dir) => dir.toLowerCase());
    // Set from a pack's own argument, and from -game
    this.state.missionPack = dirs.some((dir) => this.isMissionPack(dir));
    const content = this.state.content;
    if (content !== null) content.setGameDirs(dirs);
  }

  /**
   * Returns the 1-based index of `parm` in `state.comArgv`, or `0` if not
   * present (WinQuake `common.c` `COM_CheckParm`).
   */
  checkParm(parm: string): number {
    const { comArgc, comArgv } = this.state;
    for (let i = 1; i < comArgc; i++) {
      const arg: string | undefined = comArgv[i];
      if (arg === undefined || arg.length === 0) continue;
      if (arg === parm) return i;
    }

    return 0;
  }

  /** Returns true if `parm` is present in `state.comArgv`. */
  has(parm: string): boolean {
    return this.checkParm(parm) > 0;
  }

  /** Returns the argument immediately following `parm` in `state.comArgv`, or `null` if absent. */
  value(parm: string): string | null {
    const idx = this.checkParm(parm);
    if (idx === 0 || idx + 1 >= this.state.comArgc) return null;
    const next: string | undefined = this.state.comArgv[idx + 1];
    return next !== undefined ? next : null;
  }
}
