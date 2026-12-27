// Tests for the lobby Durable Object's logic (apps/lobby/worker/src/
// lobby_core.ts) with a fake ctx: one-request sockets, hosts and joiners
// that stay, waking from hibernation, the alarm, TURN credentials, the
// stored limits and the usage alert.

import {
  assert,
  assertEqual,
  assertInstanceOf,
} from "../../../tests/support/assert.ts";
import {
  FakeContext,
  FakeHibernatableSocket,
  mintedCount,
} from "../../../tests/support/fake_durable_object.ts";
import { required } from "../../../tests/support/required.ts";
import {
  ALARM_INTERVAL_MS,
  LobbyCore,
  type LobbyEnv,
  TURN_REFRESH_FRACTION,
  TURN_TTL_SECONDS,
} from "../worker/src/lobby_core.ts";
import {
  type LobbyFetch,
  TURN_ALERT_REPEAT_MS,
  TURN_ERROR_TEXT_MAX,
  TURN_USAGE_TTL_MS,
} from "../worker/src/turn_budget.ts";
import {
  type IceServer,
  LOBBY_TIMED_OUT,
  RTC_DEFAULT_ICE_SERVERS,
  RTC_LOBBY_LIMITS,
  type RtcRoomRecord,
  type RtcSessionRecord,
} from "../lobby_rtc.ts";
import {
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

/** The answer to a LOBBY_LIST that asks for `info` */
interface ListInfo {
  publicRooms: boolean;
  rooms: RtcRoomRecord[];
}

/** The text of the i-th frame sent to ws, which must be of the given type */
function sentText(ws: FakeHibernatableSocket, i: number, type: number): string {
  const { type: sent, text } = required(ws.sent[i], "frame " + i);
  assertEqual(sent, type, "the type of frame " + i + " (" + text + ")");
  return text;
}

/** The room a LOBBY_HOST, LOBBY_JOIN or LOBBY_RENEW was answered with */
function roomOf(ws: FakeHibernatableSocket): RtcRoomRecord {
  return JSON.parse(sentText(ws, 0, LOBBY_ROOMS));
}

/** The rooms a LOBBY_LIST was answered with */
function listOf(ws: FakeHibernatableSocket): RtcRoomRecord[] {
  const rooms = JSON.parse(sentText(ws, 0, LOBBY_ROOMS));
  assert(Array.isArray(rooms), "a list of rooms");
  return rooms;
}

/** The ICE servers in the i-th frame */
function iceOf(ws: FakeHibernatableSocket, i = 1): IceServer[] {
  return JSON.parse(sentText(ws, i, LOBBY_ICE));
}

/** Who a relayed signal in the i-th frame is from */
function relayedFrom(ws: FakeHibernatableSocket, i: number): string {
  const signal: { from: string } = JSON.parse(
    sentText(ws, i, LOBBY_SIGNAL_RELAY),
  );
  return signal.from;
}

/** The record _save() kept on the socket */
function savedRecord(ws: FakeHibernatableSocket): RtcSessionRecord {
  const saved: { record: RtcSessionRecord } = JSON.parse(
    required(ws.attachment, "an attachment"),
  );
  return saved.record;
}

/** A text body, which every request but Siteverify's has */
function textBody(init: RequestInit): string {
  if (typeof init.body !== "string") throw new Error("not a text body");
  return init.body;
}

/** What a request for TURN credentials asks for */
function mintBody(init: RequestInit): { ttl: number } {
  return JSON.parse(textBody(init));
}

/** What the alert webhook is sent */
function alertBody(init: RequestInit): { text: string; content: string } {
  return JSON.parse(textBody(init));
}

/** Siteverify's form fields */
function formBody(init: RequestInit): URLSearchParams {
  assertInstanceOf(init.body, URLSearchParams);
  return init.body;
}

function frame(type: number, value?: unknown): ArrayBuffer {
  const data = value === undefined ?
    new Uint8Array(0) :
    typeof value === "string" ?
    encoder.encode(value) :
    encoder.encode(JSON.stringify(value));
  return Lobby_EncodeFrame(type, data).buffer;
}

async function connect(
  core: LobbyCore,
  ip: string,
): Promise<FakeHibernatableSocket> {
  const ws = new FakeHibernatableSocket();
  await core.accept(ws, ip);
  return ws;
}

Deno.test("Cloudflare lobby: LIST and CREATE are one request per socket", async () => {
  const ctx = new FakeContext();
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
    sentText(old, 0, LOBBY_ROOMS),
    "[]",
    "an empty LIST gets no browser-hosted rooms",
  );
  assertEqual(old.closed?.code, 1000, "closed after the reply");

  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(listOf(lister).length, 1, "public room listed");
  assertEqual(listOf(lister)[0].hostName, "Pub", "its record");

  const asker = await connect(core, "10.0.0.2");
  await core.message(asker, frame(LOBBY_LIST, { rtc: true, info: true }));
  const info: ListInfo = JSON.parse(sentText(asker, 0, LOBBY_ROOMS));
  assertEqual(info.publicRooms, true, "the list is on");
  assertEqual(info.rooms.length, 1, "with its rooms");

  const joiner = await connect(core, "10.0.0.2");
  await core.message(joiner, frame(LOBBY_JOIN, "ABC123"));
  assertEqual(
    sentText(joiner, 0, LOBBY_ERROR),
    "Room not found. The game may have ended.",
    "a code with no room",
  );

  const garbage = await connect(core, "10.0.0.2");
  await core.message(garbage, "text");
  assertEqual(garbage.closed?.code, 1002, "text frames are malformed");

  assertEqual(hostWs.closed, null, "the host stays");
  assertEqual(core.lobby.sessions.size, 1, "only the host left");
});

Deno.test("Cloudflare lobby: host, join and relay survive hibernation", async () => {
  const ctx = new FakeContext();
  const clock = { t: 0 };
  const first = new LobbyCore(ctx, {}, { now: () => clock.t });

  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, { maxPlayers: 4 }));
  const room = roomOf(hostWs);
  assertEqual(
    sentText(hostWs, 1, LOBBY_ICE),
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
  const joinerId = relayedFrom(hostWs, 2); // the offer, relayed after waking
  await second.message(
    hostWs,
    frame(LOBBY_SIGNAL, {
      to: joinerId,
      kind: "answer",
      data: { type: "answer", sdp: "v=0" },
    }),
  );
  assertEqual(relayedFrom(joinWs, 2), room.id, "answer relayed from the room");

  // The host's socket closes: its room goes
  second.closed(hostWs, 1006);
  assertEqual(hostWs.closed?.code, 1000, "closed with a sendable code");
  assertEqual(second.lobby.hasRoom(room.id), false, "room gone");
});

Deno.test("Cloudflare lobby: after a deploy drops every socket, the host takes its room back from storage", async () => {
  const ctx = new FakeContext();
  const env = {};
  const first = new LobbyCore(ctx, env, { now: () => 0 });
  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, { resume: true }));
  const room = roomOf(hostWs);
  assertEqual(
    required(hostWs.attachment).includes(required(room.ticket)),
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
  assertEqual(roomOf(backWs).id, room.id, "the same code");
  assertEqual(backWs.closed, null, "hosting");
});

Deno.test("Cloudflare lobby: on waking, a socket that can't be restored is closed", async () => {
  const ctx = new FakeContext();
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
  const ctx = new FakeContext();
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
  assertEqual(silent.closed?.code, 1000, "silent host closed");
  assertEqual(live.closed, null, "live host kept");
  assertEqual(ctx.alarm, clock.t + ALARM_INTERVAL_MS, "next alarm");

  core.closed(live, 1000);
  ctx.alarm = null;
  await core.alarm();
  assertEqual(ctx.alarm, null, "no alarm with no sockets");
});

// The analytics secrets
const BUDGET_ENV = {
  TURN_ANALYTICS_ACCOUNT_ID: "account",
  TURN_ANALYTICS_API_TOKEN: "analytics",
};
/** Everything that TURN needs */
const TURN_ENV = {
  ...BUDGET_ENV,
  TURN_KEY_ID: "id",
  TURN_KEY_API_TOKEN: "token",
};

// A fetch that answers the usage query with `bytes` and passes everything else
// to `mint`
function withUsage(mint: LobbyFetch, bytes = () => 0): LobbyFetch {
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
  const requests: { url: string; init: RequestInit }[] = [];
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "key id",
    TURN_KEY_API_TOKEN: "token",
  };
  const fetch: LobbyFetch = (url, init) => {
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
  const core = new LobbyCore(new FakeContext(), env, {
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
  assertEqual(
    new Headers(requests[0].init.headers).get("authorization"),
    "Bearer token",
    "token",
  );
  assertEqual(mintBody(requests[0].init).ttl, TURN_TTL_SECONDS, "ttl");
  const servers = iceOf(hostWs);
  assertEqual(
    JSON.stringify(servers.map((s) => s.urls)),
    JSON.stringify([["stun:stun.cloudflare.com:3478"], [
      "turn:turn.cloudflare.com:3478?transport=udp",
    ]]),
    "port 53 dropped",
  );
  assertEqual(servers[1].credential, "c", "credential passed on");

  const down = new LobbyCore(new FakeContext(), env, {
    fetch: withUsage(() =>
      Promise.resolve(new Response("no", { status: 500 }))
    ),
    now: () => 0,
  });
  const ws = await connect(down, "10.0.0.1");
  await down.message(ws, frame(LOBBY_HOST, {}));
  assertEqual(
    sentText(ws, 1, LOBBY_ICE),
    JSON.stringify(RTC_DEFAULT_ICE_SERVERS),
    "STUN on failure",
  );
});

Deno.test("Cloudflare lobby: a host's TURN credentials are refreshed over its socket before they expire", async () => {
  const bodies: { ttl: number }[] = [];
  let n = 0;
  const fetch: LobbyFetch = (_url, init) => {
    bodies.push(mintBody(init));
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
  const ctx = new FakeContext();
  const core = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(bodies[0].ttl, 1200, "TURN_TTL_SECONDS overrides");
  assertEqual(iceOf(hostWs)[0].username, "u1", "first credentials");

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
  assertEqual(iceOf(hostWs, 2)[0].username, "u2", "fresh credentials");
  assertEqual(bodies.length, 2, "minted once more");

  // No TURN key: no refresh, and nothing minted
  const plain = new LobbyCore(new FakeContext(), {}, {
    fetch,
    now: () => clock.t,
  });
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
  const siteverify: Record<"url" | "secret" | "token" | "ip", string | null>[] =
    [];
  const fetch: LobbyFetch = (url, init) => {
    const body = formBody(init);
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
  const core = new LobbyCore(new FakeContext(), env, { fetch, now: () => 0 });

  const asked = await connect(core, "10.0.0.1");
  await core.message(asked, frame(LOBBY_HOST, {}));
  assertEqual(asked.sent[0].type, 0x86, "LOBBY_VERIFY");
  assertEqual(
    asked.sent[0].text,
    '{"sitekey":"sitekey","action":"create_room"}',
    "challenge",
  );
  assertEqual(
    asked.closed?.code,
    1000,
    "one request per socket until it hosts",
  );

  const refused = await connect(core, "10.0.0.1");
  await core.message(refused, frame(LOBBY_HOST, { turnstile: "bad" }));
  assertEqual(
    sentText(refused, 0, LOBBY_ERROR),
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
  const off = new LobbyCore(new FakeContext(), {}, { fetch, now: () => 0 });
  const plain = await connect(off, "10.0.0.1");
  await off.message(plain, frame(LOBBY_HOST, {}));
  assertEqual(plain.sent[0].type, LOBBY_ROOMS, "hosted without a token");
});

Deno.test("Cloudflare lobby: LIST and CREATE on a host's socket are refused", async () => {
  const core = new LobbyCore(new FakeContext(), {}, { now: () => 0 });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, { public: true }));
  await core.message(hostWs, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(
    sentText(hostWs, 2, LOBBY_ERROR),
    "Not available on this connection",
    "LIST refused",
  );
  // lobby_rtc_test.ts checks the rate limit behind handleLongLived
  assertEqual(hostWs.closed, null, "the host stays");
});

Deno.test("Cloudflare lobby: the alarm closes a silent host that another client's LIST dropped", async () => {
  const clock = { t: 0 };
  const core = new LobbyCore(new FakeContext(), {}, { now: () => clock.t });
  const silent = await connect(core, "10.0.0.1");
  await core.message(silent, frame(LOBBY_HOST, { public: true }));

  clock.t = RTC_LOBBY_LIMITS.heartbeatTimeoutMs + 1;
  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(listOf(lister).length, 0, "not listed");
  await core.alarm();
  assertEqual(silent.closed?.code, 1000, "its socket is closed");
  assertEqual(core.sockets.size, 0, "no socket kept");
});

Deno.test("Cloudflare lobby: a late first frame that nothing else dropped is served in full", async () => {
  const ctx = new FakeContext();
  const clock = { t: 0 };
  const core = new LobbyCore(ctx, {}, { now: () => clock.t });
  const late = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;

  const hostWs = await connect(core, "10.0.0.1");
  clock.t += late;
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(hostWs.sent[0]?.type, LOBBY_ROOMS, "hosted");
  assertEqual(hostWs.closed, null, "the host stays");
  assertEqual(savedRecord(hostWs).role, "host", "saved");
  const room = roomOf(hostWs);

  const joinWs = await connect(core, "10.0.0.2");
  clock.t += late;
  await core.message(joinWs, frame(LOBBY_JOIN, room.id));
  assertEqual(joinWs.sent[0]?.type, LOBBY_ROOMS, "joined");
  assertEqual(joinWs.closed, null, "the joiner stays");
  assertEqual(savedRecord(joinWs).role, "joiner", "saved");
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
  const core = new LobbyCore(new FakeContext(), {}, { now: () => clock.t });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  const room = roomOf(hostWs);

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
    assertEqual(ws.sent[0].text, LOBBY_TIMED_OUT, "timed out");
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
  const verdict = Promise.withResolvers<Response>();
  const fetch = () => verdict.promise;
  const clock = { t: 0 };
  const core = new LobbyCore(new FakeContext(), env, {
    fetch,
    now: () => clock.t,
  });

  const hostWs = await connect(core, "10.0.0.1");
  const pending = core.message(
    hostWs,
    frame(LOBBY_HOST, { turnstile: "good" }),
  );
  clock.t = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;
  const lister = await connect(core, "10.0.0.2");
  await core.message(lister, frame(LOBBY_LIST, { rtc: true }));
  verdict.resolve(
    new Response(JSON.stringify({
      success: true,
      action: "create_room",
      hostname: "anglezarke.games",
    })),
  );
  await pending;
  assertEqual(hostWs.sent.length, 1, "one reply");
  assertEqual(sentText(hostWs, 0, LOBBY_ERROR), LOBBY_TIMED_OUT, "timed out");
  assertEqual(hostWs.closed?.code, 1000, "closed");
  assertEqual(core.lobby.rooms.size, 0, "no room");
});

Deno.test("Cloudflare lobby: a LIST payload is capped", async () => {
  const core = new LobbyCore(new FakeContext(), {}, { now: () => 0 });
  const big = "x".repeat(RTC_LOBBY_LIMITS.maxRequestBytes + 1);
  const ws = await connect(core, "10.0.0.1");
  await core.message(ws, frame(LOBBY_LIST, big));
  assertEqual(sentText(ws, 0, LOBBY_ERROR), "Request too large", "refused");
  assertEqual(ws.closed?.code, 1000, "closed");
});

Deno.test("Cloudflare lobby: a public room with a refused name gets an error", async () => {
  const core = new LobbyCore(new FakeContext(), {});
  const ws = await connect(core, "10.0.0.1");
  await core.message(
    ws,
    frame(LOBBY_HOST, { public: true, hostName: "www.spam.example" }),
  );
  assertEqual(ws.sent[0].type, LOBBY_ERROR, "error");
  assertEqual(ws.closed?.code, 1000, "one request, then closed");
  assertEqual(core.lobby.rooms.size, 0, "no room");
});

Deno.test("Cloudflare lobby: with PUBLIC_ROOMS off, every room is private and the list says so", async () => {
  const ctx = new FakeContext();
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
  assertEqual(roomOf(host).public, false, "still gets a room, a private one");

  const list = async (request: { rtc: boolean; info?: boolean }) => {
    const ws = await connect(core, "10.0.0.3");
    await core.message(ws, frame(LOBBY_LIST, request));
    return sentText(ws, 0, LOBBY_ROOMS);
  };
  assertEqual(
    await list({ rtc: true }),
    "[]",
    "an older client still gets an array",
  );
  assertEqual(
    await list({ rtc: true, info: true }),
    JSON.stringify({ publicRooms: false, rooms: [] }),
    "a client that asks learns the list is off",
  );

  const joiner = await connect(core, "10.0.0.3");
  await core.message(joiner, frame(LOBBY_JOIN, roomOf(before).id));
  assertEqual(roomOf(joiner).public, false, "restored room: private");
});

Deno.test("Cloudflare lobby: BLOCKED_HOSTS refuses a new room and removes a live one", async () => {
  const ctx = new FakeContext();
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
  assertEqual(blocked.closed?.code, 1008, "blocked host closed");
  assertEqual(kept.closed, null, "other host stays");
  const list = await connect(core, "10.0.0.2");
  await core.message(list, frame(LOBBY_LIST, { rtc: true }));
  assertEqual(
    listOf(list).map((room) => room.hostName).join(),
    "Good",
    "listed",
  );

  const again = await connect(core, "10.0.0.9");
  await core.message(again, frame(LOBBY_HOST, {}));
  assertEqual(again.sent[0].type, LOBBY_ERROR, "refused");
  assertEqual(core.lobby.rooms.size, 1, "no new room");
});

Deno.test("Cloudflare lobby: an IP with too many idle sockets can't open another", async () => {
  const core = new LobbyCore(new FakeContext(), {});
  for (let i = 0; i < RTC_LOBBY_LIMITS.maxIdleSessionsPerIp; i++) {
    await connect(core, "10.0.0.1");
  }
  assertEqual(core.canAccept("10.0.0.1"), false, "refused");
  assertEqual(core.canAccept("10.0.0.2"), true, "another IP");
});

Deno.test("Cloudflare lobby: TURN credentials last an hour at most, and a joiner can renew them", async () => {
  assert(TURN_TTL_SECONDS <= 3600, "an hour or less");
  const bodies: { ttl: number }[] = [];
  const fetch: LobbyFetch = (_url, init) => {
    bodies.push(mintBody(init));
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
  const ctx = new FakeContext();
  const clock = { t: 0 };
  const core = new LobbyCore(ctx, env, {
    fetch: withUsage(fetch),
    now: () => clock.t,
  });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, {}));
  assertEqual(bodies[0].ttl, TURN_TTL_SECONDS, "the var can't lengthen it");
  const code = roomOf(hostWs).id;

  const joinWs = await connect(core, "10.0.0.2");
  await core.message(joinWs, frame(LOBBY_JOIN, code));
  const ticket = roomOf(joinWs).renew;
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
  assertEqual(roomOf(renewWs).iceTtl, TURN_TTL_SECONDS, "lifetime");
  assertEqual(iceOf(renewWs)[0].username, "u4", "fresh credentials");
  assertEqual(renewWs.closed?.code, 1000, "one request per socket");

  const bare = await connect(woken, "10.0.0.2");
  await woken.message(bare, frame(LOBBY_RENEW, code));
  assertEqual(
    sentText(bare, 0, LOBBY_ERROR),
    "Renewal refused. Rejoin the room.",
    "no ticket, no credentials",
  );
  assertEqual(bodies.length, 4, "host, join, host refresh and one renewal");
});

Deno.test("Cloudflare lobby: per-IP limits are kept in storage, so hibernation doesn't reset them", async () => {
  const ctx = new FakeContext();
  const make = () => new LobbyCore(ctx, {}, { now: () => 0 });
  const first = make();
  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, {}));
  const code = roomOf(hostWs).id;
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
  const refusal = sentText(guess, 0, LOBBY_ERROR);
  assert(
    refusal.startsWith("Too many attempts"),
    "the miss limit holds after waking: " + refusal,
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
  const actions: (string | null)[] = [];
  const fetch: LobbyFetch = (_url, init) => {
    const body = formBody(init);
    const token = body.get("response");
    actions.push(token);
    return Promise.resolve(Response.json({
      success: token === "host" || token === "join",
      action: token === "host" ? "create_room" : "join_room",
      hostname: "anglezarke.games",
    }));
  };
  const core = new LobbyCore(new FakeContext(), env, { fetch, now: () => 0 });
  const hostWs = await connect(core, "10.0.0.1");
  await core.message(hostWs, frame(LOBBY_HOST, { turnstile: "host" }));
  const code = roomOf(hostWs).id;

  const asked = await connect(core, "10.0.0.2");
  await core.message(asked, frame(LOBBY_JOIN, code));
  assertEqual(
    asked.sent[0].text,
    '{"sitekey":"sitekey","action":"join_room"}',
    "challenge",
  );
  assertEqual(asked.closed?.code, 1000, "no joiner without a token");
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
  const posts: { text: string; content: string }[] = [];
  let bytes = 0;
  let usageFails = false;
  const clock = { t: 0 };
  const fetch: LobbyFetch = (url, init) => {
    if (url.includes("example.test")) {
      posts.push(alertBody(init));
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
  const ctx = new FakeContext();
  const env = {
    ...BUDGET_ENV,
    TURN_KEY_ID: "id",
    TURN_KEY_API_TOKEN: "token",
    TURN_CAP_GB: "10",
    ALERT_WEBHOOK_URL: "https://hooks.example.test/alert",
  };
  const make = () => new LobbyCore(ctx, env, { fetch, now: () => clock.t });
  const ask = (core: LobbyCore) => {
    clock.t += TURN_USAGE_TTL_MS;
    return mintedCount(core, "10.0.0.1", "host");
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
  const quiet = new LobbyCore(new FakeContext(), {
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
  const servers = async (env: LobbyEnv, fetch: LobbyFetch) => {
    const core = new LobbyCore(new FakeContext(), env, {
      fetch,
      now: () => clock.t,
    });
    return { core, n: await mintedCount(core, "10.0.0.1", "host") };
  };
  const env = { ...keys, ...BUDGET_ENV, TURN_CAP_GB: "2" };
  const usage = withUsage(mint, () => bytes);

  const { core, n } = await servers(env, usage);
  assertEqual(n, 1, "under the cap");
  bytes = 2e9;
  assertEqual(
    await mintedCount(core, "10.0.0.1", "host"),
    1,
    "the answer is reused",
  );
  clock.t += TURN_USAGE_TTL_MS;
  assertEqual(
    await mintedCount(core, "10.0.0.1", "host"),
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

// What the Worker is given isn't always what it expects: a secret left empty,
// or an answer or stored value of the wrong type

Deno.test("Cloudflare lobby: a byte count that isn't one stops TURN", async () => {
  let minted = 0;
  const mint = () => {
    minted++;
    return Promise.resolve(Response.json({
      iceServers: [{ urls: ["turn:turn.example:3478"], username: "u" }],
    }));
  };
  // Each as JSON; most would pass as under the cap if they were compared with
  // it. 1e999 parses as Infinity.
  const counts = [
    '"0"',
    '""',
    "null",
    "true",
    "[]",
    "[1]",
    "{}",
    "-1",
    "1e999",
  ];
  for (const count of [...counts, null]) {
    const sum = count === null ? "{}" : `{"egressBytes":${count}}`;
    const answer =
      `{"data":{"viewer":{"accounts":[{"callsTurnUsageAdaptiveGroups":[{"sum":${sum}}]}]}}}`;
    const core = new LobbyCore(new FakeContext(), TURN_ENV, {
      fetch: (url, init) =>
        url.endsWith("/graphql") ?
          Promise.resolve(new Response(answer)) :
          withUsage(mint)(url, init),
      now: () => 0,
    });
    assertEqual(await mintedCount(core, "10.0.0.1", "host"), 0, sum);
  }
  assertEqual(minted, 0, "nothing minted");
});

Deno.test("Cloudflare lobby: an empty usage list is zero bytes, unless the answer has errors", async () => {
  // no errors field, null, and an empty list are an answer without errors
  const cases: [errors: unknown, minted: number][] = [
    [undefined, 1],
    [null, 1],
    [[], 1],
    [[{ message: "bad" }], 0],
    [{ message: "bad" }, 0],
    [{}, 0],
    ["bad", 0],
    ["", 0],
    [false, 0],
    [0, 0],
  ];
  for (const [errors, minted] of cases) {
    const core = new LobbyCore(new FakeContext(), TURN_ENV, {
      fetch: (url) =>
        Promise.resolve(Response.json(
          url.endsWith("/graphql") ?
            {
              data: {
                viewer: { accounts: [{ callsTurnUsageAdaptiveGroups: [] }] },
              },
              errors,
            } :
            {
              iceServers: [{ urls: ["turn:turn.example:3478"], username: "u" }],
            },
        )),
      now: () => 0,
    });
    assertEqual(
      await mintedCount(core, "10.0.0.1", "host"),
      minted,
      "errors: " + JSON.stringify(errors),
    );
  }
});

Deno.test("Cloudflare lobby: an empty TURN or analytics secret means STUN only, and asks for nothing", async () => {
  for (
    const name of [
      "TURN_KEY_ID",
      "TURN_KEY_API_TOKEN",
      "TURN_ANALYTICS_ACCOUNT_ID",
      "TURN_ANALYTICS_API_TOKEN",
    ]
  ) {
    const urls: string[] = [];
    const core = new LobbyCore(new FakeContext(), { ...TURN_ENV, [name]: "" }, {
      fetch: (url) => {
        urls.push(url);
        return Promise.resolve(Response.json({}));
      },
      now: () => 0,
    });
    assertEqual(await mintedCount(core, "10.0.0.1", "host"), 0, name);
    assertEqual(urls.join(), "", name + ": no request");
  }
});

Deno.test("Cloudflare lobby: a socket whose stored session id isn't a string is closed", async () => {
  const ctx = new FakeContext();
  const first = new LobbyCore(ctx, {}, { now: () => 0 });
  const hostWs = await connect(first, "10.0.0.1");
  await first.message(hostWs, frame(LOBBY_HOST, {}));
  const record = savedRecord(hostWs);

  for (const sid of [7, null, ["a"], undefined]) {
    const ws = new FakeHibernatableSocket();
    ws.serializeAttachment({ sid, record });
    const woken = new FakeContext();
    woken.acceptWebSocket(ws);
    const core = new LobbyCore(woken, {}, { now: () => 0 });
    assertEqual(ws.closed?.code, 1011, "closed: " + ws.attachment);
    assertEqual(core.lobby.sessions.size, 0, "no session: " + ws.attachment);
    assertEqual(core.lobby.rooms.size, 0, "no room: " + ws.attachment);
  }
});

/** The alerts posted when the usage check gets `answer`, for a given ctx */
async function alertsFor(ctx: FakeContext, answer: Response) {
  const posts: { text: string; content: string }[] = [];
  const core = new LobbyCore(ctx, {
    ...TURN_ENV,
    ALERT_WEBHOOK_URL: "https://hooks.example.test/alert",
  }, {
    fetch: (url, init) => {
      if (url.endsWith("/graphql")) return Promise.resolve(answer);
      posts.push(alertBody(init));
      return Promise.resolve(new Response(null, { status: 204 }));
    },
    now: () => 0,
  });
  assertEqual(await mintedCount(core, "10.0.0.1", "host"), 0, "TURN is off");
  return posts;
}

Deno.test("Cloudflare lobby: a stored alert whose expiry isn't a number doesn't hold back the next", async () => {
  for (const until of ["9999999999999", true, [1], null, undefined]) {
    const ctx = new FakeContext();
    ctx.storage.kv.put("alert:check", { until });
    const failed = () => new Response("no", { status: 500 });
    assertEqual((await alertsFor(ctx, failed())).length, 1, String(until));
    // it was replaced by one that does
    assertEqual((await alertsFor(ctx, failed())).length, 0, "once a day");
  }
});

Deno.test("Cloudflare lobby: a long error from the usage API is cut short in the alert", async () => {
  const errorOf = async (message: string) => {
    const [post] = await alertsFor(
      new FakeContext(),
      Response.json({ data: null, errors: [{ message }] }),
    );
    return post.content;
  };
  const longest = "x".repeat(TURN_ERROR_TEXT_MAX);
  assert((await errorOf(longest)).includes("(" + longest + ")"), "kept whole");
  const cut = await errorOf(longest + "y".repeat(10_000));
  assert(cut.includes("(" + longest + ")"), "cut at the limit: " + cut);
  assert(cut.length < 2000, "within Discord's limit: " + cut.length);
});
