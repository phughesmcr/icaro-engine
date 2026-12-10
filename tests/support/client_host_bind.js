// A ClientHost (src/core/host/client_host.ts) for tests that run host.ts,
// host_cmd.ts and cmd.ts against the engine client without Host_Init: the
// client's cls and cl, with every call a no-op. A test passes the client
// calls it exercises (CL_SendCmd, CL_EstablishConnection, ...) in
// `overrides`, as cl_main.ts and cl_demo.ts registered them at load before
// the port. This module imports only client.ts, so it changes no test's
// module order.

import { client_host_state } from "../../src/core/host/client_host.ts";
import { cl, cls } from "../../src/core/client/client.ts";

function noop() {}

/** A ClientHost over the engine client, with `overrides` on top. */
export function TC_ClientHost(overrides = {}) {
  return {
    cls,
    cl,
    cl_name: { string: "player" },
    cl_color: { value: 0 },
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
    CL_Disconnect: noop,
    CL_EstablishConnection: () => Promise.resolve(false),
    CL_NextDemo: noop,
    CL_StopPlayback: noop,
    CL_ClearSignons: noop,
    ...overrides,
  };
}

/**
 * Installs TC_ClientHost(overrides) where Host_Init would, and returns a
 * function that puts the previous one back (call it in `finally`).
 */
export function TC_BindClientHost(overrides = {}) {
  const old = client_host_state.host;
  client_host_state.host = TC_ClientHost(overrides);
  return () => {
    client_host_state.host = old;
  };
}
