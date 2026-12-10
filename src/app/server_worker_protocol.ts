// Origin: Icaro
/**
 * The messages between a page and its server Worker
 * (docs/design/server-worker.md, What crosses besides game messages). `init`
 * goes to the Worker itself and carries the MessageChannel port; everything
 * after it goes over that port, in order with the game's own messages
 * (net_msgport.ts), so a `spawn` reply is read before the game it started.
 * Types, constants and one key test: the page's side (server_worker_link.ts)
 * and the Worker (server_worker.ts) both import this, and nothing else of
 * each other.
 *
 * @module
 */

import { USER_FILE_PREFIX } from "../core/console/console_host.ts";
import { SAVE_STORAGE_PREFIX } from "../core/host/host_cmd.ts";
import type { RTCRelayMessage } from "../platform/browser/net/net_rtcrelay.ts";

/** How long the page waits for `ready` before it runs the server itself. */
export const SW_READY_TIMEOUT_MS = 10000;

/**
 * The settings the server writes that the page keeps: save slots, and the
 * files QuakeC writes under data/ (pr_files.ts). Sent with `init`, and each
 * write comes back as `storage`.
 */
export function SW_IsServerKey(key: string): boolean {
  return key.startsWith(SAVE_STORAGE_PREFIX) ||
    (key.startsWith(USER_FILE_PREFIX) && key.includes("data/"));
}

/** One step of the Worker's mounts, in the page's mount order. */
export type SW_Mount =
  /** COM_AddEnginePak */
  | { readonly kind: "engine"; readonly url: string }
  /** COM_AddPakSequence */
  | { readonly kind: "sequence"; readonly url: string }
  /** COM_FetchPak and COM_AddPack: one pak alone */
  | { readonly kind: "pak"; readonly url: string }
  /** COM_OpenBlobPak and COM_AddPack: a pak the page holds */
  | { readonly kind: "blob"; readonly blob: Blob; readonly name: string }
  /** COM_AddGameDirectory */
  | { readonly kind: "gamedir"; readonly path: string };

/** The page's first message, to the Worker itself. */
export interface SW_Init {
  readonly t: "init";
  /** The Worker's end of the MessageChannel */
  readonly port: MessagePort;
  /** The page's URL, which relative pak URLs resolve against */
  readonly baseURL: string;
  /** com_argv */
  readonly argv: readonly string[];
  /** The game module the page chose (games.ts) */
  readonly game: string;
  readonly mounts: readonly SW_Mount[];
  /** COM_SetUserPaks's map, before the mounts */
  readonly userPaks: ReadonlyMap<string, Blob>;
  /** COM_SetUserFiles's map */
  readonly userFiles: ReadonlyMap<string, Blob>;
  /** COM_SetLooseFileBasePaths */
  readonly looseDirs: readonly string[];
  /** The page's save slots (SAVE_STORAGE_PREFIX keys) */
  readonly saves: readonly (readonly [string, string])[];
}

/** The page's view of the local player, with each tick (local_client.ts). */
export interface SW_ClientState {
  readonly inGame: boolean;
  readonly signedOn: boolean;
  readonly intermission: number;
  readonly levelName: string;
  readonly killedMonsters: number;
  readonly totalMonsters: number;
}

/** Page to Worker, over the port. */
export type SW_PageMessage =
  /** Every cvar the page has, after its Host_Init */
  | {
    readonly t: "cvars";
    readonly list: readonly (readonly [string, string])[];
  }
  /** A cvar the page changed */
  | { readonly t: "cvar"; readonly name: string; readonly value: string }
  /** Run one server frame of frametime seconds */
  | {
    readonly t: "tick";
    readonly frametime: number;
    readonly client: SW_ClientState;
  }
  /** Server command text */
  | { readonly t: "cmd"; readonly text: string }
  /** map or load: answered by `spawned` */
  | {
    readonly t: "spawn";
    readonly id: number;
    readonly text: string;
    readonly mapfile: string;
    readonly save: { readonly key: string; readonly value: string } | null;
  }
  /** Host_ShutdownServer */
  | { readonly t: "shutdown"; readonly id: number; readonly crash: boolean }
  /** Host_AutoSaveServer: answered by `autosaved` */
  | { readonly t: "autosave"; readonly id: number }
  /** The answer to the Worker's `fetch`: whether the page has the file */
  | { readonly t: "fetched"; readonly id: number; readonly ok: boolean }
  /**
   * svc_print to the room's joiners, not the host's own player
   * (host_hidden.ts HostHidden_TellJoiners)
   */
  | { readonly t: "tell"; readonly text: string }
  /** A joiner's WebRTC channels, which the page holds (net_rtcrelay.ts) */
  | RTCRelayMessage;

/** The local server as the page reads it (local_server.ts's LocalServer). */
export interface SW_Status {
  readonly active: boolean;
  readonly name: string;
  readonly maxClients: number;
  readonly maxClientsLimit: number;
  readonly spawnCount: number;
  readonly activeClients: number;
}

/** Worker to page, over the port. */
export type SW_WorkerMessage =
  | { readonly t: "ready" }
  /** The Worker couldn't start: the page runs the server itself */
  | { readonly t: "failed"; readonly message: string }
  /** Console text, formatted */
  | { readonly t: "print"; readonly text: string }
  /** A cvar the server or QuakeC changed */
  | { readonly t: "cvar"; readonly name: string; readonly value: string }
  /**
   * The server after the page's request `id` (spawn and shutdown count), so
   * a status sent before a later request is told apart
   */
  | { readonly t: "status"; readonly id: number; readonly status: SW_Status }
  /** A tick has run; the next may come */
  | { readonly t: "tock" }
  /** A map is about to load, which keeps the Worker from answering */
  | { readonly t: "loading" }
  | { readonly t: "spawned"; readonly id: number; readonly ok: boolean }
  /** A save slot the server wrote (value) or removed (null) */
  | {
    readonly t: "storage";
    readonly key: string;
    readonly value: string | null;
  }
  | {
    readonly t: "autosaved";
    readonly id: number;
    readonly map: string | null;
  }
  /**
   * A map a changelevel fetches (Host_SetChangelevelFetch), which the page's
   * client needs as well: answered by `fetched`
   */
  | { readonly t: "fetch"; readonly id: number; readonly file: string }
  /** What the server sends a joiner, and its closes (net_rtcrelay.ts) */
  | RTCRelayMessage;
