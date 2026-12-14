// player.ts: client commands and movement on the server.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertNear } from "../support/assert.ts";
import { openSocket } from "../support/net_sockets.ts";
import { Client, svUser } from "../../src/server/state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../../src/sim/edict_constants.ts";
import { Edict } from "../../src/vm/progs.ts";
import { sv_maxspeed, svPhysicsNoclip } from "../../src/server/physics.ts";
import {
  playerDeps,
  sv_altnoclip,
  svClientCommandAllowed,
  svClientThink,
  svExecuteUserCommand,
  svMoveAllowed,
  svRunClients,
} from "../../src/server/player.ts";
import {
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
} from "../../src/server/state.ts";
import { CLIENT_OK } from "../../src/platform/trust.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import { SizeBuf, szClear } from "../../src/net/sizebuf.ts";
import { cmdAddCommand, cmdExecuteString } from "../../src/console/cmd.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";
import {
  clc_move,
  clc_nop,
  clc_stringcmd,
  svc_stufftext,
} from "../../src/games/shared/protocol.ts";
import { svWriteMovevars } from "../../src/server/signon.ts";
import {
  NQFIX_CREASE_VELOCITY,
  NQFIX_ENTITY_GROUND,
  NQFIX_MAXVELOCITY_LENGTH,
} from "../../src/sim/phys_cvars.ts";
import {
  pm_bunnyspeedcap,
  sv_gameplayfix_creasevelocity,
  sv_gameplayfix_entityground,
  sv_gameplayfix_maxvelocitylength,
} from "../../src/server/physics.ts";
import { playerMove, PM_MOVETYPE_NOCLIP } from "../../src/sim/pmove/pmove.ts";
import {
  clInitPrediction,
  movevars,
  pmove,
} from "../../src/client/predict/prediction.ts";
import { hostState } from "../../src/host/host_state.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";

// A client's usercmd_t is a struct inside client_t in C (server.h), zeroed by
// svConnectClient's memset, so svClientThink can always read it. A client
// that spawns before its first clc_move (a browser-hosted room whose host was
// paused while the joiner's signon queued up) used to reach svAirMove with
// a null cmd and throw, which stopped the host's frame loop.
function makeAirbornePlayer() {
  const ent = new Edict(1, 106);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.movetype = MOVETYPE_WALK;
  ent.v.health = 100;
  ent.v.flags = 0; // not on ground: svAirMove's air branch
  ent.v.velocity.set([30, -20, 0]);
  return ent;
}

function think(client, setup = () => {}) {
  const ent = makeAirbornePlayer();
  setup(ent);
  client.edict = ent;
  const restore = SV_TestState({
    sv: { time: 10, edicts: [], numEdicts: 1 },
    globals: { self: 0, other: 0, time: 0 },
    phys: { svLinkEdict: () => {} },
    user: { vCalcRoll: () => 0 },
    client,
    player: ent,
    frametime: 1 / 72,
  });
  try {
    svClientThink(client);
  } finally {
    restore();
  }
  return ent;
}

Deno.test("client_t starts with a zeroed usercmd, as C's memset leaves it", () => {
  const client = new Client();
  assert(client.cmd !== null, "cmd is null");
  assert(client.cmd.forwardmove === 0, "forwardmove");
  assert(client.cmd.sidemove === 0, "sidemove");
  assert(client.cmd.upmove === 0, "upmove");
  assert(new Client().cmd !== client.cmd, "clients share one cmd");
});

Deno.test("SV_ClientThink runs a spawned client that has sent no clc_move", () => {
  const ent = think(new Client());
  // no movement asked for: the air branch leaves the velocity alone
  assert(ent.v.velocity[0] === 30, "velocity x " + ent.v.velocity[0]);
  assert(ent.v.velocity[1] === -20, "velocity y " + ent.v.velocity[1]);
});

Deno.test("on a ladder jump climbs, and nothing sinks the player", () => {
  const climber = new Client();
  climber.onladder = true;
  const up = think(climber, (ent) => {
    ent.v.velocity.fill(0);
    ent.v.button2 = 1;
  });
  assert(up.v.velocity[2] > 0, "climbs: " + up.v.velocity[2]);

  const still = think(climber, (ent) => ent.v.velocity.fill(0));
  assert(still.v.velocity[2] === 0, "holds: " + still.v.velocity[2]);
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
// Server side: svClientThink then svPhysicsClient's MOVETYPE_NOCLIP case
const hostClient = { cmd: { forwardmove: 0, sidemove: 0, upmove: 0 } };

/** Returns the function that restores the server state */
function setupServer() {
  return SV_TestState({
    sv: { time: 10, edicts: [], numEdicts: 1 },
    globals: { self: 0, other: 0, time: 0 },
    phys: { svLinkEdict: () => {} },
    user: { vCalcRoll: () => 0 },
    client: hostClient,
  });
}

function makeNoclipPlayer(origin) {
  const ent = new Edict(1, 106);
  ent.v.origin.set(origin);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.movetype = MOVETYPE_NOCLIP;
  ent.v.health = 100;
  return ent;
}

// The view angles used below are multiples of 360 / 65536 degrees, so the
// msgWriteAngle16 round trip and clQuantizeAngle leave them unchanged.
function serverFrame(ent, viewangles, move, dt) {
  hostTiming.hostFrametime = dt;
  svUser.svPlayer = ent;
  hostClient.edict = ent;
  ent.v.v_angle.set(viewangles);
  hostClient.cmd.forwardmove = move[0];
  hostClient.cmd.sidemove = move[1];
  hostClient.cmd.upmove = move[2];
  svClientThink(hostClient);
  svPhysicsNoclip(ent);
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
  playerMove(pmove, movevars);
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
    // svAirMove moves on v.angles, whose pitch is -v_angle / 3, and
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
    clInitPrediction();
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
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;

    // signon_test.ts checks the server writes it as argument 13
    sv_altnoclip.value = 1;
    movevars.altnoclip = 0;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    const args = text.trim().split(" ");
    cmdExecuteString(text, srcCommand);
    assert(movevars.altnoclip === 1, `client altnoclip ${movevars.altnoclip}`);

    // a 13-argument _movevars from an older server leaves it alone
    cmdExecuteString(args.slice(0, 13).join(" "), srcCommand);
    assert(movevars.altnoclip === 1, "short _movevars changed altnoclip");

    szClear(msg);
    sv_altnoclip.value = 0;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
    assert(movevars.altnoclip === 0, `client altnoclip ${movevars.altnoclip}`);
  } finally {
    sv_altnoclip.value = oldCvar;
    movevars.altnoclip = oldMovevar;
  }
});

// Fuzzed client messages (S10): svRunClients on a server running the base's
// start map, with the client on a fake driver that hands it the case.

/** The commands a client sends, with arguments that stress their handlers */
const FUZZ_ARGS = ["", " 1", " -1", " 99999999999", ' "', " a b c", " %s%n"];

function clientCorpus({ FZ_Bytes }, msgIo, protocol, names) {
  const { msgWriteByte, msgWriteShort, msgWriteFloat, msgWriteString } = msgIo;
  const stringcmd = (text) =>
    FZ_Bytes((m) => {
      msgWriteByte(m, protocol.clc_stringcmd);
      msgWriteString(m, text);
    });
  let sequence = 0x1234;
  const move = () =>
    FZ_Bytes((m) => {
      msgWriteByte(m, protocol.clc_move);
      msgWriteFloat(m, 1);
      msgWriteByte(m, 2); // two moves
      for (let k = 0; k < 2; k++) {
        msgWriteShort(m, sequence++ & 0xffff);
        msgWriteFloat(m, 14);
        for (let i = 0; i < 3; i++) msgWriteShort(m, 8192);
        for (let i = 0; i < 3; i++) msgWriteShort(m, 200);
        msgWriteByte(m, 3);
        msgWriteByte(m, 10);
        msgWriteFloat(m, 0.5); // view time
        msgWriteByte(m, 0); // turns of the view seen
      }
    });
  const ext = (length, payload) =>
    FZ_Bytes((m) => {
      msgWriteByte(m, protocol.clc_icaro_ext);
      msgWriteShort(m, 7);
      msgWriteShort(m, length);
      for (let i = 0; i < payload; i++) msgWriteByte(m, i);
    });
  const commands = [
    Uint8Array.of(protocol.clc_nop),
    Uint8Array.of(protocol.clc_delta, 5),
    move(),
    move(),
    move(),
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
      // a clc_move of no moves, and of more than CLC_MOVE_BACKUP
      Uint8Array.of(protocol.clc_move, 0, 0, 0, 0, 0),
      Uint8Array.of(protocol.clc_move, 0, 0, 0, 0, 4, ...new Array(96).fill(0)),
      ext(1, 0),
      ext(0x7fff, 4),
      ext(0xffff, 4),
      Uint8Array.of(protocol.clc_disconnect),
    ],
    opcodes,
    captured: [],
  };
}

// Runs svReadClientMessage once over queued messages: moves are unreliable
// (netGetMessage 2) and anything else here is reliable (1).
async function reader() {
  const net = await import("../../src/net/socket.ts");
  const net_framing = await import("../../src/net/framing.ts");
  const { szWrite } = await import("../../src/net/sizebuf.ts");
  const { svReadClientMessage } = await import(
    "../../src/server/player.ts"
  );
  const queue = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const sock = new net.NetSocket();
  sock.disconnected = false;
  sock.driver = driver;
  sock.lastMessageTime = Infinity; // never times out
  const edict = { v: { v_angle: new Float32Array(3) } };
  // not spawned: its moves are read, but not run
  const client = {
    active: true,
    spawned: false,
    moveSequence: -1,
    lastcmd: null,
    moveTokens: SV_MOVE_FLOOD_BURST,
    moveTime: 0,
    netconnection: sock,
    edict,
    cmd: { forwardmove: 0, sidemove: 0, upmove: 0 },
    pingTimes: new Float32Array(16),
    numPings: 0,
  };
  return {
    queue,
    edict,
    client,
    read() {
      const savedDriver = net.netDrivers[driver];
      const savedData = net_framing.netMessage.data;
      const savedMaxsize = net_framing.netMessage.maxsize;
      const savedClient = hostState.hostClient;
      const savedPlayer = svUser.svPlayer;
      net.netDrivers[driver] = {
        initialized: true,
        qGetMessage() {
          if (queue.length === 0) return 0;
          const bytes = queue.shift();
          szClear(net_framing.netMessage);
          szWrite(net_framing.netMessage, bytes, bytes.length);
          return bytes[0] === clc_move ? 2 : 1;
        },
      };
      net_framing.netMessage.data = new Uint8Array(128);
      net_framing.netMessage.maxsize = 128;
      try {
        return svReadClientMessage(client);
      } finally {
        hostState.hostClient = savedClient;
        svUser.svPlayer = savedPlayer;
        net_framing.netMessage.data = savedData;
        net_framing.netMessage.maxsize = savedMaxsize;
        net.netDrivers[driver] = savedDriver;
      }
    },
  };
}

/**
 * One clc_move as clSendMove writes it (revision 9): the ping time, then
 * each of `moves`, oldest first, with no look angles and no movement but
 * forward, its view time (none by default) and the turns of the view seen
 */
function move(...moves) {
  const bytes = [clc_move, 0, 0, 0, 0, moves.length];
  for (const m of moves) {
    const { sequence = 0, msec = 0, forwardmove = 0, viewtime = -1 } = m;
    const length = new Uint8Array(new Float32Array([msec]).buffer);
    bytes.push(sequence & 0xff, (sequence >> 8) & 0xff, ...length);
    bytes.push(...new Array(6).fill(0)); // angles
    bytes.push(forwardmove & 0xff, (forwardmove >> 8) & 0xff, 0, 0, 0, 0);
    bytes.push(m.buttons ?? 0, m.impulse ?? 0);
    bytes.push(...new Uint8Array(new Float32Array([viewtime]).buffer));
    bytes.push(m.teleports ?? 0);
  }
  return Uint8Array.of(...bytes);
}

Deno.test("a read keeps the sequence of the newest move, past the wrap", async () => {
  const { queue, client, read } = await reader();

  queue.push(move({ sequence: 0xfffe }), move({ sequence: 1 }));
  assert(read(), "client kept");
  assert(client.moveSequence === 1, `got ${client.moveSequence}`);

  // an older move arriving late is not taken
  queue.push(move({ sequence: 0xfff0, impulse: 9 }));
  assert(read(), "client kept");
  assert(client.moveSequence === 1, `went back to ${client.moveSequence}`);
});

Deno.test("a move repeated in a later clc_move is taken once", async () => {
  const { queue, edict, client, read } = await reader();

  queue.push(move({ sequence: 1, impulse: 5 }));
  assert(read(), "client kept");
  assert(edict.v.impulse === 5, "impulse " + edict.v.impulse);

  edict.v.impulse = 0; // the QuakeC used it
  queue.push(move({ sequence: 1, impulse: 5 }, { sequence: 2 }));
  assert(read(), "client kept");
  assert(edict.v.impulse === 0, "impulse taken twice");
  assert(client.moveSequence === 2, `sequence ${client.moveSequence}`);
});

Deno.test("a lost move arrives with the next clc_move", async () => {
  const { queue, edict, client, read } = await reader();

  queue.push(move({ sequence: 1 }));
  assert(read(), "client kept");
  // sequence 2's packet was lost; 3's repeats it
  queue.push(
    move({ sequence: 1 }, { sequence: 2, impulse: 7 }, { sequence: 3 }),
  );
  assert(read(), "client kept");
  assert(edict.v.impulse === 7, "the lost impulse " + edict.v.impulse);
  assert(client.moveSequence === 3, `sequence ${client.moveSequence}`);
});

Deno.test("a clc_move of no moves, or more than three, drops the client", async () => {
  for (const count of [0, 4]) {
    const { queue, read } = await reader();
    const moves = Array.from({ length: count }, (_, i) => ({ sequence: i }));
    queue.push(move(...moves));
    assert(!read(), `count ${count} kept`);
  }
});

Deno.test("one read takes at most 32 moves and leaves the rest queued", async () => {
  const { queue, edict, read } = await reader();

  for (let i = 1; i <= 40; i++) queue.push(move({ sequence: i, impulse: i }));
  assert(read(), "client kept");
  assert(queue.length === 8, "left " + queue.length);
  assert(edict.v.impulse === 32, "last impulse read " + edict.v.impulse);
  assert(read(), "client kept");
  assert(queue.length === 0, "drained");
});

Deno.test("one read takes at most 10 reliable messages", async () => {
  const { queue, read } = await reader();

  for (let i = 0; i < 12; i++) queue.push(Uint8Array.of(clc_nop));
  assert(read(), "client kept");
  assert(queue.length === 2, "left " + queue.length);
});

let _startMap = null;

/**
 * The base's start map on a headless host, with client 0 on a fake driver
 * that hands it the messages queued: connect() connects it, spawned, and
 * restore() puts back the driver and its loopback connection
 */
async function startMapClient(address) {
  if (_startMap === null) {
    _startMap = (async () => {
      const { TD_WithBasePak } = await import("../support/test_data.ts");
      const { headlessInit, headlessMap } = await import(
        "../../apps/headless/host.ts"
      );
      const { contentGame } = await import(
        "../../src/games/client_registry.ts"
      );
      await TD_WithBasePak((pak) =>
        headlessInit(contentGame, { pak, menuPorts: null })
      );
      await headlessMap("start");
    })();
  }
  await _startMap;

  const net = await import("../../src/net/socket.ts");
  const net_framing_ns = await import(
    "../../src/net/framing.ts"
  );
  const common = await import("../../src/net/sizebuf.ts");
  const { svs } = await import("../../src/server/state.ts");
  const { svConnectClient } = await import("../../src/server/signon.ts");
  const { netState } = await import("../../src/net/globals.ts");

  const queue = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[driver];
  net.netDrivers[driver] = {
    initialized: true,
    qGetMessage() {
      if (queue.length === 0) return 0;
      const bytes = queue.shift();
      szClear(net_framing_ns.netMessage);
      common.szWrite(net_framing_ns.netMessage, bytes, bytes.length);
      return bytes[0] === clc_move ? 2 : 1;
    },
    qSendMessage: () => 1,
    sendUnreliableMessage: () => 1,
    canSendMessage: () => true,
    close() {},
  };

  const client = svs.clients[0];
  const loopback = client.netconnection;
  return {
    queue,
    client,
    connect() {
      // svDropClient closes it
      const sock = openSocket({
        driver,
        address,
        lastMessageTime: Infinity, // never times out
      });
      netState.netActiveConnections++;
      client.netconnection = sock;
      svConnectClient(0);
      client.spawned = true;
    },
    restore() {
      net.netDrivers[driver] = savedDriver;
      client.netconnection = loopback;
    },
  };
}

Deno.test("fuzzed client messages never throw, and a bad client is dropped", async () => {
  const fuzz = await import("../support/fuzz.ts");
  const { queue, client, connect, restore } = await startMapClient("fuzz");

  const msgIo = await import("../../src/net/msg_write.ts");
  const protocol = await import("../../src/games/shared/protocol.ts");
  const { cmdClientNames } = await import("../../src/console/cmd.ts");
  const { sv } = await import("../../src/server/state.ts");
  const { svRunClients } = await import("../../src/server/player.ts");
  const { msgState } = await import("../../src/net/msg_state.ts");

  const corpus = clientCorpus(fuzz, msgIo, protocol, cmdClientNames());

  const quiet = fuzz.FZ_Quiet();
  const guard = fuzz.FZ_BoundReads(msgState);
  try {
    connect();
    let dropped = 0;
    let kept = 0;
    // every command has to be one the server accepts, or "truncated" and
    // "opcode" cases could pass for the wrong reason
    for (const bytes of corpus.commands) {
      queue.push(bytes);
      svRunClients();
      assert(client.active, "a valid command dropped the client: " + bytes);
      sv.paused = false;
    }
    fuzz.FZ_Run({ count: 4000, corpus }, (c) => {
      guard.reset();
      queue.length = 0;
      // a second message in the same frame checks that reading goes on
      queue.push(c.bytes, corpus.commands[0]);
      szClear(client.message);
      svRunClients();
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
    restore();
  }
});

Deno.test("a client's command gets its client in the context, and clientcommand nests", () => {
  const guest = { name: "guest", privileged: false };
  const host = { name: "host", privileged: false };
  const seen = [];
  cmdAddCommand("ctx_outer", (ctx) => {
    seen.push(ctx.client);
    // clientcommand from QuakeC, run for another client inside this one's
    svExecuteUserCommand(host, "ctx_inner", true);
    seen.push(ctx.client);
  }, CLIENT_OK);
  cmdAddCommand("ctx_inner", (ctx) => seen.push(ctx.client), CLIENT_OK);
  cmdAddCommand("ctx_console", (ctx) => seen.push(ctx.client));

  svExecuteUserCommand(guest, "ctx_outer", false);
  assert(seen.length === 3, "ran " + seen.length);
  assert(seen[0] === guest, "outer sees its client");
  assert(seen[1] === host, "clientcommand sees the client it runs for");
  assert(seen[2] === guest, "outer's client is back after clientcommand");

  // the console, run after a client's command, has no client
  cmdExecuteString("ctx_console");
  assert(seen[3] === null, "no client from the console");

  cmdAddCommand("ctx_throw", () => {
    throw new Error("ctx_throw");
  }, CLIENT_OK);
  let threw = false;
  try {
    svExecuteUserCommand(guest, "ctx_throw", false);
  } catch {
    threw = true;
  }
  assert(threw, "the error reaches the caller");
  cmdExecuteString("ctx_console");
  assert(seen[4] === null, "no client after a command throws");
});

Deno.test("a client's command must be a listed word, not only start with one", () => {
  cmdAddCommand("say", () => {}, CLIENT_OK);
  cmdAddCommand("say_team", () => {}, CLIENT_OK);
  for (const text of ["say hi", "SAY hi", "say", 'say"', "say\n", "ban x"]) {
    // comParse ends a word at white space and at {}()':
    const expected = text !== 'say"';
    assert(svClientCommandAllowed(text) === expected, JSON.stringify(text));
  }
  for (const text of ["say_team hi", "say:x", "say(x)"]) {
    assert(svClientCommandAllowed(text), "allowed " + text);
  }
  for (const text of ["sayfoo", "say_teams", "banana", " say", "kickban"]) {
    assert(svClientCommandAllowed(text) === false, "refused " + text);
  }
});

/** Moves `client` is allowed from arrivals, a list of { at, count } */
function allowed(client, arrivals) {
  let taken = 0;
  let sent = 0;
  for (const { at, count } of arrivals) {
    for (let i = 0; i < count; i++) {
      sent++;
      if (svMoveAllowed(client, at)) taken++;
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
  const { taken, sent } = allowed(new Client(), arrivals);
  assert(sent > 4200, "sent " + sent);
  assert(taken === sent, `${sent - taken} of ${sent} refused`);
});

Deno.test("the flood limit holds a flooding client to its rate", () => {
  // ten seconds of 640 a second, all that a 20 Hz server reads
  const arrivals = [];
  for (let tick = 1; tick <= 200; tick++) {
    arrivals.push({ at: 100 + tick / 20, count: 32 });
  }
  const { taken } = allowed(new Client(), arrivals);
  const most = SV_MOVE_FLOOD_BURST + 10 * SV_MOVE_FLOOD_RATE;
  assert(taken <= most && taken > most - 10, `took ${taken}, limit ${most}`);
});

Deno.test("a move over the flood limit changes nothing", async () => {
  const { queue, edict, client, read } = await reader();
  client.moveTokens = 1;
  client.moveTime = Infinity; // no refill
  client.movesLimited = 0;
  client.name = "flood";

  queue.push(
    move({ sequence: 1, impulse: 3 }),
    move({ sequence: 2, buttons: 2, impulse: 7 }),
  );
  // a dedicated server prints only the lines its quiet filter lets through
  const printed = [];
  const log = console.log; // sysPrintf
  const quiet = globalThis.__ICARO_QUIET_LOGS;
  console.log = (line) => printed.push(line);
  globalThis.__ICARO_QUIET_LOGS = true;
  try {
    assert(read(), "client kept");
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
  assert(client.moveSequence === 1, "sequence " + client.moveSequence);
  assert(client.movesLimited === 1, "counted " + client.movesLimited);
});

/** A move for svRunCmd: forward at 400, looking along +x */
function runMove(msec, forwardmove = 400) {
  return {
    sequence: 0,
    msec,
    angles: new Float32Array(3),
    forwardmove,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
  };
}

/**
 * Runs fn(client, modules) with client 0 spawned on the start map and
 * standing still on its floor, hostFrametime 0.05
 */
async function onStartMap(address, fn) {
  const map = await startMapClient(address);
  const server = await import("../../src/server/state.ts");
  const user = await import("../../src/server/player.ts");
  const phys = await import("../../src/server/physics.ts");
  const frametime = hostTiming.hostFrametime;
  try {
    map.connect();
    // the client's signon: PutClientInServer, then the client is spawned
    map.client.spawned = false;
    for (const cmd of ["spawn", "begin"]) {
      map.queue.push(
        Uint8Array.of(clc_stringcmd, ...new TextEncoder().encode(cmd), 0),
      );
    }
    hostTiming.hostFrametime = 0.05;
    for (let i = 0; i < 20; i++) {
      user.svRunClients();
      phys.svPhysics();
    }
    const ent = map.client.edict;
    assert((ent.v.flags & FL_ONGROUND) !== 0, "not on the floor");
    await fn(map.client, map.queue, {
      ...server,
      ...await import("../../src/sim/rules_cvars.ts"),
      ...await import("../../src/sim/edict_constants.ts"),
      ...user,
      ...phys,
    });
  } finally {
    hostTiming.hostFrametime = frametime;
    map.restore();
  }
}

Deno.test("a move runs as it is read, for its own length, and SV_Physics leaves the player", async () => {
  await onStartMap("moves", (client, queue, m) => {
    const ent = client.edict;
    const start = Float32Array.from(ent.v.origin);
    const clock = m.svMoveClock();

    queue.push(move({ sequence: 1, msec: 50, forwardmove: 400 }));
    m.svRunClients();
    assert(client.runsMoves, "its moves don't run as they arrive");
    assert(ent.v.origin[0] - start[0] > 1, "not moved: " + ent.v.origin);
    assertNear(client.cmdTime, clock + 0.05, 1e-9, "the move's time");

    const moved = Float32Array.from(ent.v.origin);
    m.svPhysics();
    for (let i = 0; i < 3; i++) {
      assert(ent.v.origin[i] === moved[i], "SV_Physics moved it: " + i);
    }
  });
});

Deno.test("a move over 100 ms runs as its halves, as CL_PredictUsercmd splits it", async () => {
  await onStartMap("split", (client, _queue, m) => {
    const ent = client.edict;
    const origin = Float32Array.from(ent.v.origin);
    const velocity = Float32Array.from(ent.v.velocity);
    const flags = ent.v.flags;
    const groundentity = ent.v.groundentity;
    const reset = () => {
      ent.v.origin.set(origin);
      ent.v.velocity.set(velocity);
      ent.v.flags = flags;
      ent.v.groundentity = groundentity;
      m.svLinkEdict(m.sv.world, ent, false);
      client.cmdTime = m.svMoveClock();
    };

    reset();
    assert(m.svRunCmd(client, runMove(150)) === 150, "ran less than 150 ms");
    const whole = Float32Array.from(ent.v.origin);

    reset();
    m.svRunCmd(client, runMove(75));
    m.svRunCmd(client, runMove(75));
    for (let i = 0; i < 3; i++) {
      assert(
        ent.v.origin[i] === whole[i],
        `origin ${ent.v.origin} against ${whole}`,
      );
    }
    assert(whole[0] - origin[0] > 1, "not moved");
  });
});

Deno.test("a 60 ms move runs as one step and a 120 ms move as two of 60 ms, as prediction cuts them", async () => {
  await onStartMap("split-rule", (client, _queue, m) => {
    const ent = client.edict;
    const origin = Float32Array.from(ent.v.origin);
    const velocity = Float32Array.from(ent.v.velocity);
    const flags = ent.v.flags;
    const groundentity = ent.v.groundentity;
    const run = (...lengths) => {
      ent.v.origin.set(origin);
      ent.v.velocity.set(velocity);
      ent.v.flags = flags;
      ent.v.groundentity = groundentity;
      m.svLinkEdict(m.sv.world, ent, false);
      client.cmdTime = m.svMoveClock();
      for (const msec of lengths) m.svRunCmd(client, runMove(msec));
      return Array.from(ent.v.origin);
    };

    const sixty = run(60);
    assert(sixty[0] !== run(30, 30)[0], "60 ms ran as halves");
    const whole = run(120);
    const halves = run(60, 60);
    for (let i = 0; i < 3; i++) {
      assert(whole[i] === halves[i], `120 ms: ${whole} against ${halves}`);
    }
  });
});

Deno.test("a move is cut to the time the move clock allows", async () => {
  await onStartMap("budget", (client, _queue, m) => {
    client.cmdTime = m.svMoveClock();
    const ran = m.svRunCmd(client, runMove(1000, 0));
    assertNear(ran, m.SV_MOVE_LEAD * 1000, 1e-6, "ran");
    assert(m.svRunCmd(client, runMove(10, 0)) === 0, "ran past the lead");
    assert(m.svRunCmd(client, runMove(NaN, 0)) === 0, "ran a NaN length");
    assert(m.svRunCmd(client, runMove(-5, 0)) === 0, "ran backwards");
  });
});

/**
 * Runs fn(calls) with the progs' PlayerPostThink swapped for SUB_Remove, whose
 * remove(self) builtin is swapped for one that records, per call, the
 * frametime and whether antilag rewinds the player's traces
 */
async function spyPostThink(ent, fn) {
  const { prGlobalStruct, qcvm } = await import("../../src/vm/progs_state.ts");
  const { edFindFunctionIndex } = await import("../../src/vm/edict.ts");
  const antilag = await import("../../src/server/antilag.ts");
  const { sv } = await import("../../src/server/state.ts");
  const globals = prGlobalStruct();
  const vm = qcvm;
  const postThink = globals.PlayerPostThink;
  const remove = vm.prBuiltins[15];
  const calls = [];
  vm.prBuiltins[15] = () =>
    calls.push({
      frametime: hostTiming.hostFrametime,
      qcframetime: globals.frametime,
      rewound: antilag.svAntilagActive(ent),
    });
  globals.PlayerPostThink = edFindFunctionIndex("SUB_Remove");
  antilag.svAntilagRecordTick(sv.time); // a history, so a view time rewinds
  try {
    await fn(calls);
  } finally {
    globals.PlayerPostThink = postThink;
    vm.prBuiltins[15] = remove;
    antilag.svAntilagClear();
  }
}

Deno.test("PlayerPostThink runs once for a packet of moves, at the last move's view time", async () => {
  await onStartMap("postthink", async (client, queue, m) => {
    await spyPostThink(client.edict, (calls) => {
      client.cmdTime = m.svMoveClock();
      // the last of three moves has a view time, the first doesn't
      queue.push(move(
        { sequence: 1, msec: 20, forwardmove: 400 },
        { sequence: 2, msec: 20, forwardmove: 400 },
        { sequence: 3, msec: 30, forwardmove: 400, viewtime: 0 },
      ));
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assertNear(calls[0].frametime, 0.03, 1e-9, "the last step's frametime");
      assertNear(calls[0].qcframetime, 0.03, 1e-6, "QuakeC's frametime");
      assert(calls[0].rewound, "not rewound to the last move's view time");
      assert(hostTiming.hostFrametime === 0.05, "frametime not put back");

      // the first has one, the last doesn't: nothing rewound
      calls.length = 0;
      queue.push(move(
        { sequence: 4, msec: 20, forwardmove: 400, viewtime: 0 },
        { sequence: 5, msec: 20, forwardmove: 400 },
      ));
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assert(!calls[0].rewound, "rewound to an earlier move's view time");
    });
  });
});

Deno.test("PlayerPostThink runs once for a 150 ms move's halves, and not for a packet that ran nothing", async () => {
  await onStartMap("postthink-split", async (client, queue, m) => {
    await spyPostThink(client.edict, (calls) => {
      client.cmdTime = m.svMoveClock();
      queue.push(move({ sequence: 1, msec: 150, forwardmove: 400 }));
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assertNear(calls[0].frametime, 0.075, 1e-9, "a half's frametime");

      // moves the clock doesn't allow yet run nothing (svRunClients first
      // moves the clock on a frame)
      calls.length = 0;
      client.cmdTime = m.svMoveClock() + 0.05 + m.SV_MOVE_LEAD;
      queue.push(move({ sequence: 2, msec: 20 }, { sequence: 3, msec: 20 }));
      m.svRunClients();
      assert(calls.length === 0, "PlayerPostThink ran " + calls.length);
    });
  });
});

Deno.test("a client its PlayerPreThink drops runs no PlayerPostThink", async () => {
  await onStartMap("postthink-drop", async (client, queue, m) => {
    await spyPostThink(client.edict, async (calls) => {
      const { prGlobalStruct, qcvm } = await import(
        "../../src/vm/progs_state.ts"
      );
      const globals = prGlobalStruct();
      const preThink = globals.PlayerPreThink;
      const record = qcvm.prBuiltins[15];
      // PreThink runs SUB_Remove too: its first call drops the client
      globals.PlayerPreThink = globals.PlayerPostThink;
      qcvm.prBuiltins[15] = () => {
        record();
        client.active = false;
      };
      try {
        client.cmdTime = m.svMoveClock();
        queue.push(move(
          { sequence: 1, msec: 20, forwardmove: 400 },
          { sequence: 2, msec: 20, forwardmove: 400 },
        ));
        m.svRunClients();
      } finally {
        globals.PlayerPreThink = preThink;
        qcvm.prBuiltins[15] = record;
        client.active = true;
      }
      assert(calls.length === 1, "ran PlayerPostThink: " + calls.length);
    });
  });
});

Deno.test("a fill runs PlayerPostThink once", async () => {
  await onStartMap("postthink-fill", async (client, _queue, m) => {
    await spyPostThink(client.edict, (calls) => {
      client.runsMoves = true;
      // 120 ms behind once svRunClients moves the clock on a frame
      client.cmdTime = m.svMoveClock() + 0.05 - m.SV_MOVE_LAG - 0.12;
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assertNear(calls[0].frametime, 0.06, 1e-9, "a half of the fill");
      assert(!calls[0].rewound, "a fill rewound");
    });
  });
});

Deno.test("a client that stops sending moves is moved once it falls behind", async () => {
  await onStartMap("silent", (client, queue, m) => {
    queue.push(move({ sequence: 1, msec: 50 }));
    m.svRunClients();
    const sent = client.cmdTime;

    // within the lag nothing runs for it
    m.svRunClients();
    m.svRunClients();
    assert(client.cmdTime === sent, "moved within the lag");

    for (let i = 0; i < 10; i++) m.svRunClients();
    assertNear(
      client.cmdTime,
      m.svMoveClock() - m.SV_MOVE_LAG,
      1e-9,
      "the fill",
    );
  });
});

Deno.test("at a 60 Hz tick a 72 Hz client's moves all run, and the tick's length stays", async () => {
  await onStartMap("tick60", (client, queue, m) => {
    const tick = 1 / 60;
    const msec = 1000 / 72;
    hostTiming.hostFrametime = tick;
    const clock = m.svMoveClock();
    const start = client.edict.v.origin[0];
    let sequence = 0;
    let sent = 0; // seconds of moves sent
    for (let n = 1; n <= 120; n++) {
      // the moves the client has made by the end of this tick
      while (sent + msec / 1000 <= n * tick + 1e-9) {
        queue.push(move({ sequence: ++sequence, msec, forwardmove: 200 }));
        sent += Math.fround(msec) / 1000;
      }
      m.svRunClients();
      m.svPhysics();
      assert(hostTiming.hostFrametime === tick, "tick length changed");
    }
    assert(sequence >= 143, "moves sent in 2 s: " + sequence);
    assertNear(m.svMoveClock() - clock, 2, 1e-9, "the move clock");
    assertNear(client.cmdTime - clock, sent, 1e-6, "every move ran");
    assert(client.edict.v.origin[0] - start > 100, "not moved");
  });
});

Deno.test("other clients are sent a 72 Hz client's player a tick's movement each 60 Hz tick", async () => {
  await onStartMap("tickorigin", (client, queue, m) => {
    const tick = 1 / 60;
    const msec = 1000 / 72;
    hostTiming.hostFrametime = tick;
    let sequence = 0;
    let sent = 0;
    const raw = [];
    const ticked = [];
    let last = null;
    for (let n = 1; n <= 110; n++) {
      while (sent + msec / 1000 <= n * tick + 1e-9) {
        queue.push(move({ sequence: ++sequence, msec, forwardmove: 200 }));
        sent += Math.fround(msec) / 1000;
      }
      m.svRunClients();
      m.svPhysics();
      const origin = m.svPlayerTickOrigin(client)[0];
      const now = [client.edict.v.origin[0], origin];
      // past the speed-up and SV_MOVE_LEAD_SMOOTH's settling, short of a wall
      if (last !== null && n > 70) {
        raw.push(now[0] - last[0]);
        ticked.push(now[1] - last[1]);
      }
      last = now;
    }
    const spread = (steps) => Math.max(...steps) / Math.min(...steps);
    assert(spread(raw) > 1.5, "the moves were even: " + spread(raw));
    assert(spread(ticked) < 1.1, "steps sent: " + ticked.join(" "));
    assert(Math.abs(client.moveAge) <= m.SV_MOVE_AGE_MAX, "age");
  });
});

Deno.test("a player standing still is sent where it is", async () => {
  await onStartMap("tickstill", (client, queue, m) => {
    queue.push(move({ sequence: 1, msec: 50 }));
    m.svRunClients();
    client.edict.v.velocity.fill(0);
    client.moveAge = 0.03;
    assert(
      m.svPlayerTickOrigin(client) === client.edict.v.origin,
      "moved a player standing still",
    );
  });
});

Deno.test("a move sets button3 to button8 and .movement where the progs has them", async () => {
  const { queue, client, read } = await reader();
  const edict = client.edict = new Edict(1, 114);
  const { prExtfields } = await import("../../src/vm/edict.ts");
  const saved = { ...prExtfields };
  const names = [3, 4, 5, 6, 7, 8].map((n) => "button" + n);
  names.forEach((name, i) => prExtfields[name] = 105 + i);
  prExtfields.movement = 111;

  try {
    // button3, button5 and button8, with attack held too
    queue.push(move({ sequence: 1, forwardmove: 200, buttons: 0x95 }));
    assert(read(), "client kept");
    const field = (ofs) => edict._fieldAccessor.getFloat(ofs);
    const pressed = names.map((name) => field(prExtfields[name])).join("");
    assert(pressed === "101001", "buttons " + pressed);
    assert(edict.v.button0 === 1, "attack");
    assert(field(111) === 200 && field(112) === 0, "movement " + field(111));
  } finally {
    Object.assign(prExtfields, saved);
  }
});

Deno.test("a late move of the level before doesn't hold back the new level's", async () => {
  await onStartMap("late-move", (client, queue, m) => {
    // a level change: serverinfo restarts the sequences, then a move sent
    // before the client knew arrives
    client.spawned = false;
    client.moveSequence = -1;
    queue.push(move({ sequence: 900 }));
    m.svRunClients();
    queue.push(
      Uint8Array.of(clc_stringcmd, ...new TextEncoder().encode("begin"), 0),
    );
    m.svRunClients();

    queue.push(move({ sequence: 0, msec: 14, forwardmove: 400 }));
    m.svRunClients();
    assert(client.moveSequence === 0, `sequence ${client.moveSequence}`);
    assert(client.edict.v.velocity[0] !== 0, "the move did not run");
  });
});

Deno.test("the client takes the sv_gameplayfix_* mask and pm_bunnyspeedcap from _movevars arguments 14 and 15, and a _movevars without it clears it", () => {
  initPrediction();
  const cvars = [
    [sv_gameplayfix_maxvelocitylength, NQFIX_MAXVELOCITY_LENGTH],
    [sv_gameplayfix_entityground, NQFIX_ENTITY_GROUND],
    [sv_gameplayfix_creasevelocity, NQFIX_CREASE_VELOCITY],
  ];
  const oldCvars = cvars.map(([cvar]) => cvar.value);
  const oldMask = movevars.gameplayfix;
  const oldCap = [pm_bunnyspeedcap.value, movevars.bunnyspeedcap];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    cmdExecuteString(text, srcCommand);
    return text.trim().split(" ");
  };
  try {
    cvars.forEach(([cvar]) => cvar.value = 0);
    movevars.gameplayfix = 7;
    movevars.bunnyspeedcap = 3;
    assert(send().length === 14, "all at default: no 14th argument");
    assert(movevars.gameplayfix === 0, "all at default");

    for (const [cvar, bit] of cvars) {
      cvar.value = 1;
      const args = send();
      assert(args[14] === String(bit), cvar.name + " sent");
      assert(movevars.gameplayfix === bit, cvar.name + " read");
      cvar.value = 0;
    }

    cvars.forEach(([cvar]) => cvar.value = 1);
    send();
    assert(movevars.gameplayfix === 7, "all on");

    cvars.forEach(([cvar]) => cvar.value = 0);
    pm_bunnyspeedcap.value = 1.5;
    const args = send();
    assert(args.length === 16, "pm_bunnyspeedcap alone sends both");
    assert(args[14] === "0" && args[15] === "1.5", args.slice(14).join());
    assert(movevars.bunnyspeedcap === 1.5, "client read");
    pm_bunnyspeedcap.value = 0;
    send();
    assert(movevars.bunnyspeedcap === 0, "cleared");
  } finally {
    cvars.forEach(([cvar], i) => cvar.value = oldCvars[i]);
    movevars.gameplayfix = oldMask;
    [pm_bunnyspeedcap.value, movevars.bunnyspeedcap] = oldCap;
  }
});

Deno.test("svRequestCsprogs: only the program the server spawned with is sent, and once at a time", async () => {
  const { svRequestCsprogs } = await import(
    "../../src/server/player.ts"
  );
  const { Client, CSDOWNLOAD_NONE, CSDOWNLOAD_REFUSE, sv } = await import(
    "../../src/server/state.ts"
  );
  const saved = [sv.csprogsData, sv.csprogsHash, sv.csprogsSize];
  try {
    sv.csprogsData = new Uint8Array(10);
    sv.csprogsHash = 0xdeadbeef | 0; // as the hello holds it
    sv.csprogsSize = 10;
    const ask = (hash, size) => {
      const client = new Client();
      svRequestCsprogs(client, hash, size);
      return client.csdownloadPos;
    };
    assert(new Client().csdownloadPos === CSDOWNLOAD_NONE, "a new client");
    assert(ask(0xdeadbeef | 0, 10) === 0, "its identity starts at byte 0");
    assert(ask(0xdeadbeef, 10) === 0, "unsigned, as a client reads the hello");
    assert(ask(0xdeadbeee, 10) === CSDOWNLOAD_REFUSE, "another hash");
    assert(ask(0xdeadbeef, 11) === CSDOWNLOAD_REFUSE, "another size");
    assert(ask(0, 0) === CSDOWNLOAD_REFUSE, "no identity");

    const busy = new Client();
    busy.csdownloadPos = 4096;
    svRequestCsprogs(busy, 0xdeadbeef, 10);
    assert(busy.csdownloadPos === 4096, "a second request doesn't restart it");

    sv.csprogsData = null; // none, or too big to send
    assert(ask(0xdeadbeef, 10) === CSDOWNLOAD_REFUSE, "no program to send");
  } finally {
    [sv.csprogsData, sv.csprogsHash, sv.csprogsSize] = saved;
  }
});

Deno.test("SV_RunClients drops a client whose connection fails through playerDeps", () => {
  // netGetMessage returns -1 on a disconnected socket
  const client = {
    active: true,
    netconnection: { disconnected: true },
    edict: {},
  };
  const dropped = [];
  const restore = SV_TestState({
    svs: { maxclients: 1, clients: [client] },
  });
  const oldDrop = playerDeps.svDropClient;
  playerDeps.svDropClient = (_client, crash) => dropped.push(crash);
  try {
    svRunClients();
  } finally {
    playerDeps.svDropClient = oldDrop;
    restore();
  }
  if (dropped.length !== 1 || dropped[0] !== false) {
    throw new Error(`expected one SV_DropClient(false), got ${dropped}`);
  }
});
