// Origin: Icaro
/**
 * A dev call with the server in a Worker: the functions that read or write the
 * server's state run there, through the dev entry's "dev" probe
 * (server_worker_entry.ts); the others on the page.
 */

import { agentServerWorker } from "../agent/server_link.ts";
import { devClientEntity, type DevEdict } from "./edicts.ts";

/** The modules whose every function is the server's */
const SERVER_MODULES: readonly string[] = ["edicts", "guard"];
/** view.ts's writes, which the page makes: the server's clients decide */
const VIEW_WRITES: readonly string[] = ["set", "freeze", "draw"];

/**
 * Calls module.fn where it has to run, or answers null for a call that stays
 * with the caller.
 */
export async function devRemote(
  module: string,
  fn: string,
  args: unknown[],
): Promise<{ value: unknown } | null> {
  const worker = agentServerWorker();
  if (worker === null) return null;
  if (module === "view" && VIEW_WRITES.includes(fn)) {
    await worker.probe("dev", ["guard", "devCheckWrite", ["view " + fn]]);
  }
  if (SERVER_MODULES.includes(module) !== true) return null;
  const value = await worker.probe("dev", [module, fn, args]);
  // what the client draws there is the page's to say
  if (module === "edicts" && fn === "get") {
    const edict = value as DevEdict;
    edict.client = devClientEntity(edict.num);
  }
  return { value };
}
