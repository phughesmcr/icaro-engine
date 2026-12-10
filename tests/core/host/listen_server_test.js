import { assertEqual } from "../../support/assert.js";
import { openSocket, useSockets } from "../../support/net_sockets.js";
import { comArgsState } from "../../../src/core/common/com_args_state.ts";
// Listen-server rules: -listen in Host_FindMaxClients (WinQuake/host.c), and
// a host tab going away telling its players (Host_PageHide, a web addition).

await import("../../../src/render/gl_rsurf.ts");
const common = await import("../../../src/core/common/common.ts");
const host = await import("../../../src/core/host/host.ts");
const server = await import("../../../src/core/server/server.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const net = await import("../../../src/core/net/net.ts");
const { net_state } = await import("../../../src/core/net/net_state.ts");
const { svs, sv, Client } = await import(
  "../../../src/core/server/server.ts"
);
const { svc_disconnect } = await import(
  "../../../src/games/shared/protocol.ts"
);

function quiet(fn) {
  const original = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = original;
  }
}

Deno.test("Host_FindMaxClients: -listen sets the slots and deathmatch as in the C", () => {
  const savedArgv = comArgsState.comArgv.slice();
  const saved = {
    maxclients: svs.maxclients,
    limit: svs.maxclientslimit,
    clients: svs.clients,
  };
  if (cvar.cvarFindVar("deathmatch") === null) {
    cvar.cvarRegisterVariable(server.deathmatch);
  }
  const savedDeathmatch = cvar.cvarVariableString("deathmatch");

  const cases = [
    // argv, maxclients, maxclientslimit, deathmatch
    [[], 1, 4, 0],
    [["-listen"], 8, 8, 1],
    [["-listen", "6"], 6, 6, 1],
    [["-listen", "2"], 2, 4, 1],
    [["-listen", "1"], 1, 4, 0],
    [["-listen", "0"], 8, 8, 1],
    [["-listen", "99"], 16, 16, 1],
    [["-listen", "-particles", "9"], 8, 8, 1],
  ];

  try {
    for (const [args, maxclients, limit, dm] of cases) {
      common.comInitArgv(["quake", ...args]);
      host.Host_FindMaxClients();
      const label = args.join(" ") || "no flag";
      assertEqual(svs.maxclients, maxclients, label + ": maxclients");
      assertEqual(svs.maxclientslimit, limit, label + ": maxclientslimit");
      assertEqual(svs.clients.length, limit, label + ": client slots");
      assertEqual(server.deathmatch.value, dm, label + ": deathmatch");
    }
  } finally {
    common.comInitArgv(savedArgv);
    svs.maxclients = saved.maxclients;
    svs.maxclientslimit = saved.limit;
    svs.clients = saved.clients;
    cvar.cvarSet("deathmatch", savedDeathmatch);
  }
});

Deno.test("Host_PageHide: a listen server sends svc_disconnect to its players; single player does nothing", () => {
  // A remote driver in slot 1 that records what it sends
  const sent = [];
  let closed = 0;
  const driver = {
    initialized: true,
    CanSendMessage: () => true,
    QSendMessage: (_sock, data) => {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    QGetMessage: () => 0,
    Close: () => {
      closed++;
    },
  };

  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    drivers: net.net_drivers.slice(0, 2),
    numdrivers: net_state.net_numdrivers,
    active: sv.active,
  };
  const restoreSockets = useSockets(4);

  function remotePlayer() {
    const sock = openSocket({ driver: 1 });
    const c = new Client();
    c.active = true;
    c.spawned = false; // no QuakeC to run
    c.name = "joiner";
    c.netconnection = sock;
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    return c;
  }

  try {
    net_state.net_numdrivers = 2;
    net.net_drivers[1] = driver;

    // Single player: the server keeps running
    svs.maxclients = 1;
    svs.clients = [remotePlayer()];
    sv.active = true;
    quiet(() => host.Host_PageHide());
    assertEqual(sv.active, true, "single player untouched");
    assertEqual(sent.length, 0, "nothing sent");

    // Listen server with one remote player
    svs.maxclients = 4;
    svs.clients = [
      remotePlayer(),
      new Client(),
      new Client(),
      new Client(),
    ];
    const player = svs.clients[0];
    const start = performance.now();
    quiet(() => host.Host_PageHide());
    // NET_SendToAll once waited out its 5 s block time on the empty slots
    assertEqual(
      performance.now() - start < 1000,
      true,
      "no wait on empty slots",
    );
    assertEqual(sv.active, false, "server shut down");
    assertEqual(sent.length > 0, true, "something sent");
    assertEqual(
      sent.every((m) => m.includes(svc_disconnect)),
      true,
      "svc_disconnect sent: " + JSON.stringify(sent),
    );
    assertEqual(closed, 1, "connection closed");
    assertEqual(player.active, false, "player dropped");

    // Nothing running: nothing to do
    sent.length = 0;
    quiet(() => host.Host_PageHide());
    assertEqual(sent.length, 0, "no server, nothing sent");

    // A backed-up connection: a closing tab tries once instead of waiting
    // 3 s for the flush and 5 s in NET_SendToAll
    driver.CanSendMessage = () => false;
    closed = 0;
    svs.maxclients = 4;
    svs.clients = [
      remotePlayer(),
      new Client(),
      new Client(),
      new Client(),
    ];
    const stuck = svs.clients[0];
    stuck.message.cursize = 1; // a pending message the flush loop can't send
    sv.active = true;
    const stuckStart = performance.now();
    quiet(() => host.Host_PageHide());
    assertEqual(
      performance.now() - stuckStart < 1000,
      true,
      "no wait on a backed-up connection",
    );
    assertEqual(sv.active, false, "server shut down");
    assertEqual(closed, 1, "connection closed");
    assertEqual(stuck.active, false, "player dropped");

    // A server Worker never waits either, single player included: what its
    // page has read arrives only between its frames
    closed = 0;
    svs.maxclients = 1;
    svs.clients = [remotePlayer()];
    svs.clients[0].message.cursize = 1;
    sv.active = true;
    host.Host_SetShutdownNoWait(true);
    const workerStart = performance.now();
    try {
      quiet(() => host.Host_ShutdownServer(false));
    } finally {
      host.Host_SetShutdownNoWait(false);
    }
    assertEqual(
      performance.now() - workerStart < 1000,
      true,
      "no wait in a Worker",
    );
    assertEqual(sv.active, false, "Worker's server shut down");
    assertEqual(closed, 1, "Worker's connection closed");
  } finally {
    restoreSockets();
    net_state.net_numdrivers = saved.numdrivers;
    net.net_drivers[0] = saved.drivers[0];
    net.net_drivers[1] = saved.drivers[1];
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.active = saved.active;
  }
});
