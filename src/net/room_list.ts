// Origin: Icaro
// The lobby's room list: which entries to keep, and how to print one

import { isFiniteNumber, isJsonObject } from "../platform/json.ts";

/** A lobby room, as the Join Game list and `slist` show it */
export interface NetRoom {
  id: string;
  name: string;
  map: string;
  playerCount: number;
  maxPlayers: number;
}

/**
 * The rooms a list can use, from the lobby's reply. That is parsed JSON, so an
 * entry without a code, a map or its player counts is skipped, and one whose
 * name isn't text gets an empty name.
 */
export function netValidRooms(rooms: readonly unknown[]): NetRoom[] {
  const valid: NetRoom[] = [];
  for (const room of rooms) {
    if (!isJsonObject(room)) continue;
    const { id, map, maxPlayers } = room;
    // A room hosted in a browser (apps/lobby/lobby_rtc.ts) counts "players"
    // and names its "hostName"
    const rtc = room.transport === "rtc";
    const name = rtc ? room.hostName : room.name;
    const playerCount = rtc ? room.players : room.playerCount;
    if (
      typeof id !== "string" || typeof map !== "string" ||
      !isFiniteNumber(playerCount) || !isFiniteNumber(maxPlayers)
    ) continue;
    valid.push({
      id,
      name: typeof name === "string" ? name : "",
      map,
      playerCount,
      maxPlayers,
    });
  }
  return valid;
}

/**
 * Text from the lobby (a room's name, map or code, an error) made safe to
 * print on the console: only printable ASCII is kept, anything else becomes
 * "?", and it is cut to max characters.
 */
export function netPrintable(text: unknown, max: number): string {
  const s = typeof text === "string" ? text : "";
  return s.slice(0, max).replace(/[^\x20-\x7e]/g, "?");
}
