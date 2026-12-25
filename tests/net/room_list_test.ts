import { assertEquals } from "@std/assert";
import { netValidRooms } from "../../src/net/room_list.ts";

const ROOM = {
  id: "ABCD",
  name: "Ranger's",
  map: "e1m1",
  playerCount: 1,
  maxPlayers: 4,
} as const;

Deno.test("netValidRooms copies a room's known fields only", () => {
  assertEquals(netValidRooms([{ ...ROOM, extra: "x" }]), [ROOM]);
  assertEquals(
    netValidRooms([{
      id: "RTCR",
      hostName: "Host",
      map: "dm4",
      players: 2,
      maxPlayers: 8,
      transport: "rtc",
    }]),
    [{ id: "RTCR", name: "Host", map: "dm4", playerCount: 2, maxPlayers: 8 }],
  );
});

Deno.test("netValidRooms gives a room without a text name an empty one", () => {
  const { name: _, ...unnamed } = ROOM;
  for (const room of [unnamed, { ...ROOM, name: 7 }, { ...ROOM, name: {} }]) {
    assertEquals(netValidRooms([room]), [{ ...ROOM, name: "" }]);
  }
});

Deno.test("netValidRooms skips what isn't a room", () => {
  assertEquals(
    netValidRooms([
      null,
      "ABCD",
      [],
      { ...ROOM, id: 7 },
      { ...ROOM, map: null },
      { ...ROOM, playerCount: "1" },
      { ...ROOM, maxPlayers: Infinity },
      { ...ROOM, transport: "rtc" }, // counts playerCount, not players
    ]),
    [],
  );
});
