// Origin: Icaro
// The host's port to the engine client (docs/design/engine-interfaces.md
// 2.7, as phase 4 decided it in docs/archive/architecture-phases-2026-12.md):
// what host.c, host_cmd.c and cmd.c call or read of the client. In C they reach
// cl_main.c, cl_demo.c and client.h's cls and cl directly, and a dedicated
// server has a cls whose state is ca_dedicated. Here the browser and headless
// entry points make the port (clHostRegister, client/cl_host.ts) and pass it
// to Host_Init; the dedicated server (server/game_server.ts) calls neither
// Host_Init nor clHostRegister, so none is installed and it loads no client
// module. No ClientHost means a dedicated server.
//
// This module imports only types, so the host, cmd.ts and the client can all
// import it without joining a cycle or changing which modules load.

import type { SizeBuf } from "../common/sizebuf.ts";
import type { qsocket_t } from "../net/net.ts";
import type { model_t } from "../model/mod_types.ts";

// client.h cactive_t, the connection state (client.ts re-exports them)
export const ca_dedicated = 0; // a dedicated server with no ability to start a client
export const ca_disconnected = 1; // full screen console with no connection
export const ca_connected = 2; // valid netcon, talking to a server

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
  readonly netcon: qsocket_t | null;
  state: number;
  /** 0 to SIGNONS */
  signon: number;
  /** -1 means don't play demos */
  demonum: number;
  demos: string[];
  demoplayback: boolean;
  demopaused: boolean;
  timedemo: boolean;
  /** the map command that started the game (Host_Map_f) */
  mapstring: string;
  /** to restart a level */
  spawnparms: string;
  /** writing buffer to send to server (Cmd_ForwardToServer) */
  readonly message: SizeBuf;
}

/**
 * The fields of client.h's client_state_t (cl) the host reads and writes.
 * @see WinQuake/client.h client_state_t
 */
export interface ClientState {
  readonly worldmodel: model_t | null;
  readonly levelname: string;
  readonly stats: Int32Array;
  intermission: number;
  /** a qboolean: svc_setpause stores the byte it reads (cl_parse.ts) */
  paused: boolean | number;
  /** host_cmd.c's viewthing commands swap a model in */
  readonly modelPrecache: (model_t | null)[];
}

/** The page's autosave rules (autosave.ts), which host_cmd.ts calls. */
export interface ClientAutosave {
  readonly AUTOSAVE_SLOT: string;
  Autosave_Consume(): void;
  Autosave_OfferDecision(info: {
    search: string;
    now: number;
    metaText: string | null;
    saveExists: boolean;
    connected: boolean;
    dedicated: boolean;
    modalActive: boolean;
    ready: boolean;
  }): "wait" | "skip" | "offer";
  Autosave_ReadMeta(): string | null;
  Autosave_WriteMeta(time: number, mapname: string): void;
}

/** What Host_Init hands the client's initClient step. */
export interface ClientInitParms {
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
  /** The _cl_rate cvar (Host_Rate_f) */
  cl_rate: { value: number };
  /** cl_main.c's _cl_color cvar (Host_Color_f) */
  readonly cl_color: { readonly value: number };
  /** The page's autosave, or null for a host with none */
  readonly autosave: ClientAutosave | null;

  // host.c
  /** Host_ClearMemory: D_FlushCaches */
  clearMemory(): void;
  /** Host_Init: vInit and chaseInit, before COM_Init */
  initPreLocal(): void;
  /** Host_Init: W_LoadWadFile ("gfx.wad") */
  loadWad(): void;
  /**
   * Host_Init: VID_Init, Draw_Init, SCR_Init, R_Init, S_Init, CDAudio_Init,
   * Sbar_Init, clInit and IN_Init
   */
  initClient(parms: ClientInitParms): Promise<void>;
  /** Host_Frame: IN_Commands (and touch) */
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
  /** SCR_UpdateScreen (and the renderer's frame start) */
  renderFrame(maxfps: number, now: number): void;
  /** S_Update, clDecayLights and CDAudio_Update */
  updateAudio(): void;
  /** SCR_EndLoadingPlaque (Host_Error) */
  endLoadingPlaque(): void;
  /** Web-only: a browser-hosted room's server shut down */
  onServerShutdown(): void;
  /** Host_Shutdown: CDAudio_Shutdown, S_Shutdown, IN_Shutdown, VID_Shutdown */
  shutdownClient(): void;

  // cl_main.c and cl_demo.c, for host.c and host_cmd.c
  clDisconnect(): void;
  /**
   * Async here (WebTransport handshake): true once connected, false if it
   * failed or was given up
   */
  clEstablishConnection(host: string): Promise<boolean>;
  clNextDemo(): void;
  clStopPlayback(): void;
  /** Starts the signon again (reconnect) */
  clClearSignons(): void;
}

export interface ClientHostState {
  /** The engine client, or null on a dedicated server (and before Host_Init) */
  host: ClientHost | null;
}

/** The installed client. Host_Init writes it. */
export const clientHostState: ClientHostState = { host: null };
