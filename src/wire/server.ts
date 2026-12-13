// Origin: Icaro
// The server wiring that every root with a server shares
// (docs/design/stage-2-wiring.md, "Composition roots"). Each app's compose.ts
// calls it and adds its own drivers; tools/bench and tools/room call it
// directly.

import { serverContext } from "../host/services.ts";
import type { GameModule } from "../game-api/game_module.ts";

/**
 * Gives the server its game module, for a root that sets it up without
 * hostInit, which does this itself.
 */
export function wireServer(game: GameModule): void {
  serverContext.game = game;
}
