// parse/message.ts: the message loop, serverinfo and lazily loaded maps.

import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import { fakeNetDriver } from "../../../support/fake_net_driver.ts";
import { fakeViewRenderer } from "../../../support/fake_view_renderer.ts";
import { fakeGameClient } from "../../../support/host_fakes.ts";
import { required } from "../../../support/required.ts";
import { openSocket } from "../../../support/net_sockets.ts";
import type { JoinFailure, SizeBufLike } from "../../../../src/net/framing.ts";
import type { NetSocket } from "../../../../src/net/socket.ts";
import { msgState } from "../../../../src/net/msg_read.ts";
import {
  expectHostError,
  expectServerinfoError,
  lazyMapCase,
  withServerBytes,
  withServerMessage,
  writeHello,
} from "../../../support/server_messages.ts";
import type {
  SyntheticModel,
} from "../../../../tools/formats/synthetic_bsp.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../../src/render/world_surfaces.ts");
const {
  clCancelMapWait,
  clMapPending,
  clMapWait,
  clParseServerMessage,
  clSetProtocol,
} = await import("../../../../src/client/net/parse/message.ts");
const { clClearStuffText } = await import(
  "../../../../src/client/net/parse/stufftext.ts"
);
const { cl, cls } = await import("../../../../src/client/session.ts");
const { gameClientState } = await import("../../../../src/host/game_client.ts");
const { clrRemember } = await import(
  "../../../../src/client/net/reconnect.ts"
);
const { ca_connected, ca_disconnected } = await import(
  "../../../../src/host/client_port.ts"
);
const net = await import("../../../../src/net/socket.ts");
const net_framing = await import("../../../../src/net/framing.ts");
const { smallMap, writeMap } = await import(
  "../../../../tools/formats/synthetic_bsp.ts"
);
const sizebuf = await import("../../../../src/net/sizebuf.ts");
const msgIo = await import("../../../../src/net/msg_write.ts");
const { TC_InitClMain } = await import(
  "../../../support/client_bind.ts"
);
await TC_InitClMain();
// Quake's client half, so a hello naming "quake" is read
const { TC_BindClient } = await import("../../../support/client_bind.ts");
TC_BindClient();
await import("../../../support/client_calls.ts");
const {
  PROTOCOL_ICARO,
  PROTOCOL_VERSION,
  GAME_DEATHMATCH,
  svc_serverinfo,
  svc_signonnum,
  svc_version,
  svcdp_precache,
  clc_disconnect,
  clc_nop,
  ICARO_REVISION,
} = await import("../../../../src/games/shared/protocol.ts");
const client = await import("../../../../src/client/session.ts");
const { sysSetClockOverride } = await import("../../../../src/platform/sys.ts");
const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong, msgWriteString } = msgIo;
const { msgWriteShort } = msgIo;
await import("../../../support/model_bind.ts");
const { comFileUnfetched } = await import("../../../../src/fs/game_files.ts");
const { addStoredPak } = await import("../../../support/stored_pak.ts");
const { comRunFetched } = await import("../../../../src/fs/late_files.ts");

/** Runs fn as during demo playback, the only stream 15, 666 and 999 come in */
function inDemo(fn: () => void): void {
  const saved = cls.demoplayback;
  cls.demoplayback = true;
  try {
    fn();
  } finally {
    cls.demoplayback = saved;
  }
}

Deno.test("a missing map is fetched without leaving the server", async () => {
  // svSendServerinfo's layout: the serverinfo, then signon 1 in the same
  // message
  await lazyMapCase((m) => {
    writeHello(m, ICARO_REVISION, "quake", 4);
    msgWriteByte(m, GAME_DEATHMATCH);
    msgWriteString(m, "Lazy test");
    msgWriteString(m, "maps/__lazy_missing.bsp");
    msgWriteString(m, "progs/player.mdl");
    msgWriteByte(m, 0);
    msgWriteByte(m, 0);
    msgWriteByte(m, svc_signonnum);
    msgWriteByte(m, 1);
  }, () => {
    assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
    assertEqual(cl.maxclients, 4, "maxclients");
    assertEqual(cl.levelname, "Lazy test", "levelname");
  });
});

/** A server's signon naming map: serverinfo, then svc_signonnum 1 */
const signonNaming = (map: string) => (m: SizeBufLike) => {
  writeHello(m, ICARO_REVISION, "quake", 4);
  msgWriteByte(m, GAME_DEATHMATCH);
  msgWriteString(m, "Lazy test");
  msgWriteString(m, map);
  msgWriteByte(m, 0);
  msgWriteByte(m, 0);
  msgWriteByte(m, svc_signonnum);
  msgWriteByte(m, 1);
};

/** Waits for the fetch's answer, then goes on as a client frame does */
async function untilMapWaitEnds() {
  for (let i = 0; i < 200 && clMapPending(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    clMapWait();
  }
  assertEqual(clMapPending(), false, "still waiting");
}

Deno.test("the signon goes on once the map has arrived", async () => {
  const map = "maps/__late.bsp";
  await lazyMapCase(signonNaming(map), async ({ reliable, clock }) => {
    // Well past the last keepalive (connection_test's is at 1e6 s), as a
    // slow load gets, with the server last heard 6 s ago (under
    // net_messagetimeout): precaching sends a nop, and the signon goes on
    clock.now = 1e7;
    required(cls.netcon).lastMessageTime = clock.now - 6;
    await untilMapWaitEnds();

    assertEqual(cls.state, ca_connected, "client state");
    assertEqual(cl.worldmodel?.name, map, "world loaded");
    assertEqual(cls.signon, 1, "the held svc_signonnum was read");
    assertEqual(reliable.length, 1, "one keepalive in the 5 s");
    assertEqual(reliable[0].join(), String(clc_nop), "a clc_nop");
  }, async (dir) => {
    await Deno.mkdir(dir + "/maps");
    await Deno.writeFile(dir + "/" + map, writeMap(false, smallMap()));
  });
});

Deno.test("the level waits for the replacement images' sizes, with the rest of the signon", async () => {
  const map = "maps/__sized.bsp";
  const { clState } = await import("../../../../src/client/client_state.ts");
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 5));
  const sizes = Promise.withResolvers<void>();
  const calls: string[] = [];
  const saved = clState.clRenderer;
  clState.clRenderer = fakeViewRenderer({
    session: {
      externalSizesReady: () => (calls.push("sizes"), sizes.promise),
      cancelExternalSizes: () => calls.push("cancel"),
      newMap: () => calls.push("newMap"),
      warmup: () => calls.push("warmup"),
    },
  });
  try {
    await lazyMapCase(signonNaming(map), async () => {
      for (let i = 0; i < 200 && calls.length === 0; i++) {
        await sleep();
        clMapWait();
      }
      assertEqual(calls.join(), "sizes", "asked once the models are in");
      assertEqual(clMapPending(), true, "held");
      await sleep();
      assertEqual(clMapWait(), true, "no level to show yet");
      assertEqual(calls.join(), "sizes", "newMap waits");
      assertEqual(cls.signon, 0, "so does the rest of the signon");

      sizes.resolve();
      await untilMapWaitEnds();
      assertEqual(calls.join(), "sizes,newMap,warmup", "then the level");
      assertEqual(cls.signon, 1, "and the held svc_signonnum was read");
    }, async (dir) => {
      await Deno.mkdir(dir + "/maps");
      await Deno.writeFile(dir + "/" + map, writeMap(false, smallMap()));
    });
  } finally {
    clState.clRenderer = saved;
  }
});

Deno.test("a signon held for the replacement images' sizes ends with a newer level, and the sizes arriving later load nothing", async () => {
  const map = "maps/__sizedcancel.bsp";
  const { clState } = await import("../../../../src/client/client_state.ts");
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 5));
  const sizes = Promise.withResolvers<void>();
  const calls: string[] = [];
  const saved = clState.clRenderer;
  clState.clRenderer = fakeViewRenderer({
    session: {
      externalSizesReady: () => (calls.push("sizes"), sizes.promise),
      cancelExternalSizes: () => calls.push("cancel"),
      newMap: () => calls.push("newMap"),
      warmup: () => calls.push("warmup"),
    },
  });
  try {
    await lazyMapCase(signonNaming(map), async () => {
      for (let i = 0; i < 200 && calls.length === 0; i++) {
        await sleep();
        clMapWait();
      }
      assertEqual(clMapPending(), true, "held");
      clCancelMapWait();
      assertEqual(clMapPending(), false, "let go");
      sizes.resolve();
      await sleep();
      assertEqual(clMapWait(), false, "nothing to wait for");
      assertEqual(
        calls.join(),
        "sizes,cancel",
        "no level from the old signon, and the renderer told",
      );
    }, async (dir) => {
      await Deno.mkdir(dir + "/maps");
      await Deno.writeFile(dir + "/" + map, writeMap(false, smallMap()));
    });
  } finally {
    clState.clRenderer = saved;
  }
});

// A game client that only records the join failures it is told of
const failureClient = (failures: (JoinFailure | undefined)[]) =>
  fakeGameClient({
    connectionError: (_reason, failure) => failures.push(failure),
  });

Deno.test("a map of the server's name with more submodels than the server's is refused", async () => {
  const map = "maps/__other.bsp";
  const model: SyntheticModel = {
    mins: [-64, -64, -64],
    maxs: [64, 64, 64],
    origin: [0, 0, 0],
    headnode: [0, 0, 0, 0],
    visleafs: 1,
    firstface: 0,
    numfaces: 2,
  };
  await lazyMapCase(signonNaming(map), async () => {
    const failures: (JoinFailure | undefined)[] = [];
    const saved = gameClientState.client;
    gameClientState.client = failureClient(failures);
    clrRemember("rtc:ABCDEFGH");
    try {
      const error = await untilMapWaitEnds().then(() => null, (e) => e);
      expectHostError(
        () => {
          if (error !== null) throw error;
        },
        "The server has another " + map + ". It may run a mod you don't have.",
      );
      assertEqual(failures.length, 1, "the join's failure screen");
      assertEqual(failures[0]?.step, "data", "at the game data");
      assertEqual(failures[0]?.host, "rtc:ABCDEFGH", "what to join again");
    } finally {
      gameClientState.client = saved;
      clrRemember("local");
    }
  }, async (dir) => {
    await Deno.mkdir(dir + "/maps");
    await Deno.writeFile(
      dir + "/" + map,
      writeMap(false, { ...smallMap(), models: [model, model] }),
    );
  });
});

Deno.test("a stored pak is read for what a precache names, then let go", async () => {
  // over the 32k that keeps small models held
  const bsp = new Uint8Array(40000);
  bsp.set(new Uint8Array(writeMap(false, smallMap())));
  const [world, model, late] = ["od", "odmodel", "odlate"].map(
    (name) => "maps/__" + name + ".bsp",
  );
  await addStoredPak([[world, bsp], [model, bsp], [late, bsp]]);

  await lazyMapCase((m) => {
    writeHello(m, ICARO_REVISION, "quake", 4);
    msgWriteByte(m, GAME_DEATHMATCH);
    msgWriteString(m, "Stored");
    msgWriteString(m, world);
    msgWriteString(m, model); // a mod's map precached as a model
    msgWriteByte(m, 0);
    msgWriteString(m, "no/such.wav");
    msgWriteByte(m, 0);
  }, async () => {
    await untilMapWaitEnds();
    assertEqual(cl.modelPrecache[2]?.name, model, "the map as a model loaded");
    for (const name of [world, model]) {
      assertEqual(comFileUnfetched(name), true, name + " let go");
    }

    // a precache during the level
    szClear(msgState.netMessage);
    msgWriteByte(msgState.netMessage, svcdp_precache);
    msgWriteShort(msgState.netMessage, 3);
    msgWriteString(msgState.netMessage, late);
    clParseServerMessage();
    for (let i = 0; i < 200 && cl.modelPrecache[3] === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      comRunFetched(); // the next frame
    }
    assertEqual(cl.modelPrecache[3]?.name, late, "late model loaded");
  });
});

Deno.test("a newer serverinfo replaces the signon that waits", async () => {
  await lazyMapCase(
    signonNaming("maps/__lazy_first.bsp"),
    () => {
      szClear(net_framing.netMessage);
      signonNaming("maps/__lazy_second.bsp")(net_framing.netMessage);
      clParseServerMessage();

      assertEqual(cls.state, ca_connected, "client state");
      assertEqual(clMapPending(), true, "waiting for the second map");
      assertEqual(cls.signon, 0, "the first signon was discarded");
    },
  );
});

Deno.test("a map that can't be fetched ends the connection", async () => {
  await lazyMapCase(
    signonNaming("maps/__lazy_unfetchable.bsp"),
    async ({ sent }) => {
      // a local game, whatever room was joined before it, has no screen
      clrRemember("rtc:ABCDEFGH");
      clrRemember("local");
      const failures: (JoinFailure | undefined)[] = [];
      const saved = gameClientState.client;
      gameClientState.client = failureClient(failures);
      try {
        await untilMapWaitEnds();
      } finally {
        gameClientState.client = saved;
      }
      assertEqual(failures.length, 0, "no join to report");

      assertEqual(cls.state, ca_disconnected, "client state");
      assertEqual(sent[0][0], clc_disconnect, "clc_disconnect sent");
    },
  );
});

Deno.test("a level name keeps 127 characters, as in QuakeSpasm", async () => {
  const name = "x".repeat(140);
  await lazyMapCase((m) => {
    writeHello(m, ICARO_REVISION, "quake", 4);
    msgWriteByte(m, GAME_DEATHMATCH);
    msgWriteString(m, name);
    msgWriteString(m, "maps/__lazy_missing.bsp");
    msgWriteByte(m, 0);
    msgWriteByte(m, 0);
  }, () => {
    assertEqual(cl.levelname, name.slice(0, 127), "levelname");
  });
});

Deno.test("a message that ends where an index goes is a Host_Error", () => {
  const colormap = "CL_ParseUpdate: colormap -1";
  for (
    const [protocol, bytes, error] of [
      [15, [0x0c], "svc_lightstyle: cut message"],
      [15, [0x0d], "CL_ParseServerMessage: svc_updatename"],
      [15, [0x0e], "CL_ParseServerMessage: svc_updatefrags"],
      [15, [0x11], "CL_ParseServerMessage: svc_updatecolors"],
      [15, [0x81, 0x08, 0x02], colormap],
      [666, [0x81, 0x08, 0x02], colormap],
    ] as const
  ) {
    withServerBytes(
      protocol,
      bytes,
      () => expectHostError(() => clParseServerMessage(), error),
    );
  }
});

Deno.test("a demo's serverinfo names the FTE extensions of its stream; unknown ones are refused", () => {
  const FTE1 = 0x58455446;
  const FTE2 = 0x32455446;
  const hello = (...longs: number[]) => (m: SizeBufLike) => {
    msgWriteByte(m, svc_serverinfo);
    for (const long of longs) msgWriteLong(m, long);
  };
  inDemo(() => {
    expectServerinfoError(
      hello(FTE2, 0x16b),
      "Server returned FTE2 protocol extensions that are not supported (0x16b)",
    );
    expectServerinfoError(
      hello(FTE1, 0x1, FTE2, 0x6b),
      "Server returned FTE1 protocol extensions that are not supported (0x1)",
    );
  });
  // QSS's default demo masks: the protocol number follows and is read
  inDemo(() =>
    expectServerinfoError(
      hello(FTE1, 0x40000000, FTE2, 0x6b, 12345),
      "Server returned version 12345",
    )
  );
  // a server's stream is PROTOCOL_ICARO alone, so even known masks are
  // refused there
  for (const longs of [[FTE1, 0x40000000], [FTE2, 0x6b]]) {
    expectServerinfoError(
      hello(...longs, PROTOCOL_ICARO),
      "Server returned FTE protocol extensions, which only a demo may have",
    );
  }
});

Deno.test("a server's serverinfo or svc_version naming 15, 666 or 999 is refused; a demo's is read", () => {
  // a server's stream is on Icaro's reader (clEstablishConnection), whose
  // svc_version names 1015 alone; a demo's switches between the old readers
  for (const protocol of [PROTOCOL_VERSION, 666, 999]) {
    // a server's: the error an unknown version gets
    expectServerinfoError(
      (m) => {
        msgWriteByte(m, svc_serverinfo);
        msgWriteLong(m, protocol);
      },
      "Server returned version " + protocol + ", not " + PROTOCOL_ICARO,
    );
    expectServerinfoError(
      (m) => {
        msgWriteByte(m, svc_version);
        msgWriteLong(m, protocol);
      },
      "CL_ParseServerMessage: Server is protocol " + protocol +
        " instead of " + PROTOCOL_ICARO,
      () => assertEqual(cl.protocol, PROTOCOL_ICARO, "reader kept"),
    );

    // a demo's: read on to the next check (here maxclients 0)
    inDemo(() =>
      expectServerinfoError(
        (m) => {
          msgWriteByte(m, svc_serverinfo);
          msgWriteLong(m, protocol);
          if (protocol === 999) msgWriteLong(m, 0); // protocol flags
          msgWriteByte(m, 0); // maxclients
        },
        "Bad maxclients (0) from server",
      )
    );
    inDemo(() =>
      withServerMessage(
        (m) => {
          msgWriteByte(m, svc_version);
          msgWriteLong(m, protocol);
        },
        () => {
          try {
            assert(clSetProtocol(protocol === 666 ? 999 : 666, 0), "reader");
            clParseServerMessage();
            assertEqual(cl.protocol, protocol, "svc_version read");
          } finally {
            clSetProtocol(PROTOCOL_ICARO, 0);
          }
        },
      )
    );
  }
});

Deno.test("a 1015 serverinfo without the hello is refused", () => {
  expectServerinfoError(
    (m) => {
      msgWriteByte(m, svc_serverinfo);
      msgWriteLong(m, PROTOCOL_ICARO);
      msgWriteByte(m, 4); // not the marker
    },
    "Server sent no Icaro hello. Update the client.",
  );
});

Deno.test("a hello with 255 maxclients, QSS's most, gets as many slots", () => {
  // a map that is no maps/*.bsp stops the parse before anything is loaded
  const saved = { maxclients: cl.maxclients, scores: cl.scores };
  try {
    expectServerinfoError(
      (m) => {
        writeHello(m, ICARO_REVISION, "quake", 255);
        msgWriteByte(m, 0); // gametype
        msgWriteString(m, ""); // level name
        msgWriteString(m, "nomap"); // the map
        msgWriteString(m, ""); // end of models
        msgWriteString(m, ""); // end of sounds
      },
      "Bad map name",
      () => {
        assertEqual(cl.maxclients, 255, "maxclients");
        assertEqual(cl.scores.length, 255, "scoreboard slots");
      },
    );
  } finally {
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
  }
});

type Fuzz = typeof import("../../../support/fuzz.ts");
type ProtocolDefs = typeof import("../../../../src/games/shared/protocol.ts");
/** A protocol number's name, its `svc_*` commands among them */
type NumberName = {
  [K in keyof ProtocolDefs]: ProtocolDefs[K] extends number ? K : never;
}[keyof ProtocolDefs];
type Field = (m: SizeBufLike) => void;

/**
 * The command corpus for `protocol` (see FZ_Case), written for the coordinate
 * and angle layout that `flags` gives it
 */
function serverCorpus(
  fuzz: Fuzz,
  protocol: number,
  flags: number,
  defs: ProtocolDefs,
) {
  const icaro = protocol === PROTOCOL_ICARO;
  const int32 = (flags & defs.PRFL_INT32COORD) !== 0;
  const shortAngle = (flags & defs.PRFL_SHORTANGLE) !== 0;

  const byte = (v: number): Field => (m) => msgWriteByte(m, v);
  const short = (v: number): Field => (m) => msgWriteShort(m, v);
  const long = (v: number): Field => (m) => msgWriteLong(m, v);
  const text = (v: string): Field => (m) => msgWriteString(m, v);
  const float = (v: number): Field => (m) => msgIo.msgWriteFloat(m, v);
  const coord = icaro ? float(64) : int32 ? long(64 * 16) : short(64 * 8);
  const coord3 = [coord, coord, coord];
  const angle = shortAngle || icaro ? short(8192) : byte(32);
  const angle3 = [angle, angle, angle];
  const command = (...fields: (Field | Field[])[]): Uint8Array =>
    fuzz.FZ_Bytes((m: SizeBufLike) =>
      fields.flat().forEach((field) => field(m))
    );
  const svc = (name: NumberName, ...fields: (Field | Field[])[]) =>
    command(byte(defs[name]), ...fields);

  const baseline = [byte(1), byte(0), byte(0), byte(0)];
  for (let i = 0; i < 3; i++) baseline.push(coord, angle);
  // Icaro's server sets B_LARGEMODEL, B_LARGEFRAME and B_ALPHA in its *2
  // messages
  const bits = byte(icaro ? 7 : 0);
  const baseline2 = icaro ?
    [short(1), short(0), ...baseline.slice(2), byte(255)] :
    baseline;

  const commands = [
    svc("svc_nop"),
    svc("svc_time", float(2)),
    svc("svc_print", text("fuzz\n")),
    svc("svc_centerprint", text("fuzz")),
    svc("svc_stufftext", text("name fuzz\n")),
    svc("svc_setview", short(1)),
    svc("svc_setangle", angle3),
    svc("svc_lightstyle", byte(3), text("amza")),
    svc("svc_lightstyle", byte(255), text("m")),
    svc("svc_sound", byte(3), byte(200), byte(64), short(8), byte(1), coord3),
    svc("svc_stopsound", short(8)),
    ...(icaro ?
      [
        svc("svc_icaro_stopsound", short(8), byte(1)),
        command(byte(143), byte(64), short(1), coord3), // U_QC_CAMERA
      ] :
      []),
    svc("svc_updatename", byte(0), text("fuzz")),
    svc("svc_updatefrags", byte(0), short(3)),
    svc("svc_updatecolors", byte(0), byte(0x4d)),
    svc("svc_updatestat", byte(3), long(100)),
    svc("svc_particle", coord3, byte(1), byte(2), byte(3), byte(20), byte(73)),
    svc("svc_damage", byte(5), byte(10), coord3),
    svc("svc_temp_entity", byte(defs.TE_EXPLOSION), coord3),
    svc("svc_temp_entity", byte(defs.TE_EXPLOSION2), coord3, byte(1), byte(8)),
    svc("svc_setpause", byte(1)),
    svc("svc_killedmonster"),
    svc("svc_foundsecret"),
    svc("svc_spawnbaseline", short(5), baseline),
    svc("svc_spawnstatic", baseline),
    svc("svc_spawnstaticsound", coord3, byte(1), byte(255), byte(64)),
    svc("svc_cdtrack", byte(2), byte(2)),
    svc("svc_intermission"),
    svc("svc_finale", text("fuzz")),
    svc("svc_cutscene", text("fuzz")),
    svc("svc_achievement", text("ACH_FUZZ")),
    svc("svc_localsound", byte(0), byte(1)),
  ];
  // Icaro's svc_version carries its hello, which serverinfo covers
  if (!icaro) commands.push(svc("svc_version", long(protocol)));
  if (!icaro) {
    commands.push(
      svc("svcdp_precache", short(0x4001), text("fuzz")),
      svc("svcdp_pointparticles", short(1), coord3, coord3, short(2)),
      svc("svcdp_pointparticles1", short(1), coord3),
      svc("svcdp_trailparticles", short(1), short(1), coord3, coord3),
    );
  }
  // every protocol reads Nehahra's pictures and FitzQuake's svcs 37, 40 and 41
  commands.push(
    svc("svcdp_showpic", text("a"), text("b"), byte(1), byte(2)),
    svc("svcdp_hidepic", text("a")),
    svc("svc_skybox", text("fuzz")),
    svc("svc_bf"),
    svc("svc_fog", byte(20), byte(80), byte(80), byte(80), short(100)),
  );
  // every protocol reads the *2 messages
  commands.push(
    svc("svc_spawnbaseline2", short(6), bits, baseline2),
    svc("svc_spawnstatic2", bits, baseline2),
    svc("svc_spawnstaticsound2", coord3, short(1), byte(255), byte(64)),
  );
  if (icaro) {
    commands.push(
      // revision 21: the fields that differ from the defaults, in bit order
      svc(
        "svc_clientdata",
        short(defs.SU_HEALTH | defs.SU_ITEMS),
        short(100),
        long(1),
      ),
      svc("svc_serversequence", long(9), byte(0)),
      svc("svc_packetentities", short(0)),
      svc("svc_playerinfo", byte(0), short(defs.PF_FRAME), short(3)),
      svc("svc_icaro_ext", short(0x7ff0), short(3), byte(1), byte(2), byte(3)),
    );
  } else {
    // bits 0: only the fields that are always sent
    commands.push(svc(
      "svc_clientdata",
      [short(0), long(1), short(100), byte(25)],
      [byte(25), byte(0), byte(0), byte(0), byte(1)],
    ));
    // fast updates: entity 2, then entity 3 with U_ORIGIN1 (bit 1)
    commands.push(command(byte(0x80), byte(2)));
    commands.push(command(byte(0x82), byte(3), coord));
  }

  const bad = [
    svc("svc_disconnect"),
    svc("svc_version", long(12345)),
    svc("svc_serverinfo", long(12345)),
    svc("svc_updatename", byte(1), text("fuzz")),
    svc("svc_updatefrags", byte(255), short(0)),
    svc("svc_updatecolors", byte(16), byte(0)),
    svc("svc_signonnum", byte(0)),
    svc("svc_spawnbaseline", short(-1), baseline),
    svc("svc_spawnbaseline", short(32000), baseline),
    svc("svc_temp_entity", byte(255)),
    svc("svc_sound", byte(8), short(-1), byte(0), byte(1), coord3),
  ];
  if (icaro) {
    bad.push(
      svc("svc_icaro_ext", short(1), short(1)),
      svc("svc_icaro_ext", short(3), short(-1), byte(0)),
    );
  }

  const numbers = new Set(
    Object.entries(defs).filter(([name]) => /^svc(dp)?_/.test(name))
      .map(([, value]) => value),
  );
  numbers.delete(0); // svc_bad
  const opcodes: number[] = [];
  for (let i = 0; i < (icaro ? 256 : 128); i++) {
    if (!numbers.has(i)) opcodes.push(i);
  }
  const captured: Uint8Array[] = [];
  return { commands, bad, opcodes, captured };
}

/** The level's models, sounds and world */
type Level = Pick<
  typeof cl,
  "modelPrecache" | "soundPrecache" | "worldmodel"
>;

let fuzzSession: Promise<{ captured: Uint8Array[]; level: Level }> | null =
  null;

/**
 * Runs the base's start map once, keeps what the server sent the client, and
 * disconnects, so that a hostError has no server to shut down
 */
function fuzzClient() {
  fuzzSession ??= (async () => {
    const { TD_WithBasePak } = await import("../../../support/test_data.ts");
    const { headlessFrame, headlessInit, headlessMap, headlessServerWorker } =
      await import("../../../../apps/headless/host.ts");
    const { frames } = await import("../../../support/worker_frames.ts");
    const { contentGame } = await import(
      "../../../../src/games/client_registry.ts"
    );
    const { cbufAddText } = await import("../../../../src/console/cmd.ts");
    const quiet = (await import("../../../support/fuzz.ts")).FZ_Quiet();
    const captured: Uint8Array[] = [];
    await TD_WithBasePak((pak: string) =>
      headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
    );
    const serverWorker = headlessServerWorker();
    assertExists(serverWorker, "the server runs in its Worker");
    globalThis.addEventListener("unload", () => serverWorker.stop());
    const loop = net.netDrivers[0]; // netInit fills it
    const get = loop.qGetMessage;
    try {
      loop.qGetMessage = (sock) => {
        const ret = get.call(loop, sock);
        if (ret > 0 && sock === cls.netcon) {
          const m = net_framing.netMessage;
          captured.push(m.data.slice(0, m.cursize));
        }
        return ret;
      };
      await headlessMap("next");
      await frames(30);
      const level = {
        modelPrecache: cl.modelPrecache.slice(),
        soundPrecache: cl.soundPrecache.slice(),
        worldmodel: cl.worldmodel,
      };
      cbufAddText("disconnect\n");
      headlessFrame();
      return { captured, level };
    } finally {
      loop.qGetMessage = get;
      quiet();
    }
  })();
  return fuzzSession;
}

/**
 * A whole serverinfo as `protocol`'s servers write it, naming the first few of
 * the level's models and sounds, to be mutated
 */
function serverinfo(
  fuzz: Fuzz,
  protocol: number,
  flags: number,
  level: Level,
  defs: ProtocolDefs,
): Uint8Array {
  return fuzz.FZ_Bytes((m: SizeBufLike) => {
    msgWriteByte(m, svc_serverinfo);
    msgWriteLong(m, protocol);
    if (protocol === defs.PROTOCOL_RMQ) msgWriteLong(m, flags);
    if (protocol === PROTOCOL_ICARO) {
      msgWriteByte(m, 0); // marker
      msgWriteShort(m, ICARO_REVISION);
      msgWriteString(m, "quake");
      msgWriteLong(m, 0); // csprogs hash
      msgWriteLong(m, 0); // csprogs size
    }
    msgWriteByte(m, 1); // maxclients
    msgWriteByte(m, 0); // gametype
    msgWriteString(m, "fuzz");
    for (const list of [level.modelPrecache, level.soundPrecache]) {
      for (const entry of list.slice(1, 4)) {
        if (entry === null) break;
        msgWriteString(m, entry.name);
      }
      msgWriteByte(m, 0);
    }
  });
}

/**
 * Fuzzes the reader of `protocol`, once with each of the protocol flags in
 * `flagList`
 */
async function fuzzServerMessages(
  protocol: number,
  flagList: number[],
  count: number,
) {
  const fuzz = await import("../../../support/fuzz.ts");
  const { captured, level } = await fuzzClient();
  const defs = await import("../../../../src/games/shared/protocol.ts");
  const { clClearState } = await import("../../../../src/client/connection.ts");
  const { SIGNONS } = await import("../../../../src/host/client_port.ts");

  const savedDemoplayback = cls.demoplayback;
  const quiet = fuzz.FZ_Quiet();
  const guard = fuzz.FZ_BoundReads(msgState);
  let sock: NetSocket | null = null;
  let dirty = true;

  /** The client as it is in a level on a remote server */
  function connect() {
    // as after a real drop, a refused message leaves nothing behind;
    // clClearState takes about 1 ms, so the cases the client read share it
    if (dirty) clClearState();
    dirty = false;
    clClearStuffText();
    cl.numStatics = 0;
    cl.modelPrecache.splice(0, Infinity, ...level.modelPrecache);
    cl.soundPrecache.splice(0, Infinity, ...level.soundPrecache);
    cl.worldmodel = level.worldmodel;
    cl.maxclients = 1;
    cl.scores = [new client.Scoreboard()];
    cl.viewentity = 1;
    if (sock === null || sock.disconnected) {
      // clDisconnect closes it
      sock = openSocket({ driver: net.MAX_NET_DRIVERS - 1, address: "fuzz" });
    }
    cls.state = ca_connected;
    cls.netcon = sock;
    cls.signon = SIGNONS;
    cls.demonum = -1;
    szClear(cls.message);
  }

  // The clock stands still: the fuzz socket never hears from its driver, so by
  // the wall clock netGetMessage times it out (net_messagetimeout) once a
  // slow run has been going that long, in clKeepaliveMessage
  sysSetClockOverride(() => 1);

  const savedDriver = net.netDrivers[net.MAX_NET_DRIVERS - 1];
  net.netDrivers[net.MAX_NET_DRIVERS - 1] = fakeNetDriver({
    // clKeepaliveMessage reads and writes while a serverinfo loads
    qGetMessage: () => 0,
    canSendMessage: () => true,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    close() {},
  });

  /** Parses `bytes`; returns what refused it, or null */
  function parse(bytes: Uint8Array, flags: number): string | null {
    guard.reset();
    connect();
    // 15, 666 and 999 come only from a demo (clStreamReader)
    cls.demoplayback = protocol !== PROTOCOL_ICARO;
    assert(clSetProtocol(protocol, flags), "unknown protocol");
    szClear(net_framing.netMessage);
    sizebuf.szWrite(net_framing.netMessage, bytes, bytes.length);
    try {
      clParseServerMessage();
    } catch (e) {
      // what _Host_Frame catches; anything else would escape the frame
      if (!(e instanceof Error)) throw e;
      if (!/^Host_(Error|EndGame):/.test(e.message)) throw e;
      assertEqual(cls.state, ca_disconnected, "still connected after: " + e);
      return e.message;
    }
    return null;
  }

  try {
    msgState.netMessage = net_framing.netMessage;
    for (const flags of flagList) {
      const corpus = serverCorpus(fuzz, protocol, flags, defs);
      // every command has to be one the client reads to the end, or
      // "truncated" and "opcode" cases could pass for the wrong reason
      for (const bytes of corpus.commands) {
        const error = parse(bytes, flags);
        assertEqual(error, null, "valid command " + bytes);
        assertEqual(msgState.msgReadCount, bytes.length, "read " + bytes);
        assertEqual(msgState.msgBadRead, true, "stopped early " + bytes);
      }
      const info = serverinfo(fuzz, protocol, flags, level, defs);
      assertEqual(parse(info, flags), null, "valid serverinfo");
      assertEqual(msgState.msgReadCount, info.length, "read serverinfo");
      dirty = true;
      // the server writes only Icaro, so only its reader has captures; each
      // reader's serverinfo is a third of what it mutates whole
      const wire = protocol === PROTOCOL_ICARO ? captured : corpus.commands;
      corpus.captured = [...wire, ...Array(wire.length >> 1).fill(info)];

      let refused = 0;
      let read = 0;
      fuzz.FZ_Run(
        { count, corpus },
        (c: { bytes: Uint8Array; mustFail: boolean }) => {
          const error = parse(c.bytes, flags);
          dirty = error !== null;
          if (dirty) refused++;
          else {
            assert(!c.mustFail, "the bad message was accepted");
            read++;
          }
        },
      );
      assert(
        refused > count / 3 && read > count / 20,
        `refused ${refused}, read ${read}`,
      );
    }
  } finally {
    sysSetClockOverride(null);
    guard.restore();
    quiet();
    net.netDrivers[net.MAX_NET_DRIVERS - 1] = savedDriver;
    clSetProtocol(PROTOCOL_ICARO, 0);
    cls.demoplayback = savedDemoplayback;
  }
}

const fuzzName = (protocol: number | string) =>
  `fuzzed server messages under protocol ${protocol} never escape the ` +
  "frame, and a bad one disconnects";

Deno.test(fuzzName("PROTOCOL_ICARO"), async () => {
  await fuzzServerMessages(PROTOCOL_ICARO, [0], 2000);
});

Deno.test(fuzzName(15), async () => {
  await fuzzServerMessages(PROTOCOL_VERSION, [0], 1500);
});

Deno.test(fuzzName(666), async () => {
  await fuzzServerMessages(666, [0], 1500);
});

Deno.test(fuzzName(999), async () => {
  const { PRFL_INT32COORD, PRFL_SHORTANGLE } = await import(
    "../../../../src/games/shared/protocol.ts"
  );
  await fuzzServerMessages(
    999,
    [0, PRFL_INT32COORD | PRFL_SHORTANGLE],
    750,
  );
});
