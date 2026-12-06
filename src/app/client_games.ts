// Origin: Icaro
// The client half (ClientGame, src/core/game_module.ts) of each game in
// games.ts. Only entry points with a client import it: the browser's
// (engine_start.ts) and headless_host.ts's callers.

import type { ClientGame, PlayableGame } from "../core/game_module.ts";
import { icaroClientGame } from "../games/icaro/cl_game.ts";
import { quakeClientGame } from "../games/quake/cl_game.ts";
import { DEFAULT_GAME, gameContent, type GameName, games } from "./games.ts";

/** The client half of each game. */
export const clientGames: Readonly<Record<GameName, ClientGame>> = {
  quake: quakeClientGame,
  icaro: icaroClientGame,
};

/** Both halves of a game in the table, and the content. */
export function playableGame(name: GameName): PlayableGame {
  return {
    content: gameContent,
    game: games[name],
    clientGame: clientGames[name],
  };
}

/** The game the entry points start, and its content. */
export const defaultGame: PlayableGame = playableGame(DEFAULT_GAME);
