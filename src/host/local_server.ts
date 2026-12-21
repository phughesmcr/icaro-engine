// Origin: Icaro
/**
 * The server this tab runs, as the client, the menus and the page see it: a
 * single-player game or a room this browser hosts.
 * In C they read sv and svs, which only works
 * while the server runs on the client's own thread. Code that asks "is there
 * a local server, and what is it running" reads localServer(); code that acts
 * on the server itself, or needs it inside this hostFrame (no lerp, the
 * shared model cache), still reads sv.
 *
 * The default view reads localServerDeps' sv and svs, the server in this
 * thread. A Worker server installs its own with setLocalServer.
 *
 * @module
 */

import { cmdArgc, cmdArgv } from "../console/cmd.ts";

/** What the client and the page read of the local server. */
export interface LocalServer {
  /** A server runs in this tab (sv.active as the client and menus read it) */
  readonly active: boolean;
  /** The map it runs (sv.name), "" when none */
  readonly name: string;
  /** svs.maxclients */
  readonly maxClients: number;
  /**
   * svs.spawncount, which each svSpawnServer raises; from a Worker, without
   * the games dropped while they started (localServerDropSpawn)
   */
  readonly spawnCount: number;
  /** How many of its first maxClients client slots are active */
  readonly activeClients: number;
}

/**
 * The server on this thread, or null members without one: what the view reads
 * of server/state.ts's Server and ServerStatic
 */
export interface LocalServerDeps {
  sv: { readonly active: boolean; readonly name: string } | null;
  svs: {
    readonly maxclients: number;
    readonly spawncount: number;
    readonly clients: readonly { readonly active: boolean }[];
  } | null;
}

export const localServerDeps: LocalServerDeps = { sv: null, svs: null };

/** Fills localServerDeps; the wiring calls it (src/wire/server.ts). */
export function localServerInstall(deps: LocalServerDeps): void {
  Object.assign(localServerDeps, deps);
}

/**
 * The server on this thread, read from localServerDeps. A page has none: with
 * no Worker either, it reads as an idle single-player host.
 */
const inThreadServer: LocalServer = {
  get active() {
    const sv = localServerDeps.sv;
    return sv !== null && sv.active === true;
  },
  get name() {
    const sv = localServerDeps.sv;
    return sv !== null ? sv.name : "";
  },
  get maxClients() {
    const svs = localServerDeps.svs;
    return svs !== null ? svs.maxclients : 1;
  },
  get spawnCount() {
    const svs = localServerDeps.svs;
    return svs !== null ? svs.spawncount : 0;
  },
  get activeClients() {
    const svs = localServerDeps.svs;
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
 * The page's way to a server that runs in a Worker:
 * the server half of the commands the page
 * can't run itself, since its sv is never active. Null on a host whose server
 * runs in its own thread.
 */
export interface LocalServerLink {
  /** Runs a server command's text there, as typed (`changelevel e1m2`). */
  command(text: string): void;
  /**
   * Resolves once a frame has run there since it got what was posted before
   * this, with that frame's prints on the console, or once the Worker stops.
   */
  ran(): Promise<void>;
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
  /** Whether a spawn's done hasn't been called yet: a local game is starting. */
  readonly spawning: boolean;
  /** hostShutdownServer there. A pending spawn is dropped: done(false). */
  shutdown(crash: boolean): void;
  /**
   * hostAutoSave's server half there. done(map) with the map whose game the
   * autosave slot now holds, or done(null) when the server refused or stopped.
   */
  autosave(done: (map: string | null) => void): void;
  /**
   * The page refused the save slot name (it won't decode, has the wrong
   * version or a bad map name): the server forgets it as its last save, so
   * `sv_autoload` doesn't pick it.
   */
  invalidateSave(name: string): void;
  /**
   * The slot of the newest save of the game it runs, written or loaded by this
   * page, or null with none. It outlives a level change.
   */
  readonly lastSave: string | null;
  /**
   * svViewthingFrame there: done(thing) with the viewthing's model and
   * frame, or done(null) with none on the map or if the server stops before it
   * answers. Not called when it had already stopped.
   */
  viewthing(
    step: boolean,
    value: number,
    numframes: readonly number[],
    done: (thing: { modelindex: number; frame: number } | null) => void,
  ): void;
}

let localServerLinkValue: LocalServerLink | null = null;

/** The link to a server in a Worker, or null when it runs in this thread. */
export function localServerLink(): LocalServerLink | null {
  return localServerLinkValue;
}

/**
 * Set while the page fetches the map of a local game (hostFetchMap): what
 * dropping that game runs.
 */
export const localServerFetch: { dropped: (() => void) | null } = {
  dropped: null,
};

/**
 * The player leaves for a room, the menu or another game: a game whose map is
 * still being fetched, or that a Worker is still spawning, would pull them
 * back, so it is dropped.
 */
export function localServerDropSpawn(): void {
  const dropped = localServerFetch.dropped;
  localServerFetch.dropped = null;
  if (dropped !== null) dropped();
  const link = localServerLinkValue;
  if (link !== null && link.spawning === true) link.shutdown(false);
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
 * The command being run (cmdArgv), each argument quoted, as text the
 * server's command buffer reads back the same.
 */
export function localServerCommandText(): string {
  let text = "";
  const argc = cmdArgc();
  for (let i = 0; i < argc; i++) {
    if (i > 0) text += " ";
    text += '"' + cmdArgv(i) + '"';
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
 * The server-local commands (localServerCommand) run with no local server
 * since the agent API cleared it: they print nothing there, and it says so.
 */
export const localServerOnlyRan = new Set<string>();

/**
 * A server command that, on a page whose server runs in a Worker, runs there
 * instead (localServerForward).
 */
export function localServerCommand(fn: () => void): () => void {
  return () => {
    if (localServerView.active === false) localServerOnlyRan.add(cmdArgv(0));
    if (localServerForward() === false) fn();
  };
}

/** Whichever view is installed, for the browser input modules. */
export const localServerInput = {
  get active() {
    return localServerView.active;
  },
  get maxClients() {
    return localServerView.maxClients;
  },
};
