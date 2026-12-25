import { assertEqual } from "../support/assert.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import { openSocket, useSockets } from "../support/net_sockets.ts";
import { comArgsState } from "../../src/console/args_state.ts";

await import("../support/server_calls.ts");
// Listen-server rules: -listen in Host_FindMaxClients (WinQuake/host.c), and
// a host tab going away telling its players (hostPageHide, a web addition).

await import("../../src/render/world_surfaces.ts");
const common = await import("../../src/console/args.ts");
const { hostFindMaxClients } = await import("../../src/host/startup.ts");
const { hostPageHide, hostShutdownServer } = await import(
  "../../src/host/abort.ts"
);
const server = await import("../../src/sim/rules_cvars.ts");
const cvar = await import("../../src/console/cvar.ts");
const net = await import("../../src/net/socket.ts");
const { netState } = await import("../../src/net/globals.ts");
const { svs, sv, Client } = await import("../../src/server/state.ts");
const { svc_disconnect } = await import(
  "../../src/games/shared/protocol.ts"
);

function quiet<T>(fn: () => T): T {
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
    // argv, maxclients, deathmatch
    [[], 1, 0],
    [["-listen"], 8, 1],
    [["-listen", "6"], 6, 1],
    [["-listen", "2"], 2, 1],
    [["-listen", "1"], 1, 0],
    [["-listen", "0"], 8, 1],
    [["-listen", "99"], 16, 1],
    [["-listen", "-particles", "9"], 8, 1],
  ] satisfies [args: string[], maxclients: number, deathmatch: number][];

  try {
    for (const [args, maxclients, dm] of cases) {
      common.comInitArgv(["quake", ...args]);
      hostFindMaxClients();
      const label = args.join(" ") || "no flag";
      assertEqual(svs.maxclients, maxclients, label + ": maxclients");
      assertEqual(svs.maxclientslimit, 16, label + ": maxclientslimit");
      assertEqual(svs.clients.length, 16, label + ": client slots");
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
  const sent: number[][] = [];
  let closed = 0;
  let forgot = 0;
  const driver = fakeNetDriver({
    canSendMessage: () => true,
    qSendMessage: (_sock, data) => {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    qGetMessage: () => 0,
    close: () => {
      closed++;
    },
    forgetRefused: () => {
      forgot++;
    },
  });

  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    drivers: net.netDrivers.slice(0, 2),
    numdrivers: netState.netNumDrivers,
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
    netState.netNumDrivers = 2;
    net.netDrivers[0] ??= fakeNetDriver({ initialized: false });
    net.netDrivers[1] = driver;

    // Single player: the server keeps running
    svs.maxclients = 1;
    svs.clients = [remotePlayer()];
    sv.active = true;
    quiet(() => hostPageHide());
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
    quiet(() => hostPageHide());
    // netSendToAll once waited out its 5 s block time on the empty slots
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
    assertEqual(forgot, 1, "the room's refusals end with its server");

    // Nothing running: nothing to do
    sent.length = 0;
    quiet(() => hostPageHide());
    assertEqual(sent.length, 0, "no server, nothing sent");

    // A backed-up connection gets what it is owed once, in order, and nothing
    // waits: no loop here can drain it
    driver.canSendMessage = () => false;
    sent.length = 0;
    closed = 0;
    svs.maxclients = 4;
    svs.clients = [
      remotePlayer(),
      new Client(),
      new Client(),
      new Client(),
    ];
    const stuck = svs.clients[0];
    stuck.message.data[0] = 99;
    stuck.message.cursize = 1; // a pending message, sent before the disconnect
    sv.active = true;
    const stuckStart = performance.now();
    quiet(() => hostPageHide());
    assertEqual(
      performance.now() - stuckStart < 1000,
      true,
      "no wait on a backed-up connection",
    );
    assertEqual(
      sent.map((m) => m[0]).join(),
      "99," + svc_disconnect,
      "its pending message, then the disconnect",
    );
    assertEqual(sv.active, false, "server shut down");
    assertEqual(closed, 1, "connection closed");
    assertEqual(stuck.active, false, "player dropped");

    // Nor does a server Worker: what its page has read arrives only between
    // its frames
    closed = 0;
    svs.maxclients = 1;
    svs.clients = [remotePlayer()];
    svs.clients[0].message.cursize = 1;
    sv.active = true;
    const workerStart = performance.now();
    quiet(() => hostShutdownServer(false));
    assertEqual(
      performance.now() - workerStart < 1000,
      true,
      "no wait in a Worker",
    );
    assertEqual(sv.active, false, "Worker's server shut down");
    assertEqual(closed, 1, "Worker's connection closed");
  } finally {
    restoreSockets();
    netState.netNumDrivers = saved.numdrivers;
    net.netDrivers[0] = saved.drivers[0];
    net.netDrivers[1] = saved.drivers[1];
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.active = saved.active;
  }
});
