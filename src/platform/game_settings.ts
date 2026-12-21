// Origin: Icaro
// The engine's half of a game's icaro.json (docs/design/shipping-a-game.md):
// what the engine takes from the file the build puts in the game's last pak.
// The values are untrusted: each is checked here, and a bad one is left out,
// whatever else the file holds. The build checks the whole file
// (tools/client-build/game_settings.js). The page's half, its name and lobby,
// never comes from a pak (page_settings.ts). Pure; read through
// src/fs/game_settings.ts.

/** The settings file's name. */
export const GAME_SETTINGS_FILE = "icaro.json";

/**
 * Whether value can be a first map: what `map` takes and a lobby accepts for a
 * room (games/shared/room_config.ts Room_SanitizeMapName).
 */
export function gameSettingsIsMapName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value);
}

/** The engine's player limit (MAX_SERVER_CLIENTS). */
export const GAME_SETTINGS_MAX_PLAYERS = 16;
export const GAME_SETTINGS_ROOM_TYPES = ["coop", "deathmatch"] as const;
/** The room menu's rows a game can leave out, by their cvars' names. */
export const GAME_SETTINGS_ROOM_ROWS = [
  "teamplay",
  "fraglimit",
  "timelimit",
] as const;

export type GameRoomType = (typeof GAME_SETTINGS_ROOM_TYPES)[number];
export type GameRoomRow = (typeof GAME_SETTINGS_ROOM_ROWS)[number];

/** What the engine takes from icaro.json; null where the file gives nothing. */
export interface GameSettings {
  firstMap: string | null;
  /** a room's most players: the menu's first choice, and its limit */
  players: { default: number | null; max: number | null };
  /** a room's first game type, and the menu rows it leaves out */
  rooms: { type: GameRoomType | null; hide: readonly GameRoomRow[] };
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
  };
}
