// Origin: Icaro
//
// How many players a room holds. Every other limit on players follows these
// two (MAX_SERVER_CLIENTS and MAX_BROWSER_HOST_CLIENTS in sim/limits.ts,
// prediction's MAX_CLIENTS, the lerp history, the room clamps, the settings
// file's check and the netplay tool), so a change is one line here.
// tests/platform/player_limits_test.ts checks that they do.

/**
 * Players a dedicated room (apps/room-server) holds. The server's cost grows
 * slowly (a 60 Hz tick at 32 players took 1.5 ms of 16.7), but a snapshot for
 * a busy room fills the 1400-byte datagram (DATAGRAM_MTU): at 24 players
 * 0.1 to 0.5 % of busy snapshots overflowed and let some entities wait one
 * snapshot, at 32 about 3.5 % did. 24 is also past the 8 to 12 spawn points
 * of most deathmatch maps, so the room's default size stays small
 * (docs/wiki/netplay.md).
 */
export const ROOM_MAX_PLAYERS = 24;

/**
 * Players a room hosted in a browser holds, whether from a link, the Start
 * Game menu or the lobby. Each guest is a WebRTC peer that the host's tab
 * serves, over datagrams of 1200 bytes (webrtc.ts), and 15 guests already
 * took 5.4 Mbit/s up (docs/wiki/netplay.md). Never above ROOM_MAX_PLAYERS.
 */
export const BROWSER_HOST_MAX_PLAYERS = 16;
