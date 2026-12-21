import { assertEqual } from "../support/assert.ts";
import {
  GAME_SETTINGS_MAX_PLAYERS,
  gameSettingsParse,
} from "../../src/platform/game_settings.ts";
import { MAX_PLAYERS_LIMIT } from "../../src/games/shared/room_config.ts";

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

Deno.test("icaro.json: players and rooms keep what is good in them", () => {
  const good = gameSettingsParse(
    '{"players":{"default":4,"max":8},' +
      '"rooms":{"type":"coop","hide":["timelimit","teamplay"]}}',
  );
  assertEqual(
    JSON.stringify([good.players, good.rooms]),
    '[{"default":4,"max":8},{"type":"coop","hide":["teamplay","timelimit"]}]',
    "as written",
  );
  const bad = gameSettingsParse(
    '{"players":{"default":0,"max":17},' +
      '"rooms":{"type":"horde","hide":["skill","__proto__"]}}',
  );
  assertEqual(
    JSON.stringify([bad.players, bad.rooms]),
    '[{"default":null,"max":null},{"type":null,"hide":[]}]',
    "nothing of it",
  );
  const over = gameSettingsParse('{"players":{"default":9,"max":2}}');
  assertEqual(over.players.default, 2, "never over max");
  assertEqual(
    GAME_SETTINGS_MAX_PLAYERS,
    MAX_PLAYERS_LIMIT,
    "the room's limit",
  );
});
