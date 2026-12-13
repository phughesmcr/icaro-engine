// Origin: Icaro
// The room server's wiring (docs/design/stage-2-wiring.md, "Composition
// roots"): a server with no client.

import { wireServer } from "../../src/wire/server.ts";
import type { GameModule } from "../../src/game-api/game_module.ts";
import { conDebugInstall } from "../../src/platform/ports/condebug_port.ts";
import { consoleLogOpen } from "../../src/platform/deno/console_log.ts";

/**
 * -condebug's log file, under `gameDir`. Its own call: the log starts before
 * the game is chosen, so before composeRoomServer.
 */
export function composeRoomConsoleLog(gameDir: string): void {
  conDebugInstall(() => consoleLogOpen(gameDir));
}

export function composeRoomServer(game: GameModule): void {
  wireServer(game);
}
