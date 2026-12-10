// Origin: Icaro
/**
 * The one write check of the developer tools (src/app/dev/, tools/dev/). A
 * write goes ahead only while this process runs the server and every client
 * on it is the loopback one, so a hosted room with guests, a remote server and
 * a demo refuse. Every dev function that changes engine state calls
 * Dev_CheckWrite first, and so does a session's eval.
 *
 * Nothing the game reaches may import this folder: no console command, cvar,
 * QuakeC builtin or protocol message leads here (tools/tests/dev_run_test.js walks
 * the import graph). Web-only.
 */

import { localServerLink } from "../../core/host/local_server.ts";
import { Loop_IsServerSocket } from "../../core/net/net_loop.ts";
import { sv, svs } from "../../core/server/server.ts";

/** Why a write is refused now, or null when it may go ahead */
export function Dev_WriteRefusal(): string | null {
  if (localServerLink() !== null) {
    return "the server runs in a Worker (open the page with ?serverworker=0)";
  }
  if (sv.active !== true) return "this process runs no server (load a map)";

  const clients = svs.clients;

  for (let i = 0; i < clients.length; i++) {
    const client = clients[i];
    if (
      client.active === true &&
      Loop_IsServerSocket(client.netconnection) !== true
    ) {
      return "client " + i + " is not the loopback one";
    }
  }

  return null;
}

/** Throws when a write is refused; what names the write in the message */
export function Dev_CheckWrite(what: string): void {
  const refusal = Dev_WriteRefusal();
  if (refusal !== null) throw new Error(what + " refused: " + refusal);
}
