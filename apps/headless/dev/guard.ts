// Origin: Icaro
/**
 * The one write check of the developer tools (apps/headless/dev/, tools/dev/). A
 * write goes ahead only while this process runs the server and every client
 * on it is the loopback one, so a hosted room with guests, a remote server and
 * a demo refuse. Every dev function that changes engine state calls
 * devCheckWrite first, and so does a session's eval.
 *
 * Nothing the game reaches may import this folder: no console command, cvar,
 * QuakeC builtin or protocol message leads here (tools/tests/dev_run_test.js walks
 * the import graph). Web-only.
 */

import { localServerLink } from "../../../src/host/local_server.ts";
import { netIsLocalServerSocket } from "../../../src/net/transports.ts";
import { agentServerWorker } from "../agent/server_link.ts";
import { sv, svs } from "../../../src/server/state.ts";

/** Why a write is refused now, or null when it may go ahead */
export function devWriteRefusal(): string | null {
  if (localServerLink() !== null) {
    // A linked Worker checks its own clients before it writes (remote.ts)
    return agentServerWorker() !== null ?
      null :
      "the server runs in a Worker no harness is linked to (open the page " +
      "with ?agent, or ?serverworker=0)";
  }
  if (sv.active !== true) return "this process runs no server (load a map)";

  const clients = svs.clients;

  for (let i = 0; i < clients.length; i++) {
    const client = clients[i];
    // loopback's end here, or in a Worker the owning page's port; a room's
    // joiners come through the relay's driver
    if (
      client.active === true &&
      netIsLocalServerSocket(client.netconnection) !== true
    ) {
      return "client " + i + " is not the loopback one";
    }
  }

  return null;
}

/** Throws when a write is refused; what names the write in the message */
export function devCheckWrite(what: string): void {
  const refusal = devWriteRefusal();
  if (refusal !== null) throw new Error(what + " refused: " + refusal);
}
