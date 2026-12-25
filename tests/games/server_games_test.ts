// The games a realm with no client registers (src/games/server_games.ts): the
// dedicated server's choice from the paks, and the Worker's lookup of the
// page's game. The search path only grows, so the tests run in order.

import { assert, assertEqual } from "../support/assert.ts";
import { gameContent } from "../../src/games/registry.ts";
import { serverGame } from "../../src/games/server_games.ts";
import { icaroGame } from "../../src/games/icaro/game.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import type {
  GameModule,
  RegisteredGame,
} from "../../src/game-api/game_module.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { comSetContent } from "../../src/console/args.ts";
import { comAddPack, comLoadPackFile } from "../../src/fs/game_files.ts";
import { Pak_Write } from "../../tools/formats/pak.ts";

comSetContent(gameContent);

/** Mounts a pak whose icaro-module.txt holds text (null: it has none) */
function mount(text: string | null): void {
  const files = [{ name: "a.txt", data: new Uint8Array(1) }];
  if (text !== null) {
    files.push({
      name: "icaro-module.txt",
      data: new TextEncoder().encode(text),
    });
  }
  comAddPack(comLoadPackFile("pak0.pak", Pak_Write(files).slice().buffer));
}

/** fn's result and what it printed */
function printing<T>(fn: () => T): { result: T; printed: string[] } {
  const printed: string[] = [];
  conSetPrintFunctions((fmt) => printed.push(fmt), () => {});
  return { result: fn(), printed };
}

/** Asserts game is name's server half, with no client and no agent */
function serverOnly(
  game: RegisteredGame,
  name: string,
  server: GameModule,
): void {
  assertEqual(game.manifest.name, name, "the game");
  assert(game.server === server, name + "'s server half");
  assert(server.manifest === game.manifest, "the module's own manifest");
  assertEqual(game.client, null, "no client module");
  assertEqual(game.agent, null, "no agent's data");
}

Deno.test("the dedicated server starts Quake over content that names no module", () => {
  mount(null);
  const { result, printed } = printing(() => serverGame(null));
  serverOnly(result, "quake", quakeGame);
  assertEqual(printed.length, 0, "no warning");
});

Deno.test("the dedicated server starts Icaro over a pak that names it", () => {
  mount("icaro\n");
  serverOnly(serverGame(null), "icaro", icaroGame);
});

Deno.test("the Worker runs the page's game, or the paks' for one it lacks", () => {
  // the paks name icaro (above); the page's game wins when registered
  serverOnly(serverGame("quake"), "quake", quakeGame);
  // a test's stub game, which only the page has: the paks', with no warning
  const { result, printed } = printing(() => serverGame("stub"));
  serverOnly(result, "icaro", icaroGame);
  assertEqual(printed.length, 0, "no warning for the page's own game");
});

Deno.test("a module nobody registered warns and starts Quake", () => {
  mount("doom\n");
  const { result, printed } = printing(() => serverGame(null));
  serverOnly(result, "quake", quakeGame);
  assertEqual(printed.length, 1, "one warning");
  assert(printed[0].startsWith('Warning: no game module "%s"'), printed[0]);
});
