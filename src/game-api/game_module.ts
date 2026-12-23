// Origin: Icaro
// What a game supplies to the engine. The entry points (apps/web/src/engine_start.ts,
// apps/room-server/game_server.ts, apps/headless/host.ts's callers) register
// their games in a GameRegistry (src/games/registry.ts; server_games.ts,
// client_registry.ts) and pass the chosen game's halves to the host, which
// hands each part to the engine code that uses it. Core never imports a game; src/games/quake/game.ts is
// Quake's module.
//
// A game is three objects: its GameManifest, which every realm loads and which
// imports nothing from src/server/; its GameModule, the server half, which
// only a realm with a server needs; and its ClientGame (createClient and the
// temp entities), so the dedicated server, which imports the GameModule, loads
// no client module.

import type { SizeBufLike } from "../net/framing.ts";
import type { Edict } from "../vm/edict_mem.ts";
import type { PhysicsSounds } from "../sim/server_cvars.ts";
import type { AgentGame } from "./agent_game.ts";
import type { JoinFailure } from "../net/framing.ts";
import type { Cvar } from "../console/cvar_registry.ts";
import type { XCommand } from "../console/cmd_state.ts";
import type { GLPic } from "../platform/ports/draw2d_port.ts";
import type {
  netCanHostInBrowser,
  netHostRoom,
  netLobbyJoinURL,
  netLobbyServer,
  netMultiplayerAvailable,
  netQueryRooms,
} from "../net/rooms.ts";
import type {
  netJoinOfficialServer,
  netOfficialServers,
} from "../net/official_servers.ts";
import type { Renderer } from "../platform/ports/view_port.ts";

/**
 * The game's part of the QuakeC VM profile (prProfile in progs.ts, G3): the
 * header CRC, builtins and extensions. The rest is the engine's: the field
 * layout (globalvars_t in progdefs.ts and entvars_t in entvars.ts, the QuakeC
 * ABI every Quake mod shares) and the server calls
 * edict.ts and monster_move.ts make through edictDeps and monsterMoveDeps.
 * Differs from the 2.7 sketch, as the Phase 4 decisions say.
 */
export interface ProgsProfile {
  /** progdefs.h PROGHEADER_CRC: the header CRC a progs.dat must carry */
  readonly headerCrc: number;
  /** pr_cmds.c: installs the builtin table (PR_Init) */
  initBuiltins(): void;
  /** Per-progs builtin setup after a progs.dat loads (prLoadProgs) */
  initProgsBuiltins(): void;
  /** pr_checkextension, registered by prInit when not null */
  readonly checkextensionCvar: Cvar | null;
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
interface RoomRules {
  /** roomApplyGameOptions */
  applyGameOptions(options: RoomOptions): void;
  /** roomExitRuleValues */
  exitRuleValues(options: RoomOptions): { noexit: number; samelevel: number };
  /** roomApplyExitRules */
  applyExitRules(options: RoomOptions): void;
}

/**
 * The content files the engine's server uses by name. Quake's C has the names
 * in the engine. A game without one gives null.
 */
export interface GameAssets {
  /**
   * The model of a client's baseline (svCreateBaseline), which the game's
   * worldspawn must precache. Players with it are sent without a model number.
   */
  readonly playerModel: string | null;
}

/** A game directory with an argument of its own: -<dir>. */
export interface MissionPack {
  /** Its directory, in lower case */
  readonly dir: string;
  /**
   * Its own default.cfg is id's 1996 one, which drops WASD, so the web's
   * default binds run after it (host.ts hostExecFilter)
   */
  readonly stockConfig: boolean;
}

/**
 * What the engine must know of the content before a pak is mounted. Not part of
 * GameModule: it belongs to the data, whichever module runs on it. The entry
 * point installs it with comSetContent, before comInitArgv.
 */
export interface GameContent {
  /** In mount order. With one on, the active weapon is sent as a bit number. */
  readonly missionPacks: readonly MissionPack[];
  /**
   * The picture only the registered version has, as big-endian words
   * (comCheckRegistered), or null for content with no such version
   */
  readonly registeredPic: {
    readonly path: string;
    readonly words: Uint16Array;
  } | null;
  /**
   * comInitArgv: the game directories the arguments mount, in lower case, for
   * the game's own flags
   */
  readonly setGameDirs: (dirs: readonly string[]) => void;
}

/**
 * What every realm loads of a game (games/<game>/manifest.ts): its name, its
 * protocol id, its default.cfg, the client's part of its QuakeC profile and its
 * commands' names. It imports nothing from src/server/, so a page can choose a
 * game without its server half.
 */
export interface GameManifest {
  /** "quake" */
  readonly name: string;
  /**
   * Not in C: the game profile id the server sends in PROTOCOL_ICARO's hello
   * (docs/wiki/net.md, "The hello"). It names the game's message set,
   * not its directory, so Quake's mods share Quake's.
   */
  readonly protocolId: string;
  /** default.cfg text for a pak that has none (cmd_cmds.ts exec) */
  readonly defaultCfg: string | null;
  /**
   * The part of the QuakeC profile a realm with a client reads too: CSQC's
   * loader sorts a csprogs.dat by the header CRC (prLoadClientProgs), and
   * clLoadCSProgs reads pr_checkextension. The server module's progs holds
   * the same two.
   */
  readonly progs: Pick<ProgsProfile, "headerCrc" | "checkextensionCvar">;
  /**
   * The game's console commands (Quake's give), which run on the server. Each
   * realm's registrar adds them, CLIENT_OK, where Host_InitCommands registered
   * give: from the console they are forwarded, and from a client they run the
   * server half's handler (GameModule.commands). Not in the 2.7 sketch.
   */
  readonly commands: readonly string[];
  /**
   * sv_sound_watersplash's and sv_sound_land's defaults. A page registers the
   * cvars with them, having no server module.
   */
  readonly physicsSounds: PhysicsSounds;
}

/** What a host reads of a game it starts; a page has no more of it. */
export type HostGame = Pick<GameModule, "manifest" | "progs">;

/**
 * A game's server half (games/<game>/game.ts): what the engine's server and
 * host take from it. Only a realm with a server needs it.
 */
export interface GameModule {
  /** The game's manifest, which the server reads too (the hello, default.cfg) */
  readonly manifest: GameManifest;
  /** The game's QuakeC profile, given to prInit: the manifest's, and builtins */
  readonly progs: ProgsProfile;
  /** The content files the server uses by name */
  readonly assets: GameAssets;
  /** Lobby room rules, or null for a game without rooms */
  readonly roomRules: RoomRules | null;
  /**
   * The server half of each of manifest.commands, by name: what a client's
   * command runs (Quake's Host_Give_f)
   */
  readonly commands: Readonly<Record<string, XCommand>>;
  /**
   * The length of the profile's client data state (writeClientdata's `to`),
   * the fields its deltas are made of
   */
  readonly clientdataFields: number;
  /**
   * Writes a client's svc_clientdata in the layout of the game profile
   * (manifest.protocolId), as a delta from `from`, the client data of the
   * snapshot the client acknowledged (null: from the profile's defaults), and
   * fills `to` with this message's values as the wire carries them, which the
   * engine keeps as a later base (docs/wiki/net.md, "Snapshot deltas"). Runs
   * for every client each frame: no allocations.
   */
  readonly writeClientdata: (
    ent: Edict,
    msg: SizeBufLike,
    from: Int32Array | null,
    to: Int32Array,
  ) => void;
}

/** A 2D picture the draw functions take: draw2d_port.ts GLPic */
export type ClientPic = GLPic | null;

/**
 * What the engine gives a game's client half: the renderer, the 2D draw
 * functions (ui/pics.ts, text.ts, primitives.ts), the menu sounds, pointer lock and the lobby
 * (net/rooms.ts). The client state (cl, cls), the local server's (sv, svs),
 * the screen and the timing are engine modules a game imports.
 */
export interface ClientServices {
  /** The Renderer port, or null for a host that draws nothing */
  readonly renderer: Renderer | null;
  readonly drawCachePic: (path: string) => ClientPic;
  readonly drawPicFromWad: (name: string) => ClientPic;
  readonly drawPic: (x: number, y: number, pic: ClientPic) => void;
  readonly drawTransPic: (x: number, y: number, pic: ClientPic) => void;
  readonly drawTransPicTranslate: (
    x: number,
    y: number,
    pic: ClientPic,
    translation: Uint8Array,
  ) => void;
  readonly drawSubPic: (
    x: number,
    y: number,
    pic: ClientPic,
    srcY: number,
    srcH: number,
    srcX?: number,
    srcW?: number,
  ) => void;
  readonly drawCharacter: (x: number, y: number, num: number) => void;
  readonly drawString: (x: number, y: number, str: string) => void;
  readonly drawFill: (
    x: number,
    y: number,
    w: number,
    h: number,
    c: number,
  ) => void;
  readonly drawFadeScreen: () => void;
  readonly drawConsoleBackground: (lines: number) => void;
  /** sLocalSound */
  readonly sLocalSound: (name: string) => void;
  /** Web-only: the platform's pointer lock (web_input.ts) */
  readonly inRequestPointerLock: () => void;
  // Web-only: the lobby and browser-hosted rooms (net/rooms.ts), or null for a
  // host with no lobby
  readonly netMultiplayerAvailable: typeof netMultiplayerAvailable | null;
  readonly netLobbyServer: typeof netLobbyServer | null;
  readonly netQueryRooms: typeof netQueryRooms | null;
  readonly netLobbyJoinURL: typeof netLobbyJoinURL | null;
  readonly netOfficialServers: typeof netOfficialServers | null;
  readonly netJoinOfficialServer: typeof netJoinOfficialServer | null;
  readonly netCanHostInBrowser: typeof netCanHostInBrowser | null;
  readonly netHostRoom: typeof netHostRoom | null;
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
/**
 * What a menu row is, and so what its value means:
 * - button: Enter acts, or the row is a line of text that does nothing;
 *   value is null or what the row shows beside its label
 * - toggle: value is "on" or "off"
 * - choice: value is the choice's name
 * - binding: value is the bound keys, "???" for none
 * - slider: value is the position in the setting's own units, from min (the
 *   left end) to max (the right end); max is below min where the setting
 *   falls as the slider rises.
 *   A slider whose screen prints its value as text (the Advanced pages)
 *   carries that text, with min and max null
 * - pic: the row is a picture; value is its pak path
 * - text: value is the string; caret is where typing goes while the row
 *   takes it, else null
 */
export type ClientMenuRowKind =
  | "button"
  | "toggle"
  | "slider"
  | "choice"
  | "binding"
  | "pic"
  | "text";

/**
 * One row of the open menu, as the agent and the accessibility mirror read it.
 * The row under ClientMenuState.cursor has focus.
 */
export interface ClientMenuRow {
  /** "menu.row" in [a-z0-9_], stable across releases */
  readonly id: string;
  readonly label: string;
  readonly kind: ClientMenuRowKind;
  /** what the row shows, by kind (ClientMenuRowKind), or null */
  readonly value: string | null;
  /** a slider's left end, else null */
  readonly min: number | null;
  /** a slider's right end, else null */
  readonly max: number | null;
  /** a text row's typing position, 0 to value.length, else null */
  readonly caret: number | null;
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
  /** mInit (hostInit's initMenus step) */
  initMenus(): void;
  /** The HUD's cvars, registered from SCR_Init where gl_screen.c had them */
  initScreen(): void;
  /** sbarInit (clHostRegister's initClient, after sInit) */
  initHud(): void;

  /** mKeydown (keyEvent, key_menu) */
  keydown(key: number): void;
  /** Web-only mKeyRepeats: whether a held key repeats in the menu */
  keyRepeats(key: number): boolean;
  /** mToggleMenuF (keyEvent's escape) */
  toggleMenu(): void;
  /** mMenuMainF (conToggleConsoleF with no map running) */
  menuMain(): void;
  /** Web-only: the open menu's cursor (the accessibility mirror reads it) */
  menuState(): ClientMenuState;
  /**
   * Web-only: loads the menus' PNG pictures, once, after hostInit and before
   * the first frame. `load` finds a path in the mounted paks and decodes it, or
   * gives null when it is missing or damaged. Only the browser calls this:
   * other hosts can't decode a PNG.
   */
  loadPics(load: (path: string) => Promise<ClientPic>): Promise<void>;

  /** Web-only mShouldReturnOnError: a failed connect goes back to a menu */
  shouldReturnOnError(): boolean;
  /** Web-only mConnectionError: the menu shows why the connect failed */
  connectionError(reason: string, failure?: JoinFailure): void;

  /**
   * gl_screen.c SCR_CalcRefdef's sb_lines: the lines the status bar takes
   * from the view at viewsize `size` (120 when intermission), in UI-scale
   * units at `vrectScale`. Also tells the HUD what to draw.
   */
  hudLines(size: number, vrectScale: number): number;
  /**
   * Whether a HUD setting that sizes the view changed since the last call
   * (scrUpdateScreen, every frame), so the refdef must be recalculated
   */
  hudLayoutChanged(): boolean;
  /** sbarChanged: redraw the status bar */
  hudChanged(): void;
  /** sbarDraw, on the status bar's canvas */
  drawHud(): void;
  /** sbarIntermissionOverlay (cl.intermission 1) */
  drawIntermission(): void;
  /** sbarFinaleOverlay (cl.intermission 2) */
  drawFinale(): void;
  /** mDraw */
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
  /**
   * Web-only: whether the player has weapons, from the item bits and stats
   * (cl.items, cl.stats). The touch controls show the weapon buttons only
   * then. Called every frame.
   */
  hasWeapons(items: number, stats: ArrayLike<number>): boolean;
  /**
   * Whether `impulse` selects a weapon the player owns and has the ammo for,
   * from the item bits and stats (cl.items, cl.stats): `impulse 8 7 5` takes
   * the first listed that is. False for any impulse that is not a weapon, and
   * for a game with no weapons of its own to name.
   */
  weaponImpulseUsable(
    impulse: number,
    items: number,
    stats: ArrayLike<number>,
  ): boolean;
  /**
   * Web-only: what touch_autofire may shoot at and with which weapons, and
   * what touch_aimslow slows the drag on; null for a game with neither.
   * Asked once a map.
   */
  autoFireRules(): Readonly<AutoFireRules> | null;
  /**
   * Web-only: true where +movedown only swims or flies down, so the touch
   * controls may hide DOWN out of the water. False for a game whose QuakeC
   * may read it for something else (a mod). Asked once a map.
   */
  downOnlyDives(): boolean;
  /**
   * Web-only: true where the touch weapon wheel's eight slots (impulse 1-8)
   * are all the weapons there are, so a touch on WPN▶ may open it instead
   * of cycling. Asked on the touch.
   */
  wheelCoversWeapons(): boolean;

  // The screen, which belongs on GameClient:
  // core's keys.ts and console.ts and host/commands/ reach it through here
  // until the engine half of gl_screen.ts moves into core (phase 4D).
  /** scrUpdateScreen */
  updateScreen(): void;
  /** scrBeginLoadingPlaque */
  beginLoadingPlaque(): void;
  /** scrEndLoadingPlaque */
  endLoadingPlaque(): void;
  /** scrModalMessage */
  modalMessage(text: string, callback: (yes: boolean) => void): void;
}

/** What a live enemy is drawn with, by model name (crosshair_target.ts) */
export interface TargetRules {
  readonly monsterModels: ReadonlySet<string>;
  /** Another player's; one drawn with any other isn't aimed at */
  readonly playerModel: string;
}

/** A weapon that may fire by itself (touch_autofire) */
export interface AutoFireWeapon {
  /** The farthest it fires at, in units */
  readonly range: number;
  /** It kills its owner in water (Quake's lightning gun) */
  readonly discharges?: boolean;
}

/** GameClient.autoFireRules */
export interface AutoFireRules extends TargetRules {
  /** By view model name */
  readonly weapons: ReadonlyMap<string, AutoFireWeapon>;
}

/**
 * What a temp entity is spawned with, whether read from svc_temp_entity or
 * given by a CSQC `te_*` builtin. A caller sets the fields its effect reads.
 */
export interface TempEntityArgs {
  /** The origin; a beam's start */
  readonly pos: Float32Array;
  /** The direction or velocity; a beam's end is `end` */
  readonly dir: Float32Array;
  /** A beam's end */
  readonly end: Float32Array;
  /** The colour of a light, 0 to 1 a channel */
  readonly rgb: Float32Array;
  /** Particles, or how many of an effect */
  count: number;
  /** A beam's owner; negative for the client program's own */
  entity: number;
  /** An explosion2's first and length of its colour range */
  colorStart: number;
  colorLength: number;
  /** A flash's radius in units and its life in seconds */
  radius: number;
  life: number;
  /** An explosion's light takes `rgb` (twice, as DarkPlaces expects) */
  hasRgb: boolean;
  /** A beam's model, when the effect's own is not wanted */
  model: string | null;
}

/** Temp entities: the game's TE numbers (docs/wiki/net.md, "Game profiles") */
export interface TempEntities {
  /** clInitTEnts: precache the beam models */
  init(): void;
  /** clParseTEnt: reads svc_temp_entity's payload */
  parse(): void;
  /**
   * clSpawnTEnt: spawns the effect a CSQC `te_*` builtin names (`"te_spike"`,
   * `"te_lightning1"`, ...), with the sound and light the wire message has;
   * false when the game has no such effect
   */
  spawn(name: string, args: TempEntityArgs): boolean;
  /**
   * clUpdateTEnts: beams into the visedicts. `localOrigin` is where the local
   * player's own beams start, when the view is predicted; null: at the view
   * entity's origin.
   */
  update(localOrigin?: ArrayLike<number> | null): void;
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
  /** rDrawAliasModel: drawn at double size with gl_doubleeyes */
  readonly doubleSizeModels: readonly string[];
  /** rDrawAliasModel: drawn fully lit without gl_overbright_models */
  readonly fullLightModels: readonly string[];
  /** The default of r_nolerp_list: models whose frames aren't blended */
  readonly noLerpModels: readonly string[];
  /** The default of r_noshadow_list: models that cast no shadow with r_shadows */
  readonly noShadowModels: readonly string[];
  /** The picture drawTransPicTranslate recolours */
  readonly translatedPic: string | null;
}

/** An svc handler of the client's parser; it takes the command byte */
export type SvcHandler = (cmd: number) => void;

/**
 * The game's client half, which the browser and headless entry points pass
 * to clHostRegister. Not a GameModule member: apps/room-server/game_server.ts
 * imports the GameModule, and the dedicated server loads no client module.
 */
export interface ClientGame {
  createClient: ((services: ClientServices) => GameClient) | null;
  readonly assets: ClientAssets;
  readonly protocol: {
    /**
     * The game profile id the client accepts in PROTOCOL_ICARO's hello, the
     * server's GameManifest.protocolId
     */
    readonly id: string;
    readonly tempEntities: TempEntities;
    /**
     * The profile's handlers in PROTOCOL_ICARO's table, by svc number: the
     * messages whose layout is the game's, such as svc_clientdata. They go
     * over the engine's own, and only for svc numbers below 96.
     */
    readonly svcs: readonly (readonly [number, SvcHandler])[];
  };
}

/**
 * One game as a realm registers it:
 * the halves that realm loads, from compose, never from a module body.
 */
export interface RegisteredGame {
  readonly manifest: GameManifest;
  /** The server half; null on a page with no server (after stage 4 PR 11). */
  readonly server: GameModule | null;
  /** Null on a dedicated server or in the Worker, which load no client module */
  readonly client: ClientGame | null;
  /**
   * What the agent harness knows of this game (weapons, items,
   * keys); null for none, and in a realm with no harness.
   */
  readonly agent: AgentGame | null;
}

/** The games a realm registered (src/games/registry.ts createGameRegistry). */
export interface GameRegistry {
  /** Throws on a second game with the same manifest.name. */
  registerGame(game: RegisteredGame): void;
  /**
   * The game called name, or DEFAULT_GAME when name is null; warns and gives
   * the default for a name nobody registered.
   */
  chooseGame(name: string | null): RegisteredGame;
  /**
   * The game called name, or null, with no warning: the Worker's lookup of
   * the page's game, which falls back to the paks' (server_games.ts).
   */
  findGame(name: string): RegisteredGame | null;
}

/** How a host gets its game, from whoever starts it. */
export interface GameChoice {
  /** Null for content with no mission packs and no registered version */
  readonly content: GameContent | null;
  /** Called once, when the paks are mounted: they may name the game */
  choose(): RegisteredGame;
}
