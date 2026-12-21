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

Deno.test("icaro.json: touch buttons keep the good ones, at most 8", () => {
  const good = gameSettingsParse(JSON.stringify({
    touch: [
      { label: "USE", impulse: 30, stat: 69 },
      { label: "GADGET", impulse: 40 },
    ],
  }));
  assertEqual(
    JSON.stringify(good.touch),
    '[{"label":"USE","impulse":30,"stat":69},' +
      '{"label":"GADGET","impulse":40,"stat":null}]',
    "as written, a missing stat as null",
  );
  const bad = gameSettingsParse(JSON.stringify({
    touch: [
      { label: "GADGETS", impulse: 40 }, // over 6 characters
      { label: " ", impulse: 1 },
      { label: "A\nB", impulse: 1 },
      { label: "USE" },
      { label: "USE", impulse: 0 },
      { label: "USE", impulse: 256 },
      { label: "USE", impulse: 1.5 },
      { label: "USE", impulse: "30" },
      { label: "USE", impulse: 30, stat: -1 },
      { label: "USE", impulse: 30, stat: 256 },
      { label: "USE", impulse: 30, stat: null },
      null,
      "USE",
    ],
  }));
  assertEqual(bad.touch.length, 0, "none of them");
  assertEqual(
    gameSettingsParse('{"touch":{"label":"A"}}').touch.length,
    0,
    "not a list",
  );
  assertEqual(gameSettingsParse(null).touch.length, 0, "no file");
  const many = gameSettingsParse(JSON.stringify({
    touch: Array.from(
      { length: 10 },
      (_, i) => ({ label: "B" + i, impulse: 1 + i }),
    ),
  }));
  assertEqual(
    many.touch.map((b) => b.label).join(),
    "B0,B1,B2,B3,B4,B5,B6,B7",
    "the first 8",
  );
});
