// Origin: Icaro
// The lobby's frame types, for the browser's transports. The lobby's own copy
// is apps/lobby/lobby_protocol.ts, a layer above, which this can't import.
// Client requests are below 0x80, lobby replies 0x80 and up.

export const LOBBY_LIST = 0x01;
export const LOBBY_JOIN = 0x02;
export const LOBBY_CREATE = 0x03;
export const LOBBY_HOST = 0x04;
export const LOBBY_SIGNAL = 0x05;
export const LOBBY_HEARTBEAT = 0x06;
export const LOBBY_RENEW = 0x07;
export const LOBBY_ROOMS = 0x81;
export const LOBBY_ERROR = 0x82;
export const LOBBY_ICE = 0x84;
export const LOBBY_SIGNAL_RELAY = 0x85;
export const LOBBY_VERIFY = 0x86;
