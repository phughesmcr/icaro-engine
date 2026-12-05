// server/room_process_manager.ts: sanitisers, room status lines and the room
// processes.

import { assert, assertEqual, assertJson } from "./support/assert.js";
import { parseCreateConfig } from "../server/lobby_server.ts";
import { GD_PAK } from "../server/game_data.ts";
import {
  createLineSplitter,
  formatRoomStatusLine,
  MAX_HOST_NAME_BYTES,
  MAX_PLAYERS_LIMIT,
  parseRoomStatusLine,
  RoomManager_ClampMaxPlayers,
  RoomManager_CleanupIdleRooms,
  RoomManager_CreateRoom,
  RoomManager_GetRoom,
  RoomManager_HasRoom,
  RoomManager_SanitizeHostName,
  RoomManager_SanitizeMapName,
  RoomManager_SetConfig,
  RoomManager_ShutdownAll,
  RoomManager_TerminateRoom,
} from "../server/room_process_manager.ts";
import { waitFor } from "./support/fake_webtransport.js";

const encoder = new TextEncoder();

Deno.test("maxPlayers is clamped to an integer in 1..16", () => {
  assertEqual(
    RoomManager_ClampMaxPlayers(1e9),
    MAX_PLAYERS_LIMIT,
    "RoomManager_ClampMaxPlayers(1e9)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers(-5),
    1,
    "RoomManager_ClampMaxPlayers(-5)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers(0),
    1,
    "RoomManager_ClampMaxPlayers(0)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers(2.7),
    2,
    "RoomManager_ClampMaxPlayers(2.7)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers("8"),
    8,
    'RoomManager_ClampMaxPlayers("8")',
  );
  assertEqual(
    RoomManager_ClampMaxPlayers(NaN),
    4,
    "RoomManager_ClampMaxPlayers(NaN)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers(Infinity),
    4,
    "RoomManager_ClampMaxPlayers(Infinity)",
  );
  assertEqual(
    RoomManager_ClampMaxPlayers("abc"),
    4,
    'RoomManager_ClampMaxPlayers("abc")',
  );
  assertEqual(
    RoomManager_ClampMaxPlayers({ valueOf: () => 1e9 }),
    4,
    "RoomManager_ClampMaxPlayers({ valueOf: () => 1e9 })",
  );
});

Deno.test("hostName is sanitised and capped by UTF-8 bytes", () => {
  assertEqual(
    RoomManager_SanitizeHostName("x".repeat(60000)),
    "x".repeat(MAX_HOST_NAME_BYTES),
    'RoomManager_SanitizeHostName("x".repeat(60000))',
  );
  assertEqual(
    RoomManager_SanitizeHostName("a\u0000b\nc\u001bd e"),
    "abcde",
    'RoomManager_SanitizeHostName("a\\u0000b\\nc\\u001bd e")',
  );
  assertEqual(
    RoomManager_SanitizeHostName("  two   words "),
    "two words",
    'RoomManager_SanitizeHostName(" two words ")',
  );
  assertEqual(
    RoomManager_SanitizeHostName(""),
    "Player",
    'RoomManager_SanitizeHostName("")',
  );
  assertEqual(
    RoomManager_SanitizeHostName(42),
    "Player",
    "RoomManager_SanitizeHostName(42)",
  );
  // 4-byte code points must not be split
  const emoji = "\u{1F600}".repeat(20);
  const out = RoomManager_SanitizeHostName(emoji);
  assert(
    encoder.encode(out).length <= MAX_HOST_NAME_BYTES,
    "encoder.encode(out).length <= MAX_HOST_NAME_BYTES",
  );
  assertEqual(out, "\u{1F600}".repeat(MAX_HOST_NAME_BYTES / 4), "out");
});

Deno.test("map names are validated", () => {
  assertEqual(
    RoomManager_SanitizeMapName("e1m1"),
    "e1m1",
    'RoomManager_SanitizeMapName("e1m1")',
  );
  assertEqual(
    RoomManager_SanitizeMapName("../e1m1"),
    null,
    'RoomManager_SanitizeMapName("../e1m1")',
  );
  assertEqual(
    RoomManager_SanitizeMapName("-flag"),
    null,
    'RoomManager_SanitizeMapName("-flag")',
  );
  assertEqual(
    RoomManager_SanitizeMapName("a".repeat(33)),
    null,
    'RoomManager_SanitizeMapName("a".repeat(33))',
  );
  assertEqual(
    RoomManager_SanitizeMapName(""),
    null,
    'RoomManager_SanitizeMapName("")',
  );
  assertEqual(
    RoomManager_SanitizeMapName(7),
    null,
    "RoomManager_SanitizeMapName(7)",
  );
});

Deno.test("line splitter handles split lines and split UTF-8", () => {
  const lines = [];
  const splitter = createLineSplitter((line) => lines.push(line));
  const bytes = encoder.encode("first line\r\nsecond é\u{1F600} line\nthird");
  // Feed one byte at a time so every multi-byte character is split
  for (const b of bytes) splitter.push(new Uint8Array([b]));
  assertJson(lines, ["first line", "second é\u{1F600} line"], "lines");
  splitter.flush();
  assertJson(lines, ["first line", "second é\u{1F600} line", "third"], "lines");
});

Deno.test("status lines need the prefix at line start and the right nonce", () => {
  const nonce = "abc123";
  const line = formatRoomStatusLine(nonce, { players: 3, active: true });
  assertJson(parseRoomStatusLine(line, nonce), {
    players: 3,
    active: true,
  }, "parseRoomStatusLine(line, nonce)");
  assertEqual(
    parseRoomStatusLine(line, "other"),
    null,
    'parseRoomStatusLine(line, "other")',
  );
  assertEqual(
    parseRoomStatusLine("Client x " + line, nonce),
    null,
    'parseRoomStatusLine("Client x " + line, nonce)',
  );
  assertEqual(
    parseRoomStatusLine(
      '@@ICARO_STATUS abc123 {"players":-1,"active":true}',
      nonce,
    ),
    null,
    'parseRoomStatusLine(\'@@ICARO_STATUS abc123 {"players":-1,"active":true}\', nonce)',
  );
  assertEqual(
    parseRoomStatusLine(
      '@@ICARO_STATUS abc123 {"players":1.5,"active":true}',
      nonce,
    ),
    null,
    'parseRoomStatusLine(\'@@ICARO_STATUS abc123 {"players":1.5,"active":true}\', nonce)',
  );
  assertEqual(
    parseRoomStatusLine('@@ICARO_STATUS abc123 {"players":1}', nonce),
    null,
    "parseRoomStatusLine('@@ICARO_STATUS abc123 {\"players\":1}', nonce)",
  );
  assertEqual(
    parseRoomStatusLine("@@ICARO_STATUS abc123 not json", nonce),
    null,
    'parseRoomStatusLine("@@ICARO_STATUS abc123 not json", nonce)',
  );
});

// Spawns a fake room server and drives it through a temp file, so it needs
// run access to the fixture, write access and the FAKE_ROOM_* env vars
// (`deno task test` grants them; it is skipped when they are missing).
const fake =
  new URL("./fixtures/fake_room_server.sh", import.meta.url).pathname;
const canRun =
  (await Deno.permissions.query({ name: "run", command: fake })).state ===
    "granted" &&
  (await Deno.permissions.query({ name: "write" })).state === "granted" &&
  (await Deno.permissions.query({
      name: "env",
      variable: "FAKE_ROOM_PLAYERS_FILE",
    })).state === "granted" &&
  (await Deno.permissions.query({
      name: "env",
      variable: "FAKE_ROOM_ARGS_FILE",
    })).state === "granted";

// The room manager's own defaults, for the tests that change its config
function resetRoomConfig() {
  RoomManager_SetConfig({
    pakPath: GD_PAK,
    denoPath: Deno.execPath(),
    gameFlags: [],
    gameDir: null,
    wsEnabled: false,
  });
}

Deno.test({
  name: "room manager tracks player counts and guards the exit handler",
  ignore: canRun === false,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const playersFile = await Deno.makeTempFile();
    Deno.env.set("FAKE_ROOM_PLAYERS_FILE", playersFile);
    RoomManager_SetConfig({ denoPath: fake });
    const silence = console.log;
    console.log = () => {};
    try {
      await Deno.writeTextFile(playersFile, "2");
      const pending = RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 99,
        hostName: "host",
        specificId: "TEST01",
      });
      // Not joinable or listed until it has started
      assertEqual(
        RoomManager_HasRoom("TEST01"),
        true,
        'RoomManager_HasRoom("TEST01")',
      );
      assertEqual(
        RoomManager_GetRoom("TEST01"),
        null,
        'RoomManager_GetRoom("TEST01")',
      );
      const a = await pending;
      assert(a !== null, "room should start");
      assertEqual(
        RoomManager_GetRoom("TEST01").maxPlayers,
        16,
        'RoomManager_GetRoom("TEST01").maxPlayers',
      );
      await waitFor(() => RoomManager_GetRoom("TEST01").playerCount === 2);

      // A room with players is never reaped, however old
      assertEqual(
        RoomManager_CleanupIdleRooms(0),
        0,
        "RoomManager_CleanupIdleRooms(0)",
      );
      assert(
        RoomManager_GetRoom("TEST01") !== null,
        'RoomManager_GetRoom("TEST01") !== null',
      );

      // Terminate and immediately recreate the same id. The old process
      // exits ~300ms after SIGTERM; its exit handler must not remove
      // the new room, and its port stays reserved until it exits.
      assertEqual(
        RoomManager_TerminateRoom("TEST01"),
        true,
        'RoomManager_TerminateRoom("TEST01")',
      );
      const b = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        specificId: "TEST01",
      });
      assert(b !== null, "b !== null");
      assert(b.port !== a.port, "b.port");
      await new Promise((r) => setTimeout(r, 600));
      assert(
        RoomManager_GetRoom("TEST01") !== null,
        "new room survives old exit handler",
      );

      // The old room's port is free again once its process has exited
      const c = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        specificId: "TEST02",
      });
      assert(c !== null, "c !== null");
      assertEqual(c.port, a.port, "c.port");
      assertEqual(
        RoomManager_TerminateRoom("TEST02"),
        true,
        'RoomManager_TerminateRoom("TEST02")',
      );

      // With zero players the room is reaped
      await Deno.writeTextFile(playersFile, "0");
      await waitFor(() => RoomManager_GetRoom("TEST01").playerCount === 0);
      assertEqual(
        RoomManager_CleanupIdleRooms(0),
        1,
        "RoomManager_CleanupIdleRooms(0)",
      );
      assertEqual(
        RoomManager_GetRoom("TEST01"),
        null,
        'RoomManager_GetRoom("TEST01")',
      );
    } finally {
      RoomManager_ShutdownAll();
      resetRoomConfig();
      console.log = silence;
      Deno.env.delete("FAKE_ROOM_PLAYERS_FILE");
      await new Promise((r) => setTimeout(r, 600));
      await Deno.remove(playersFile);
    }
  },
});

Deno.test({
  name: "room manager passes validated game options to the room process",
  ignore: canRun === false,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const argsFile = await Deno.makeTempFile();
    Deno.env.set("FAKE_ROOM_ARGS_FILE", argsFile);
    RoomManager_SetConfig({ denoPath: fake });
    const silence = console.log;
    console.log = () => {};
    try {
      // Through the lobby's parser, as LOBBY_CREATE does
      const payload = {
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        options: {
          coop: 1,
          teamplay: "1; quit",
          skill: 99,
          fraglimit: -5,
          timelimit: 15.9,
          evil: "-exec",
        },
      };
      const config = parseCreateConfig(encoder.encode(JSON.stringify(payload)));
      const room = await RoomManager_CreateRoom({
        ...config,
        owner: "1.2.3.4",
        specificId: "OPT001",
      });
      assert(room !== null, "room should start");
      let args = (await Deno.readTextFile(argsFile)).split("\n");
      const i = args.indexOf("-coop");
      assertJson(args.slice(i, i + 8), [
        "-coop",
        "1",
        "-skill",
        "3",
        "-fraglimit",
        "0",
        "-timelimit",
        "15",
      ], "args.slice(i, i + 8)");
      assertEqual(args.includes("-teamplay"), false, "invalid field dropped");
      assertEqual(
        args.some((a) =>
          a.includes("quit") || a.includes("evil") || a === "-exec"
        ),
        false,
        'args.some((a) => a.includes("quit") || a.includes("evil") || a === "-exec" )',
      );
      RoomManager_TerminateRoom("OPT001");

      // RoomManager_CreateRoom re-validates what its caller hands it
      await new Promise((r) => setTimeout(r, 600));
      const raw = { skill: "3; quit", coop: 5, teamplay: "x\n-exec" };
      const room2 = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        gameOptions: raw,
        specificId: "OPT002",
      });
      assert(room2 !== null, "room2 !== null");
      args = (await Deno.readTextFile(argsFile)).split("\n");
      const j = args.indexOf("-coop");
      assertEqual(args[j + 1], "1", "args[j + 1]");
      assertEqual(args.includes("-skill"), false, 'args.includes("-skill")');
      assertEqual(
        args.includes("-teamplay"),
        false,
        'args.includes("-teamplay")',
      );
      RoomManager_TerminateRoom("OPT002");

      // No options: nothing extra on the command line, as before
      await new Promise((r) => setTimeout(r, 600));
      const room3 = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        specificId: "OPT003",
      });
      assert(room3 !== null, "room3 !== null");
      args = (await Deno.readTextFile(argsFile)).split("\n");
      for (
        const name of [
          "-coop",
          "-teamplay",
          "-skill",
          "-fraglimit",
          "-timelimit",
        ]
      ) {
        assertEqual(args.includes(name), false, name);
      }
    } finally {
      RoomManager_ShutdownAll();
      resetRoomConfig();
      console.log = silence;
      Deno.env.delete("FAKE_ROOM_ARGS_FILE");
      await new Promise((r) => setTimeout(r, 600));
      await Deno.remove(argsFile);
    }
  },
});

Deno.test({
  name:
    "room manager passes -rogue/-quoth/-game and the game dir read grants to rooms",
  ignore: canRun === false,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const argsFile = await Deno.makeTempFile();
    Deno.env.set("FAKE_ROOM_ARGS_FILE", argsFile);
    RoomManager_SetConfig({
      denoPath: fake,
      pakPath: "/data/quake/pak0.pak",
      gameFlags: ["-rogue", "-quoth", "-evil"],
      gameDir: "my-mod",
    });
    const silence = console.log;
    console.log = () => {};
    try {
      const room = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        specificId: "GAME01",
      });
      assert(room !== null, "room should start");
      const args = (await Deno.readTextFile(argsFile)).split("\n");
      assert(args.includes("-rogue"), "flag forwarded");
      assert(args.includes("-quoth"), "-quoth forwarded");
      assert(
        args.includes("-game") && args.includes("my-mod"),
        "-game forwarded",
      );
      assert(args.includes("-evil") === false, "unknown flags filtered out");
      const allowRead = args.find((a) => a.startsWith("--allow-read=")).split(
        ",",
      );
      assert(
        allowRead.includes("/data/quake/rogue") &&
          allowRead.includes("/data/quake/quoth") &&
          allowRead.includes("/data/quake/my-mod"),
        "game dirs next to the pak are readable",
      );
      // quic_listen.ts binds [::] and 0.0.0.0 on the room's port
      assert(
        args.some((a) => /^--allow-net=\[::\]:(\d+),0\.0\.0\.0:\1$/.test(a)),
        "room may listen on IPv6 and IPv4",
      );
    } finally {
      RoomManager_ShutdownAll();
      resetRoomConfig();
      console.log = silence;
      Deno.env.delete("FAKE_ROOM_ARGS_FILE");
      await new Promise((r) => setTimeout(r, 600));
      await Deno.remove(argsFile);
    }
  },
});

Deno.test({
  name:
    "room manager gives rooms a loopback WebSocket listener when the lobby has one",
  ignore: canRun === false,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const argsFile = await Deno.makeTempFile();
    Deno.env.set("FAKE_ROOM_ARGS_FILE", argsFile);
    RoomManager_SetConfig({ denoPath: fake, wsEnabled: true });
    const silence = console.log;
    console.log = () => {};
    try {
      const room = await RoomManager_CreateRoom({
        map: "e1m1",
        maxPlayers: 4,
        hostName: "host",
        specificId: "WSRM01",
      });
      assert(room !== null, "room should start");
      const args = (await Deno.readTextFile(argsFile)).split("\n");
      const wsport = args.indexOf("-wsport");
      assert(wsport !== -1, "-wsport passed");
      assertEqual(args[wsport + 1], String(room.port), "on the room port");
      assert(
        args.includes(
          "--allow-net=[::]:" + room.port + ",0.0.0.0:" + room.port +
            ",127.0.0.1:" + room.port,
        ),
        "room may listen on loopback too",
      );
    } finally {
      RoomManager_ShutdownAll();
      resetRoomConfig();
      console.log = silence;
      Deno.env.delete("FAKE_ROOM_ARGS_FILE");
      await new Promise((r) => setTimeout(r, 600));
      await Deno.remove(argsFile);
    }
  },
});
