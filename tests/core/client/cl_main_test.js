// cl_main.ts: demo commands, entity lerp and nolerp.
import { assert, assertEqual, assertNear } from "../../support/assert.js";
import { openSocket, useSockets } from "../../support/net_sockets.js";
import { host_timing } from "../../../src/core/host/host_state.ts";
import { cl_state } from "../../../src/core/client/cl_state.ts";
import { msg_state } from "../../../src/core/common/msg_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const {
  CL_ClearState,
  CL_Init,
  CL_LerpPoint,
  CL_RelinkEntities,
  CL_Disconnect,
} = await import("../../../src/core/client/cl_main.ts");
const { mod_brush, mod_alias } = await import(
  "../../../src/core/model/mod_types.ts"
);
const { Mod_FindName } = await import(
  "../../../src/core/model/mod_shared.ts"
);
const { sv } = await import("../../../src/core/server/server.ts");
const { AUDIO_RegisterDriver } = await import(
  "../../../src/platform/ports/audio_port.ts"
);
const { cls, cl, cl_entities } = await import(
  "../../../src/core/client/client.ts"
);
const { TC_BindClientHost } = await import("../../support/client_host_bind.js");
const cmd = await import("../../../src/core/console/cmd.ts");
const { HOST_NETINTERVAL } = await import("../../../src/core/host/host.ts");
const {
  CL_GetEntityFrame,
  CL_ResetPrediction,
  CL_SetPlayerInfo,
  CL_SetServerSequence,
  CL_SetValidSequence,
} = await import("../../../src/core/client/cl_pred.ts");
const { Cvar_FindVar, Cvar_RegisterVariable } = await import(
  "../../../src/core/console/cvar.ts"
);
const { PS_NOLERP, PS_BOX } = await import(
  "../../../src/games/shared/protocol.ts"
);
const view = await import("../../../src/core/client/view.ts");
const { CL_KeepaliveMessage } = await import(
  "../../../src/core/client/cl_parse.ts"
);
const client = await import("../../../src/core/client/client.ts");

Deno.test("remote client state changes invalidate map-owned models", () => {
  const brush = Mod_FindName("__test_remote_clear_brush.bsp");
  const alias = Mod_FindName("__test_remote_clear_alias.mdl");
  const oldActive = sv.active;
  const oldSignon = cls.signon;
  const oldBrushType = brush.type;
  const oldBrushNeedload = brush.needload;
  const oldAliasType = alias.type;
  const oldAliasNeedload = alias.needload;
  // Host_ClearMemory clears the signon of the client Host_Init installs
  const unbind = TC_BindClientHost();

  try {
    brush.type = mod_brush;
    brush.needload = false;
    alias.type = mod_alias;
    alias.needload = false;
    sv.active = false;
    cls.signon = 4;

    CL_ClearState();
    assertEqual(brush.needload, true, "remote brush invalidation");
    assertEqual(alias.needload, false, "remote alias cache retention");
    assertEqual(cls.signon, 0, "remote host memory clear");

    brush.needload = false;
    sv.active = true;
    cls.signon = 3;

    CL_ClearState();
    assertEqual(brush.needload, false, "local brush cache retention");
    assertEqual(cls.signon, 3, "local host memory retention");
  } finally {
    unbind();
    sv.active = oldActive;
    cls.signon = oldSignon;
    brush.type = oldBrushType;
    brush.needload = oldBrushNeedload;
    alias.type = oldAliasType;
    alias.needload = oldAliasNeedload;
  }
});

Deno.test("client initialization registers all demo commands", () => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  CL_Init();

  for (const command of ["record", "stop", "playdemo", "timedemo"]) {
    assertEqual(
      cmd.Cmd_Exists(command),
      true,
      `${command} command registration`,
    );
  }
});

Deno.test("entities lists an entity with an unknown model index", () => {
  cmd.Cbuf_Init();
  cmd.Cmd_Init();
  CL_Init();
  const saved = { num: cl.num_entities, model: cl_entities[0].model };
  try {
    cl.num_entities = 1;
    // what cl.model_precache[n] gives for an index past its end: printed as
    // EMPTY, not read as a model
    cl_entities[0].model = undefined;
    cmd.Cmd_ExecuteString("entities", cmd.src_command);
  } finally {
    cl.num_entities = saved.num;
    cl_entities[0].model = saved.model;
  }
});

// With renderer/network isolation (host_maxfps above 72 or 0) a local
// server's entities, and the camera, lerp between its 72 Hz ticks, as in
// Ironwail cl_main.c CL_LerpPoint / CL_RelinkEntities. In WinQuake's single
// loop they still snap to the newest message.

function withClientState(fn) {
  const old = {
    active: sv.active,
    interval: host_timing.host_netinterval,
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };
  try {
    cls.demoplayback = false;
    cls.timedemo = false;
    fn();
  } finally {
    sv.active = old.active;
    host_timing.host_netinterval = old.interval;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
}

Deno.test("CL_LerpPoint lerps a local server only under isolation", () => {
  withClientState(() => {
    sv.active = true;
    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.0 + HOST_NETINTERVAL;

    host_timing.host_netinterval = 0;
    cl.time = 1.0 + HOST_NETINTERVAL / 2;
    assertNear(CL_LerpPoint(), 1, 1e-4, "single loop frac");
    assertNear(cl.time, cl.mtime[0], 1e-4, "single loop snaps cl.time");

    host_timing.host_netinterval = HOST_NETINTERVAL;
    cl.time = 1.0 + HOST_NETINTERVAL / 4;
    assertNear(CL_LerpPoint(), 0.25, 1e-4, "isolated frac");
    assertNear(cl.time, 1.0 + HOST_NETINTERVAL / 4, 1e-4, "cl.time kept");
  });
});

Deno.test("the camera lerps between a local server's ticks under isolation", () => {
  if (Cvar_FindVar("chase_active") === null) {
    Cvar_RegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    maxclients: cl.maxclients,
    num: cl.num_entities,
    view: cl.viewentity,
    model: cl.model_precache[1],
  };
  const ent = cl_entities[1];
  const oldEnt = { model: ent.model, origin: Array.from(ent.origin) };
  const zero = new Float32Array(3);
  let seq = 0;

  // one server message: the player at x, mtime moved on by one tick
  function message(x) {
    seq++;
    cl.mtime[1] = cl.mtime[0];
    cl.mtime[0] += HOST_NETINTERVAL;
    CL_SetServerSequence(seq);
    CL_SetValidSequence(seq);
    CL_GetEntityFrame(seq).packet_entities.num_entities = 0;
    CL_SetPlayerInfo(0, [x, 0, 0], zero, 0, 0, 0, 0, 0, 0, null, 1, 0);
  }

  withClientState(() => {
    try {
      CL_ResetPrediction();
      sv.active = true; // no client prediction: the camera is ent.origin
      cl.maxclients = 1;
      cl.viewentity = 1;
      cl.num_entities = 2;
      cl.model_precache[1] = { name: "progs/player.mdl", flags: 0 };
      cl.mtime[0] = 1.0;

      host_timing.host_netinterval = HOST_NETINTERVAL;
      message(100);
      message(110);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 105, 1e-4, "isolated: halfway between ticks");

      cl.time = cl.mtime[0];
      CL_RelinkEntities();
      assertNear(ent.origin[0], 110, 1e-4, "isolated: at the newest tick");

      // a teleport doesn't lerp
      message(400);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 400, 1e-4, "teleport");

      // WinQuake's single loop: the newest server origin, as before
      host_timing.host_netinterval = 0;
      message(410);
      cl.time = cl.mtime[1] + HOST_NETINTERVAL / 2;
      CL_RelinkEntities();
      assertNear(ent.origin[0], 410, 1e-4, "single loop");
    } finally {
      CL_ResetPrediction();
      cl.maxclients = old.maxclients;
      cl.num_entities = old.num;
      cl.viewentity = old.view;
      cl.model_precache[1] = old.model;
      ent.model = oldEnt.model;
      ent.origin.set(oldEnt.origin);
    }
  });
});

// MP-5: MOVETYPE_STEP entities (PS_NOLERP) snap to each packet instead of
// lerping, like NQ's U_NOLERP.
function sendPacket(seq, x) {
  CL_SetServerSequence(seq);
  CL_SetValidSequence(seq);
  const pak = CL_GetEntityFrame(seq).packet_entities;
  pak.num_entities = 2;
  for (let i = 0; i < 2; i++) {
    const s = pak.state(i);
    s.number = 2 + i;
    s.modelindex = 1;
    s.origin[0] = x;
    s.angles[1] = x;
    // entity 2 is a walking monster, entity 3 isn't
    s.solid = i === 0 ? PS_BOX | PS_NOLERP : PS_BOX;
  }
}

Deno.test("CL_LinkPacketEntities snaps PS_NOLERP entities", () => {
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    model: cl.model_precache[1],
    time: cl.time,
    m0: cl.mtime[0],
    m1: cl.mtime[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
  };

  try {
    CL_ResetPrediction();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.num_entities = 4;
    cl.model_precache[1] = { name: "progs/ogre.mdl", flags: 0, synctype: 0 };

    cl.mtime[1] = 0.9;
    cl.mtime[0] = 1.0;
    cl.time = 0.95;
    sendPacket(1, 0);
    CL_RelinkEntities();

    cl.mtime[1] = 1.0;
    cl.mtime[0] = 1.1;
    cl.time = 1.05; // halfway between the two packets
    sendPacket(2, 10);
    CL_RelinkEntities();

    assertNear(cl_entities[2].origin[0], 10, 1e-4, "nolerp origin");
    assertNear(cl_entities[2].angles[1], 10, 1e-4, "nolerp angles");
    assertNear(cl_entities[3].origin[0], 5, 1e-4, "lerped origin");
    assertNear(cl_entities[3].angles[1], 5, 1e-4, "lerped angles");
  } finally {
    CL_ResetPrediction();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.model_precache[1] = old.model;
    cl.time = old.time;
    cl.mtime[0] = old.m0;
    cl.mtime[1] = old.m1;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
  }
});

// cl_lerp.ts: against a remote PROTOCOL_ICARO server, packet entities are
// drawn at the render time, between the snapshots each side of it, even when
// a frame parses several.
Deno.test("packet entities are drawn where their snapshots put them at the render time", async () => {
  const lerp = await import("../../../src/core/client/cl_lerp.ts");
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    model: cl.model_precache[1],
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
    realtime: host_timing.realtime,
    frametime: host_timing.host_frametime,
  };
  try {
    CL_ResetPrediction();
    lerp.CL_LerpReset();
    sv.active = false;
    cls.demoplayback = false;
    cls.timedemo = false;
    cl.maxclients = 1;
    cl.num_entities = 4;
    cl.model_precache[1] = { name: "progs/ogre.mdl", flags: 0, synctype: 0 };
    host_timing.host_frametime = 0.1;

    // snapshot n at server time 1 + n / 10 puts both entities at 10 n. It
    // arrives at realtime n / 10, except that from the 20th two come in each
    // frame
    const frames = [];
    for (let n = 1; n < 20; n++) frames.push([n / 10, [n]]);
    for (let n = 20; n < 30; n += 2) frames.push([(n + 1) / 10, [n, n + 1]]);
    for (const [frame, packets] of frames) {
      host_timing.realtime = frame;
      for (const n of packets) {
        cl.mtime[1] = cl.mtime[0];
        cl.mtime[0] = 1 + n / 10;
        sendPacket(n, 10 * n);
        CL_GetEntityFrame(n).server_sequence = n; // as parsed
        CL_GetEntityFrame(n).invalid = false;
        lerp.CL_LerpAddSnapshot(n, cl.mtime[0]);
      }
      CL_RelinkEntities();
      // no earlier than the first snapshot
      const time = Math.max(lerp.CL_LerpTime(), 1.1);
      assertNear(
        cl_entities[3].origin[0],
        100 * (time - 1),
        1e-3,
        "at " + time,
      );
      const to = lerp.CL_LerpToSequence();
      assertEqual(cl_entities[2].origin[0], 10 * to, "nolerp");
    }
    assertEqual(
      lerp.CL_LerpToSequence() - lerp.CL_LerpFromSequence(),
      1,
      "not between two snapshots in a row",
    );
    const frac = lerp.CL_LerpFrac();
    assert(frac > 0 && frac < 1, "not between them: " + frac);
  } finally {
    CL_ResetPrediction();
    lerp.CL_LerpReset();
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.model_precache[1] = old.model;
    cls.demoplayback = old.demo;
    cls.timedemo = old.timedemo;
    host_timing.realtime = old.realtime;
    host_timing.host_frametime = old.frametime;
  }
});

// R_Mirror draws cl_entities[cl.viewentity] in reflections, so CL_LinkPlayers
// fills it in from svc_playerinfo even though it doesn't add it to the
// visedicts list (cl_main.c CL_RelinkEntities does the same).
Deno.test("CL_LinkPlayers fills in the view entity without drawing it", async () => {
  const client = await import("../../../src/core/client/client.ts");
  const { CL_SetPlayerInfo, CL_SetServerState, CL_PredictMove, cl_simorg } =
    await import("../../../src/core/client/cl_pred.ts");
  const { Cvar_RegisterVariable, Cvar_Set, Cvar_FindVar } = await import(
    "../../../src/core/console/cvar.ts"
  );
  if (Cvar_FindVar("chase_active") === null) {
    Cvar_RegisterVariable({ name: "chase_active", string: "0", value: 0 });
  }
  const old = {
    active: sv.active,
    maxclients: cl.maxclients,
    num: cl.num_entities,
    view: cl.viewentity,
    model: cl.model_precache[1],
    m0: cl.mtime[0],
    demo: cls.demoplayback,
    chase: Cvar_FindVar("chase_active").string,
  };
  const ent = cl_entities[1];
  const oldEnt = {
    model: ent.model,
    frame: ent.frame,
    origin: Array.from(ent.origin),
  };
  const zero = new Float32Array(3);

  function serverFrame(seq, modelindex) {
    CL_SetServerSequence(seq);
    CL_SetValidSequence(seq);
    CL_GetEntityFrame(seq).packet_entities.num_entities = 0;
    CL_SetPlayerInfo(
      0,
      [100, 0, 0],
      zero,
      3,
      0,
      0,
      0,
      0,
      0,
      null,
      modelindex,
      0,
    );
  }

  try {
    CL_ResetPrediction();
    cls.demoplayback = false;
    cl.maxclients = 1;
    cl.viewentity = 1;
    cl.num_entities = 2;
    cl.mtime[0] = 1.0;
    const player = { name: "progs/player.mdl", flags: 0, synctype: 0 };
    cl.model_precache[1] = player;

    // predicted origin (50) differs from the server's (100)
    CL_SetServerState([50, 0, 0], zero, true);
    sv.active = true; // CL_PredictMove copies the server state, no pmove
    CL_PredictMove();
    sv.active = false;
    if (cl_simorg[0] !== 50) {
      throw new Error(`cl_simorg: expected 50, got ${cl_simorg[0]}`);
    }

    serverFrame(1, 1);
    CL_RelinkEntities();

    if (ent.model !== player) throw new Error("view entity model not set");
    if (ent.frame !== 3) {
      throw new Error(`view entity frame: expected 3, got ${ent.frame}`);
    }
    if (ent.origin[0] !== 100) {
      throw new Error(
        `view entity origin: expected the server's 100, got ${ent.origin[0]}`,
      );
    }
    if (cl_state.cl_numvisedicts !== 0) {
      throw new Error("view entity added to cl_visedicts");
    }

    // chase camera: drawn, at the predicted origin
    Cvar_Set("chase_active", "1");
    serverFrame(2, 1);
    CL_RelinkEntities();
    Cvar_Set("chase_active", "0");
    if (cl_state.cl_numvisedicts !== 1 || client.cl_visedicts[0] !== ent) {
      throw new Error("chase: view entity not in cl_visedicts");
    }
    if (ent.origin[0] !== 50) {
      throw new Error(
        `chase: expected the predicted origin 50, got ${ent.origin[0]}`,
      );
    }

    // no model, then not in the server frame at all
    serverFrame(3, 0);
    ent.model = player;
    CL_RelinkEntities();
    if (ent.model !== null) {
      throw new Error("view entity model kept after modelindex 0");
    }

    serverFrame(4, 1);
    CL_SetServerSequence(5);
    CL_SetValidSequence(5);
    CL_GetEntityFrame(5).packet_entities.num_entities = 0;
    ent.model = player;
    CL_RelinkEntities();
    if (ent.model !== null) {
      throw new Error("view entity model kept while the player is inactive");
    }
  } finally {
    CL_ResetPrediction();
    Cvar_Set("chase_active", old.chase);
    sv.active = old.active;
    cl.maxclients = old.maxclients;
    cl.num_entities = old.num;
    cl.viewentity = old.view;
    cl.model_precache[1] = old.model;
    cl.mtime[0] = old.m0;
    cls.demoplayback = old.demo;
    ent.model = oldEnt.model;
    ent.frame = oldEnt.frame;
    ent.origin.set(oldEnt.origin);
  }
});

const { ca_connected, ca_disconnected } = client;

const net = await import("../../../src/core/net/net.ts");

const { SZ_Alloc, SZ_Clear, SZ_Write } = await import(
  "../../../src/core/common/common.ts"
);

const { svc_nop, svc_time, svc_print, clc_nop } = await import(
  "../../../src/games/shared/protocol.ts"
);

Deno.test("CL_Disconnect clears the intermission and colour shifts", () => {
  const saved = {
    state: cls.state,
    demo: cls.demoplayback,
    timedemo: cls.timedemo,
    signon: cls.signon,
    intermission: cl.intermission,
    cshift: view.cshift_empty.percent,
    blend: Float32Array.from(view.v_blend),
  };

  try {
    cls.state = ca_disconnected;
    cls.demoplayback = false;
    cl.intermission = 2;
    view.cshift_empty.percent = 50;
    view.v_blend.set([1, 0.5, 0.25, 0.75]);

    CL_Disconnect();

    assertEqual(cl.intermission, 0, "intermission");
    assertEqual(view.cshift_empty.percent, 0, "v_cshift percent");
    for (let i = 0; i < 4; i++) {
      assertEqual(view.v_blend[i], 0, "v_blend[" + i + "]");
    }
  } finally {
    cls.state = saved.state;
    cls.demoplayback = saved.demo;
    cls.timedemo = saved.timedemo;
    cls.signon = saved.signon;
    cl.intermission = saved.intermission;
    view.cshift_empty.percent = saved.cshift;
    view.v_blend.set(saved.blend);
  }
});

// Runs fn connected to a fake net driver whose queue holds the given server
// messages ({ reliable, bytes }). Returns what the client sent reliably.
function withFakeServer(queue, fn) {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.net_drivers[FAKE_DRIVER];
  const restoreSockets = useSockets(1);
  const saved = {
    state: cls.state,
    netcon: cls.netcon,
    demoplayback: cls.demoplayback,
    demonum: cls.demonum,
    svactive: sv.active,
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
  const savedNow = performance.now;

  const sent = [];
  net.net_drivers[FAKE_DRIVER] = {
    initialized: true,
    QGetMessage(_sock) {
      if (queue.length === 0) {
        return 0;
      }
      const msg = queue.shift();
      SZ_Clear(net.net_message);
      SZ_Write(net.net_message, msg.bytes, msg.bytes.length);
      return msg.reliable ? 1 : 2;
    },
    QSendMessage(_sock, data) {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    SendUnreliableMessage() {
      return 1;
    },
    Close() {},
  };

  try {
    // more than 5 s after the last keepalive
    performance.now = () => 1e9;

    const sock = openSocket({ driver: FAKE_DRIVER, lastMessageTime: 1e9 });

    cls.state = ca_connected;
    cls.netcon = sock;
    cls.demoplayback = false;
    cls.demonum = -1;
    sv.active = false;
    SZ_Alloc(cls.message, 1024);

    msg_state.net_message = net.net_message;
    net.net_message.data = new Uint8Array(1024);
    net.net_message.maxsize = 1024;

    fn();
    return sent;
  } finally {
    performance.now = savedNow;
    net.net_drivers[FAKE_DRIVER] = savedDriver;
    restoreSockets();
    cls.state = saved.state;
    cls.netcon = saved.netcon;
    cls.demoplayback = saved.demoplayback;
    cls.demonum = saved.demonum;
    sv.active = saved.svactive;
    cls.message.data = savedClientMessage.data;
    cls.message.maxsize = savedClientMessage.maxsize;
    SZ_Clear(cls.message);
    net.net_message.data = savedMessage.data;
    net.net_message.maxsize = savedMessage.maxsize;
    net.net_message.cursize = savedMessage.cursize;
    msg_state.net_message = savedCommonMessage;
  }
}

Deno.test("CL_KeepaliveMessage reads queued datagrams and sends a nop", () => {
  const queue = [
    { reliable: false, bytes: new Uint8Array([svc_nop]) },
    // a stale entity update from before a level change
    { reliable: false, bytes: new Uint8Array([svc_time, 1, 2, 3, 4]) },
  ];

  const sent = withFakeServer(queue, () => {
    // the message being parsed (CL_ParseServerInfo's)
    SZ_Clear(net.net_message);
    SZ_Write(net.net_message, new Uint8Array([9, 8, 7]), 3);

    CL_KeepaliveMessage();

    assertEqual(queue.length, 0, "queued messages read");
    assertEqual(net.net_message.cursize, 3, "net_message size restored");
    assertEqual(
      Array.from(net.net_message.data.subarray(0, 3)).join(","),
      "9,8,7",
      "net_message data restored",
    );
    assertEqual(cls.message.cursize, 0, "cls.message cleared");
  });

  assertEqual(sent.length, 1, "reliable messages sent");
  assertEqual(sent[0].join(","), String(clc_nop), "clc_nop sent");
});

Deno.test("CL_KeepaliveMessage errors on a reliable message", () => {
  const queue = [{ reliable: true, bytes: new Uint8Array([svc_print, 0]) }];

  // Host_Error disconnects through the ClientHost Host_Init installs
  const unbind = TC_BindClientHost({ CL_Disconnect });
  withFakeServer(queue, () => {
    SZ_Clear(net.net_message);
    let thrown = null;
    try {
      CL_KeepaliveMessage();
    } catch (e) {
      thrown = e;
    } finally {
      unbind();
    }

    assertEqual(
      thrown !== null &&
        thrown.message.startsWith(
          "Host_Error: CL_KeepaliveMessage: received a message",
        ),
      true,
      "Host_Error",
    );
    assertEqual(cls.state, ca_disconnected, "disconnected");
  });
});

Deno.test("CL_Disconnect stops the music (QuakeSpasm CL_Disconnect)", () => {
  let stops = 0;
  const state = cls.state;
  AUDIO_RegisterDriver({
    play() {},
    pause() {},
    resume() {},
    stop: () => stops++,
  });
  try {
    cls.state = ca_disconnected;
    CL_Disconnect();
    assertEqual(stops, 1, "stopped");
  } finally {
    cls.state = state;
  }
});
