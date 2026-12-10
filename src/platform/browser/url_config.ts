// Origin: Icaro
// Web-only addition: the browser page's URL parameters,
// read in one place. The C engine took these settings from its command line
// (-rogue, -game, -particles, -listen) and from autoexec.cfg; a URL can come
// from a shared link, so it is untrusted input (AGENTS.md). Every parameter
// here is checked against an explicit allowlist and parsed into a number or a
// fixed name; nothing a URL holds is ever concatenated into command text.
// URL parameters never bind keys, define aliases, run commands or scripts,
// connect somewhere or write files.
//
// The parameters:
//   ?game=<dir>          a mission pack (-rogue, -hipnotic, -quoth) or any
//                        other game directory (-game <dir>) whose name
//                        common.ts COM_GameDirIsValid accepts
//   ?base=<name>         data layout (static/, rerelease, librequake, icaro)
//   ?particles=<n>       -particles <n>
//   ?listen[=<n>]        -listen [n]
//   ?agent=<mode>        attach the agent API (docs/design/agent-interface.md)
//   ?serverworker=<0|1>  run the local server in a Worker, or on the page
//                        (host_serverworker, docs/design/server-worker.md)
//   ?map=<name>          start this map, with ?skill=<0-3>: single player,
//                        or with ?listen a server for that many players
//   ?launcher=1          show the launcher (intro.ts) where it would be
//                        skipped; 1 is its only value and it loads nothing
//   ?dpr=<n|native>      the renderer's pixel ratio (vid.ts)
//   ?scale=<n>           the 3D view's render scale (vid.ts)
//   ?cfg.<cvar>=<value>  a URL_SAFE client setting (platform/trust.ts) with a
//                        check in URLCFG_CVARS, for this page load only:
//                        src/app/main.ts sets it with Cvar_SetTransient, so it is
//                        never written to the saved config
//
// Not read here: ?room=, ?server= and ?transport= (connection plumbing in
// sys.js, net_main.ts and the net drivers). URLCfg_LobbyServer below is the
// check net_main.ts runs on ?server=, and URLCfg_LobbyPrompt the question
// engine_start.ts asks before one that isn't the page's default is used
// (NET_UnconfirmedLobby). URLCfg_MapPathIsSafe is the check cl_parse.ts runs
// on the map a server names before fetching it, and URLCfg_AssetPathIsSafe
// (sys.ts) the one on skybox and model names that are fetched.
//
// The design is docs/audit/multiplayer-security.md, "URL-param config
// design". Deliberate departures from it: no ?bind.<key>= (AGENTS.md: URL
// parameters never bind keys) and no ?cfg= shorthand (one form to check).
//
// Pure: no cvar, DOM or engine state, so it can be tested on its own. Its
// imports are pure tables and functions used only after import, so vid.ts can
// import it without an import-cycle problem.

import {
  COM_GameDirIsValid,
  Sys_ParseLobbyURL,
  URLCfg_MapPathIsSafe,
} from "../sys.ts";
import { Products_Get } from "../ports/products_port.ts";
import {
  URLCfg_OnMenuPages,
  type URLCfgMenuPage,
  type URLCfgMenuRow,
} from "../ports/url_config_port.ts";

export { URLCfg_MapPathIsSafe };

/** A ?cfg. allowlist entry: a cvar's value type and range */
export type URLCfg_CvarSpec =
  | { readonly type: "bool" }
  | {
    readonly type: "int" | "float";
    readonly min: number;
    readonly max: number;
  };

/** URLCfg_ParseCvarValue's result: the value to set, or why it was refused */
export type URLCfg_CvarResult =
  | { error: string; value?: undefined; clamped?: undefined }
  | { error?: undefined; value: string; clamped: boolean };

/** What ?game= asks for (URLCfg_Game) */
export interface URLCfg_GameArg {
  readonly dir: string;
  /** true for -rogue, -hipnotic and -quoth */
  readonly mission: boolean;
}

/** URLCfg_Parse's result (see there) */
export interface URLCfg_Config {
  /** one per ?game=, in mount order */
  readonly games: readonly URLCfg_GameArg[];
  readonly base: string | null;
  readonly particles: string | null;
  readonly listen: string | null;
  readonly agent: string | null;
  /** ?serverworker=: true for 1, false for 0, null when absent */
  readonly serverWorker: boolean | null;
  readonly map: string | null;
  readonly skill: number;
  readonly cvars: readonly (readonly [string, string])[];
  readonly messages: readonly string[];
}

/** URLCfg_BaseDirs's result (see there) */
export interface URLCfg_Dirs {
  basedir: string;
  id1dir: string;
  message: string | null;
}

/**
 * Engine-owned ?base= names and their directories. ?base=icaro is Icaro's own
 * base (docs/base-content.md), static/icaro/id1/pak0.pak. Game-specific bases
 * (rerelease, librequake) come from Products_Get().baseDirs. Without any of
 * them (?base=id1), id1's paks are static/pak*.pak and game directories are
 * static/<game>. The intro page (src/platform/browser/intro.ts) picks the base
 * when the URL doesn't.
 */
export const URLCFG_BASE_DIRS: Readonly<Record<string, string>> = Object.freeze(
  {
    icaro: "static/icaro",
  },
);

// ?particles=<n> stands in for -particles <n> (r_part.c R_InitParticles sizes
// the particle pool from it). C has no maximum, but values above
// URLCFG_PARTICLES_MAX (16 times Ironwail's default) are ignored rather than
// allocated.
const PARTICLES_ARG = /^[0-9]+$/;
/** The largest ?particles= value passed on */
export const URLCFG_PARTICLES_MAX = 262144;

// ?listen=<n> stands in for -listen <n> (host.c Host_FindMaxClients): this tab
// can host n players (MAX_SERVER_CLIENTS, 16, caps larger values; 0 means 8) and
// starts in deathmatch mode when n > 1, as the C does with the flag. ?listen
// with no value is -listen alone, 8 players.
const LISTEN_ARG = /^[0-9]{1,3}$/;

// ?agent=, ?map= and ?skill= (docs/design/agent-interface.md). The map name is
// checked, so a shared link can't run other commands.
const AGENT_MODES = ["lockstep", "realtime"];
const AGENT_MAP_ARG = /^[A-Za-z0-9_]{1,32}$/;
const SKILL_ARG = /^[0-3]$/;

// ?serverworker= overrides host_serverworker for this page load
const SERVERWORKER_ARGS: Readonly<Record<string, boolean>> = Object.freeze({
  "0": false,
  "1": true,
});

/** A plain decimal number: no hex, exponent, Infinity or empty string */
const DECIMAL = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;

/** At most this many ?cfg. parameters are read; the rest are ignored */
export const URLCFG_MAX_CVARS = 64;
/** A ?cfg. value longer than this is ignored without being parsed */
export const URLCFG_MAX_VALUE_LENGTH = 64;
// each ?game= is probed on the server, and a link is untrusted
const URLCFG_MAX_GAMES = 8;

// Which cvars a link may set is the URL_SAFE flag on each cvar
// (platform/trust.ts), and Cvar_SetTransient refuses any cvar without it.
// A link is read here before any cvar is registered, so these tables give
// each URL_SAFE cvar its value check by name, and a name with no check is
// refused. tests/core/console/trust_flags_test.js keeps the two declarations in step: a
// cvar in MENU_CVARS or OWN_CVARS must be URL_SAFE, and a URL_SAFE cvar must
// be in one of them.

/**
 * The cvars ?cfg. may set whose range comes from their row on the Options
 * menu's Advanced pages (menu_cvars.ts), so the two stay in step. A slider row
 * gives its min and max; a choice row the lowest and highest of its values
 * (whole numbers if every value is one); a toggle row 0 or 1. Each is
 * client-local, can't affect other players and is safe to set from a link
 * (multiplayer-security.md, "Classification", "Safe").
 */
const MENU_CVARS = [
  // Display & HUD
  "scr_sbarscale",
  "scr_conscale",
  "scr_menuscale",
  "scr_sbaralpha",
  "scr_showfps",
  "scr_clock",
  "host_maxfps",
  "con_notifytime",
  "scr_centertime",
  "con_logcenterprint",
  "scr_printspeed",
  "scr_conspeed",
  "showpause",
  "showturtle",
  // Graphics (not vid_quality: its preset sets the cvars below with
  // Cvar_Set, as the player's own change, so they would be saved)
  "vid_dprcap",
  "vid_dynres",
  "gl_farclip",
  "gl_texture_anisotropy",
  "r_wateralpha",
  "r_lavaalpha",
  "r_slimealpha",
  "r_telealpha",
  "r_waterwarp",
  "r_dynamic",
  "gl_flashblend",
  "r_lerpmodels",
  "r_lerpmove",
  "gl_doubleeys",
  "r_shadows",
  "r_mirroralpha",
  "gl_cshiftpercent",
  "gl_cshiftpercent_contents",
  "gl_cshiftpercent_damage",
  "gl_cshiftpercent_bonus",
  "gl_cshiftpercent_powerup",
  "gl_polyblend",
  "gl_nocolors",
  "gl_picmip",
  "gl_max_size",
  "gl_playermip",
  // View & Camera (not scr_ofsx/y/z: single player only)
  "fov",
  "cl_gun_fovscale",
  "r_drawviewmodel",
  "v_gunkick",
  "v_kickpitch",
  "v_kickroll",
  "v_kicktime",
  "cl_bob",
  "cl_bobcycle",
  "cl_bobup",
  "cl_rollangle",
  "cl_rollspeed",
  "v_idlescale",
  "cl_maxpitch",
  "cl_minpitch",
  "v_centermove",
  "v_centerspeed",
  "chase_active",
  "chase_back",
  "chase_up",
  "chase_right",
  // Movement
  "cl_sidespeed",
  "cl_upspeed",
  "cl_yawspeed",
  "cl_pitchspeed",
  "cl_movespeedkey",
  "cl_anglespeedkey",
  // Mouse
  "m_filter",
  "in_rawmouse",
  "m_yaw",
  "m_forward",
  "m_side",
  // Controller
  "gp_look_yaw",
  "gp_look_pitch",
  "joy_deadzone_move",
  "joy_deadzone_look",
  "joy_outer_threshold_move",
  "joy_outer_threshold_look",
  "joy_exponent_move",
  "joy_exponent",
  "xr_snapturn",
  "xr_turnspeed",
  // Sound
  "ambient_level",
  "ambient_fade",
];

// The cvars ?cfg. may set that have no Advanced-page row, with their ranges.
// Ranges follow the C's own clamps or menu sliders where it has them
// (viewsize 30-120, volume 0-1, sensitivity's slider 1-11 widened for
// high-resolution mice), otherwise a range that covers every sensible value.
// Kept in step with the URL_SAFE flag by tests/core/console/trust_flags_test.js.
// A table kept in rows: deno fmt would split each entry
// deno-fmt-ignore
const OWN_CVARS: Readonly<Record<string, URLCfg_CvarSpec>> = {
  viewsize:           { type: "int", min: 30, max: 120 },
  gamma:              { type: "float", min: 0.5, max: 2 },
  contrast:           { type: "float", min: 1, max: 2 },
  crosshair:          { type: "int", min: 0, max: 2 },
  scr_crosshairscale: { type: "float", min: 0, max: 10 },
  r_particles:        { type: "int", min: 0, max: 2 },
  r_viewmodel_quake:  { type: "bool" },
  volume:             { type: "float", min: 0, max: 1 },
  bgmvolume:          { type: "float", min: 0, max: 1 },
  sensitivity:        { type: "float", min: 0.1, max: 30 },
  m_pitch:            { type: "float", min: -0.1, max: 0.1 },
  lookspring:         { type: "bool" },
  lookstrafe:         { type: "bool" },
  cl_alwaysrun:       { type: "bool" },
  cl_forwardspeed:    { type: "int", min: 100, max: 600 },
  cl_backspeed:       { type: "int", min: 100, max: 600 },
};

/** A menu row's range, as an allowlist entry (see MENU_CVARS) */
function URLCfg_SpecFromMenuRow(item: URLCfgMenuRow): URLCfg_CvarSpec {
  if (item.min !== undefined) {
    return { type: "float", min: item.min, max: item.max };
  }
  if (item.values !== undefined) {
    return {
      type: item.values.every(Number.isInteger) ? "int" : "float",
      min: Math.min(...item.values),
      max: Math.max(...item.values),
    };
  }
  return { type: "bool" };
}

function URLCfg_PopulateMenuCvars(
  table: Record<string, URLCfg_CvarSpec>,
  advancedPages: readonly URLCfgMenuPage[],
): void {
  const rows = new Map<string, URLCfgMenuRow>();
  for (const page of advancedPages) {
    for (const item of page.items) rows.set(item.cvar, item);
  }

  for (const name of MENU_CVARS) {
    const row = rows.get(name);
    // a renamed or removed row must not leave its cvar unchecked
    if (row === undefined) {
      throw new Error("url_config: no Advanced-page row for " + name);
    }
    table[name] = Object.freeze(URLCfg_SpecFromMenuRow(row));
  }
}

/**
 * The cvars ?cfg.<name>= may set: name to { type: "float" | "int" | "bool",
 * min, max }. Populated with OWN_CVARS at import and extended with MENU_CVARS
 * as soon as menu_cvars.ts registers advancedPages.
 */
export const URLCFG_CVARS: Record<string, URLCfg_CvarSpec> = Object.create(
  null,
);
for (const name of Object.keys(OWN_CVARS)) {
  URLCFG_CVARS[name] = Object.freeze({ ...OWN_CVARS[name] });
}
URLCfg_OnMenuPages((pages) => {
  URLCfg_PopulateMenuCvars(URLCFG_CVARS, pages);
});

/**
 * Parses one ?cfg. value for a cvar. Returns { value } (the string to give
 * Cvar_Set, rebuilt from the parsed number), or { error } saying why the value
 * was refused. A number outside the range is clamped, with { clamped: true }.
 */
export function URLCfg_ParseCvarValue(
  name: string,
  raw: string,
): URLCfg_CvarResult {
  if (!Object.hasOwn(URLCFG_CVARS, name)) {
    return { error: "not a setting a link may change" };
  }
  if (raw.length > URLCFG_MAX_VALUE_LENGTH) return { error: "value too long" };
  const spec = URLCFG_CVARS[name];
  if (spec.type === "bool") {
    if (raw === "0" || raw === "1") return { value: raw, clamped: false };
    return { error: "expected 0 or 1" };
  }

  if (DECIMAL.test(raw) === false) return { error: "expected a number" };
  const n = Number(raw);
  if (spec.type === "int" && Number.isInteger(n) === false) {
    return { error: "expected a whole number" };
  }
  const v = Math.min(spec.max, Math.max(spec.min, n));
  return { value: String(v), clamped: v !== n };
}

/** The range of a cvar's allowlist entry, in words, for console messages */
function URLCfg_Expected(name: string): string {
  const spec = URLCFG_CVARS[name];
  if (spec.type === "bool") return "0 or 1";
  return (spec.type === "int" ? "a whole number " : "a number ") +
    spec.min + " to " + spec.max;
}

/**
 * The ?cfg.<cvar>= parameters of params (a URLSearchParams): { cvars, messages }
 * where cvars is [[name, value]] in URL order (the last of a repeated name
 * wins) and messages says what was ignored or clamped.
 */
export function URLCfg_ParseCvars(
  params: URLSearchParams,
): { cvars: [string, string][]; messages: string[] } {
  const found = new Map<string, string>();
  const messages: string[] = [];
  let count = 0;
  for (const [key, raw] of params) {
    if (key.startsWith("cfg.") === false) continue;
    const name = key.slice(4);
    count++;
    if (count > URLCFG_MAX_CVARS) {
      if (count === URLCFG_MAX_CVARS + 1) {
        messages.push(
          "Ignoring cfg. parameters after the first " + URLCFG_MAX_CVARS,
        );
      }
      continue;
    }

    const result = URLCfg_ParseCvarValue(name, raw);
    if (result.error !== undefined) {
      messages.push(
        "Ignoring cfg." + name.slice(0, URLCFG_MAX_VALUE_LENGTH) + ' "' +
          raw.slice(0, URLCFG_MAX_VALUE_LENGTH) +
          '" (' + result.error + ")",
      );
      continue;
    }
    if (result.clamped === true) {
      messages.push(
        "cfg." + name + ' "' + raw + '" clamped to ' + result.value +
          " (expected " + URLCfg_Expected(name) + ")",
      );
    }
    found.delete(name); // a repeated name moves to its last position
    found.set(name, result.value);
  }
  return { cvars: [...found], messages };
}

// ?dpr=: a number (clamped to 0.5-4), 'native', or null when absent or
// invalid
function URLCfg_ParsePixelRatioValue(
  raw: string | null,
): number | "native" | null {
  if (raw === null) return null;
  if (raw.toLowerCase() === "native") return "native";
  if (raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(4, Math.max(0.5, value));
}

/** The ?dpr= override (vid.ts VID_GetPixelRatio): a number, 'native' or null */
export function URLCfg_PixelRatio(
  params: URLSearchParams,
): number | "native" | null {
  return URLCfg_ParsePixelRatioValue(params.get("dpr"));
}

/** The ?scale= render scale (vid.ts VID_Init): 0.25 to 1, 1 when absent */
export function URLCfg_RenderScale(params: URLSearchParams): number {
  // parseFloat(null) is NaN, as the absent case is here
  const raw = params.get("scale");
  const value = raw === null ? NaN : parseFloat(raw);
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0.25, value));
}

const RENDERER_BACKENDS = ["webgpu", "webgl"];

/** The ?renderer= backend override (vid.ts VID_Init): 'webgpu', 'webgl', or null (auto) */
export function URLCfg_Renderer(params: URLSearchParams): string | null {
  const raw = params.get("renderer");
  if (raw === null) return null;
  const lower = raw.toLowerCase();
  return RENDERER_BACKENDS.includes(lower) ? lower : null;
}

/**
 * What a ?game= value (null when absent) asks for: { dir, mission } as
 * URLCfg_Parse's game, or null when it is absent or not a name a link may
 * use. The intro page (src/platform/browser/intro.ts) reads ?game= through this
 * too.
 */
export function URLCfg_Game(gameArg: string | null): URLCfg_GameArg | null {
  if (gameArg === null) return null;
  // Mission packs match in any case, as in QuakeSpasm's q_strcasecmp
  const mission = gameArg.toLowerCase();
  if (Products_Get().missionPacks.includes(mission)) {
    return Object.freeze({ dir: mission, mission: true });
  }
  if (COM_GameDirIsValid(gameArg)) {
    return Object.freeze({ dir: gameArg, mission: false });
  }
  return null;
}

/**
 * Every ?game= that URLCfg_Game accepts, in order and each once: the
 * directories QSS's `game a b` takes. At most URLCFG_MAX_GAMES of them.
 */
export function URLCfg_Games(params: URLSearchParams): URLCfg_GameArg[] {
  const games: URLCfg_GameArg[] = [];
  for (const value of params.getAll("game")) {
    const game = URLCfg_Game(value);
    if (game === null) continue;
    const lower = game.dir.toLowerCase();
    if (games.some((g) => g.dir.toLowerCase() === lower)) continue;
    games.push(game);
    if (games.length === URLCFG_MAX_GAMES) break;
  }
  return games;
}

/**
 * Not in Quake. The search string a page built for a fork's game directory
 * starts with (game: the name web/build/bundle.js Client_GamePage
 * writes into its <meta name="icaro-game">, null for none): search with
 * ?base=icaro&game=<game> added when it names neither a base nor a game, so a
 * bare visit, a ?map= or a ?room= link plays that game; null when search
 * stays as it is. An explicit ?base= or ?game= still picks other content.
 * null too for a name ?game= wouldn't take as a game directory.
 */
export function URLCfg_DefaultGameSearch(
  search: string,
  game: string | null,
): string | null {
  const arg = URLCfg_Game(game);
  if (arg === null || arg.mission) return null;
  const params = new URLSearchParams(search);
  if (params.has("base") || params.has("game")) return null;
  params.set("base", "icaro");
  params.set("game", arg.dir);
  return "?" + params.toString();
}

/**
 * Whether ?launcher=1 asks for the launcher where a launch would skip it. Any
 * other value is ignored.
 */
export function URLCfg_Launcher(params: URLSearchParams): boolean {
  return params.get("launcher") === "1";
}

/**
 * Reads the page's URL parameters (search is location.search or a
 * URLSearchParams). Returns a frozen object:
 * - game: { dir, mission } or null. mission is true for -rogue, -hipnotic
 *   and -quoth.
 * - base: ?base= as written (null if absent); the intro page decides the
 *   base, and URLCfg_BaseDirs checks it.
 * - particles: the -particles count as a string, or null
 * - listen: null, "" (-listen alone) or the count as a string
 * - agent: "lockstep", "realtime" or null; map: a checked map name or null;
 * - serverWorker: ?serverworker= as true (1), false (0) or null
 *   skill: 0-3 (1 when absent or invalid)
 * - cvars: [[name, value]] from ?cfg. (URLCfg_ParseCvars)
 * - messages: what was ignored, for the console
 */
export function URLCfg_Parse(search: string | URLSearchParams): URLCfg_Config {
  const params = search instanceof URLSearchParams ?
    search :
    new URLSearchParams(search);
  const messages: string[] = [];

  const games = URLCfg_Games(params);
  for (const value of params.getAll("game").slice(0, URLCFG_MAX_GAMES)) {
    if (URLCfg_Game(value) !== null) continue;
    messages.push(
      'Ignoring game "' + value.slice(0, URLCFG_MAX_VALUE_LENGTH) +
        '" (expected a directory name: up to 32 letters, digits, _ and -,' +
        " not id1 or a base)",
    );
  }

  let particles = params.get("particles");
  if (
    particles !== null &&
    (PARTICLES_ARG.test(particles) === false ||
      Number(particles) > URLCFG_PARTICLES_MAX)
  ) {
    messages.push(
      'Ignoring particles "' + particles +
        '" (expected a whole number up to ' + URLCFG_PARTICLES_MAX + ")",
    );
    particles = null;
  }

  let listen = params.get("listen");
  if (listen !== null && listen !== "" && LISTEN_ARG.test(listen) === false) {
    messages.push('Ignoring listen "' + listen + '" (expected a player count)');
    listen = null;
  }

  const agentArg = params.get("agent");
  const agent = agentArg !== null && AGENT_MODES.includes(agentArg) ?
    agentArg :
    null;
  if (agentArg !== null && agent === null) {
    messages.push(
      'Ignoring agent "' + agentArg + '" (expected ' + AGENT_MODES.join(", ") +
        ")",
    );
  }

  const serverWorkerArg = params.get("serverworker");
  let serverWorker: boolean | null = null;
  if (serverWorkerArg !== null) {
    if (Object.hasOwn(SERVERWORKER_ARGS, serverWorkerArg)) {
      serverWorker = SERVERWORKER_ARGS[serverWorkerArg];
    } else {
      messages.push(
        'Ignoring serverworker "' +
          serverWorkerArg.slice(0, URLCFG_MAX_VALUE_LENGTH) +
          '" (expected 0 or 1)',
      );
    }
  }

  let map = params.get("map");
  if (map !== null && AGENT_MAP_ARG.test(map) === false) {
    messages.push(
      'Ignoring map "' + map + '" (expected letters, digits and _)',
    );
    map = null;
  }
  const skillArg = params.get("skill");
  const skill = skillArg !== null && SKILL_ARG.test(skillArg) ?
    Number(skillArg) :
    1;

  const dprArg = params.get("dpr");
  if (dprArg !== null && URLCfg_ParsePixelRatioValue(dprArg) === null) {
    messages.push(
      'Ignoring dpr "' + dprArg + '" (expected a number or native)',
    );
  }
  const scaleArg = params.get("scale");
  if (scaleArg !== null && !Number.isFinite(parseFloat(scaleArg))) {
    messages.push('Ignoring scale "' + scaleArg + '" (expected a number)');
  }
  const rendererArg = params.get("renderer");
  if (rendererArg !== null && URLCfg_Renderer(params) === null) {
    messages.push(
      'Ignoring renderer "' + rendererArg + '" (expected ' +
        RENDERER_BACKENDS.join(", ") + ")",
    );
  }

  const launcherArg = params.get("launcher");
  if (launcherArg !== null && URLCfg_Launcher(params) === false) {
    messages.push(
      'Ignoring launcher "' + launcherArg.slice(0, URLCFG_MAX_VALUE_LENGTH) +
        '" (expected 1)',
    );
  }

  const cfg = URLCfg_ParseCvars(params);
  messages.push(...cfg.messages);

  return Object.freeze({
    games: Object.freeze(games),
    base: params.get("base"),
    particles,
    listen,
    agent,
    serverWorker,
    map,
    skill,
    cvars: Object.freeze(cfg.cvars),
    messages: Object.freeze(messages),
  });
}

/**
 * The command line URLCfg_Parse's result stands for, as COM_InitArgv takes
 * it: [] when there is nothing to pass, otherwise "quake" and the flags.
 * withGame false leaves ?game= out (src/app/main.ts: the link asked for a pack of
 * id's data that this browser doesn't have, so LibreQuake plays without it).
 */
export function URLCfg_Argv(
  cfg: Pick<URLCfg_Config, "games" | "particles" | "listen">,
  withGame = true,
): string[] {
  const args: string[] = [];
  if (withGame === true) {
    // a pack's own flag mounts first, so after a mod it takes -game
    let flags = true;
    for (const { dir, mission } of cfg.games) {
      if (mission === false) flags = false;
      if (flags) args.push("-" + dir);
      else args.push("-game", dir);
    }
  }
  if (cfg.particles !== null) args.push("-particles", cfg.particles);
  if (cfg.listen === "") args.push("-listen");
  else if (cfg.listen !== null) args.push("-listen", cfg.listen);
  return args.length === 0 ? [] : ["quake", ...args];
}

/**
 * The directories for a base the intro page settled on (Intro_Gate's result):
 * { basedir, id1dir, message } where message is null, or says an unknown base
 * was ignored (and static/ is used, as for id's data).
 */
export function URLCfg_BaseDirs(base: string | null): URLCfg_Dirs {
  const productDirs = Products_Get().baseDirs;
  if (base !== null) {
    if (Object.hasOwn(productDirs, base)) {
      const basedir = productDirs[base];
      return { basedir, id1dir: basedir + "/id1", message: null };
    }
    if (Object.hasOwn(URLCFG_BASE_DIRS, base)) {
      const basedir = URLCFG_BASE_DIRS[base];
      return { basedir, id1dir: basedir + "/id1", message: null };
    }
  }
  return {
    basedir: "static",
    id1dir: "static",
    message: base === null ? null : 'Ignoring unknown base "' + base +
      '" (expected ' +
      [...Object.keys(productDirs), ...Object.keys(URLCFG_BASE_DIRS)].join(
        ", ",
      ) + ")",
  };
}

/**
 * The search string `game <dir>` reloads the page with (host_cmd.ts
 * Host_Game_f; dirs empty for id1 alone): the running base (Intro_Gate's, null
 * for id's data), so the intro page doesn't pick another, then ?game= and the
 * parameters of search that still apply, each only as URLCfg_Parse accepts it.
 * ?map=, ?skill=, ?room=, ?server= and ?transport= are dropped: they belong to
 * the game being left.
 */
export function URLCfg_GameSwitchSearch(
  search: string,
  base: string | null,
  dirs: readonly string[],
): string {
  const old = new URLSearchParams(search);
  const cfg = URLCfg_Parse(old);
  const productDirs = Products_Get().baseDirs;
  const knownBase = base !== null &&
    (Object.hasOwn(productDirs, base) || Object.hasOwn(URLCFG_BASE_DIRS, base));
  const out = new URLSearchParams();
  out.set("base", knownBase ? base : "id1");
  for (const dir of dirs) {
    const game = URLCfg_Game(dir);
    if (game !== null) out.append("game", game.dir);
  }

  if (cfg.particles !== null) out.set("particles", cfg.particles);
  if (cfg.listen !== null) out.set("listen", cfg.listen);
  if (cfg.agent !== null) out.set("agent", cfg.agent);
  if (cfg.serverWorker !== null) {
    out.set("serverworker", cfg.serverWorker ? "1" : "0");
  }
  const dpr = URLCfg_PixelRatio(old);
  if (dpr !== null) out.set("dpr", String(dpr));
  if (Number.isFinite(parseFloat(old.get("scale") ?? ""))) {
    out.set("scale", String(URLCfg_RenderScale(old)));
  }
  const renderer = URLCfg_Renderer(old);
  if (renderer !== null) out.set("renderer", renderer);
  if (old.get("sw") === "off") out.set("sw", "off"); // src/app/main.ts SW_Register
  for (const [name, value] of cfg.cvars) out.set("cfg." + name, value);

  return "?" + out.toString();
}

// ?server= and the map a server names: addresses and paths that come from
// someone else (a crafted link, a remote host), checked before the engine
// connects to them or fetches them (multiplayer-security.md, S7).

// A DNS label: letters, digits and hyphens, not at either end (RFC 1123)
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Whether hostname (lowercase, as URL parses it) is this machine or a private
 * network: localhost, *.localhost, 127.0.0.0/8, [::1], 10.0.0.0/8,
 * 172.16.0.0/12 or 192.168.0.0/16.
 */
function URLCfg_HostIsLocal(hostname: string): boolean {
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname === "[::1]") return true;
  const ip = IPV4.exec(hostname);
  if (ip === null) return false;
  const a = Number(ip[1]);
  const b = Number(ip[2]);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

/** Whether hostname is a public DNS name: two or more labels, a TLD that isn't all digits */
function URLCfg_HostIsDnsName(hostname: string): boolean {
  if (hostname.length > 253) return false;
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  if (labels.every((label) => DNS_LABEL.test(label)) === false) return false;
  return /^[0-9]+$/.test(labels[labels.length - 1]) === false;
}

/**
 * The lobby a page's ?server= names, as Sys_ParseLobbyURL returns it
 * ('https://host[:port]', or 'wss://host[:port]/path' or ws://), or null
 * when the link's lobby is refused. On top of Sys_ParseLobbyURL's syntax:
 * - the host is a public DNS name (two or more labels, no underscores) or
 *   this machine or a private network (URLCfg_HostIsLocal); not a public
 *   IP address or a single-label intranet name
 * - plain ws:// only to this machine or a private network (LAN play and
 *   local development); a public lobby needs wss://, https:// or wts://
 * This narrows what a crafted link can point at; it can't tell a hostile
 * lobby on a real domain from a friendly one.
 */
export function URLCfg_LobbyServer(raw: unknown): string | null {
  const lobby = Sys_ParseLobbyURL(raw);
  if (lobby === null) return null;
  let u;
  try {
    u = new URL(lobby);
  } catch {
    return null;
  }
  const hostname = u.hostname.toLowerCase();
  if (URLCfg_HostIsLocal(hostname)) return lobby;
  if (URLCfg_HostIsDnsName(hostname) === false) return null;
  return u.protocol === "ws:" ? null : lobby;
}

// SCR_ModalMessage draws 40 characters of a line and drops the rest
const LOBBY_PROMPT_WIDTH = 38;

/**
 * The yes/no question for NET_UnconfirmedLobby's lobby. The whole host is
 * shown, wrapped: a cut-off one could read as another's.
 */
export function URLCfg_LobbyPrompt(lobby: string): string {
  const host = new URL(lobby).host;
  let lines = "";
  for (let i = 0; i < host.length; i += LOBBY_PROMPT_WIDTH) {
    lines += host.slice(i, i + LOBBY_PROMPT_WIDTH) + "\n";
  }
  return "This link names its own lobby:\n\n" + lines +
    "\nConnect to it?\n";
}

// URLCfg_MapPathIsSafe is defined in sys.js and re-exported above.
