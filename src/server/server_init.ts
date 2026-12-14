// Origin: Icaro
// The game module the server runs.

import type { GameModule } from "../game-api/game_module.ts";

/**
 * The game module the server runs, or null: svInit's argument. Tests that
 * don't call svInit assign it.
 */
export const svGame: { module: GameModule | null } = { module: null };

/** The game's player model (C: "progs/player.mdl"), or null without one */
export function svPlayerModel(): string | null {
  const game = svGame.module;
  return game !== null ? game.assets.playerModel : null;
}
