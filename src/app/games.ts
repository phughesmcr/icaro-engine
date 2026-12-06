// Origin: Icaro
// The games the engine can start, by name: each one's server half
// (GameModule, src/core/game_module.ts). The entry points read the table, so
// nothing else in src/app/ or server/ names a game. The client halves are in
// client_games.ts, so the dedicated server (server/game_server.ts), which
// imports this file, loads no client module.

import type { GameContent, GameModule } from "../core/game_module.ts";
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

/** The game the entry points start. */
export const DEFAULT_GAME: GameName = "quake";
