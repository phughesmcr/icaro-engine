// Origin: Icaro
/**
 * A protocol reader's shape and its handler table, shared by the stream
 * readers (message.ts) and the demo readers (demo/readers.ts).
 * @module
 */

import { clParseIllegible } from "./svc.ts";

/** An svc handler; it takes the command byte */
export type SvcHandler = (cmd: number) => void;

/**
 * A reader's handler table: 256 entries, one per command byte. `entries` is
 * a list of [svc, handler] pairs; other numbers below 128 are illegible, and
 * 128 to 255 go to `fastupdate`.
 */
export function clBuildHandlers(
  entries: [number, SvcHandler][],
  fastupdate: SvcHandler,
): SvcHandler[] {
  const handlers: SvcHandler[] = new Array(256).fill(clParseIllegible);
  for (let i = 128; i < 256; i++) {
    handlers[i] = fastupdate;
  }
  for (let i = 0; i < entries.length; i++) {
    handlers[entries[i][0]] = entries[i][1];
  }
  return handlers;
}

// A protocol reader (docs/design/protocol-design.md, "Client dispatch"): the
// protocol number, the function that sets the coordinate and angle modes
// from the protocol flags, and the handler table. Not in C, where one switch
// in clParseServerMessage tests cl.protocol inside the shared parsers.

/** A protocol reader */
export type ClReader = {
  protocol: number;
  setmodes: (flags: number) => void;
  handlers: SvcHandler[];
  /** The table for a stream with FTE2 extensions; absent: none are read */
  fteHandlers?: SvcHandler[];
};
