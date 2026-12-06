// Origin: Icaro
// The client half (ClientGame, src/core/game_module.ts) of each game in
// games.ts. Only entry points with a client import it: the browser's
// (engine_start.ts) and headless_host.ts's callers.

import type { ClientGame, PlayableGame } from "../core/game_module.ts";
import { quakeClientGame } from "../games/quake/cl_game.ts";
import { DEFAULT_GAME, type GameName, games } from "./games.ts";

/** The client half of each game. */
export const clientGames: Readonly<Record<GameName, ClientGame>> = {
  quake: quakeClientGame,
};

/** Both halves of the game the entry points start. */
export const defaultGame: PlayableGame = {
  game: games[DEFAULT_GAME],
  clientGame: clientGames[DEFAULT_GAME],
};
