// Origin: Icaro
//
// The status line a room process writes and the lobby that spawned it reads.
// game_server.ts writes one line per status update to stdout, bypassing the
// quiet-log filter:
//   @@ICARO_STATUS <nonce> {"players":N,"active":true|false}
// The nonce is a per-room random token passed via -statusnonce, so text that
// some other code path prints can't forge a status line.
//
// The status line is the room's only signal to the lobby. The first one comes
// after every listener is up and the map is loaded, so `active: true` is
// readiness; a line at least every ROOM_STATUS_INTERVAL_S is liveness; the
// process exiting is failure. Nothing else the room prints is parsed.

export const STATUS_PREFIX = "@@ICARO_STATUS";

/** Most seconds a live room goes between status lines (game_server.ts). */
export const ROOM_STATUS_INTERVAL_S = 5;

export interface RoomStatus {
  players: number;
  active: boolean;
}

/**
 * Parse a status line. Returns null unless the line starts with
 * STATUS_PREFIX, carries the expected nonce and has a valid payload.
 */
export function parseRoomStatusLine(
  line: string,
  nonce: string,
): RoomStatus | null {
  const head = STATUS_PREFIX + " " + nonce + " ";
  if (line.startsWith(head) === false) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(line.slice(head.length));
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== "object") return null;
  const { players, active } = payload as {
    players?: unknown;
    active?: unknown;
  };
  if (
    typeof players !== "number" || Number.isInteger(players) === false ||
    players < 0
  ) return null;
  if (typeof active !== "boolean") return null;
  return { players, active };
}

/**
 * Format a status line (used by game_server.ts; exported so the two ends
 * share one definition).
 */
export function formatRoomStatusLine(
  nonce: string,
  status: RoomStatus,
): string {
  return STATUS_PREFIX + " " + nonce + " " +
    JSON.stringify({ players: status.players, active: status.active });
}
