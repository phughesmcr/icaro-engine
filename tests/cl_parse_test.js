// cl_parse.ts: server messages (achievements, lazily loaded maps).
import { assertEqual } from "./support/assert.js";
import { msg_state } from "../src/core/msg_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const { CL_ParseServerMessage, cl_icaro, CL_EntityNum, CL_SetProtocol } =
  await import("../src/core/client/cl_parse.ts");
const { cl, cls, ca_connected, ca_disconnected } = await import(
  "../src/core/client/client.ts"
);
const net = await import("../src/core/net.ts");
const common = await import("../src/core/common.ts");
const { TC_BindClient, TC_InitClMain } = await import(
  "./support/client_bind.js"
);
await TC_InitClMain();
const { SV_SendServerinfo } = await import("../src/core/server/sv_main.ts");
const { client_t, sv, svs } = await import("../src/core/server/server.ts");
const { server_context } = await import("../src/core/server_context.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
const { net_state } = await import("../src/core/net_state.ts");
const { SZ_Alloc } = await import("../src/core/common.ts");
const { COM_SetLooseFileBasePath } = await import("../src/core/pak.ts");
const {
  PROTOCOL_ICARO,
  PROTOCOL_VERSION,
  GAME_DEATHMATCH,
  svc_serverinfo,
  svc_signonnum,
  clc_disconnect,
  ICAP_OPT_LERPFINISH,
} = await import("../src/games/quake/protocol.ts");
const client = await import("../src/core/client/client.ts");

const { MSG_WriteByte, MSG_WriteLong, MSG_WriteString, SZ_Clear } = common;

const { svc_achievement, svc_updatestat } = await import(
  "../src/games/quake/protocol.ts"
);

const { STAT_TOTALSECRETS } = await import("../src/games/quake/quakedef.ts");

Deno.test("svc_achievement is read and ignored, and the next message still parses", () => {
  const savedMessage = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
  };
  const savedCommonMessage = msg_state.net_message;
  const savedStat = cl.stats[STAT_TOTALSECRETS];

  try {
    msg_state.net_message = net.net_message; // Host_Init does this
    net.net_message.data = new Uint8Array(256);
    net.net_message.maxsize = 256;
    SZ_Clear(net.net_message);

    // multi_trigger on a secret: the achievement, then a stat update
    assertEqual(svc_achievement, 52, "svc_achievement number");
    MSG_WriteByte(net.net_message, svc_achievement);
    MSG_WriteString(net.net_message, "ACH_FIND_SECRET");
    MSG_WriteByte(net.net_message, svc_updatestat);
    MSG_WriteByte(net.net_message, STAT_TOTALSECRETS);
    MSG_WriteLong(net.net_message, 7);
    cl.stats[STAT_TOTALSECRETS] = 0;

    CL_ParseServerMessage();

    assertEqual(cl.stats[STAT_TOTALSECRETS], 7, "stat after the achievement");
  } finally {
    cl.stats[STAT_TOTALSECRETS] = savedStat;
    net.net_message.data = savedMessage.data;
    net.net_message.maxsize = savedMessage.maxsize;
    net.net_message.cursize = savedMessage.cursize;
    msg_state.net_message = savedCommonMessage;
  }
});

/**
 * Connects the client over a fake driver, parses the message `write` puts in
 * net_message, checks that the client dropped the connection for the map
 * fetch, then runs `check` and restores the state it touched.
 */
async function lazyMapCase(write, check) {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.net_drivers[FAKE_DRIVER];
  const savedActive = net_state.net_activeSockets;
  const savedFree = net_state.net_freeSockets;
  const saved = {
    state: cls.state,
    netcon: cls.netcon,
    signon: cls.signon,
    demonum: cls.demonum,
    demoplayback: cls.demoplayback,
  };
  const savedMessage = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
  };
  const savedCommonMessage = msg_state.net_message;
  const savedClientMessage = {
    data: cls.message.data,
    maxsize: cls.message.maxsize,
  };
  const tempDir = await Deno.makeTempDir();

  const sent = [];
  let closes = 0;
  net.net_drivers[FAKE_DRIVER] = {
    initialized: true,
    SendUnreliableMessage(_sock, data) {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    Close() {
      closes++;
    },
  };

  try {
    const sock = new net.qsocket_t();
    sock.disconnected = false;
    sock.driver = FAKE_DRIVER;
    sock.address = "wts://127.0.0.1:4434";
    sock.next = null;
    net_state.net_activeSockets = sock;

    // Connected to a remote server, as Host_Connect_f leaves it.
    cls.state = ca_connected;
    cls.netcon = sock;
    cls.signon = 0;
    cls.demonum = -1;
    cls.demoplayback = false;
    SZ_Alloc(cls.message, 1024); // CL_Init allocates it
    COM_SetLooseFileBasePath(tempDir + "/");

    msg_state.net_message = net.net_message; // Host_Init does this
    net.net_message.data = new Uint8Array(1024);
    net.net_message.maxsize = 1024;
    SZ_Clear(net.net_message);
    write(net.net_message);

    let thrown = null;
    try {
      CL_ParseServerMessage();
    } catch (e) {
      thrown = e;
    }

    // Host_EndGame unwinds to Host_Frame, as C's longjmp does.
    assertEqual(
      thrown !== null && thrown.message.startsWith("Host_EndGame:"),
      true,
      "parse ended with Host_EndGame",
    );
    assertEqual(cls.state, ca_disconnected, "client state");
    assertEqual(cls.netcon, null, "netcon");
    assertEqual(closes, 1, "NET_Close calls");
    assertEqual(sent.length, 1, "unreliable messages sent");
    assertEqual(sent[0][0], clc_disconnect, "clc_disconnect sent");
    // The rest of the message (signon 1) was discarded: no "prespawn" queued.
    assertEqual(cls.message.cursize, 0, "queued client message bytes");

    check();

    // Let the (failing) fetch settle before the test ends.
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    net.net_drivers[FAKE_DRIVER] = savedDriver;
    net_state.net_activeSockets = savedActive;
    net_state.net_freeSockets = savedFree;
    cls.state = saved.state;
    cls.netcon = saved.netcon;
    cls.signon = saved.signon;
    cls.demonum = saved.demonum;
    cls.demoplayback = saved.demoplayback;
    cls.message.data = savedClientMessage.data;
    cls.message.maxsize = savedClientMessage.maxsize;
    SZ_Clear(cls.message);
    net.net_message.data = savedMessage.data;
    net.net_message.maxsize = savedMessage.maxsize;
    net.net_message.cursize = savedMessage.cursize;
    msg_state.net_message = savedCommonMessage;
    COM_SetLooseFileBasePath("static/");
    await Deno.remove(tempDir, { recursive: true });
  }
}

Deno.test("a missing map drops the connection before it is fetched", async () => {
  // SV_SendServerinfo's layout: the serverinfo, then signon 1 in the same
  // message (here NetQuake 15's, with no hello)
  await lazyMapCase((m) => {
    MSG_WriteByte(m, svc_serverinfo);
    MSG_WriteLong(m, PROTOCOL_VERSION);
    MSG_WriteByte(m, 4);
    MSG_WriteByte(m, GAME_DEATHMATCH);
    MSG_WriteString(m, "Lazy test");
    MSG_WriteString(m, "maps/__lazy_missing.bsp");
    MSG_WriteString(m, "progs/player.mdl");
    MSG_WriteByte(m, 0);
    MSG_WriteByte(m, 0);
    MSG_WriteByte(m, svc_signonnum);
    MSG_WriteByte(m, 1);
  }, () => {
    assertEqual(cl.protocol, PROTOCOL_VERSION, "protocol");
    assertEqual(cl.maxclients, 4, "maxclients");
    assertEqual(cl.levelname, "Lazy test", "levelname");
  });
});

// The server's own serverinfo, versioned hello included (protocol.ts), read
// by the client up to the map fetch.
Deno.test("the client reads SV_SendServerinfo's versioned hello", async () => {
  const saved = {
    maxclients: svs.maxclients,
    clients: svs.clients,
    edicts: sv.edicts,
    models: sv.model_precache,
    sounds: sv.sound_precache,
    game: server_context.game,
  };
  const client = new client_t();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  try {
    server_context.game = quakeGame;
    TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
    svs.maxclients = 3;
    svs.clients = [client];
    sv.edicts = [{ v: { message: -1, sounds: 2 } }];
    sv.model_precache = [null, "maps/__lazy_missing.bsp", "progs/player.mdl"];
    sv.sound_precache = [null, "weapons/r_exp3.wav"];
    SV_SendServerinfo(client);

    await lazyMapCase((m) => {
      common.SZ_Write(
        m,
        client.message.data.subarray(0, client.message.cursize),
        client.message.cursize,
      );
    }, () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(cl_icaro.revision, 1, "revision");
      assertEqual(cl_icaro.game, "quake", "game profile");
      assertEqual(cl_icaro.required.length, 0, "required words");
      assertEqual(cl_icaro.optional.length, 1, "optional words");
      assertEqual(cl_icaro.optional[0], ICAP_OPT_LERPFINISH, "lerpfinish");
      assertEqual(cl.maxclients, 3, "maxclients after the hello");
      assertEqual(cl.gametype, 0, "gametype (coop)");
    });
  } finally {
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
    sv.edicts = saved.edicts;
    sv.model_precache = saved.models;
    sv.sound_precache = saved.sounds;
    server_context.game = saved.game;
  }
});

const { CL_ParseClientdata } = await import("../src/core/client/cl_parse.ts");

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
      data: net.net_message.data,
      maxsize: net.net_message.maxsize,
      cursize: net.net_message.cursize,
    },
    commonMessage: msg_state.net_message,
  };

  try {
    msg_state.net_message = net.net_message;
    net.net_message.data = new Uint8Array(64);
    net.net_message.maxsize = 64;

    for (const [signon, drifting] of [[2, false], [client.SIGNONS, true]]) {
      cls.signon = signon;
      cl.time = 3;
      cl.laststop = 0;
      cl.nodrift = false;
      cl.pitchvel = 10;
      // bits 0: items, health, ammo, four ammo counts and the weapon
      net.net_message.cursize = 16;
      net.net_message.data.fill(0);
      common.MSG_BeginReading();

      CL_ParseClientdata(0);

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
    net.net_message.data = saved.message.data;
    net.net_message.maxsize = saved.message.maxsize;
    net.net_message.cursize = saved.message.cursize;
    msg_state.net_message = saved.commonMessage;
  }
});

const { svc_lightstyle } = await import("../src/games/quake/protocol.ts");

const { MSG_WriteShort } = common;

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

// Runs fn with net_message holding the bytes write() puts there.
function withServerMessage(write, fn) {
  const saved = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
  };
  const savedCommon = msg_state.net_message;
  try {
    msg_state.net_message = net.net_message; // Host_Init does this
    net.net_message.data = new Uint8Array(1024);
    net.net_message.maxsize = 1024;
    SZ_Clear(net.net_message);
    write(net.net_message);
    fn();
  } finally {
    net.net_message.data = saved.data;
    net.net_message.maxsize = saved.maxsize;
    net.net_message.cursize = saved.cursize;
    msg_state.net_message = savedCommon;
  }
}

Deno.test("CL_EntityNum rejects a negative entity number", () => {
  expectHostError(
    () => CL_EntityNum(-1),
    "CL_EntityNum: -1 is an invalid number",
  );
});

Deno.test("bad svc_lightstyle and svc_updatestat indexes are Host_Errors", () => {
  const savedState = cls.state;
  try {
    withServerMessage(
      (m) => {
        MSG_WriteByte(m, svc_lightstyle);
        MSG_WriteByte(m, 255);
        MSG_WriteString(m, "m");
      },
      () =>
        expectHostError(
          () => CL_ParseServerMessage(),
          "svc_lightstyle > MAX_LIGHTSTYLES",
        ),
    );

    // every byte is a stat (MAX_CL_STATS 256), so only a cut message is bad
    withServerMessage(
      (m) => {
        MSG_WriteByte(m, svc_updatestat);
      },
      () =>
        expectHostError(
          () => CL_ParseServerMessage(),
          "svc_updatestat: -1 is invalid",
        ),
    );
  } finally {
    cls.state = savedState;
  }
});

Deno.test("a bad serverinfo is a Host_Error, not a half-connected client", () => {
  const savedState = cls.state;
  try {
    withServerMessage(
      (m) => {
        MSG_WriteByte(m, svc_serverinfo);
        MSG_WriteLong(m, PROTOCOL_VERSION);
        MSG_WriteByte(m, 0); // maxclients
      },
      () =>
        expectHostError(
          () => CL_ParseServerMessage(),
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
function writeHello(m, revision, game, required, optional) {
  MSG_WriteByte(m, svc_serverinfo);
  MSG_WriteLong(m, PROTOCOL_ICARO);
  MSG_WriteByte(m, 0); // marker
  MSG_WriteShort(m, revision);
  MSG_WriteString(m, game);
  MSG_WriteByte(m, required.length);
  for (const word of required) MSG_WriteLong(m, word);
  MSG_WriteByte(m, optional.length);
  for (const word of optional) MSG_WriteLong(m, word);
  MSG_WriteByte(m, 0); // maxclients
}

/**
 * Parses `write`'s serverinfo, expecting a Host_Error starting `prefix`, then
 * runs `check` before restoring Icaro's reader
 */
function expectServerinfoError(write, prefix, check = () => {}) {
  const savedState = cls.state;
  TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
  try {
    withServerMessage(
      write,
      () => expectHostError(() => CL_ParseServerMessage(), prefix),
    );
    check();
  } finally {
    cls.state = savedState;
    CL_SetProtocol(PROTOCOL_ICARO, 0);
  }
}

Deno.test("the versioned hello refuses a revision or game profile it can't read", () => {
  for (const revision of [0, 2, -1]) {
    expectServerinfoError(
      (m) => writeHello(m, revision, "quake", [], []),
      "Server uses Icaro revision " + revision + ", not 1. Update the client.",
    );
  }
  expectServerinfoError(
    (m) => writeHello(m, 1, "hexen2", [], []),
    "This client can't play hexen2",
  );
});

Deno.test("the versioned hello refuses unknown required capabilities, naming them", () => {
  expectServerinfoError(
    (m) => writeHello(m, 1, "quake", [1 << 2], []),
    "Server uses Icaro features this client lacks (required 0:0x00000004). Update the client.",
  );
  // bit 31 reads as a negative long; word 1 is named by its index
  expectServerinfoError(
    (m) => writeHello(m, 1, "quake", [0, 1 << 31, 1], []),
    "Server uses Icaro features this client lacks (required 1:0x80000000, 2:0x00000001).",
    () => assertEqual(cl_icaro.required[1], 0x80000000, "word 1 unsigned"),
  );
});

Deno.test("the versioned hello accepts empty words and unknown optional capabilities", () => {
  // reaching maxclients means the whole hello was read
  expectServerinfoError(
    (m) => writeHello(m, 1, "quake", [0, 0], [0xffffffff, 1 << 31]),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
      assertEqual(cl_icaro.revision, 1, "revision");
      assertEqual(cl_icaro.required.length, 2, "required words");
      assertEqual(cl_icaro.optional.length, 2, "optional words");
      assertEqual(cl_icaro.optional[0], 0xffffffff, "optional word 0");
      assertEqual(cl_icaro.optional[1], 0x80000000, "optional word 1");
    },
  );

  expectServerinfoError(
    (m) => writeHello(m, 1, "quake", [], []),
    "Bad maxclients (0) from server",
    () => {
      assertEqual(cl_icaro.required.length, 0, "no required words");
      assertEqual(cl_icaro.optional.length, 0, "no optional words");
    },
  );
});

Deno.test("a 1015 serverinfo without the hello is revision 0 (an old Icaro demo)", () => {
  // the byte after 1015 is maxclients, as the first 1015 builds sent it
  expectServerinfoError(
    (m) => {
      MSG_WriteByte(m, svc_serverinfo);
      MSG_WriteLong(m, PROTOCOL_ICARO);
      MSG_WriteByte(m, 255); // maxclients
    },
    "Bad maxclients (255) from server",
    () => {
      assertEqual(cl_icaro.revision, 0, "revision 0");
      assertEqual(cl.protocol, PROTOCOL_ICARO, "protocol");
    },
  );
});
