// The server side of a net driver test: net_main's real sockets, free
// client slots and the driver under test in slot 1. Each driver's own setup
// and teardown stay with its tests.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/gl_rsurf.ts");

export const netMain = await import("../../src/core/net/net_main.ts");
export const net = await import("../../src/core/net/net.ts");
const net_framing = await import("../../src/platform/net/net_framing.ts");
export const netFraming = await import(
  "../../src/platform/net/net_framing.ts"
);
export const netQsocket = await import("../../src/core/net/net_qsocket.ts");
export const { net_state } = await import("../../src/core/net/net_state.ts");
export const { svs } = await import("../../src/core/server/server.ts");
export const { delay, waitFor } = await import("./fake_webtransport.js");
const { useSockets } = await import("./net_sockets.js");

export const { net_message } = await import(
  "../../src/platform/net/net_framing.ts"
);

export function message(bytes) {
  return { data: new Uint8Array(bytes), cursize: bytes.length };
}

/**
 * Captures console output (conPrintf, Sys_Printf) while `fn` runs, with
 * conPrintf's %s and %d filled in as the console formats them.
 */
export async function captureOutput(fn) {
  const lines = [];
  const original = console.log;
  console.log = (fmt, ...args) => {
    let i = 0;
    const text = String(fmt).replace(
      /%[sd]/g,
      (spec) => i < args.length ? String(args[i++]) : spec,
    );
    lines.push([text, ...args.slice(i)].join(" "));
  };
  try {
    const result = await fn();
    return { result, output: lines.join("\n") };
  } finally {
    console.log = original;
  }
}

/**
 * Installs `sockets` free sockets, `maxclients` free client slots, a fresh
 * `net_message` and a listening driver in slot 1. Returns the function that
 * puts the previous state back; call it after shutting the driver down.
 */
export function setupNetServer(
  { checkNewConnections, maxclients = 2, sockets = 8 },
) {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    data: net_message.data,
    maxsize: net_message.maxsize,
    cursize: net_message.cursize,
    numdrivers: net_state.net_numdrivers,
    drivers: net.net_drivers.slice(0, 2),
    activeconnections: net_state.net_activeconnections,
  };

  const restoreSockets = useSockets(sockets);
  net_state.net_activeconnections = 0;

  svs.maxclients = maxclients;
  svs.clients = [];
  for (let i = 0; i < maxclients; i++) {
    svs.clients.push({ active: false, netconnection: null });
  }

  net_message.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
  net_message.maxsize = net_framing.NET_MAXMESSAGE;
  net_message.cursize = 0;

  net_state.net_numdrivers = 2;
  net.net_drivers[0] = { initialized: false };
  net.net_drivers[1] = {
    initialized: true,
    CheckNewConnections: checkNewConnections,
  };
  net_state.listening = true;

  return function restore() {
    net_state.listening = false;
    net_state.net_numdrivers = saved.numdrivers;
    net.net_drivers[0] = saved.drivers[0];
    net.net_drivers[1] = saved.drivers[1];
    net_state.net_activeconnections = saved.activeconnections;
    restoreSockets();
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    net_message.data = saved.data;
    net_message.maxsize = saved.maxsize;
    net_message.cursize = saved.cursize;
  };
}

/**
 * What svCheckForNewClients does, minus svConnectClient. Throws where the
 * real one would call Sys_Error.
 */
export function svCheckForNewClients() {
  const accepted = [];
  while (true) {
    const ret = netMain.NET_CheckNewConnections();
    if (ret === null) break;

    let i;
    for (i = 0; i < svs.maxclients; i++) {
      if (svs.clients[i].active !== true) break;
    }

    if (i === svs.maxclients) {
      throw new Error("Host_CheckForNewClients: no free clients");
    }

    svs.clients[i].active = true;
    svs.clients[i].netconnection = ret;
    net_state.net_activeconnections++;
    accepted.push(ret);
  }

  return accepted;
}
