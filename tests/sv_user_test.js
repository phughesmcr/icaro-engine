// sv_user.ts: client commands and movement on the server.
import { assert, assertNear } from "./support/assert.js";
import { openSocket } from "./support/net_sockets.js";
import {
  client_t,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../src/core/server/server.ts";
import { edict_t } from "../src/core/progs/progs.ts";
import { sv_maxspeed, SV_Physics_Noclip } from "../src/core/server/sv_phys.ts";
import {
  sv_altnoclip,
  SV_ClientCommandAllowed,
  SV_ClientThink,
  SV_ExecuteUserCommand,
  SV_MoveAllowed,
} from "../src/core/server/sv_user.ts";
import {
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
} from "../src/core/server/server.ts";
import { CLIENT_OK } from "../src/platform/trust.ts";
import { SV_TestState } from "./support/sv_test_state.js";
import { sizebuf_t, SZ_Clear } from "../src/core/common/common.ts";
import {
  Cmd_AddCommand,
  Cmd_ExecuteString,
  src_command,
} from "../src/core/console/cmd.ts";
import {
  clc_move,
  clc_nop,
  svc_stufftext,
} from "../src/games/shared/protocol.ts";
import { SV_WriteMovevars } from "../src/core/server/sv_main.ts";
import {
  movevars,
  PlayerMove,
  PM_MOVETYPE_NOCLIP,
  pmove,
} from "../src/core/client/pmove.ts";
import { CL_InitPrediction } from "../src/core/client/cl_pred.ts";
import { host_state, host_timing } from "../src/core/host_state.ts";

// A client's usercmd_t is a struct inside client_t in C (server.h), zeroed by
// SV_ConnectClient's memset, so SV_ClientThink can always read it. A client
// that spawns before its first clc_move (a browser-hosted room whose host was
// paused while the joiner's signon queued up) used to reach SV_AirMove with
// a null cmd and throw, which stopped the host's frame loop.
function makeAirbornePlayer() {
  const ent = new edict_t(1, 106);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.movetype = MOVETYPE_WALK;
  ent.v.health = 100;
  ent.v.flags = 0; // not on ground: SV_AirMove's air branch
  ent.v.velocity.set([30, -20, 0]);
  return ent;
}

function think(client) {
  const ent = makeAirbornePlayer();
  client.edict = ent;
  const restore = SV_TestState({
    sv: { time: 10, edicts: [], num_edicts: 1 },
    globals: { self: 0, other: 0, time: 0 },
    phys: { SV_LinkEdict: () => {}, EDICT_TO_PROG: () => 0 },
    user: { V_CalcRoll: () => 0 },
    client,
    player: ent,
    frametime: 1 / 72,
  });
  try {
    SV_ClientThink(client);
  } finally {
    restore();
  }
  return ent;
}

Deno.test("client_t starts with a zeroed usercmd, as C's memset leaves it", () => {
  const client = new client_t();
  assert(client.cmd !== null, "cmd is null");
  assert(client.cmd.forwardmove === 0, "forwardmove");
  assert(client.cmd.sidemove === 0, "sidemove");
  assert(client.cmd.upmove === 0, "upmove");
  assert(new client_t().cmd !== client.cmd, "clients share one cmd");
});

Deno.test("SV_ClientThink runs a spawned client that has sent no clc_move", () => {
  const ent = think(new client_t());
  // no movement asked for: the air branch leaves the velocity alone
  assert(ent.v.velocity[0] === 30, "velocity x " + ent.v.velocity[0]);
  assert(ent.v.velocity[1] === -20, "velocity y " + ent.v.velocity[1]);
});

Deno.test("SV_ClientThink runs a hand-built client whose cmd is null", () => {
  const client = { cmd: null };
  think(client);
  assert(client.cmd !== null, "cmd still null");
  assert(client.cmd.forwardmove === 0, "forwardmove");
});

// sv_altnoclip (johnfitz, FitzQuake/Ironwail sv_user.c): noclip flies where
// v_angle points, with upmove doubled and the speed capped at sv_maxspeed.
// The server sends the cvar to the client as _movevars argument 13 so that
// NetQuake-physics prediction (pmove.ts) does the same.
// Server side: SV_ClientThink then SV_Physics_Client's MOVETYPE_NOCLIP case
const hostClient = { cmd: { forwardmove: 0, sidemove: 0, upmove: 0 } };

/** Returns the function that restores the server state */
function setupServer() {
  return SV_TestState({
    sv: { time: 10, edicts: [], num_edicts: 1 },
    globals: { self: 0, other: 0, time: 0 },
    phys: { SV_LinkEdict: () => {}, EDICT_TO_PROG: () => 0 },
    user: { V_CalcRoll: () => 0 },
    client: hostClient,
  });
}

function makeNoclipPlayer(origin) {
  const ent = new edict_t(1, 106);
  ent.v.origin.set(origin);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.movetype = MOVETYPE_NOCLIP;
  ent.v.health = 100;
  return ent;
}

// The view angles used below are multiples of 360 / 65536 degrees, so the
// MSG_WriteAngle16 round trip and CL_QuantizeAngle leave them unchanged.
function serverFrame(ent, viewangles, move, dt) {
  host_timing.host_frametime = dt;
  host_state.sv_player = ent;
  hostClient.edict = ent;
  ent.v.v_angle.set(viewangles);
  hostClient.cmd.forwardmove = move[0];
  hostClient.cmd.sidemove = move[1];
  hostClient.cmd.upmove = move[2];
  SV_ClientThink(hostClient);
  SV_Physics_Noclip(ent);
}

// Client side: the same PlayerMove that CL_PredictUsercmd runs, in NetQuake mode
function clientFrame(origin, velocity, viewangles, move, dt) {
  pmove.origin.set(origin);
  pmove.velocity.set(velocity);
  pmove.angles.set(viewangles);
  pmove.nqphysics = true;
  pmove.spectator = false;
  pmove.dead = false;
  pmove.movetype = PM_MOVETYPE_NOCLIP;
  pmove.onground = false;
  pmove.waterlevel = 0;
  pmove.watertype = -1;
  pmove.teleporttime = 0;
  pmove.punchangle.fill(0);
  pmove.cmd.msec = dt * 1000;
  pmove.cmd.angles.set(viewangles);
  pmove.cmd.forwardmove = move[0];
  pmove.cmd.sidemove = move[1];
  pmove.cmd.upmove = move[2];
  pmove.cmd.buttons = 0;
  PlayerMove();
  origin.set(pmove.origin);
  velocity.set(pmove.velocity);
}

function withAltnoclip(value, fn) {
  const oldCvar = sv_altnoclip.value;
  const oldMovevar = movevars.altnoclip;
  const restore = setupServer();
  try {
    sv_altnoclip.value = value;
    movevars.altnoclip = value;
    fn();
  } finally {
    restore();
    sv_altnoclip.value = oldCvar;
    movevars.altnoclip = oldMovevar;
  }
}

// Run the server and the client side by side and require the same origin
// and velocity every frame
function runDifferential(name, viewangles, move) {
  const dt = 1 / 72;
  const ent = makeNoclipPlayer([0, 0, 0]);
  const origin = new Float32Array(3);
  const velocity = new Float32Array(3);

  for (let frame = 0; frame < 20; frame++) {
    serverFrame(ent, viewangles, move, dt);
    clientFrame(origin, velocity, viewangles, move, dt);
    for (let i = 0; i < 3; i++) {
      assertNear(
        origin[i],
        ent.v.origin[i],
        0.01,
        `${name} frame ${frame} origin[${i}]`,
      );
      assertNear(
        velocity[i],
        ent.v.velocity[i],
        0.01,
        `${name} frame ${frame} velocity[${i}]`,
      );
    }
  }

  return ent;
}

Deno.test("sv_altnoclip 1: noclip flies along v_angle, capped at sv_maxspeed", () => {
  withAltnoclip(1, () => {
    // pitch 45 looks down: forward is ( cos 45, 0, -sin 45 ) at yaw 0
    const ent = runDifferential("alt pitch 45", [45, 0, 0], [400, 0, 0]);
    const max = sv_maxspeed.value;
    assertNear(ent.v.velocity[0], max * Math.SQRT1_2, 0.01, "velocity x");
    assertNear(ent.v.velocity[1], 0, 0.01, "velocity y");
    assertNear(ent.v.velocity[2], -max * Math.SQRT1_2, 0.01, "velocity z");
  });
});

Deno.test("sv_altnoclip 1: upmove is doubled and speeds below sv_maxspeed are kept", () => {
  withAltnoclip(1, () => {
    const ent = runDifferential("alt upmove", [0, 90, 0], [0, 0, 100]);
    assertNear(ent.v.velocity[0], 0, 0.01, "velocity x");
    assertNear(ent.v.velocity[1], 0, 0.01, "velocity y");
    assertNear(ent.v.velocity[2], 200, 0.01, "velocity z");
  });
});

Deno.test("sv_altnoclip 0: noclip keeps id's SV_AirMove (pitch ignored, upmove not doubled)", () => {
  withAltnoclip(0, () => {
    const ent = runDifferential("id pitch 45", [45, 0, 0], [200, 0, 100]);
    // SV_AirMove moves on v.angles, whose pitch is -v_angle / 3, and
    // sets wishvel[ 2 ] to upmove for any movetype other than walk
    const pitch = 45 / 3 * Math.PI / 180;
    assertNear(ent.v.velocity[0], 200 * Math.cos(pitch), 0.01, "velocity x");
    assertNear(ent.v.velocity[2], 100, 0.01, "velocity z");
  });
});

function stufftextOf(msg) {
  assert(
    msg.cursize > 0 && msg.data[0] === svc_stufftext,
    "expected a stufftext",
  );
  return new TextDecoder().decode(msg.data.subarray(1, msg.cursize - 1));
}

let initialised = false;

function initPrediction() {
  if (initialised) {
    return;
  }
  initialised = true;
  try {
    CL_InitPrediction();
  } catch (e) {
    // cvar / command registration may already have happened in this isolate
    void e;
  }
}

Deno.test("the client takes sv_altnoclip from _movevars, and an older server's leaves it alone", () => {
  initPrediction();
  const oldCvar = sv_altnoclip.value;
  const oldMovevar = movevars.altnoclip;
  try {
    const msg = new sizebuf_t();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;

    // sv_main_test.js checks the server writes it as argument 13
    sv_altnoclip.value = 1;
    movevars.altnoclip = 0;
    SV_WriteMovevars(msg);
    const text = stufftextOf(msg);
    const args = text.trim().split(" ");
    Cmd_ExecuteString(text, src_command);
    assert(movevars.altnoclip === 1, `client altnoclip ${movevars.altnoclip}`);

    // a 13-argument _movevars from an older server leaves it alone
    Cmd_ExecuteString(args.slice(0, 13).join(" "), src_command);
    assert(movevars.altnoclip === 1, "short _movevars changed altnoclip");

    SZ_Clear(msg);
    sv_altnoclip.value = 0;
    SV_WriteMovevars(msg);
    Cmd_ExecuteString(stufftextOf(msg), src_command);
    assert(movevars.altnoclip === 0, `client altnoclip ${movevars.altnoclip}`);
  } finally {
    sv_altnoclip.value = oldCvar;
    movevars.altnoclip = oldMovevar;
  }
});

// Fuzzed client messages (S10): SV_RunClients on a server running the base's
// start map, with the client on a fake driver that hands it the case.

/** The commands a client sends, with arguments that stress their handlers */
const FUZZ_ARGS = ["", " 1", " -1", " 99999999999", ' "', " a b c", " %s%n"];

function clientCorpus({ FZ_Bytes }, common, protocol, names) {
  const { MSG_WriteByte, MSG_WriteShort, MSG_WriteFloat, MSG_WriteString } =
    common;
  const stringcmd = (text) =>
    FZ_Bytes((m) => {
      MSG_WriteByte(m, protocol.clc_stringcmd);
      MSG_WriteString(m, text);
    });
  const move = FZ_Bytes((m) => {
    MSG_WriteByte(m, protocol.clc_move);
    MSG_WriteFloat(m, 1);
    for (let i = 0; i < 3; i++) MSG_WriteShort(m, 8192);
    for (let i = 0; i < 3; i++) MSG_WriteShort(m, 200);
    MSG_WriteByte(m, 3);
    MSG_WriteByte(m, 10);
    MSG_WriteShort(m, 0x1234); // the move's sequence
  });
  const ext = (length, payload) =>
    FZ_Bytes((m) => {
      MSG_WriteByte(m, protocol.clc_icaro_ext);
      MSG_WriteShort(m, 7);
      MSG_WriteShort(m, length);
      for (let i = 0; i < payload; i++) MSG_WriteByte(m, i);
    });
  const commands = [
    Uint8Array.of(protocol.clc_nop),
    Uint8Array.of(protocol.clc_delta, 5),
    move,
    move,
    move,
    ext(0, 0),
    ext(6, 6),
  ];
  for (let i = 0; i < names.length; i++) {
    commands.push(stringcmd(names[i] + FUZZ_ARGS[i % FUZZ_ARGS.length]));
  }
  commands.push(stringcmd("say " + "x".repeat(600)));

  const known = [
    protocol.clc_nop,
    protocol.clc_disconnect,
    protocol.clc_move,
    protocol.clc_stringcmd,
    protocol.clc_delta,
    protocol.clc_icaro_ext,
    0xff, // reads as -1, C's end of message
  ];
  const opcodes = [];
  for (let i = 0; i < 256; i++) if (!known.includes(i)) opcodes.push(i);
  return {
    commands,
    bad: [
      ext(1, 0),
      ext(0x7fff, 4),
      ext(0xffff, 4),
      Uint8Array.of(protocol.clc_disconnect),
    ],
    opcodes,
    captured: [],
  };
}

// Runs SV_ReadClientMessage once over queued messages: moves are unreliable
// (NET_GetMessage 2) and anything else here is reliable (1).
async function reader() {
  const net = await import("../src/core/net/net.ts");
  const { SZ_Write } = await import("../src/core/common/common.ts");
  const { SV_ReadClientMessage } = await import(
    "../src/core/server/sv_user.ts"
  );
  const queue = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const sock = new net.qsocket_t();
  sock.disconnected = false;
  sock.driver = driver;
  sock.lastMessageTime = Infinity; // never times out
  const edict = { v: { v_angle: new Float32Array(3) } };
  const client = {
    active: true,
    move_tokens: SV_MOVE_FLOOD_BURST,
    move_time: 0,
    netconnection: sock,
    edict,
    cmd: { forwardmove: 0, sidemove: 0, upmove: 0 },
    ping_times: new Float32Array(16),
    num_pings: 0,
  };
  return {
    queue,
    edict,
    client,
    read() {
      const savedDriver = net.net_drivers[driver];
      const savedData = net.net_message.data;
      const savedMaxsize = net.net_message.maxsize;
      const savedClient = host_state.host_client;
      const savedPlayer = host_state.sv_player;
      net.net_drivers[driver] = {
        initialized: true,
        QGetMessage() {
          if (queue.length === 0) return 0;
          const bytes = queue.shift();
          SZ_Clear(net.net_message);
          SZ_Write(net.net_message, bytes, bytes.length);
          return bytes[0] === clc_move ? 2 : 1;
        },
      };
      net.net_message.data = new Uint8Array(64);
      net.net_message.maxsize = 64;
      try {
        assert(SV_ReadClientMessage(client), "client kept");
      } finally {
        host_state.host_client = savedClient;
        host_state.sv_player = savedPlayer;
        net.net_message.data = savedData;
        net.net_message.maxsize = savedMaxsize;
        net.net_drivers[driver] = savedDriver;
      }
    },
  };
}

// One clc_move as CL_SendMove writes it: no look angles or movement
function move(buttons, impulse = 0, sequence = 0) {
  const body = [...new Array(16).fill(0), buttons, impulse];
  return Uint8Array.of(clc_move, ...body, sequence & 0xff, sequence >> 8);
}

Deno.test("a read keeps the sequence of the newest move", async () => {
  const { queue, client, read } = await reader();

  queue.push(move(0, 0, 0x0102), move(0, 0, 0xfffe));
  read();
  assert(client.move_sequence === 0xfffe, `got ${client.move_sequence}`);
});

Deno.test("a button pressed by any move of a read is held for that frame", async () => {
  const { queue, edict, read } = await reader();

  queue.push(move(3), move(0));
  read();
  assert(queue.length === 0, "both moves read");
  assert(edict.v.button0 === 1 && edict.v.button2 === 1, "taps kept");

  queue.push(move(0));
  read();
  assert(edict.v.button0 === 0 && edict.v.button2 === 0, "taps over");
});

Deno.test("a held button's release takes effect in the read that has it", async () => {
  const { queue, edict, read } = await reader();

  queue.push(move(2));
  read();
  queue.push(move(2), move(0));
  read();
  assert(edict.v.button2 === 0, "released");

  queue.push(move(2));
  read();
  queue.push(move(0), move(2), move(0));
  read();
  assert(edict.v.button2 === 1, "a new press between releases is held");
});

Deno.test("one read takes at most 32 moves and leaves the rest queued", async () => {
  const { queue, edict, read } = await reader();

  for (let i = 1; i <= 40; i++) queue.push(move(0, i));
  read();
  assert(queue.length === 8, "left " + queue.length);
  assert(edict.v.impulse === 32, "last impulse read " + edict.v.impulse);
  read();
  assert(queue.length === 0, "drained");
});

Deno.test("one read takes at most 10 reliable messages", async () => {
  const { queue, read } = await reader();

  for (let i = 0; i < 12; i++) queue.push(Uint8Array.of(clc_nop));
  read();
  assert(queue.length === 2, "left " + queue.length);
});

Deno.test("fuzzed client messages never throw, and a bad client is dropped", async () => {
  const fuzz = await import("./support/fuzz.js");
  const { TD_WithBasePak } = await import("./support/test_data.js");
  const { headless_init, headless_map } = await import(
    "../src/app/headless_host.ts"
  );
  const { contentGame } = await import("../src/app/client_games.ts");
  await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
  await headless_map("start");

  const net = await import("../src/core/net/net.ts");
  const common = await import("../src/core/common/common.ts");
  const protocol = await import("../src/games/shared/protocol.ts");
  const { Cmd_ClientNames } = await import("../src/core/console/cmd.ts");
  const { sv, svs } = await import("../src/core/server/server.ts");
  const { SV_ConnectClient } = await import("../src/core/server/sv_main.ts");
  const { SV_RunClients } = await import("../src/core/server/sv_user.ts");
  const { msg_state } = await import("../src/core/common/msg_state.ts");
  const { net_state } = await import("../src/core/net/net_state.ts");

  const corpus = clientCorpus(fuzz, common, protocol, Cmd_ClientNames());

  const queue = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.net_drivers[driver];
  net.net_drivers[driver] = {
    initialized: true,
    QGetMessage() {
      if (queue.length === 0) return 0;
      const bytes = queue.shift();
      SZ_Clear(net.net_message);
      common.SZ_Write(net.net_message, bytes, bytes.length);
      return 1;
    },
    QSendMessage: () => 1,
    SendUnreliableMessage: () => 1,
    CanSendMessage: () => true,
    Close() {},
  };

  const client = svs.clients[0];
  const loopback = client.netconnection;
  function connect() {
    // SV_DropClient closes it
    const sock = openSocket({
      driver,
      address: "fuzz",
      lastMessageTime: Infinity, // never times out
    });
    net_state.net_activeconnections++;
    client.netconnection = sock;
    SV_ConnectClient(0);
    client.spawned = true;
  }

  const quiet = fuzz.FZ_Quiet();
  const guard = fuzz.FZ_BoundReads(msg_state);
  try {
    connect();
    let dropped = 0;
    let kept = 0;
    // every command has to be one the server accepts, or "truncated" and
    // "opcode" cases could pass for the wrong reason
    for (const bytes of corpus.commands) {
      queue.push(bytes);
      SV_RunClients();
      assert(client.active, "a valid command dropped the client: " + bytes);
      sv.paused = false;
    }
    fuzz.FZ_Run({ count: 4000, corpus }, (c) => {
      guard.reset();
      queue.length = 0;
      // a second message in the same frame checks that reading goes on
      queue.push(c.bytes, corpus.commands[0]);
      SZ_Clear(client.message);
      SV_RunClients();
      if (client.active) {
        assert(!c.mustFail, "the bad client was not dropped");
        assert(queue.length === 0, "messages left unread");
        kept++;
      } else {
        assert(client.netconnection === null, "dropped but still connected");
        dropped++;
        connect();
      }
      sv.paused = false;
    });
    assert(dropped > 1000 && kept > 500, `dropped ${dropped}, kept ${kept}`);
  } finally {
    guard.restore();
    quiet();
    net.net_drivers[driver] = savedDriver;
    client.netconnection = loopback;
  }
});

Deno.test("host_client is the client only while its command runs, and nests", () => {
  const guest = { name: "guest", privileged: false };
  const host = { name: "host", privileged: false };
  const seen = [];
  Cmd_AddCommand("ctx_outer", () => {
    seen.push(host_state.host_client);
    // clientcommand from QuakeC, run for another client inside this one's
    SV_ExecuteUserCommand(host, "ctx_inner", true);
    seen.push(host_state.host_client);
  }, CLIENT_OK);
  Cmd_AddCommand(
    "ctx_inner",
    () => seen.push(host_state.host_client),
    CLIENT_OK,
  );
  const saved = host_state.host_client;
  host_state.host_client = null;
  try {
    SV_ExecuteUserCommand(guest, "ctx_outer", false);
    assert(seen.length === 3, "ran " + seen.length);
    assert(seen[0] === guest, "outer sees its client");
    assert(seen[1] === host, "clientcommand sees the client it runs for");
    assert(seen[2] === guest, "outer's client is back after clientcommand");
    assert(host_state.host_client === null, "null after the command");

    Cmd_AddCommand("ctx_throw", () => {
      throw new Error("ctx_throw");
    }, CLIENT_OK);
    let threw = false;
    try {
      SV_ExecuteUserCommand(guest, "ctx_throw", false);
    } catch {
      threw = true;
    }
    assert(threw, "the error reaches the caller");
    assert(host_state.host_client === null, "null after a command throws");
  } finally {
    host_state.host_client = saved;
  }
});

Deno.test("a client's command must be a listed word, not only start with one", () => {
  Cmd_AddCommand("say", () => {}, CLIENT_OK);
  Cmd_AddCommand("say_team", () => {}, CLIENT_OK);
  for (const text of ["say hi", "SAY hi", "say", 'say"', "say\n", "ban x"]) {
    // COM_Parse ends a word at white space and at {}()':
    const expected = text !== 'say"';
    assert(SV_ClientCommandAllowed(text) === expected, JSON.stringify(text));
  }
  for (const text of ["say_team hi", "say:x", "say(x)"]) {
    assert(SV_ClientCommandAllowed(text), "allowed " + text);
  }
  for (const text of ["sayfoo", "say_teams", "banana", " say", "kickban"]) {
    assert(SV_ClientCommandAllowed(text) === false, "refused " + text);
  }
});

/** Moves `client` is allowed from arrivals, a list of { at, count } */
function allowed(client, arrivals) {
  let taken = 0;
  let sent = 0;
  for (const { at, count } of arrivals) {
    for (let i = 0; i < count; i++) {
      sent++;
      if (SV_MoveAllowed(client, at)) taken++;
    }
  }
  return { taken, sent };
}

Deno.test("the flood limit passes 72 moves a second, bunched by jitter", () => {
  // a minute of a 72 Hz client read by a 20 Hz server, which gets nothing for
  // a second and a half in every five and then all of it at once
  const arrivals = [];
  let due = 0;
  for (let tick = 1; tick <= 1200; tick++) {
    due += 72 / 20;
    if (tick % 100 >= 70) continue;
    arrivals.push({ at: 100 + tick / 20, count: Math.floor(due) });
    due -= Math.floor(due);
  }
  const { taken, sent } = allowed(new client_t(), arrivals);
  assert(sent > 4200, "sent " + sent);
  assert(taken === sent, `${sent - taken} of ${sent} refused`);
});

Deno.test("the flood limit holds a flooding client to its rate", () => {
  // ten seconds of 640 a second, all that a 20 Hz server reads
  const arrivals = [];
  for (let tick = 1; tick <= 200; tick++) {
    arrivals.push({ at: 100 + tick / 20, count: 32 });
  }
  const { taken } = allowed(new client_t(), arrivals);
  const most = SV_MOVE_FLOOD_BURST + 10 * SV_MOVE_FLOOD_RATE;
  assert(taken <= most && taken > most - 10, `took ${taken}, limit ${most}`);
});

Deno.test("a move over the flood limit changes nothing", async () => {
  const { queue, edict, client, read } = await reader();
  client.move_tokens = 1;
  client.move_time = Infinity; // no refill
  client.moves_limited = 0;
  client.name = "flood";

  queue.push(move(0, 3, 1), move(2, 7, 2));
  // a dedicated server prints only the lines its quiet filter lets through
  const printed = [];
  const log = console.log; // Sys_Printf
  const quiet = globalThis.__ICARO_QUIET_LOGS;
  console.log = (line) => printed.push(line);
  globalThis.__ICARO_QUIET_LOGS = true;
  try {
    read();
  } finally {
    console.log = log;
    globalThis.__ICARO_QUIET_LOGS = quiet;
  }
  assert(
    printed.some((line) => line.startsWith("flood is flooding moves")),
    "printed " + JSON.stringify(printed),
  );
  assert(edict.v.impulse === 3, "impulse " + edict.v.impulse);
  assert(edict.v.button2 === 0, "the refused jump");
  assert(client.move_sequence === 1, "sequence " + client.move_sequence);
  assert(client.moves_limited === 1, "counted " + client.moves_limited);
});
