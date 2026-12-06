// Origin: Icaro
// The client half (ClientGame, src/core/game_module.ts) of each game in
// games.ts. Only entry points with a client import it: the browser's
// (engine_start.ts) and headless_host.ts's callers.

import type { ClientGame, PlayableGame } from "../core/game_module.ts";
import { quakeClientGame } from "../games/quake/cl_game.ts";
import { DEFAULT_GAME, gameContent, type GameName, games } from "./games.ts";

/** The client half of each game. */
export const clientGames: Readonly<Record<GameName, ClientGame>> = {
  quake: quakeClientGame,
};

/** The game the entry points start, and its content. */
export const defaultGame: PlayableGame = {
  content: gameContent,
  game: games[DEFAULT_GAME],
  clientGame: clientGames[DEFAULT_GAME],
};
