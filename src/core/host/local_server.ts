// Origin: Icaro
/**
 * The server this tab runs, as the client, the menus and the page see it: a
 * single-player game or a room this browser hosts
 * (docs/design/server-worker.md). In C they read sv and svs, which only works
 * while the server runs on the client's own thread. Code that asks "is there
 * a local server, and what is it running" reads localServer(); code that acts
 * on the server itself, or needs it inside this Host_Frame (no lerp, the
 * shared model cache), still reads sv.
 *
 * The default view reads server_context's sv and svs, the server in this
 * thread. A Worker server installs its own with setLocalServer.
 *
 * @module
 */

import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import { server_context } from "./server_context.ts";

/** What the client and the page read of the local server. */
export interface LocalServer {
  /** A server runs in this tab (sv.active as the client and menus read it) */
  readonly active: boolean;
  /** The map it runs (sv.name), "" when none */
  readonly name: string;
  /** svs.maxclients */
  readonly maxClients: number;
  /** svs.maxclientslimit */
  readonly maxClientsLimit: number;
  /** svs.spawncount, which each SV_SpawnServer raises */
  readonly spawnCount: number;
  /** How many of its first maxClients client slots are active */
  readonly activeClients: number;
}

/** The server on this thread, read from server_context. */
const inThreadServer: LocalServer = {
  get active() {
    const sv = server_context.sv;
    return sv !== null && sv.active === true;
  },
  get name() {
    const sv = server_context.sv;
    return sv !== null ? sv.name : "";
  },
  get maxClients() {
    const svs = server_context.svs;
    return svs !== null ? svs.maxclients : 0;
  },
  get maxClientsLimit() {
    const svs = server_context.svs;
    return svs !== null ? svs.maxclientslimit : 0;
  },
  get spawnCount() {
    const svs = server_context.svs;
    return svs !== null ? svs.spawncount : 0;
  },
  get activeClients() {
    const svs = server_context.svs;
    if (svs === null) return 0;
    const clients = svs.clients;
    const max = Math.min(svs.maxclients, clients.length);
    let count = 0;
    for (let i = 0; i < max; i++) {
      if (clients[i].active === true) count++;
    }
    return count;
  },
};

let localServerView: LocalServer = inThreadServer;

/** The local server's view (the server on this thread unless replaced). */
export function localServer(): LocalServer {
  return localServerView;
}

/**
 * Installs the view of a server that runs elsewhere (a Worker), or restores
 * the in-thread one with null.
 */
export function setLocalServer(view: LocalServer | null): void {
  localServerView = view !== null ? view : inThreadServer;
}

// The browser input modules read whichever view is installed
INPUT_RegisterPort({
  server: {
    get active() {
      return localServerView.active;
    },
    get maxClients() {
      return localServerView.maxClients;
    },
  },
});
