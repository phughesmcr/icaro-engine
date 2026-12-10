// Origin: Icaro
/**
 * The player at this machine, as the server and the host's save code see
 * them (docs/design/server-worker.md). In C a listen server reads the
 * client's key_dest, cl and cls directly, which only works while client and
 * server share a thread. Server code reads localClient() instead.
 *
 * The default view reads this thread's client (client_host_state, key_state).
 * A server in a Worker installs one that the page keeps current.
 *
 * @module
 */

import { client_host_state, SIGNONS } from "./client_host.ts";
import { STAT_MONSTERS, STAT_TOTALMONSTERS } from "../common/engine_defs.ts";
import { key_game } from "../../platform/ports/input_port.ts";
import { keyState } from "../keys/key_state.ts";

/** What the server reads of the local player's client. */
export interface LocalClient {
  /**
   * A client runs at this machine: false on a dedicated server, which has
   * no one to autosave for
   */
  readonly present: boolean;
  /**
   * key_dest is key_game: single player runs only then, not in the console
   * or a menu (svRunClients, Host_ServerFrame). True with no client.
   */
  readonly inGame: boolean;
  /** The client has every signon message (cls.signon === SIGNONS) */
  readonly signedOn: boolean;
  /** cl.intermission, 0 with no client */
  readonly intermission: number;
  /** cl.levelname, "" with no client */
  readonly levelName: string;
  /** cl.stats[STAT_MONSTERS], 0 with no client */
  readonly killedMonsters: number;
  /** cl.stats[STAT_TOTALMONSTERS], 0 with no client */
  readonly totalMonsters: number;
}

/** The client on this thread, read from client_host_state and key_state. */
const inThreadClient: LocalClient = {
  get present() {
    return client_host_state.host !== null;
  },
  get inGame() {
    return keyState.keyDest === key_game;
  },
  get signedOn() {
    const clhost = client_host_state.host;
    return clhost !== null && clhost.cls.signon === SIGNONS;
  },
  get intermission() {
    const clhost = client_host_state.host;
    return clhost !== null ? clhost.cl.intermission : 0;
  },
  get levelName() {
    const clhost = client_host_state.host;
    return clhost !== null ? clhost.cl.levelname : "";
  },
  get killedMonsters() {
    const clhost = client_host_state.host;
    return clhost !== null ? clhost.cl.stats[STAT_MONSTERS] : 0;
  },
  get totalMonsters() {
    const clhost = client_host_state.host;
    return clhost !== null ? clhost.cl.stats[STAT_TOTALMONSTERS] : 0;
  },
};

let localClientView: LocalClient = inThreadClient;

/** The local player's client (the one on this thread unless replaced). */
export function localClient(): LocalClient {
  return localClientView;
}

/**
 * Installs the view of a client that runs elsewhere (the page, for a server
 * in a Worker), or restores the in-thread one with null.
 */
export function setLocalClient(view: LocalClient | null): void {
  localClientView = view !== null ? view : inThreadClient;
}
