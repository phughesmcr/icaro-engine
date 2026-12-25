// A net socket for tests that run client code without netInit.

import { NetSocket } from "../../src/net/socket.ts";

/** A socket with `fields` set, which netState doesn't count as open */
export function makeSocket(fields: Partial<NetSocket> = {}): NetSocket {
  return Object.assign(new NetSocket(), fields);
}
