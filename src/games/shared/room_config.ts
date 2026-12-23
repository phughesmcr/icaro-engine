// Origin: Icaro
//
// Room config limits, validation and join codes, for the lobby
// (apps/lobby/) and the game server (apps/room-server/). Pure functions with no
// Deno or Worker APIs, so both can import this file.

import {
  BROWSER_HOST_MAX_PLAYERS,
  ROOM_MAX_PLAYERS,
} from "../../platform/player_limits.ts";

/** Players a dedicated room takes (platform/player_limits.ts) */
export const MAX_PLAYERS_LIMIT = ROOM_MAX_PLAYERS;
export const DEFAULT_MAX_PLAYERS = 4;
export const DEFAULT_MAP = "start";
export const DEFAULT_HOST_NAME = "Player";
export const MAX_HOST_NAME_BYTES = 32;
export const MAX_MAP_NAME_LENGTH = 32;

/** Join-code characters: no 0, O, 1 or I, which are easily confused. */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * A code of bytes.length characters from ROOM_CODE_ALPHABET, one per byte;
 * bytes defaults to length fresh crypto-random bytes. 256 is a multiple of
 * the alphabet's 32, so taking each byte modulo 32 has no bias.
 */
export function Room_RandomCode(
  length: number,
  bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(length)),
): string {
  let code = "";
  for (let i = 0; i < length; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Clamp a requested player limit to an integer in 1..BROWSER_HOST_MAX_PLAYERS:
 * the lobby lists rooms that browsers host, and those are smaller than a
 * dedicated room (MAX_PLAYERS_LIMIT). Non-numeric input gets the default.
 */
export function Room_ClampMaxPlayers(value: unknown): number {
  const n = typeof value === "number" ?
    value :
    typeof value === "string" ?
    Number(value) :
    NaN;
  if (Number.isFinite(n) === false) return DEFAULT_MAX_PLAYERS;
  const i = Math.floor(n);
  if (i < 1) return 1;
  if (i > BROWSER_HOST_MAX_PLAYERS) return BROWSER_HOST_MAX_PLAYERS;
  return i;
}

/** A game option a client may request (GAME_OPTION_RANGES). */
export type GameOptionName =
  | "coop"
  | "teamplay"
  | "skill"
  | "fraglimit"
  | "timelimit";

/** Requested game options after Room_SanitizeGameOptions. */
export type GameOptions = Partial<Record<GameOptionName, number>>;

/**
 * Game options a client may request for a new room: the Game Options menu's
 * rows (WinQuake/menu.c M_GameOptions_Key). Each field maps to the cvar of
 * the same name, and each range is the one that menu allows.
 */
export const GAME_OPTION_RANGES: Readonly<
  Record<GameOptionName, readonly [number, number]>
> = {
  coop: [0, 1],
  teamplay: [0, 2], // 0..6 under Rogue (menu.c: count = rogue ? 6 : 2)
  skill: [0, 3],
  fraglimit: [0, 100],
  timelimit: [0, 60],
};

/**
 * Whether a room runs Rogue (Dissolution of Eternity): -rogue, or -game rogue,
 * in any case. Rogue widens teamplay's range (GAME_OPTION_RANGES).
 */
export function Room_IsRogue(
  gameFlags: readonly string[],
  gameDir: string | null,
): boolean {
  return gameFlags.includes("-rogue") ||
    (gameDir !== null && gameDir.toLowerCase() === "rogue");
}

/**
 * Whitelist and clamp a client's requested game options. Only the known
 * fields are read, only finite numbers are accepted (truncated to integers
 * and clamped to the menu's range); anything else is dropped so the room
 * keeps its default for that cvar. Returns undefined when nothing valid was
 * requested, so a request without options behaves as before. `rogue` widens
 * teamplay to Rogue's range.
 */
export function Room_SanitizeGameOptions(
  value: unknown,
  rogue = false,
): GameOptions | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: GameOptions = {};
  let any = false;
  const keys = Object.keys(GAME_OPTION_RANGES) as GameOptionName[];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(value, key) === false) continue;
    const n = (value as Record<string, unknown>)[key];
    if (typeof n !== "number" || Number.isFinite(n) === false) continue;
    let max = GAME_OPTION_RANGES[key][1];
    if (key === "teamplay" && rogue === true) max = 6;
    // + 0 turns -0 into 0
    out[key] =
      Math.max(GAME_OPTION_RANGES[key][0], Math.min(max, Math.trunc(n))) + 0;
    any = true;
  }
  return any ? out : undefined;
}

/**
 * Strip control characters, collapse whitespace and cap at
 * MAX_HOST_NAME_BYTES of UTF-8 (without splitting a code point).
 */
export function Room_SanitizeHostName(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_HOST_NAME;
  // deno-lint-ignore no-control-regex
  let name = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "")
    .replace(/\s+/g, " ").trim();
  const encoder = new TextEncoder();
  if (encoder.encode(name).length > MAX_HOST_NAME_BYTES) {
    let out = "";
    let bytes = 0;
    for (const ch of name) {
      const len = encoder.encode(ch).length;
      if (bytes + len > MAX_HOST_NAME_BYTES) break;
      out += ch;
      bytes += len;
    }
    name = out.trim();
  }
  return name.length > 0 ? name : DEFAULT_HOST_NAME;
}

/**
 * Map names may only contain [A-Za-z0-9_] and be at most
 * MAX_MAP_NAME_LENGTH long. Returns null if the name is invalid.
 */
export function Room_SanitizeMapName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MAX_MAP_NAME_LENGTH) return null;
  if (/^[A-Za-z0-9_]+$/.test(value) === false) return null;
  return value;
}
