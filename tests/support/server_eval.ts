// Runs a test's function in the server's Worker, through the eval probe of its
// dev entry (apps/headless/dev/server_worker_entry.ts). This module loads
// nothing, so it changes no test's module order.

import type { ServerWorker } from "../../src/host/server_worker_link.ts";

/** The modules a test's function loads in the Worker */
interface ServerModules {
  "src/fs/game_files.ts": typeof import("../../src/fs/game_files.ts");
  "src/net/msg_write.ts": typeof import("../../src/net/msg_write.ts");
  "src/server/serverinfo.ts": typeof import("../../src/server/serverinfo.ts");
  "src/server/state.ts": typeof import("../../src/server/state.ts");
  "src/vm/progs_strings.ts": typeof import("../../src/vm/progs_strings.ts");
}

export type LoadModule = <P extends keyof ServerModules>(
  path: P,
) => Promise<ServerModules[P]>;

/**
 * Runs fn(load, ...args) in `worker`. Only fn's text and its arguments are sent:
 * it sees nothing of the test's own.
 */
export const evalOnServer = <A extends unknown[], R>(
  worker: ServerWorker,
  fn: (load: LoadModule, ...args: A) => Promise<R>,
  ...args: A
) => worker.probe("eval", [fn.toString(), ...args]) as Promise<R>;
