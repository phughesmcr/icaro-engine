// The lobby (apps/lobby/lobby_requests.ts, lobby_websocket.ts and
// lobby_protocol.ts): request parsing and limits, lobby and proxy sockets,
// browser rooms and Turnstile.

import {
  assert,
  assertEqual,
  assertJson,
  assertThrows,
} from "../../../tests/support/assert.ts";
import {
  checkCreateAllowed,
  handleLobbyRequest,
  LIMITS,
  Lobby_SetTurnstile,
  parseCreateConfig,
  rtcLobby,
} from "../lobby_requests.ts";
import {
  proxyGameSocket,
  pruneRtcSessions,
  routeLobbyRequest,
  serveLobbySocket,
} from "../lobby_websocket.ts";
import {
  Lobby_EncodeFrame as encodeFrame,
  MAX_FRAME_PAYLOAD,
} from "../../../src/net/protocol/lobby.ts";
import { createRateLimiter } from "../lobby_protocol.ts";
import { RTC_LOBBY_LIMITS } from "../lobby_rtc.ts";
import {
  CLOSED as WS_CLOSED,
  createFakeWebSocketPair,
  OPEN as WS_OPEN,
} from "../../../tests/support/fake_websocket.ts";
import {
  RoomManager_HasRoom,
  RoomManager_SanitizeGameOptions,
  RoomManager_SetConfig,
} from "../room_process_manager.ts";
import { MAX_HOST_NAME_BYTES } from "../../../src/games/shared/room_config.ts";
import { waitFor } from "../../../tests/support/fake_webtransport.ts";

const encoder = new TextEncoder();

async function captureConsoleLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines;
}

Deno.test("encodeFrame rejects payloads over 65535 bytes", () => {
  const ok = encodeFrame(0x81, new Uint8Array(MAX_FRAME_PAYLOAD));
  assertEqual(ok.length, MAX_FRAME_PAYLOAD + 3, "ok.length");
  assertEqual(ok[1] | (ok[2] << 8), MAX_FRAME_PAYLOAD, "ok[1] | (ok[2] << 8)");
  let error = null;
  try {
    encodeFrame(0x81, new Uint8Array(MAX_FRAME_PAYLOAD + 1));
  } catch (e) {
    error = e;
  }
  assert(error instanceof RangeError, "one byte over is a RangeError");
});

Deno.test("parseCreateConfig validates LOBBY_CREATE payloads", () => {
  const parse = (obj) => parseCreateConfig(encoder.encode(JSON.stringify(obj)));
  assertJson(
    parse({ map: "e1m1", maxPlayers: 1e9, hostName: "h".repeat(70000) }),
    {
      map: "e1m1",
      maxPlayers: 16,
      hostName: "h".repeat(MAX_HOST_NAME_BYTES),
    },
    'parse({ map: "e1m1", maxPlayers: 1e9, hostName: "h".repeat(70000) })',
  );
  assertJson(parse({}), {
    map: "start",
    maxPlayers: undefined,
    hostName: "Player",
  }, "parse({})");
  assertThrows(
    () => parse({ map: "bad/map" }),
    /Invalid map name/,
    '() => parse({ map: "bad/map" })',
  );
  assertThrows(() => parse([1]), /Invalid room config/, "() => parse([1])");
  assertThrows(() => parse(null), /Invalid room config/, "() => parse(null)");
  assertThrows(
    () => parseCreateConfig(encoder.encode("{")),
    /Invalid room config/,
    '() => parseCreateConfig(encoder.encode("{"))',
  );
});

Deno.test("game options are whitelisted and clamped to the Game Options menu ranges", () => {
  const parse = (options) =>
    parseCreateConfig(encoder.encode(JSON.stringify({ map: "e1m1", options })))
      .gameOptions;
  const all = { coop: 1, teamplay: 2, skill: 3, fraglimit: 100, timelimit: 60 };
  assertJson(parse(all), all, "parse(all)");
  assertJson(
    parse({ coop: 0, teamplay: 0, skill: 0, fraglimit: 0, timelimit: 0 }),
    { coop: 0, teamplay: 0, skill: 0, fraglimit: 0, timelimit: 0 },
    "parse({ coop: 0, teamplay: 0, skill: 0, fraglimit: 0, timelimit: 0 })",
  );

  // Out of range clamps; fractions truncate; -0 becomes 0
  assertJson(
    parse({
      coop: 7,
      teamplay: 99,
      skill: -4,
      fraglimit: 1e300,
      timelimit: -1e300,
    }),
    { coop: 1, teamplay: 2, skill: 0, fraglimit: 100, timelimit: 0 },
    "parse({ coop: 7, teamplay: 99, skill: -4, fraglimit: 1e300, timelimit: -1e300, })",
  );
  assertJson(parse({ skill: 2.9, fraglimit: -0.5 }), {
    skill: 2,
    fraglimit: 0,
  }, "parse({ skill: 2.9, fraglimit: -0.5 })");
  assert(
    Object.is(parse({ fraglimit: -0.5 }).fraglimit, 0),
    "Object.is(parse({ fraglimit: -0.5 }).fraglimit, 0)",
  );

  // Anything that is not a finite number is dropped, field by field
  const hostile = {
    coop: "1; quit",
    teamplay: '"; map e1m1 "',
    skill: "x\nquit",
    fraglimit: null,
    timelimit: NaN,
    extra: "rm -rf",
    __proto__: { skill: 3 },
    constructor: 1,
  };
  assertEqual(parse(hostile), undefined, "parse(hostile)");
  assertJson(
    parse({ ...hostile, skill: 2 }),
    { skill: 2 },
    "parse({ ...hostile, skill: 2 })",
  );
  assertJson(
    parse({
      skill: Infinity,
      timelimit: -Infinity,
      coop: [1],
      teamplay: { a: 1 },
      fraglimit: true,
    }),
    undefined,
    "parse({ skill: Infinity, timelimit: -Infinity, coop: [1], teamplay: { a: 1 }, fraglimit: true, })",
  );
  assertJson(
    parse({ skill: 1, bogus: 5 }),
    { skill: 1 },
    "parse({ skill: 1, bogus: 5 })",
  );

  // Missing, empty or non-object options: no gameOptions key at all
  for (const options of [undefined, null, {}, [], [1, 2], "skill=3", 7, true]) {
    const config = parseCreateConfig(
      encoder.encode(JSON.stringify({ map: "e1m1", options })),
    );
    assertEqual("gameOptions" in config, false, '"gameOptions" in config');
  }
  assertJson(parse({ skill: 3 }), { skill: 3 }, "parse({ skill: 3 })");

  // The same function guards RoomManager_CreateRoom, whatever the caller passes
  assertJson(
    RoomManager_SanitizeGameOptions({ skill: 9 }),
    { skill: 3 },
    "RoomManager_SanitizeGameOptions({ skill: 9 })",
  );
  assertEqual(
    RoomManager_SanitizeGameOptions("skill"),
    undefined,
    'RoomManager_SanitizeGameOptions("skill")',
  );

  // Teamplay 3..6 are Rogue modes (menu.c: count = rogue ? 6 : 2)
  RoomManager_SetConfig({ gameFlags: ["-rogue"] });
  try {
    assertJson(
      parse({ teamplay: 99 }),
      { teamplay: 6 },
      "parse({ teamplay: 99 })",
    );
  } finally {
    RoomManager_SetConfig({ gameFlags: [] });
  }
  // -game rogue runs Rogue too
  RoomManager_SetConfig({ gameDir: "rogue" });
  try {
    assertJson(
      parse({ teamplay: 99 }),
      { teamplay: 6 },
      "parse({ teamplay: 99 })",
    );
  } finally {
    RoomManager_SetConfig({ gameDir: null });
  }
  assertJson(
    parse({ teamplay: 99 }),
    { teamplay: 2 },
    "parse({ teamplay: 99 })",
  );
});

Deno.test("rate limiter enforces a sliding window per key", () => {
  const limiter = createRateLimiter(2, 1000);
  assertEqual(limiter.tryTake("a", 0), true, 'limiter.tryTake("a", 0)');
  assertEqual(limiter.tryTake("a", 10), true, 'limiter.tryTake("a", 10)');
  assertEqual(limiter.tryTake("a", 20), false, 'limiter.tryTake("a", 20)');
  assertEqual(limiter.tryTake("b", 20), true, 'limiter.tryTake("b", 20)');
  assertEqual(limiter.tryTake("a", 1000), true, 'limiter.tryTake("a", 1000)'); // first hit expired
  assertEqual(limiter.tryTake("a", 1005), false, 'limiter.tryTake("a", 1005)');
  limiter.tryTake("c", 5000); // prunes expired keys
  assertEqual(limiter.size(), 1, "limiter.size()");
  assertEqual(limiter.canTake("c", 5000), true, 'limiter.canTake("c", 5000)');
  assertEqual(limiter.canTake("c", 5000), true, 'limiter.canTake("c", 5000)'); // canTake records nothing
});

Deno.test("room creation is limited per IP and globally", () => {
  const t = 1e12; // fixed clock, far from other tests' hits
  for (let i = 0; i < LIMITS.createsPerIpPerWindow; i++) {
    assertEqual(
      checkCreateAllowed("10.0.0.1", t),
      null,
      'checkCreateAllowed("10.0.0.1", t)',
    );
  }
  assert(
    /Too many rooms created/.test(checkCreateAllowed("10.0.0.1", t)),
    'checkCreateAllowed("10.0.0.1", t)',
  );
  // Fill the global budget from other IPs
  let n = LIMITS.createsPerIpPerWindow;
  for (let ip = 2; n < LIMITS.createsGlobalPerWindow; ip++) {
    assertEqual(
      checkCreateAllowed("10.0.0." + ip, t),
      null,
      'checkCreateAllowed("10.0.0." + ip, t)',
    );
    n++;
  }
  // A global rejection must not spend the IP's own budget: reject half a
  // window later, so a wrongly spent hit would still count once the global
  // hits from t have expired
  const mid = t + LIMITS.createWindowMs / 2;
  assert(
    /busy/.test(checkCreateAllowed("10.0.0.99", mid)),
    'checkCreateAllowed("10.0.0.99", mid)',
  );
  const later = t + LIMITS.createWindowMs;
  for (let i = 0; i < LIMITS.createsPerIpPerWindow; i++) {
    assertEqual(
      checkCreateAllowed("10.0.0.99", later),
      null,
      'checkCreateAllowed("10.0.0.99", later)',
    );
  }
});

Deno.test("routeLobbyRequest matches the path tail under any prefix", () => {
  assertJson(
    routeLobbyRequest("/lobby"),
    { kind: "lobby" },
    'routeLobbyRequest("/lobby")',
  );
  assertJson(
    routeLobbyRequest("/mp/lobby/"),
    { kind: "lobby" },
    'routeLobbyRequest("/mp/lobby/")',
  );
  assertJson(routeLobbyRequest("/mp/room/abc123"), {
    kind: "room",
    roomId: "ABC123",
  }, 'routeLobbyRequest("/mp/room/abc123")');
  assertJson(routeLobbyRequest("/room/ABC123/"), {
    kind: "room",
    roomId: "ABC123",
  }, 'routeLobbyRequest("/room/ABC123/")');
  assertJson(
    routeLobbyRequest("/room/"),
    { kind: "other" },
    'routeLobbyRequest("/room/")',
  );
  assertJson(
    routeLobbyRequest("/room/ABC-123"),
    { kind: "other" },
    'routeLobbyRequest("/room/ABC-123")',
  );
  assertJson(
    routeLobbyRequest("/"),
    { kind: "other" },
    'routeLobbyRequest("/")',
  );
  assertJson(
    routeLobbyRequest("/mp/lobbyx"),
    { kind: "other" },
    'routeLobbyRequest("/mp/lobbyx")',
  );
});

function waitUntil(predicate, label) {
  return waitFor(predicate, 2000, label);
}

Deno.test("serveLobbySocket answers one LIST frame and closes", async () => {
  const pair = createFakeWebSocketPair("ws://127.0.0.1:4433/lobby");
  let released = 0;
  const replies = [];
  pair.client.readyState = WS_OPEN;
  pair.client.onmessage = (event) => replies.push(new Uint8Array(event.data));
  await captureConsoleLog(async () => {
    serveLobbySocket(pair.server, "10.0.0.1", "10.0.0.1:1", () => released++);
    pair.client.send(encodeFrame(0x01, new Uint8Array(0)));
    await waitUntil(
      () => pair.client.readyState === WS_CLOSED,
      "lobby socket close",
    );
  });
  assertEqual(replies.length, 1, "one reply");
  assertEqual(replies[0][0], 0x81, "LOBBY_ROOMS");
  const length = replies[0][1] | (replies[0][2] << 8);
  assert(
    Array.isArray(
      JSON.parse(new TextDecoder().decode(replies[0].subarray(3, 3 + length))),
    ),
    "room list",
  );
  assertEqual(released, 1, "session released once");
});

Deno.test("serveLobbySocket closes on a malformed frame", async () => {
  const pair = createFakeWebSocketPair();
  let released = 0;
  pair.client.readyState = WS_OPEN;
  await captureConsoleLog(async () => {
    serveLobbySocket(pair.server, "10.0.0.1", "10.0.0.1:1", () => released++);
    pair.client.send(new Uint8Array([0x01, 5, 0]));
    await waitUntil(() => pair.client.readyState === WS_CLOSED, "close");
  });
  assertJson(pair.server.closeCalls, [1002], "protocol error close");
  assertEqual(released, 1, "released");
});

// A browser <-> lobby pair and a lobby <-> room pair, joined by proxyGameSocket
function startProxy() {
  const browser = createFakeWebSocketPair("wss://lobby/mp/room/ABC123");
  browser.client.readyState = WS_OPEN;
  const room = createFakeWebSocketPair("ws://127.0.0.1:4500/?ip=10.0.0.1");
  const state = { released: 0, upstreamUrl: null, toBrowser: [], toRoom: [] };
  browser.client.onmessage = (event) =>
    state.toBrowser.push(new Uint8Array(event.data));
  room.server.onmessage = (event) =>
    state.toRoom.push(new Uint8Array(event.data));
  proxyGameSocket(
    browser.server,
    "ws://127.0.0.1:4500/?ip=10.0.0.1",
    "10.0.0.1:1",
    () => state.released++,
    (url) => {
      state.upstreamUrl = url;
      return room.client;
    },
  );
  return { browser, room, state };
}

Deno.test("proxyGameSocket holds messages until the room opens, then relays both ways", async () => {
  const { browser, room, state } = startProxy();
  assertEqual(
    state.upstreamUrl,
    "ws://127.0.0.1:4500/?ip=10.0.0.1",
    "room URL",
  );
  browser.client.send(new Uint8Array([0x51, 0x01]));
  await new Promise((r) => setTimeout(r, 10));
  assertEqual(state.toRoom.length, 0, "held while the room connects");

  room.client.open();
  await waitUntil(() => state.toRoom.length === 1, "hello relayed");
  assertJson([...state.toRoom[0]], [0x51, 0x01], "hello bytes");

  room.server.send(new Uint8Array([0, 0x71, 1]));
  browser.client.send(new Uint8Array([1, 0x71, 2]));
  await waitUntil(
    () => state.toBrowser.length === 1 && state.toRoom.length === 2,
    "game messages relayed",
  );

  // While the browser is backed up, unreliable messages are dropped
  browser.server.bufferedAmount = 64 * 1024;
  room.server.send(new Uint8Array([1, 0x71, 3]));
  room.server.send(new Uint8Array([0, 0x71, 4]));
  await waitUntil(() => state.toBrowser.length === 2, "reliable relayed");
  await new Promise((r) => setTimeout(r, 10));
  assertEqual(state.toBrowser.length, 2, "unreliable dropped");
  assertEqual(state.toBrowser[1][2], 4, "the reliable one got through");
  browser.server.bufferedAmount = 0;

  // The room closes: the browser side closes too, once
  room.server.close(1000);
  await waitUntil(
    () => browser.client.readyState === WS_CLOSED,
    "browser closed",
  );
  assertEqual(state.released, 1, "released once");
});

Deno.test("proxyGameSocket closes both sides when the browser stops reading or leaves", async () => {
  const stalled = startProxy();
  stalled.room.client.open();
  await new Promise((r) => setTimeout(r, 5));
  stalled.browser.server.bufferedAmount = 4 * 1024 * 1024;
  await captureConsoleLog(async () => {
    stalled.room.server.send(new Uint8Array([0, 0x71, 1]));
    await waitUntil(
      () => stalled.room.server.readyState === WS_CLOSED,
      "room closed",
    );
  });
  assertEqual(stalled.state.toBrowser.length, 0, "nothing more sent");
  assertEqual(stalled.state.released, 1, "released");

  const left = startProxy();
  left.room.client.open();
  await new Promise((r) => setTimeout(r, 5));
  left.browser.client.close(1001);
  await waitUntil(
    () => left.room.server.readyState === WS_CLOSED,
    "room closed after the browser left",
  );
  assertEqual(left.state.released, 1, "released");

  // A room that never opens is closed by the connect timeout (not waited for
  // here); a text message from the browser closes both at once.
  const text = startProxy();
  text.browser.client.send("hello");
  await waitUntil(
    () => text.room.client.closeCalls.length === 1,
    "connecting room socket closed",
  );
  assertEqual(text.state.released, 1, "released");
});

// One lobby socket through serveLobbySocket, with its replies decoded
function lobbyClient(ip) {
  const pair = createFakeWebSocketPair("ws://127.0.0.1:4433/lobby");
  pair.client.readyState = WS_OPEN;
  const replies = [];
  pair.client.onmessage = (event) => {
    const bytes = new Uint8Array(event.data);
    const text = new TextDecoder().decode(bytes.subarray(3));
    replies.push({
      type: bytes[0],
      body: bytes[0] === 0x82 ? text : JSON.parse(text),
    });
  };
  const state = { released: 0 };
  serveLobbySocket(pair.server, ip, ip + ":1", () => state.released++);
  return {
    pair,
    replies,
    state,
    send(type, value) {
      const data = typeof value === "string" ?
        encoder.encode(value) :
        encoder.encode(JSON.stringify(value ?? {}));
      pair.client.send(encodeFrame(type, data));
    },
  };
}

Deno.test("serveLobbySocket keeps a host's and a joiner's sockets open and relays their signals", async () => {
  await captureConsoleLog(async () => {
    const host = lobbyClient("10.0.0.1");
    host.send(0x04, { public: true, hostName: "Tab", maxPlayers: 4 });
    await waitUntil(() => host.replies.length === 2, "host reply");
    assertEqual(host.replies[0].type, 0x81, "room record");
    assertEqual(host.replies[1].type, 0x84, "ICE servers");
    const room = host.replies[0].body;
    assert(/^[A-HJ-NP-Z2-9]{8}$/.test(room.id), "browser room code");
    assertEqual(host.state.released, 1, "one-request budget released");

    // LIST: only when asked for browser-hosted rooms
    const plain = lobbyClient("10.0.0.2");
    plain.send(0x01, "");
    await waitUntil(
      () => plain.pair.client.readyState === WS_CLOSED,
      "plain list",
    );
    assert(
      plain.replies[0].body.every((r) => r.id !== room.id),
      "not in an empty LIST",
    );
    const lister = lobbyClient("10.0.0.2");
    lister.send(0x01, { rtc: true });
    await waitUntil(
      () => lister.pair.client.readyState === WS_CLOSED,
      "rtc list",
    );
    assert(
      lister.replies[0].body.some((r) =>
        r.id === room.id && r.transport === "rtc"
      ),
      "listed when asked",
    );

    const joiner = lobbyClient("10.0.0.3");
    joiner.send(0x02, room.id);
    await waitUntil(() => joiner.replies.length === 2, "join reply");
    assertEqual(joiner.replies[0].body.id, room.id, "joined");

    joiner.send(0x05, {
      to: room.id,
      kind: "offer",
      data: { type: "offer", sdp: "v=0" },
    });
    await waitUntil(() => host.replies.length === 3, "offer at host");
    const offer = host.replies[2];
    assertEqual(offer.type, 0x85, "relayed signal");
    host.send(0x05, {
      to: offer.body.from,
      kind: "answer",
      data: { type: "answer", sdp: "v=0" },
    });
    await waitUntil(() => joiner.replies.length === 3, "answer at joiner");
    assertEqual(joiner.replies[2].body.from, room.id, "answer from the room");
    assertEqual(joiner.pair.client.readyState, WS_OPEN, "joiner still open");

    // The host's tab goes: its room goes
    host.pair.client.close();
    await waitUntil(() => rtcLobby.hasRoom(room.id) === false, "room removed");
    joiner.pair.client.close();
    await waitUntil(() => rtcLobby.sessions.size === 0, "sessions gone");
  });
});

Deno.test("serveLobbySocket answers a browser room's LOBBY_RENEW and closes", async () => {
  await captureConsoleLog(async () => {
    const host = lobbyClient("10.0.0.21");
    host.send(0x04, { hostName: "Tab", maxPlayers: 4 });
    await waitUntil(() => host.replies.length === 2, "host reply");

    // This lobby gives STUN only, which never replaces TURN servers
    const joiner = lobbyClient("10.0.0.22");
    joiner.send(0x07, host.replies[0].body.id);
    await waitUntil(
      () => joiner.pair.client.readyState === WS_CLOSED,
      "renewal",
    );
    assertEqual(joiner.replies[0].type, 0x82, "an error");
    assert(
      /No new ICE servers/.test(String(joiner.replies[0].body)),
      "String(joiner.replies[0].body)",
    );
    host.pair.client.close();
  });
});

Deno.test("pruneRtcSessions closes a silent host that another request dropped first", async () => {
  await captureConsoleLog(async () => {
    const host = lobbyClient("10.9.0.1");
    try {
      host.send(0x04, { public: true });
      await waitUntil(() => host.replies.length === 2, "hosted");

      host.send(0x01, { rtc: true });
      await waitUntil(() => host.replies.length === 3, "refusal");
      assertEqual(
        host.replies[2].body,
        "Not available on this connection",
        "host.replies[2].body",
      );

      // What another client's LIST does, once the heartbeats are late
      rtcLobby.listRooms(
        Date.now() + RTC_LOBBY_LIMITS.heartbeatTimeoutMs + 1000,
      );
      assertEqual(
        rtcLobby.hasRoom(host.replies[0].body.id),
        false,
        "rtcLobby.hasRoom(host.replies[0].body.id)",
      );
      assertEqual(host.pair.client.readyState, WS_OPEN, "not closed yet");

      pruneRtcSessions();
      await waitUntil(
        () => host.pair.client.readyState === WS_CLOSED,
        "silent host closed",
      );
    } finally {
      host.pair.client.close();
      pruneRtcSessions();
    }
    assertEqual(rtcLobby.sessions.size, 0, "no sessions");
  });
});

Deno.test("a JOIN of a browser room over WebTransport counts toward the missed-join limit", async () => {
  await captureConsoleLog(async () => {
    const host = lobbyClient("10.9.0.2");
    const join = async (code, ip) => {
      const reply = await handleLobbyRequest(
        { type: 0x02, data: encoder.encode(code) },
        ip,
        ip + ":1",
      );
      return new TextDecoder().decode(reply.data);
    };
    try {
      host.send(0x04, {});
      await waitUntil(() => host.replies.length === 2, "hosted");
      const room = host.replies[0].body;

      for (let i = 0; i < RTC_LOBBY_LIMITS.joinMissesPerIpPerWindow; i++) {
        assertEqual(
          await join("ZZZZZZZZ", "10.9.0.3"),
          "Room not found. The game may have ended.",
          'await join("ZZZZZZZZ", "10.9.0.3")',
        );
      }
      assertEqual(
        await join(room.id, "10.9.0.3"),
        "Too many attempts. Wait a minute and try again.",
        'await join(room.id, "10.9.0.3")',
      );
      assertEqual(
        await join(room.id, "10.9.0.4"),
        "This room is hosted in a browser. Join it over WebSocket.",
        'await join(room.id, "10.9.0.4")',
      );
    } finally {
      host.pair.client.close();
      await waitUntil(() => rtcLobby.sessions.size === 0, "sessions gone");
    }
  });
});

Deno.test("serveLobbySocket closes an unknown browser room's JOIN, and pruneRtcSessions a silent host", async () => {
  await captureConsoleLog(async () => {
    const missing = lobbyClient("10.0.0.4");
    missing.send(0x02, "ZZZZZZZZ");
    await waitUntil(
      () => missing.pair.client.readyState === WS_CLOSED,
      "closed",
    );
    assertEqual(
      missing.replies[0].body,
      "Room not found. The game may have ended.",
      "missing.replies[0].body",
    );
    assertEqual(rtcLobby.sessions.size, 0, "not kept");

    const host = lobbyClient("10.0.0.5");
    host.send(0x04, {});
    await waitUntil(() => host.replies.length === 2, "hosted");
    const room = host.replies[0].body;

    // Over WebTransport the lobby can't keep the socket open
    const viaWt = await handleLobbyRequest(
      { type: 0x02, data: encoder.encode(room.id) },
      "10.0.0.6",
      "10.0.0.6:1",
    );
    assertEqual(
      new TextDecoder().decode(viaWt.data),
      "This room is hosted in a browser. Join it over WebSocket.",
      "new TextDecoder().decode(viaWt.data)",
    );

    pruneRtcSessions(Date.now() + RTC_LOBBY_LIMITS.heartbeatTimeoutMs + 1000);
    await waitUntil(
      () => host.pair.client.readyState === WS_CLOSED,
      "silent host closed",
    );
    assertEqual(rtcLobby.hasRoom(room.id), false, "room gone");
    assertEqual(rtcLobby.sessions.size, 0, "no sessions");
  });
});

// Turnstile on, with a fake Siteverify that passes only the token 'good'
function withTurnstile(fn) {
  const calls = [];
  const fetchFn = (_url, init) => {
    const token = new URLSearchParams(init.body).get("response");
    calls.push(token);
    const result = token === "good" ?
      { success: true, action: "create_room", hostname: "anglezarke.games" } :
      { success: false, "error-codes": ["invalid-input-response"] };
    return Promise.resolve(new Response(JSON.stringify(result)));
  };
  Lobby_SetTurnstile({
    sitekey: "sitekey",
    secret: "secret",
    hostnames: new Set(["anglezarke.games"]),
  }, fetchFn);
  return captureConsoleLog(() => fn(calls)).finally(() =>
    Lobby_SetTurnstile(null)
  );
}

const decodeReply = (reply) => new TextDecoder().decode(reply.data);

Deno.test("parseCreateConfig keeps a Turnstile token apart from the room settings", () => {
  assertEqual(
    parseCreateConfig(
      encoder.encode(JSON.stringify({ map: "e1m1", turnstile: "tok" })),
    ).turnstile,
    "tok",
    'parseCreateConfig(encoder.encode(JSON.stringify({ map: "e1m1", turnstile: "tok" }))).turnstile',
  );
  assertEqual(
    "turnstile" in
      parseCreateConfig(encoder.encode(JSON.stringify({ map: "e1m1" }))),
    false,
    '"turnstile" in parseCreateConfig(encoder.encode(JSON.stringify({ map: "e1m1" })))',
  );
});

Deno.test("LOBBY_CREATE with Turnstile: no token gets LOBBY_VERIFY; a refused token creates nothing", async () => {
  await withTurnstile(async (calls) => {
    const create = (body, ip) =>
      handleLobbyRequest(
        { type: 0x03, data: encoder.encode(JSON.stringify(body)) },
        ip,
        ip + ":1",
      );

    const asked = await create({ map: "e1m1" }, "10.1.0.1");
    assertEqual(asked.type, 0x86, "LOBBY_VERIFY");
    assertJson(JSON.parse(decodeReply(asked)), {
      sitekey: "sitekey",
      action: "create_room",
    }, "JSON.parse(decodeReply(asked))");
    assertEqual(calls.length, 0, "no Siteverify call without a token");

    const refused = await create({ map: "e1m1", turnstile: "bad" }, "10.1.0.1");
    assertEqual(refused.type, 0x82, "LOBBY_ERROR");
    assertEqual(
      decodeReply(refused),
      "Verification failed. Try again.",
      "decodeReply(refused)",
    );
    assertJson(calls, ["bad"], "calls");
  });
});

Deno.test("LOBBY_CREATE with Turnstile: tokens spend the per-IP budget first, and only verified requests the global one", async () => {
  await withTurnstile(async (calls) => {
    const create = (token, ip) =>
      handleLobbyRequest(
        {
          type: 0x03,
          data: encoder.encode(JSON.stringify({ turnstile: token })),
        },
        ip,
        ip + ":1",
      );
    for (let i = 0; i < LIMITS.createsPerIpPerWindow; i++) {
      assertEqual(
        decodeReply(await create("bad", "10.1.0.2")),
        "Verification failed. Try again.",
        'decodeReply(await create("bad", "10.1.0.2"))',
      );
    }
    const over = await create("bad", "10.1.0.2");
    assertEqual(
      decodeReply(over),
      "Too many rooms created. Wait a minute and try again.",
      "decodeReply(over)",
    );
    assertEqual(
      calls.length,
      LIMITS.createsPerIpPerWindow,
      "no Siteverify call over the limit",
    );

    // Bad tokens from many addresses leave the global budget alone
    for (let i = 0; i < LIMITS.createsGlobalPerWindow + 1; i++) {
      await create("bad", "10.2.0." + i);
    }
    assertEqual(
      checkCreateAllowed("10.3.0.1", Date.now(), true),
      null,
      "global budget left",
    );
  });
});

Deno.test("LOBBY_JOIN with Turnstile does not re-create an expired room", async () => {
  await withTurnstile(async (calls) => {
    const reply = await handleLobbyRequest(
      { type: 0x02, data: encoder.encode("ZQ9X7W") },
      "10.1.0.4",
      "10.1.0.4:1",
    );
    assertEqual(reply.type, 0x82, "LOBBY_ERROR");
    assertEqual(
      decodeReply(reply),
      "Room not found. The game may have ended.",
      "decodeReply(reply)",
    );
    assertEqual(RoomManager_HasRoom("ZQ9X7W"), false, "nothing started");
    assertEqual(calls.length, 0, "calls.length");
  });
});

Deno.test("the lobby logs why a join was refused, in one clean line", async () => {
  const join = async (text) =>
    (await captureConsoleLog(() =>
      handleLobbyRequest(
        { type: 0x02, data: encoder.encode(text) },
        "10.0.0.9",
        "10.0.0.9:1",
      )
    )).join("|");
  assertEqual(
    await join("x\nRoom \x1b[2J" + "y".repeat(200)),
    "Join refused: 10.0.0.9:1: no room to join (X?ROOM ?[2JYYYYY: Room not found. The game may have ended.)",
    "unknown room",
  );
  let lines = 0;
  for (let i = 0; i < 100; i++) if (await join("x") !== "") lines++;
  assert(lines < 20, lines + " lines for 100 more bad joins");

  // A browser room's refusal, over the socket that would have signalled
  const pair = createFakeWebSocketPair();
  pair.client.readyState = WS_OPEN;
  const refused = await captureConsoleLog(async () => {
    serveLobbySocket(pair.server, "10.0.0.8", "10.0.0.8:1", () => {});
    pair.client.send(encodeFrame(0x02, encoder.encode("ZZZZZZZZ")));
    await waitUntil(() => pair.client.readyState === WS_CLOSED, "close");
  });
  assertEqual(
    refused.join("|"),
    "Join refused: browser-hosted room (Room not found. The game may have ended.)",
    "unknown browser room",
  );
});

Deno.test("proxyGameSocket logs a join that ends before the room answers, and leaves later ones to the room", async () => {
  const log = async (end, opened) =>
    (await captureConsoleLog(async () => {
      const { browser, room, state } = startProxy();
      if (opened) {
        room.client.open();
        await waitUntil(() => room.client.readyState === WS_OPEN, "open");
      }
      end(browser, room);
      await waitUntil(() => state.released === 1, "released");
    })).join("|");
  const refuse = (_browser, room) => room.client.close();
  const leave = (browser) => browser.client.close();
  const PREFIX = "Join dropped: 10.0.0.1:1: ";
  assertEqual(
    await log(refuse, false),
    PREFIX + "the room refused the connection",
    "room",
  );
  assertEqual(
    await log(leave, false),
    PREFIX + "closed before the room answered",
    "browser",
  );
  assertEqual(await log(leave, true), "", "after the room answered");
});
