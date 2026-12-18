// Origin: Icaro
// Web-only addition: the browser page's URL parameters,
// read in one place. The C engine took these settings from its command line
// (-rogue, -game, -particles, -listen) and from autoexec.cfg; a URL can come
// from a shared link, so it is untrusted input (AGENTS.md). Every parameter
// here is checked against an explicit allowlist and parsed into a number or a
// fixed name; nothing a URL holds is ever concatenated into command text.
// URL parameters never bind keys, define aliases, run commands or scripts,
// connect to a server that isn't listed here or write files.
//
// The parameters:
//   ?game=<dir>          a mission pack (-rogue, -hipnotic, -quoth) or any
//                        other game directory (-game <dir>) whose name
//                        sys.ts comGameDirIsValid accepts
//   ?base=<name>         data layout (static/, rerelease, librequake, icaro)
//   ?particles=<n>       -particles <n>
//   ?listen[=<n>]        -listen [n]
//   ?agent=<mode>        attach the agent API (docs/design/agent-interface.md)
//   ?map=<name>          start this map, with ?skill=<0-3>: single player,
//                        or with ?listen a server for that many players
//   ?launcher=1          show the launcher (intro.ts) where it would be
//                        skipped; 1 is its only value and it loads nothing
//   ?dpr=<n|native>      the renderer's pixel ratio (video.ts)
//   ?scale=<n>           the 3D view's render scale (video.ts)
//   ?cfg.<cvar>=<value>  a URL_SAFE client setting (platform/trust.ts) with a
//                        check in URLCFG_CVARS, for this page load only:
//                        engine_start.ts sets it with cvarSetTransient, so it is
//                        never written to the saved config
//
// ?connect= names a game server to join, from the fixed list in
// urlCfgGameServer below; engine_start.ts joins it.
//
// Not read here: ?room= and ?server= (connection plumbing in
// sys.js, net/ and its drivers). urlCfgLobbyServer below is the
// check net/rooms.ts runs on ?server=, and urlCfgLobbyPrompt the question
// engine_start.ts asks before one that isn't the page's default is used
// (netUnconfirmedLobby). urlCfgMapPathIsSafe is the check parse/message.ts runs
// on the map a server names before fetching it, and urlCfgAssetPathIsSafe
// (sys.ts) the one on skybox and model names that are fetched.
//
// The design is docs/audit/multiplayer-security.md, "URL-param config
// design". Deliberate departures from it: no ?bind.<key>= (AGENTS.md: URL
// parameters never bind keys) and no ?cfg= shorthand (one form to check).
//
// Pure: no cvar, DOM or engine state, so it can be tested on its own. Its
// imports are pure tables and functions used only after import, so video.ts can
// import it without an import-cycle problem.

import { comGameDirIsValid, sysParseLobbyURL } from "../sys.ts";
import { productsGet } from "../ports/products_port.ts";
import {
  type URLCfgMenuPage,
  type URLCfgMenuRow,
} from "../ports/url_config_port.ts";

/** A ?cfg. allowlist entry: a cvar's value type and range */
type URLCfgCvarSpec =
  | { readonly type: "bool" }
  | {
    readonly type: "int" | "float";
    readonly min: number;
    readonly max: number;
  };

/** urlCfgParseCvarValue's result: the value to set, or why it was refused */
type URLCfgCvarResult =
  | { error: string; value?: undefined; clamped?: undefined }
  | { error?: undefined; value: string; clamped: boolean };

/** What ?game= asks for (urlCfgGame) */
interface URLCfgGameArg {
  readonly dir: string;
  /** true for -rogue, -hipnotic and -quoth */
  readonly mission: boolean;
}

/** urlCfgParse's result (see there) */
export interface URLCfgConfig {
  /** one per ?game=, in mount order */
  readonly games: readonly URLCfgGameArg[];
  readonly base: string | null;
  readonly particles: string | null;
  readonly listen: string | null;
  readonly agent: string | null;
  readonly map: string | null;
  readonly skill: number;
  readonly cvars: readonly (readonly [string, string])[];
  readonly messages: readonly string[];
}

/** urlCfgBaseDirs's result (see there) */
interface URLCfgDirs {
  basedir: string;
  /** the base's own game directory: id1, or Icaro's static/icaro/icaro */
  id1dir: string;
  message: string | null;
}

/**
 * Engine-owned ?base= names and their directories. ?base=icaro is Icaro's own
 * base (docs/base-content.md), a game directory of its own and no id1:
 * static/icaro/icaro/pak0.pak, with its mods beside it. Game-specific bases
 * (rerelease, librequake) come from productsGet().baseDirs. Without any of
 * them (?base=id1), id1's paks are static/pak*.pak and game directories are
 * static/<game>. The intro page (apps/web/src/intro.ts) picks the base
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

/** A plain decimal number: no hex, exponent, Infinity or empty string */
const DECIMAL = /^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;

/** At most this many ?cfg. parameters are read; the rest are ignored */
export const URLCFG_MAX_CVARS = 64;
/** A ?cfg. value longer than this is ignored without being parsed */
export const URLCFG_MAX_VALUE_LENGTH = 64;
// each ?game= is probed on the server, and a link is untrusted
const URLCFG_MAX_GAMES = 8;

// Which cvars a link may set is the URL_SAFE flag on each cvar
// (platform/trust.ts), and cvarSetTransient refuses any cvar without it.
// A link is read here before any cvar is registered, so these tables give
// each URL_SAFE cvar its value check by name, and a name with no check is
// refused. tests/platform/trust_flags_test.ts keeps the two declarations in step: a
// cvar in MENU_CVARS or OWN_CVARS must be URL_SAFE, and a URL_SAFE cvar must
// be in one of them.

/**
 * The cvars ?cfg. may set whose range comes from their row on the Options
 * menu's Advanced pages (cvars.ts), so the two stay in step. A slider row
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
  "hudstyle",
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
  // cvarSet, as the player's own change, so they would be saved)
  "vid_viewlimit",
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
// Kept in step with the URL_SAFE flag by tests/platform/trust_flags_test.ts.
// A table kept in rows: deno fmt would split each entry
// deno-fmt-ignore
const OWN_CVARS: Readonly<Record<string, URLCfgCvarSpec>> = {
  viewsize:           { type: "int", min: 30, max: 120 },
  gamma:              { type: "float", min: 0.5, max: 2 },
  contrast:           { type: "float", min: 1, max: 2 },
  crosshair:          { type: "int", min: 0, max: 2 },
  scr_crosshairscale: { type: "float", min: 0, max: 10 },
  r_particles:        { type: "int", min: 0, max: 2 },
  r_viewmodel_quake:  { type: "bool" },
  // no menu row: the gamma pass applies tints for 0, gl_cshiftpercent drops them
  gl_polyblend:       { type: "bool" },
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
function urlCfgSpecFromMenuRow(item: URLCfgMenuRow): URLCfgCvarSpec {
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

function urlCfgPopulateMenuCvars(
  table: Record<string, URLCfgCvarSpec>,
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
    table[name] = Object.freeze(urlCfgSpecFromMenuRow(row));
  }
}

/**
 * The cvars ?cfg.<name>= may set: name to { type: "float" | "int" | "bool",
 * min, max }. Populated with OWN_CVARS at import and extended with MENU_CVARS
 * when the page's compose.ts registers the menu's advancedPages, so a URL
 * parsed before then has its menu cvars refused.
 */
export const URLCFG_CVARS: Record<string, URLCfgCvarSpec> = Object.create(
  null,
);
for (const name of Object.keys(OWN_CVARS)) {
  URLCFG_CVARS[name] = Object.freeze({ ...OWN_CVARS[name] });
}
/** Adds the menu pages' cvars to the ones a link may set (URLCFG_CVARS). */
export function urlCfgAddMenuCvars(pages: readonly URLCfgMenuPage[]): void {
  urlCfgPopulateMenuCvars(URLCFG_CVARS, pages);
}

/**
 * Parses one ?cfg. value for a cvar. Returns { value } (the string to give
 * cvarSet, rebuilt from the parsed number), or { error } saying why the value
 * was refused. A number outside the range is clamped, with { clamped: true }.
 */
export function urlCfgParseCvarValue(
  name: string,
  raw: string,
): URLCfgCvarResult {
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
function urlCfgExpected(name: string): string {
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
function urlCfgParseCvars(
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

    const result = urlCfgParseCvarValue(name, raw);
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
          " (expected " + urlCfgExpected(name) + ")",
      );
    }
    found.delete(name); // a repeated name moves to its last position
    found.set(name, result.value);
  }
  return { cvars: [...found], messages };
}

// ?dpr=: a number (clamped to 0.5-4), 'native', or null when absent or
// invalid
function urlCfgParsePixelRatioValue(
  raw: string | null,
): number | "native" | null {
  if (raw === null) return null;
  if (raw.toLowerCase() === "native") return "native";
  if (raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(4, Math.max(0.5, value));
}

/** The ?dpr= override (video.ts vidGetPixelRatio): a number, 'native' or null */
export function urlCfgPixelRatio(
  params: URLSearchParams,
): number | "native" | null {
  return urlCfgParsePixelRatioValue(params.get("dpr"));
}

/** The ?scale= render scale (video.ts vidInit): 0.25 to 1, 1 when absent */
export function urlCfgRenderScale(params: URLSearchParams): number {
  // parseFloat(null) is NaN, as the absent case is here
  const raw = params.get("scale");
  const value = raw === null ? NaN : parseFloat(raw);
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0.25, value));
}

const RENDERER_BACKENDS = ["webgpu", "webgl"];

/** The ?renderer= backend override (video.ts vidInit): 'webgpu', 'webgl', or null (auto) */
export function urlCfgRenderer(params: URLSearchParams): string | null {
  const raw = params.get("renderer");
  if (raw === null) return null;
  const lower = raw.toLowerCase();
  return RENDERER_BACKENDS.includes(lower) ? lower : null;
}

/**
 * What a ?game= value (null when absent) asks for: { dir, mission } as
 * urlCfgParse's game, or null when it is absent or not a name a link may
 * use. The intro page (apps/web/src/intro.ts) reads ?game= through this
 * too.
 */
export function urlCfgGame(gameArg: string | null): URLCfgGameArg | null {
  if (gameArg === null) return null;
  // Mission packs match in any case, as in QuakeSpasm's q_strcasecmp
  const mission = gameArg.toLowerCase();
  if (productsGet().missionPacks.includes(mission)) {
    return Object.freeze({ dir: mission, mission: true });
  }
  if (comGameDirIsValid(gameArg)) {
    return Object.freeze({ dir: gameArg, mission: false });
  }
  return null;
}

/**
 * Every ?game= that urlCfgGame accepts, in order and each once: the
 * directories QSS's `game a b` takes. At most URLCFG_MAX_GAMES of them.
 */
export function urlCfgGames(params: URLSearchParams): URLCfgGameArg[] {
  const games: URLCfgGameArg[] = [];
  for (const value of params.getAll("game")) {
    const game = urlCfgGame(value);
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
 * starts with (game: the name tools/client-build/join.js Client_GamePage
 * writes into its <meta name="icaro-game">, null for none): search with
 * ?base=icaro&game=<game> added when it names neither a base nor a game, so a
 * bare visit, a ?map= or a ?room= link plays that game; null when search
 * stays as it is. An explicit ?base= or ?game= still picks other content.
 * null too for a name ?game= wouldn't take as a game directory.
 */
export function urlCfgDefaultGameSearch(
  search: string,
  game: string | null,
): string | null {
  const arg = urlCfgGame(game);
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
export function urlCfgLauncher(params: URLSearchParams): boolean {
  return params.get("launcher") === "1";
}

/**
 * Reads the page's URL parameters (search is location.search or a
 * URLSearchParams). Returns a frozen object:
 * - game: { dir, mission } or null. mission is true for -rogue, -hipnotic
 *   and -quoth.
 * - base: ?base= as written (null if absent); the intro page decides the
 *   base, and urlCfgBaseDirs checks it.
 * - particles: the -particles count as a string, or null
 * - listen: null, "" (-listen alone) or the count as a string
 * - agent: "lockstep", "realtime" or null; map: a checked map name or null;
 *   skill: 0-3 (1 when absent or invalid)
 * - cvars: [[name, value]] from ?cfg. (urlCfgParseCvars)
 * - messages: what was ignored, for the console
 */
export function urlCfgParse(search: string | URLSearchParams): URLCfgConfig {
  const params = search instanceof URLSearchParams ?
    search :
    new URLSearchParams(search);
  const messages: string[] = [];

  const games = urlCfgGames(params);
  for (const value of params.getAll("game").slice(0, URLCFG_MAX_GAMES)) {
    if (urlCfgGame(value) !== null) continue;
    messages.push(
      'Ignoring game "' + value.slice(0, URLCFG_MAX_VALUE_LENGTH) +
        '" (expected a directory name: up to 32 letters, digits, _, - and .,' +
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
  if (dprArg !== null && urlCfgParsePixelRatioValue(dprArg) === null) {
    messages.push(
      'Ignoring dpr "' + dprArg + '" (expected a number or native)',
    );
  }
  const scaleArg = params.get("scale");
  if (scaleArg !== null && !Number.isFinite(parseFloat(scaleArg))) {
    messages.push('Ignoring scale "' + scaleArg + '" (expected a number)');
  }
  const rendererArg = params.get("renderer");
  if (rendererArg !== null && urlCfgRenderer(params) === null) {
    messages.push(
      'Ignoring renderer "' + rendererArg + '" (expected ' +
        RENDERER_BACKENDS.join(", ") + ")",
    );
  }

  const launcherArg = params.get("launcher");
  if (launcherArg !== null && urlCfgLauncher(params) === false) {
    messages.push(
      'Ignoring launcher "' + launcherArg.slice(0, URLCFG_MAX_VALUE_LENGTH) +
        '" (expected 1)',
    );
  }

  const cfg = urlCfgParseCvars(params);
  messages.push(...cfg.messages);

  return Object.freeze({
    games: Object.freeze(games),
    base: params.get("base"),
    particles,
    listen,
    agent,
    map,
    skill,
    cvars: Object.freeze(cfg.cvars),
    messages: Object.freeze(messages),
  });
}

/**
 * The console commands a player's ?map= link runs: the map at that skill, in
 * single player. With listen (?listen= beside it) the game keeps the
 * maxplayers, deathmatch and coop it has, as `-listen <n> +map` does.
 * Throws on a name urlCfgParse would refuse, which could end the command.
 */
export function urlCfgMapCommands(
  map: string,
  skill: number,
  listen: boolean,
): string {
  if (AGENT_MAP_ARG.test(map) === false) throw new Error("bad map name");
  const single = listen ? "" : "maxplayers 1\ndeathmatch 0\ncoop 0\n";
  return "skill " + skill + "\n" + single + "map " + map + "\n";
}

/**
 * The command line urlCfgParse's result stands for, as comInitArgv takes
 * it: [] when there is nothing to pass, otherwise "quake" and the flags.
 * base is what the intro page settled on (introGate's result). When LibreQuake
 * stands in for id's data that this browser doesn't have, it plays without the
 * link's ?game=; id's mission packs never play over LibreQuake.
 */
export function urlCfgArgv(
  cfg: Pick<URLCfgConfig, "games" | "base" | "particles" | "listen">,
  base: string | null = cfg.base,
): string[] {
  const args: string[] = [];
  const standIn = base === "librequake" && cfg.base !== "librequake";
  // a pack's own flag mounts first, so after a mod it takes -game
  let flags = true;
  for (const { dir, mission } of cfg.games) {
    if (standIn || (mission && base === "librequake")) continue;
    if (mission === false) flags = false;
    if (flags) args.push("-" + dir);
    else args.push("-game", dir);
  }
  if (cfg.particles !== null) args.push("-particles", cfg.particles);
  if (cfg.listen === "") args.push("-listen");
  else if (cfg.listen !== null) args.push("-listen", cfg.listen);
  return args.length === 0 ? [] : ["quake", ...args];
}

/**
 * The directories for a base the intro page settled on (introGate's result):
 * { basedir, id1dir (the base's own game directory), message } where message is null, or says an unknown base
 * was ignored (and static/ is used, as for id's data).
 */
export function urlCfgBaseDirs(base: string | null): URLCfgDirs {
  const productDirs = productsGet().baseDirs;
  if (base !== null) {
    if (Object.hasOwn(productDirs, base)) {
      const basedir = productDirs[base];
      return { basedir, id1dir: basedir + "/id1", message: null };
    }
    if (Object.hasOwn(URLCFG_BASE_DIRS, base)) {
      // the engine's bases are their own game directories (virtual_fs.ts baseGameDir)
      const basedir = URLCFG_BASE_DIRS[base];
      return { basedir, id1dir: basedir + "/" + base, message: null };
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
 * The search string `game <dir>` reloads the page with (host/commands/game_switch.ts
 * hostGameF; dirs empty for id1 alone): the running base (introGate's, null
 * for id's data), so the intro page doesn't pick another, then ?game= and the
 * parameters of search that still apply, each only as urlCfgParse accepts it.
 * ?map=, ?skill=, ?room=, ?server= and ?connect= are dropped: they belong
 * to the game being left.
 */
export function urlCfgGameSwitchSearch(
  search: string,
  base: string | null,
  dirs: readonly string[],
): string {
  const old = new URLSearchParams(search);
  const cfg = urlCfgParse(old);
  const productDirs = productsGet().baseDirs;
  const knownBase = base !== null &&
    (Object.hasOwn(productDirs, base) || Object.hasOwn(URLCFG_BASE_DIRS, base));
  const out = new URLSearchParams();
  out.set("base", knownBase ? base : "id1");
  for (const dir of dirs) {
    const game = urlCfgGame(dir);
    if (game !== null) out.append("game", game.dir);
  }

  if (cfg.particles !== null) out.set("particles", cfg.particles);
  if (cfg.listen !== null) out.set("listen", cfg.listen);
  if (cfg.agent !== null) out.set("agent", cfg.agent);
  const dpr = urlCfgPixelRatio(old);
  if (dpr !== null) out.set("dpr", String(dpr));
  if (Number.isFinite(parseFloat(old.get("scale") ?? ""))) {
    out.set("scale", String(urlCfgRenderScale(old)));
  }
  const renderer = urlCfgRenderer(old);
  if (renderer !== null) out.set("renderer", renderer);
  if (old.get("sw") === "off") out.set("sw", "off"); // apps/web/src/main.ts swRegister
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
 * Whether hostname (lowercase, as URL parses it) is this machine: localhost,
 * *.localhost, 127.0.0.0/8 or [::1].
 */
function urlCfgHostIsLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname === "[::1]" || IPV4.exec(hostname)?.[1] === "127";
}

/**
 * Whether hostname is this machine (urlCfgHostIsLoopback) or a private
 * network: 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16.
 */
function urlCfgHostIsLocal(hostname: string): boolean {
  if (urlCfgHostIsLoopback(hostname)) return true;
  const ip = IPV4.exec(hostname);
  if (ip === null) return false;
  const a = Number(ip[1]);
  const b = Number(ip[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

/** Whether hostname is a public DNS name: two or more labels, a TLD that isn't all digits */
function urlCfgHostIsDnsName(hostname: string): boolean {
  if (hostname.length > 253) return false;
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  if (labels.every((label) => DNS_LABEL.test(label)) === false) return false;
  return /^[0-9]+$/.test(labels[labels.length - 1]) === false;
}

/**
 * The lobby a page's ?server= names, as sysParseLobbyURL returns it
 * ('wss://host[:port]/path', or ws://), or null
 * when the link's lobby is refused. On top of sysParseLobbyURL's syntax:
 * - the host is a public DNS name (two or more labels, no underscores) or
 *   this machine or a private network (urlCfgHostIsLocal); not a public
 *   IP address or a single-label intranet name
 * - plain ws:// only to this machine or a private network (LAN play and
 *   local development); a public lobby needs wss://
 * This narrows what a crafted link can point at; it can't tell a hostile
 * lobby on a real domain from a friendly one.
 */
export function urlCfgLobbyServer(raw: unknown): string | null {
  const lobby = sysParseLobbyURL(raw);
  if (lobby === null) return null;
  let u;
  try {
    u = new URL(lobby);
  } catch {
    return null;
  }
  const hostname = u.hostname.toLowerCase();
  if (urlCfgHostIsLocal(hostname)) return lobby;
  if (urlCfgHostIsDnsName(hostname) === false) return null;
  return u.protocol === "ws:" ? null : lobby;
}

/**
 * The game server a page's ?connect= names, as sysParseLobbyURL returns it, or
 * null when the link's server is refused: it must be one of official, the
 * addresses in apps/web/src/official_servers.ts. A page on this machine
 * (pageHostname, as location.hostname) may also join a server on this machine
 * or a private network, to try one out.
 */
export function urlCfgGameServer(
  raw: unknown,
  pageHostname: string,
  official: readonly string[],
): string | null {
  const server = sysParseLobbyURL(raw);
  if (server === null) return null;
  if (official.includes(server)) return server;
  return urlCfgHostIsLoopback(pageHostname) &&
      urlCfgHostIsLocal(new URL(server).hostname) ?
    server :
    null;
}

// scrModalMessage draws 40 characters of a line and drops the rest
const LOBBY_PROMPT_WIDTH = 38;

/**
 * The yes/no question for netUnconfirmedLobby's lobby. The whole host is
 * shown, wrapped: a cut-off one could read as another's.
 */
export function urlCfgLobbyPrompt(lobby: string): string {
  const host = new URL(lobby).host;
  let lines = "";
  for (let i = 0; i < host.length; i += LOBBY_PROMPT_WIDTH) {
    lines += host.slice(i, i + LOBBY_PROMPT_WIDTH) + "\n";
  }
  return "This link names its own lobby:\n\n" + lines +
    "\nConnect to it?\n";
}
