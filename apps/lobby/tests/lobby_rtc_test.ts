// Tests for the browser-hosted room lobby (apps/lobby/lobby_rtc.ts): hosting,
// listing, joining, the signal relay and who may use it, limits, pruning,
// and restoring sessions after a Durable Object hibernates.

import {
  assert,
  assertEqual,
  assertInstanceOf,
  assertJson,
} from "../../../tests/support/assert.ts";
import { required } from "../../../tests/support/required.ts";
import {
  type IceServer,
  Lobby_FilterIceServers,
  Lobby_ParseRtcJoin,
  LOBBY_TIMED_OUT,
  Lobby_WantsRtcRooms,
  type LobbyFrame,
  RTC_DEFAULT_ICE_SERVERS,
  RTC_LOBBY_LIMITS,
  RTC_ROOM_CODE_PATTERN,
  RtcLobby,
  type RtcLobbyLimits,
  type RtcLobbyOptions,
  type RtcRole,
  type RtcRoom,
  type RtcRoomRecord,
  type RtcTurnstile,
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
  LOBBY_VERIFY,
  MAX_FRAME_PAYLOAD,
} from "../../../src/net/protocol/lobby.ts";
import {
  createCachedStore,
  createMemoryStore,
  createRateLimiter,
  createStoredRateLimiter,
  Lobby_IpKey,
  Lobby_ParseBlockedHosts,
  Lobby_RoomNameAllowed,
  Lobby_StoreSweep,
  type LobbyStore,
} from "../lobby_protocol.ts";
import type { TurnstileOutcome } from "../turnstile.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** makeLobby's options: RtcLobby's, with only the limits a test changes */
interface TestLobbyOptions extends Omit<RtcLobbyOptions, "limits"> {
  limits?: Partial<RtcLobbyLimits>;
}

/** A LOBBY_HOST's fields; `revision` is unknown as some tests send a bad one */
interface HostRequest {
  map?: string;
  maxPlayers?: number;
  players?: number;
  hostName?: string;
  options?: Record<string, number>;
  public?: boolean;
  base?: string;
  revision?: unknown;
  turnstile?: string;
  resume?: boolean;
}

/** A LOBBY_RENEW's fields */
interface RenewRequest {
  room: string;
  renew: string;
}

/** The kinds of signal the lobby relays */
type SignalKind = "offer" | "answer" | "candidate";

/** A session description's or an ICE candidate's fields */
interface SignalData {
  type?: "offer" | "answer";
  sdp?: string;
  candidate?: string;
  sdpMid?: string;
}

/** What the JSON of each lobby reply holds, by the reply's type byte */
interface LobbyReplies {
  [LOBBY_ROOMS]: RtcRoomRecord;
  [LOBBY_ICE]: IceServer[];
  [LOBBY_SIGNAL_RELAY]: { from: string; kind: SignalKind; data: SignalData };
  [LOBBY_VERIFY]: { sitekey: string; action: string };
}

function json(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

/** The JSON of `frame`, which must be a `type` reply */
function reply<T extends keyof LobbyReplies>(
  frame: LobbyFrame,
  type: T,
): LobbyReplies[T] {
  const text = decoder.decode(frame.data);
  assertEqual(frame.type, type, "reply type of " + text);
  return JSON.parse(text);
}

/** The text of `frame`, which must be a LOBBY_ERROR */
function errorText(frame: LobbyFrame): string {
  const text = decoder.decode(frame.data);
  assertEqual(frame.type, LOBBY_ERROR, "reply type of " + text);
  return text;
}

// A lobby with a hand-set clock and the given limits
function makeLobby(options: TestLobbyOptions = {}): RtcLobby {
  return new RtcLobby({
    ...options,
    limits: { ...RTC_LOBBY_LIMITS, ...options.limits },
  });
}

/** Sends a request the lobby answers itself: a null reply fails the test */
async function send(
  lobby: RtcLobby,
  sid: string,
  type: number,
  data: Uint8Array,
  now: number,
): Promise<LobbyFrame[]> {
  return required(await lobby.handle(sid, type, data, now), "a reply");
}

async function host(
  lobby: RtcLobby,
  sid: string,
  ip: string,
  config: HostRequest = {},
  now = 0,
): Promise<{ frames: LobbyFrame[]; room: RtcRoomRecord }> {
  lobby.open(sid, ip, now);
  const frames = await send(lobby, sid, LOBBY_HOST, json(config), now);
  return { frames, room: reply(frames[0], LOBBY_ROOMS) };
}

function join(
  lobby: RtcLobby,
  sid: string,
  ip: string,
  code: string,
  now = 0,
): Promise<LobbyFrame[]> {
  lobby.open(sid, ip, now);
  return send(lobby, sid, LOBBY_JOIN, encoder.encode(code), now);
}

// "hello" is a kind the lobby doesn't know
function signal(
  lobby: RtcLobby,
  sid: string,
  to: string,
  kind: SignalKind | "hello",
  data: SignalData,
  now = 0,
): Promise<LobbyFrame[]> {
  return send(lobby, sid, LOBBY_SIGNAL, json({ to, kind, data }), now);
}

/** The room in the record() of `sid`, a host */
function recordedRoom(lobby: RtcLobby, sid: string): RtcRoom {
  return required(required(lobby.record(sid), sid).room, "a host's room");
}

Deno.test("lobby frames: encode, decode, and reject short ones", () => {
  const frame = Lobby_EncodeFrame(0x81, encoder.encode("hi"));
  assertEqual(Array.from(frame).join(","), "129,2,0,104,105", "encoded");
  const decoded = required(Lobby_DecodeFrame(frame));
  assertEqual(decoded.type, 0x81, "type");
  assertEqual(decoder.decode(decoded.data), "hi", "payload");
  assertEqual(Lobby_DecodeFrame(new Uint8Array([1, 5, 0])), null, "short");
  assertEqual(Lobby_DecodeFrame(new Uint8Array([1])), null, "no header");
});

Deno.test("LOBBY_HOST registers a private room by default and replies with its record and ICE servers", async () => {
  const lobby = makeLobby();
  const { frames, room } = await host(lobby, "h1", "10.0.0.1", {
    map: "e1m1",
    maxPlayers: 99,
    hostName: " Ann\u0007 ",
    options: { coop: 1, skill: 9, bogus: 1 },
    base: "icaro",
    revision: 8,
  });
  assert(RTC_ROOM_CODE_PATTERN.test(room.id), "8-character code: " + room.id);
  assertEqual(room.transport, "rtc", "transport");
  assertEqual(room.map, "e1m1", "map");
  assertEqual(room.maxPlayers, 16, "maxPlayers clamped");
  assertEqual(room.players, 1, "the host");
  assertEqual(room.hostName, "Ann", "name sanitized");
  assertEqual(room.public, false, "private by default");
  assertEqual(room.base, "icaro", "the host's content");
  assertEqual(room.revision, 8, "the host's build");
  assertEqual(
    JSON.stringify(room.options),
    '{"coop":1,"skill":3}',
    "options sanitized",
  );
  assertEqual("ip" in room, false, "no IP in the record");
  assertEqual(frames[1].type, LOBBY_ICE, "ICE after the record");
  assertJson(
    reply(frames[1], LOBBY_ICE),
    RTC_DEFAULT_ICE_SERVERS,
    "STUN by default",
  );
  assert(lobby.isLongLived("h1"), "host socket stays open");
  assert(lobby.hasRoom(room.id), "room exists");

  // A joiner gets it; an older host sends none, and nonsense isn't kept
  const joined = await join(lobby, "j1", "10.0.0.9", room.id);
  assertEqual(reply(joined[0], LOBBY_ROOMS).revision, 8, "a joiner's record");
  const unusable: [sid: string, revision: unknown][] = [
    ["h3", undefined],
    ["h4", "8"],
    ["h5", 1.5],
  ];
  for (const [sid, revision] of unusable) {
    const other = await host(lobby, sid, "10.0.1." + sid.slice(1), {
      revision,
    });
    assertEqual("revision" in other.room, false, "revision " + revision);
  }

  // One room per socket
  const again = await send(lobby, "h1", LOBBY_HOST, json({}), 0);
  assertEqual(again[0].type, LOBBY_ERROR, "second HOST refused");

  // A bad map is refused before anything is registered
  lobby.open("h2", "10.0.0.2", 0);
  const bad = await send(lobby, "h2", LOBBY_HOST, json({ map: "../../x" }), 0);
  assertEqual(errorText(bad[0]), "Invalid map name", "bad map");
  assertEqual(lobby.isLongLived("h2"), false, "not a host");
});

Deno.test("LOBBY_LIST shows public browser-hosted rooms only to clients that ask", async () => {
  const lobby = makeLobby();
  const pub =
    (await host(lobby, "h1", "10.0.0.1", { public: true, hostName: "Pub" }))
      .room;
  await host(lobby, "h2", "10.0.0.2", { hostName: "Secret" });
  const rooms = lobby.listRooms(0);
  assertEqual(rooms.length, 1, "one listed");
  assertEqual(rooms[0].id, pub.id, "the public one");
  assertEqual(Lobby_WantsRtcRooms(new Uint8Array(0)), false, "empty LIST");
  assertEqual(Lobby_WantsRtcRooms(json({ rtc: true })), true, "{ rtc: true }");
  assertEqual(Lobby_WantsRtcRooms(encoder.encode("nope")), false, "garbage");
  lobby.open("x", "10.0.0.3", 0);
  assertEqual(
    await lobby.handle("x", LOBBY_LIST, new Uint8Array(0), 0),
    null,
    "LIST is the caller's",
  );
});

Deno.test("signals are relayed between a room's host and its joiners, and nowhere else", async () => {
  const lobby = makeLobby();
  const room = (await host(lobby, "h1", "10.0.0.1", { maxPlayers: 4 })).room;
  const other = (await host(lobby, "h2", "10.0.0.2", {})).room;

  // The joiner uses a lower-case code; replies come back under it
  const alias = room.id.toLowerCase();
  const joined = await join(lobby, "j1", "10.0.0.9", alias);
  assertEqual(joined[0].type, LOBBY_ROOMS, "join reply");
  assertEqual(reply(joined[0], LOBBY_ROOMS).id, room.id, "the room");
  assertEqual(joined[1].type, LOBBY_ICE, "ICE for the joiner");
  assert(lobby.isLongLived("j1"), "joiner socket stays open");

  const offer = await signal(lobby, "j1", alias, "offer", {
    type: "offer",
    sdp: "v=0",
  });
  assertEqual(offer.length, 1, "one frame");
  assertEqual(offer[0].to, "h1", "to the host");
  assertEqual(offer[0].type, LOBBY_SIGNAL_RELAY, "relay");
  const atHost = reply(offer[0], LOBBY_SIGNAL_RELAY);
  assert(/^p[A-Z2-9]{12}$/.test(atHost.from), "peer id: " + atHost.from);
  assertEqual(atHost.kind, "offer", "kind");
  assertEqual(atHost.data.sdp, "v=0", "data passed through");

  const answer = await signal(lobby, "h1", atHost.from, "answer", {
    type: "answer",
    sdp: "v=0",
  });
  assertEqual(answer[0].to, "j1", "to the joiner");
  assertEqual(
    reply(answer[0], LOBBY_SIGNAL_RELAY).from,
    alias,
    "from the code the joiner used",
  );

  // Not relayed: another room, a peer of another room, an unknown kind,
  // a socket that hasn't joined
  assertEqual(
    (await signal(lobby, "j1", other.id, "offer", {})).length,
    0,
    "joiner to another room",
  );
  assertEqual(
    (await signal(lobby, "h2", atHost.from, "answer", {})).length,
    0,
    "host to another room's peer",
  );
  assertEqual(
    (await signal(lobby, "h1", "pAAAAAAAAAAAA", "answer", {})).length,
    0,
    "unknown peer",
  );
  assertEqual(
    (await signal(lobby, "j1", alias, "hello", {})).length,
    0,
    "unknown kind",
  );
  lobby.open("nobody", "10.0.0.7", 0);
  const stray = await signal(lobby, "nobody", room.id, "offer", {});
  assertEqual(stray[0].type, LOBBY_ERROR, "must join first");

  // The host leaves: the joiner is told when it next signals
  lobby.close("h1");
  assertEqual(lobby.hasRoom(room.id), false, "room gone with its host");
  const late = await signal(lobby, "j1", alias, "candidate", {
    candidate: "x",
    sdpMid: "0",
  });
  assertEqual(
    errorText(late[0]),
    "Room not found. The game may have ended.",
    "room gone",
  );
});

Deno.test("LOBBY_JOIN: unknown and full rooms, other codes, and guessing", async () => {
  const lobby = makeLobby();
  const room = (await host(lobby, "h1", "10.0.0.1", { maxPlayers: 2 })).room;

  lobby.open("d1", "10.0.0.5", 0);
  assertEqual(
    await lobby.handle("d1", LOBBY_JOIN, encoder.encode("ABC123"), 0),
    null,
    "a code of no browser room is the caller's",
  );
  const missing = await join(lobby, "m1", "10.0.0.5", "ZZZZZZZZ");
  assertEqual(
    errorText(missing[0]),
    "Room not found. The game may have ended.",
    "unknown code",
  );
  assertEqual(lobby.isLongLived("m1"), false, "not kept open");

  await lobby.handle("h1", LOBBY_HEARTBEAT, json({ players: 2 }), 0);
  const full = await join(lobby, "f1", "10.0.0.5", room.id);
  assertEqual(errorText(full[0]), "Room is full (2/2 players)", "full");

  // Guessing private codes: misses are rate limited per IP
  const small = makeLobby({ limits: { joinMissesPerIpPerWindow: 3 } });
  const guessed = (await host(small, "h", "10.0.0.1")).room;
  for (let i = 0; i < 3; i++) {
    await join(small, "g" + i, "10.0.0.6", "ZZZZZZZ" + (i + 2));
  }
  const blocked = await join(small, "g9", "10.0.0.6", guessed.id);
  assertEqual(
    errorText(blocked[0]),
    "Too many attempts. Wait a minute and try again.",
    "blocked even for a real code",
  );
  const later = await join(
    small,
    "g10",
    "10.0.0.6",
    guessed.id,
    RTC_LOBBY_LIMITS.joinMissWindowMs,
  );
  assertEqual(later[0].type, LOBBY_ROOMS, "allowed after the window");
  const elsewhere = await join(small, "g11", "10.0.0.7", guessed.id);
  assertEqual(elsewhere[0].type, LOBBY_ROOMS, "other IPs unaffected");
});

Deno.test("hosting limits: rooms per IP, creations per window, and the room cap", async () => {
  const lobby = makeLobby({
    limits: { maxHostsPerIp: 2, hostsPerIpPerWindow: 3, maxRooms: 3 },
  });
  await host(lobby, "a", "10.0.0.1");
  await host(lobby, "b", "10.0.0.1");
  lobby.open("c", "10.0.0.1", 0);
  assertEqual(
    errorText((await send(lobby, "c", LOBBY_HOST, json({}), 0))[0]),
    "You already host 2 rooms. Close one first.",
    "per IP",
  );

  lobby.close("a");
  await host(lobby, "d", "10.0.0.1");
  lobby.close("d");
  lobby.open("e", "10.0.0.1", 0);
  assertEqual(
    errorText((await send(lobby, "e", LOBBY_HOST, json({}), 0))[0]),
    "Too many rooms created. Wait a minute and try again.",
    "per window",
  );

  await host(lobby, "f", "10.0.0.2");
  await host(lobby, "g", "10.0.0.3");
  lobby.open("h", "10.0.0.4", 0);
  assertEqual(
    errorText((await send(lobby, "h", LOBBY_HOST, json({}), 0))[0]),
    "Room limit reached (3 rooms). Try again later.",
    "room cap",
  );

  // Sockets per IP
  const few = makeLobby({ limits: { maxSessionsPerIp: 2 } });
  few.open("s1", "10.0.0.1", 0);
  few.open("s2", "10.0.0.1", 0);
  assertEqual(few.canOpen("10.0.0.1"), false, "per-IP socket cap");
  assertEqual(few.canOpen("10.0.0.2"), true, "another IP");
});

Deno.test("requests over their size cap are refused; signals may be larger", async () => {
  const lobby = makeLobby();
  const room = (await host(lobby, "h1", "10.0.0.1")).room;
  await join(lobby, "j1", "10.0.0.2", room.id);
  const sdp = "a".repeat(8000); // a large offer: past maxRequestBytes, under maxSignalBytes
  const relayed = await signal(lobby, "j1", room.id, "offer", {
    type: "offer",
    sdp,
  });
  assertEqual(relayed[0].type, LOBBY_SIGNAL_RELAY, "large offer relayed");
  const huge = await signal(lobby, "j1", room.id, "offer", {
    type: "offer",
    sdp: "a".repeat(RTC_LOBBY_LIMITS.maxSignalBytes),
  });
  assertEqual(errorText(huge[0]), "Request too large", "over the signal cap");
  lobby.open("h2", "10.0.0.3", 0);
  const bigHost = await send(
    lobby,
    "h2",
    LOBBY_HOST,
    json({ hostName: "x".repeat(5000) }),
    0,
  );
  assertEqual(
    errorText(bigHost[0]),
    "Request too large",
    "over the request cap",
  );
});

Deno.test("prune drops silent hosts, joiners past their time and idle sockets; heartbeats keep a host", async () => {
  const lobby = makeLobby();
  const { heartbeatTimeoutMs, joinerLifetimeMs, requestTimeoutMs } =
    RTC_LOBBY_LIMITS;
  const kept = (await host(lobby, "kept", "10.0.0.1", { maxPlayers: 4 })).room;
  const silent = (await host(lobby, "silent", "10.0.0.2")).room;
  await join(lobby, "j1", "10.0.0.3", kept.id);
  lobby.open("idle", "10.0.0.4", 0);

  assertEqual(lobby.prune(requestTimeoutMs).length, 0, "nothing yet");
  assertEqual(lobby.prune(requestTimeoutMs + 1).join(), "idle", "idle socket");

  await lobby.handle(
    "kept",
    LOBBY_HEARTBEAT,
    json({ players: 3 }),
    heartbeatTimeoutMs - 1000,
  );
  assertEqual(lobby.listRooms(0).length, 0, "private rooms unlisted");
  assertEqual(
    recordedRoom(lobby, "kept").players,
    3,
    "player count from the heartbeat",
  );

  const gone = lobby.prune(Math.max(heartbeatTimeoutMs, joinerLifetimeMs) + 1);
  assertEqual(
    gone.sort().join(),
    ["j1", "silent"].sort().join(),
    "silent host and old joiner",
  );
  assertEqual(lobby.hasRoom(silent.id), false, "silent room gone");
  assertEqual(lobby.hasRoom(kept.id), true, "kept room stays");

  await lobby.handle("kept", LOBBY_HEARTBEAT, json({ players: 99 }), 0);
  assertEqual(
    recordedRoom(lobby, "kept").players,
    4,
    "players clamped to maxPlayers",
  );
});

Deno.test("restore rebuilds hosts and joiners from their records", async () => {
  const before = makeLobby();
  const room = (await host(before, "h1", "10.0.0.1", { public: true })).room;
  await join(before, "j1", "10.0.0.2", room.id.toLowerCase());
  before.open("idle", "10.0.0.3", 0);
  const offer = await signal(before, "j1", room.id.toLowerCase(), "offer", {
    type: "offer",
    sdp: "v=0",
  });
  const peerId = reply(offer[0], LOBBY_SIGNAL_RELAY).from;

  // Records survive a JSON round trip (a Durable Object attachment)
  const records = ["h1", "j1", "idle"].map((
    sid,
  ): [sid: string, record: unknown] => [
    sid,
    JSON.parse(JSON.stringify(before.record(sid))),
  ]);
  const after = makeLobby();
  for (const [sid, record] of records) after.restore(sid, record);

  assertEqual(after.listRooms(0).length, 1, "room listed again");
  assert(after.isLongLived("h1") && after.isLongLived("j1"), "host and joiner");
  assertEqual(after.isLongLived("idle"), false, "idle socket");
  const answer = await signal(after, "h1", peerId, "answer", {
    type: "answer",
    sdp: "v=0",
  });
  assertEqual(answer[0].to, "j1", "relayed after restore");
  assertEqual(
    reply(answer[0], LOBBY_SIGNAL_RELAY).from,
    room.id.toLowerCase(),
    "alias kept",
  );

  after.restore("bad", { ip: 5 });
  after.restore("bad2", null);
  assertEqual(
    after.sessions.has("bad") || after.sessions.has("bad2"),
    false,
    "malformed records ignored",
  );
});

Deno.test("ICE servers: the caller's list, without port 53 TURN URLs; STUN when it fails", async () => {
  const filtered = Lobby_FilterIceServers([
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:53?transport=udp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "u",
      credential: "c",
      extra: 1,
    },
    { urls: "turn:turn.cloudflare.com:53" },
    null,
  ]);
  assertJson(filtered, [
    { urls: ["stun:stun.cloudflare.com:3478"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "u",
      credential: "c",
    },
  ], "filtered");

  const asked: string[] = [];
  const lobby = makeLobby({
    iceServers: (ip, role) => {
      asked.push(ip + " " + role);
      return [{ urls: "turn:t:3478", username: "u", credential: "c" }];
    },
  });
  const { frames, room } = await host(lobby, "h1", "10.0.0.1");
  assertEqual(
    reply(frames[1], LOBBY_ICE)[0].credential,
    "c",
    "host gets the credentials",
  );
  await join(lobby, "j1", "10.0.0.2", room.id);
  assertEqual(
    asked.join("|"),
    "10.0.0.1 host|10.0.0.2 joiner",
    "asked once per host and joiner",
  );

  // Nothing minted for a failed join or a bare socket
  await join(lobby, "m1", "10.0.0.3", "ZZZZZZZZ");
  assertEqual(asked.length, 2, "not for a failed join");

  const failing = makeLobby({
    iceServers: () => Promise.reject(new Error("down")),
  });
  const fallback = (await host(failing, "h1", "10.0.0.1")).frames[1];
  assertJson(
    reply(fallback, LOBBY_ICE),
    RTC_DEFAULT_ICE_SERVERS,
    "STUN on failure",
  );
});

Deno.test("signals and heartbeats are rate limited per socket", async () => {
  const lobby = makeLobby({ limits: { messagesPerSessionPerWindow: 3 } });
  const room = (await host(lobby, "h1", "10.0.0.1")).room;
  await join(lobby, "j1", "10.0.0.2", room.id);
  let relayed = 0;
  for (let i = 0; i < 5; i++) {
    relayed += (await signal(lobby, "j1", room.id, "candidate", {
      candidate: "c",
      sdpMid: "0",
    })).length;
  }
  assertEqual(relayed, 3, "three relayed, the rest dropped");
  const next = await signal(lobby, "j1", room.id, "candidate", {
    candidate: "c",
    sdpMid: "0",
  }, RTC_LOBBY_LIMITS.messageWindowMs);
  assertEqual(next.length, 1, "relayed again after the window");

  // The host's heartbeats share its socket's budget
  const beat = (players: number, now = 0) =>
    send(lobby, "h1", LOBBY_HEARTBEAT, json({ players }), now);
  for (let i = 0; i < 3; i++) await beat(1);
  await beat(2);
  assertEqual(recordedRoom(lobby, "h1").players, 1, "fourth heartbeat dropped");
  await beat(2, RTC_LOBBY_LIMITS.messageWindowMs);
  assertEqual(
    recordedRoom(lobby, "h1").players,
    2,
    "heartbeat applied after the window",
  );
});

Deno.test("LOBBY_JOIN: joiners still signalling count toward a full room, and joins are rate limited per IP", async () => {
  const lobby = makeLobby();
  const room = (await host(lobby, "h1", "10.0.0.1", { maxPlayers: 3 })).room;
  assertEqual(
    (await join(lobby, "j1", "10.0.0.2", room.id))[0].type,
    LOBBY_ROOMS,
    "first joiner",
  );
  assertEqual(
    (await join(lobby, "j2", "10.0.0.3", room.id))[0].type,
    LOBBY_ROOMS,
    "second joiner",
  );
  const full = await join(lobby, "j3", "10.0.0.4", room.id);
  assertEqual(
    errorText(full[0]),
    "Room is full (1/3 players)",
    "host plus two pending joiners fill it",
  );
  lobby.close("j1");
  assertEqual(
    (await join(lobby, "j4", "10.0.0.4", room.id))[0].type,
    LOBBY_ROOMS,
    "a slot again once a joiner goes",
  );

  // Each successful JOIN may mint TURN credentials, so they are limited too
  const minted: RtcRole[] = [];
  const small = makeLobby({
    limits: { joinsPerIpPerWindow: 2 },
    iceServers: (_ip, role) => {
      minted.push(role);
      return RTC_DEFAULT_ICE_SERVERS;
    },
  });
  const code = (await host(small, "h", "10.0.0.1")).room.id;
  for (let i = 0; i < 2; i++) {
    assertEqual(
      (await join(small, "k" + i, "10.0.0.9", code))[0].type,
      LOBBY_ROOMS,
      "join " + i,
    );
    small.close("k" + i);
  }
  const blocked = await join(small, "k9", "10.0.0.9", code);
  assertEqual(
    errorText(blocked[0]),
    "Too many joins. Wait a minute and try again.",
    "third join in the window",
  );
  assertEqual(
    minted.join(","),
    "host,joiner,joiner",
    "no credentials for the refused join",
  );
  const later = await join(
    small,
    "k10",
    "10.0.0.9",
    code,
    RTC_LOBBY_LIMITS.joinWindowMs,
  );
  assertEqual(later[0].type, LOBBY_ROOMS, "allowed after the window");
});

Deno.test("every frame on a host's socket is rate limited, and LOBBY_LIST is capped", async () => {
  const lobby = makeLobby({
    limits: { messagesPerSessionPerWindow: 2, maxListedRooms: 2 },
  });
  await host(lobby, "h1", "10.0.0.1", { public: true });
  assertEqual(
    await lobby.handle("h1", LOBBY_LIST, new Uint8Array(0), 0),
    null,
    "LIST is the caller's",
  );
  assertEqual(
    await lobby.handle("h1", 0x7f, new Uint8Array(0), 0),
    null,
    "unknown type is the caller's",
  );
  assertEqual(
    (await send(lobby, "h1", LOBBY_LIST, new Uint8Array(0), 0)).length,
    0,
    "over the limit: no reply",
  );

  await host(lobby, "h2", "10.0.0.2", { public: true });
  await host(lobby, "h3", "10.0.0.3", { public: true });
  assertEqual(lobby.listRooms(0).length, 2, "at most maxListedRooms");
});

// A turnstile hook that records its calls and answers from verdict( token )
function fakeTurnstile(verdict: (token: unknown) => TurnstileOutcome) {
  const calls: { token: unknown; ip: string; action: string }[] = [];
  const turnstile: RtcTurnstile = (token, ip, action) => {
    calls.push({ token, ip, action });
    return Promise.resolve(verdict(token));
  };
  return { turnstile, calls };
}

// A turnstile hook that passes a token only once release() is called, which
// fails the test if no token is waiting
function heldTurnstile() {
  const waiting: ((outcome: TurnstileOutcome) => void)[] = [];
  return {
    turnstile: () =>
      new Promise<TurnstileOutcome>((resolve) => {
        waiting.push(resolve);
      }),
    release: () => required(waiting.shift(), "a token to pass")(null),
  };
}

const CHALLENGE = { sitekey: "sitekey", action: "create_room" };

function turnstileVerdict(token: unknown): TurnstileOutcome {
  if (token === undefined) return { challenge: CHALLENGE };
  return token === "good" ? null : { error: "Verification failed. Try again." };
}

Deno.test("LOBBY_HOST with Turnstile: no token gets LOBBY_VERIFY, a good token hosts, a bad one is refused", async () => {
  const { turnstile, calls } = fakeTurnstile(turnstileVerdict);
  const lobby = makeLobby({ turnstile });

  lobby.open("h1", "10.0.0.1", 0);
  const asked = await send(lobby, "h1", LOBBY_HOST, json({ map: "e1m1" }), 0);
  assertEqual(asked.length, 1, "one frame");
  assertEqual(asked[0].type, LOBBY_VERIFY, "LOBBY_VERIFY");
  assertJson(reply(asked[0], LOBBY_VERIFY), CHALLENGE, "challenge");
  assertEqual(lobby.rooms.size, 0, "no room yet");
  assertEqual(required(lobby.sessions.get("h1")).role, null, "still no role");

  lobby.open("h2", "10.0.0.1", 0);
  const refused = await send(
    lobby,
    "h2",
    LOBBY_HOST,
    json({ turnstile: "bad" }),
    0,
  );
  assertEqual(refused[0].type, LOBBY_ERROR, "refused");
  assertEqual(
    errorText(refused[0]),
    "Verification failed. Try again.",
    "refusal text",
  );
  assertEqual(lobby.rooms.size, 0, "no room");

  const { room } = await host(lobby, "h3", "10.0.0.1", {
    map: "e1m1",
    turnstile: "good",
  });
  assert(RTC_ROOM_CODE_PATTERN.test(room.id), "hosted");
  assertEqual("turnstile" in room, false, "token not in the room record");
  assertEqual(
    calls.map((c) => c.token ?? "-").join(","),
    "-,bad,good",
    "tokens checked",
  );
  assertEqual(calls[2].ip, "10.0.0.1", "client IP");
  assertEqual(calls[2].action, "create_room", "action");
});

Deno.test("LOBBY_HOST with Turnstile: each token spends host budget once, and a token-less request spends none", async () => {
  const { turnstile, calls } = fakeTurnstile(turnstileVerdict);
  const lobby = makeLobby({
    turnstile,
    limits: { hostsPerIpPerWindow: 2, maxHostsPerIp: 5 },
  });

  for (let i = 0; i < 5; i++) {
    lobby.open("ask" + i, "10.0.0.2", 0);
    assertEqual(
      (await send(lobby, "ask" + i, LOBBY_HOST, json({}), 0))[0].type,
      LOBBY_VERIFY,
      "challenge " + i,
    );
  }

  lobby.open("bad", "10.0.0.2", 0);
  await lobby.handle("bad", LOBBY_HOST, json({ turnstile: "bad" }), 0);
  await host(lobby, "good", "10.0.0.2", { turnstile: "good" });

  // One bad and one good token spent the budget of 2: the next is
  // refused before Siteverify
  lobby.open("over", "10.0.0.2", 0);
  const over = await send(
    lobby,
    "over",
    LOBBY_HOST,
    json({ turnstile: "good" }),
    0,
  );
  assertEqual(
    errorText(over[0]),
    "Too many rooms created. Wait a minute and try again.",
    "rate limited",
  );
  assertEqual(calls.length, 7, "no Siteverify call over the limit");
});

Deno.test("LOBBY_HOST with Turnstile: a socket that closes while Siteverify answers gets no room", async () => {
  const { turnstile, release } = heldTurnstile();
  const lobby = makeLobby({ turnstile });

  lobby.open("h1", "10.0.0.3", 0);
  const pending = send(lobby, "h1", LOBBY_HOST, json({ turnstile: "good" }), 0);
  lobby.close("h1");
  release();
  assertEqual((await pending).length, 0, "no frames");
  assertEqual(lobby.rooms.size, 0, "no room");
});

Deno.test("LOBBY_HOST with Turnstile: a session another request drops while Siteverify answers gets an error and no room", async () => {
  const { turnstile, release } = heldTurnstile();
  const lobby = makeLobby({ turnstile });
  const late = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;

  lobby.open("h1", "10.0.0.3", 0);
  const pending = send(lobby, "h1", LOBBY_HOST, json({ turnstile: "good" }), 0);
  lobby.listRooms(late);
  release();
  const frames = await pending;
  assertEqual(frames.length, 1, "one frame");
  assertEqual(frames[0].to, "h1", "to the dropped session");
  assertEqual(errorText(frames[0]), LOBBY_TIMED_OUT, "told it timed out");
  assert(
    LOBBY_TIMED_OUT.startsWith("Room not found") === false,
    "a client doesn't read it as the room having ended",
  );
  assertEqual(lobby.rooms.size, 0, "no room");
  assertEqual(lobby.prune(late).join(), "h1", "its socket is still reported");
});

Deno.test("a request never drops its own session; prune() returns the ones requests dropped", async () => {
  const lobby = makeLobby();
  const { heartbeatTimeoutMs, requestTimeoutMs } = RTC_LOBBY_LIMITS;
  const silent = (await host(lobby, "silent", "10.0.0.1")).room;

  const later = heartbeatTimeoutMs + 1;
  lobby.open("lister", "10.0.0.2", later - requestTimeoutMs - 1);
  lobby.listRooms(later, "lister");
  assert(lobby.sessions.has("lister"), "the LIST keeps its own session");
  assertEqual(lobby.hasRoom(silent.id), false, "the silent room is gone");
  lobby.close("lister"); // the caller, once it has replied
  assertEqual(lobby.prune(later).join(), "silent", "its socket to close");
  assertEqual(lobby.prune(later).length, 0, "reported once");

  // A first frame after requestTimeoutMs, with nobody else's prune first
  lobby.open("h2", "10.0.0.3", later);
  const lateAt = later + requestTimeoutMs + 1;
  const hosted = await send(lobby, "h2", LOBBY_HOST, json({}), lateAt);
  assertEqual(hosted[0].type, LOBBY_ROOMS, "a late HOST still hosts");
  assert(lobby.isLongLived("h2"), "its session stays");
  const room = reply(hosted[0], LOBBY_ROOMS);

  lobby.open("j1", "10.0.0.4", lateAt);
  const joined = await send(
    lobby,
    "j1",
    LOBBY_JOIN,
    encoder.encode(room.id),
    lateAt + requestTimeoutMs + 1,
  );
  assertEqual(joined[0].type, LOBBY_ROOMS, "a late JOIN still joins");
  assert(lobby.isLongLived("j1"), "its session stays");
  assertEqual(lobby.peers.size, 1, "one peer, with a session");
});

Deno.test("a late LOBBY_HOST leaves no room behind its socket, without a Turnstile hook", async () => {
  const lobby = makeLobby();
  const late = RTC_LOBBY_LIMITS.requestTimeoutMs + 1;
  lobby.open("h1", "10.0.0.1", 0);
  await lobby.handle("h1", LOBBY_HOST, json({}), late);
  lobby.close("h1");
  assertEqual(lobby.rooms.size, 0, "no room outlives the session");
});

Deno.test("handleLongLived refuses what only a new socket may ask", async () => {
  const lobby = makeLobby();
  await host(lobby, "h1", "10.0.0.1");

  for (const type of [LOBBY_LIST, 0x7f]) {
    const frames = await lobby.handleLongLived("h1", type, json({}), 0);
    assertEqual(frames[0].to, "h1", "to the asking socket");
    assertEqual(
      errorText(frames[0]),
      "Not available on this connection",
      "refused",
    );
  }
  assertEqual(
    (await lobby.handleLongLived("h1", LOBBY_HEARTBEAT, json({}), 0)).length,
    0,
    "handle()'s replies pass through",
  );
});

Deno.test("a host's heartbeat brings fresh ICE servers before its credentials expire", async () => {
  const refresh = 45 * 60 * 1000;
  let n = 0;
  let failing = false;
  const asked: string[] = [];
  const lobby = makeLobby({
    iceRefreshMs: refresh,
    iceServers: (ip, role) => {
      asked.push(ip + " " + role);
      if (failing) return Promise.reject(new Error("down"));
      n++;
      return [{ urls: "turn:t:3478", username: "u" + n, credential: "c" }];
    },
  });
  const { room } = await host(lobby, "h1", "10.0.0.1");
  const beat = (now: number) =>
    send(lobby, "h1", LOBBY_HEARTBEAT, json({ players: 1 }), now);

  assertEqual((await beat(refresh - 1)).length, 0, "too early");
  const fresh = await beat(refresh);
  assertEqual(fresh.length, 1, "one frame");
  assertEqual(fresh[0].type, LOBBY_ICE, "LOBBY_ICE");
  assertEqual(fresh[0].to, "h1", "to the host");
  assertEqual(reply(fresh[0], LOBBY_ICE)[0].username, "u2", "newly minted");
  assertEqual(asked.at(-1), "10.0.0.1 host", "minted for the host's IP");
  assertEqual((await beat(refresh + 30000)).length, 0, "not again at once");

  // A failed mint sends nothing (the old credentials still work) and
  // tries again a minute later, not on every heartbeat
  failing = true;
  const due = 2 * refresh;
  assertEqual((await beat(due)).length, 0, "nothing on failure");
  const tries = asked.length;
  assertEqual((await beat(due + 30000)).length, 0, "waits");
  assertEqual(asked.length, tries, "no mint while waiting");
  failing = false;
  const retried = await beat(due + 60000);
  assertEqual(retried[0].type, LOBBY_ICE, "retried after a minute");

  // A joiner's or another socket's frames never mint
  // (soon after the host's last heartbeat, so the join's prune keeps it)
  assertEqual(
    (await join(lobby, "j1", "10.0.0.2", room.id, due + 61000))[0].type,
    LOBBY_ROOMS,
    "joined",
  );
  const before = asked.length;
  await lobby.handle("j1", LOBBY_HEARTBEAT, json({}), due + 61000);
  assertEqual(asked.length, before, "joiner heartbeat ignored");

  // The refresh time survives a Durable Object's hibernation
  const record = JSON.parse(JSON.stringify(lobby.record("h1")));
  const after = makeLobby({
    iceRefreshMs: refresh,
    iceServers: () => [{ urls: "turn:t:3478", username: "r" }],
  });
  after.restore("h1", record);
  assertEqual(
    (await send(
      after,
      "h1",
      LOBBY_HEARTBEAT,
      json({}),
      due + 60000 + refresh - 1,
    )).length,
    0,
    "restored: not yet",
  );
  const renewed = await send(
    after,
    "h1",
    LOBBY_HEARTBEAT,
    json({}),
    due + 60000 + refresh,
  );
  assertEqual(renewed[0].type, LOBBY_ICE, "restored: due");

  // Without iceRefreshMs (the local lobby, STUN only) heartbeats never mint
  const plain = makeLobby({
    iceServers: () => {
      asked.push("plain");
      return RTC_DEFAULT_ICE_SERVERS;
    },
  });
  await host(plain, "h1", "10.0.0.1");
  await plain.handle("h1", LOBBY_HEARTBEAT, json({}), 100 * refresh);
  assertEqual(asked.filter((a) => a === "plain").length, 1, "only at host");
});

Deno.test("room names with links or blocked words can't be listed", () => {
  for (
    const name of [
      "http://x",
      "www.example",
      "free.example.com",
      "discord.gg/abc",
      "FUCK",
      "sh\u00edt happens",
      "\uff46\uff55\uff43\uff4b",
      "fu\u200bck",
      "two_sluts",
    ]
  ) {
    assertEqual(Lobby_RoomNameAllowed(name), false, name);
  }
  for (
    const name of [
      "Player",
      "Scunthorpe",
      "Dr. Strange",
      "v1.5 fans",
      "mr.commando",
      "Shitake",
      "[DM] e1m1!",
    ]
  ) {
    assertEqual(Lobby_RoomNameAllowed(name), true, name);
  }
});

Deno.test("a public LOBBY_HOST with a refused name gets an error before Turnstile; a private one is hosted", async () => {
  let checks = 0;
  const lobby = makeLobby({
    turnstile: () => {
      checks++;
      return null;
    },
  });
  lobby.open("h1", "10.0.0.1", 0);
  const refused = await send(
    lobby,
    "h1",
    LOBBY_HOST,
    json({ hostName: "www.spam.example", public: true }),
    0,
  );
  assertEqual(refused.length, 1, "one frame");
  assertEqual(refused[0].type, LOBBY_ERROR, "error");
  assert(errorText(refused[0]).includes("player name"), errorText(refused[0]));
  assertEqual(checks, 0, "no Siteverify");
  assertEqual(lobby.rooms.size, 0, "no room");

  await host(lobby, "h2", "10.0.0.1", { hostName: "www.spam.example" });
  assertEqual(lobby.listRooms(0).length, 0, "private, so not listed");
});

Deno.test("BLOCKED_HOSTS: a blocked IP can't host but can still join", async () => {
  assertEqual(
    [...Lobby_ParseBlockedHosts(" 10.0.0.9 ,,2001:DB8::1")].join("|"),
    "10.0.0.9|2001:db8::1",
    "parsed",
  );
  assertEqual(Lobby_ParseBlockedHosts(undefined).size, 0, "unset");

  let checks = 0;
  const lobby = makeLobby({
    blockedHosts: "10.0.0.9, 2001:db8::1",
    turnstile: () => {
      checks++;
      return null;
    },
  });
  for (const [sid, ip] of [["b1", "10.0.0.9"], ["b2", "2001:DB8::1"]]) {
    lobby.open(sid, ip, 0);
    const frames = await send(lobby, sid, LOBBY_HOST, json({}), 0);
    assertEqual(frames.length, 1, "one frame");
    assertEqual(frames[0].type, LOBBY_ERROR, "error");
    assert(errorText(frames[0]).includes("your network"), errorText(frames[0]));
  }
  assertEqual(checks, 0, "no Siteverify");
  assertEqual(lobby.rooms.size, 0, "no room");

  const { room } = await host(lobby, "h1", "10.0.0.1");
  const joined = await join(lobby, "j1", "10.0.0.9", room.id);
  assertEqual(joined[0].type, LOBBY_ROOMS, "joined");
});

Deno.test("one IP's sockets that haven't hosted or joined are capped", async () => {
  const lobby = makeLobby();
  const max = RTC_LOBBY_LIMITS.maxIdleSessionsPerIp;
  for (let i = 0; i < max; i++) {
    assertEqual(lobby.canOpen("10.0.0.1"), true, "socket " + i);
    lobby.open("s" + i, "10.0.0.1", 0);
  }
  assertEqual(lobby.canOpen("10.0.0.1"), false, "refused");
  assertEqual(lobby.canOpen("10.0.0.2"), true, "another IP");
  // Hosting frees an idle slot
  await lobby.handle("s0", LOBBY_HOST, json({}), 0);
  assertEqual(lobby.canOpen("10.0.0.1"), true, "after hosting");
});

function renew(
  lobby: RtcLobby,
  sid: string,
  ip: string,
  request: RenewRequest | string,
  now = 0,
): Promise<LobbyFrame[]> {
  lobby.open(sid, ip, now);
  const data = typeof request === "string" ?
    encoder.encode(request) :
    json(request);
  return send(lobby, sid, LOBBY_RENEW, data, now);
}

const turnList = (name: string): IceServer[] => [{
  urls: ["turn:turn.example.test:3478"],
  username: name,
  credential: "c",
}];

// Short enough that a host's heartbeat (90 s timeout) isn't needed between
// a join and a renewal
const TTL = 100;
const TTL_MS = TTL * 1000;

function beat(
  lobby: RtcLobby,
  sid: string,
  now: number,
): Promise<LobbyFrame[]> {
  return send(lobby, sid, LOBBY_HEARTBEAT, json({}), now);
}

Deno.test("LOBBY_RENEW with the join's ticket gives fresh ICE servers once per interval, even in a full room", async () => {
  let minted = 0;
  const lobby = makeLobby({
    iceServers: () => turnList("u" + ++minted),
    iceTtlSeconds: TTL,
  });
  const { frames, room } = await host(lobby, "h", "10.0.0.1", {
    maxPlayers: 2,
  });
  assertEqual(
    reply(frames[0], LOBBY_ROOMS).iceTtl,
    undefined,
    "a host isn't told",
  );
  assertEqual(
    reply(frames[0], LOBBY_ROOMS).renew,
    undefined,
    "nor given a ticket",
  );
  const joined = await join(lobby, "j", "10.0.0.2", room.id);
  const record = reply(joined[0], LOBBY_ROOMS);
  assertEqual(record.iceTtl, TTL, "a joiner is told the lifetime");
  const ticket = required(record.renew, "a ticket");
  assert(/^[A-HJ-NP-Z2-9]{24}$/.test(ticket), "ticket: " + ticket);
  lobby.close("j");
  await lobby.handle("h", LOBBY_HEARTBEAT, json({ players: 2 }), 0);
  assertEqual(
    (await join(lobby, "late", "10.0.0.3", room.id))[0].type,
    LOBBY_ERROR,
    "the room is full",
  );

  const early = await renew(lobby, "r0", "10.0.0.2", {
    room: room.id,
    renew: ticket,
  }, TTL_MS * 0.3);
  assertEqual(
    errorText(early[0]),
    "No new ICE servers. Try again later.",
    "early",
  );
  assertEqual(minted, 2, "nothing minted early");

  const at = TTL_MS / 2;
  const fresh = await renew(lobby, "r", "10.0.0.2", {
    room: room.id.toLowerCase(),
    renew: ticket,
  }, at);
  assertEqual(fresh.map((f) => f.type).join(), [LOBBY_ROOMS, LOBBY_ICE].join());
  assertEqual(reply(fresh[0], LOBBY_ROOMS).iceTtl, TTL, "lifetime again");
  assertEqual(reply(fresh[0], LOBBY_ROOMS).renew, ticket, "the same ticket");
  assertEqual(reply(fresh[1], LOBBY_ICE)[0].username, "u3", "new credentials");
  assertEqual(lobby.isLongLived("r"), false, "a one-request socket");
  assertEqual(
    errorText(
      (await renew(lobby, "r2", "10.0.0.2", {
        room: room.id,
        renew: ticket,
      }, at + 1000))[0],
    ),
    "No new ICE servers. Try again later.",
    "a second renewal in the same interval",
  );
  assertEqual(minted, 3, "one mint per interval");

  assertEqual(
    errorText((await renew(lobby, "old", "10.0.0.2", room.id, at * 2))[0]),
    "Renewal refused. Rejoin the room.",
    "a code without a ticket",
  );
  assertEqual(
    (await send(lobby, "h", LOBBY_RENEW, encoder.encode(room.id), 0))[0].type,
    LOBBY_ERROR,
    "not on a host's socket",
  );
});

Deno.test("LOBBY_RENEW refuses unknown rooms and tickets, never hands out STUN only, and stops with the room or the session cap", async () => {
  let servers = turnList("u");
  let minted = 0;
  const lobby = makeLobby({
    iceServers: () => {
      minted++;
      return servers;
    },
    iceTtlSeconds: TTL,
    limits: { joinMissesPerIpPerWindow: 3, turnSessionMs: 3 * TTL_MS },
  });
  const { room } = await host(lobby, "h", "10.0.0.1");
  const other = (await host(lobby, "h2", "10.0.0.9")).room;
  const ticket = required(
    reply((await join(lobby, "j", "10.0.0.2", room.id))[0], LOBBY_ROOMS).renew,
    "a ticket",
  );
  const t = TTL_MS / 2;
  const before = minted;

  assertEqual(
    errorText((await renew(lobby, "a", "10.0.0.2", "nonsense", t))[0]),
    "Room not found. The game may have ended.",
    "not a room code",
  );
  assertEqual(
    errorText(
      (await renew(lobby, "b", "10.0.0.2", {
        room: other.id,
        renew: ticket,
      }, t))[0],
    ),
    "Renewal refused. Rejoin the room.",
    "another room's ticket",
  );
  assertEqual(
    errorText(
      (await renew(lobby, "c", "10.0.0.2", {
        room: room.id,
        renew: "A".repeat(24),
      }, t))[0],
    ),
    "Renewal refused. Rejoin the room.",
    "a made-up ticket",
  );
  assertEqual(minted, before, "nothing minted for a refusal");

  servers = [];
  const none = await renew(lobby, "d", "10.0.0.2", {
    room: room.id,
    renew: ticket,
  }, t);
  assertEqual(errorText(none[0]), "No new ICE servers. Try again later.");
  servers = turnList("u");
  assertEqual(
    (await renew(lobby, "e", "10.0.0.2", {
      room: room.id,
      renew: ticket,
    }, t + 10000))[0].type,
    LOBBY_ROOMS,
    "a failed mint doesn't use up the interval",
  );
  // Renewing every half TTL, the session ends at turnSessionMs
  let at = t + 10000;
  for (let n = 0; n < 4; n++) {
    at += TTL_MS / 2;
    await beat(lobby, "h", at);
    await beat(lobby, "h2", at);
    await renew(
      lobby,
      "f" + n,
      "10.0.0.2",
      { room: room.id, renew: ticket },
      at,
    );
  }
  await beat(lobby, "h", 3 * TTL_MS);
  await beat(lobby, "h2", 3 * TTL_MS);
  assertEqual(
    errorText(
      (await renew(lobby, "g", "10.0.0.2", {
        room: room.id,
        renew: ticket,
      }, 3 * TTL_MS))[0],
    ),
    "Renewal refused. Rejoin the room.",
    "past turnSessionMs",
  );

  // A fresh join's ticket stops with its room
  lobby.open("j2", "10.0.0.3", at);
  const second = required(
    reply(
      (await send(lobby, "j2", LOBBY_JOIN, encoder.encode(other.id), at))[0],
      LOBBY_ROOMS,
    ).renew,
    "a ticket",
  );
  lobby.close("h2");
  await beat(lobby, "h", at + TTL_MS / 2);
  assertEqual(
    errorText(
      (await renew(lobby, "k", "10.0.0.3", {
        room: other.id,
        renew: second,
      }, at + TTL_MS / 2))[0],
    ),
    "Room not found. The game may have ended.",
    "the room has gone",
  );
  assertEqual(lobby.store.get("turn:" + second), undefined, "ticket dropped");

  // Bad tickets count as misses, like wrong codes: the expired one was the
  // window's first, so the third is the last
  const end = 3 * TTL_MS;
  const stale = { room: room.id, renew: ticket };
  await renew(lobby, "m1", "10.0.0.2", stale, end);
  await renew(lobby, "m2", "10.0.0.2", stale, end);
  const limited = await renew(lobby, "m3", "10.0.0.2", stale, end);
  assert(
    errorText(limited[0]).startsWith("Too many attempts"),
    errorText(limited[0]),
  );
});

Deno.test("LOBBY_JOIN with Turnstile: no token gets LOBBY_VERIFY for join_room, a good token joins, a bad one is refused", async () => {
  const { turnstile, calls } = fakeTurnstile((token) =>
    token === undefined ?
      { challenge: { sitekey: "sitekey", action: "join_room" } } :
      turnstileVerdict(token)
  );
  const lobby = makeLobby({ turnstile, limits: { joinsPerIpPerWindow: 2 } });
  const { room } = await host(lobby, "h", "10.0.0.1", {
    turnstile: "good",
  });
  calls.length = 0;

  const asked = await join(lobby, "j1", "10.0.0.2", room.id);
  assertEqual(asked[0].type, LOBBY_VERIFY, "LOBBY_VERIFY");
  assertEqual(
    reply(asked[0], LOBBY_VERIFY).action,
    "join_room",
    "join's action",
  );
  assertEqual(required(lobby.sessions.get("j1")).role, null, "not joined");

  lobby.open("j2", "10.0.0.2", 0);
  const refused = await send(
    lobby,
    "j2",
    LOBBY_JOIN,
    json({ room: room.id, turnstile: "bad" }),
    0,
  );
  assertEqual(errorText(refused[0]), "Verification failed. Try again.", "bad");

  lobby.open("j3", "10.0.0.2", 0);
  const joined = await send(
    lobby,
    "j3",
    LOBBY_JOIN,
    json({ room: room.id.toLowerCase(), turnstile: "good" }),
    0,
  );
  assertEqual(joined[0].type, LOBBY_ROOMS, "joined with a good token");
  assertEqual(
    required(lobby.sessions.get("j3")).alias,
    room.id.toLowerCase(),
    "alias",
  );
  assertEqual(
    calls.map((c) => (c.token ?? "-") + "/" + c.action).join(","),
    "-/join_room,bad/join_room,good/join_room",
    "tokens checked for join_room",
  );

  // Each token spent the join budget (2): a third is refused before
  // Siteverify sees it
  lobby.open("j4", "10.0.0.2", 0);
  const limited = await send(
    lobby,
    "j4",
    LOBBY_JOIN,
    json({ room: room.id, turnstile: "good" }),
    0,
  );
  assert(
    errorText(limited[0]).startsWith("Too many joins"),
    errorText(limited[0]),
  );
  assertEqual(calls.length, 3, "no Siteverify call past the budget");
});

Deno.test("LOBBY_JOIN with Turnstile: the room and the socket are checked again after Siteverify", async () => {
  const { turnstile: hold, release } = heldTurnstile();
  // "hold" waits for release(); any other token passes at once
  const turnstile: RtcTurnstile = (token) =>
    token === "hold" ?
      hold() :
      Promise.resolve(token === undefined ? { challenge: CHALLENGE } : null);
  const lobby = makeLobby({ turnstile });
  const { room } = await host(lobby, "h", "10.0.0.1", { turnstile: "t" });

  lobby.open("j", "10.0.0.2", 0);
  const pending = send(
    lobby,
    "j",
    LOBBY_JOIN,
    json({ room: room.id, turnstile: "hold" }),
    0,
  );
  lobby.close("h"); // the host leaves while Siteverify answers
  release();
  assertEqual(
    errorText((await pending)[0]),
    "Room not found. The game may have ended.",
    "room gone",
  );
  assertEqual(lobby.peers.size, 0, "no joiner");

  const { room: again } = await host(lobby, "h2", "10.0.0.1", {
    turnstile: "t",
  });
  lobby.open("j2", "10.0.0.2", 0);
  const closing = send(
    lobby,
    "j2",
    LOBBY_JOIN,
    json({ room: again.id, turnstile: "hold" }),
    0,
  );
  lobby.close("j2"); // the joiner's socket closes
  release();
  assertEqual((await closing).length, 0, "nothing to send");
  assertEqual(lobby.peers.size, 0, "still no joiner");
});

Deno.test("LOBBY_JOIN: a reconnect with its ticket skips Turnstile once per interval and keeps the session", async () => {
  let minted = 0;
  const { turnstile, calls } = fakeTurnstile(turnstileVerdict);
  const lobby = makeLobby({
    turnstile,
    iceServers: () => turnList("u" + ++minted),
    iceTtlSeconds: TTL,
  });
  const { room } = await host(lobby, "h", "10.0.0.1", { turnstile: "good" });
  const other = (await host(lobby, "h2", "10.0.0.1", { turnstile: "good" }))
    .room;
  lobby.open("j", "10.0.0.2", 0);
  const first = await send(
    lobby,
    "j",
    LOBBY_JOIN,
    json({ room: room.id, turnstile: "good" }),
    0,
  );
  const ticket = required(reply(first[0], LOBBY_ROOMS).renew, "a ticket");
  lobby.close("j");
  calls.length = 0;

  // Sooner than 40% of the TTL after its last credentials, the ticket is no
  // pass: the widget comes back
  lobby.open("q", "10.0.0.2", 1000);
  const quick = await send(
    lobby,
    "q",
    LOBBY_JOIN,
    json({ room: room.id, renew: ticket }),
    1000,
  );
  assertEqual(quick[0].type, LOBBY_VERIFY, "too soon needs a token");
  lobby.close("q");
  calls.length = 0;

  const later = TTL_MS * 0.4;
  await beat(lobby, "h", later);
  await beat(lobby, "h2", later);
  lobby.open("r", "10.0.0.2", later);
  const back = await send(
    lobby,
    "r",
    LOBBY_JOIN,
    json({ room: room.id, renew: ticket }),
    later,
  );
  assertEqual(back[0].type, LOBBY_ROOMS, "rejoined");
  assertEqual(reply(back[0], LOBBY_ROOMS).renew, ticket, "the same ticket");
  assertEqual(calls.length, 0, "no Turnstile");
  const session = lobby.store.get("turn:" + ticket);
  assertInstanceOf(session, Object);
  assertEqual("since" in session && session.since, 0, "same session");
  lobby.close("r");

  // The same ticket from anywhere else, straight away, is no pass either
  lobby.open("s", "10.0.0.9", later + 1000);
  const shared = await send(
    lobby,
    "s",
    LOBBY_JOIN,
    json({ room: room.id, renew: ticket }),
    later + 1000,
  );
  assertEqual(shared[0].type, LOBBY_VERIFY, "a shared ticket needs a token");

  lobby.open("x", "10.0.0.2", later + 1000);
  const elsewhere = await send(
    lobby,
    "x",
    LOBBY_JOIN,
    json({ room: other.id, renew: ticket }),
    later + 1000,
  );
  assertEqual(elsewhere[0].type, LOBBY_VERIFY, "another room needs a token");
});

Deno.test("TURN minting: each IP has an hourly budget, then STUN only", async () => {
  let minted = 0;
  const lobby = makeLobby({
    iceServers: () => turnList("u" + ++minted),
    iceTtlSeconds: 3600,
    limits: { turnMintsPerIpPerWindow: 2 },
  });
  const { frames, room } = await host(lobby, "h", "10.0.0.1");
  assertEqual(reply(frames[1], LOBBY_ICE)[0].username, "u1", "the host's");
  const a = await join(lobby, "a", "10.0.0.1", room.id);
  assertEqual(reply(a[1], LOBBY_ICE)[0].username, "u2", "the second");
  const b = await join(lobby, "b", "10.0.0.1", room.id);
  assertJson(
    reply(b[1], LOBBY_ICE),
    RTC_DEFAULT_ICE_SERVERS,
    "STUN past the budget",
  );
  assertEqual(minted, 2, "nothing minted past it");
  const c = await join(lobby, "c", "10.0.0.2", room.id);
  assertEqual(reply(c[1], LOBBY_ICE)[0].username, "u3", "another IP's budget");
  await beat(lobby, "h", 3600 * 1000);
  const later = await join(lobby, "d", "10.0.0.1", room.id, 3600 * 1000);
  assertEqual(reply(later[1], LOBBY_ICE)[0].username, "u4", "the next hour");

  // Without TURN there is nothing to budget
  const stun = makeLobby({ limits: { turnMintsPerIpPerWindow: 0 } });
  const plain = await host(stun, "h", "10.0.0.1");
  assertJson(
    reply(plain.frames[1], LOBBY_ICE),
    RTC_DEFAULT_ICE_SERVERS,
    "STUN as ever",
  );
});

Deno.test("the per-IP limits and tickets in a durable store outlive the lobby's memory", async () => {
  const store = createMemoryStore();
  const options = {
    store,
    iceServers: () => turnList("u"),
    iceTtlSeconds: TTL,
    limits: { hostsPerIpPerWindow: 1, joinsPerIpPerWindow: 1 },
  };
  const first = makeLobby(options);
  const { room } = await host(first, "h", "10.0.0.1");
  const ticket = required(
    reply((await join(first, "j", "10.0.0.2", room.id))[0], LOBBY_ROOMS).renew,
    "a ticket",
  );
  const record = first.record("h");

  // A Durable Object waking: a new lobby, the host's record, the same store
  const second = makeLobby(options);
  second.restore("h", record);
  second.open("h2", "10.0.0.1", 1000);
  assert(
    errorText((await send(second, "h2", LOBBY_HOST, json({}), 1000))[0])
      .startsWith("Too many rooms created"),
    "the host limit holds",
  );
  assert(
    errorText((await join(second, "j2", "10.0.0.2", room.id, 1000))[0])
      .startsWith("Too many joins"),
    "the join limit holds",
  );
  const fresh = await renew(second, "r", "10.0.0.2", {
    room: room.id,
    renew: ticket,
  }, TTL_MS / 2);
  assertEqual(fresh[0].type, LOBBY_ROOMS, "the ticket still renews");

  // prune() sweeps what has expired
  second.prune(2 * 3600 * 1000);
  assertEqual([...store.list({ prefix: "" })].length, 0, "swept");
});

// A host asks for a ticket, then takes the room back with it
function restore(
  lobby: RtcLobby,
  sid: string,
  ip: string,
  room: string,
  ticket: string | undefined,
  now = 0,
  more: HostRequest = {},
): Promise<LobbyFrame[]> {
  lobby.open(sid, ip, now);
  return send(
    lobby,
    sid,
    LOBBY_HOST,
    json({ resume: true, room, ticket, ...more }),
    now,
  );
}

const ROOM_LOST = "Can't restore the room: the lobby no longer holds it";
const AWAY = "Host reconnecting. Try again.";
const WRONG_TICKET = "A".repeat(24);

Deno.test("a lost room's host takes it back with its ticket, under the same code, even after a lobby restart", async () => {
  const store = createMemoryStore();
  const options = {
    store,
    iceServers: () => turnList("u"),
    iceTtlSeconds: TTL,
    limits: { joinMissesPerIpPerWindow: 3 },
  };
  const first = makeLobby(options);
  const { room } = await host(first, "h", "10.0.0.1", {
    resume: true,
    maxPlayers: 4,
  });
  const ticket = required(room.ticket, "a ticket");
  assert(/^[A-HJ-NP-Z2-9]{24}$/.test(ticket), "a ticket: " + ticket);
  const joined = reply(
    (await join(first, "j", "10.0.0.2", room.id))[0],
    LOBBY_ROOMS,
  );
  assertEqual("ticket" in joined, false, "never to a joiner");
  assertEqual(first.listRooms(0).length, 0, "private");

  // The socket drops. A guest's reconnect and renewal are told to wait, and
  // the renewal ticket is kept
  first.close("h");
  for (let i = 0; i < 5; i++) {
    const away = await join(first, "a" + i, "10.0.0.3", room.id, 1000);
    assertEqual(errorText(away[0]), AWAY, "held, and no miss: " + i);
  }
  const request: RenewRequest = {
    room: room.id,
    renew: required(joined.renew, "a renewal ticket"),
  };
  const early = await renew(first, "r1", "10.0.0.2", request, TTL_MS / 2);
  assertEqual(errorText(early[0]), AWAY, "renewal waits");

  // Restart: only the store is left
  const second = makeLobby(options);
  const now = TTL_MS / 2;
  assertEqual(
    errorText((await join(second, "j2", "10.0.0.4", room.id, now))[0]),
    AWAY,
    "still held",
  );
  const refused: [sid: string, ticket: string | undefined][] = [
    ["x1", WRONG_TICKET],
    ["x2", undefined],
  ];
  for (const [sid, wrong] of refused) {
    const no = await restore(second, sid, "10.0.0.5", room.id, wrong, now);
    assertEqual(errorText(no[0]), ROOM_LOST, "refused: " + wrong);
    assertEqual(second.isLongLived(sid), false, "no room");
  }
  const unknown = await restore(second, "x3", "10.0.0.5", "AAAAAAAA", ticket);
  assertEqual(errorText(unknown[0]), ROOM_LOST, "the same for an unknown code");
  const guessing = await restore(
    second,
    "x4",
    "10.0.0.5",
    room.id,
    WRONG_TICKET,
    now,
  );
  assert(
    errorText(guessing[0]).startsWith("Too many attempts"),
    "guesses count",
  );

  const back = await restore(second, "h2", "10.0.0.5", room.id, ticket, now, {
    players: 3,
    maxPlayers: 4,
    map: "e1m3",
    revision: 9,
  });
  assertEqual(back[0].type, LOBBY_ROOMS, "the owner isn't held up by guesses");
  const restored = reply(back[0], LOBBY_ROOMS);
  assertEqual(restored.id, room.id, "the same code");
  assertEqual(restored.ticket, ticket, "the same ticket");
  assertEqual(restored.players, 3, "the players");
  assertEqual(restored.map, "e1m3", "the map");
  assertEqual(restored.revision, 9, "the build");
  assertEqual(reply(back[1], LOBBY_ICE)[0].username, "u", "relay credentials");
  const again = await renew(second, "r2", "10.0.0.2", request, now);
  assertEqual(again[0].type, LOBBY_ROOMS, "the guest's ticket still renews");
});

Deno.test("taking a room back replaces the socket the lobby hasn't missed, past the host limits", async () => {
  const lobby = makeLobby({
    limits: { hostsPerIpPerWindow: 2, maxHostsPerIp: 2, maxRooms: 2 },
  });
  const ask = { resume: true };
  const { room } = await host(lobby, "h1", "10.0.0.1", ask);
  await host(lobby, "h2", "10.0.0.1", ask);
  // Both caps and the creation budget are spent
  const back = await restore(lobby, "h3", "10.0.0.1", room.id, room.ticket);
  assertEqual(reply(back[0], LOBBY_ROOMS).id, room.id, "taken back");
  assertEqual(lobby.sessions.has("h1"), false, "the old socket goes");
  assert(lobby.prune(0).includes("h1"), "and is closed");
  const answer = await signal(lobby, "h3", "p" + "A".repeat(12), "answer", {});
  assertEqual(answer.length, 0, "the new socket is the host");

  // Its own budget, and BLOCKED_HOSTS, still apply
  for (let i = 0; i < RTC_LOBBY_LIMITS.restoresPerIpPerWindow - 1; i++) {
    const more = await restore(
      lobby,
      "m" + i,
      "10.0.0.1",
      room.id,
      room.ticket,
    );
    assertEqual(more[0].type, LOBBY_ROOMS, "restore " + i);
  }
  const over = await restore(lobby, "o", "10.0.0.1", room.id, room.ticket);
  assert(
    errorText(over[0]).startsWith("Too many rooms"),
    "restores are limited",
  );
  lobby.blockedHosts.add("10.0.0.9");
  const blocked = await restore(lobby, "b", "10.0.0.9", room.id, room.ticket);
  assert(errorText(blocked[0]).startsWith("Can't restore the room"), "blocked");
});

Deno.test("a code is held for an hour after its host goes silent, and not at all once the host ends the room", async () => {
  // Every code drawn starts over, so only the hold keeps one from reuse
  let draws = 0;
  const lobby = makeLobby({
    randomBytes: (n) => new Uint8Array(n).fill(draws++ < 2 ? 0 : draws),
  });
  const { room } = await host(lobby, "h1", "10.0.0.1", { resume: true });
  const beatAt = 11 * 60 * 1000;
  required(required(lobby.sessions.get("h1")).room).lastHeartbeat = beatAt;
  await beat(lobby, "h1", beatAt); // rewrites the hold
  lobby.close("h1");
  const held = beatAt + RTC_LOBBY_LIMITS.lostRoomMs - 1;
  draws = 0;
  const { room: other } = await host(lobby, "h2", "10.0.0.2", {}, held);
  assert(other.id !== room.id, "a held code isn't given out");
  assertEqual(
    errorText((await join(lobby, "j", "10.0.0.3", room.id, held))[0]),
    AWAY,
    "held from the last heartbeat",
  );
  const late = held + 1;
  const gone = await restore(
    lobby,
    "h3",
    "10.0.0.1",
    room.id,
    required(room.ticket, "a ticket"),
    late,
  );
  assertEqual(errorText(gone[0]), ROOM_LOST, "forgotten");

  const { room: ended } = await host(lobby, "h4", "10.0.0.4", {
    resume: true,
  });
  await lobby.handle("h4", LOBBY_HEARTBEAT, json({ ended: true }), 0);
  lobby.close("h4");
  assert(
    errorText((await join(lobby, "j4", "10.0.0.5", ended.id))[0])
      .startsWith("Room not found"),
    "an ended room",
  );
});

Deno.test("Lobby_ParseRtcJoin reads a bare code or the JSON form", () => {
  const parse = (text: string) => Lobby_ParseRtcJoin(encoder.encode(text));
  const bare = parse(" abcdefgh \n");
  assertEqual(bare.text, "abcdefgh", "text");
  assertEqual(bare.code, "ABCDEFGH", "code");
  assertEqual(bare.turnstile, undefined, "no token");
  const full = parse(
    JSON.stringify({ room: "abcdefgh", turnstile: "t", renew: "r" }),
  );
  assertEqual(full.code, "ABCDEFGH", "JSON code");
  assertEqual(full.turnstile, "t", "token");
  assertEqual(full.renew, "r", "ticket");
  assertEqual(parse("{nonsense").code, "", "bad JSON has no code");
  assertEqual(parse(JSON.stringify({ room: 5 })).code, "", "no string room");
});

Deno.test("createCachedStore keeps working in memory when its durable store fails", () => {
  const failing: LobbyStore = {
    get: () => {
      throw new Error("read");
    },
    put: () => {
      throw new Error("rows written limit");
    },
    delete: () => {
      throw new Error("delete");
    },
    list: () => {
      throw new Error("list");
    },
  };
  const store = createCachedStore(failing);
  const limiter = createStoredRateLimiter(store, "x", 1, 1000);
  assertEqual(limiter.tryTake("k", 0), true, "first");
  assertEqual(limiter.tryTake("k", 10), false, "held in memory");
  assertEqual(limiter.size(), 1, "listed from memory");
  Lobby_StoreSweep(store, "rate:", 2000);
  assertEqual(limiter.size(), 0, "swept");

  // A working durable store is read through after the cache is lost
  const durable = createMemoryStore();
  createStoredRateLimiter(createCachedStore(durable), "y", 1, 1000)
    .tryTake("k", 0);
  const woken = createStoredRateLimiter(
    createCachedStore(durable),
    "y",
    1,
    1000,
  );
  assertEqual(woken.canTake("k", 10), false, "the hit was stored");
  assertEqual(woken.canTake("k", 1000), true, "and expires with its window");
});

Deno.test("per-IP limits count an IPv6 /64 as one client", () => {
  assertEqual(Lobby_IpKey("2001:DB8:0:1::5"), "2001:db8:0:1::/64", "short");
  assertEqual(
    Lobby_IpKey("2001:db8:0:1:aaaa:bbbb:cccc:dddd"),
    "2001:db8:0:1::/64",
    "full",
  );
  for (const whole of ["10.0.0.1", "::ffff:10.0.0.1", "::ffff:a00:1", "x"]) {
    assertEqual(Lobby_IpKey(whole), whole, whole);
  }
  const lobby = makeLobby({ limits: { maxSessionsPerIp: 1 } });
  lobby.open("a", "2001:db8::1", 0);
  assertEqual(lobby.canOpen("2001:db8::2"), false, "same /64");
  assertEqual(lobby.canOpen("2001:db8:0:1::2"), true, "next /64");
});

Deno.test("LOBBY_JOIN: one client can hold only two pending joins to a room", async () => {
  const lobby = makeLobby();
  const room = (await host(lobby, "h1", "10.0.0.1", { maxPlayers: 8 })).room;
  await join(lobby, "j1", "10.0.0.2", room.id);
  await join(lobby, "j2", "10.0.0.2", room.id);
  const third = await join(lobby, "j3", "10.0.0.2", room.id);
  assertEqual(
    errorText(third[0]),
    "Too many joins in progress. Try again shortly.",
    "third",
  );
  const other = await join(lobby, "j4", "10.0.0.3", room.id);
  assertEqual(other[0].type, LOBBY_ROOMS, "another client");
});

Deno.test("encodeFrame rejects payloads over 65535 bytes", () => {
  const ok = Lobby_EncodeFrame(0x81, new Uint8Array(MAX_FRAME_PAYLOAD));
  assertEqual(ok.length, MAX_FRAME_PAYLOAD + 3, "ok.length");
  assertEqual(ok[1] | (ok[2] << 8), MAX_FRAME_PAYLOAD, "ok[1] | (ok[2] << 8)");
  let error: unknown = null;
  try {
    Lobby_EncodeFrame(0x81, new Uint8Array(MAX_FRAME_PAYLOAD + 1));
  } catch (e) {
    error = e;
  }
  assert(error instanceof RangeError, "one byte over is a RangeError");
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
