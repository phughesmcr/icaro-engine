// Origin: Icaro
// The client half (ClientGame, src/core/game/game_module.ts) of each game in
// games.ts. Only entry points with a client import it: the browser's
// (engine_start.ts) and headless_host.ts's callers.

import type { ClientGame, GameChoice } from "../core/game/game_module.ts";
import { icaroClientGame } from "../games/icaro/cl_game.ts";
import { quakeClientGame } from "../games/quake/cl_game.ts";
import { chooseGame, gameContent, type GameName, games } from "./games.ts";

/** The client half of each game. */
export const clientGames: Readonly<Record<GameName, ClientGame>> = {
  quake: quakeClientGame,
  icaro: icaroClientGame,
};

/** The game the mounted paks name: what every entry point starts. */
export const contentGame: GameChoice = {
  content: gameContent,
  choose: () => playable(chooseGame()),
};

/** One game in the table, whatever the paks name (the tests use it). */
export function fixedGame(name: GameName): GameChoice {
  return { content: gameContent, choose: () => playable(name) };
}

function playable(name: GameName) {
  return { game: games[name], clientGame: clientGames[name] };
}
