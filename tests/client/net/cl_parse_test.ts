// cl_parse.ts: server messages (achievements, lazily loaded maps).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { openSocket, useSockets } from "../../support/net_sockets.ts";
import { MSG_COORD_INT32_8, msgState } from "../../../src/net/msg_state.ts";
import { withSound } from "../../support/fake_audio.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const {
  clCancelMapWait,
  clMapPending,
  clMapWait,
  clParseServerMessage,
  clSetProtocol,
} = await import("../../../src/client/net/parse/message.ts");
const { clParseStaticSound } = await import(
  "../../../src/client/net/parse/effects.ts"
);
const { clIcaro } = await import("../../../src/client/net/parse/state.ts");
const { clClearStuffText } = await import(
  "../../../src/client/net/parse/stufftext.ts"
);
const { clEntityNum } = await import("../../../src/client/slots.ts");
const { cl, cls } = await import("../../../src/client/session.ts");
const { ca_connected, ca_disconnected } = await import(
  "../../../src/host/client_port.ts"
);
const net = await import("../../../src/net/socket.ts");
const net_framing = await import("../../../src/net/framing.ts");
const { smallMap, writeMap } = await import(
  "../../../tools/formats/synthetic_bsp.js"
);
const sizebuf = await import("../../../src/net/sizebuf.ts");
const msg = await import("../../../src/net/msg.ts");
const msgIo = await import("../../../src/net/msg_io.ts");
const print = await import("../../../src/console/print.ts");
const engine_defs = await import("../../../src/sim/engine_defs.ts");
const protocol_defs = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { TC_BindClient, TC_InitClMain } = await import(
  "../../support/client_bind.ts"
);
await TC_InitClMain();
const { svSendServerinfo } = await import(
  "../../../src/server/sv_main.ts"
);
const { Client, sv, svs } = await import("../../../src/server/state.ts");
const { serverState } = await import("../../support/server_state.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
await import("../../support/client_calls.ts");
const { szAlloc } = await import("../../../src/net/sizebuf.ts");
const { comSetLooseFileBasePath } = await import(
  "../../../src/fs/game_files.ts"
);
const {
  PROTOCOL_ICARO,
  PROTOCOL_VERSION,
  GAME_DEATHMATCH,
  svc_serverinfo,
  svc_signonnum,
  clc_disconnect,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_LERPFINISH,
  ICARO_REVISION,
} = await import("../../../src/games/shared/protocol.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const { sysSetClockOverride } = await import("../../../src/platform/sys.ts");

const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong, msgWriteString } = msgIo;

const { svc_achievement, svc_updatestat } = await import(
  "../../../src/games/shared/protocol.ts"
);

const defs = await import("../../../src/games/shared/protocol.ts");

const { STAT_TOTALSECRETS } = await import(
  "../../../src/games/quake/constants.ts"
);

Deno.test("svc_achievement is read and ignored, and the next message still parses", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedStat = cl.stats[STAT_TOTALSECRETS];

  try {
    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(256);
    net_framing.netMessage.maxsize = 256;
    szClear(net_framing.netMessage);

    // multi_trigger on a secret: the achievement, then a stat update
    assertEqual(svc_achievement, 52, "svc_achievement number");
    msgWriteByte(net_framing.netMessage, svc_achievement);
    msgWriteString(net_framing.netMessage, "ACH_FIND_SECRET");
    msgWriteByte(net_framing.netMessage, svc_updatestat);
    msgWriteByte(net_framing.netMessage, STAT_TOTALSECRETS);
    msgWriteLong(net_framing.netMessage, 7);
    cl.stats[STAT_TOTALSECRETS] = 0;

    clParseServerMessage();

    assertEqual(cl.stats[STAT_TOTALSECRETS], 7, "stat after the achievement");
  } finally {
    cl.stats[STAT_TOTALSECRETS] = savedStat;
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
  }
});

/**
 * Connects the client over a fake driver, parses the message `write` puts in
 * netMessage and checks that the client stayed connected to wait for the
 * map. Then runs `check({ sent })` and restores the state it touched.
 */
async function lazyMapCase(write, check, prepare = null) {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const restoreSockets = useSockets(1);
  const saved = {
    state: cls.state,
    netcon: cls.netcon,
    signon: cls.signon,
    demonum: cls.demonum,
    demoplayback: cls.demoplayback,
  };
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedClientMessage = {
    data: cls.message.data,
    maxsize: cls.message.maxsize,
  };
  const tempDir = await Deno.makeTempDir();
  if (prepare !== null) await prepare(tempDir);

  const sent = [];
  let closes = 0;
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    sendUnreliableMessage(_sock, data) {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    close() {
      closes++;
    },
    // nothing from the server while the level loads (CL_KeepaliveMessage)
    qGetMessage() {
      return 0;
    },
  };

  try {
    const sock = openSocket({
      driver: FAKE_DRIVER,
      address: "wts://127.0.0.1:4434",
    });

    // Connected to a remote server, as hostConnectF leaves it.
    cls.state = ca_connected;
    cls.netcon = sock;
    cls.signon = 0;
    cls.demonum = -1;
    cls.demoplayback = false;
    szAlloc(cls.message, 1024); // clInit allocates it
    comSetLooseFileBasePath(tempDir + "/");

    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;
    szClear(net_framing.netMessage);
    write(net_framing.netMessage);

    clParseServerMessage();

    assertEqual(cls.state, ca_connected, "client state");
    assertEqual(closes, 0, "NET_Close calls");
    assertEqual(sent.length, 0, "unreliable messages sent");
    assertEqual(clMapPending(), true, "waiting for the map");
    // The rest of the message (signon 1) is held: no "prespawn" queued yet
    assertEqual(cls.message.cursize, 0, "queued client message bytes");

    await check({ sent });
  } finally {
    // a case that still waits for its map: let the fetch settle, then drop it
    await new Promise((resolve) => setTimeout(resolve, 50));
    clCancelMapWait();
    net.netDrivers[FAKE_DRIVER] = savedDriver;
    restoreSockets();
    cls.state = saved.state;
    cls.netcon = saved.netcon;
    cls.signon = saved.signon;
    cls.demonum = saved.demonum;
    cls.demoplayback = saved.demoplayback;
    cls.message.data = savedClientMessage.data;
    cls.message.maxsize = savedClientMessage.maxsize;
    szClear(cls.message);
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
    comSetLooseFileBasePath("static/");
    await Deno.remove(tempDir, { recursive: true });
  }
}

Deno.test("a missing map is fetched without leaving the server", async () => {
  // svSendServerinfo's layout: the serverinfo, then signon 1 in the same
  // message (here NetQuake 15's, with no hello)
  await lazyMapCase((m) => {
    msgWriteByte(m, svc_serverinfo);
    msgWriteLong(m, PROTOCOL_VERSION);
    msgWriteByte(m, 4);
    msgWriteByte(m, GAME_DEATHMATCH);
    msgWriteString(m, "Lazy test");
    msgWriteString(m, "maps/__lazy_missing.bsp");
    msgWriteString(m, "progs/player.mdl");
    msgWriteByte(m, 0);
    msgWriteByte(m, 0);
    msgWriteByte(m, svc_signonnum);
    msgWriteByte(m, 1);
  }, () => {
    assertEqual(cl.protocol, PROTOCOL_VERSION, "protocol");
    assertEqual(cl.maxclients, 4, "maxclients");
    assertEqual(cl.levelname, "Lazy test", "levelname");
  });
});

/** A NetQuake 15 signon naming map: serverinfo, then svc_signonnum 1 */
const signonNaming = (map) => (m) => {
  msgWriteByte(m, svc_serverinfo);
  msgWriteLong(m, PROTOCOL_VERSION);
  msgWriteByte(m, 4);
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
  await lazyMapCase(signonNaming(map), async () => {
    await untilMapWaitEnds();

    assertEqual(cls.state, ca_connected, "client state");
    assertEqual(cl.worldmodel?.name, map, "world loaded");
    assertEqual(cls.signon, 1, "the held svc_signonnum was read");
  }, async (dir) => {
    await Deno.mkdir(dir + "/maps");
    await Deno.writeFile(dir + "/" + map, writeMap(false, smallMap()));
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
      await untilMapWaitEnds();

      assertEqual(cls.state, ca_disconnected, "client state");
      assertEqual(sent[0][0], clc_disconnect, "clc_disconnect sent");
    },
  );
});

Deno.test("a level name keeps 127 characters, as in QuakeSpasm", async () => {
  const name = "x".repeat(140);
  await lazyMapCase((m) => {
    msgWriteByte(m, svc_serverinfo);
    msgWriteLong(m, PROTOCOL_VERSION);
    msgWriteByte(m, 4);
    msgWriteByte(m, GAME_DEATHMATCH);
    msgWriteString(m, name);
    msgWriteString(m, "maps/__lazy_missing.bsp");
    msgWriteByte(m, 0);
    msgWriteByte(m, 0);
  }, () => {
    assertEqual(cl.levelname, name.slice(0, 127), "levelname");
  });
});

// The server's own serverinfo, versioned hello included (protocol.ts), read
// by the client up to the map fetch.
Deno.test("the client reads SV_SendServerinfo's versioned hello", async () => {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    edicts: sv.edicts,
    models: sv.modelPrecache,
    sounds: sv.soundPrecache,
    game: serverState.game,
  };
  const client = new Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  try {
    serverState.game = quakeGame;
    TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
    svs.maxclients = 3;
    svs.clients = [client];
    sv.edicts = [{ v: { message: -1, sounds: 2 } }];
    sv.modelPrecache = [null, "maps/__lazy_missing.bsp", "progs/player.mdl"];
    sv.soundPrecache = [null, "weapons/r_exp3.wav"];
    svSendServerinfo(client);

    await lazyMapCase((m) => {
      sizebuf.szWrite(
        m,
        client.message.data.subarray(0, client.message.cursize),
        client.message.cursize,
      );
    }, () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(clIcaro.game, "quake", "game profile");
      assertEqual(clIcaro.required.length, 0, "required words");
      assertEqual(clIcaro.optional.length, 1, "optional words");
      assertEqual(
        clIcaro.optional[0],
        ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS,
        "lerpfinish and effects",
      );
      assertEqual(cl.maxclients, 3, "maxclients after the hello");
      assertEqual(cl.gametype, 0, "gametype (coop)");
    });
  } finally {
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.edicts = saved.edicts;
    sv.modelPrecache = saved.models;
    sv.soundPrecache = saved.sounds;
    serverState.game = saved.game;
  }
});

const { clParseClientdata } = await import(
  "../../../src/client/net/parse/clientdata.ts"
);

Deno.test("svc_clientdata stops pitch drift during signon", () => {
  const saved = {
    signon: cls.signon,
    nodrift: cl.nodrift,
    laststop: cl.laststop,
    pitchvel: cl.pitchvel,
    time: cl.time,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    onground: cl.onground,
    inwater: cl.inwater,
    stats: Int32Array.from(cl.stats),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;

    for (
      const [signon, drifting] of [[2, false], [client_host.SIGNONS, true]]
    ) {
      cls.signon = signon;
      cl.time = 3;
      cl.laststop = 0;
      cl.nodrift = false;
      cl.pitchvel = 10;
      // bits 0: items, health, ammo, four ammo counts and the weapon
      net_framing.netMessage.cursize = 16;
      net_framing.netMessage.data.fill(0);
      msg.msgBeginReading();

      clParseClientdata(0);

      assertEqual(cl.nodrift, !drifting, "nodrift at signon " + signon);
      assertEqual(
        cl.laststop,
        drifting ? 0 : 3,
        "laststop at signon " + signon,
      );
    }
  } finally {
    cls.signon = saved.signon;
    cl.nodrift = saved.nodrift;
    cl.laststop = saved.laststop;
    cl.pitchvel = saved.pitchvel;
    cl.time = saved.time;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.onground = saved.onground;
    cl.inwater = saved.inwater;
    cl.stats.set(saved.stats);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

Deno.test("svc_clientdata sets the view height and ideal pitch stats a client program reads", () => {
  const saved = {
    signon: cls.signon,
    viewheight: cl.viewheight,
    idealpitch: cl.idealpitch,
    items: cl.items,
    stats: Int32Array.from(cl.stats),
    statsf: Float32Array.from(cl.statsf),
    punch: Float32Array.from(cl.punchangle),
    mvel0: Float32Array.from(cl.mvelocity[0]),
    mvel1: Float32Array.from(cl.mvelocity[1]),
    message: {
      data: net_framing.netMessage.data,
      maxsize: net_framing.netMessage.maxsize,
      cursize: net_framing.netMessage.cursize,
    },
    commonMessage: msgState.netMessage,
  };

  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cls.signon = client_host.SIGNONS;
    const parse = (bytes, bits) => {
      net_framing.netMessage.data.fill(0);
      net_framing.netMessage.data.set(bytes);
      net_framing.netMessage.cursize = 32;
      msg.msgBeginReading();
      clParseClientdata(bits);
    };

    parse([17, 5], protocol_defs.SU_VIEWHEIGHT | protocol_defs.SU_IDEALPITCH);
    assertEqual(cl.viewheight, 17, "viewheight");
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 17, "stat");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 17, "float stat");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 5, "idealpitch stat");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 5, "float stat");

    parse([], 0);
    assertEqual(cl.stats[engine_defs.STAT_VIEWHEIGHT], 22, "the default");
    assertEqual(cl.statsf[engine_defs.STAT_VIEWHEIGHT], 22, "the default f");
    assertEqual(cl.stats[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch");
    assertEqual(cl.statsf[engine_defs.STAT_IDEALPITCH], 0, "no ideal pitch f");
  } finally {
    cls.signon = saved.signon;
    cl.viewheight = saved.viewheight;
    cl.idealpitch = saved.idealpitch;
    cl.items = saved.items;
    cl.stats.set(saved.stats);
    cl.statsf.set(saved.statsf);
    cl.punchangle.set(saved.punch);
    cl.mvelocity[0].set(saved.mvel0);
    cl.mvelocity[1].set(saved.mvel1);
    net_framing.netMessage.data = saved.message.data;
    net_framing.netMessage.maxsize = saved.message.maxsize;
    net_framing.netMessage.cursize = saved.message.cursize;
    msgState.netMessage = saved.commonMessage;
  }
});

const { svc_lightstyle } = await import(
  "../../../src/games/shared/protocol.ts"
);

const { msgWriteShort } = msgIo;
const { entAlphaEncode } = await import(
  "../../../src/sim/engine_defs.ts"
);

function expectHostError(fn, prefix) {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }

  assertEqual(
    thrown !== null && thrown.message.startsWith("Host_Error: " + prefix),
    true,
    "Host_Error " + prefix + " (got " +
      (thrown === null ? "nothing" : thrown.message) + ")",
  );
}

// Runs fn with netMessage holding the bytes write() puts there.
function withServerMessage(write, fn) {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommon = msgState.netMessage;
  try {
    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;
    szClear(net_framing.netMessage);
    write(net_framing.netMessage);
    fn();
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = savedCommon;
  }
}

Deno.test("CL_EntityNum rejects a negative entity number", () => {
  expectHostError(
    () => clEntityNum(-1),
    "CL_EntityNum: -1 is an invalid number",
  );
});

Deno.test("svc_lightstyle stores a style past 63", () => {
  const map = client.clLightstyle[255].map;
  try {
    withServerMessage(
      (m) => {
        msgWriteByte(m, svc_lightstyle);
        msgWriteByte(m, 255);
        msgWriteString(m, "mz");
      },
      () => clParseServerMessage(),
    );
    assertEqual(client.clLightstyle[255].map, "mz", "map");
    assertEqual(client.clLightstyle[255].length, 2, "length");
  } finally {
    client.clLightstyle[255].map = map;
    client.clLightstyle[255].length = map.length;
  }
});

Deno.test("a bad svc_updatestat index is a Host_Error", () => {
  const savedState = cls.state;
  try {
    // every byte is a stat (MAX_CL_STATS 256), so only a cut message is bad
    withServerMessage(
      (m) => {
        msgWriteByte(m, svc_updatestat);
      },
      () =>
        expectHostError(
          () => clParseServerMessage(),
          "svc_updatestat: -1 is invalid",
        ),
    );
  } finally {
    cls.state = savedState;
  }
});

/** Parses `bytes` under `protocol`, then restores what the parse touched */
function withServerBytes(protocol, bytes, fn) {
  const saved = {
    state: cls.state,
    viewentity: cl.viewentity,
    playerentity: cl.playerentity,
  };
  try {
    assert(clSetProtocol(protocol, 0), "unknown protocol");
    withServerMessage(
      (m) => sizebuf.szWrite(m, new Uint8Array(bytes), bytes.length),
      fn,
    );
  } finally {
    clSetProtocol(PROTOCOL_ICARO, 0);
    cls.state = saved.state;
    cl.viewentity = saved.viewentity;
    cl.playerentity = saved.playerentity;
  }
}

Deno.test("stat 15 is the items outside PROTOCOL_ICARO", () => {
  const ping = cl.serverPing;
  const items = cl.stats[15];
  try {
    // svc_updatestat 15, 4097
    withServerBytes(15, [3, 15, 1, 16, 0, 0], () => {
      cl.serverPing = 0;
      clParseServerMessage();
      assertEqual(cl.stats[15], 4097, "stats[15]");
      assertEqual(cl.serverPing, 0, "server_ping");
    });
  } finally {
    cl.serverPing = ping;
    cl.stats[15] = items;
  }
});

Deno.test("a static entity past 4096 is added, not an error", () => {
  const numStatics = cl.numStatics;
  const length = client.clStaticEntities.length;
  try {
    cl.numStatics = length;
    // svc_spawnstatic: model, frame, colormap, skin, then 3 coord/angle pairs
    withServerBytes(15, [20, 0, 0, 0, 0, ...new Array(9).fill(0)], () => {
      clParseServerMessage();
      assertEqual(cl.numStatics, length + 1, "num_statics");
      assertEqual(client.clStaticEntities.length, length + 1, "grown");
    });
  } finally {
    client.clStaticEntities.length = length;
    cl.numStatics = numStatics;
  }
});

Deno.test("a message without svc_clientdata leaves cl.onground alone", () => {
  const onground = cl.onground;
  try {
    cl.onground = true;
    withServerMessage(
      (m) => msgWriteByte(m, 1), // svc_nop
      () => clParseServerMessage(),
    );
    assertEqual(cl.onground, true, "onground");
  } finally {
    cl.onground = onground;
  }
});

Deno.test("protocol 15 reads Nehahra's U_TRANS floats as the entity's alpha", () => {
  const signon = cls.signon;
  const floats = (
    ...values
  ) => [...new Uint8Array(Float32Array.from(values).buffer)];
  const num = 3;
  try {
    cls.signon = 0;
    // U_SIGNAL | U_MOREBITS, then U_TRANS's high byte; the lightstyle after
    // each update parses only if every float was read
    const update = (...values) => [0x81, 0x80, num, ...floats(...values)];
    const style = [svc_lightstyle, 1, "z".charCodeAt(0), 0];
    for (const values of [[1, 0.5], [2, 0.5, 1]]) {
      withServerBytes(15, [...update(...values), ...style], () => {
        clParseServerMessage();
        assertEqual(clEntityNum(num).alpha, entAlphaEncode(0.5), "alpha");
      });
    }
  } finally {
    cls.signon = signon;
  }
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
    ]
  ) {
    withServerBytes(
      protocol,
      bytes,
      () => expectHostError(() => clParseServerMessage(), error),
    );
  }
});

// svc_setview [short], then svc_damage: armor, blood and three zero coords
const setviewThenDamage = (
  lo,
  hi,
) => [5, lo, hi, 19, 5, 10, ...Array(6).fill(0)];

Deno.test("svc_setview refuses a number no entity can have", () => {
  for (
    const [lo, hi, num] of [[0xff, 0x7f, 32767], [0xff, 0xff, -1]]
  ) {
    withServerBytes(15, setviewThenDamage(lo, hi), () =>
      expectHostError(
        () => clParseServerMessage(),
        "svc_setview: " + num + " is an invalid entity number",
      ));
  }
});

Deno.test("svc_setview may name an entity no update has reached yet", () => {
  withServerBytes(15, setviewThenDamage(0x88, 0x13), () => {
    clParseServerMessage(); // vParseDamage reads the entity's origin
    assertEqual(cl.viewentity, 5000, "view entity");
    assert(client.clEntities[5000] !== undefined, "no entity 5000");
  });
});

Deno.test("the first svc_setview names the local player, a later one a camera", () => {
  // svc_setview 1, svc_setview 5000
  withServerBytes(15, [5, 1, 0, 5, 0x88, 0x13], () => {
    cl.playerentity = 0;
    clParseServerMessage();
    assertEqual(cl.viewentity, 5000, "view entity");
    assertEqual(cl.playerentity, 1, "player entity");
  });
});

Deno.test("a bad serverinfo is a Host_Error, not a half-connected client", () => {
  const savedState = cls.state;
  try {
    withServerMessage(
      (m) => {
        msgWriteByte(m, svc_serverinfo);
        msgWriteLong(m, PROTOCOL_VERSION);
        msgWriteByte(m, 0); // maxclients
      },
      () =>
        expectHostError(
          () => clParseServerMessage(),
          "Bad maxclients (0) from server",
        ),
    );
  } finally {
    cls.state = savedState;
  }
});

/**
 * Writes PROTOCOL_ICARO's versioned hello (protocol.ts), then a maxclients of
 * 0, so a client that reads the whole hello stops at "Bad maxclients (0)"
 */
function writeHello(
  m,
  revision,
  game,
  required,
  optional,
  maxclients = 0,
  csprogs = [0, 0],
) {
  msgWriteByte(m, svc_serverinfo);
  msgWriteLong(m, PROTOCOL_ICARO);
  msgWriteByte(m, 0); // marker
  msgWriteShort(m, revision);
  msgWriteString(m, game);
  msgWriteByte(m, required.length);
  for (const word of required) msgWriteLong(m, word);
  msgWriteByte(m, optional.length);
  for (const word of optional) msgWriteLong(m, word);
  msgWriteLong(m, csprogs[0]);
  msgWriteLong(m, csprogs[1]);
  msgWriteByte(m, maxclients);
}

/**
 * Parses `write`'s serverinfo, expecting a hostError starting `prefix`, then
 * runs `check` before restoring Icaro's reader
 */
function expectServerinfoError(write, prefix, check = () => {}) {
  const savedState = cls.state;
  TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
  try {
    withServerMessage(
      write,
      () => expectHostError(() => clParseServerMessage(), prefix),
    );
    check();
  } finally {
    cls.state = savedState;
    clSetProtocol(PROTOCOL_ICARO, 0);
  }
}

Deno.test("the versioned hello refuses a revision or game profile it can't read", () => {
  for (
    const revision of [0, ICARO_REVISION - 1, ICARO_REVISION + 1, -1]
  ) {
    expectServerinfoError(
      (m) => writeHello(m, revision, "quake", [], []),
      "Server uses Icaro revision " + revision + ", not " + ICARO_REVISION +
        ". Update the client.",
    );
  }
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "hexen2", [], []),
    "This client can't play hexen2",
  );
});

Deno.test("a serverinfo names the FTE extensions of its stream; unknown ones are refused", () => {
  const FTE1 = 0x58455446;
  const FTE2 = 0x32455446;
  const hello = (...longs) => (m) => {
    msgWriteByte(m, svc_serverinfo);
    for (const long of longs) msgWriteLong(m, long);
  };
  expectServerinfoError(
    hello(FTE2, 0x16b),
    "Server returned FTE2 protocol extensions that are not supported (0x16b)",
  );
  expectServerinfoError(
    hello(FTE1, 0x1, FTE2, 0x6b),
    "Server returned FTE1 protocol extensions that are not supported (0x1)",
  );
  // QSS's default demo masks: the protocol number follows and is read
  expectServerinfoError(
    hello(FTE1, 0x40000000, FTE2, 0x6b, 12345),
    "Server returned version 12345",
  );
});

Deno.test("the versioned hello refuses unknown required capabilities, naming them", () => {
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [1 << 2], []),
    "Server uses Icaro features this client lacks (required 0:0x00000004). Update the client.",
  );
  // bit 31 reads as a negative long; word 1 is named by its index
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [0, 1 << 31, 1], []),
    "Server uses Icaro features this client lacks (required 1:0x80000000, 2:0x00000001).",
    () => assertEqual(clIcaro.required[1], 0x80000000, "word 1 unsigned"),
  );
});

Deno.test("the versioned hello carries the server's csprogs.dat identity, unsigned", () => {
  expectServerinfoError(
    (m) =>
      writeHello(m, ICARO_REVISION, "quake", [], [], 0, [0xdeadbeef | 0, 4096]),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.csprogsHash, 0xdeadbeef, "hash");
      assertEqual(clIcaro.csprogsSize, 4096, "size");
    },
  );
  // the next hello starts from none
  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [], []),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.csprogsHash, 0, "hash of a server with none");
      assertEqual(clIcaro.csprogsSize, 0, "size of a server with none");
    },
  );
});

Deno.test("the versioned hello accepts empty words and unknown optional capabilities", () => {
  // reaching maxclients means the whole hello was read
  expectServerinfoError(
    (m) =>
      writeHello(m, ICARO_REVISION, "quake", [0, 0], [0xffffffff, 1 << 31]),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(clIcaro.required.length, 2, "required words");
      assertEqual(clIcaro.optional.length, 2, "optional words");
      assertEqual(clIcaro.optional[0], 0xffffffff, "optional word 0");
      assertEqual(clIcaro.optional[1], 0x80000000, "optional word 1");
    },
  );

  expectServerinfoError(
    (m) => writeHello(m, ICARO_REVISION, "quake", [], []),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(clIcaro.required.length, 0, "no required words");
      assertEqual(clIcaro.optional.length, 0, "no optional words");
    },
  );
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
        writeHello(m, ICARO_REVISION, "quake", [], [], 255);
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

// Fuzzed server messages (S10): clParseServerMessage on a client connected
// over a fake driver, with the base's start map's precaches.

/**
 * The command corpus for `protocol` (see FZ_Case), written for the coordinate
 * and angle layout that `flags` gives it
 */
function serverCorpus(fuzz, protocol, flags, defs) {
  const icaro = protocol === PROTOCOL_ICARO;
  const int32 = (flags & defs.PRFL_INT32COORD) !== 0;
  const shortAngle = (flags & defs.PRFL_SHORTANGLE) !== 0;

  const byte = (v) => (m) => msgWriteByte(m, v);
  const short = (v) => (m) => msgWriteShort(m, v);
  const long = (v) => (m) => msgWriteLong(m, v);
  const text = (v) => (m) => msgWriteString(m, v);
  const float = (v) => (m) => msgIo.msgWriteFloat(m, v);
  const coord = icaro ? long(64 * 8) : int32 ? long(64 * 16) : short(64 * 8);
  const coord3 = [coord, coord, coord];
  const angle = shortAngle ? short(8192) : byte(32);
  const angle3 = [angle, angle, angle];
  const command = (...fields) =>
    fuzz.FZ_Bytes((m) => fields.flat().forEach((field) => field(m)));
  const svc = (name, ...fields) => command(byte(defs[name]), ...fields);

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
    // bits 0: only the fields that are always sent
    svc(
      "svc_clientdata",
      [short(0), long(1), short(100), byte(25)],
      [byte(25), byte(0), byte(0), byte(0), byte(1)],
    ),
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
      svc("svcdp_showpic", text("a"), text("b"), byte(1), byte(2)),
      svc("svcdp_hidepic", text("a")),
      svc("svcdp_precache", short(0x4001), text("fuzz")),
      svc("svcdp_pointparticles", short(1), coord3, coord3, short(2)),
      svc("svcdp_pointparticles1", short(1), coord3),
      svc("svcdp_trailparticles", short(1), short(1), coord3, coord3),
      svc("svc_skybox", text("fuzz")),
      svc("svc_bf"),
      svc("svc_fog", byte(20), byte(80), byte(80), byte(80), short(100)),
    );
  }
  // every protocol reads the *2 messages
  commands.push(
    svc("svc_spawnbaseline2", short(6), bits, baseline2),
    svc("svc_spawnstatic2", bits, baseline2),
    svc("svc_spawnstaticsound2", coord3, short(1), byte(255), byte(64)),
  );
  if (icaro) {
    commands.push(
      svc("svc_serversequence", long(9)),
      svc("svc_packetentities", short(0)),
      svc("svc_playerinfo", byte(0), short(0), coord3, short(0)),
      svc("svc_icaro_ext", short(0x7ff0), short(3), byte(1), byte(2), byte(3)),
    );
  } else {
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
    Object.keys(defs).filter((k) => /^svc(dp)?_/.test(k)).map((k) => defs[k]),
  );
  numbers.delete(0); // svc_bad
  const opcodes = [];
  for (let i = 0; i < (icaro ? 256 : 128); i++) {
    if (!numbers.has(i)) opcodes.push(i);
  }
  return { commands, bad, opcodes, captured: [] };
}

let fuzzSession = null;

/**
 * Runs the base's start map once, keeps what the server sent the client, and
 * disconnects, so that a hostError has no server to shut down
 */
function fuzzClient() {
  fuzzSession ??= (async () => {
    const { TD_WithBasePak } = await import("../../support/test_data.ts");
    const { headlessFrame, headlessInit, headlessMap } = await import(
      "../../../apps/headless/host.ts"
    );
    const { contentGame } = await import(
      "../../../src/games/client_registry.ts"
    );
    const { cbufAddText } = await import("../../../src/console/cmd.ts");
    const quiet = (await import("../../support/fuzz.ts")).FZ_Quiet();
    const captured = [];
    await TD_WithBasePak((pak) =>
      headlessInit(contentGame, { pak, menuPorts: null })
    );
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
      await headlessMap("start");
      for (let i = 0; i < 30; i++) headlessFrame();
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
function serverinfo(fuzz, protocol, flags, level, defs) {
  return fuzz.FZ_Bytes((m) => {
    msgWriteByte(m, svc_serverinfo);
    msgWriteLong(m, protocol);
    if (protocol === defs.PROTOCOL_RMQ) msgWriteLong(m, flags);
    if (protocol === PROTOCOL_ICARO) {
      msgWriteByte(m, 0); // marker
      msgWriteShort(m, ICARO_REVISION);
      msgWriteString(m, "quake");
      msgWriteByte(m, 0); // required words
      msgWriteByte(m, 1); // optional words
      msgWriteLong(m, ICAP_OPT_LERPFINISH);
      msgWriteLong(m, 0); // csprogs hash
      msgWriteLong(m, 0); // csprogs size
    }
    msgWriteByte(m, 1); // maxclients
    msgWriteByte(m, 0); // gametype
    msgWriteString(m, "fuzz");
    for (const list of [level.modelPrecache, level.soundPrecache]) {
      for (let i = 1; i < 4 && list[i]; i++) {
        msgWriteString(m, list[i].name);
      }
      msgWriteByte(m, 0);
    }
  });
}

/**
 * Fuzzes the reader of `protocol`, once with each of the protocol flags in
 * `flagList`
 */
async function fuzzServerMessages(protocol, flagList, count) {
  const fuzz = await import("../../support/fuzz.ts");
  const { captured, level } = await fuzzClient();
  const defs = await import("../../../src/games/shared/protocol.ts");
  const { clClearState } = await import("../../../src/client/cl_main.ts");
  const { SIGNONS } = await import("../../../src/host/client_port.ts");

  const quiet = fuzz.FZ_Quiet();
  const guard = fuzz.FZ_BoundReads(msgState);
  let sock = null;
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
  net.netDrivers[net.MAX_NET_DRIVERS - 1] = {
    initialized: true,
    // clKeepaliveMessage reads and writes while a serverinfo loads
    qGetMessage: () => 0,
    canSendMessage: () => true,
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    close() {},
  };

  /** Parses `bytes`; returns what refused it, or null */
  function parse(bytes, flags) {
    guard.reset();
    connect();
    assert(clSetProtocol(protocol, flags), "unknown protocol");
    szClear(net_framing.netMessage);
    sizebuf.szWrite(net_framing.netMessage, bytes, bytes.length);
    try {
      clParseServerMessage();
    } catch (e) {
      // what _Host_Frame catches; anything else would escape the frame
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
      fuzz.FZ_Run({ count, corpus }, (c) => {
        const error = parse(c.bytes, flags);
        dirty = error !== null;
        if (dirty) refused++;
        else {
          assert(!c.mustFail, "the bad message was accepted");
          read++;
        }
      });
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
  }
}

const fuzzName = (protocol) =>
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
    "../../../src/games/shared/protocol.ts"
  );
  await fuzzServerMessages(
    999,
    [0, PRFL_INT32COORD | PRFL_SHORTANGLE],
    750,
  );
});

// sPrecacheSound returns null without audio output, so a line per sound would
// fill the notify area; C hands the null on to S_StartSound
Deno.test("a sound with no precached sfx is skipped without a print", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedPrecache = cl.soundPrecache[3];
  const printed = [];
  const { svc_localsound, svc_sound } = defs;
  try {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    cl.soundPrecache[3] = null;
    szClear(net_framing.netMessage);
    msgWriteByte(net_framing.netMessage, svc_sound);
    msgWriteByte(net_framing.netMessage, 0); // default volume and attenuation
    msgIo.msgWriteShort(net_framing.netMessage, 8); // entity 1, channel 0
    msgWriteByte(net_framing.netMessage, 3);
    for (let i = 0; i < 3; i++) msgIo.msgWriteCoord(net_framing.netMessage, 0);
    msgWriteByte(net_framing.netMessage, svc_localsound);
    msgWriteByte(net_framing.netMessage, 0);
    msgWriteByte(net_framing.netMessage, 3);
    withSound(() => {
      // after the sound system's own start-up lines
      print.conSetPrintFunctions((text) => printed.push(text), () => {});
      clParseServerMessage();
    });
    assertEqual(
      msgState.msgReadCount,
      net_framing.netMessage.cursize,
      "read both",
    );
    assertEqual(printed.join(""), "", "printed");
  } finally {
    print.conSetPrintFunctions(null, null);
    cl.soundPrecache[3] = savedPrecache;
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
  }
});

Deno.test("a static sound number past MAX_SOUNDS is skipped, not thrown", () => {
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedCoordMode = msgState.msgCoordMode;
  try {
    msgState.netMessage = net_framing.netMessage;
    msgState.msgCoordMode = MSG_COORD_INT32_8;
    net_framing.netMessage.data = new Uint8Array(64);
    net_framing.netMessage.maxsize = 64;
    for (const sound_num of [2048, 0xffff]) {
      szClear(net_framing.netMessage);
      for (let i = 0; i < 3; i++) msgWriteLong(net_framing.netMessage, 0);
      msgWriteShort(net_framing.netMessage, sound_num);
      msgWriteByte(net_framing.netMessage, 255);
      msgWriteByte(net_framing.netMessage, 64);
      msgWriteByte(net_framing.netMessage, 0x42);
      msg.msgBeginReading();
      withSound(() => {
        clParseStaticSound(2); // VERSION_FITZ: svc_spawnstaticsound2
      });
      assertEqual(msg.msgReadByte(), 0x42, `after sound ${sound_num}`);
    }
  } finally {
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
    msgState.msgCoordMode = savedCoordMode;
  }
});

Deno.test("svc_updatename and svc_lightstyle keep QuakeSpasm's 31 and 63 characters", () => {
  const saved = { maxclients: cl.maxclients, scores: cl.scores };
  const savedStyle = {
    map: client.clLightstyle[5].map,
    length: client.clLightstyle[5].length,
  };
  try {
    cl.maxclients = 1;
    cl.scores = [new client.Scoreboard()];
    const name = "n".repeat(31);
    const style = "m".repeat(63);
    withServerBytes(PROTOCOL_ICARO, [], () => {
      szClear(net_framing.netMessage);
      msgWriteByte(net_framing.netMessage, svc_updatename);
      msgWriteByte(net_framing.netMessage, 0);
      msgWriteString(net_framing.netMessage, name + "xyz");
      msgWriteByte(net_framing.netMessage, svc_lightstyle);
      msgWriteByte(net_framing.netMessage, 5);
      msgWriteString(net_framing.netMessage, style + "z".repeat(500));
      clParseServerMessage();
    });
    assertEqual(cl.scores[0].name, name, "name");
    assertEqual(client.clLightstyle[5].map, style, "lightstyle");
    assertEqual(client.clLightstyle[5].length, 63, "lightstyle length");

    // shorter ones are kept whole
    withServerBytes(PROTOCOL_ICARO, [], () => {
      szClear(net_framing.netMessage);
      msgWriteByte(net_framing.netMessage, svc_updatename);
      msgWriteByte(net_framing.netMessage, 0);
      msgWriteString(net_framing.netMessage, "player");
      msgWriteByte(net_framing.netMessage, svc_lightstyle);
      msgWriteByte(net_framing.netMessage, 5);
      msgWriteString(net_framing.netMessage, "amza");
      clParseServerMessage();
    });
    assertEqual(cl.scores[0].name, "player", "short name");
    assertEqual(client.clLightstyle[5].map, "amza", "short lightstyle");
  } finally {
    cl.maxclients = saved.maxclients;
    cl.scores = saved.scores;
    client.clLightstyle[5].map = savedStyle.map;
    client.clLightstyle[5].length = savedStyle.length;
  }
});

const {
  clGetEntityFrame,
  clGetValidSequence,
  clResetPrediction,
} = await import("../../../src/client/predict/cl_pred.ts");
const {
  PE_REMOVE,
  svc_deltapacketentities,
  svc_packetentities,
  svc_serversequence,
  svc_updatename,
} = await import("../../../src/net/protocol/protocol_defs.ts");
await import("../../support/model_bind.ts");

/**
 * Parses one datagram of packet entities, empty or with only the removal of
 * `remove`: from -1 is a full update
 */
function parsePacket(seq, from, remove = -1) {
  withServerBytes(PROTOCOL_ICARO, [], () => {
    const m = net_framing.netMessage;
    szClear(m);
    msgWriteByte(m, svc_serversequence);
    msgWriteLong(m, seq);
    if (from === -1) {
      msgWriteByte(m, svc_packetentities);
    } else {
      msgWriteByte(m, svc_deltapacketentities);
      msgWriteByte(m, from & 255);
    }
    if (remove !== -1) msgWriteShort(m, PE_REMOVE | remove);
    msgWriteShort(m, 0);
    clParseServerMessage();
  });
}

function withPacketClient(fn) {
  const saved = { signon: cls.signon };
  clResetPrediction();
  try {
    cls.signon = client_host.SIGNONS;
    fn();
  } finally {
    cls.signon = saved.signon;
    clResetPrediction();
  }
}

Deno.test("a delta from a frame that never arrived or was flushed asks for a full update", () => {
  withPacketClient(() => {
    parsePacket(5, -1);
    assertEqual(clGetValidSequence(), 5, "full update");

    // frame 7 never arrived: its slot holds entities from some other frame
    const stale = clGetEntityFrame(7).packetEntities;
    stale.state(0).number = 42;
    stale.numEntities = 1;
    parsePacket(8, 7);
    assertEqual(clGetValidSequence(), 0, "no delta from a missing frame");
    assertEqual(clGetEntityFrame(8).invalid, true, "frame 8 flushed");

    // a full update that removes an entity arrives but is flushed (QW's
    // "U_REMOVE on full update"), and no delta may use it
    parsePacket(9, -1, 3);
    assertEqual(clGetEntityFrame(9).invalid, true, "frame 9 flushed");
    parsePacket(10, 9);
    assertEqual(clGetValidSequence(), 0, "no delta from a flushed frame");
    assertEqual(clGetEntityFrame(10).invalid, true, "frame 10 flushed");

    // the full update the next clc_move asks for restores it
    parsePacket(10, -1);
    assertEqual(clGetValidSequence(), 10, "full update after the flush");
    parsePacket(11, 10);
    assertEqual(clGetValidSequence(), 11, "delta from the full update");
    assertEqual(clGetEntityFrame(11).invalid, false, "frame 11 valid");
    assertEqual(
      clGetEntityFrame(11).packetEntities.numEntities,
      0,
      "no stale entity",
    );

    // a lost packet leaves its slot holding the frame 64 before it
    for (let seq = 12; seq <= 100; seq++) {
      if (seq !== 90) parsePacket(seq, seq === 91 ? 89 : seq - 1);
    }
    assertEqual(clGetValidSequence(), 100, "chain past the lost frame");
    parsePacket(101, 90);
    assertEqual(clGetValidSequence(), 0, "no delta from the lost frame 90");
  });
});

Deno.test("deltas from valid frames run on past 64 and 256 sequences", () => {
  withPacketClient(() => {
    parsePacket(1, -1);
    for (let seq = 2; seq <= 600; seq++) {
      // every third delta skips a frame, as when the newest wasn't acked yet
      parsePacket(seq, seq % 3 === 0 && seq > 2 ? seq - 2 : seq - 1);
      if (clGetValidSequence() !== seq) {
        throw new Error(`delta to ${seq} was flushed`);
      }
    }
  });
});
