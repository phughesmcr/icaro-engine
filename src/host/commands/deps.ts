// Origin: WinQuake/host.c
// What the host commands call that imports them.

import { sysError } from "../../platform/sys.ts";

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
