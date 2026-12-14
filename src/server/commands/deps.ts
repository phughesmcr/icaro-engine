// Origin: Icaro
// What the server's commands call that the server doesn't hold, and what their
// page halves pass them.

import { sysError } from "../../platform/sys.ts";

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

export interface ServerCmdDeps {
  /** the local player's client, wherever it runs */
  localClient(): {
    readonly present: boolean;
    readonly intermission: number;
    readonly levelName: string;
    readonly killedMonsters: number;
    readonly totalMonsters: number;
  };
  /**
   * noclip_anglehack: the view reads it, on the server's thread
   * @see WinQuake/host_cmd.c noclip_anglehack
   */
  setNoclipAnglehack(on: boolean): void;
}

const missing = (): never => sysError("ServerCmd: not registered");

export const serverCmdDeps: ServerCmdDeps = {
  localClient: missing,
  setNoclipAnglehack: missing,
};

/** Fills serverCmdDeps; the wiring calls it (src/wire/server.ts). */
export function serverCmdInstall(deps: ServerCmdDeps): void {
  Object.assign(serverCmdDeps, deps);
}
