// Origin: WinQuake/host.c
// What the host commands call that imports them, and the server halves their
// page halves reach.

import { sysError } from "../../platform/sys.ts";
import type { CmdExecutionContext } from "../../console/cmd_state.ts";

/** What the host commands call in host/, which imports this module. */
export interface HostCmdDeps {
  /**
   * host.c: the quit command's shutdown
   * @see WinQuake/host.c Host_Shutdown
   */
  hostShutdown(): void;
  /**
   * host.c: ends the local server, telling its clients
   * @see WinQuake/host.c Host_ShutdownServer
   */
  hostShutdownServer(crash: boolean): void;
}

export const hostCmdDeps: HostCmdDeps = {
  hostShutdown: () => sysError("Host_Shutdown: not registered"),
  hostShutdownServer: () => sysError("Host_ShutdownServer: not registered"),
};

/** Fills hostCmdDeps; the wiring calls it (src/wire/server.ts). */
export function hostCmdInstall(deps: HostCmdDeps): void {
  Object.assign(hostCmdDeps, deps);
}

/**
 * Asks whether to load the last save, and calls answer with the reply. False,
 * asking nothing, with no screen to ask on.
 */
export type AskLoadLastSave = (answer: (yes: boolean) => void) => boolean;

/** What load has read of a save before the server loads it. */
export interface SaveToLoad {
  readonly name: string;
  readonly mapname: string;
  readonly time: number;
  readonly spawnParms: Float32Array;
  /** the save's lines, and the index of the first light style */
  readonly lines: readonly string[];
  readonly lineIdx: number;
}

type ServerCmd = (ctx: CmdExecutionContext) => void;

/**
 * Web-only: the server's halves of the host commands that also have a page
 * half (docs/design/stage-4-separate-realms.md, PR 4b). The page half is the
 * registered command; it reaches the server only through this record, so the
 * two can move to their realms. A server half takes only what its page half
 * passes on (a client's command, or the console's where the page half says
 * so) and leaves the checks its page half has made: it isn't a command to
 * register as it is.
 */
export interface HostServerCmds {
  /** whether the server in this thread is running */
  active(): boolean;
  status: ServerCmd;
  name: ServerCmd;
  pause: ServerCmd;
  rate: ServerCmd;
  color: ServerCmd;
  ping: ServerCmd;
  /** consoleName is who the console kicks as */
  kick(ctx: CmdExecutionContext, consoleName: string): void;
  kill: ServerCmd;
  god: ServerCmd;
  notarget: ServerCmd;
  fly: ServerCmd;
  noclip: ServerCmd;
  setpos: ServerCmd;
  say(teamonly: boolean, ctx: CmdExecutionContext): void;
  tell: ServerCmd;
  /** `map` with no name on a dedicated server */
  mapName(): void;
  /** `map`'s spawn: false if the server didn't start */
  map(name: string): boolean;
  changelevel(demoPlayback: boolean, ask: AskLoadLastSave): void;
  restart(ctx: CmdExecutionContext, ask: AskLoadLastSave): void;
  /** whether `load` is an autoload of the server's */
  autoloading(): boolean;
  /** forgets the last save if it is this one */
  invalidateSave(name: string): void;
  /** `save` of the server in this thread */
  savegame: ServerCmd;
  /** `load`'s server half: false if the map didn't load */
  load(save: SaveToLoad): boolean;
  viewthing(
    step: boolean,
    value: number,
    numframes: readonly number[],
  ): { modelindex: number; frame: number } | null;
}

const missing = (): never => sysError("hostServerCmds: not registered");

export const hostServerCmds: HostServerCmds = {
  active: missing,
  status: missing,
  name: missing,
  pause: missing,
  rate: missing,
  color: missing,
  ping: missing,
  kick: missing,
  kill: missing,
  god: missing,
  notarget: missing,
  fly: missing,
  noclip: missing,
  setpos: missing,
  say: missing,
  tell: missing,
  mapName: missing,
  map: missing,
  changelevel: missing,
  restart: missing,
  autoloading: missing,
  invalidateSave: missing,
  savegame: missing,
  load: missing,
  viewthing: missing,
};

/** Fills hostServerCmds; the wiring calls it (src/wire/server.ts). */
export function hostServerCmdsInstall(cmds: HostServerCmds): void {
  Object.assign(hostServerCmds, cmds);
}
