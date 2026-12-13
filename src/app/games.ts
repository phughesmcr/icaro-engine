// Origin: Icaro
// The games the engine can start, by name: each one's server half
// (GameModule, src/core/game/game_module.ts). The entry points read the table, so
// nothing else in src/app/ or server/ names a game. The client halves are in
// client_games.ts, so the dedicated server (server/game_server.ts), which
// imports this file, loads no client module.

import { conPrintf } from "../core/common/con_print.ts";
import type { GameContent, GameModule } from "../core/game/game_module.ts";
import { comGameModuleName } from "../core/pak/pak.ts";
import { GAME_MODULE_FILE } from "../core/pak/pak_format.ts";
import { icaroGame } from "../games/icaro/game.ts";
import { quakeContent } from "../games/quake/content.ts";
import { quakeGame } from "../games/quake/game.ts";

/** The server half of each game. */
export const games = {
  quake: quakeGame,
  icaro: icaroGame,
} satisfies Record<string, GameModule>;

/**
 * The content rules the entry points install before they read the arguments:
 * not a row of the table, because they hold whichever game runs.
 */
export const gameContent: GameContent = quakeContent;

/** A game in the table. */
export type GameName = keyof typeof games;

/** The game of content that names none, which is every Quake mod. */
export const DEFAULT_GAME: GameName = "quake";

/**
 * The game the mounted paks name (icaro-module.txt), so an entry point calls
 * this after it mounts them. A name that isn't in the table warns and gets the
 * default.
 */
export function chooseGame(): GameName {
  const name = comGameModuleName();
  if (name === null) return DEFAULT_GAME;
  if (isGameName(name)) return name;
  conPrintf(
    'Warning: no game module "%s" (%s); using "%s"\n',
    name,
    GAME_MODULE_FILE,
    DEFAULT_GAME,
  );
  return DEFAULT_GAME;
}

export function isGameName(name: string): name is GameName {
  return Object.hasOwn(games, name);
}
