// Which game module the mounted paks choose (src/app/games.ts), and whether the
// base counts as id's data, over a base that has no icaro-module.txt. The search
// path only grows, so the tests run in order; base/tests/wiring_test.js has the
// same over Icaro's base.

import { assertEqual, assertThrows } from "../support/assert.js";
import { chooseGame, gameContent } from "../../src/app/games.ts";
import { conSetPrintFunctions } from "../../src/core/common/con_print.ts";
import { comArgsState } from "../../src/core/common/com_args_state.ts";
import {
  comCheckRegistered,
  comSetContent,
} from "../../src/core/common/common.ts";
import {
  COM_AddPack,
  COM_BaseIsOwnData,
  COM_LoadPackFile,
} from "../../src/core/pak/pak.ts";
import { BASE_PATH_ID } from "../../src/core/pak/pak_format.ts";
import { Pak_Write } from "../../tools/formats/pak.js";

comSetContent(gameContent);

/** Mounts a pak whose icaro-module.txt holds text (null: it has none) */
function mount(text, path_id) {
  const files = [{ name: "a.txt", data: new Uint8Array(1) }];
  if (text !== null) {
    files.push({
      name: "icaro-module.txt",
      data: new TextEncoder().encode(text),
    });
  }
  const pak = COM_LoadPackFile("pak0.pak", Pak_Write(files).slice().buffer);
  COM_AddPack(pak, path_id);
}

Deno.test("content that names no module gets Quake's", () => {
  assertEqual(chooseGame(), "quake", "nothing mounted");
  assertEqual(COM_BaseIsOwnData(), false, "nothing mounted");
  mount(null);
  comArgsState.comModified = false; // as id's own pak0
  assertEqual(chooseGame(), "quake", "a base without the file");
  comCheckRegistered(); // shareware, unmodified
});

Deno.test("a game directory chooses its module but not whether id's check holds", () => {
  mount("icaro\n");
  assertEqual(chooseGame(), "icaro", "the game");
  assertEqual(COM_BaseIsOwnData(), false, "the base is still id's");
  assertThrows(
    () => comCheckRegistered(),
    /registered version to use modified games/,
    "a modified game on shareware",
  );
});

Deno.test("a pak added beside id's pak0 doesn't make the base its own", () => {
  mount("icaro\n", BASE_PATH_ID);
  assertEqual(COM_BaseIsOwnData(), false, "pak1 has the file, pak0 doesn't");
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
