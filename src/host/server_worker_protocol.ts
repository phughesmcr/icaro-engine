// Origin: Icaro
/**
 * The messages between a page and its server Worker. `init`
 * goes to the Worker itself and carries the MessageChannel port; everything
 * after it goes over that port, in order with the game's own messages
 * (message_port.ts), so a `spawn` reply is read before the game it started.
 * Types, constants and one key test: the page's side (server_worker_link.ts)
 * and the Worker (server_worker.ts) both import this, and nothing else of
 * each other.
 *
 * @module
 */

import { USER_FILE_PREFIX } from "../console/console_state.ts";
import { cvarIsProgramKey } from "../console/cvar.ts";
import { saveKeyParts } from "../platform/save_names.ts";
import type { RTCRelayMessage } from "../platform/browser/net/rtc_relay.ts";

/**
 * The settings the server writes that the page keeps: save slots, the
 * files QuakeC writes under data/ (files.ts), and the cvars its program
 * registered as saved (cvarCreateProgram). Sent with `init`, and each
 * write comes back as `storage`.
 */
export function swIsServerKey(key: string): boolean {
  return saveKeyParts(key) !== null || cvarIsProgramKey(key) ||
    (key.startsWith(USER_FILE_PREFIX) && key.includes("data/"));
}

/** One step of the Worker's mounts, in the page's mount order. */
export type SWMount =
  /** comAddEnginePak */
  | { readonly kind: "engine"; readonly url: string }
  /** comAddPakSequence */
  | { readonly kind: "sequence"; readonly url: string }
  /** comFetchPak and comAddPack: one pak alone */
  | { readonly kind: "pak"; readonly url: string }
  /** comAddGameDirectory */
  | { readonly kind: "gamedir"; readonly path: string };

/** The page's first message, to the Worker itself. */
export interface SWInit {
  readonly t: "init";
  /** The Worker's end of the MessageChannel */
  readonly port: MessagePort;
  /** The page's URL, which relative pak URLs resolve against */
  readonly baseURL: string;
  /** comArgv */
  readonly argv: readonly string[];
  /** The game module the page chose (registry.ts) */
  readonly game: string;
  readonly mounts: readonly SWMount[];
  /** The page's paks by URL (comFetchedPaks), not to be fetched again */
  readonly paks: ReadonlyMap<string, ArrayBuffer>;
  /** comSetUserPaks's map, before the mounts */
  readonly userPaks: ReadonlyMap<string, Blob>;
  /** comSetUserFiles's map */
  readonly userFiles: ReadonlyMap<string, Blob>;
  /** comSetLooseFileBasePaths */
  readonly looseDirs: readonly string[];
  /** saveSetContent's base directory: the Worker's saves are over it too */
  readonly basedir: string;
  /** The page's save slots, every game directory's (saveKey) */
  readonly saves: readonly (readonly [string, string])[];
}

/** The page's view of the local player, with each tick (local_player.ts). */
export interface SWClientState {
  readonly inGame: boolean;
  readonly signedOn: boolean;
  readonly intermission: number;
  readonly levelName: string;
  readonly killedMonsters: number;
  readonly totalMonsters: number;
}

/** Page to Worker, over the port. */
export type SWPageMessage =
  /** A "boxes" buffer, for the next */
  | { readonly t: "boxesback"; readonly buffer: ArrayBuffer }
  /** Every cvar the page has, after its hostInit */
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
    /** lockstep: a spawn still fetching its map runs in this tick */
    readonly step: boolean;
    readonly client: SWClientState;
  }
  /** A probe (server_probes.ts): answered by `probed` */
  | {
    readonly t: "probe";
    readonly id: number;
    readonly name: string;
    readonly args: unknown;
  }
  /** Server command text */
  | { readonly t: "cmd"; readonly text: string }
  /** Answered by `ran` after the next frame */
  | { readonly t: "ran"; readonly id: number }
  /** map or load: answered by `spawned` */
  | {
    readonly t: "spawn";
    readonly id: number;
    readonly text: string;
    readonly mapfile: string;
    readonly save: { readonly key: string; readonly value: string } | null;
  }
  /** hostShutdownServer */
  | { readonly t: "shutdown"; readonly id: number; readonly crash: boolean }
  /** hostAutoSaveServer: answered by `autosaved` */
  | { readonly t: "autosave"; readonly id: number }
  /**
   * The page's storage is full and the save slot name wasn't stored: it holds
   * kept, what it held before (null for nothing)
   */
  | {
    readonly t: "unsaved";
    readonly name: string;
    readonly kept: string | null;
  }
  /** The page refused the save slot name: it isn't the one `sv_autoload` picks */
  | { readonly t: "invalidsave"; readonly name: string }
  /** The page removed the save slots names to make room for the slot by */
  | {
    readonly t: "pruned";
    readonly names: readonly string[];
    readonly by: string;
  }
  /** The answer to the Worker's `fetch`: whether the page has the file */
  | { readonly t: "fetched"; readonly id: number; readonly ok: boolean }
  /** The answer to the Worker's `askload`: the player's, or yes with no screen */
  | { readonly t: "askloaded"; readonly id: number; readonly yes: boolean }
  /**
   * svc_print to the room's joiners, not the host's own player
   * (host_hidden.ts hostHiddenTellJoiners)
   */
  | { readonly t: "tell"; readonly text: string }
  /**
   * svViewthingFrame on the server: step or set the viewthing's frame.
   * numframes is by model index, from the models the page has
   */
  | {
    readonly t: "viewthing";
    readonly id: number;
    readonly step: boolean;
    readonly value: number;
    readonly numframes: readonly number[];
  }
  /** A joiner's WebRTC channels, which the page holds (rtc_relay.ts) */
  | RTCRelayMessage;

/** The local server as the page reads it (local_server.ts's LocalServer). */
export interface SWStatus {
  readonly active: boolean;
  readonly name: string;
  readonly maxClients: number;
  readonly spawnCount: number;
  readonly activeClients: number;
  /** C's noclip_anglehack, which the page's view and input read */
  readonly noclipAnglehack: boolean;
}

/** The server's viewthing entity after a `view*` command */
export interface SWViewthing {
  readonly modelindex: number;
  readonly frame: number;
}

/** Worker to page, over the port. */
export type SWWorkerMessage =
  /** r_showbboxes' server view (debugBoxesPack), after a frame */
  | { readonly t: "boxes"; readonly buffer: ArrayBuffer }
  | { readonly t: "ready" }
  /** The Worker couldn't start */
  | { readonly t: "failed"; readonly message: string }
  /** Console text, formatted */
  | { readonly t: "print"; readonly text: string }
  /**
   * A `localcmd` line that names nothing in the Worker, for the page's
   * console. `id` is the page's request the game came from, as `status` has
   */
  | { readonly t: "command"; readonly id: number; readonly text: string }
  /**
   * A cvar the server or QuakeC changed. `def` is the registered value of a
   * cvar a program made as saved (cvarCreateProgram): the page makes it too,
   * so its console reaches it and `reset` finds the default
   */
  | {
    readonly t: "cvar";
    readonly name: string;
    readonly value: string;
    readonly def?: string;
  }
  /**
   * The server after the page's request `id` (spawn and shutdown count), so
   * a status sent before a later request is told apart
   */
  | { readonly t: "status"; readonly id: number; readonly status: SWStatus }
  /** The answer to `probe`: its result, or why it failed */
  | {
    readonly t: "probed";
    readonly id: number;
    readonly result?: unknown;
    readonly error?: string;
  }
  /** A frame has run since `ran` asked; its prints are ahead of this */
  | { readonly t: "ran"; readonly id: number }
  /** A tick has run; the next may come */
  | { readonly t: "tock" }
  /**
   * The map `name` is about to load, which keeps the Worker from answering.
   * Ahead of its serverinfo, so the page knows the server's world (external
   * `.vis`) when it loads it
   */
  | { readonly t: "loading"; readonly name: string }
  /** The answer to `viewthing`; thing is null with none on the map */
  | {
    readonly t: "viewthing";
    readonly id: number;
    readonly thing: SWViewthing | null;
  }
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
   * A map a changelevel fetches (hostSetChangelevelFetch), which the page's
   * client needs as well: answered by `fetched`
   */
  | { readonly t: "fetch"; readonly id: number; readonly file: string }
  /**
   * sv_autoload 1's prompt (host/ask_load.ts), on the page's screen: answered
   * by `askloaded`
   */
  | { readonly t: "askload"; readonly id: number }
  /** What the server sends a joiner, and its closes (rtc_relay.ts) */
  | RTCRelayMessage;
