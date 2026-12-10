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
import { Cmd_Argc, Cmd_Argv } from "../console/cmd.ts";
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

/**
 * The page's way to a server that runs in a Worker
 * (docs/design/server-worker.md): the server half of the commands the page
 * can't run itself, since its sv is never active. Null on a host whose server
 * runs in its own thread.
 */
export interface LocalServerLink {
  /**
   * Whether a game for more than one player may start there. False until
   * rooms run in the Worker, so `maxplayers` above 1 is refused.
   */
  readonly rooms: boolean;
  /** Runs a server command's text there, as typed (`changelevel e1m2`). */
  command(text: string): void;
  /**
   * Runs `map` or `load` there once mapfile (the BSP it needs, which the
   * page has fetched) is there too. save, when set, is the save `load`
   * reads, so it is the one the page has. done(true) once the server has
   * spawned, done(false) if it didn't.
   */
  spawn(
    text: string,
    mapfile: string,
    save: { readonly key: string; readonly value: string } | null,
    done: (spawned: boolean) => void,
  ): void;
  /** Host_ShutdownServer there. */
  shutdown(crash: boolean): void;
  /**
   * Host_AutoSave's server half there. done(map) with the map whose game the
   * autosave slot now holds, or done(null) when the server refused.
   */
  autosave(done: (map: string | null) => void): void;
}

let localServerLinkValue: LocalServerLink | null = null;

/** The link to a server in a Worker, or null when it runs in this thread. */
export function localServerLink(): LocalServerLink | null {
  return localServerLinkValue;
}

/**
 * Installs the link to a server in a Worker with its view, or with nulls
 * restores the server in this thread.
 */
export function setLocalServerLink(
  view: LocalServer | null,
  link: LocalServerLink | null,
): void {
  setLocalServer(view);
  localServerLinkValue = link;
}

/**
 * The command being run (Cmd_Argv), each argument quoted, as text the
 * server's command buffer reads back the same.
 */
export function localServerCommandText(): string {
  let text = "";
  const argc = Cmd_Argc();
  for (let i = 0; i < argc; i++) {
    if (i > 0) text += " ";
    text += '"' + Cmd_Argv(i) + '"';
  }
  return text;
}

/**
 * Sends the command being run to the server in a Worker. False, sending
 * nothing, when the server runs in this thread.
 */
export function localServerForward(): boolean {
  const link = localServerLinkValue;
  if (link === null) return false;
  link.command(localServerCommandText());
  return true;
}

/**
 * A server command that, on a page whose server runs in a Worker, runs there
 * instead (localServerForward).
 */
export function localServerCommand(fn: () => void): () => void {
  return () => {
    if (localServerForward() === false) fn();
  };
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
