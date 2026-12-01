// The client half of a game module (docs/engine-interfaces.md 2.7, as phase
// 4 decided it in docs/architecture-plan.md). The engine client (cl_*,
// client.js, view.js, the engine half of gl_screen.js) and core's keys.js and
// console.js call game code only through the GameClient installed here and
// the game's temp-entity table.
//
// Not in C: Quake's client calls menu.c, sbar.c and cl_tent.c directly.
//
// This module imports only types, so any module can import it without joining
// a cycle or changing which modules load, or in which order.

import type { Renderer } from "./render_port.ts";

/**
 * A 2D picture the draw functions take (gl_draw.js qpic_t, or a game's own
 * stand-in in tests).
 */
export type ClientPic = object | null;

/**
 * What the engine gives a game's client half: the renderer, the 2D draw
 * functions (gl_draw.js), the menu sounds, pointer lock and the lobby
 * (net_main.js). The client state (cl, cls), the local server's (sv, svs),
 * the screen and the timing are engine modules a game imports.
 */
export interface ClientServices {
  /** The Renderer port, or null for a host that draws nothing */
  readonly renderer: Renderer | null;
  readonly Draw_CachePic: (path: string) => ClientPic;
  readonly Draw_PicFromWad: (name: string) => ClientPic;
  readonly Draw_Pic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPicTranslate: (
    x: number,
    y: number,
    pic: ClientPic,
    translation: Uint8Array,
  ) => void;
  readonly Draw_SubPic: (
    x: number,
    y: number,
    pic: ClientPic,
    srcY: number,
    srcH: number,
  ) => void;
  readonly Draw_Character: (x: number, y: number, num: number) => void;
  readonly Draw_String: (x: number, y: number, str: string) => void;
  readonly Draw_Fill: (
    x: number,
    y: number,
    w: number,
    h: number,
    c: number,
  ) => void;
  readonly Draw_FadeScreen: () => void;
  readonly Draw_ConsoleBackground: (lines: number) => void;
  /** S_LocalSound */
  readonly S_LocalSound: (name: string) => void;
  /** Web-only: the platform's pointer lock (in_web.js) */
  readonly IN_RequestPointerLock: () => void;
  // Web-only: the lobby and browser-hosted rooms (net_main.js), or null for a
  // host with no lobby
  readonly NET_MultiplayerAvailable: (() => boolean) | null;
  readonly NET_LobbyServer: (() => string | null) | null;
  // deno-lint-ignore no-explicit-any -- the lobby's reply is net_main.js's
  readonly NET_QueryRooms: ((serverUrl: string) => Promise<any>) | null;
  // deno-lint-ignore no-explicit-any -- as above
  readonly NET_CreateRoom: ((...args: any[]) => Promise<any>) | null;
  readonly NET_LobbyJoinURL:
    | ((serverUrl: string, roomId: string) => string | null)
    | null;
  readonly NET_RoomURL:
    // deno-lint-ignore no-explicit-any -- a lobby room record
    | ((serverUrl: string, room: any) => string | null)
    | null;
  readonly NET_CanHostInBrowser: (() => boolean) | null;
  readonly NET_DefaultHostInBrowser: (() => boolean) | null;
  // deno-lint-ignore no-explicit-any -- net_main.js's room config
  readonly NET_HostRoom: ((...args: any[]) => Promise<any>) | null;
}

/** client.h cshift_t: the colour shift a GameClient fills */
export interface ClientCshift {
  destcolor: number[] | Int32Array;
  percent: number;
}

/**
 * Client-side game code: menus, HUD and intermission (G4). Every member is
 * bound once when the client is created, so the frame loop's calls allocate
 * nothing.
 */
export interface GameClient {
  /** M_Init (Host_Init's initMenus step) */
  initMenus(): void;
  /** The HUD's cvars, registered from SCR_Init where gl_screen.c had them */
  initScreen(): void;
  /** Sbar_Init (CL_Host_Register's initClient, after S_Init) */
  initHud(): void;

  /** M_Keydown (Key_Event, key_menu) */
  keydown(key: number): void;
  /** Web-only M_KeyRepeats: whether a held key repeats in the menu */
  keyRepeats(key: number): boolean;
  /** M_ToggleMenu_f (Key_Event's escape) */
  toggleMenu(): void;
  /** M_Menu_Main_f (Con_ToggleConsole_f with no map running) */
  menuMain(): void;

  /** Web-only M_ShouldReturnOnError: a failed connect goes back to a menu */
  shouldReturnOnError(): boolean;
  /** Web-only M_ConnectionError: the menu shows why the connect failed */
  connectionError(reason: string): void;

  /**
   * gl_screen.c SCR_CalcRefdef's sb_lines: the lines the status bar takes
   * from the view at viewsize `size` (120 when intermission), in UI-scale
   * units at `vrectScale`. Also tells the HUD what to draw.
   */
  hudLines(size: number, vrectScale: number): number;
  /**
   * Whether a HUD setting that sizes the view changed since the last call
   * (SCR_UpdateScreen, every frame), so the refdef must be recalculated
   */
  hudLayoutChanged(): boolean;
  /** Sbar_Changed: redraw the status bar */
  hudChanged(): void;
  /** Sbar_Draw, on the status bar's canvas */
  drawHud(): void;
  /** Sbar_IntermissionOverlay (cl.intermission 1) */
  drawIntermission(): void;
  /** Sbar_FinaleOverlay (cl.intermission 2) */
  drawFinale(): void;
  /** M_Draw */
  drawMenu(): void;

  /**
   * view.c V_CalcPowerupCshift: fills `cshift` (cl.cshifts[CSHIFT_POWERUP])
   * for the item bits `items`.
   */
  powerupCshift(items: number, cshift: ClientCshift): void;

  // The screen, which docs/engine-interfaces.md 2.7 puts on GameClient:
  // core's keys.js and console.js and host_cmd.js reach it through here
  // until the engine half of gl_screen.js moves into core (phase 4D).
  /** SCR_UpdateScreen */
  updateScreen(): void;
  /** SCR_BeginLoadingPlaque */
  beginLoadingPlaque(): void;
  /** SCR_EndLoadingPlaque */
  endLoadingPlaque(): void;
  /** SCR_ModalMessage */
  modalMessage(text: string, callback: (yes: boolean) => void): void;
}

/** Temp entities: the game's TE numbers (protocol-design.md) */
export interface TempEntities {
  /** CL_InitTEnts: precache the beam models */
  init(): void;
  /** CL_ParseTEnt: reads svc_temp_entity's payload */
  parse(): void;
  /** CL_UpdateTEnts: beams into the visedicts */
  update(): void;
}

/**
 * The part of a GameModule the client needs (CL_Host_Register). A
 * GameModule (game_module.ts) satisfies it.
 */
export interface ClientGame {
  createClient: ((services: ClientServices) => GameClient) | null;
  readonly protocol: { readonly tempEntities: TempEntities };
}

export interface game_client_state_t {
  /** The game's client half, or null before CL_Host_Register */
  client: GameClient | null;
  /** The game's temp entities, or null before CL_Host_Register */
  tempEntities: TempEntities | null;
}

/** The installed game client. CL_Host_Register writes it. */
export const game_client_state: game_client_state_t = {
  client: null,
  tempEntities: null,
};
