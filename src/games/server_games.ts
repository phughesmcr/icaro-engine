// Origin: Icaro
// The games a realm with no client registers: the dedicated server
// (apps/room-server/game_server.ts) and the server Worker
// (apps/web/src/server_worker.ts). Server halves only, so neither loads a
// client module or the agent's data.

import type {
  GameChoice,
  GameRegistry,
  RegisteredGame,
} from "../game-api/game_module.ts";
import { comGameModuleName } from "../fs/game_files.ts";
import { icaroGame } from "./icaro/game.ts";
import { icaroManifest } from "./icaro/manifest.ts";
import { quakeGame } from "./quake/game.ts";
import { quakeManifest } from "./quake/manifest.ts";
import { createGameRegistry, gameContent } from "./registry.ts";

/** Registers every game the build ships, with no client and no agent. */
export function registerServerGames(registry: GameRegistry): void {
  registry.registerGame({
    manifest: quakeManifest,
    server: quakeGame,
    client: null,
    agent: null,
  });
  registry.registerGame({
    manifest: icaroManifest,
    server: icaroGame,
    client: null,
    agent: null,
  });
}

/**
 * The game a server realm runs, once the paks are mounted: the page's
 * (pageGame, the Worker's) when it is registered, else the one the paks name.
 * A page game nobody registered (a test's stub) falls back to the paks'
 * without a warning, as before the registry.
 */
export function serverGame(pageGame: string | null): RegisteredGame {
  const registry = createGameRegistry();
  registerServerGames(registry);
  const named = pageGame !== null ? registry.findGame(pageGame) : null;
  return named !== null ? named : registry.chooseGame(comGameModuleName());
}

/** The game the mounted paks name: what the dedicated server starts. */
export const serverContentGame: GameChoice = {
  content: gameContent,
  choose: () => serverGame(null),
};
