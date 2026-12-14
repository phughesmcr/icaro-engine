// The server side of a net driver test: net_main's real sockets, free
// client slots and the driver under test in slot 1. Each driver's own setup
// and teardown stay with its tests.
// @ts-nocheck: converted from JavaScript, not typed yet

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

export const netMain = await import("../../src/net/driver.ts");
export const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
export const netFraming = await import(
  "../../src/net/framing.ts"
);
export const netQsocket = await import("../../src/net/socket_pool.ts");
export const { netState } = await import("../../src/net/globals.ts");
export const { svs } = await import("../../src/server/state.ts");
export const { delay, waitFor } = await import("./fake_webtransport.ts");
const { useSockets } = await import("./net_sockets.ts");

export const { netMessage } = await import(
  "../../src/net/framing.ts"
);

export function message(bytes) {
  return { data: new Uint8Array(bytes), cursize: bytes.length };
}

/**
 * Captures console output (conPrintf, sysPrintf) while `fn` runs, with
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
 * `netMessage` and a listening driver in slot 1. Returns the function that
 * puts the previous state back; call it after shutting the driver down.
 */
export function setupNetServer(
  { checkNewConnections, maxclients = 2, sockets = 8 },
) {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    data: netMessage.data,
    maxsize: netMessage.maxsize,
    cursize: netMessage.cursize,
    numdrivers: netState.netNumDrivers,
    drivers: net.netDrivers.slice(0, 2),
    activeconnections: netState.netActiveConnections,
  };

  const restoreSockets = useSockets(sockets);
  netState.netActiveConnections = 0;

  svs.maxclients = maxclients;
  svs.clients = [];
  for (let i = 0; i < maxclients; i++) {
    svs.clients.push({ active: false, netconnection: null });
  }

  netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
  netMessage.maxsize = net_framing.NET_MAXMESSAGE;
  netMessage.cursize = 0;

  netState.netNumDrivers = 2;
  net.netDrivers[0] = { initialized: false };
  net.netDrivers[1] = {
    initialized: true,
    checkNewConnections,
  };
  netState.listening = true;

  return function restore() {
    netState.listening = false;
    netState.netNumDrivers = saved.numdrivers;
    net.netDrivers[0] = saved.drivers[0];
    net.netDrivers[1] = saved.drivers[1];
    netState.netActiveConnections = saved.activeconnections;
    restoreSockets();
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    netMessage.data = saved.data;
    netMessage.maxsize = saved.maxsize;
    netMessage.cursize = saved.cursize;
  };
}

/**
 * What svCheckForNewClients does, minus svConnectClient. Throws where the
 * real one would call sysError.
 */
export function svCheckForNewClients() {
  const accepted = [];
  while (true) {
    const ret = netMain.netCheckNewConnections();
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
    netState.netActiveConnections++;
    accepted.push(ret);
  }

  return accepted;
}

/**
 * A player that joins a running server (support/server_realm.ts) as a peer:
 * a fake driver in the last slot hands client slot the messages queued
 * (clc_move unreliable, the rest reliable), and keeps what the server sends
 * it, reliable and unreliable, as bytes. connect() opens its socket and
 * connects it as svCheckForNewClients does, then signs it on as a client
 * does (prespawn, spawn, begin), so QuakeC puts its player in the world;
 * signon() signs it on again after a level change. restore() puts back the
 * driver and the slot's connection.
 */
export async function serverPeer(address, slot = 0) {
  const { szClear, szWrite } = await import("../../src/net/sizebuf.ts");
  const { svConnectClient } = await import("../../src/server/signon.ts");
  const { svUser } = await import("../../src/server/state.ts");
  const { svExecuteUserCommand } = await import("../../src/server/player.ts");
  const { clc_move } = await import("../../src/games/shared/protocol.ts");
  const { openSocket } = await import("./net_sockets.ts");

  const queue = [];
  const reliable = [];
  const unreliable = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[driver];
  const keep = (list) => (sock, data) => {
    if (sock === client.netconnection) {
      list.push(data.data.slice(0, data.cursize));
    }
    return 1;
  };
  net.netDrivers[driver] = {
    initialized: true,
    qGetMessage() {
      if (queue.length === 0) return 0;
      const bytes = queue.shift();
      szClear(netMessage);
      szWrite(netMessage, bytes, bytes.length);
      return bytes[0] === clc_move ? 2 : 1;
    },
    qSendMessage: keep(reliable),
    sendUnreliableMessage: keep(unreliable),
    canSendMessage: () => true,
    canSendUnreliableMessage: () => true,
    // its one socket is opened by connect()
    checkNewConnections: () => null,
    connect: () => null,
    listen() {},
    searchForHosts() {},
    shutdown() {},
    close() {},
  };

  const client = svs.clients[slot];
  const connection = client.netconnection;
  function signon() {
    // as svRunClients reads a client's messages
    const player = svUser.svPlayer;
    svUser.svPlayer = client.edict;
    try {
      for (const text of ["prespawn", "spawn", "begin"]) {
        svExecuteUserCommand(client, text, false);
      }
    } finally {
      svUser.svPlayer = player;
    }
    if (client.spawned !== true) throw new Error("serverPeer: not spawned");
  }
  return {
    queue,
    client,
    reliable,
    unreliable,
    connect() {
      // svDropClient closes it
      const sock = openSocket({
        driver,
        address,
        lastMessageTime: Infinity, // never times out
      });
      netState.netActiveConnections++;
      client.netconnection = sock;
      svConnectClient(slot);
      signon();
    },
    signon,
    restore() {
      net.netDrivers[driver] = savedDriver;
      client.netconnection = connection;
    },
  };
}
