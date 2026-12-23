// Origin: Icaro
// The engine's half of a game's icaro.json (docs/design/shipping-a-game.md):
// what the engine takes from the file the build puts in the game's last pak.
// The values are untrusted: each is checked here, and a bad one is left out,
// whatever else the file holds. The build checks the whole file
// (tools/client-build/game_settings.js). The page's half, its name and lobby,
// never comes from a pak (page_settings.ts). Pure; read through
// src/fs/game_settings.ts.

import { ROOM_MAX_PLAYERS } from "./player_limits.ts";

/** The settings file's name. */
export const GAME_SETTINGS_FILE = "icaro.json";

/**
 * Whether value can be a first map: what `map` takes and a lobby accepts for a
 * room (games/shared/room_config.ts Room_SanitizeMapName).
 */
export function gameSettingsIsMapName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value);
}

/** The most players a game's players.max may name: a dedicated room's limit. */
export const GAME_SETTINGS_MAX_PLAYERS = ROOM_MAX_PLAYERS;
export const GAME_SETTINGS_ROOM_TYPES = ["coop", "deathmatch"] as const;
/** The room menu's rows a game can leave out, by their cvars' names. */
export const GAME_SETTINGS_ROOM_ROWS = [
  "teamplay",
  "fraglimit",
  "timelimit",
] as const;

/** The most touch buttons a game adds: as many as a player's own layout may. */
export const GAME_SETTINGS_TOUCH_BUTTONS = 8;
/** The longest touch button label: a custom button's (touch_layout.ts). */
export const GAME_SETTINGS_TOUCH_LABEL = 6;
/** The highest impulse a button sends: the impulse byte of a move. */
export const GAME_SETTINGS_IMPULSE_MAX = 255;
/** The highest client stat a button can follow (MAX_CL_STATS - 1). */
export const GAME_SETTINGS_STAT_MAX = 255;

/** A touch button of the game's: its label, and the impulse a tap sends. */
export interface GameTouchButton {
  label: string;
  impulse: number;
  /** shown only while this client stat is nonzero; null: always */
  stat: number | null;
}

export type GameRoomType = (typeof GAME_SETTINGS_ROOM_TYPES)[number];
export type GameRoomRow = (typeof GAME_SETTINGS_ROOM_ROWS)[number];

/** What the engine takes from icaro.json; null where the file gives nothing. */
export interface GameSettings {
  firstMap: string | null;
  /** a room's most players: the menu's first choice, and its limit */
  players: { default: number | null; max: number | null };
  /** a room's first game type, and the menu rows it leaves out */
  rooms: { type: GameRoomType | null; hide: readonly GameRoomRow[] };
  /** the game's touch buttons, in order; the bad ones left out */
  touch: readonly GameTouchButton[];
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ?
    value as Record<string, unknown> :
    {};

const playerCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 &&
    value <= GAME_SETTINGS_MAX_PLAYERS ?
    value :
    null;

const whole = (value: unknown, lo: number, hi: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= lo &&
    value <= hi ?
    value :
    null;

/**
 * Whether value is a touch button's label: one line of text, not blank, at
 * most GAME_SETTINGS_TOUCH_LABEL characters (the build's check too).
 */
export function gameSettingsIsTouchLabel(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" &&
    [...value].length <= GAME_SETTINGS_TOUCH_LABEL &&
    // deno-lint-ignore no-control-regex
    /[\x00-\x1f\x7f]/.test(value) === false;
}

/** A touch button of the file's, or null if any of it is bad. */
function touchButton(value: unknown): GameTouchButton | null {
  const button = record(value);
  const impulse = whole(button.impulse, 1, GAME_SETTINGS_IMPULSE_MAX);
  const stat = button.stat === undefined ?
    null :
    whole(button.stat, 0, GAME_SETTINGS_STAT_MAX);
  if (
    gameSettingsIsTouchLabel(button.label) === false || impulse === null ||
    (button.stat !== undefined && stat === null)
  ) {
    return null;
  }
  return { label: button.label, impulse, stat };
}

/** The settings in text, an icaro.json's contents (null: there is none). */
export function gameSettingsParse(text: string | null): GameSettings {
  let parsed: unknown = null;
  if (text !== null) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // as no file
    }
  }
  const file = record(parsed);
  const players = record(file.players);
  const max = playerCount(players.max);
  const first = playerCount(players.default);
  const rooms = record(file.rooms);
  const hide = Array.isArray(rooms.hide) ? rooms.hide : [];
  return {
    firstMap: gameSettingsIsMapName(file.firstMap) ? file.firstMap : null,
    players: {
      default: first !== null && max !== null ? Math.min(first, max) : first,
      max,
    },
    rooms: {
      type: GAME_SETTINGS_ROOM_TYPES.find((type) => type === rooms.type) ??
        null,
      hide: GAME_SETTINGS_ROOM_ROWS.filter((row) => hide.includes(row)),
    },
    touch: (Array.isArray(file.touch) ? file.touch : [])
      .slice(0, GAME_SETTINGS_TOUCH_BUTTONS)
      .map(touchButton)
      .filter((button) => button !== null),
  };
}
