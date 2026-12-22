// Origin: Icaro
// The lobby's room list: which entries to keep, and how to print one

/** A lobby room, as the Join Game list and `slist` show it */
export interface NetRoom {
  id: string;
  name: string;
  map: string;
  playerCount: number;
  maxPlayers: number;
  transport?: string;
}

/**
 * Keeps the room entries a list can use. The lobby's reply is parsed JSON, so
 * anything else (null, a string, a missing field) is skipped.
 */
export function netValidRooms(rooms: readonly unknown[]): NetRoom[] {
  const valid: NetRoom[] = [];

  // deno-lint-ignore no-explicit-any
  for (const room of rooms as any[]) {
    if (room === null || typeof room !== "object") continue;
    if (typeof room.id !== "string" || typeof room.map !== "string") continue;
    if (room.transport === "rtc") {
      // A room hosted in a browser (apps/lobby/lobby_rtc.ts) counts
      // "players" and names its "hostName"
      if (
        Number.isFinite(room.players) === false ||
        Number.isFinite(room.maxPlayers) === false
      ) continue;
      valid.push({
        id: room.id,
        map: room.map,
        playerCount: room.players,
        maxPlayers: room.maxPlayers,
        name: typeof room.hostName === "string" ? room.hostName : "",
        transport: "rtc",
      });
      continue;
    }

    if (
      Number.isFinite(room.playerCount) === false ||
      Number.isFinite(room.maxPlayers) === false
    ) continue;
    valid.push(room);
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
