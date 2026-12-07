// Origin: Icaro
// What a game supplies to the engine: docs/design/engine-interfaces.md 2.7,
// as amended by docs/archive/architecture-phases-2026-12.md "Phase 4, decided
// 2026-12-01". The entry points (src/app/engine_start.ts, server/game_server.ts,
// src/app/headless_host.ts's callers) take the game from a table (src/app/games.ts,
// client_games.ts) and pass its module to the host, which hands each part to the
// engine code that uses it. Core never imports a game; src/games/quake/game.ts is
// Quake's module.
//
// GameModule is the server half and the host's. The client half (ClientGame:
// createClient and the temp entities) is a separate object, so the dedicated
// server, which imports the GameModule, loads no client module.

import type { AgentGame } from "./agent_game.ts";
import type { cvar_t } from "./console/cvar.ts";
import type { qpic_t } from "./client/gl_draw.ts";
import type {
  NET_CanHostInBrowser,
  NET_CreateRoom,
  NET_DefaultHostInBrowser,
  NET_HostRoom,
  NET_LobbyJoinURL,
  NET_LobbyServer,
  NET_MultiplayerAvailable,
  NET_QueryRooms,
  NET_RoomURL,
} from "./net/net_main.ts";
import type { Renderer } from "./render_port.ts";

/**
 * The game's part of the QuakeC VM profile (pr_profile in progs.ts, G3): the
 * header CRC, builtins and extensions. The rest is the engine's: the field
 * layout (entvars_t and globalvars_t, the QuakeC ABI every Quake mod shares,
 * which progdefs.ts registers until it moves to core) and the server calls
 * pr_edict.ts and sv_move.ts make through server_context.ts. Differs from the
 * 2.7 sketch, as the Phase 4 decisions say.
 */
export interface ProgsProfile {
  /** progdefs.h PROGHEADER_CRC: the header CRC a progs.dat must carry */
  readonly headerCrc: number;
  /** pr_cmds.c: installs the builtin table (PR_Init) */
  initBuiltins(): void;
  /** Per-progs builtin setup after a progs.dat loads (PR_LoadProgs) */
  initProgsBuiltins(): void;
  /** pr_checkextension, registered by PR_Init when not null */
  readonly checkextensionCvar: cvar_t | null;
}

/** Lobby room options (room_rules.ts); only the ones given are applied. */
export interface RoomOptions {
  coop?: number;
  teamplay?: number;
  skill?: number;
  fraglimit?: number;
  timelimit?: number;
}

/** The rules a multiplayer room applies before its map spawns. */
export interface RoomRules {
  /** Room_ApplyGameOptions */
  applyGameOptions(options: RoomOptions): void;
  /** Room_ExitRuleValues */
  exitRuleValues(options: RoomOptions): { noexit: number; samelevel: number };
  /** Room_ApplyExitRules */
  applyExitRules(options: RoomOptions): void;
}

/**
 * The content files the engine's server uses by name. Quake's C has the names
 * in the engine. A game without one gives null.
 */
export interface GameAssets {
  /**
   * The model of a client's baseline (SV_CreateBaseline), which the game's
   * worldspawn must precache. Players with it are sent without a model number.
   */
  readonly playerModel: string | null;
  /** SV_Physics_Step: a monster lands after a fall */
  readonly landSound: string | null;
  /** SV_CheckWaterTransition: an entity enters or leaves a liquid */
  readonly splashSound: string | null;
}

/** A game directory with an argument of its own: -<dir>. */
export interface MissionPack {
  /** Its directory, in lower case */
  readonly dir: string;
  /**
   * Its own default.cfg is id's 1996 one, which drops WASD, so the web's
   * default binds run after it (host.ts Host_ExecFilter)
   */
  readonly stockConfig: boolean;
}

/**
 * What the engine must know of the content before a pak is mounted. Not part of
 * GameModule: it belongs to the data, whichever module runs on it. The entry
 * point installs it with COM_SetContent, before COM_InitArgv.
 */
export interface GameContent {
  /** In mount order. With one on, the active weapon is sent as a bit number. */
  readonly missionPacks: readonly MissionPack[];
  /**
   * The picture only the registered version has, as big-endian words
   * (COM_CheckRegistered), or null for content with no such version
   */
  readonly registeredPic: {
    readonly path: string;
    readonly words: Uint16Array;
  } | null;
  /**
   * COM_InitArgv: the game directories the arguments mount, in lower case, for
   * the game's own flags
   */
  readonly setGameDirs: (dirs: readonly string[]) => void;
}

/** Everything a game supplies to the engine's server and host. */
export interface GameModule {
  /** "quake" */
  readonly name: string;
  /**
   * Not in C: the game profile id the server sends in PROTOCOL_ICARO's hello
   * (docs/design/protocol-design.md, "The hello"). It names the game's message set,
   * not its directory, so Quake's mods share Quake's.
   */
  readonly protocolId: string;
  /** The game's QuakeC profile, given to PR_Init */
  readonly progs: ProgsProfile;
  /** The content files the server uses by name */
  readonly assets: GameAssets;
  /** default.cfg text for a pak that has none (cmd.ts Cmd_Exec_f) */
  readonly defaultCfg: string | null;
  /** Lobby room rules, or null for a game without rooms */
  readonly roomRules: RoomRules | null;
  /**
   * Registers the game's console commands (Quake's give), called by
   * Host_InitCommands where the C registered them. Not in the 2.7 sketch.
   */
  initCommands(): void;
}

/** A 2D picture the draw functions take: gl_draw.ts qpic_t */
export type ClientPic = qpic_t | null;

/**
 * What the engine gives a game's client half: the renderer, the 2D draw
 * functions (gl_draw.ts), the menu sounds, pointer lock and the lobby
 * (net_main.ts). The client state (cl, cls), the local server's (sv, svs),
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
  /** Web-only: the platform's pointer lock (in_web.ts) */
  readonly IN_RequestPointerLock: () => void;
  // Web-only: the lobby and browser-hosted rooms (net_main.ts), or null for a
  // host with no lobby
  readonly NET_MultiplayerAvailable: typeof NET_MultiplayerAvailable | null;
  readonly NET_LobbyServer: typeof NET_LobbyServer | null;
  readonly NET_QueryRooms: typeof NET_QueryRooms | null;
  readonly NET_CreateRoom: typeof NET_CreateRoom | null;
  readonly NET_LobbyJoinURL: typeof NET_LobbyJoinURL | null;
  readonly NET_RoomURL: typeof NET_RoomURL | null;
  readonly NET_CanHostInBrowser: typeof NET_CanHostInBrowser | null;
  readonly NET_DefaultHostInBrowser: typeof NET_DefaultHostInBrowser | null;
  readonly NET_HostRoom: typeof NET_HostRoom | null;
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
/** One row of the open menu, as the agent and the accessibility mirror read it */
export interface ClientMenuRow {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly value: string | null;
}

/**
 * The open menu, for the accessibility mirror and the agent. name and rows
 * are what the agent used to read from the menu directly.
 */
export interface ClientMenuState {
  /** The cursor's row, or -1 when the menu has none */
  readonly cursor: number;
  /** The menu takes the next key as a binding */
  readonly grab: boolean;
  /** The menu's name, as the agent reports it */
  readonly name: string;
  /** Rows in cursor order, or null when this menu has none */
  readonly rows: readonly ClientMenuRow[] | null;
}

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
  /** Web-only: the open menu's cursor (the accessibility mirror reads it) */
  menuState(): ClientMenuState;
  /**
   * Web-only: loads the menus' PNG pictures, once, after Host_Init and before
   * the first frame. `load` finds a path in the mounted paks and decodes it, or
   * gives null when it is missing or damaged. Only the browser calls this:
   * other hosts can't decode a PNG.
   */
  loadPics(load: (path: string) => Promise<ClientPic>): Promise<void>;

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
  /**
   * gl_rmain.c R_DrawViewModel's item check: whether the item bits `items`
   * hide the view model (Quake: invisibility). Called every frame.
   */
  hidesViewModel(items: number): boolean;

  // The screen, which docs/design/engine-interfaces.md 2.7 puts on GameClient:
  // core's keys.ts and console.ts and host_cmd.ts reach it through here
  // until the engine half of gl_screen.ts moves into core (phase 4D).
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
 * The content files the engine's client and renderer treat specially. Read at
 * start and when a model or picture loads, never per frame.
 */
export interface ClientAssets {
  /**
   * The model of a player sent without a model number: the server's
   * GameAssets.playerModel
   */
  readonly playerModel: string | null;
  /** R_DrawAliasModel: drawn at double size with gl_doubleeyes */
  readonly doubleSizeModels: readonly string[];
  /** R_DrawAliasModel: drawn fully lit without gl_overbright_models */
  readonly fullLightModels: readonly string[];
  /** The default of r_nolerp_list: models whose frames aren't blended */
  readonly noLerpModels: readonly string[];
  /** The picture Draw_TransPicTranslate recolours */
  readonly translatedPic: string | null;
}

/**
 * The game's client half, which the browser and headless entry points pass
 * to CL_Host_Register. Not a GameModule member: server/game_server.ts
 * imports the GameModule, and the dedicated server loads no client module
 * (docs/archive/architecture-phases-2026-12.md, "Phase 4 is done when").
 */
export interface ClientGame {
  createClient: ((services: ClientServices) => GameClient) | null;
  readonly assets: ClientAssets;
  /** What the agent knows of this game (weapons, items, the RL status) */
  readonly agent: AgentGame;
  readonly protocol: {
    /**
     * The game profile id the client accepts in PROTOCOL_ICARO's hello, the
     * server's GameModule.protocolId
     */
    readonly id: string;
    readonly tempEntities: TempEntities;
  };
}

/** Both halves of a game, for a host with a client. */
export interface PlayableGame {
  readonly game: GameModule;
  readonly clientGame: ClientGame;
}

/** How a host with a client gets its game. */
export interface GameChoice {
  /** Null for content with no mission packs and no registered version */
  readonly content: GameContent | null;
  /** Called once, when the paks are mounted: they may name the game */
  choose(): PlayableGame;
}
