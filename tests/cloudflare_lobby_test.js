// Tests for the lobby Durable Object's logic (cloudflare/lobby/src/
// lobby_core.js) with a fake ctx: one-request sockets, hosts and joiners
// that stay, waking from hibernation, the alarm, and TURN credentials.

import { assert, assertEqual } from "./support/assert.js";
import {
  ALARM_INTERVAL_MS,
  LobbyCore,
  TURN_REFRESH_FRACTION,
  TURN_TTL_SECONDS,
} from "../cloudflare/lobby/src/lobby_core.js";
import { TURN_USAGE_TTL_MS } from "../cloudflare/lobby/src/turn_budget.js";
import {
  LOBBY_TIMED_OUT,
  RTC_DEFAULT_ICE_SERVERS,
  RTC_LOBBY_LIMITS,
} from "../server/lobby_rtc.ts";
import {
  LOBBY_CREATE,
  Lobby_DecodeFrame,
  Lobby_EncodeFrame,
  LOBBY_ERROR,
  LOBBY_HEARTBEAT,
  LOBBY_HOST,
  LOBBY_ICE,
  LOBBY_JOIN,
  LOBBY_LIST,
  LOBBY_RENEW,
  LOBBY_ROOMS,
  LOBBY_SIGNAL,
  LOBBY_SIGNAL_RELAY,
} from "../server/lobby_protocol.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// A hibernatable WebSocket's server end
class FakeHibernatableSocket {
  constructor() {
    this.sent = [];
    this.closed = null;
    this.attachment = undefined;
  }

  send(bytes) {
    if (this.closed !== null) throw new Error("closed");
    const frame = Lobby_DecodeFrame(new Uint8Array(bytes));
    const text = decoder.decode(frame.data);
    this.sent.push({
      type: frame.type,
      body: frame.type === LOBBY_ERROR ? text : JSON.parse(text),
    });
  }

  close(code, reason) {
    if (this.closed !== null) throw new Error("already closed");
    this.closed = { code, reason };
  }

  serializeAttachment(value) {
    this.attachment = JSON.stringify(value);
  }

  deserializeAttachment() {
    return this.attachment === undefined ? null : JSON.parse(this.attachment);
  }
}

function fakeCtx() {
  const ctx = {
    sockets: [],
    alarm: null,
    acceptWebSocket(ws) {
      ctx.sockets.push(ws);
    },
    getWebSockets() {
      return ctx.sockets.filter((ws) => ws.closed === null);
    },
    storage: {
      getAlarm: () => Promise.resolve(ctx.alarm),
      setAlarm: (ms) => {
        ctx.alarm = ms;
        return Promise.resolve();
      },
    },
  };
  return ctx;
}

function frame(type, value) {
  const data = value === undefined ?
    new Uint8Array(0) :
    typeof value === "string" ?
    encoder.encode(value) :
    encoder.encode(JSON.stringify(value));
  return Lobby_EncodeFrame(type, data).buffer;
}

async function connect(core, ip) {
  const ws = new FakeHibernatableSocket();
  await core.accept(ws, ip);
  return ws;
}

Deno.test("Cloudflare lobby: LIST and CREATE are one request per socket", async () => {
  const ctx = fakeCtx();
  const clock = { t: 1000 };
  const core = new LobbyCore(ctx, {}, { now: () => clock.t });

  const hostWs = await connect(core, "10.0.0.1");
  await core.message(
    hostWs,
    frame(LOBBY_HOST, { public: true, hostName: "Pub" }),
  );
  assertEqual(
    ctx.alarm,
    1000 + ALARM_INTERVAL_MS,
    "alarm set while sockets are open",
  );

  const old = await connect(core, "10.0.0.2");
  await core.message(old, frame(LOBBY_LIST));
  assertEqual(
    JSON.stringify(old.sent[0].body),
    "[]",
    "an empty LIST gets no browser-hosted rooms",
  );
  assertEqual(old.closed.code, 1000, "closed after the reply");

  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(lister.sent[0].body.length, 1, "public room listed");
  assertEqual(lister.sent[0].body[0].hostName, "Pub", "its record");

  const creator = await connect(core, "10.0.0.2");
  await core.message(creator, frame(LOBBY_CREATE, {}));
  assertEqual(creator.sent[0].type, LOBBY_ERROR, "CREATE refused");
  assertEqual(creator.closed.code, 1000, "closed");

  const joiner = await connect(core, "10.0.0.2");
  await core.message(joiner, frame(LOBBY_JOIN, "ABC123"));
  assertEqual(
    joiner.sent[0].body,
    "Room not found. The game may have ended.",
    "a Deno room code",
  );

  const garbage = await connect(core, "10.0.0.2");
  await core.message(garbage, "text");
  assertEqual(garbage.closed.code, 1002, "text frames are malformed");

  assertEqual(hostWs.closed, null, "the host stays");
  assertEqual(core.lobby.sessions.size, 1, "only the host left");
});

Deno.test("Cloudflare lobby: host, join and relay survive hibernation", async () => {
  const ctx = fakeCtx();
  const clock = { t: 0 };
  const first = new LobbyCore(ctx, {}, { now: () => clock.t });

  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, { maxPlayers: 4 }));
  const room = hostWs.sent[0].body;
  assertEqual(hostWs.sent[1].type, LOBBY_ICE, "ICE servers");
  assertEqual(
    JSON.stringify(hostWs.sent[1].body),
    JSON.stringify(RTC_DEFAULT_ICE_SERVERS),
    "STUN without TURN secrets",
  );

  const joinWs = await connect(first, "10.0.0.2");
  await first.message(joinWs, frame(LOBBY_JOIN, room.id));
  assertEqual(joinWs.sent[0].type, LOBBY_ROOMS, "joined");
  assertEqual(joinWs.closed, null, "joiner stays");

  // Hibernation: a new object over the same sockets
  const second = new LobbyCore(ctx, {}, { now: () => clock.t });
  await second.message(
    joinWs,
    frame(LOBBY_SIGNAL, {
      to: room.id,
      kind: "offer",
      data: { type: "offer", sdp: "v=0" },
    }),
  );
  const offer = hostWs.sent[2];
  assertEqual(offer.type, LOBBY_SIGNAL_RELAY, "offer relayed after waking");
  await second.message(
    hostWs,
    frame(LOBBY_SIGNAL, {
      to: offer.body.from,
      kind: "answer",
      data: { type: "answer", sdp: "v=0" },
    }),
  );
  assertEqual(joinWs.sent[2].type, LOBBY_SIGNAL_RELAY, "answer relayed");
  assertEqual(joinWs.sent[2].body.from, room.id, "from the room");

  // The host's socket closes: its room goes
  second.closed(hostWs, 1006);
  assertEqual(hostWs.closed.code, 1000, "closed with a sendable code");
  assertEqual(second.lobby.hasRoom(room.id), false, "room gone");
});

Deno.test("Cloudflare lobby: on waking, a socket that can't be restored is closed", async () => {
  const ctx = fakeCtx();
  const clock = { t: 0 };
  const first = new LobbyCore(ctx, {}, { now: () => clock.t });
  const kept = await connect(first, "10.0.0.1");

  // no attachment, no record, a record without an ip
  const bare = new FakeHibernatableSocket();
  const noRecord = new FakeHibernatableSocket();
  noRecord.serializeAttachment({ sid: "s-none" });
  const noIp = new FakeHibernatableSocket();
  noIp.serializeAttachment({ sid: "s-noip", record: { role: "host" } });
  ctx.sockets.push(bare, noRecord, noIp);

  const second = new LobbyCore(ctx, {}, { now: () => clock.t });
  assertEqual(bare.closed?.code, 1011, "no attachment");
  assertEqual(noRecord.closed?.code, 1011, "no record");
  assertEqual(noIp.closed?.code, 1011, "no ip");
  assertEqual(kept.closed, null, "a restored socket stays open");
  assertEqual(second.sockets.size, 1, "only it is tracked");
});

Deno.test("Cloudflare lobby: the alarm drops silent hosts and stops once no socket is open", async () => {
  const ctx = fakeCtx();
  const clock = { t: 0 };
  const core = new LobbyCore(ctx, {}, { now: () => clock.t });
  const live = await connect(core, "10.0.0.1");
  await core.message(live, frame(LOBBY_HOST, {}));
  const silent = await connect(core, "10.0.0.2");
  await core.message(silent, frame(LOBBY_HOST, {}));

  clock.t = RTC_LOBBY_LIMITS.heartbeatTimeoutMs - 1000;
  await core.message(live, frame(LOBBY_HEARTBEAT, { players: 2 }));
  clock.t = RTC_LOBBY_LIMITS.heartbeatTimeoutMs + 1;
  await core.alarm();
  assertEqual(silent.closed.code, 1000, "silent host closed");
  assertEqual(live.closed, null, "live host kept");
  assertEqual(ctx.alarm, clock.t + ALARM_INTERVAL_MS, "next alarm");

  core.closed(live, 1000);
  ctx.alarm = null;
  await core.alarm();
  assertEqual(ctx.alarm, null, "no alarm with no sockets");
});

// The analytics secrets, and a fetch that answers the usage query with
// `bytes` and passes everything else to `mint`
const BUDGET_ENV = {
  TURN_ANALYTICS_ACCOUNT_ID: "account",
  TURN_ANALYTICS_API_TOKEN: "analytics",
};
function withUsage(mint, bytes = () => 0) {
  return (url, init) =>
    url.endsWith("/graphql") ?
      Promise.resolve(Response.json({
        data: {
          viewer: {
            accounts: [{
              callsTurnUsageAdaptiveGroups: [{
                sum: { egressBytes: bytes() },
              }],
            }],
          },
        },
        errors: null,
      })) :
      mint(url, init);
}

Deno.test("Cloudflare lobby: TURN credentials from the TURN key, filtered; STUN when minting fails", async () => {
  const requests = [];
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "key id",
    TURN_KEY_API_TOKEN: "token",
  };
  const fetch = (url, init) => {
    requests.push({ url, init });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          iceServers: [
            {
              urls: [
                "stun:stun.cloudflare.com:3478",
                "stun:stun.cloudflare.com:53",
              ],
            },
            {
              urls: [
                "turn:turn.cloudflare.com:3478?transport=udp",
                "turn:turn.cloudflare.com:53?transport=udp",
              ],
              username: "u",
              credential: "c",
            },
          ],
        }),
        { status: 201 },
      ),
    );
  };
  const core = new LobbyCore(fakeCtx(), env, {
    fetch: withUsage(fetch),
    now: () => 0,
  });
  const bare = await connect(core, "10.0.0.1");
  await core.message(bare, frame(LOBBY_LIST));
  assertEqual(requests.length, 0, "nothing minted for a LIST");

  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(requests.length, 1, "minted for the host");
  assertEqual(
    requests[0].url,
    "https://rtc.live.cloudflare.com/v1/turn/keys/key%20id/credentials/generate-ice-servers",
    "endpoint",
  );
  assertEqual(requests[0].init.method, "POST", "method");
  assertEqual(requests[0].init.headers.authorization, "Bearer token", "token");
  assertEqual(JSON.parse(requests[0].init.body).ttl, TURN_TTL_SECONDS, "ttl");
  const servers = hostWs.sent[1].body;
  assertEqual(
    JSON.stringify(servers.map((s) => s.urls)),
    JSON.stringify([["stun:stun.cloudflare.com:3478"], [
      "turn:turn.cloudflare.com:3478?transport=udp",
    ]]),
    "port 53 dropped",
  );
  assertEqual(servers[1].credential, "c", "credential passed on");

  const down = new LobbyCore(fakeCtx(), env, {
    fetch: withUsage(() =>
      Promise.resolve(new Response("no", { status: 500 }))
    ),
    now: () => 0,
  });
  const ws = await connect(down, "10.0.0.1");
  await down.message(ws, frame(LOBBY_HOST, {}));
  assertEqual(
    JSON.stringify(ws.sent[1].body),
    JSON.stringify(RTC_DEFAULT_ICE_SERVERS),
    "STUN on failure",
  );
});

Deno.test("Cloudflare lobby: a host's TURN credentials are refreshed over its socket before they expire", async () => {
  const bodies = [];
  let n = 0;
  const fetch = (_url, init) => {
    bodies.push(JSON.parse(init.body));
    n++;
    return Promise.resolve(
      new Response(
        JSON.stringify({
          iceServers: [{
            urls: ["turn:turn.cloudflare.com:3478?transport=udp"],
            username: "u" + n,
            credential: "c",
          }],
        }),
        { status: 201 },
      ),
    );
  };
  const clock = { t: 0 };
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "id",
    TURN_KEY_API_TOKEN: "token",
    TURN_TTL_SECONDS: "1200",
  };
  const ctx = fakeCtx();
  const core = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(bodies[0].ttl, 1200, "TURN_TTL_SECONDS overrides");
  assertEqual(hostWs.sent[1].body[0].username, "u1", "first credentials");

  // Waking from hibernation keeps the time they were minted
  const woken = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const refreshAt = 1200 * 1000 * TURN_REFRESH_FRACTION;
  clock.t = refreshAt - 1;
  await woken.message(hostWs, frame(LOBBY_HEARTBEAT, { players: 1 }));
  assertEqual(hostWs.sent.length, 2, "nothing before the refresh time");
  clock.t = refreshAt;
  await woken.message(hostWs, frame(LOBBY_HEARTBEAT, { players: 1 }));
  assertEqual(hostWs.sent.length, 3, "one frame");
  assertEqual(hostWs.sent[2].type, LOBBY_ICE, "LOBBY_ICE");
  assertEqual(hostWs.sent[2].body[0].username, "u2", "fresh credentials");
  assertEqual(bodies.length, 2, "minted once more");

  // No TURN key: no refresh, and nothing minted
  const plain = new LobbyCore(fakeCtx(), {}, { fetch, now: () => clock.t });
  const ws = await connect(plain, "10.0.0.2");
  await plain.message(ws, frame(LOBBY_HOST, {}));
  clock.t += 100 * 3600 * 1000;
  await plain.message(ws, frame(LOBBY_HEARTBEAT, {}));
  assertEqual(ws.sent.length, 2, "STUN host: no refresh");
  assertEqual(bodies.length, 2, "nothing minted without a key");
});

Deno.test("Cloudflare lobby: with TURNSTILE_SITEKEY, LOBBY_HOST needs a token checked at Siteverify", async () => {
  const env = {
    TURNSTILE_SITEKEY: "sitekey",
    TURNSTILE_SECRET: "secret",
    TURNSTILE_HOSTNAMES: "anglezarke.games",
  };
  const siteverify = [];
  const fetch = (url, init) => {
    const body = new URLSearchParams(init.body);
    siteverify.push({
      url,
      secret: body.get("secret"),
      token: body.get("response"),
      ip: body.get("remoteip"),
    });
    const ok = body.get("response") === "good";
    return Promise.resolve(
      new Response(JSON.stringify(
        ok ?
          {
            success: true,
            action: "create_room",
            hostname: "anglezarke.games",
          } :
          { success: false },
      )),
    );
  };
  const core = new LobbyCore(fakeCtx(), env, { fetch, now: () => 0 });

  const asked = await connect(core, "10.0.0.1");
  await core.message(asked, frame(LOBBY_HOST, {}));
  assertEqual(asked.sent[0].type, 0x86, "LOBBY_VERIFY");
  assertEqual(
    JSON.stringify(asked.sent[0].body),
    '{"sitekey":"sitekey","action":"create_room"}',
    "challenge",
  );
  assertEqual(asked.closed.code, 1000, "one request per socket until it hosts");

  const refused = await connect(core, "10.0.0.1");
  await core.message(refused, frame(LOBBY_HOST, { turnstile: "bad" }));
  assertEqual(
    refused.sent[0].body,
    "Verification failed. Try again.",
    "refused",
  );

  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, { turnstile: "good" }));
  assertEqual(hostWs.sent[0].type, LOBBY_ROOMS, "hosted");
  assertEqual(hostWs.closed, null, "the host stays");
  assertEqual(siteverify.length, 2, "Siteverify asked for each token");
  assertEqual(siteverify[1].secret, "secret", "the secret from env");
  assertEqual(siteverify[1].ip, "10.0.0.1", "client IP");

  // Without the sitekey the check is off
  const off = new LobbyCore(fakeCtx(), {}, { fetch, now: () => 0 });
  const plain = await connect(off, "10.0.0.1");
  await off.message(plain, frame(LOBBY_HOST, {}));
  assertEqual(plain.sent[0].type, LOBBY_ROOMS, "hosted without a token");
});

Deno.test("Cloudflare lobby: LIST and CREATE on a host's socket are refused", async () => {
  const core = new LobbyCore(fakeCtx(), {}, { now: () => 0 });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, { public: true }));
  await core.message(hostWs, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(
    hostWs.sent[2].body,
    "Not available on this connection",
    "LIST refused",
  );
  await core.message(hostWs, frame(LOBBY_CREATE, {}));
  assertEqual(
    hostWs.sent[3].body,
    "Not available on this connection",
    "CREATE refused",
  );
  // lobby_rtc_test.js checks the rate limit behind handleLongLived
  assertEqual(hostWs.closed, null, "the host stays");
});

Deno.test("Cloudflare lobby: the alarm closes a silent host that another client's LIST dropped", async () => {
  const clock = { t: 0 };
  const core = new LobbyCore(fakeCtx(), {}, { now: () => clock.t });
  const silent = await connect(core, "10.0.0.1");
  await core.message(silent, frame(LOBBY_HOST, { public: true }));

  clock.t = RTC_LOBBY_LIMITS.heartbeatTimeoutMs + 1;
  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(lister.sent[0].body.length, 0, "not listed");
  await core.alarm();
  assertEqual(silent.closed?.code, 1000, "its socket is closed");
  assertEqual(core.sockets.size, 0, "no socket kept");
});

Deno.test("Cloudflare lobby: a late first frame that nothing else dropped is served in full", async () => {
  const ctx = fakeCtx();
  const clock = { t: 0 };
  const core = new LobbyCore(ctx, {}, { now: () => clock.t });
  const late = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;

  const hostWs = await connect(core, "10.0.0.1");
  clock.t += late;
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(hostWs.sent[0]?.type, LOBBY_ROOMS, "hosted");
  assertEqual(hostWs.closed, null, "the host stays");
  assertEqual(hostWs.deserializeAttachment().record.role, "host", "saved");
  const room = hostWs.sent[0].body;

  const joinWs = await connect(core, "10.0.0.2");
  clock.t += late;
  await core.message(joinWs, frame(LOBBY_JOIN, room.id));
  assertEqual(joinWs.sent[0]?.type, LOBBY_ROOMS, "joined");
  assertEqual(joinWs.closed, null, "the joiner stays");
  assertEqual(joinWs.deserializeAttachment().record.role, "joiner", "saved");
  assertEqual(core.lobby.rooms.size, 1, "one room");
  assertEqual(core.lobby.peers.size, 1, "one peer");
  assertEqual(core.lobby.sessions.size, 2, "each with a session");

  const lister = await connect(core, "10.0.0.3");
  clock.t += late;
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(lister.sent[0]?.type, LOBBY_ROOMS, "listed");
  assertEqual(lister.closed?.code, 1000, "closed after the reply");
});

Deno.test("Cloudflare lobby: a HOST or JOIN on a dropped session gets an error and a close", async () => {
  const clock = { t: 0 };
  const core = new LobbyCore(fakeCtx(), {}, { now: () => clock.t });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  const room = hostWs.sent[0].body;

  const lateHost = await connect(core, "10.0.0.2");
  const lateJoin = await connect(core, "10.0.0.3");
  const lateBeat = await connect(core, "10.0.0.4");
  clock.t = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;
  const lister = await connect(core, "10.0.0.5");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));

  await core.message(lateHost, frame(LOBBY_HOST, {}));
  await core.message(lateJoin, frame(LOBBY_JOIN, room.id));
  for (const ws of [lateHost, lateJoin]) {
    assertEqual(ws.sent.length, 1, "one reply");
    assertEqual(ws.sent[0].type, LOBBY_ERROR, "an error");
    assertEqual(ws.sent[0].body, LOBBY_TIMED_OUT, "timed out");
    assertEqual(ws.closed?.code, 1000, "closed");
  }
  await core.message(lateBeat, frame(LOBBY_HEARTBEAT, {}));
  assertEqual(lateBeat.sent.length, 0, "no reply to anything else");
  assertEqual(lateBeat.closed?.code, 1011, "unknown session");
  assertEqual(core.lobby.rooms.size, 1, "no new room");
  assertEqual(core.lobby.peers.size, 0, "no peer");
  assertEqual(core.sockets.size, 1, "only the host's socket kept");
});

Deno.test("Cloudflare lobby: a HOST dropped while Siteverify answers gets an error and a close", async () => {
  const env = {
    TURNSTILE_SITEKEY: "sitekey",
    TURNSTILE_SECRET: "secret",
    TURNSTILE_HOSTNAMES: "anglezarke.games",
  };
  let answer = null;
  const fetch = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const clock = { t: 0 };
  const core = new LobbyCore(fakeCtx(), env, { fetch, now: () => clock.t });

  const hostWs = await connect(core, "10.0.0.1");
  const pending = core.message(
    hostWs,
    frame(LOBBY_HOST, { turnstile: "good" }),
  );
  clock.t = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;
  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  answer(
    new Response(JSON.stringify({
      success: true,
      action: "create_room",
      hostname: "anglezarke.games",
    })),
  );
  await pending;
  assertEqual(hostWs.sent.length, 1, "one reply");
  assertEqual(hostWs.sent[0].body, LOBBY_TIMED_OUT, "timed out");
  assertEqual(hostWs.closed?.code, 1000, "closed");
  assertEqual(core.lobby.rooms.size, 0, "no room");
});

Deno.test("Cloudflare lobby: LIST and CREATE payloads are capped", async () => {
  const core = new LobbyCore(fakeCtx(), {}, { now: () => 0 });
  const big = "x".repeat(RTC_LOBBY_LIMITS.maxRequestBytes + 1);
  for (const type of [LOBBY_LIST, LOBBY_CREATE]) {
    const ws = await connect(core, "10.0.0.1");
    await core.message(ws, frame(type, big));
    assertEqual(ws.sent[0].body, "Request too large", "refused");
    assertEqual(ws.closed?.code, 1000, "closed");
  }
});

Deno.test("Cloudflare lobby: a public room with a refused name gets an error", async () => {
  const core = new LobbyCore(fakeCtx(), {});
  const ws = await connect(core, "10.0.0.1");
  await core.message(
    ws,
    frame(LOBBY_HOST, { public: true, hostName: "www.spam.example" }),
  );
  assertEqual(ws.sent[0].type, LOBBY_ERROR, "error");
  assertEqual(ws.closed.code, 1000, "one request, then closed");
  assertEqual(core.lobby.rooms.size, 0, "no room");
});

Deno.test("Cloudflare lobby: BLOCKED_HOSTS refuses a new room and removes a live one", async () => {
  const ctx = fakeCtx();
  const before = new LobbyCore(ctx, {});
  const blocked = await connect(before, "10.0.0.9");
  await before.message(
    blocked,
    frame(LOBBY_HOST, { public: true, hostName: "Bad" }),
  );
  const kept = await connect(before, "10.0.0.1");
  await before.message(
    kept,
    frame(LOBBY_HOST, { public: true, hostName: "Good" }),
  );
  assertEqual(before.lobby.rooms.size, 2, "both hosted");

  // The object restarts with the var set
  const core = new LobbyCore(ctx, { BLOCKED_HOSTS: "10.0.0.9" });
  assertEqual(blocked.closed.code, 1008, "blocked host closed");
  assertEqual(kept.closed, null, "other host stays");
  const list = await connect(core, "10.0.0.2");
  await core.message(list, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(
    list.sent[0].body.map((room) => room.hostName).join(),
    "Good",
    "listed",
  );

  const again = await connect(core, "10.0.0.9");
  await core.message(again, frame(LOBBY_HOST, {}));
  assertEqual(again.sent[0].type, LOBBY_ERROR, "refused");
  assertEqual(core.lobby.rooms.size, 1, "no new room");
});

Deno.test("Cloudflare lobby: an IP with too many idle sockets can't open another", async () => {
  const core = new LobbyCore(fakeCtx(), {});
  for (let i = 0; i < RTC_LOBBY_LIMITS.maxIdleSessionsPerIp; i++) {
    await connect(core, "10.0.0.1");
  }
  assertEqual(core.canAccept("10.0.0.1"), false, "refused");
  assertEqual(core.canAccept("10.0.0.2"), true, "another IP");
});

Deno.test("Cloudflare lobby: TURN credentials last an hour at most, and a joiner can renew them", async () => {
  assert(TURN_TTL_SECONDS <= 3600, "an hour or less");
  const bodies = [];
  const fetch = (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          iceServers: [{
            urls: ["turn:turn.cloudflare.com:3478?transport=udp"],
            username: "u" + bodies.length,
            credential: "c",
          }],
        }),
        { status: 201 },
      ),
    );
  };
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "id",
    TURN_KEY_API_TOKEN: "token",
    TURN_TTL_SECONDS: "86400",
  };
  const core = new LobbyCore(fakeCtx(), env, {
    fetch: withUsage(fetch),
    now: () => 0,
  });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(bodies[0].ttl, TURN_TTL_SECONDS, "the var can't lengthen it");

  const renewWs = await connect(core, "10.0.0.2");
  await core.message(renewWs, frame(LOBBY_RENEW, hostWs.sent[0].body.id));
  assertEqual(renewWs.sent[0].body.iceTtl, TURN_TTL_SECONDS, "lifetime");
  assertEqual(renewWs.sent[1].body[0].username, "u2", "fresh credentials");
  assertEqual(renewWs.closed.code, 1000, "one request per socket");
});

Deno.test("Cloudflare lobby: TURN stops at the usage cap, and when usage is unknown", async () => {
  let minted = 0;
  let bytes = 0;
  const clock = { t: 0 };
  const mint = () => {
    minted++;
    return Promise.resolve(Response.json({
      iceServers: [{ urls: ["turn:turn.example:3478"], username: "u" }],
    }));
  };
  const keys = { TURN_KEY_ID: "id", TURN_KEY_API_TOKEN: "token" };
  const servers = async (env, fetch) => {
    const core = new LobbyCore({ getWebSockets: () => [] }, env, {
      fetch,
      now: () => clock.t,
    });
    return { core, n: (await core.iceServers("10.0.0.1", "host")).length };
  };
  const env = { ...keys, ...BUDGET_ENV, TURN_CAP_GB: "2" };
  const usage = withUsage(mint, () => bytes);

  const { core, n } = await servers(env, usage);
  assertEqual(n, 1, "under the cap");
  bytes = 2e9;
  assertEqual(
    (await core.iceServers("10.0.0.1", "host")).length,
    1,
    "the answer is reused",
  );
  clock.t += TURN_USAGE_TTL_MS;
  assertEqual(
    (await core.iceServers("10.0.0.1", "host")).length,
    0,
    "at the cap",
  );
  assertEqual(minted, 2, "nothing minted at the cap");

  assertEqual((await servers(keys, usage)).n, 0, "no analytics token");
  for (
    const answer of [
      () => new Response("no", { status: 403 }),
      () => Response.json({ data: null, errors: [{ message: "bad" }] }),
      () => Response.json({ data: { viewer: { accounts: [] } } }),
    ]
  ) {
    const failed = await servers(env, () => Promise.resolve(answer()));
    assertEqual(failed.n, 0, "unknown usage");
  }
  assertEqual(minted, 2, "nothing minted without usage");
});
