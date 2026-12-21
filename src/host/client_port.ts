// Origin: Icaro
// The host's port to the engine client:
// what host.c, host_cmd.c and cmd.c call or read of the client. In C they reach
// cl_main.c, cl_demo.c and client.h's cls and cl directly, and a dedicated
// server has a cls whose state is ca_dedicated. Here the browser and headless
// entry points make the port (clHostRegister, src/wire/client_setup.ts) and pass it
// to hostInit; the dedicated server (apps/room-server/game_server.ts) calls neither
// hostInit nor clHostRegister, so none is installed and it loads no client
// module. No ClientHost means a dedicated server.
//
// This module imports only types and the leaf platform/key_codes.ts, so the host, cmd.ts and the client can all
// import it without joining a cycle or changing which modules load.

import { ca_connected } from "../platform/key_codes.ts";
import type { SizeBuf } from "../net/sizebuf.ts";
import type { NetSocket } from "../net/socket.ts";
import type { Model } from "../sim/model/types.ts";

// client.h cactive_t, the connection state (client.ts re-exports them)
export const ca_dedicated = 0; // a dedicated server with no ability to start a client
export const ca_disconnected = 1; // full screen console with no connection
export { ca_connected };

/** client.h: signon messages to receive before connected */
export const SIGNONS = 4;
/** client.h: demos in the startdemos loop */
export const MAX_DEMOS = 8;

/**
 * The fields of client.h's client_static_t (cls) the host reads and writes.
 * @see WinQuake/client.h client_static_t
 */
export interface ClientStatic {
  /** the connection to the server, or null */
  readonly netcon: NetSocket | null;
  state: number;
  /** 0 to SIGNONS */
  signon: number;
  /** -1 means don't play demos */
  demonum: number;
  demos: string[];
  demoplayback: boolean;
  demopaused: boolean;
  timedemo: boolean;
  /** the map command that started the game (hostMapF) */
  mapstring: string;
  /** to restart a level */
  spawnparms: string;
  /** writing buffer to send to server (cmdForwardToServer) */
  readonly message: SizeBuf;
}

/**
 * The fields of client.h's client_state_t (cl) the host reads and writes.
 * @see WinQuake/client.h client_state_t
 */
export interface ClientState {
  readonly worldmodel: Model | null;
  readonly levelname: string;
  /** Quakespasm-Spiked's copy of the server's serverinfo (hostServerinfoF) */
  readonly serverinfo: string;
  readonly stats: Int32Array;
  intermission: number;
  /** a qboolean: svc_setpause stores the byte it reads (parse/svc.ts) */
  paused: boolean | number;
  /** host_cmd.c's viewthing commands swap a model in */
  readonly modelPrecache: (Model | null)[];
}

/** The page's autosave rules (autosave.ts), which host/commands/ calls. */
export interface ClientAutosave {
  autosaveConsume(): void;
  autosaveOfferDecision(info: {
    search: string;
    now: number;
    metaText: string | null;
    saveExists: boolean;
    connected: boolean;
    dedicated: boolean;
    modalActive: boolean;
    ready: boolean;
  }): "wait" | "skip" | "offer";
  autosaveReadMeta(): string | null;
  autosaveReadSlot(now: number): string;
  autosaveWriteMeta(time: number, mapname: string, slot: string): void;
}

/** What hostInit hands the client's initClient step. */
interface ClientInitParms {
  /** @see WinQuake/host.c host_basepal */
  readonly hostBasepal: Uint8Array | null;
  /** @see WinQuake/host.c host_colormap */
  readonly hostColormap: Uint8Array | null;
  getHostTime(): number;
  getRealtime(): number;
  getHostFrametime(): number;
  /** host.c's developer cvar */
  readonly developer: { value: number };
}

/** The engine client, as the host, its commands and cmd.c reach it. */
export interface ClientHost {
  /** client.h cls */
  readonly cls: ClientStatic;
  /** client.h cl */
  readonly cl: ClientState;
  /** cl_main.c's _cl_name cvar (Host_Name_f, Host_Kick_f) */
  readonly cl_name: { readonly string: string };
  /** The _cl_rate cvar (hostRateF) */
  cl_rate: { value: number };
  /** Quakespasm-Spiked cl_main.c's topcolor and bottomcolor (Host_Color_f) */
  readonly cl_topcolor: { readonly string: string };
  readonly cl_bottomcolor: { readonly string: string };
  /** Sends topcolor and bottomcolor to the server before the next packet */
  readonly sendColors: () => void;
  /** The page's autosave, or null for a host with none */
  readonly autosave: ClientAutosave | null;

  // host.c
  /** hostClearMemory: dFlushCaches */
  clearMemory(): void;
  /** hostInit: vInit and chaseInit, before comInit */
  initPreLocal(): void;
  /** hostInit: wLoadWadFile ("gfx.wad") */
  loadWad(): void;
  /**
   * hostInit: vidInit, drawInit, scrInit, rInit, sInit, cdAudioInit,
   * sbarInit, clInit and inInit
   */
  initClient(parms: ClientInitParms): Promise<void>;
  /** hostFrame: inCommands (and touch) */
  beforeFrame(): void;
  /** clSendCmd */
  sendCmd(): void;
  /**
   * Between ticks with renderer/network isolation: clAccumulateCmd; true if
   * the view turned
   */
  accumulateCmd(): boolean;
  /** clReadFromServer */
  readFromServer(): void;
  /** Web-only: whether a WebXR session sets the frame rate */
  isXRActive(): boolean;
  /** scrUpdateScreen (and the renderer's frame start) */
  renderFrame(maxfps: number, now: number): void;
  /** sUpdate, clDecayLights and cdAudioUpdate */
  updateAudio(): void;
  /** scrEndLoadingPlaque (hostError) */
  endLoadingPlaque(): void;
  /**
   * Web-only: a browser-hosted room's server shut down, or with spawnDropped
   * the player left before it had spawned
   */
  onServerShutdown(spawnDropped?: boolean): void;
  /** hostShutdown: cdAudioShutdown, sShutdown, inShutdown, vidShutdown */
  shutdownClient(): void;

  // cl_main.c and cl_demo.c, for host.c and host_cmd.c
  clDisconnect(): void;
  /**
   * Async here (the transport's handshake): true once connected, false if it
   * failed or was given up
   */
  clEstablishConnection(host: string): Promise<boolean>;
  /** Web-only: joins the last remote server again (the typed reconnect) */
  clReconnect(): void;
  /** Web-only: ends the automatic reconnect, as a local game is starting */
  clCancelReconnect(): void;
  clNextDemo(): void;
  clStopPlayback(): void;
  /** Starts the signon again (the server's reconnect) */
  clClearSignons(): void;
}

interface ClientHostState {
  /** The engine client, or null on a dedicated server (and before hostInit) */
  host: ClientHost | null;
}

/** The installed client. hostInit writes it. */
export const clientHostState: ClientHostState = { host: null };
