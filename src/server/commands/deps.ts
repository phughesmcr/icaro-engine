// Origin: Icaro
// What the server's commands call that the server doesn't hold.

import { sysError } from "../../platform/sys.ts";

export interface ServerCmdDeps {
  /**
   * noclip_anglehack: the view reads it, on the server's thread
   * @see WinQuake/host_cmd.c noclip_anglehack
   */
  setNoclipAnglehack(on: boolean): void;
}

const missing = (): never => sysError("ServerCmd: not registered");

export const serverCmdDeps: ServerCmdDeps = {
  setNoclipAnglehack: missing,
};

/** Fills serverCmdDeps; the wiring calls it (src/wire/server.ts). */
export function serverCmdInstall(deps: ServerCmdDeps): void {
  Object.assign(serverCmdDeps, deps);
}
