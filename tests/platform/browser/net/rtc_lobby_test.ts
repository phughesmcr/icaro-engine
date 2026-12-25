import "../../../support/page_hooks.ts";
import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import { rejection } from "../../../support/rejection.ts";
import type { FakeWebSocket } from "../../../support/fake_websocket.ts";
import { rtcConnection } from "../../../support/rtc_connection.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import type {
  RtcLobby as Lobby,
  RtcLobbyOptions,
  RtcTurnstile,
} from "../../../../apps/lobby/lobby_rtc.ts";
import type { JoinFailure, QSocket } from "../../../../src/net/framing.ts";
import type { RTCLobbyRoomClaim } from "../../../../src/platform/browser/net/rtc_lobby.ts";
import type { RTCLobbyError } from "../../../../src/platform/browser/net/webrtc.ts";
import { keyState } from "../../../../src/console/keys/key_state.ts"; // Lobby signaller tests (src/platform/browser/net/rtc_lobby.ts): this tab hosts a room and joins
// it, through the real lobby (apps/lobby/lobby_rtc.ts) behind in-memory
// WebSockets (tests/support/fake_websocket.ts) and the WebRTC driver over in-memory
// peer connections (tests/support/fake_webrtc.ts).

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../../src/render/world_surfaces.ts");

const rtc = await import("../../../../src/platform/browser/net/webrtc.ts");
const { netSetQuietConnect } = await import("../../../../src/net/dial.ts");
const { netGetMessage } = await import("../../../../src/net/driver.ts");
const net_qsocket = await import("../../../../src/net/socket_pool.ts");
const { netRegisterBrowserTransports } = await import(
  "../../../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const { sysSetPageContent } = await import("../../../../src/platform/sys.ts");
const net = await import("../../../../src/net/socket.ts");
const { netState } = await import("../../../../src/net/globals.ts");
const { sv, svs } = await import("../../../../src/server/state.ts");
const { cvarFindVar, cvarRegisterVariable, cvarSet } = await import(
  "../../../../src/console/cvar.ts"
);
const { Cvar } = await import("../../../../src/console/cvar_registry.ts");
const {
  rtcLobbyInit,
  rtcLobbyCanHost,
  rtcLobbyHostRoom,
  rtcLobbyServerShutdown,
  rtcLobbyHandOverRoom,
  rtcLobbySetTimeouts,
  rtcLobbyGetStateForTest,
  rtcLobbySetTurnstileTokenSource,
  rtcLobbySetReloadOffer,
  RTCLOBBY_ROOM_CODE,
} = await import("../../../../src/platform/browser/net/rtc_lobby.ts");
const { RtcLobby } = await import("../../../../apps/lobby/lobby_rtc.ts");
const { createMemoryStore } = await import(
  "../../../../apps/lobby/lobby_protocol.ts"
);
const { ICARO_REVISION } = await import(
  "../../../../src/net/protocol/protocol_defs.ts"
);
const { Lobby_DecodeFrame, Lobby_EncodeFrame, LOBBY_HOST } = await import(
  "../../../../src/net/protocol/lobby.ts"
);
const clr = await import("../../../../src/client/net/reconnect.ts");
const { watchConnectFailure } = await import("../../../support/net_failure.ts");
const { netPort } = await import("../../../../src/net/framing.ts");
const keyCodes = await import("../../../../src/platform/key_codes.ts");
// keys.ts registers the input port, which sets the key destination
await import("../../../../src/console/keys/keys.ts");
const { FakeRTCPeerConnection } = await import(
  "../../../support/fake_webrtc.ts"
);
const { createFakeWebSocketPair, OPEN } = await import(
  "../../../support/fake_websocket.ts"
);

const {
  captureOutput,
  delay,
  setupNetServer,
  svCheckForNewClients,
  waitFor,
} = await import("../../../support/net_driver.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
const { clrGiveUp } = await import(
  "../../../../src/client/net/reconnect.ts"
);
wireServerPorts({ ...noClientPorts, giveUpReconnect: clrGiveUp });

stubGlobal("RTCPeerConnection", FakeRTCPeerConnection);
assertEqual(rtc.rtcInit(1), true, "RTC_Init");
rtc.rtcSetTimeouts({
  connectMs: 1500,
  handshakeMs: 300,
  pendingAcceptMs: 400,
  closeFlushMs: 300,
});
rtcLobbySetTimeouts({
  requestMs: 1000,
  spawnMs: 1000,
  pollMs: 5,
  heartbeatMs: 60000,
  retryMs: 10,
});

const LOBBY_URL = "ws://lobby.test/lobby";

// The exit rules rtcLobbyHostRoom resets; host.ts registers them in a page
for (const name of ["noexit", "samelevel"]) {
  if (cvarFindVar(name) === null) cvarRegisterVariable(new Cvar(name, "0"));
}

interface LobbyServer {
  lobby: Lobby;
  /** session id -> server end */
  sockets: Map<string, FakeWebSocket>;
  opened: number;
  /** per new socket, in order, its message delay (ms) */
  delays: number[];
  down: boolean;
  old: boolean;
  /** the WebSocket stub, until disposed */
  webSocket: Disposable;
}

// The lobby, behind a WebSocket stub: each new WebSocket( url ) is the client
// end of a fake pair whose server end runs RtcLobby, as local_lobby.ts does.
// down: the lobby can't be reached. old: it knows no host tickets
function makeLobbyServer(
  turnstile: RtcTurnstile | null,
  iceServers: RtcLobbyOptions["iceServers"],
): LobbyServer {
  const sockets: LobbyServer["sockets"] = new Map();
  const webSocket = stubGlobal("WebSocket", function (url: string) {
    const { client, server: end } = createFakeWebSocketPair(
      url,
      server.delays.shift() ?? 1,
    );
    const sid = "s" + (++server.opened);
    if (server.down === true) {
      setTimeout(() => end.close(1006), 1);
      return client;
    }
    sockets.set(sid, end);
    server.lobby.open(sid, "10.0.0." + server.opened, Date.now());

    end.onmessage = async (event) => {
      assertInstanceOf(event.data, ArrayBuffer);
      const msg = Lobby_DecodeFrame(new Uint8Array(event.data));
      if (msg === null) return;
      let data = msg.data;
      if (server.old === true && msg.type === LOBBY_HOST) {
        const config = JSON.parse(new TextDecoder().decode(data));
        delete config.resume;
        data = new TextEncoder().encode(JSON.stringify(config));
      }
      const frames = await server.lobby.handle(
        sid,
        msg.type,
        data,
        Date.now(),
      );
      for (const frame of frames ?? []) {
        const to = sockets.get(frame.to);
        if (to !== undefined && to.readyState === OPEN) {
          to.send(Lobby_EncodeFrame(frame.type, frame.data));
        }
      }
    };
    end.onclose = () => {
      server.lobby.close(sid);
      sockets.delete(sid);
    };

    client.open();
    return client;
  });
  const server: LobbyServer = {
    lobby: new RtcLobby({
      iceServers: iceServers ?? (() => [{ urls: "stun:stun.example.test" }]),
      turnstile,
      store: createMemoryStore(),
    }),
    sockets,
    opened: 0,
    delays: [],
    down: false,
    old: false,
    webSocket,
  };

  return server;
}

function roles(lobby: Lobby) {
  return [...lobby.sessions.values()].map((s) => s.role);
}

// The shared net server, with the WebRTC driver in slot 1
function setup({ maxclients = 2, turnstile = null, iceServers }: {
  maxclients?: number;
  turnstile?: RtcTurnstile | null;
  iceServers?: RtcLobbyOptions["iceServers"];
} = {}) {
  const saved = {
    spawncount: svs.spawncount,
    active: sv.active,
    name: sv.name,
  };
  const restore = setupNetServer({
    checkNewConnections: rtc.rtcCheckNewConnections,
    maxclients,
  });
  sv.active = false;
  rtc.rtcListen(true);
  FakeRTCPeerConnection.instances.length = 0;

  const lobbyServer = makeLobbyServer(turnstile, iceServers);
  // net/driver.ts passes its "listening" and the build's revision
  rtcLobbyInit(() => LOBBY_URL, () => true);
  cvarSet("noexit", "0");
  cvarSet("samelevel", "0");

  const teardown = async function () {
    rtc.rtcShutdown();
    assertEqual(rtc.rtcInit(1), true, "RTC_Init again");
    rtc.rtcSetSignaller(null);
    // Let the fakes' delivery and close timers run out
    await delay(30);
    lobbyServer.webSocket[Symbol.dispose]();
    cvarSet("noexit", "0");
    cvarSet("samelevel", "0");

    svs.spawncount = saved.spawncount;
    sv.active = saved.active;
    sv.name = saved.name;
    restore();
  };

  return { lobbyServer, teardown };
}

// svSpawnServer, as far as rtcLobbyHostRoom looks
function spawn(map = "e1m2") {
  sv.name = map;
  sv.active = true;
  svs.spawncount++;
}

function cvarValue(name: string): number {
  const cvar = cvarFindVar(name);
  assertExists(cvar, name);
  return cvar.value;
}

/** What `promise` rejects with, or null when it doesn't */
function failure(promise: Promise<unknown>): Promise<RTCLobbyError | null> {
  return rejection(promise);
}

/** The hosted room's lobby session */
function hostSession() {
  const { host } = rtcLobbyGetStateForTest();
  assertExists(host, "a host session");
  return host;
}

/** The lobby's record of the room */
function lobbyRoom(lobbyServer: LobbyServer, code: string) {
  const room = lobbyServer.lobby.rooms.get(code)?.room;
  assertExists(room, "the lobby has the room");
  return room;
}

/** The username of the first of `servers`, a TURN server */
function turnUser(servers: readonly RTCIceServer[] | null | undefined): string {
  const username = servers?.[0].username;
  assertExists(username, "a TURN username");
  return username;
}

// Host a room from this tab and join it, as the first test does by hand
async function hostAndJoin() {
  const hosting = rtcLobbyHostRoom(
    { hostName: "Tester" },
    svs.spawncount,
    false,
  );
  spawn();
  const room = await hosting;
  const address = "rtc:" + room.id;
  const sock = await rtc.rtcConnect(address);
  assertExists(sock, "joiner connected");
  const [serverSock] = svCheckForNewClients();
  assertExists(serverSock, "host accepted the joiner");
  return { room, address, sock, serverSock };
}

interface ReconnectEnv {
  timers: { id: ReturnType<typeof setTimeout>; fn: () => void }[];
  giveUps: string[];
  socks: QSocket[];
  fire(): Promise<void>;
}

// The reconnect controller (src/client/net/reconnect.ts) with a connect
// that runs the
// driver quietly, as clEstablishConnection( host, true ) does, and timers the
// test fires by hand
function makeReconnect(): ReconnectEnv {
  const env: ReconnectEnv = {
    timers: [],
    giveUps: [],
    socks: [],
    async fire() {
      const t = env.timers.shift();
      if (t === undefined) throw new Error("no retry scheduled");
      await t.fn(); // the controller's timers are async
    },
  };
  clr.clrInit({
    connect: async (host) => {
      netSetQuietConnect(true);
      const pending = rtc.rtcConnect(host); // reads the flag at once
      netSetQuietConnect(false);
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
      // a real handle, cleared: the test fires fn itself
      const id = setTimeout(fn);
      clearTimeout(id);
      env.timers.push({ id, fn });
      return id;
    },
    clearTimer: (id) => {
      env.timers = env.timers.filter((t) => t.id !== id);
    },
  });
  return env;
}

// The joiner's side of a dropped connection, as clReadFromServer and
// clDisconnect see it: netGetMessage flags the socket lost, the socket is
// closed, and the reconnect starts
async function joinerLosesConnection(sock: QSocket) {
  await waitFor(
    () => rtcConnection(sock).dead === true,
    1000,
    "the joiner sees the drop",
  );
  net.netDrivers[1].qGetMessage = rtc.rtcQGetMessage;
  assertEqual(netGetMessage(sock), -1, "the read fails");
  assertEqual(sock.lost, true, "flagged lost, not a deliberate disconnect");
  rtc.rtcClose(sock);
  net_qsocket.netFreeQSocket(sock);
  assertEqual(clr.clrConnectionLost(), true, "a reconnect starts");
}

// What svDropClient does for the host's side of a dead joiner
function hostDropsClient(serverSock: QSocket) {
  rtc.rtcClose(serverSock);
  net_qsocket.netFreeQSocket(serverSock);
  const client = svs.clients.find((c) => c.netconnection === serverSock);
  assertExists(client, "the joiner's client");
  client.active = false;
  client.netconnection = null;
  netState.netActiveConnections--;
}

// Tests

Deno.test("RTC lobby: host a room once the map is up, join it by code, heartbeat and end it", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    assertEqual(rtcLobbyCanHost(), true, "a WebSocket lobby can host");

    const hosting = rtcLobbyHostRoom(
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
    const sock = await rtc.rtcConnect("rtc:" + room.id);
    assert(sock !== null, "joiner connected");
    assertEqual(svCheckForNewClients().length, 1, "host accepted the joiner");
    await waitFor(
      () =>
        rtcLobbyGetStateForTest().join === null &&
        roles(lobbyServer.lobby).length === 1,
      1000,
      "the joiner leaves the lobby",
    );
    assertEqual(roles(lobbyServer.lobby)[0], "host", "the host stays");

    // The player count reaches the lobby at once
    svs.clients[1].active = true;
    await waitFor(
      () => lobbyRoom(lobbyServer, room.id).players === 2,
      1000,
      "heartbeat with 2 players",
    );

    // The server shuts down: the room goes
    rtcLobbyServerShutdown();
    assertEqual(rtcLobbyGetStateForTest().host, null, "host session ended");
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
  const iceServers = (_ip: string, role: string) => {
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
    const host = hostSession();
    const first = turnUser(host.iceServers);
    assert(first.startsWith("host"), "the host's own credentials: " + first);
    await waitFor(
      () => rtcLobbyGetStateForTest().join === null,
      1000,
      "the joiner leaves the lobby",
    );
    const opened = FakeRTCPeerConnection.instances.slice();

    // Due at once: the next heartbeat (a player count change) brings more
    lobbyServer.lobby.iceRefreshMs = 0;
    svs.clients[1].active = true;
    await waitFor(
      () => turnUser(host.iceServers) !== first,
      1000,
      "fresh ICE servers from the heartbeat",
    );
    const fresh = turnUser(host.iceServers);
    assert(fresh.startsWith("host"), "a host credential: " + fresh);
    for (const pc of opened) {
      assert(
        pc.config.iceServers?.every((s) => s.username !== fresh),
        "open connections keep the servers they started with",
      );
    }

    // An empty LOBBY_ICE keeps them
    const [sid] = [...lobbyServer.lobby.sessions.values()]
      .filter((s) => s.role === "host").map((s) => s.sid);
    const hostEnd = lobbyServer.sockets.get(sid);
    assertExists(hostEnd, "the host's lobby socket");
    hostEnd.send(Lobby_EncodeFrame(
      0x84,
      new TextEncoder().encode("[]"),
    ));
    await delay(10);
    assertEqual(turnUser(host.iceServers), fresh, "empty list ignored");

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
    assertExists(answerer);
    assertEqual(
      turnUser(answerer.config.iceServers),
      fresh,
      "the new connection uses the fresh servers",
    );
    ws.close();
  } finally {
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: a joiner renews its TURN credentials through the lobby and restarts ICE", async () => {
  let minted = 0;
  const iceServers = (_ip: string, role: string) => [{
    urls: ["turn:turn.example.test:3478"],
    username: role + ++minted,
    credential: "c",
  }];
  const { lobbyServer, teardown } = setup({ iceServers });
  try {
    lobbyServer.lobby.iceTtlSeconds = 1; // renews after half a second
    const { sock, serverSock } = await hostAndJoin();
    const guestPc = rtcConnection(sock).pc;
    const hostPc = rtcConnection(serverSock).pc;
    const first = turnUser(guestPc.config.iceServers);
    const sockets = lobbyServer.opened;

    await waitFor(
      () => guestPc.restarts === 1 && hostPc.configurations.length === 1,
      2000,
      "renewal and restart",
    );
    assertEqual(lobbyServer.opened, sockets + 1, "one lobby socket for it");
    const fresh = turnUser(guestPc.configurations[0].iceServers);
    assert(fresh.startsWith("joiner") && fresh !== first, "fresh: " + fresh);
    assertEqual(rtcConnection(sock).pc, guestPc, "same connection");
    assertEqual(svCheckForNewClients().length, 0, "no new client");
    await waitFor(
      () => !roles(lobbyServer.lobby).includes(null),
      1000,
      "the renewal's socket closes",
    );
    rtc.rtcClose(sock);
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: a lobby error ends the join and closes its socket", async () => {
  const { lobbyServer, teardown } = setup();
  const failures: (JoinFailure | undefined)[] = [];
  const savedConnectionError = netPort.connectionError;
  netPort.connectionError = (_reason, failure) => failures.push(failure);
  try {
    const { result, output } = await captureOutput(() =>
      rtc.rtcConnect("rtc:ABCDEFGH")
    );
    assertEqual(result, null, "connect failed");
    assertEqual(failures[0]?.kind, "ended", "offered as an ended room");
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
    assertEqual(rtcLobbyGetStateForTest().join, null, "no join session");

    // a code held for its host is not an ended room
    let code = "";
    await captureOutput(async () => {
      const { room } = await hostThenDrop(lobbyServer);
      code = room.id;
      await rtc.rtcConnect("rtc:" + code);
    });
    assertEqual(failures[1]?.kind, "away", "offered as a host that is away");
    assertEqual(failures[1]?.host, "rtc:" + code, "what to join again");
  } finally {
    netPort.connectionError = savedConnectionError;
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: joining a room that runs other content restarts the page on it, or says why not", async () => {
  const { lobbyServer, teardown } = setup();
  const opened: string[] = [];
  using _location = stubGlobal("location", {
    origin: "https://example.test",
    pathname: "/",
    search: "?base=librequake&game=mymod",
    replace: (url: string) => opened.push(url),
  });
  try {
    // What a page on LibreQuake does in a room hosted over base
    const join = async (base: string, meanwhile = () => {}) => {
      sysSetPageContent(base, ["mymod"]);
      const hosting = rtcLobbyHostRoom({}, svs.spawncount, false);
      spawn();
      const room = await hosting;
      sysSetPageContent("librequake", ["mymod"]);
      opened.length = 0;
      const { result, output } = await captureOutput(async () => {
        const connecting = rtc.rtcConnect("rtc:" + room.id);
        await delay(0);
        meanwhile();
        return await connecting;
      });
      return { room, result, output };
    };

    const icaro = await join("icaro");
    assertEqual(icaro.result, null, "not joined with this page's maps");
    assertEqual(
      opened.join(),
      "https://example.test/?room=" + icaro.room.id + "&base=icaro",
      "the page opens the room on its content, without the mod",
    );
    await waitFor(
      () => lobbyServer.lobby.sessions.size === 1,
      1000,
      "the joiner leaves the lobby",
    );

    // Not everyone has id's data, and a host can send any name
    for (
      const [base, why] of [
        ["id1", "Room needs original Quake"],
        ["rerelease", "Room needs 2021 rerelease"],
        ["elsewhere", "Room needs other game data"],
      ]
    ) {
      const watch = watchConnectFailure();
      let result, output;
      try {
        ({ result, output } = await join(base));
      } finally {
        watch.restore();
      }
      assertEqual(watch.calls.at(-1), "error: " + why + " [data]", base);
      assertEqual(result, null, base + ": not joined");
      assertEqual(opened.length, 0, base + ": the page stays");
      assert(output.includes(why), output);
    }

    // Given up (a local game started) before the lobby answered
    const abandoned = await join("icaro", () => rtc.rtcAbortConnect());
    assertEqual(abandoned.result, null, "abandoned: not joined");
    await waitFor(
      () => lobbyServer.lobby.sessions.size === 1,
      1000,
      "the abandoned joiner leaves the lobby",
    );
    assertEqual(opened.length, 0, "abandoned: the page stays");

    const same = await join("librequake");
    assert(same.result !== null, "joined on the same content");
    assertEqual(opened.length, 0, "the page stays");
  } finally {
    sysSetPageContent(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a joiner on another build than the host's is told who must reload", async () => {
  const { lobbyServer, teardown } = setup();
  using _location = stubGlobal("location", {
    origin: "https://example.test",
    pathname: "/",
    search: "",
  });
  const offers: string[] = [];
  rtcLobbySetReloadOffer((url) => offers.push(url));
  try {
    const hosting = rtcLobbyHostRoom({}, svs.spawncount, false);
    spawn();
    const room = await hosting;
    const stored = lobbyRoom(lobbyServer, room.id);
    assertEqual(stored.revision, ICARO_REVISION, "the host sends its build");

    const join = () => captureOutput(() => rtc.rtcConnect("rtc:" + room.id));

    stored.revision = ICARO_REVISION + 1; // this page is the old one
    const older = await join();
    assertEqual(older.result, null, "not joined");
    assert(older.output.includes("Reload the page to join"), older.output);
    await join();
    assertEqual(
      offers.join(),
      "https://example.test/?room=" + room.id,
      "a reload offered, once",
    );

    stored.revision = ICARO_REVISION - 1; // the host's is
    const newer = await join();
    assertEqual(newer.result, null, "not joined");
    assert(newer.output.includes("Host must reload the page"), newer.output);
    assertEqual(offers.length, 1, "nothing to reload here");

    delete stored.revision; // an older host or lobby
    const unknown = await join();
    assert(unknown.result !== null, "joined as before");
  } finally {
    rtcLobbySetReloadOffer(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a joiner whose connection drops reconnects to the room by code", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  keyState.keyDest = keyCodes.key_game;
  try {
    const { address, sock, serverSock } = await hostAndJoin();
    clr.clrConnected(address);

    // The joiner's data channel closes under it
    rtcConnection(sock).reliable.close();
    await joinerLosesConnection(sock);
    await waitFor(
      () => rtcConnection(serverSock).dead === true,
      1000,
      "the host sees the drop",
    );
    hostDropsClient(serverSock);

    await env.fire();
    assertEqual(env.socks.length, 1, "the retry connected");
    assertEqual(env.socks[0].address, address, "to the same room");
    assertEqual(clr.clrPhase(), "idle", "reconnected");
    assertEqual(clr.clrHasSession(), true, "still worth restoring");
    assertEqual(svCheckForNewClients().length, 1, "the host took it back");
    assertEqual(env.giveUps.length, 0, "no give up");
    await waitFor(
      () => roles(lobbyServer.lobby).join() === "host",
      1000,
      "the joiner leaves the lobby again",
    );
  } finally {
    clr.clrCancel();
    await teardown();
  }
});

Deno.test("RTC lobby: a reconnect to a room whose host left gives up at once, without the menu", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  keyState.keyDest = keyCodes.key_game;
  try {
    const { room, address, sock, serverSock } = await hostAndJoin();
    clr.clrConnected(address);

    // The host's tab goes: its room leaves the lobby and its peers close
    rtcLobbyServerShutdown();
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
    assertEqual(clr.clrHasSession(), false, "session forgotten");
    assertEqual(env.socks.length, 0, "never connected");
    assertEqual(
      keyState.keyDest,
      keyCodes.key_game,
      "the driver showed no menu",
    );
  } finally {
    clr.clrCancel();
    keyState.keyDest = keyCodes.key_game;
    await teardown();
  }
});

Deno.test("RTC lobby: a reconnect the lobby turns away as full keeps retrying", async () => {
  const { lobbyServer, teardown } = setup();
  const env = makeReconnect();
  keyState.keyDest = keyCodes.key_game;
  try {
    svs.clients[0].active = true; // the host's own player: one slot left
    const { room, address, sock } = await hostAndJoin();
    clr.clrConnected(address);
    await waitFor(
      () => lobbyRoom(lobbyServer, room.id).players === 2,
      1000,
      "the lobby counts the joiner",
    );

    // The host hasn't dropped the old client yet, so its slot is taken
    rtcConnection(sock).reliable.close();
    await joinerLosesConnection(sock);

    const { output } = await captureOutput(() => env.fire());
    assert(output.includes("Room is full"), "lobby's reason logged: " + output);
    assertEqual(env.giveUps.length, 0, "not given up");
    assertEqual(clr.clrPhase(), "waiting", "another retry scheduled");
    assertEqual(env.timers.length, 1, "one timer");
    assertEqual(
      keyState.keyDest,
      keyCodes.key_game,
      "the driver showed no menu",
    );
  } finally {
    clr.clrCancel();
    keyState.keyDest = keyCodes.key_game;
    await teardown();
  }
});

Deno.test("RTC lobby: without a WebSocket lobby, joining and hosting fail and the exit rules reset", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    rtcLobbyInit(() => null, () => true);
    assertEqual(rtcLobbyCanHost(), false, "can't host");

    const { result, output } = await captureOutput(() =>
      rtc.rtcConnect("rtc:ABCDEFGH")
    );
    assertEqual(result, null, "connect failed");
    assert(
      output.includes("need a WebSocket lobby"),
      "reason shown: " + output,
    );

    cvarSet("noexit", "1");
    cvarSet("samelevel", "2");
    const error = await failure(
      rtcLobbyHostRoom({ hostName: "Tester" }, svs.spawncount, true),
    );
    assert(
      error !== null && error.message.includes("WebSocket lobby"),
      "hosting refused",
    );
    assertEqual(cvarValue("noexit"), 0, "noexit reset");
    assertEqual(cvarValue("samelevel"), 0, "samelevel reset");
    assertEqual(lobbyServer.opened, 0, "no lobby socket");
  } finally {
    await teardown();
  }
});

Deno.test("RTC lobby: the room's own disconnect doesn't end it, a new room replaces it, and its end resets the rules", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    cvarSet("noexit", "1");
    cvarSet("samelevel", "2");
    const spawnCount = svs.spawncount;

    let settled = false;
    const first = failure(
      rtcLobbyHostRoom({ hostName: "Tester" }, spawnCount, true),
    )
      .finally(() => settled = true);

    // The "disconnect" queued ahead of the room's "map"
    rtcLobbyServerShutdown();
    await delay(20);
    assertEqual(settled, false, "still waiting for the map");
    assertEqual(cvarValue("noexit"), 1, "rules kept");

    // Start Game again before the map is up: the first gives way
    const second = rtcLobbyHostRoom({ hostName: "Tester" }, spawnCount, true);
    const firstError = await first;
    assert(
      firstError !== null && firstError.message === "Hosting was cancelled",
      "first cancelled",
    );

    spawn();
    const room = await second;
    assertEqual(lobbyServer.lobby.rooms.size, 1, "one room");
    assertEqual(
      cvarValue("noexit"),
      1,
      "rules kept while the room runs",
    );

    rtcLobbyServerShutdown();
    assertEqual(cvarValue("noexit"), 0, "noexit reset");
    assertEqual(cvarValue("samelevel"), 0, "samelevel reset");
    await waitFor(
      () => lobbyServer.lobby.hasRoom(room.id) === false,
      1000,
      "room removed",
    );
  } finally {
    await teardown();
  }
});

// Host a room, then drop its lobby socket
async function hostThenDrop(lobbyServer: LobbyServer, drop = () => {}) {
  const hosting = rtcLobbyHostRoom(
    { hostName: "Tester" },
    svs.spawncount,
    false,
  );
  spawn();
  const room = await hosting;
  const { iceServers } = hostSession();
  const end = lobbyServer.sockets.get("s" + lobbyServer.opened);
  assertExists(end, "the host's lobby socket");
  drop();
  end.close(1001);
  return { room, iceServers };
}

// The hosted room's lobby session, once it is open again
function restored() {
  const session = rtcLobbyGetStateForTest().host;
  return session !== null && session.closed === false;
}

Deno.test("RTC lobby: a host that loses the lobby gets its room back under the same code, after a restart too", async () => {
  const store = createMemoryStore();
  const { lobbyServer, teardown } = setup();
  const options = () =>
    new RtcLobby({ iceServers: () => [{ urls: "stun:new.test" }], store });
  lobbyServer.lobby = options();
  try {
    const { output } = await captureOutput(async () => {
      const { room, iceServers } = await hostThenDrop(lobbyServer, () => {
        lobbyServer.down = true;
      });
      assertEqual("ticket" in room, false, "the ticket stays with the lobby");
      await waitFor(() => lobbyServer.opened > 2, 1000, "it keeps asking");
      assertEqual(
        hostSession().iceServers,
        iceServers,
        "joiners' connections keep their ICE servers meanwhile",
      );
      sv.name = "e1m3";
      lobbyServer.lobby = options(); // restarted: only the store is left
      lobbyServer.down = false;
      await waitFor(restored, 2000, "the room is back");
      const back = lobbyRoom(lobbyServer, room.id);
      assertEqual(back.map, "e1m3", "the map now");
      assertEqual(back.revision, ICARO_REVISION, "the build");
      assertEqual(back.players, 0, "the players now");
      assertEqual(
        hostSession().iceServers?.[0].urls[0],
        "stun:new.test",
        "fresh ICE servers",
      );
      const sock = await rtc.rtcConnect("rtc:" + room.id);
      assert(sock !== null, "the old code joins");
    });
    assert(output.includes("Lost the lobby"), "told: " + output);
    assert(output.includes("is back"), "told again: " + output);
  } finally {
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: a room handed over for a page reload is held, and its ticket takes it back after the check", async () => {
  const calls: unknown[] = [];
  const { teardown } = setup({ turnstile: fakeTurnstile(calls) });
  try {
    rtcLobbySetTurnstileTokenSource(() => Promise.resolve("good"));
    const host = (claim: RTCLobbyRoomClaim | null) => {
      const hosting = rtcLobbyHostRoom(
        { hostName: "Tester", public: true },
        svs.spawncount,
        false,
        claim,
      );
      spawn("e1m2");
      return hosting;
    };
    const room = await host(null);

    const claim = rtcLobbyHandOverRoom();
    assertExists(claim, "the room's claim");
    assertEqual(claim.code, room.id);
    assertEqual(claim.hostName, "Tester");
    assertEqual(claim.public, true);
    assertEqual(rtcLobbyHandOverRoom(), null, "handed over once");
    rtcLobbyServerShutdown(); // the server's, as the page goes: no room to end
    await delay(30);

    calls.length = 0;
    const back = await host(claim);
    assertEqual(back.id, room.id, "the same code, so it wasn't ended");
    assertEqual(calls.join(","), ",good", "checked again");
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a host whose room the lobby no longer holds is told the link is dead, and stops asking", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    const { output } = await captureOutput(async () => {
      await hostThenDrop(lobbyServer, () => {
        lobbyServer.lobby = new RtcLobby(); // remembers nothing
      });
      await delay(200);
    });
    assert(output.includes("link no longer works"), output);
    assertEqual(lobbyServer.opened, 2, "one try");
    assert(rtcLobbyGetStateForTest().host !== null, "ICE servers kept");
  } finally {
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: with a lobby that knows no tickets, a lost room stays lost", async () => {
  const { lobbyServer, teardown } = setup();
  lobbyServer.old = true;
  try {
    const { output } = await captureOutput(async () => {
      const { room } = await hostThenDrop(lobbyServer);
      await waitFor(
        () => rtcLobbyGetStateForTest().host === null,
        1000,
        "host session ended",
      );
      await delay(60);
      assert(room.id !== undefined, "hosted");
    });
    assert(output.includes("new players can't join"), output);
    assertEqual(lobbyServer.opened, 1, "no tries");
  } finally {
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: stopping hosting ends the retries, and a room ended on purpose isn't held", async () => {
  const store = createMemoryStore();
  const { lobbyServer, teardown } = setup();
  lobbyServer.lobby = new RtcLobby({ store });
  const holds = () => [...store.list({ prefix: "host:" })].length;
  try {
    await captureOutput(async () => {
      await hostThenDrop(lobbyServer, () => {
        lobbyServer.down = true;
      });
      await waitFor(() => lobbyServer.opened > 2, 1000, "it keeps asking");
      rtcLobbyServerShutdown();
      const opened = lobbyServer.opened;
      await delay(100);
      assertEqual(lobbyServer.opened, opened, "no more tries");

      lobbyServer.down = false;
      store.delete([...store.list({ prefix: "host:" })][0][0]);
      const hosting = rtcLobbyHostRoom({}, svs.spawncount, false);
      spawn();
      await hosting;
      assertEqual(holds(), 1, "held while hosting");
      rtcLobbyServerShutdown();
      await waitFor(() => holds() === 0, 1000, "forgotten at the end");
    });
  } finally {
    rtcLobbyServerShutdown();
    await teardown();
  }
});

Deno.test("RTC lobby: a map that never spawns gives up and resets the rules", async () => {
  const { teardown } = setup();
  try {
    rtcLobbySetTimeouts({ spawnMs: 50 });
    cvarSet("noexit", "1");
    const error = await failure(
      rtcLobbyHostRoom({ hostName: "Tester" }, svs.spawncount, true),
    );
    assert(
      error !== null && error.message === "The game did not start",
      "gave up: " + error,
    );
    assertEqual(cvarValue("noexit"), 0, "noexit reset");

    // The map spawned but the server never took players (maxplayers 1):
    // the rules still go, since no room end will reset them
    svs.maxclients = 1;
    cvarSet("noexit", "1");
    const hosting = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    spawn();
    const again = await hosting;
    assert(
      again !== null && again.message === "The game did not start",
      "gave up again: " + again,
    );
    assertEqual(
      cvarValue("noexit"),
      0,
      "noexit reset with the server up",
    );

    // The player left before it spawned. The menu's "disconnect" ahead of
    // the room's map is not that
    cvarSet("noexit", "1");
    const left = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    rtcLobbyServerShutdown();
    assertEqual(cvarValue("noexit"), 1, "the old server's end");
    rtcLobbyServerShutdown(true);
    assertEqual(cvarValue("noexit"), 0, "noexit reset on leaving");
    const leftError = await left;
    assertEqual(
      leftError?.cancelled,
      true,
      "cancelled, not failed: " + leftError,
    );
  } finally {
    rtcLobbySetTimeouts({ spawnMs: 1000 });
    await teardown();
  }
});

Deno.test("RTC lobby: another game replacing the room before it is listed resets the rules", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    // The room's game ended before its map spawned, and another map started
    cvarSet("noexit", "1");
    const hosting = failure(rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    spawn("e1m3");
    const error = await hosting;
    assert(
      error !== null &&
        error.message === "Another game started before the room was listed",
      "gave up: " + error,
    );
    assertEqual(cvarValue("noexit"), 0, "noexit reset");
    assertEqual(lobbyServer.opened, 0, "never registered");

    // The same map, but spawned twice: the room's game, then another
    cvarSet("noexit", "1");
    const hostingAgain = failure(rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    spawn("e1m2");
    spawn("e1m2");
    const again = await hostingAgain;
    assert(
      again !== null &&
        again.message === "Another game started before the room was listed",
      "gave up again: " + again,
    );
    assertEqual(cvarValue("noexit"), 0, "noexit reset again");
    assertEqual(lobbyServer.opened, 0, "still never registered");

    // A newer Start Game cancels the older one without calling it a failure
    const first = failure(rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    const second = rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    );
    const firstError = await first;
    assert(
      firstError !== null && firstError.cancelled === true,
      "the older one is cancelled: " + firstError,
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
    rtcLobbySetTimeouts({ requestMs: 50 });
    lobbyServer.delays.push(500);
    cvarSet("noexit", "1");
    cvarSet("samelevel", "1");
    const hosting = failure(rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    spawn("e1m2");
    const error = await hosting;
    assert(error !== null, "registration failed");
    assertEqual(
      cvarValue("noexit"),
      1,
      "the game still runs with its rules",
    );

    // hostShutdownServer ends the unlisted game
    rtcLobbyServerShutdown();
    assertEqual(cvarValue("noexit"), 0, "noexit reset");
    assertEqual(cvarValue("samelevel"), 0, "samelevel reset");
  } finally {
    rtcLobbySetTimeouts({ requestMs: 1000 });
    await teardown();
  }
});

// The lobby's Turnstile hook (apps/lobby/turnstile.ts's Turnstile_Check): a
// request without a token gets the challenge, 'good' passes
const CHALLENGE = { sitekey: "sitekey", action: "create_room" };
function fakeTurnstile(calls: unknown[]): RtcTurnstile {
  return (token) => {
    calls.push(token);
    if (token === undefined) return Promise.resolve({ challenge: CHALLENGE });
    return Promise.resolve(
      token === "good" ? null : { error: "Verification failed. Try again." },
    );
  };
}

Deno.test("RTC lobby: a lobby that wants Turnstile gets a token from the widget, then lists the room", async () => {
  const calls: unknown[] = [];
  const widget: string[] = [];
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile(calls) });
  try {
    rtcLobbySetTurnstileTokenSource((sitekey, action) => {
      widget.push(sitekey + "/" + action);
      return Promise.resolve("good");
    });
    const hosting = rtcLobbyHostRoom(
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
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a refused Turnstile token, or a failed widget, fails the host", async () => {
  const { teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    rtcLobbySetTurnstileTokenSource(() => Promise.resolve("bad"));
    const refused = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ));
    spawn("e1m2");
    const error = await refused;
    assert(
      error !== null && error.message === "Verification failed. Try again.",
      "refused: " + error?.message,
    );
    assert(error?.cancelled !== true, "a failure, not a cancel");
    rtcLobbyServerShutdown();

    rtcLobbySetTurnstileTokenSource(() =>
      Promise.reject(new Error("Verification cancelled"))
    );
    const closed = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ));
    spawn("e1m2");
    const closedError = await closed;
    assert(
      closedError !== null &&
        closedError.message === "Verification cancelled" &&
        closedError.cancelled !== true,
      "widget closed: " + closedError?.message,
    );
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: the server stopping while the widget is up cancels the host and resets the rules", async () => {
  const calls: unknown[] = [];
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile(calls) });
  try {
    const answers: ((token: string) => void)[] = [];
    rtcLobbySetTurnstileTokenSource(() =>
      new Promise((resolve) => answers.push(resolve))
    );
    cvarSet("noexit", "1");
    cvarSet("samelevel", "1");
    const hosting = failure(rtcLobbyHostRoom(
      { map: "e1m2", hostName: "Tester" },
      svs.spawncount,
      true,
    ));
    spawn("e1m2");
    await waitFor(() => answers.length === 1, 1000, "the widget");

    rtcLobbyServerShutdown();
    assertEqual(cvarValue("noexit"), 0, "noexit reset");
    assertEqual(cvarValue("samelevel"), 0, "samelevel reset");
    answers[0]("good");
    const error = await hosting;
    assert(
      error !== null && error.cancelled === true,
      "cancelled: " + error?.message,
    );
    assertEqual(lobbyServer.opened, 1, "no second LOBBY_HOST");
    assertEqual(calls.length, 1, "no token sent");
    assertEqual(lobbyServer.lobby.rooms.size, 0, "no room");
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a newer Start Game while the widget is up cancels the first host", async () => {
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    const answers: ((token: string) => void)[] = [];
    rtcLobbySetTurnstileTokenSource(() =>
      new Promise((resolve) => answers.push(resolve))
    );
    const first = failure(rtcLobbyHostRoom(
      { hostName: "First" },
      svs.spawncount,
      false,
    ));
    spawn("e1m2");
    await waitFor(() => answers.length === 1, 1000, "the first widget");

    const second = rtcLobbyHostRoom(
      { hostName: "Second" },
      svs.spawncount,
      false,
    );
    answers[0]("good");
    const error = await first;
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
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a host cancelled while the lobby refuses its token stays a cancel", async () => {
  const { lobbyServer, teardown } = setup({ turnstile: fakeTurnstile([]) });
  try {
    rtcLobbySetTurnstileTokenSource(() => Promise.resolve("bad"));
    lobbyServer.delays.push(1, 100); // the second LOBBY_HOST's refusal comes late
    const hosting = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ));
    spawn("e1m2");
    await waitFor(
      () => lobbyServer.opened === 2,
      1000,
      "the request with the token",
    );
    rtcLobbyServerShutdown();
    const error = await hosting;
    assert(
      error !== null && error.cancelled === true,
      "cancelled: " + error?.message,
    );
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a malformed LOBBY_VERIFY fails the host without the widget", async () => {
  const { lobbyServer, teardown } = setup({
    turnstile: () =>
      Promise.resolve({
        challenge: { sitekey: "", action: "create_room" },
      }),
  });
  try {
    let shown = false;
    rtcLobbySetTurnstileTokenSource(() => {
      shown = true;
      return Promise.resolve("good");
    });
    const hosting = failure(rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    ));
    spawn("e1m2");
    const error = await hosting;
    assert(
      error !== null &&
        error.message === "Invalid verification request from the lobby",
      "error: " + error?.message,
    );
    assertEqual(shown, false, "no widget");
    assertEqual(lobbyServer.opened, 1, "one request");
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a join whose lobby answers after a newer one gives way to it", async () => {
  const { lobbyServer, teardown } = setup();
  try {
    const hosting = rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    );
    spawn();
    const room = await hosting;

    // The first join's lobby socket is slow, the second's quick
    lobbyServer.delays.push(40, 1);
    const first = captureOutput(() => rtc.rtcConnect("rtc:" + room.id));
    await delay(5);
    const sock = await rtc.rtcConnect("rtc:" + room.id);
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
        rtcLobbyGetStateForTest().join === null &&
        roles(lobbyServer.lobby).length === 1,
      1000,
      "both joiners' lobby sockets closed",
    );

    rtcLobbyServerShutdown();
  } finally {
    await teardown();
  }
});

// A Turnstile hook that challenges with the action it is asked for, and
// passes the token "good"
function joinTurnstile(calls: string[]): RtcTurnstile {
  return (token, _ip, action) => {
    calls.push((token ?? "-") + "/" + action);
    if (token === undefined) {
      return Promise.resolve({ challenge: { sitekey: "sitekey", action } });
    }
    return Promise.resolve(
      token === "good" ? null : { error: "Verification failed. Try again." },
    );
  };
}

Deno.test("RTC lobby: a join the lobby checks shows the widget once, and a reconnect sends its ticket instead", async () => {
  const calls: string[] = [];
  const widget: string[] = [];
  const { lobbyServer, teardown } = setup({ turnstile: joinTurnstile(calls) });
  try {
    lobbyServer.lobby.iceTtlSeconds = 3600; // tickets need TURN's lifetime
    rtcLobbySetTurnstileTokenSource((_sitekey, action) => {
      widget.push(action);
      return Promise.resolve("good");
    });
    const { address, sock } = await hostAndJoin();
    assertEqual(widget.join(), "create_room,join_room", "the widget, twice");
    assertEqual(
      calls.join(),
      "-/create_room,good/create_room,-/join_room,good/join_room",
      "each asked without, then with its token",
    );

    rtc.rtcClose(sock);
    // A ticket skips the widget only once 40% of the TTL has passed since
    // its credentials: age the stored session rather than wait
    const store = lobbyServer.lobby.store;
    const sessions = [...store.list({ prefix: "turn:" })];
    assertEqual(sessions.length, 1, "one TURN session");
    const [key, session] = sessions[0];
    if (
      session === null || typeof session !== "object" ||
      !("at" in session) || typeof session.at !== "number"
    ) throw new Error("the TURN session has no time");
    store.put(key, { ...session, at: session.at - 3600 * 1000 * 0.4 });
    const again = await rtc.rtcConnect(address);
    assertExists(again, "reconnected");
    assertEqual(widget.length, 2, "no widget for the reconnect");
    assertEqual(calls.length, 4, "nor a Siteverify call");
    rtc.rtcClose(again);
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});

Deno.test("RTC lobby: a join's widget that takes too long fails the connect", async () => {
  const { teardown } = setup({ turnstile: joinTurnstile([]) });
  try {
    rtcLobbySetTimeouts({ joinVerifyMs: 50 });
    let hostToken = true;
    rtcLobbySetTurnstileTokenSource(() => {
      // The host's token comes at once; the joiner's never does
      if (hostToken) {
        hostToken = false;
        return Promise.resolve("good");
      }
      return new Promise(() => {});
    });
    const hosting = rtcLobbyHostRoom(
      { hostName: "Tester" },
      svs.spawncount,
      false,
    );
    spawn();
    const room = await hosting;
    const watch = watchConnectFailure();
    let result, output;
    try {
      ({ result, output } = await captureOutput(() =>
        rtc.rtcConnect("rtc:" + room.id)
      ));
    } finally {
      watch.restore();
    }
    assertEqual(result, null, "no connection");
    assert(watch.calls.at(-1)?.endsWith("[check]"), watch.calls.join());
    assert(
      output.includes("Verification timed out"),
      "the reason shown: " + output,
    );
    rtcLobbyServerShutdown();
  } finally {
    rtcLobbySetTimeouts({ joinVerifyMs: 20000 });
    rtcLobbySetTurnstileTokenSource(null);
    await teardown();
  }
});
