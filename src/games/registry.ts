// Origin: Icaro
// The games a realm can start, by name (docs/design/stage-6-contracts.md
// "Games"). A registry holds what its compose registered (RegisteredGame,
// src/game-api/game_module.ts) and imports no game, so a realm loads only the
// halves it registers: server_games.ts for the dedicated server and the
// Worker, client_registry.ts for a host with a client.

import { conPrintf } from "../console/print.ts";
import type {
  GameContent,
  GameRegistry,
  RegisteredGame,
} from "../game-api/game_module.ts";
import { GAME_MODULE_FILE } from "../fs/pak_format.ts";
import { quakeContent } from "./quake/content.ts";

/**
 * The content rules the entry points install before they read the arguments:
 * not part of a registration, because they hold whichever game runs.
 */
export const gameContent: GameContent = quakeContent;

/** The game of content that names none, which is every Quake mod. */
export const DEFAULT_GAME = "quake";

/** An empty registry, for one realm's compose to fill. */
export function createGameRegistry(): GameRegistry {
  // a Map, so a name such as "constructor" finds nothing
  const byName = new Map<string, RegisteredGame>();

  function registered(name: string): RegisteredGame {
    const game = byName.get(name);
    if (game === undefined) throw new Error("no game " + name + " registered");
    return game;
  }

  return {
    registerGame(game) {
      const name = game.manifest.name;
      if (byName.has(name)) {
        throw new Error("game " + name + " registered twice");
      }
      byName.set(name, game);
    },
    // The name comes from the mounted paks (icaro-module.txt), so an entry
    // point calls this after it mounts them.
    chooseGame(name) {
      if (name === null) return registered(DEFAULT_GAME);
      const game = byName.get(name);
      if (game !== undefined) return game;
      conPrintf(
        'Warning: no game module "%s" (%s); using "%s"\n',
        name,
        GAME_MODULE_FILE,
        DEFAULT_GAME,
      );
      return registered(DEFAULT_GAME);
    },
    findGame(name) {
      const game = byName.get(name);
      return game !== undefined ? game : null;
    },
  };
}
