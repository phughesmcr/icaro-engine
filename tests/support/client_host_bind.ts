// A ClientHost (src/host/client_port.ts) for tests that run host.ts,
// host/commands/ and cmd.ts against the engine client without hostInit: the
// client's cls and cl, with every call a no-op. A test passes the client
// calls it exercises (clSendCmd, clEstablishConnection, ...) in
// `overrides`, as connection.ts and demo.ts registered them at load before
// the port. This module imports only client.ts, so it changes no test's
// module order.

import {
  type ClientHost,
  clientHostState,
} from "../../src/host/client_port.ts";
import { cl, cls } from "../../src/client/session.ts";

function noop() {}

/** A ClientHost over the engine client, with `overrides` on top. */
export function TC_ClientHost(overrides: Partial<ClientHost> = {}): ClientHost {
  return {
    cls,
    cl,
    cl_name: { string: "player" },
    cl_rate: { value: 0 },
    cl_topcolor: { string: "" },
    cl_bottomcolor: { string: "" },
    sendColors: noop,
    autosave: null,
    clearMemory: noop,
    initPreLocal: noop,
    loadWad: noop,
    initClient: async () => {},
    beforeFrame: noop,
    sendCmd: noop,
    accumulateCmd: () => false,
    readFromServer: noop,
    isXRActive: () => false,
    renderFrame: noop,
    updateAudio: noop,
    endLoadingPlaque: noop,
    onServerShutdown: noop,
    shutdownClient: noop,
    clDisconnect: noop,
    clEstablishConnection: () => Promise.resolve(false),
    clReconnect: noop,
    clCancelReconnect: noop,
    clNextDemo: noop,
    clStopPlayback: noop,
    clClearSignons: noop,
    ...overrides,
  };
}

/**
 * Installs TC_ClientHost(overrides) where hostInit would, and returns a
 * function that puts the previous one back (call it in `finally`).
 */
export function TC_BindClientHost(
  overrides: Partial<ClientHost> = {},
): () => void {
  const old = clientHostState.host;
  clientHostState.host = TC_ClientHost(overrides);
  return () => {
    clientHostState.host = old;
  };
}
