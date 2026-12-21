// Origin: Icaro
// The mounted game's icaro.json (platform/game_settings.ts). Read when a menu
// or a startup needs it, never per frame: the game directory can change.

import {
  GAME_SETTINGS_FILE,
  type GameSettings,
  gameSettingsParse,
} from "../platform/game_settings.ts";
import { comFindFile } from "./game_files.ts";

/** The settings of the game on top of the search path. */
export function comGameSettings(): GameSettings {
  const file = comFindFile(GAME_SETTINGS_FILE);
  return gameSettingsParse(
    file === null ? null : new TextDecoder().decode(file.data),
  );
}

/** The map New Game starts: the game's firstMap, else Quake's "start". */
export function comFirstMap(): string {
  return comGameSettings().firstMap ?? "start";
}
