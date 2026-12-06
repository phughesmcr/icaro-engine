import { assert, assertEqual } from "./support/assert.js";
import { key_state } from "../src/core/key_state.ts"; // Lobby signaller tests (src/net_rtclobby.ts): this tab hosts a room and joins
// it, through the real lobby (server/lobby_rtc.ts) behind in-memory
// WebSockets (tests/support/fake_websocket.js) and the WebRTC driver over in-memory
// peer connections (tests/support/fake_webrtc.js).

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../src/render/gl_rsurf.ts");

const rtc = await import("../src/platform/browser/net_webrtc.ts");
const netMain = await import("../src/core/net_main.ts");
const { NET_RegisterBrowserTransports } = await import(
  "../src/app/net_browser.ts"
);
NET_RegisterBrowserTransports();
const net = await import("../src/core/net.ts");
const { net_state } = await import("../src/core/net_state.ts");
const { sv, svs } = await import("../src/core/server/server.ts");
const { cvar_t, Cvar_FindVar, Cvar_RegisterVariable, Cvar_Set } = await import(
  "../src/core/cvar.ts"
);
const {
  RTCLobby_Init,
  RTCLobby_CanHost,
  RTCLobby_HostRoom,
  RTCLobby_ServerShutdown,
  RTCLobby_SetTimeouts,
  RTCLobby_GetStateForTest,
  RTCLobby_SetTurnstileTokenSource,
  RTCLOBBY_ROOM_CODE,
} = await import("../src/platform/browser/net_rtclobby.ts");
const { RtcLobby } = await import("../server/lobby_rtc.ts");
const { Lobby_DecodeFrame, Lobby_EncodeFrame } = await import(
  "../server/lobby_protocol.ts"
);
const clr = await import("../src/core/client/cl_reconnect.ts");
const keys = await import("../src/core/keys.ts");
const { FakeRTCPeerConnection } = await import("./support/fake_webrtc.js");
const { createFakeWebSocketPair, OPEN } = await import(
  "./support/fake_websocket.js"
);

const { net_message } = net;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000, label = "condition") {
  const start = performance.now();
  while (predicate() !== true) {
    if (performance.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for " + label);
    }
    await delay(2);
  }
}

// Capture console output (Con_Printf) while fn runs.
async function captureOutput(fn) {
  const lines = [];
  const original = console.log;
  console.log = (fmt, ...args) => {
    let i = 0;
    lines.push(String(fmt).replace(/%[sd]/g, () => String(args[i++])));
  };
  try {
    const result = await fn();
    return { result, output: lines.join("\n") };
  } finally {
    console.log = original;
  }
}

globalThis.RTCPeerConnection = FakeRTCPeerConnection;
assertEqual(rtc.RTC_Init(), 0, "RTC_Init");
rtc.RTC_SetTimeouts({
  connectMs: 1500,
  handshakeMs: 300,
  pendingAcceptMs: 400,
  closeFlushMs: 300,
});
RTCLobby_SetTimeouts({
  requestMs: 1000,
  spawnMs: 1000,
  pollMs: 5,
  heartbeatMs: 60000,
});

const LOBBY_URL = "ws://lobby.test/lobby";

// The exit rules RTCLobby_HostRoom resets; host.ts registers them in a page
for (const name of ["noexit", "samelevel"]) {
  if (Cvar_FindVar(name) === null) Cvar_RegisterVariable(new cvar_t(name, "0"));
}

// The lobby, behind a WebSocket stub: each new WebSocket( url ) is the client
// end of a fake pair whose server end runs RtcLobby, as lobby_server.ts does
function makeLobbyServer(turnstile = null, iceServers = null) {
  const lobby = new RtcLobby({
    iceServers: iceServers ?? (() => [{ urls: "stun:stun.example.test" }]),
    turnstile,
  });
  const sockets = new Map(); // session id -> server end
  // delays: per new socket, in order, its message delay (ms)
  const server = { lobby, sockets, opened: 0, delays: [] };

  globalThis.WebSocket = function (url) {
    const { client, server: end } = createFakeWebSocketPair(
      url,
      server.delays.shift() ?? 1,
    );
    const sid = "s" + (++server.opened);
    sockets.set(sid, end);
    lobby.open(sid, "10.0.0." + server.opened, Date.now());

    end.onmessage = async (event) => {
      const msg = Lobby_DecodeFrame(new Uint8Array(event.data));
      if (msg === null) return;
      const frames = await lobby.handle(sid, msg.type, msg.data, Date.now());
      for (const frame of frames ?? []) {
        const to = sockets.get(frame.to);
        if (to !== undefined && to.readyState === OPEN) {
          to.send(Lobby_EncodeFrame(frame.type, frame.data));
        }
      }
    };
    end.onclose = () => {
      lobby.close(sid);
      sockets.delete(sid);
    };

    client.open();
    return client;
  };

  return server;
}

function roles(lobby) {
  return [...lobby.sessions.values()].map((s) => s.role);
}

// Host setup, as in net_webrtc_test.js: the WebRTC driver in slot 1, a
// listening server with free client slots
function setup({ maxclients = 2, turnstile = null, iceServers = null } = {}) {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    spawncount: svs.spawncount,
    active: sv.active,
    name: sv.name,
    data: net_message.data,
    maxsize: net_message.maxsize,
    cursize: net_message.cursize,
    numdrivers: net_state.net_numdrivers,
    drivers: net.net_drivers.slice(0, 2),
    activeconnections: net_state.net_activeconnections,
  };

  net_state.net_activeSockets = null;
  let free = null;
  for (let i = 0; i < 8; i++) {
    const s = new net.qsocket_t();
    s.next = free;
    s.disconnected = true;
    free = s;
  }

  net_state.net_freeSockets = free;
  net_state.net_activeconnections = 0;

  svs.maxclients = maxclients;
  svs.clients = [];
  for (let i = 0; i < maxclients; i++) {
    svs.clients.push({ active: false, netconnection: null });
  }
  sv.active = false;

  net_message.data = new Uint8Array(net.NET_MAXMESSAGE);
  net_message.maxsize = net.NET_MAXMESSAGE;
  net_message.cursize = 0;

  net_state.net_numdrivers = 2;
  net.net_drivers[0] = { initialized: false };
  net.net_drivers[1] = {
    initialized: true,
    CheckNewConnections: rtc.RTC_CheckNewConnections,
  };
  rtc.RTC_SetDriverLevel(1);
  net_state.listening = true;
  rtc.RTC_Listen(true);
  FakeRTCPeerConnection.instances.length = 0;

  const lobbyServer = makeLobbyServer(turnstile, iceServers);
  RTCLobby_Init(() => LOBBY_URL, () => true); // net_main.ts passes its "listening"
  Cvar_Set("noexit", "0");
  Cvar_Set("samelevel", "0");

  const teardown = async function () {
    rtc.RTC_Shutdown();
    assertEqual(rtc.RTC_Init(), 0, "RTC_Init again");
    rtc.RTC_SetSignaller(null);
    // Let the fakes' delivery and close timers run out
    await delay(30);
    delete globalThis.WebSocket;
    Cvar_Set("noexit", "0");
    Cvar_Set("samelevel", "0");

    net_state.listening = false;
    net_state.net_driverlevel = 0;
    net_state.net_numdrivers = saved.numdrivers;
    net.net_drivers[0] = saved.drivers[0];
    net.net_drivers[1] = saved.drivers[1];
    net_state.net_activeconnections = saved.activeconnections;
    net_state.net_activeSockets = null;
    net_state.net_freeSockets = null;
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    svs.spawncount = saved.spawncount;
    sv.active = saved.active;
    sv.name = saved.name;
    net_message.data = saved.data;
    net_message.maxsize = saved.maxsize;
    net_message.cursize = saved.cursize;
  };

  return { lobbyServer, teardown };
}

// SV_SpawnServer, as far as RTCLobby_HostRoom looks
function spawn(map = "e1m2") {
  sv.name = map;
  sv.active = true;
  svs.spawncount++;
}

// What SV_CheckForNewClients does, minus SV_ConnectClient.
function svCheckForNewClients() {
  const accepted = [];
  while (true) {
    const ret = netMain.NET_CheckNewConnections();
    if (ret == null) break;
    const i = svs.clients.findIndex((c) => c.active !== true);
    if (i < 0) throw new Error("no free clients");
    svs.clients[i].active = true;
    svs.clients[i].netconnection = ret;
    net_state.net_activeconnections++;
    accepted.push(ret);
  }

  return accepted;
}

// Host a room from this tab and join it, as the first test does by hand
async function hostAndJoin() {
  const hosting = RTCLobby_HostRoom(
    { hostName: "Tester" },
    svs.spawncount,
    false,
  );
  spawn();
  const room = await hosting;
  const address = "rtc:" + room.id;
  const sock = await rtc.RTC_Connect(address);
  assert(sock !== null, "joiner connected");
  const [serverSock] = svCheckForNewClients();
  assert(serverSock !== undefined, "host accepted the joiner");
  return { room, address, sock, serverSock };
}

// The reconnect controller (src/cl_reconnect.ts) with a connect that runs the
// driver quietly, as CL_EstablishConnection( host, true ) does, and timers the
// test fires by hand
function makeReconnect() {
  const env = { timers: [], nextId: 1, giveUps: [], socks: [] };
  clr.CLR_Init({
    connect: async (host) => {
      netMain.NET_SetQuietConnect(true);
      const pending = rtc.RTC_Connect(host); // reads the flag at once
      netMain.NET_SetQuietConnect(false);
      const sock = await pending;
      if (sock !== null) env.socks.push(sock);
      return sock !== null;
    },
    canReconnect: () => true,
    isHidden: () => false,
    print: () => {},
    notify: () => {},
    giveUp: (reason) => env.giveUps.push(reason),
    now: () => 0,
    setTimer: (fn, _ms) => {
      const id = env.nextId++;
      env.timers.push({ id, fn });
      return id;
    },
    clearTimer: (id) => {
      env.timers = env.timers.filter((t) => t.id !== id);
    },
  });
  env.fire = async () => {
    const t = env.timers.shift();
    if (t === undefined) throw new Error("no retry scheduled");
    await t.fn();
  };
  return env;
}

// The joiner's side of a dropped connection, as CL_ReadFromServer and
// CL_Disconnect see it: NET_GetMessage flags the socket lost, the socket is
// closed, and the reconnect starts
async function joinerLosesConnection(sock) {
  await waitFor(
    () => sock.driverdata.dead === true,
    1000,
    "the joiner sees the drop",
  );
  net.net_drivers[1].QGetMessage = rtc.RTC_QGetMessage;
  assertEqual(netMain.NET_GetMessage(sock), -1, "the read fails");
  assertEqual(sock.lost, true, "flagged lost, not a deliberate disconnect");
  rtc.RTC_Close(sock);
  netMain.NET_FreeQSocket(sock);
  assertEqual(clr.CLR_ConnectionLost(), true, "a reconnect starts");
}

// What SV_DropClient does for the host's side of a dead joiner
function hostDropsClient(serverSock) {
  rtc.RTC_Close(serverSock);
  netMain.NET_FreeQSocket(serverSock);
  const client = svs.clients.find((c) => c.netconnection === serverSock);
  client.active = false;
  client.netconnection = null;
  net_state.net_activeconnections--;
}

// Tests

Deno.test("RTC lobby: host a room once the map is up, join it by code, heartbeat and end it", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    assertEqual(RTCLobby_CanHost(), true, "a WebSocket lobby can host");

    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester", public: true, options: { coop: 0 } },
      svs.spawncount,
      false,
    );
    await delay(20);
    assertEqual(lobbyServer.opened, 0, "no lobby socket before the map spawns");

    spawn("e1m2");
    const room = await hosting;
    assert(RTCLOBBY_ROOM_CODE.test(room.id), "an 8-character code: " + room.id);
    assertEqual(room.map, "e1m2", "the map that spawned");
    assertEqual(room.maxPlayers, 2, "max players from svs.maxclients");
    assertEqual(room.public, true, "listed");
    const listed = lobbyServer.lobby.listRooms(Date.now()).find((r) =>
      r.id === room.id
    );
    assert(
      listed !== undefined && listed.hostName === "Tester",
      "in the room list",
    );

    // Join it from this tab: the driver asks the lobby, signals through it,
    // then drops its lobby socket
    const sock = await rtc.RTC_Connect("rtc:" + room.id);
    assert(sock !== null, "joiner connected");
    assertEqual(svCheckForNewClients().length, 1, "host accepted the joiner");
    await waitFor(
      () =>
        RTCLobby_GetStateForTest().join === null &&
        roles(lobbyServer.lobby).length === 1,
      1000,
      "the joiner leaves the lobby",
    );
    assertEqual(roles(lobbyServer.lobby)[0], "host", "the host stays");

    // The player count reaches the lobby at once
    svs.clients[1].active = true;
    await waitFor(
      () => lobbyServer.lobby.rooms.get(room.id).room.players === 2,
      1000,
      "heartbeat with 2 players",
    );

    // The server shuts down: the room goes
    RTCLobby_ServerShutdown();
    assertEqual(RTCLobby_GetStateForTest().host, null, "host session ended");
    await waitFor(
      () => lobbyServer.lobby.hasRoom(room.id) === false,
      1000,
      "room removed",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a host's fresh ICE servers from a heartbeat go to joiners that connect later", async () => {
  // Each mint is a new TURN credential, as the Cloudflare lobby's would be
  let minted = 0;
  const iceServers = (_ip, role) => {
    minted++;
    return [{
      urls: ["turn:turn.example.test:3478"],
      username: role + minted,
      credential: "c",
    }];
  };
  const { lobbyServer, teardown } = setup({ maxclients: 3, iceServers });
  try {
    const { room } = await hostAndJoin();
    const host = RTCLobby_GetStateForTest().host;
    const first = host.iceServers[0].username;
    assert(first.startsWith("host"), "the host's own credentials: " + first);
    await waitFor(
      () => RTCLobby_GetStateForTest().join === null,
      1000,
      "the joiner leaves the lobby",
    );
    const opened = FakeRTCPeerConnection.instances.slice();

    // Due at once: the next heartbeat (a player count change) brings more
    lobbyServer.lobby.iceRefreshMs = 0;
    svs.clients[1].active = true;
    await waitFor(
      () => host.iceServers[0].username !== first,
      1000,
      "fresh ICE servers from the heartbeat",
    );
    const fresh = host.iceServers[0].username;
    assert(fresh.startsWith("host"), "a host credential: " + fresh);
    for (const pc of opened) {
      assert(
        pc.config.iceServers.every((s) => s.username !== fresh),
        "open connections keep the servers they started with",
      );
    }

    // An empty LOBBY_ICE keeps them
    const [sid] = [...lobbyServer.lobby.sessions.values()]
      .filter((s) => s.role === "host").map((s) => s.sid);
    lobbyServer.sockets.get(sid).send(Lobby_EncodeFrame(
      0x84,
      new TextEncoder().encode("[]"),
    ));
    await delay(10);
    assertEqual(host.iceServers[0].username, fresh, "empty list ignored");

    // A joiner that offers now gets an answer from a connection made with
    // the fresh servers (another tab: a raw lobby socket, no join session
    // here)
    const before = FakeRTCPeerConnection.instances.length;
    const ws = new WebSocket(LOBBY_URL);
    ws.binaryType = "arraybuffer";
    await waitFor(() => ws.readyState === OPEN, 1000, "the socket opens");
    ws.send(Lobby_EncodeFrame(0x02, new TextEncoder().encode(room.id)));
    await delay(10);
    ws.send(Lobby_EncodeFrame(
      0x05,
      new TextEncoder().encode(JSON.stringify({
        to: room.id,
        kind: "offer",
        data: { type: "offer", sdp: "v=0 fake-offer-other-tab" },
      })),
    ));
    await waitFor(
      () => FakeRTCPeerConnection.instances.length > before,
      1000,
      "the host answers the offer",
    );
    const answerer = FakeRTCPeerConnection.instances.at(-1);
    assertEqual(
      answerer.config.iceServers[0].username,
      fresh,
      "the new connection uses the fresh servers",
    );
    ws.close();
  } finally {
    RTCLobby_ServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: a joiner renews its TURN credentials through the lobby and restarts ICE", async () => {
  let minted = 0;
  const iceServers = (_ip, role) => [{
    urls: ["turn:turn.example.test:3478"],
    username: role + ++minted,
    credential: "c",
  }];
  const { lobbyServer, teardown } = setup({ iceServers });
  try {
    lobbyServer.lobby.iceTtlSeconds = 1; // renews after half a second
    const { sock, serverSock } = await hostAndJoin();
    const guestPc = sock.driverdata.pc;
    const hostPc = serverSock.driverdata.pc;
    const first = guestPc.config.iceServers[0].username;
    const sockets = lobbyServer.opened;

    await waitFor(
      () => guestPc.restarts === 1 && hostPc.configurations.length === 1,
      2000,
      "renewal and restart",
    );
    assertEqual(lobbyServer.opened, sockets + 1, "one lobby socket for it");
    const fresh = guestPc.configurations[0].iceServers[0].username;
    assert(fresh.startsWith("joiner") && fresh !== first, "fresh: " + fresh);
    assertEqual(sock.driverdata.pc, guestPc, "same connection");
    assertEqual(svCheckForNewClients().length, 0, "no new client");
    await waitFor(
      () => !roles(lobbyServer.lobby).includes(null),
      1000,
      "the renewal's socket closes",
    );
    rtc.RTC_Close(sock);
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a lobby error ends the join and closes its socket", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    const { result, output } = await captureOutput(() =>
      rtc.RTC_Connect("rtc:ABCDEFGH")
    );
    assertEqual(result, null, "connect failed");
    assert(
      output.includes("Room not found"),
      "the lobby's reason shown: " + output,
    );
    assertEqual(
      FakeRTCPeerConnection.instances.length,
      0,
      "no peer connection made",
    );
    await waitFor(
      () => lobbyServer.lobby.sessions.size === 0,
      1000,
      "the joiner's socket closed",
    );
    assertEqual(RTCLobby_GetStateForTest().join, null, "no join session");
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a joiner whose connection drops reconnects to the room by code", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  key_state.key_dest = keys.key_game;
  try {
    const { address, sock, serverSock } = await hostAndJoin();
    clr.CLR_Connected(address);

    // The joiner's data channel closes under it
    sock.driverdata.reliable.close();
    await joinerLosesConnection(sock);
    await waitFor(
      () => serverSock.driverdata.dead === true,
      1000,
      "the host sees the drop",
    );
    hostDropsClient(serverSock);

    await env.fire();
    assertEqual(env.socks.length, 1, "the retry connected");
    assertEqual(env.socks[0].address, address, "to the same room");
    assertEqual(clr.CLR_Phase(), "idle", "reconnected");
    assertEqual(clr.CLR_HasSession(), true, "still worth restoring");
    assertEqual(svCheckForNewClients().length, 1, "the host took it back");
    assertEqual(env.giveUps.length, 0, "no give up");
    await waitFor(
      () => roles(lobbyServer.lobby).join() === "host",
      1000,
      "the joiner leaves the lobby again",
    );
  } finally {
    clr.CLR_Cancel();
    await teardown();
  }
});

Deno.test("RTC lobby: a reconnect to a room whose host left gives up at once, without the menu", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  key_state.key_dest = keys.key_game;
  try {
    const { room, address, sock, serverSock } = await hostAndJoin();
    clr.CLR_Connected(address);

    // The host's tab goes: its room leaves the lobby and its peers close
    RTCLobby_ServerShutdown();
    hostDropsClient(serverSock);
    await waitFor(
      () => lobbyServer.lobby.hasRoom(room.id) === false,
      1000,
      "room removed",
    );
    await joinerLosesConnection(sock);

    const { output } = await captureOutput(() => env.fire());
    assert(
      output.includes("Room not found"),
      "lobby's reason logged: " + output,
    );
    assertEqual(
      env.giveUps.join("|"),
      "The host has left the room",
      "one give up, saying why",
    );
    assertEqual(env.timers.length, 0, "no further retry");
    assertEqual(clr.CLR_HasSession(), false, "session forgotten");
    assertEqual(env.socks.length, 0, "never connected");
    assertEqual(key_state.key_dest, keys.key_game, "the driver showed no menu");
  } finally {
    clr.CLR_Cancel();
    key_state.key_dest = keys.key_game;
    await teardown();
  }
});

Deno.test("RTC lobby: a reconnect the lobby turns away as full keeps retrying", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  key_state.key_dest = keys.key_game;
  try {
    svs.clients[0].active = true; // the host's own player: one slot left
    const { room, address, sock } = await hostAndJoin();
    clr.CLR_Connected(address);
    await waitFor(
      () => lobbyServer.lobby.rooms.get(room.id).room.players === 2,
      1000,
      "the lobby counts the joiner",
    );

    // The host hasn't dropped the old client yet, so its slot is taken
    sock.driverdata.reliable.close();
    await joinerLosesConnection(sock);

    const { output } = await captureOutput(() => env.fire());
    assert(output.includes("Room is full"), "lobby's reason logged: " + output);
    assertEqual(env.giveUps.length, 0, "not given up");
    assertEqual(clr.CLR_Phase(), "waiting", "another retry scheduled");
    assertEqual(env.timers.length, 1, "one timer");
    assertEqual(key_state.key_dest, keys.key_game, "the driver showed no menu");
  } finally {
    clr.CLR_Cancel();
    key_state.key_dest = keys.key_game;
    await teardown();
  }
});

Deno.test("RTC lobby: without a WebSocket lobby, joining and hosting fail and the exit rules reset", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    RTCLobby_Init(() => null, () => true);
    assertEqual(RTCLobby_CanHost(), false, "can't host");

    const { result, output } = await captureOutput(() =>
      rtc.RTC_Connect("rtc:ABCDEFGH")
    );
    assertEqual(result, null, "connect failed");
    assert(
      output.includes("need a WebSocket lobby"),
      "reason shown: " + output,
    );

    Cvar_Set("noexit", "1");
    Cvar_Set("samelevel", "2");
    let error = null;
    await RTCLobby_HostRoom({ hostName: "Tester" }, svs.spawncount, true).catch(
      (e) => error = e,
    );
    assert(
      error !== null && error.message.includes("WebSocket lobby"),
      "hosting refused",
    );
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");
    assertEqual(Cvar_FindVar("samelevel").value, 0, "samelevel reset");
    assertEqual(lobbyServer.opened, 0, "no lobby socket");
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: the room's own disconnect doesn't end it, a new room replaces it, and its end resets the rules", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    Cvar_Set("noexit", "1");
    Cvar_Set("samelevel", "2");
    const spawnCount = svs.spawncount;

    let firstError = null;
    const first = RTCLobby_HostRoom({ hostName: "Tester" }, spawnCount, true)
      .catch((e) => firstError = e);

    // The "disconnect" queued ahead of the room's "map"
    RTCLobby_ServerShutdown();
    await delay(20);
    assertEqual(firstError, null, "still waiting for the map");
    assertEqual(Cvar_FindVar("noexit").value, 1, "rules kept");

    // Start Game again before the map is up: the first gives way
    const second = RTCLobby_HostRoom({ hostName: "Tester" }, spawnCount, true);
    await first;
    assert(
      firstError !== null && firstError.message === "Hosting was cancelled",
      "first cancelled",
    );

    spawn();
    const room = await second;
    assertEqual(lobbyServer.lobby.rooms.size, 1, "one room");
    assertEqual(
      Cvar_FindVar("noexit").value,
      1,
      "rules kept while the room runs",
    );

    RTCLobby_ServerShutdown();
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");
    assertEqual(Cvar_FindVar("samelevel").value, 0, "samelevel reset");
    await waitFor(
      () => lobbyServer.lobby.hasRoom(room.id) === false,
      1000,
      "room removed",
    );
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: the host is told when the lobby drops it", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    );
    spawn();
    const room = await hosting;

    const { output } = await captureOutput(async () => {
      lobbyServer.sockets.get("s1").close(1001);
      await waitFor(
        () => RTCLobby_GetStateForTest().host === null,
        1000,
        "host session ended",
      );
    });
    assert(
      output.includes("Lost the lobby") && output.includes(room.id),
      "told: " + output,
    );

    // The server still runs; its shutdown later is quiet
    RTCLobby_ServerShutdown();
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a map that never spawns gives up and resets the rules", async () => {
  const { teardown } = setup();
  try {
    RTCLobby_SetTimeouts({ spawnMs: 50 });
    Cvar_Set("noexit", "1");
    let error = null;
    await RTCLobby_HostRoom({ hostName: "Tester" }, svs.spawncount, true).catch(
      (e) => error = e,
    );
    assert(
      error !== null && error.message === "The game did not start",
      "gave up: " + error,
    );
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");

    // The map spawned but the server never took players (maxplayers 1):
    // the rules still go, since no room end will reset them
    svs.maxclients = 1;
    Cvar_Set("noexit", "1");
    error = null;
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    spawn();
    await hosting;
    assert(
      error !== null && error.message === "The game did not start",
      "gave up again: " + error,
    );
    assertEqual(
      Cvar_FindVar("noexit").value,
      0,
      "noexit reset with the server up",
    );
  } finally {
    RTCLobby_SetTimeouts({ spawnMs: 1000 });
    await teardown();
  }
});

Deno.test("RTC lobby: another game replacing the room before it is listed resets the rules", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    // The room's game ended before its map spawned, and another map started
    Cvar_Set("noexit", "1");
    let error = null;
    let hosting = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    spawn("e1m3");
    await hosting;
    assert(
      error !== null &&
        error.message === "Another game started before the room was listed",
      "gave up: " + error,
    );
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");
    assertEqual(lobbyServer.opened, 0, "never registered");

    // The same map, but spawned twice: the room's game, then another
    Cvar_Set("noexit", "1");
    error = null;
    hosting = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    spawn("e1m2");
    spawn("e1m2");
    await hosting;
    assert(
      error !== null &&
        error.message === "Another game started before the room was listed",
      "gave up again: " + error,
    );
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset again");
    assertEqual(lobbyServer.opened, 0, "still never registered");

    // A newer Start Game cancels the older one without calling it a failure
    error = null;
    const first = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    const second = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    );
    await first;
    assert(
      error !== null && error.cancelled === true,
      "the older one is cancelled: " + error,
    );
    spawn("e1m2");
    await second;
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a registration the lobby never answers leaves the shutdown to reset the rules", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    RTCLobby_SetTimeouts({ requestMs: 50 });
    lobbyServer.delays.push(500);
    Cvar_Set("noexit", "1");
    Cvar_Set("samelevel", "1");
    let error = null;
    const hosting = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    spawn("e1m2");
    await hosting;
    assert(error !== null, "registration failed");
    assertEqual(
      Cvar_FindVar("noexit").value,
      1,
      "the game still runs with its rules",
    );

    // Host_ShutdownServer ends the unlisted game
    RTCLobby_ServerShutdown();
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");
    assertEqual(Cvar_FindVar("samelevel").value, 0, "samelevel reset");
  } finally {
    RTCLobby_SetTimeouts({ requestMs: 1000 });
    await teardown();
  }
});

// The lobby's Turnstile hook (server/turnstile.ts's Turnstile_Check): a
// request without a token gets the challenge, 'good' passes
const CHALLENGE = { sitekey: "sitekey", action: "create_room" };
function fakeTurnstile(calls) {
  return (token) => {
    calls.push(token);
    if (token === undefined) return Promise.resolve({ challenge: CHALLENGE });
    return Promise.resolve(
      token === "good" ? null : { error: "Verification failed. Try again." },
    );
  };
}

Deno.test("RTC lobby: a lobby that wants Turnstile gets a token from the widget, then lists the room", async () => {
  const calls = [];
  const widget = [];
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile(calls) });
  try {
    RTCLobby_SetTurnstileTokenSource((sitekey, action) => {
      widget.push(sitekey + "/" + action);
      return Promise.resolve("good");
    });
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester", public: true },
      svs.spawncount,
      false,
    );
    spawn("e1m2");
    const room = await hosting;
    assert(RTCLOBBY_ROOM_CODE.test(room.id), "listed: " + room.id);
    assertEqual(
      widget.join(","),
      "sitekey/create_room",
      "the widget got the challenge",
    );
    assertEqual(calls.join(","), ",good", "asked without, then with the token");
    assertEqual(lobbyServer.opened, 2, "a fresh socket for the second request");
    await waitFor(
      () => roles(lobbyServer.lobby).length === 1,
      1000,
      "the first socket closes",
    );
    RTCLobby_ServerShutdown();
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a refused Turnstile token, or a failed widget, fails the host", async () => {
  const { teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    RTCLobby_SetTurnstileTokenSource(() => Promise.resolve("bad"));
    let error = null;
    const refused = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ).catch((e) => error = e);
    spawn("e1m2");
    await refused;
    assert(
      error !== null && error.message === "Verification failed. Try again.",
      "refused: " + error?.message,
    );
    assert(error.cancelled !== true, "a failure, not a cancel");
    RTCLobby_ServerShutdown();

    RTCLobby_SetTurnstileTokenSource(() =>
      Promise.reject(new Error("Verification cancelled"))
    );
    error = null;
    const closed = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ).catch((e) => error = e);
    spawn("e1m2");
    await closed;
    assert(
      error !== null && error.message === "Verification cancelled" &&
        error.cancelled !== true,
      "widget closed: " + error?.message,
    );
    RTCLobby_ServerShutdown();
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: the server stopping while the widget is up cancels the host and resets the rules", async () => {
  const calls = [];
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile(calls) });
  try {
    let answer = null;
    RTCLobby_SetTurnstileTokenSource(() =>
      new Promise((resolve) => answer = resolve)
    );
    Cvar_Set("noexit", "1");
    Cvar_Set("samelevel", "1");
    let error = null;
    const hosting = RTCLobby_HostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ).catch((e) => error = e);
    spawn("e1m2");
    await waitFor(() => answer !== null, 1000, "the widget");

    RTCLobby_ServerShutdown();
    assertEqual(Cvar_FindVar("noexit").value, 0, "noexit reset");
    assertEqual(Cvar_FindVar("samelevel").value, 0, "samelevel reset");
    answer("good");
    await hosting;
    assert(
      error !== null && error.cancelled === true,
      "cancelled: " + error?.message,
    );
    assertEqual(lobbyServer.opened, 1, "no second LOBBY_HOST");
    assertEqual(calls.length, 1, "no token sent");
    assertEqual(lobbyServer.lobby.rooms.size, 0, "no room");
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a newer Start Game while the widget is up cancels the first host", async () => {
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    const answers = [];
    RTCLobby_SetTurnstileTokenSource(() =>
      new Promise((resolve) => answers.push(resolve))
    );
    let error = null;
    const first = RTCLobby_HostRoom(
      { hostName: "First" },
      svs.spawncount,
      false,
    ).catch((e) => error = e);
    spawn("e1m2");
    await waitFor(() => answers.length === 1, 1000, "the first widget");

    const second = RTCLobby_HostRoom(
      { hostName: "Second" },
      svs.spawncount,
      false,
    );
    answers[0]("good");
    await first;
    assert(
      error !== null && error.cancelled === true,
      "first cancelled: " + error?.message,
    );

    spawn("e1m3");
    await waitFor(() => answers.length === 2, 1000, "the second widget");
    answers[1]("good");
    const room = await second;
    assertEqual(room.hostName, "Second", "the newer host is listed");
    assertEqual(lobbyServer.lobby.rooms.size, 1, "one room");
    RTCLobby_ServerShutdown();
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a host cancelled while the lobby refuses its token stays a cancel", async () => {
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    RTCLobby_SetTurnstileTokenSource(() => Promise.resolve("bad"));
    lobbyServer.delays.push(1, 100); // the second LOBBY_HOST's refusal comes late
    let error = null;
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ).catch((e) => error = e);
    spawn("e1m2");
    await waitFor(
      () => lobbyServer.opened === 2,
      1000,
      "the request with the token",
    );
    RTCLobby_ServerShutdown();
    await hosting;
    assert(
      error !== null && error.cancelled === true,
      "cancelled: " + error?.message,
    );
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a malformed LOBBY_VERIFY fails the host without the widget", async () => {
  const { lobbyServer, teardown } = setup({
    turnstile: () => Promise.resolve({ challenge: { sitekey: "" } }),
  });
  try {
    let shown = false;
    RTCLobby_SetTurnstileTokenSource(() => {
      shown = true;
      return Promise.resolve("good");
    });
    let error = null;
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ).catch((e) => error = e);
    spawn("e1m2");
    await hosting;
    assert(
      error !== null &&
        error.message === "Invalid verification request from the lobby",
      "error: " + error?.message,
    );
    assertEqual(shown, false, "no widget");
    assertEqual(lobbyServer.opened, 1, "one request");
    RTCLobby_ServerShutdown();
  } finally {
    RTCLobby_SetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a join whose lobby answers after a newer one gives way to it", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    const hosting = RTCLobby_HostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    );
    spawn();
    const room = await hosting;

    // The first join's lobby socket is slow, the second's quick
    lobbyServer.delays.push(40, 1);
    const first = captureOutput(() => rtc.RTC_Connect("rtc:" + room.id));
    await delay(5);
    const sock = await rtc.RTC_Connect("rtc:" + room.id);
    assert(sock !== null, "the second connect succeeded");
    const { result, output } = await first;
    assertEqual(result, null, "the first gave way");
    assert(
      output.includes("WebRTC:") === false,
      "no error for the first: " + output,
    );
    assertEqual(svCheckForNewClients().length, 1, "host accepted one joiner");
    await waitFor(
      () =>
        RTCLobby_GetStateForTest().join === null &&
        roles(lobbyServer.lobby).length === 1,
      1000,
      "both joiners' lobby sockets closed",
    );

    RTCLobby_ServerShutdown();
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: an 8-character code joins over WebRTC, a 6-character one through the lobby", () => {
  assertEqual(
    netMain.NET_LobbyJoinURL("wss://lobby.test", "ABCDEFGH"),
    "rtc:ABCDEFGH",
    "browser room",
  );
  const lobbyRoom = netMain.NET_LobbyJoinURL("wss://lobby.test", "ABC234");
  assert(
    lobbyRoom !== null && lobbyRoom.startsWith("rtc:") === false,
    "lobby room: " + lobbyRoom,
  );
  // I and O are never in a browser room's code
  const notRtc = netMain.NET_LobbyJoinURL("wss://lobby.test", "ABCDEFGI");
  assertEqual(
    notRtc,
    lobbyRoom.replace("ABC234", "ABCDEFGI"),
    "not a browser room: joined through the lobby",
  );
  assertEqual(netMain.NET_LobbyJoinURL(null, "ABCDEFGH"), null, "no lobby");
});
