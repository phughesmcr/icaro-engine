// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; QuakeSpasm Quake/common.c; Quakespasm-Spiked Quake/common.c
// Page. game and gamedir.

import { comGameDirIsValid } from "../../platform/sys.ts";
import { conPrintf } from "../../console/print.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { clientHostState } from "../client_port.ts";
import {
  comBaseGameDirName,
  comBaseIsOwnData,
  comGameDirExists,
} from "../../fs/game_files.ts";
import { comGameDirArgs, comIsMissionPack } from "../../console/args.ts";
import { comArgsState } from "../../console/args_state.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostCmdDeps } from "./deps.ts";

/**
 * Web-only: restarts the game with the game directory dir, or with id1 alone
 * when null. The browser's reloads the page with ?game= (apps/web/src/engine_start.ts).
 */
type HostGameSwitch = (dirs: readonly string[]) => void;

let hostGameSwitch: HostGameSwitch | null = null;

export function hostSetGameSwitcher(fn: HostGameSwitch | null): void {
  hostGameSwitch = fn;
}

// comGameDirExists is asynchronous in the browser: the check in flight
let hostGameCheck: Promise<void> = Promise.resolve();

/** Resolves once the last `game` command has switched or refused (tests) */
export function hostGameSettled(): Promise<void> {
  return hostGameCheck;
}

/** The game directory loaded after the base's, or the base's ("id1", or "icaro" for Icaro's) */
export function hostGameName(): string {
  const dirs = comGameDirArgs(comArgsState.comArgv);
  return dirs.length > 0 ? dirs[dirs.length - 1] : comBaseGameDirName();
}

/**
 * COM_Game_f's shareware check: whether `game` needs the registered version
 * here. Deliberate deviation from QuakeSpasm: not over a base that isn't id's
 * data (Icaro's, or a game's own), where comCheckRegistered lets a game directory run (content_check.ts), nor for content
 * with no registered version
 */
function hostGameNeedsRegistered(): boolean {
  const { content, registered } = comArgsState;
  if (content === null || content.registeredPic === null) return false;
  return (registered === null || registered.value === 0) &&
    comBaseIsOwnData() === false;
}

/** Why `game` can't switch here at all, for the Mods menu, or null */
export function hostGameSwitchRefusal(): string | null {
  if (hostGameNeedsRegistered()) return "Mods need the registered version.";
  if (hostGameSwitch === null) return "To switch, restart with -game <dir>.";
  return null;
}

/**
 * game [directory ...] [-pack ...], also `gamedir`: "-" arguments (mission
 * packs) are mounted first, then the directories in the order given.
 *
 * Deliberate deviation: C switches the file system in place. The browser
 * reloads the page with one ?game= per directory instead
 * (hostSetGameSwitcher). With no switcher (a dedicated server) it only says
 * what to do. Over a base that isn't id's data it switches without the
 * registered version (hostGameNeedsRegistered).
 * @see Quakespasm-Spiked Quake/common.c COM_Game_f
 * @see QuakeSpasm Quake/common.c COM_Game_f
 */
export function hostGameF(ctx: CmdExecutionContext): void {
  // not C: a client's or a remote server's command never reloads the page
  if (ctx.source !== srcCommand) return;

  if (cmdArgc() < 2) {
    conPrintf('"game" is "%s"\n', hostGameName());
    return;
  }

  // disable shareware quake (comCheckRegistered would stop the new page),
  // except over a base that isn't id's data (hostGameNeedsRegistered)
  if (hostGameNeedsRegistered()) {
    conPrintf("You must have the registered version to use modified games\n");
    return;
  }

  const packs: string[] = [];
  const named: string[] = [];
  for (let i = 1; i < cmdArgc(); i++) {
    let p = cmdArgv(i);
    const pack = p.startsWith("-");
    if (pack) p = p.slice(1);
    if (p === "" || p === "." || /\.\.|[/\\:]/.test(p)) {
      conPrintf("gamedir should be a single directory name, not a path\n");
      return;
    }
    const lower = p.toLowerCase();
    // always there: the base's own directory (id1 is the way back on any base)
    if (lower === "id1" || lower === comBaseGameDirName()) continue;
    if (comIsMissionPack(lower)) p = lower;
    if (comGameDirIsValid(p) === false) {
      conPrintf('No such game directory "%s"\n', p);
      return;
    }
    (pack ? packs : named).push(p);
  }

  const seen = new Set<string>();
  const dirs = [...packs, ...named].filter((dir) => {
    const lower = dir.toLowerCase();
    if (seen.has(lower)) return false;
    seen.add(lower);
    return true;
  });
  const current = comGameDirArgs(comArgsState.comArgv);
  if (dirs.join(";").toLowerCase() === current.join(";").toLowerCase()) {
    conPrintf('"game" is already "%s"\n', hostGameName());
    return;
  }

  const gameswitch = hostGameSwitch;
  if (gameswitch === null) {
    conPrintf(
      '"game" can\'t be changed while running: restart with -game <dir>\n',
    );
    return;
  }

  hostGameCheck = Promise.all(dirs.map(comGameDirExists)).then((found) => {
    const missing = found.indexOf(false);
    if (missing !== -1) {
      conPrintf('No such game directory "%s"\n', dirs[missing]);
      return;
    }

    // Kill the server. The page's unload writes the config (host.ts).
    const clhost = clientHostState.host;
    if (clhost !== null) clhost.clDisconnect();
    hostCmdDeps.hostShutdownServer(true);

    conPrintf(
      '"game" changed to "%s"\n',
      dirs.join(";") || comBaseGameDirName(),
    );
    gameswitch(dirs);
  });
}
