// The game registry (src/games/registry.ts): registration, and which game the
// mounted paks choose, and whether the base counts as id's data, over a base
// that has no icaro-module.txt. The search
// path only grows, so the tests run in order; content/base/tests/wiring_test.js has the
// same over Icaro's base.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertThrows } from "../support/assert.ts";
import {
  createGameRegistry,
  DEFAULT_GAME,
  gameContent,
} from "../../src/games/registry.ts";
import { registerServerGames } from "../../src/games/server_games.ts";
import { quakeManifest } from "../../src/games/quake/manifest.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { comCheckRegistered } from "../../src/host/content_check.ts";
import { comSetContent } from "../../src/console/args.ts";
import {
  comAddPack,
  comBaseIsOwnData,
  comGameModuleName,
  comLoadPackFile,
} from "../../src/fs/game_files.ts";
import { BASE_PATH_ID } from "../../src/fs/pak_format.ts";
import { Pak_Write } from "../../tools/formats/pak.js";

comSetContent(gameContent);

const registry = createGameRegistry();
registerServerGames(registry);

/** The name of the game the mounted paks choose, as an entry point does */
function chooseGame() {
  return registry.chooseGame(comGameModuleName()).manifest.name;
}

Deno.test("a registry gives each game once, and the default for no name", () => {
  const own = createGameRegistry();
  const quake = {
    manifest: quakeManifest,
    server: null,
    client: null,
    agent: null,
  };
  assertThrows(
    () => own.chooseGame(null),
    /no game quake/,
    "an empty registry",
  );
  own.registerGame(quake);
  assertThrows(
    () => own.registerGame({ ...quake }),
    /game quake registered twice/,
    "a second game with the same name",
  );
  assert(own.chooseGame(null) === quake, "null is " + DEFAULT_GAME);
  assert(own.chooseGame("quake") === quake, "by name");
  assert(own.findGame("quake") === quake, "found");
  assertEqual(own.findGame("icaro"), null, "not registered");
  assertEqual(own.findGame("constructor"), null, "not an Object member");
});

/** Mounts a pak whose icaro-module.txt holds text (null: it has none) */
function mount(text, pathId) {
  const files = [{ name: "a.txt", data: new Uint8Array(1) }];
  if (text !== null) {
    files.push({
      name: "icaro-module.txt",
      data: new TextEncoder().encode(text),
    });
  }
  const pak = comLoadPackFile("pak0.pak", Pak_Write(files).slice().buffer);
  comAddPack(pak, pathId);
}

Deno.test("content that names no module gets Quake's", () => {
  assertEqual(chooseGame(), "quake", "nothing mounted");
  assertEqual(comBaseIsOwnData(), false, "nothing mounted");
  mount(null);
  comArgsState.comModified = false; // as id's own pak0
  assertEqual(chooseGame(), "quake", "a base without the file (id1)");
  comCheckRegistered(); // shareware, unmodified
  // A mission pack's directory over it: hipnotic is a flag on Quake's
  // content (src/games/quake/content.ts), not a module of its own
  mount(null);
  assertEqual(chooseGame(), "quake", "hipnotic's pak, without the file");
  comArgsState.comModified = false;
});

Deno.test("a game directory chooses its module but not whether id's check holds", () => {
  mount("icaro\n");
  assertEqual(chooseGame(), "icaro", "the game");
  assertEqual(comBaseIsOwnData(), false, "the base is still id's");
  assertThrows(
    () => comCheckRegistered(),
    /registered version to use modified games/,
    "a modified game on shareware",
  );
});

Deno.test("a pak added beside id's pak0 doesn't make the base its own", () => {
  mount("icaro\n", BASE_PATH_ID);
  assertEqual(comBaseIsOwnData(), false, "pak1 has the file, pak0 doesn't");
});

Deno.test("the name is the file's first line, in any case, and must be in the table", () => {
  const printed = [];
  conSetPrintFunctions((fmt) => printed.push(fmt), () => {});
  for (
    const [text, game] of [
      ["quake", "quake"],
      ["  Icaro \r\n# my game\r\n", "icaro"],
    ]
  ) {
    mount(text);
    printed.length = 0;
    assertEqual(chooseGame(), game, JSON.stringify(text));
    assertEqual(printed.length, 0, "no warning");
  }
  for (const text of ["", "doom\n", "constructor", "__proto__", "../quake"]) {
    mount(text);
    printed.length = 0;
    assertEqual(chooseGame(), "quake", JSON.stringify(text));
    assertEqual(printed.length, 1, "one warning");
  }
});
