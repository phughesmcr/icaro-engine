// Origin: Icaro
// The client half (ClientGame, src/game-api/game_module.ts) of each game in
// games.ts. Only entry points with a client import it: the browser's
// (engine_start.ts) and headless_host.ts's callers.

import type { ClientGame, GameChoice } from "../game-api/game_module.ts";
import { icaroClientGame } from "./icaro/client.ts";
import { quakeClientGame } from "./quake/client.ts";
import { chooseGame, gameContent, type GameName, games } from "./registry.ts";

/** The client half of each game. */
const clientGames: Readonly<Record<GameName, ClientGame>> = {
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
