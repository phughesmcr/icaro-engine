// Origin: Icaro; WinQuake/sys.h; WinQuake/sys_win.c; QW/client/sys_win.c
// system interface (browser)

import { conDebugPort } from "./ports/condebug_port.ts";

/**
 * Fatal engine error thrown by `sysError` in the browser (the server exits
 * instead). Marked with `sysError = true` so `host_guard.ts` can let it unwind.
 * `name` stays `"Error"` for exact `String(e)` compatibility.
 */
export class SysError extends Error {
  /** Discriminator tag recognized by `sysIsFatalError`. */
  readonly sysError = true as const;
}

/** Console print callback signature (`conPrintf` / `conDPrintf`). */
export type PrintFn = (fmt: string, ...args: unknown[]) => void;
type ErrorDisplayFn = (message: string) => void;
type ClockFn = () => number;

// SYSTEM IO

/** @see WinQuake/sys_win.c Sys_Init */
export function sysInit(): void {
  console.log("Icaro Engine initializing...");
}

let _errorDisplay: ErrorDisplayFn | null = null;

/** Registers a platform-specific fatal error display hook (error_display.ts). */
export function sysSetErrorDisplay(fn: ErrorDisplayFn | null): void {
  _errorDisplay = fn;
}

/** The fatal error hook, for tools/wiring_snapshot.ts. */
export function sysErrorDisplayHook(): ErrorDisplayFn | null {
  return _errorDisplay;
}

/** @see WinQuake/sys_win.c Sys_Error */
export function sysError(format: string, ...args: unknown[]): never {
  // As C's vsprintf, except that a lone message is left as it is
  const error = _formatPrintf(format, args);
  console.error("Sys_Error: " + error);

  if (_errorDisplay !== null) {
    _errorDisplay(error);
  }

  // Web addition: marked, so a catch that keeps the engine going
  // (host_guard.ts) can let this one through
  throw new SysError(error);
}

// CONSOLE PRINT HOOKS (step 12: breaks the cmd/common/cvar/pak cycle)
let _conPrintf: PrintFn | null = null;
let _conDPrintf: PrintFn | null = null;

/** Registers real conPrintf / conDPrintf implementations (console.ts). */
export function sysSetConPrintFunctions(
  printf: PrintFn | null,
  dprintf: PrintFn | null,
): void {
  _conPrintf = printf;
  _conDPrintf = dprintf;
}

/** Prints via the registered console printer, falling back to sysPrintf. */
export function sysConPrintf(fmt: string, ...args: unknown[]): void {
  if (_conPrintf !== null) {
    _conPrintf(fmt, ...args);
  } else {
    const logSink = conDebugPort.sink;
    if (logSink !== null) logSink(_formatPrintf(fmt, args));
    sysPrintf(fmt, ...args);
  }
}

/** Debug-prints via the registered console printer when available. */
export function sysConDPrintf(fmt: string, ...args: unknown[]): void {
  if (_conDPrintf !== null) {
    _conDPrintf(fmt, ...args);
  }
}

// PREFERRED LANGUAGES HOOK (avoids raw navigator access in a loc module)
let _preferredLanguagesProvider: (() => readonly string[]) | null = null;

export function sysSetPreferredLanguagesProvider(
  fn: (() => readonly string[]) | null,
): void {
  _preferredLanguagesProvider = fn;
}

export function sysGetPreferredLanguages(): readonly string[] {
  if (_preferredLanguagesProvider !== null) {
    return _preferredLanguagesProvider();
  }
  if (
    typeof globalThis.navigator !== "undefined" &&
    Array.isArray(globalThis.navigator.languages)
  ) {
    return globalThis.navigator.languages;
  }
  return [];
}

// PATH VALIDATORS (shared by args.ts, url_config.ts, parse/message.ts)

const MAX_QPATH_LIMIT = 64;

/**
 * Names a game directory may not have, in any case: id1 is the base game,
 * and the others are the folders beside the game directories in static/.
 */
export const COM_RESERVED_GAMEDIRS: readonly string[] = Object.freeze([
  "id1",
  "rerelease",
  "librequake",
  "icaro",
  "music",
  "screenshots",
  "splash",
]);

/** A game directory's name, without the reserved names (comGameDirIsValid). */
export const COM_GAMEDIR_NAME =
  /^[A-Za-z0-9_](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){0,31}$/;

/**
 * Web-only rule for a game directory's name (-game, the servers' -game and
 * the browser's ?game=): 1 to 32 ASCII letters, digits, _, - and ., not
 * starting with - or ., with each . followed by a character other than . (so
 * no .., and no trailing . that Windows would drop), and not a name in
 * COM_RESERVED_GAMEDIRS. QuakeSpasm's COM_InitFilesystem refuses only a path
 * (.., /, \ or :), so releases name their folders `alk1.2`; this allowlist is
 * narrower on purpose, since the name reaches URLs and storage keys.
 * @see QuakeSpasm Quake/common.c COM_InitFilesystem
 */
export function comGameDirIsValid(name: unknown): name is string {
  return typeof name === "string" &&
    COM_GAMEDIR_NAME.test(name) &&
    COM_RESERVED_GAMEDIRS.includes(name.toLowerCase()) === false;
}

const MAP_PATH =
  /^maps\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.bsp$/i;

/**
 * Whether a world model name a server sent (serverinfo's first model
 * precache, "maps/<name>.bsp") is safe to fetch or read when this client
 * doesn't have it yet.
 */
export function urlCfgMapPathIsSafe(name: unknown): name is string {
  return typeof name === "string" && name.length < MAX_QPATH_LIMIT &&
    MAP_PATH.test(name);
}

// A backslash is a slash to the URL parser, '%' can spell "..", ':' starts a
// scheme, '?' and '#' end the path, and the parser drops control characters
const ASSET_PATH_FORBIDDEN = /[\\:%?#\p{Cc}]/u;

/**
 * Whether a name that a map or a server gave (a skybox, a model) is safe to
 * put in the path of a file this client fetches or reads: a relative path
 * with no "." or ".." segment, no scheme and no other origin. Wider than
 * urlCfgMapPathIsSafe, since mods name these files freely.
 */
export function urlCfgAssetPathIsSafe(name: string): boolean {
  if (ASSET_PATH_FORBIDDEN.test(name)) return false;
  return name.split("/").every((segment) =>
    segment !== "" && segment !== "." && segment !== ".."
  );
}

/** True for what sysError throws (the browser's; the server's exits). */
export function sysIsFatalError(error: unknown): error is SysError {
  return error instanceof SysError;
}

// LOBBY ADDRESS (web only, no C counterpart)
//
// The page's ?server= parameter names the multiplayer lobby. It comes from a
// link anyone can craft, and the menus and the auto-join turn it into a
// `connect "..."` line for the command buffer, so it is checked here: a `"`
// would end the quoted argument, and a `;` or newline would start a new
// command.

export const SYS_DEFAULT_LOBBY = "https://localhost:4433";

// A hostname after URL parsing (lowercase, IDN as punycode), or an IPv6 literal.
const _lobbyHostPattern = /^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+$|^\[[0-9a-f:.]+\]$/;
// Anything that could end a quoted argument or a command line.
const _unsafeCommandChars = /["';\\\s\p{Cc}]/u;
// A WebSocket lobby's path (e.g. the tunnel's /mp): plain segments only.
const _lobbyPathPattern = /^(?:\/[A-Za-z0-9._~-]+)*\/?$/;

/**
 * Returns raw as 'https://host[:port]' if it names a lobby: an https://, wts://
 * or wt:// URL (or a bare host[:port]) with no user info, path, query or
 * fragment. A WebSocket lobby (websocket.ts) may also be a ws:// or
 * wss:// URL with a path of plain segments, returned as
 * 'wss://host[:port]/path' (or ws://) without a trailing slash. Returns null
 * for anything else.
 */
export function sysParseLobbyURL(raw: unknown): string | null {
  if (
    typeof raw !== "string" || raw.length === 0 || _unsafeCommandChars.test(raw)
  ) {
    return null;
  }

  let url = raw;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
  if (scheme !== null && /^wss?$/i.test(scheme[1])) {
    return _sysParseWebSocketLobbyURL(raw);
  }
  if (scheme === null) {
    url = "https://" + url;
  } else if (/^(?:https|wts?)$/i.test(scheme[1])) {
    url = "https://" + url.substring(scheme[0].length);
  } else {
    return null;
  }

  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }

  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") {
    return null;
  }
  if (u.pathname !== "/" || u.search !== "" || u.hash !== "") {
    return null;
  }
  if (_lobbyHostPattern.test(u.hostname) === false) {
    return null;
  }

  return "https://" + u.host;
}

function _sysParseWebSocketLobbyURL(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }

  if (
    (u.protocol !== "wss:" && u.protocol !== "ws:") || u.username !== "" ||
    u.password !== ""
  ) {
    return null;
  }
  if (
    u.search !== "" || u.hash !== "" ||
    _lobbyPathPattern.test(u.pathname) === false
  ) {
    return null;
  }
  if (_lobbyHostPattern.test(u.hostname) === false) {
    return null;
  }

  return u.protocol + "//" + u.host + u.pathname.replace(/\/+$/, "");
}

/**
 * True when s can be quoted into a command line as one argument: no quote,
 * semicolon, backslash, whitespace or control character.
 */
export function sysCommandArgIsSafe(s: unknown): s is string {
  return typeof s === "string" && _unsafeCommandChars.test(s) === false;
}

/**
 * The lobby named by the page's ?server= parameter, as 'https://host[:port]'.
 * SYS_DEFAULT_LOBBY when there is none, and null when it is not a valid lobby
 * address (callers refuse to connect rather than fall back to localhost).
 */
export function sysLobbyURL(): string | null {
  const server = new URLSearchParams(globalThis.location.search).get("server");
  if (server === null || server === "") {
    return SYS_DEFAULT_LOBBY;
  }
  return sysParseLobbyURL(server);
}

/**
 * The argument for a `connect` command: 'wts://host[:port]' for lobby (a
 * sysLobbyURL result), with the port replaced by port when it is not null and
 * '?room=<id>' added when roomId is not null. The room id is percent-encoded.
 * Returns null if lobby or port is invalid, so the caller never quotes an
 * unchecked string into the command buffer.
 */
export function sysConnectURL(
  lobby: unknown,
  roomId: string | number | null,
  port: number | null,
): string | null {
  const host = sysParseLobbyURL(lobby);
  if (host === null) {
    return null;
  }

  const u = new URL(host);
  if (port !== null) {
    if (Number.isInteger(port) === false || port < 1 || port > 65535) {
      return null;
    }
    u.port = String(port);
  }

  let connectUrl = "wts://" + u.host;
  if (roomId !== null) {
    const params = new URLSearchParams();
    params.set("room", String(roomId));
    connectUrl += "?" + params.toString();
  }

  // URLSearchParams percent-encodes every character that matters here; this
  // is a last check that nothing can end the quoted argument.
  if (_unsafeCommandChars.test(connectUrl)) {
    return null;
  }
  return connectUrl;
}

/**
 * The page URL to put in the address bar: room= when roomId is given, and
 * game=, server= and transport= kept from the current URL, since whoever opens
 * a shared link needs the same mission pack, lobby and transport. server= is
 * kept only when it is a valid lobby address, and transport= only when it is
 * ws or wt. Other parameters are dropped.
 */
export function sysPageURL(roomId?: string | null): string {
  const params = new URLSearchParams();
  if (roomId !== null && roomId !== undefined && roomId !== "") {
    params.set("room", roomId);
  }
  const current = new URLSearchParams(globalThis.location.search);
  for (const game of current.getAll("game")) params.append("game", game);
  const server = current.get("server");
  if (server !== null && sysParseLobbyURL(server) !== null) {
    params.set("server", server);
  }
  const transport = current.get("transport");
  if (transport === "ws" || transport === "wt") {
    params.set("transport", transport);
  }
  const query = params.toString();
  return globalThis.location.origin + globalThis.location.pathname +
    (query.length > 0 ? "?" + query : "");
}

// Connections and refused joins don't come this way: join_log.ts
const _quietLogAllowPatterns: readonly RegExp[] = [
  /^Game module: /,
  /^Warning: no game module /,
  /^Client .*(connected|removed)\b/,
  /^Spawning server for map:/,
  /^SpawnServer:/,
  /^Server initialized!/,
  /^Room .* idle for /,
  /^Host_ServerFrame error:/,
  /^SV_ReadClientMessage:/,
  /^Unhandled promise rejection:/,
  /^WebTransport server listening /,
  /^WebSocket server listening /,
  /^WebTransport server driver initialized/,
  /^NET_Init complete/,
  /^\[Heartbeat\]/,
  /^Host_Error/,
  /^Failed to start WebTransport listener/,
  /^Room .* (shutting down|exiting)/,
  / is flooding moves; ignoring the excess$/,
];

function _isDenoRuntime(): boolean {
  return typeof Deno !== "undefined" && Deno.version != null;
}

function _formatPrintf(fmt: unknown, args: readonly unknown[]): string {
  if (args.length === 0) return String(fmt);

  let result = String(fmt);
  let index = 0;
  result = result.replace(/%[sdif]/g, () => {
    if (index >= args.length) return "";
    return String(args[index++]);
  });

  if (index < args.length) {
    result += " " + args.slice(index).map(String).join(" ");
  }

  return result;
}

function _shouldPrintLine(line: string): boolean {
  if (_isDenoRuntime() !== true) return true;

  const quietLogs = (globalThis as { __ICARO_QUIET_LOGS?: unknown })
    .__ICARO_QUIET_LOGS === true;
  if (quietLogs !== true) return true;

  const trimmed = line.trim();
  if (trimmed.length === 0) return false;

  for (const pattern of _quietLogAllowPatterns) {
    if (pattern.test(trimmed)) return true;
  }

  return false;
}

/** @see WinQuake/sys_win.c Sys_Printf */
export function sysPrintf(fmt: string, ...args: unknown[]): void {
  const line = _formatPrintf(fmt, args);
  if (_shouldPrintLine(line) !== true) return;
  // console.log adds its own newline, so drop the one the caller ended with
  console.log(line.endsWith("\n") ? line.slice(0, -1) : line);
}

// DETERMINISM HOOKS
//
// Not in id's C. A lockstep driver (an agent, an RL environment, a bug-report
// replay) needs a run to be reproducible from a seed and an action log, so the
// clock and the server's gameplay randomness can be put under its control.
// Both are opt-in: with neither set, behaviour is unchanged.

let _clockOverride: ClockFn | null = null;

/**
 * Makes sysFloatTime and sysDoubleTime return fn() (seconds) instead of the
 * wall clock; null restores the wall clock. A lockstep driver keeps its own
 * time and passes the matching frame time to hostFrame.
 */
export function sysSetClockOverride(fn: ClockFn | null): void {
  if (fn !== null && typeof fn !== "function") {
    throw new TypeError("Sys_SetClockOverride: expected a function or null");
  }
  _clockOverride = fn;
}

/** @see WinQuake/sys_win.c Sys_FloatTime */
export function sysFloatTime(): number {
  if (_clockOverride !== null) {
    return _clockOverride();
  }
  return performance.now() / 1000.0;
}

/** @see QW/client/sys_win.c Sys_DoubleTime */
export function sysDoubleTime(): number {
  if (_clockOverride !== null) {
    return _clockOverride();
  }
  return performance.now() / 1000.0;
}

// sfc32 state (four 32-bit words); _randomSeeded false means Math.random
let _randomSeeded = false;
let _randA = 0, _randB = 0, _randC = 0, _randD = 0;

/**
 * Server-side gameplay randomness, 0 <= num < 1: QuakeC random() (pfRandom)
 * and monster chase moves (svNewChaseDir, svMoveToGoal).
 *
 * Deliberate deviation: Quake drew these from the C library's rand(), which
 * nothing outside the engine could seed. The port used Math.random; it still
 * does unless sysSetRandomSeed has been called. Math.random is looked up on
 * each call, so code that swaps it (tools/bench) still controls the default.
 */
export function sysRandom(): number {
  if (_randomSeeded !== true) {
    return Math.random();
  }

  // sfc32 (Chris Doty-Humphrey's Small Fast Counting generator)
  const t = (_randA + _randB | 0) + _randD | 0;
  _randD = _randD + 1 | 0;
  _randA = _randB ^ _randB >>> 9;
  _randB = _randC + (_randC << 3) | 0;
  _randC = _randC << 21 | _randC >>> 11;
  _randC = _randC + t | 0;
  return (t >>> 0) / 4294967296;
}

/**
 * Seeds sysRandom with a 32-bit integer (other numbers are truncated to one);
 * null goes back to Math.random. The same seed gives the same sequence.
 */
export function sysSetRandomSeed(seed: number | null): void {
  if (seed === null) {
    _randomSeeded = false;
    return;
  }

  if (typeof seed !== "number" || Number.isFinite(seed) !== true) {
    throw new TypeError("Sys_SetRandomSeed: expected a finite number or null");
  }

  // splitmix32 spreads the seed over the state, so nearby seeds diverge
  let s = seed | 0;
  const next = (): number => {
    s = s + 0x9e3779b9 | 0;
    let z = s;
    z = Math.imul(z ^ z >>> 16, 0x21f0aaad);
    z = Math.imul(z ^ z >>> 15, 0x735a2d97);
    return z ^ z >>> 15;
  };

  _randA = next();
  _randB = next();
  _randC = next();
  _randD = 1;
  _randomSeeded = true;

  // discard the first outputs, as sfc32's reference seeding does
  for (let i = 0; i < 12; i++) {
    sysRandom();
  }
}
