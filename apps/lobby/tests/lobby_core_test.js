// Tests for the lobby Durable Object's logic (apps/lobby/worker/src/
// lobby_core.js) with a fake ctx: one-request sockets, hosts and joiners
// that stay, waking from hibernation, the alarm, TURN credentials, the
// stored limits and the usage alert.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import {
  ALARM_INTERVAL_MS,
  LobbyCore,
  TURN_REFRESH_FRACTION,
  TURN_TTL_SECONDS,
} from "../worker/src/lobby_core.js";
import {
  TURN_ALERT_REPEAT_MS,
  TURN_USAGE_TTL_MS,
} from "../worker/src/turn_budget.js";
import {
  LOBBY_TIMED_OUT,
  RTC_DEFAULT_ICE_SERVERS,
  RTC_LOBBY_LIMITS,
} from "../lobby_rtc.ts";
import {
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
} from "../../../src/net/protocol/lobby.ts";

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

// ctx.storage.kv: values are structured clones, as the real one stores them
function fakeKv() {
  const entries = new Map();
  return {
    entries,
    get: (key) =>
      entries.has(key) ? structuredClone(entries.get(key)) : undefined,
    put: (key, value) => {
      entries.set(key, structuredClone(value));
    },
    delete: (key) => entries.delete(key),
    *list({ prefix = "" } = {}) {
      for (const key of [...entries.keys()].sort()) {
        if (key.startsWith(prefix)) {
          yield [key, structuredClone(entries.get(key))];
        }
      }
    },
  };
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
      // A SQLite-backed object's synchronous key-value API
      kv: fakeKv(),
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

  const asker = await connect(core, "10.0.0.2");
  await core.message(asker, frame(LOBBY_LIST, { rtc: true, info: true }));
  assertEqual(asker.sent[0].body.publicRooms, true, "the list is on");
  assertEqual(asker.sent[0].body.rooms.length, 1, "with its rooms");

  const joiner = await connect(core, "10.0.0.2");
  await core.message(joiner, frame(LOBBY_JOIN, "ABC123"));
  assertEqual(
    joiner.sent[0].body,
    "Room not found. The game may have ended.",
    "a code with no room",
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

Deno.test("Cloudflare lobby: after a deploy drops every socket, the host takes its room back from storage", async () => {
  const ctx = fakeCtx();
  const env = {};
  const first = new LobbyCore(ctx, env, { now: () => 0 });
  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, { resume: true }));
  const room = hostWs.sent[0].body;
  assertEqual(
    hostWs.attachment.includes(room.ticket),
    false,
    "the ticket is in storage, not the socket",
  );

  ctx.sockets.length = 0; // no close event reaches the next object
  const second = new LobbyCore(ctx, env, { now: () => 1000 });
  const backWs = await connect(second, "10.0.0.1");
  await second.message(
    backWs,
    frame(LOBBY_HOST, { resume: true, room: room.id, ticket: room.ticket }),
  );
  assertEqual(backWs.sent[0].body.id, room.id, "the same code");
  assertEqual(backWs.closed, null, "hosting");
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

Deno.test("Cloudflare lobby: a LIST payload is capped", async () => {
  const core = new LobbyCore(fakeCtx(), {}, { now: () => 0 });
  const big = "x".repeat(RTC_LOBBY_LIMITS.maxRequestBytes + 1);
  const ws = await connect(core, "10.0.0.1");
  await core.message(ws, frame(LOBBY_LIST, big));
  assertEqual(ws.sent[0].body, "Request too large", "refused");
  assertEqual(ws.closed?.code, 1000, "closed");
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

Deno.test("Cloudflare lobby: with PUBLIC_ROOMS off, every room is private and the list says so", async () => {
  const ctx = fakeCtx();
  // A room hosted while the list was on, restored by a lobby with it off
  let core = new LobbyCore(ctx, {});
  const before = await connect(core, "10.0.0.1");
  await core.message(before, frame(LOBBY_HOST, { public: true }));
  core = new LobbyCore(ctx, { PUBLIC_ROOMS: "off" });

  // A name the public list would refuse: nothing shows it to strangers
  const host = await connect(core, "10.0.0.2");
  await core.message(
    host,
    frame(LOBBY_HOST, { public: true, hostName: "www.example.com" }),
  );
  assertEqual(host.sent[0].type, LOBBY_ROOMS, "still gets a room");
  assertEqual(host.sent[0].body.public, false, "which is private");

  const list = async (request) => {
    const ws = await connect(core, "10.0.0.3");
    await core.message(ws, frame(LOBBY_LIST, request));
    return ws.sent[0].body;
  };
  assertEqual(
    JSON.stringify(await list({ rtc: true })),
    "[]",
    "an older client still gets an array",
  );
  assertEqual(
    JSON.stringify(await list({ rtc: true, info: true })),
    JSON.stringify({ publicRooms: false, rooms: [] }),
    "a client that asks learns the list is off",
  );

  const joiner = await connect(core, "10.0.0.3");
  await core.message(joiner, frame(LOBBY_JOIN, before.sent[0].body.id));
  assertEqual(joiner.sent[0].body.public, false, "restored room: private");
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
  const ctx = fakeCtx();
  const clock = { t: 0 };
  const core = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(bodies[0].ttl, TURN_TTL_SECONDS, "the var can't lengthen it");
  const code = hostWs.sent[0].body.id;

  const joinWs = await connect(core, "10.0.0.2");
  await core.message(joinWs, frame(LOBBY_JOIN, code));
  const ticket = joinWs.sent[0].body.renew;
  assertEqual(typeof ticket, "string", "the joiner's ticket");
  core.closed(joinWs, 1000);

  // Halfway through, after a hibernation: the ticket is in storage
  clock.t = TURN_TTL_SECONDS * 500;
  await core.message(hostWs, frame(LOBBY_HEARTBEAT, {}));
  const woken = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const renewWs = await connect(woken, "10.0.0.2");
  await woken.message(
    renewWs,
    frame(LOBBY_RENEW, { room: code, renew: ticket }),
  );
  assertEqual(renewWs.sent[0].body.iceTtl, TURN_TTL_SECONDS, "lifetime");
  assertEqual(renewWs.sent[1].body[0].username, "u4", "fresh credentials");
  assertEqual(renewWs.closed.code, 1000, "one request per socket");

  const bare = await connect(woken, "10.0.0.2");
  await woken.message(bare, frame(LOBBY_RENEW, code));
  assertEqual(
    bare.sent[0].body,
    "Renewal refused. Rejoin the room.",
    "no ticket, no credentials",
  );
  assertEqual(bodies.length, 4, "host, join, host refresh and one renewal");
});

Deno.test("Cloudflare lobby: per-IP limits are kept in storage, so hibernation doesn't reset them", async () => {
  const ctx = fakeCtx();
  const make = () => new LobbyCore(ctx, {}, { now: () => 0 });
  const first = make();
  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, {}));
  const code = hostWs.sent[0].body.id;
  for (let n = 0; n < RTC_LOBBY_LIMITS.joinMissesPerIpPerWindow; n++) {
    const miss = await connect(first, "10.0.0.2");
    await first.message(miss, frame(LOBBY_JOIN, "ZZZZZZZZ"));
  }
  assert(
    [...ctx.storage.kv.entries.keys()].some((k) => k.startsWith("rate:miss:")),
    "misses stored",
  );

  // Each wake starts with an empty memory
  const woken = make();
  const guess = await connect(woken, "10.0.0.2");
  await woken.message(guess, frame(LOBBY_JOIN, code));
  assert(
    guess.sent[0].body.startsWith("Too many attempts"),
    "the miss limit holds after waking: " + guess.sent[0].body,
  );
  const other = await connect(woken, "10.0.0.3");
  await woken.message(other, frame(LOBBY_JOIN, code));
  assertEqual(other.sent[0].type, LOBBY_ROOMS, "another IP joins");
});

Deno.test("Cloudflare lobby: with TURNSTILE_SITEKEY, LOBBY_JOIN needs a token for join_room", async () => {
  const env = {
    TURNSTILE_SITEKEY: "sitekey",
    TURNSTILE_SECRET: "secret",
    TURNSTILE_HOSTNAMES: "anglezarke.games",
  };
  const actions = [];
  const fetch = (_url, init) => {
    const body = new URLSearchParams(init.body);
    const token = body.get("response");
    actions.push(token);
    return Promise.resolve(Response.json({
      success: token === "host" || token === "join",
      action: token === "host" ? "create_room" : "join_room",
      hostname: "anglezarke.games",
    }));
  };
  const core = new LobbyCore(fakeCtx(), env, { fetch, now: () => 0 });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, { turnstile: "host" }));
  const code = hostWs.sent[0].body.id;

  const asked = await connect(core, "10.0.0.2");
  await core.message(asked, frame(LOBBY_JOIN, code));
  assertEqual(
    JSON.stringify(asked.sent[0].body),
    '{"sitekey":"sitekey","action":"join_room"}',
    "challenge",
  );
  assertEqual(asked.closed.code, 1000, "no joiner without a token");
  // Whatever Origin got it past the Worker, no token means no credentials
  assertEqual(asked.sent.length, 1, "no LOBBY_ICE");

  const joinWs = await connect(core, "10.0.0.2");
  await core.message(
    joinWs,
    frame(LOBBY_JOIN, { room: code, turnstile: "join" }),
  );
  assertEqual(joinWs.sent[0].type, LOBBY_ROOMS, "joined");
  assertEqual(joinWs.closed, null, "the joiner stays to signal");
  assertEqual(actions.join(), "host,join", "both tokens redeemed");
});

Deno.test("Cloudflare lobby: the usage alert goes to the webhook once a day per cause, across hibernation", async () => {
  const posts = [];
  let bytes = 0;
  let usageFails = false;
  const clock = { t: 0 };
  const fetch = (url, init) => {
    if (url.includes("example.test")) {
      posts.push(JSON.parse(init.body));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.endsWith("/graphql") && usageFails) {
      return Promise.resolve(new Response("no", { status: 500 }));
    }
    return withUsage(
      () =>
        Promise.resolve(Response.json({
          iceServers: [{ urls: ["turn:turn.example:3478"], username: "u" }],
        })),
      () => bytes,
    )(url, init);
  };
  const ctx = fakeCtx();
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "id",
    TURN_KEY_API_TOKEN: "token",
    TURN_CAP_GB: "10",
    ALERT_WEBHOOK_URL: "https://hooks.example.test/alert",
  };
  const make = () => new LobbyCore(ctx, env, { fetch, now: () => clock.t });
  const ask = async (core) => {
    clock.t += TURN_USAGE_TTL_MS;
    return (await core.iceServers("10.0.0.1", "host")).length;
  };

  let core = make();
  bytes = 4e9;
  assertEqual(await ask(core), 1, "under the alert level");
  assertEqual(posts.length, 0, "no alert");
  bytes = 5e9;
  await ask(core);
  assertEqual(posts.length, 1, "half the cap by default");
  assert(posts[0].text.includes("5.00 of 10 GB"), posts[0].text);
  assertEqual(posts[0].content, posts[0].text, "Discord's field too");
  await ask(core);
  core = make(); // hibernation
  await ask(core);
  assertEqual(posts.length, 1, "once a day, even after waking");

  bytes = 10e9;
  assertEqual(await ask(core), 0, "the cutoff");
  assert(posts[1].text.includes("stopped minting"), posts[1].text);
  usageFails = true;
  await ask(core);
  assert(posts[2].text.includes("can't be read"), posts[2].text);
  assertEqual(posts.length, 3, "one of each");

  usageFails = false;
  bytes = 5e9;
  clock.t += TURN_ALERT_REPEAT_MS;
  await ask(core);
  assertEqual(posts.length, 4, "again the next day");

  // An alert level of its own, and no webhook: the log line only
  const quiet = new LobbyCore(fakeCtx(), {
    ...env,
    TURN_ALERT_GB: "8",
    ALERT_WEBHOOK_URL: "http://plain.example.test/",
  }, { fetch, now: () => clock.t });
  await ask(quiet);
  assertEqual(posts.length, 4, "5 GB is under 8");
  bytes = 8e9;
  await ask(quiet);
  assertEqual(posts.length, 4, "an http URL isn't posted to");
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
