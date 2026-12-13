// Origin: Icaro
// The room server's wiring (docs/design/stage-2-wiring.md, "Composition
// roots"): a server with no client.

import { wireServer } from "../../src/wire/server.ts";
import type { GameModule } from "../../src/game-api/game_module.ts";

export function composeRoomServer(game: GameModule): void {
  wireServer(game);
}
