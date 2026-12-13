// src/net/protocol/room_status.ts: the room status line.

import { assertEqual, assertJson } from "../../../tests/support/assert.ts";
import {
  formatRoomStatusLine,
  parseRoomStatusLine,
} from "../../../src/net/protocol/room_status.ts";

Deno.test("status lines need the prefix at line start and the right nonce", () => {
  const nonce = "abc123";
  const line = formatRoomStatusLine(nonce, { players: 3, active: true });
  assertJson(parseRoomStatusLine(line, nonce), {
    players: 3,
    active: true,
  }, "parseRoomStatusLine(line, nonce)");
  assertEqual(
    parseRoomStatusLine(line, "other"),
    null,
    'parseRoomStatusLine(line, "other")',
  );
  assertEqual(
    parseRoomStatusLine("Client x " + line, nonce),
    null,
    'parseRoomStatusLine("Client x " + line, nonce)',
  );
  assertEqual(
    parseRoomStatusLine(
      '@@ICARO_STATUS abc123 {"players":-1,"active":true}',
      nonce,
    ),
    null,
    'parseRoomStatusLine(\'@@ICARO_STATUS abc123 {"players":-1,"active":true}\', nonce)',
  );
  assertEqual(
    parseRoomStatusLine(
      '@@ICARO_STATUS abc123 {"players":1.5,"active":true}',
      nonce,
    ),
    null,
    'parseRoomStatusLine(\'@@ICARO_STATUS abc123 {"players":1.5,"active":true}\', nonce)',
  );
  assertEqual(
    parseRoomStatusLine('@@ICARO_STATUS abc123 {"players":1}', nonce),
    null,
    "parseRoomStatusLine('@@ICARO_STATUS abc123 {\"players\":1}', nonce)",
  );
  assertEqual(
    parseRoomStatusLine("@@ICARO_STATUS abc123 not json", nonce),
    null,
    'parseRoomStatusLine("@@ICARO_STATUS abc123 not json", nonce)',
  );
});
