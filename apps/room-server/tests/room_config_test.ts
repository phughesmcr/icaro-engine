// src/games/shared/room_config.ts: the room settings sanitisers.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import {
  MAX_HOST_NAME_BYTES,
  MAX_PLAYERS_LIMIT,
  Room_ClampMaxPlayers,
  Room_SanitizeHostName,
  Room_SanitizeMapName,
} from "../../../src/games/shared/room_config.ts";

const encoder = new TextEncoder();

Deno.test("maxPlayers is clamped to an integer in 1..16 for a browser's room, 1..24 for a dedicated one", () => {
  assertEqual(MAX_PLAYERS_LIMIT, 24, "a dedicated room's limit");
  assertEqual(
    Room_ClampMaxPlayers(1e9),
    16,
    "Room_ClampMaxPlayers(1e9)",
  );
  assertEqual(
    Room_ClampMaxPlayers(-5),
    1,
    "Room_ClampMaxPlayers(-5)",
  );
  assertEqual(
    Room_ClampMaxPlayers(0),
    1,
    "Room_ClampMaxPlayers(0)",
  );
  assertEqual(
    Room_ClampMaxPlayers(2.7),
    2,
    "Room_ClampMaxPlayers(2.7)",
  );
  assertEqual(
    Room_ClampMaxPlayers("8"),
    8,
    'Room_ClampMaxPlayers("8")',
  );
  assertEqual(
    Room_ClampMaxPlayers(NaN),
    4,
    "Room_ClampMaxPlayers(NaN)",
  );
  assertEqual(
    Room_ClampMaxPlayers(Infinity),
    4,
    "Room_ClampMaxPlayers(Infinity)",
  );
  assertEqual(
    Room_ClampMaxPlayers("abc"),
    4,
    'Room_ClampMaxPlayers("abc")',
  );
  assertEqual(
    Room_ClampMaxPlayers({ valueOf: () => 1e9 }),
    4,
    "Room_ClampMaxPlayers({ valueOf: () => 1e9 })",
  );
});

Deno.test("hostName is sanitised and capped by UTF-8 bytes", () => {
  assertEqual(
    Room_SanitizeHostName("x".repeat(60000)),
    "x".repeat(MAX_HOST_NAME_BYTES),
    'Room_SanitizeHostName("x".repeat(60000))',
  );
  assertEqual(
    Room_SanitizeHostName("a\u0000b\nc\u001bd e"),
    "abcde",
    'Room_SanitizeHostName("a\\u0000b\\nc\\u001bd e")',
  );
  assertEqual(
    Room_SanitizeHostName("  two   words "),
    "two words",
    'Room_SanitizeHostName(" two words ")',
  );
  assertEqual(
    Room_SanitizeHostName(""),
    "Player",
    'Room_SanitizeHostName("")',
  );
  assertEqual(
    Room_SanitizeHostName(42),
    "Player",
    "Room_SanitizeHostName(42)",
  );
  // 4-byte code points must not be split
  const emoji = "\u{1F600}".repeat(20);
  const out = Room_SanitizeHostName(emoji);
  assert(
    encoder.encode(out).length <= MAX_HOST_NAME_BYTES,
    "encoder.encode(out).length <= MAX_HOST_NAME_BYTES",
  );
  assertEqual(out, "\u{1F600}".repeat(MAX_HOST_NAME_BYTES / 4), "out");
});

Deno.test("map names are validated", () => {
  assertEqual(
    Room_SanitizeMapName("e1m1"),
    "e1m1",
    'Room_SanitizeMapName("e1m1")',
  );
  assertEqual(
    Room_SanitizeMapName("../e1m1"),
    null,
    'Room_SanitizeMapName("../e1m1")',
  );
  assertEqual(
    Room_SanitizeMapName("-flag"),
    null,
    'Room_SanitizeMapName("-flag")',
  );
  assertEqual(
    Room_SanitizeMapName("a".repeat(33)),
    null,
    'Room_SanitizeMapName("a".repeat(33))',
  );
  assertEqual(
    Room_SanitizeMapName(""),
    null,
    'Room_SanitizeMapName("")',
  );
  assertEqual(
    Room_SanitizeMapName(7),
    null,
    "Room_SanitizeMapName(7)",
  );
});
