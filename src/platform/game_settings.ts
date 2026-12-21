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

/** What the engine takes from icaro.json; null where the file gives nothing. */
export interface GameSettings {
  firstMap: string | null;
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
  const file = parsed !== null && typeof parsed === "object" ?
    parsed as Record<string, unknown> :
    {};
  return {
    firstMap: gameSettingsIsMapName(file.firstMap) ? file.firstMap : null,
  };
}
