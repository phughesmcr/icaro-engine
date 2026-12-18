// The server side of a net driver test: net_main's real sockets, free
// client slots and the driver under test in slot 1. Each driver's own setup
// and teardown stay with its tests.
// @ts-nocheck: converted from JavaScript, not typed yet

export const netMain = await import("../../src/net/driver.ts");
export const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
export const netFraming = await import(
  "../../src/net/framing.ts"
);
export const netQsocket = await import("../../src/net/socket_pool.ts");
export const { netState } = await import("../../src/net/globals.ts");
export const { svs } = await import("../../src/server/state.ts");
const { useSockets } = await import("./net_sockets.ts");

export const { netMessage } = await import(
  "../../src/net/framing.ts"
);

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Poll until predicate() is true or timeoutMs passes.
export async function waitFor(
  predicate,
  timeoutMs = 2000,
  label = "condition",
) {
  const start = performance.now();
  while (predicate() !== true) {
    if (performance.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for " + label);
    }
    await delay(2);
  }
}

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
 * The lines fn logs about joins ("Join refused", "Join dropped") with the room
 * server's quiet log filter on, as game_server.ts sets it.
 */
export async function captureJoinLog(fn) {
  const previous = globalThis.__ICARO_QUIET_LOGS;
  globalThis.__ICARO_QUIET_LOGS = true;
  try {
    const { output } = await captureOutput(fn);
    return output.split("\n").filter((line) => line.startsWith("Join "));
  } finally {
    globalThis.__ICARO_QUIET_LOGS = previous;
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

const { svUser } = await import("../../src/server/state.ts");
const { svExecuteUserCommand } = await import("../../src/server/player.ts");

/** Signs a connected client on as its player would: prespawn, spawn, begin */
function signOn(client) {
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
  if (client.spawned !== true) throw new Error("signOn: not spawned");
}

/**
 * A player that joins a running server (support/server_realm.ts) as a peer:
 * a fake driver in the last slot hands client slot the messages queued
 * (clc_move unreliable, the rest reliable), and keeps what the server sends
 * it, reliable and unreliable, as bytes. connect() opens its socket and
 * connects it as svCheckForNewClients does; the first connect() (or
 * connect(true)) also signs it on as a client does (prespawn, spawn, begin),
 * so QuakeC puts its player in the world. signon() signs it on again after a
 * level change. restore() puts back the
 * driver and the slot's connection.
 */
export async function serverPeer(
  address: string,
  slot = 0,
  secret: Uint8Array | null = null,
) {
  const { szClear, szWrite } = await import("../../src/net/sizebuf.ts");
  const { svConnectClient } = await import("../../src/server/signon.ts");
  const { clc_move } = await import("../../src/games/shared/protocol.ts");
  const { openSocket } = await import("./net_sockets.ts");

  const queue = [];
  const waiting = [];
  const refusedSecrets = [];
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
  let lost = false;
  let canSend = true;
  net.netDrivers[driver] = {
    initialized: true,
    qGetMessage() {
      if (lost) return -1;
      if (queue.length === 0) return 0;
      const bytes = queue.shift();
      szClear(netMessage);
      szWrite(netMessage, bytes, bytes.length);
      return bytes[0] === clc_move ? 2 : 1;
    },
    qSendMessage: keep(reliable),
    sendUnreliableMessage: keep(unreliable),
    refuseSecret: (secret) => refusedSecrets.push(secret),
    canSendMessage: () => canSend,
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
  const signon = () => signOn(client);
  let signedOn = false;
  return {
    queue,
    waiting,
    refusedSecrets,
    /** whether the connection takes a reliable message now */
    setCanSend(can) {
      canSend = can;
    },
    client,
    /** the connection dies: the server's next read of it fails */
    lose() {
      lost = true;
    },
    reliable,
    unreliable,
    /**
     * A connection that has passed the hello and waits for
     * svCheckForNewClients, as the room server's accept queue holds it:
     * carrying its secret (null: none, as a local client's)
     */
    arrive(arrivingSecret = secret) {
      lost = false;
      // as a driver takes it in: a full room refuses a stranger, so one that
      // is there was queued while a slot was free
      const sock = netQsocket.netNewQSocket(driver, 0, arrivingSecret) ??
        openSocket({ driver });
      Object.assign(sock, {
        driver,
        address,
        resumeSecret: arrivingSecret,
        lastMessageTime: Infinity,
      });
      // netCheckNewConnections looks at the drivers below netNumDrivers, and
      // at the others only while listening
      for (let i = 0; i < net.MAX_NET_DRIVERS; i++) {
        net.netDrivers[i] ??= { initialized: false };
      }
      netState.netNumDrivers = net.MAX_NET_DRIVERS;
      netState.listening = true;
      waiting.push(sock);
      net.netDrivers[driver].checkNewConnections = () =>
        waiting.shift() ?? null;
      return sock;
    },
    connect(signs = signedOn === false, connSecret = secret) {
      // svDropClient closes it
      const sock = openSocket({
        driver,
        address,
        resumeSecret: connSecret,
        lastMessageTime: Infinity, // never times out
      });
      lost = false;
      netState.netActiveConnections++;
      client.netconnection = sock;
      svConnectClient(slot);
      // the first signs it on; later ones keep that player, spawned, as
      // the headless host's loopback player did
      if (signs === true) {
        signon();
        signedOn = true;
      } else {
        client.spawned = true;
      }
    },
    signon,
    restore() {
      net.netDrivers[driver] = savedDriver;
      client.netconnection = connection;
    },
  };
}

/**
 * A player that joins a running server over the loopback driver, as a
 * listen server's own player does: the server's end is client slot's
 * connection, and read() takes what reached the player's end, each message
 * as [netGetMessage's kind, its bytes]. signon() signs it on (prespawn,
 * spawn, begin); close() closes both ends.
 */
export async function loopbackPeer(slot = 0) {
  const loop = await import("../../src/net/loopback.ts");
  const { svConnectClient } = await import("../../src/server/signon.ts");
  const client = svs.clients[slot];
  const end = loop.loopConnect("local");
  const server = loop.loopCheckNewConnections();
  if (end === null || server === null) {
    throw new Error("loopbackPeer: no loopback connection");
  }
  netState.netActiveConnections++;
  client.netconnection = server;
  svConnectClient(slot);
  return {
    client,
    server,
    end,
    read() {
      const got = [];
      for (let kind; (kind = loop.loopGetMessage(end)) !== 0;) {
        got.push([kind, netMessage.data.slice(0, netMessage.cursize)]);
      }
      return got;
    },
    signon: () => signOn(client),
    close() {
      loop.loopClose(end);
      if (client.netconnection === server) loop.loopClose(server);
    },
  };
}
