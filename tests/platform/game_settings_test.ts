import { assertEqual } from "../support/assert.ts";
import { gameSettingsParse } from "../../src/platform/game_settings.ts";

Deno.test("icaro.json: a bad first map, or a bad file, gives none", () => {
  const good = gameSettingsParse('{"firstMap":"arena_2"}');
  assertEqual(good.firstMap, "arena_2", "a map's name");
  for (
    const text of [
      null,
      "",
      "{",
      "null",
      "[]",
      '"arena"',
      "{}",
      '{"firstMap":1}',
      '{"firstMap":""}',
      '{"firstMap":"../start"}',
      '{"firstMap":"a;quit"}',
      '{"firstMap":"a\\nquit"}',
      '{"firstMap":"' + "a".repeat(33) + '"}',
    ]
  ) {
    assertEqual(gameSettingsParse(text).firstMap, null, String(text));
  }
});
