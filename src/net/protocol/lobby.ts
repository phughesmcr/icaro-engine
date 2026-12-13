// Origin: Icaro
// The lobby's frames and their type bytes, shared by the browser's transports
// and both lobbies (apps/lobby/). Client requests are below 0x80, lobby replies
// 0x80 and up.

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

export const MAX_FRAME_PAYLOAD = 0xffff;

/**
 * [type u8][len u16le][payload]. Throws a RangeError if the payload does not
 * fit the 16-bit length.
 */
export function Lobby_EncodeFrame(type: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_FRAME_PAYLOAD) {
    throw new RangeError(
      "Lobby frame payload too large (" + data.length + " > " +
        MAX_FRAME_PAYLOAD + " bytes)",
    );
  }
  const frame = new Uint8Array(3 + data.length);
  frame[0] = type;
  frame[1] = data.length & 0xff;
  frame[2] = (data.length >> 8) & 0xff;
  frame.set(data, 3);
  return frame;
}

/**
 * One whole frame (one WebSocket message) as { type, data }, or null if
 * malformed.
 */
export function Lobby_DecodeFrame(
  bytes: unknown,
): { type: number; data: Uint8Array } | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 3) return null;
  const length = bytes[1] | (bytes[2] << 8);
  if (bytes.length !== 3 + length) return null;
  return { type: bytes[0], data: bytes.subarray(3) };
}
