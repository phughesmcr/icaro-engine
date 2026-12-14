// Origin: Icaro
// The games a host with a client registers: both halves of each, and the
// agent's data. Only entry points with a client import it: the browser's
// (engine_start.ts) and host.ts's callers. The page still runs a server until
// stage 4 PR 11, so its registrations carry the server half too.

import type {
  GameChoice,
  GameRegistry,
  RegisteredGame,
} from "../game-api/game_module.ts";
import { comGameModuleName } from "../fs/game_files.ts";
import { icaroAgent } from "./icaro/agent_game.ts";
import { icaroClientGame } from "./icaro/client.ts";
import { icaroGame } from "./icaro/game.ts";
import { icaroManifest } from "./icaro/manifest.ts";
import { quakeAgent } from "./quake/agent_game.ts";
import { quakeClientGame } from "./quake/client.ts";
import { quakeGame } from "./quake/game.ts";
import { quakeManifest } from "./quake/manifest.ts";
import { createGameRegistry, gameContent } from "./registry.ts";

/** Registers every game the build ships, with its client and agent. */
export function registerPlayableGames(registry: GameRegistry): void {
  registry.registerGame({
    manifest: quakeManifest,
    server: quakeGame,
    client: quakeClientGame,
    agent: quakeAgent,
  });
  registry.registerGame({
    manifest: icaroManifest,
    server: icaroGame,
    client: icaroClientGame,
    agent: icaroAgent,
  });
}

/** A registry of every game, made when a host chooses, not on import. */
function playableGames(): GameRegistry {
  const registry = createGameRegistry();
  registerPlayableGames(registry);
  return registry;
}

/** The game the mounted paks name: what every entry point starts. */
export const contentGame: GameChoice = {
  content: gameContent,
  choose: () => playableGames().chooseGame(comGameModuleName()),
};

/** One registered game, whatever the paks name (the tests use it). */
export function fixedGame(name: string): GameChoice {
  return { content: gameContent, choose: () => registeredGame(name) };
}

function registeredGame(name: string): RegisteredGame {
  const game = playableGames().findGame(name);
  if (game === null) throw new Error("fixedGame: no game " + name);
  return game;
}
