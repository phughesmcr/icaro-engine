// A saved and restored server, strings and message buffers for the tests of
// what the server sends a client.

import { SizeBuf } from "../../src/net/sizebuf.ts";
import { prSetStringsData } from "../../src/vm/progs_strings.ts";
import { qcvm } from "../../src/vm/progs.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { serverState } from "./server_state.ts";

/** A client whose player is in the world */
export interface PlayerClient extends Client {
  edict: Edict;
}

/** A new client with these fields set */
export function makeClient(fields: Partial<Client> = {}): Client {
  return Object.assign(new Client(), fields);
}

export function makeMsg(size: number): SizeBuf {
  const msg = new SizeBuf();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

// Save and restore every sv field a test may change (hostShutdownServer
// replaces them all).
export function withSavedServer<T>(fn: () => T): T {
  const saved = Object.assign({}, sv);
  const oldProgsSV = serverState.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    return fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
  }
}

// prGetString reads prStringsData: give offset 0 a one-letter string, so
// v.model = 0 is a non-empty model name
export function withStrings<T>(fn: () => T): T {
  const oldData = qcvm.prStringsData;
  try {
    prSetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    prSetStringsData(oldData);
  }
}

// The snapshot fields of a client that has acknowledged none: its frames
// ring, for a test's stand-in client that svWritePlayersToClient writes to
export function snapshotFields() {
  return {
    frames: new Client().frames,
    outgoingSequence: 0,
    deltaSequence: -1,
  };
}
