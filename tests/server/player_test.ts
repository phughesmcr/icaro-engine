// player.ts: client commands and movement on the server.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
  assertNear,
} from "../support/assert.ts";
import { Client, DropHold, svUser } from "../../src/server/state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../../src/sim/edict_constants.ts";
import {
  Edict,
  prEdictNum,
  prEdictToProg,
  prNumForEdict,
  prProgToEdict,
} from "../../src/vm/edict_mem.ts";
import {
  SOLID_BBOX,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../../src/sim/limits.ts";
import { svPhysicsNoclip } from "../../src/server/physics.ts";
import {
  svClientCommandAllowed,
  svExecuteUserCommand,
} from "../../src/server/client_messages.ts";
import { svMoveAllowed } from "../../src/server/client_move.ts";
import { svClientThink } from "../../src/server/client_think.ts";
import { playerDeps, svRunClients } from "../../src/server/player.ts";
import {
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
} from "../../src/server/state.ts";
import { CLIENT_OK } from "../../src/platform/trust.ts";
import { sysSetClockOverride } from "../../src/platform/sys.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import { szClear } from "../../src/net/sizebuf.ts";
import { cmdAddCommand, cmdExecuteString } from "../../src/console/cmd.ts";
import {
  clc_delta,
  clc_move,
  clc_nop,
  clc_stringcmd,
} from "../../src/games/shared/protocol.ts";
import {
  createMovevars,
  createPlayerMove,
  PM_MOVETYPE_NOCLIP,
} from "../../src/sim/pmove/pmove_state.ts";
import { playerMove } from "../../src/sim/pmove/pmove.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { sv_altnoclip, sv_maxspeed } from "../../src/sim/server_cvars.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";
import { NetSocket } from "../../src/net/socket.ts";
import { DFunction } from "../../src/vm/opcodes.ts";
import type { Builtin } from "../../src/vm/progs.ts";
import type { FuzzCorpus } from "../support/fuzz.ts";
import {
  makeClient,
  type PlayerClient,
} from "../support/sv_client_fixtures.ts";
import { zeroedGlobals } from "../support/vm_words.ts";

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

function think(client: Client, setup: (ent: Edict) => void = () => {}) {
  const ent = makeAirbornePlayer();
  setup(ent);
  client.edict = ent;
  const restore = SV_TestState({
    sv: { time: 10, edicts: [], numEdicts: 1 },
    globals: zeroedGlobals(),
    phys: { svLinkEdict: () => {} },
    user: { vCalcRoll: () => 0 },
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
  climber.pmove.onladder = true;
  const up = think(climber, (ent) => {
    ent.v.velocity.fill(0);
    ent.v.button2 = 1;
  });
  assert(up.v.velocity[2] > 0, "climbs: " + up.v.velocity[2]);

  const still = think(climber, (ent) => ent.v.velocity.fill(0));
  assert(still.v.velocity[2] === 0, "holds: " + still.v.velocity[2]);
});

// sv_altnoclip (johnfitz, FitzQuake/Ironwail sv_user.c): noclip flies where
// v_angle points, with upmove doubled and the speed capped at sv_maxspeed.
// The server sends the cvar to the client as _movevars argument 13 so that
// NetQuake-physics prediction (pmove.ts) does the same.
// Server side: svClientThink then svPhysicsClient's MOVETYPE_NOCLIP case
const hostClient = makeClient();

/** Returns the function that restores the server state */
function setupServer() {
  return SV_TestState({
    sv: { time: 10, edicts: [], numEdicts: 1 },
    globals: zeroedGlobals(),
    phys: { svLinkEdict: () => {} },
    user: { vCalcRoll: () => 0 },
  });
}

function makeNoclipPlayer(origin: Vec3Read) {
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
function serverFrame(
  ent: Edict,
  viewangles: Vec3Read,
  move: Vec3Read,
  dt: number,
) {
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
// The client side: sim's player move, as prediction.ts runs it, with the
// movevars the server's _movevars would give it
const pmove = createPlayerMove();
const movevars = createMovevars();

function clientFrame(
  origin: Float32Array,
  velocity: Float32Array,
  viewangles: Vec3Read,
  move: Vec3Read,
  dt: number,
) {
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

function withAltnoclip(value: number, fn: () => void) {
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
function runDifferential(name: string, viewangles: Vec3Read, move: Vec3Read) {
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

// Fuzzed client messages (S10): svRunClients on a server running the base's
// start map, with the client on a fake driver that hands it the case.

/** The commands a client sends, with arguments that stress their handlers */
const FUZZ_ARGS = ["", " 1", " -1", " 99999999999", ' "', " a b c", " %s%n"];

function clientCorpus(
  { FZ_Bytes }: typeof import("../support/fuzz.ts"),
  msgIo: typeof import("../../src/net/msg_write.ts"),
  protocol: typeof import("../../src/games/shared/protocol.ts"),
  names: readonly string[],
): FuzzCorpus {
  const { msgWriteByte, msgWriteShort, msgWriteFloat, msgWriteString } = msgIo;
  const stringcmd = (text: string) =>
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
        msgWriteByte(m, 0); // portal crossings predicted since
      }
    });
  const ext = (length: number, payload: number) =>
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
  const opcodes: number[] = [];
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
    "../../src/server/client_messages.ts"
  );
  const { fakeNetDriver } = await import("../support/fake_net_driver.ts");
  const queue: Uint8Array[] = [];
  const driver = net.MAX_NET_DRIVERS - 1;
  const sock = new net.NetSocket();
  sock.disconnected = false;
  sock.driver = driver;
  sock.lastMessageTime = Infinity; // never times out
  const edict = new Edict(1, 106);
  // not spawned: its moves are read, but not run
  const client = makeClient({
    active: true,
    netconnection: sock,
    edict,
    outgoingSequence: 10, // so a clc_delta may ask for one of the last ten
  });
  return {
    queue,
    edict,
    client,
    read() {
      const savedDriver = net.netDrivers[driver];
      const savedData = net_framing.netMessage.data;
      const savedMaxsize = net_framing.netMessage.maxsize;
      const savedPlayer = svUser.svPlayer;
      net.netDrivers[driver] = fakeNetDriver({
        qGetMessage() {
          const bytes = queue.shift();
          if (bytes === undefined) return 0;
          szClear(net_framing.netMessage);
          szWrite(net_framing.netMessage, bytes, bytes.length);
          return bytes[0] === clc_move ? 2 : 1;
        },
      });
      net_framing.netMessage.data = new Uint8Array(128);
      net_framing.netMessage.maxsize = 128;
      try {
        return svReadClientMessage(client);
      } finally {
        svUser.svPlayer = savedPlayer;
        net_framing.netMessage.data = savedData;
        net_framing.netMessage.maxsize = savedMaxsize;
        net.netDrivers[driver] = savedDriver;
      }
    },
  };
}

/** What a test says of a move; the rest is 0, and no view time */
interface MoveFields {
  sequence?: number;
  msec?: number;
  forwardmove?: number;
  viewtime?: number;
  buttons?: number;
  impulse?: number;
  teleports?: number;
  predicted?: number;
}

/**
 * One clc_move as clSendMove writes it (revision 19): the ping time, then
 * each of `moves`, oldest first, with no look angles and no movement but
 * forward, its view time (none by default), the turns of the view seen and
 * the portal crossings predicted since
 */
function move(...moves: MoveFields[]) {
  const bytes = [clc_move, 0, 0, 0, 0, moves.length];
  for (const m of moves) {
    const { sequence = 0, msec = 0, forwardmove = 0, viewtime = -1 } = m;
    const length = new Uint8Array(new Float32Array([msec]).buffer);
    bytes.push(sequence & 0xff, (sequence >> 8) & 0xff, ...length);
    bytes.push(...new Array(6).fill(0)); // angles
    bytes.push(forwardmove & 0xff, (forwardmove >> 8) & 0xff, 0, 0, 0, 0);
    bytes.push(m.buttons ?? 0, m.impulse ?? 0);
    bytes.push(...new Uint8Array(new Float32Array([viewtime]).buffer));
    bytes.push(m.teleports ?? 0, m.predicted ?? 0);
  }
  return Uint8Array.of(...bytes);
}

Deno.test("a read keeps the sequence of the newest move, past the wrap", async () => {
  const { queue, client, read } = await reader();

  queue.push(move({ sequence: 0xfffe }), move({ sequence: 1 }));
  assert(read(), "client kept");
  assert(client.move.sequence === 1, `got ${client.move.sequence}`);

  // an older move arriving late is not taken
  queue.push(move({ sequence: 0xfff0, impulse: 9 }));
  assert(read(), "client kept");
  assert(client.move.sequence === 1, `went back to ${client.move.sequence}`);
});

Deno.test("a reliable message read after a move keeps the delta the move asked for", async () => {
  const { queue, client, read } = await reader();
  const withDelta = (bytes: Uint8Array, sequence: number) =>
    Uint8Array.of(...bytes, clc_delta, sequence);

  // a move with its clc_delta, then a name, as clSendCmd sends them, in
  // separate messages (QuakeWorld has them in one packet)
  queue.push(withDelta(move({ sequence: 1 }), 7), Uint8Array.of(clc_nop));
  assert(read(), "client kept");
  assertEqual(client.deltaSequence, 7, "the delta the move asked for");

  // the next unreliable message that asks for none ends it
  queue.push(move({ sequence: 2 }));
  assert(read(), "client kept");
  assertEqual(client.deltaSequence, -1, "no clc_delta: a full snapshot");

  // a reliable message alone doesn't ask for a full one either
  client.deltaSequence = 9;
  queue.push(Uint8Array.of(clc_nop));
  assert(read(), "client kept");
  assertEqual(client.deltaSequence, 9, "kept");
});

Deno.test("a clc_delta from before this level's snapshots asks for a full one", async () => {
  const { queue, client, read } = await reader();
  client.levelSequence = 8;
  for (const [i, [sequence, delta]] of [[7, -1], [8, 8]].entries()) {
    queue.push(
      Uint8Array.of(...move({ sequence: i + 1 }), clc_delta, sequence),
    );
    assert(read(), "client kept");
    assertEqual(client.deltaSequence, delta, `clc_delta ${sequence}`);
  }
});

Deno.test("a client's ping is clamped to 0..4 seconds, and one that isn't a number is dropped", async () => {
  const { sv } = await import("../../src/server/state.ts");
  const savedTime = sv.time;
  sv.time = 10;
  try {
    const { queue, client, read } = await reader();
    const withPing = (ping: number, sequence: number) => {
      const bytes = move({ sequence });
      bytes.set(new Uint8Array(new Float32Array([ping]).buffer), 1);
      return bytes;
    };
    // the ping the client sent, the latency kept or null for no sample
    const cases: [ping: number, kept: number | null][] = [
      [9.9, Math.fround(10 - 9.9)],
      [0, 4],
      [-100, 4],
      [11, 0],
      [Infinity, null],
      [-Infinity, null],
      [NaN, null],
    ];
    let samples = 0;
    let sequence = 1;
    for (const [ping, kept] of cases) {
      queue.push(withPing(ping, sequence++));
      assert(read(), `ping ${ping}: client kept`);
      if (kept !== null) {
        assertNear(client.pingTimes[samples % 16], kept, 1e-6, `ping ${ping}`);
        samples++;
      }
      assertEqual(client.numPings, samples, `ping ${ping}: samples`);
    }
    assertEqual(client.move.sequence, sequence - 1, "the moves still ran");
  } finally {
    sv.time = savedTime;
  }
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
  assert(client.move.sequence === 2, `sequence ${client.move.sequence}`);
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
  assert(client.move.sequence === 3, `sequence ${client.move.sequence}`);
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

let _startMap: Promise<void> | null = null;

/**
 * The base's start map in a server-only realm, with client 0 a peer
 * (support/net_driver.ts serverPeer) whose messages are queued
 */
async function startMapClient(address: string) {
  if (_startMap === null) {
    _startMap = (async () => {
      const { serverRealm } = await import("../support/server_realm.ts");
      await serverRealm({ map: "next" });
    })();
  }
  await _startMap;
  const { serverPeer } = await import("../support/net_driver.ts");
  return await serverPeer(address);
}

Deno.test("fuzzed client messages never throw, and a bad client is dropped", async () => {
  const fuzz = await import("../support/fuzz.ts");
  const { queue, client, connect, restore } = await startMapClient("fuzz");

  const msgIo = await import("../../src/net/msg_write.ts");
  const protocol = await import("../../src/games/shared/protocol.ts");
  const { cmdClientNames } = await import("../../src/console/cmd.ts");
  const { sv } = await import("../../src/server/state.ts");
  const { svRunClients } = await import("../../src/server/player.ts");
  const { msgState } = await import("../../src/net/msg_read.ts");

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
  const guest = makeClient({ name: "guest", privileged: false });
  const host = makeClient({ name: "host", privileged: false });
  const seen: (Client | null)[] = [];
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

/** `count` moves read at the time `at` */
interface Arrival {
  at: number;
  count: number;
}

/** Moves `client` is allowed from arrivals */
function allowed(client: Client, arrivals: Arrival[]) {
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
  const arrivals: Arrival[] = [];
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
  const arrivals: Arrival[] = [];
  for (let tick = 1; tick <= 200; tick++) {
    arrivals.push({ at: 100 + tick / 20, count: 32 });
  }
  const { taken } = allowed(new Client(), arrivals);
  const most = SV_MOVE_FLOOD_BURST + 10 * SV_MOVE_FLOOD_RATE;
  assert(taken <= most && taken > most - 10, `took ${taken}, limit ${most}`);
});

Deno.test("a move over the flood limit changes nothing", async () => {
  const { queue, edict, client, read } = await reader();
  client.move.tokens = 1;
  client.move.tokenTime = 100; // no refill: the clock below stays here
  client.move.limited = 0;
  client.name = "flood";

  queue.push(
    move({ sequence: 1, impulse: 3 }),
    move({ sequence: 2, buttons: 2, impulse: 7 }),
  );
  // a dedicated server prints only the lines its quiet filter lets through
  const printed: string[] = [];
  const log = console.log; // sysPrintf
  const quiet = Reflect.get(globalThis, "__ICARO_QUIET_LOGS");
  console.log = (line) => printed.push(line);
  Reflect.set(globalThis, "__ICARO_QUIET_LOGS", true);
  // netGetMessage reads the clock before each message
  sysSetClockOverride(() => 100);
  try {
    assert(read(), "client kept");
  } finally {
    sysSetClockOverride(null);
    console.log = log;
    Reflect.set(globalThis, "__ICARO_QUIET_LOGS", quiet);
  }
  assert(
    printed.some((line) => line.startsWith("flood is flooding moves")),
    "printed " + JSON.stringify(printed),
  );
  assert(edict.v.impulse === 3, "impulse " + edict.v.impulse);
  assert(edict.v.button2 === 0, "the refused jump");
  assert(client.move.sequence === 1, "sequence " + client.move.sequence);
  assert(client.move.limited === 1, "counted " + client.move.limited);
});

/** A move for svRunCmd: forward at 400, looking along +x */
function runMove(msec: number, forwardmove = 400) {
  return {
    sequence: 0,
    msec,
    angles: new Float32Array(3),
    forwardmove,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
    viewtime: -1, // none
    teleports: 0,
    predicted: 0,
  };
}

function hasPlayer(client: Client): client is PlayerClient {
  return client.edict !== null;
}

/** The server's modules, for a test on the start map */
async function serverModules() {
  return {
    ...await import("../../src/server/state.ts"),
    ...await import("../../src/sim/rules_cvars.ts"),
    ...await import("../../src/sim/edict_constants.ts"),
    ...await import("../../src/server/player.ts"),
    ...await import("../../src/server/client_move.ts"),
    ...await import("../../src/server/physics.ts"),
    ...await import("../../src/server/phys_world.ts"),
    svLinkEdict: (await import("../../src/sim/world.ts")).svLinkEdict,
  };
}
type ServerModules = Awaited<ReturnType<typeof serverModules>>;

/**
 * Runs fn(client, queue, modules) with client 0 spawned on the start map and
 * standing still on its floor, hostFrametime 0.05
 */
async function onStartMap(
  address: string,
  fn: (
    client: PlayerClient,
    queue: Uint8Array[],
    m: ServerModules,
  ) => void | Promise<void>,
) {
  const map = await startMapClient(address);
  const m = await serverModules();
  const frametime = hostTiming.hostFrametime;
  try {
    map.connect();
    // the client's signon: PutClientInServer, then the client is spawned
    map.client.spawned = false;
    map.client.signon.stage = 1; // prespawn taken
    for (const cmd of ["spawn", "begin"]) {
      map.queue.push(
        Uint8Array.of(clc_stringcmd, ...new TextEncoder().encode(cmd), 0),
      );
    }
    hostTiming.hostFrametime = 0.05;
    for (let i = 0; i < 20; i++) {
      m.svRunClients();
      m.svPhysics();
    }
    const { client } = map;
    if (!hasPlayer(client)) throw new Error("the client has no player");
    assert((client.edict.v.flags & FL_ONGROUND) !== 0, "not on the floor");
    await fn(client, map.queue, m);
  } finally {
    hostTiming.hostFrametime = frametime;
    map.restore();
  }
}

/**
 * Adds a progs function bound to a new builtin for each of `fns` (the
 * engine's call runs a builtin-bound function: vm/exec.ts), passes their
 * function numbers to body, then takes them away
 */
async function withProgsFunctions<T>(
  fns: Builtin[],
  body: (nums: number[]) => T | Promise<T>,
): Promise<T> {
  const { qcvm } = await import("../../src/vm/progs.ts");
  const saved = {
    prFunctions: qcvm.prFunctions,
    prBuiltins: qcvm.prBuiltins,
    prNumbuiltins: qcvm.prNumbuiltins,
  };
  try {
    qcvm.prFunctions = [...saved.prFunctions];
    qcvm.prBuiltins = [...saved.prBuiltins];
    const nums = fns.map((fn) => {
      qcvm.prBuiltins.push(fn);
      qcvm.prFunctions.push(Object.assign(new DFunction(), {
        firstStatement: -(qcvm.prBuiltins.length - 1),
      }));
      return qcvm.prFunctions.length - 1;
    });
    qcvm.prNumbuiltins = qcvm.prBuiltins.length;
    return await body(nums);
  } finally {
    Object.assign(qcvm, saved);
  }
}

Deno.test("a move runs as it is read, for its own length, and SV_Physics leaves the player", async () => {
  await onStartMap("moves", (client, queue, m) => {
    const ent = client.edict;
    const start = Float32Array.from(ent.v.origin);
    const clock = m.svMoveClock();

    queue.push(move({ sequence: 1, msec: 50, forwardmove: 400 }));
    m.svRunClients();
    assert(client.move.runs, "its moves don't run as they arrive");
    assert(ent.v.origin[0] - start[0] > 1, "not moved: " + ent.v.origin);
    assertNear(client.move.cmdTime, clock + 0.05, 1e-9, "the move's time");

    const moved = Float32Array.from(ent.v.origin);
    m.svPhysics();
    for (let i = 0; i < 3; i++) {
      assert(ent.v.origin[i] === moved[i], "SV_Physics moved it: " + i);
    }
  });
});

Deno.test("a player with a .customphysics word leaves pmove for the move", async () => {
  const { edFindFieldOffset, prExtfields } = await import(
    "../../src/vm/edict.ts"
  );
  const { svPmoveEligible, svPmoveNoPredict } = await import(
    "../../src/server/pmove_driver.ts"
  );
  await onStartMap("customphysics", async (client, queue, m) => {
    const ent = client.edict;
    const field = prExtfields.customphysics;
    const stand = edFindFieldOffset("ltime"); // a stand-in
    try {
      await withProgsFunctions([() => {}], ([fn]) => {
        prExtfields.customphysics = stand;
        queue.push(move({ sequence: 1, msec: 50, forwardmove: 400 }));
        m.svRunClients();
        assert(svPmoveEligible(ent), "no word: not on pmove");
        assert(!svPmoveNoPredict(client, ent), "no word: PF_NOPREDICT");
        ent._fieldAccessor.setInt32(stand, fn);
        assert(!svPmoveEligible(ent), "a word: on pmove");
        // its moves still run as they arrive, by NetQuake's walk, and its
        // client is told not to predict them
        queue.push(move({ sequence: 2, msec: 50, forwardmove: 400 }));
        m.svRunClients();
        assert(client.move.runs, "its moves don't run as they arrive");
        assert(svPmoveNoPredict(client, ent), "a word: no PF_NOPREDICT");
      });
    } finally {
      prExtfields.customphysics = field;
      ent._fieldAccessor.setInt32(stand, 0);
    }
  });
});

Deno.test("spawn starts pmove's held jump and water jump over", async () => {
  await onStartMap("respawn", (client, queue, m) => {
    client.pmove.jumpHeld = 1;
    client.pmove.waterJumpTime = 2;
    client.spawned = false;
    client.signon.stage = 1; // prespawn taken
    queue.push(
      Uint8Array.of(clc_stringcmd, ...new TextEncoder().encode("spawn"), 0),
    );
    m.svRunClients();
    assertEqual(client.pmove.jumpHeld, 0, "the held jump");
    assertEqual(client.pmove.waterJumpTime, 0, "the water jump");
  });
});

Deno.test("a 40 ms move runs as one step and a 100 ms move as two of 50 ms, as prediction cuts them", async () => {
  await onStartMap("split-rule", (client, _queue, m) => {
    const ent = client.edict;
    const origin = Float32Array.from(ent.v.origin);
    const velocity = Float32Array.from(ent.v.velocity);
    const flags = ent.v.flags;
    const groundentity = ent.v.groundentity;
    const run = (...lengths: number[]) => {
      ent.v.origin.set(origin);
      ent.v.velocity.set(velocity);
      ent.v.flags = flags;
      ent.v.groundentity = groundentity;
      m.svLinkEdict(m.sv.world, ent, false);
      client.move.cmdTime = m.svMoveClock();
      for (const msec of lengths) m.svRunCmd(client, runMove(msec));
      return Array.from(ent.v.origin);
    };

    const sixty = run(40);
    assert(sixty[0] !== run(20, 20)[0], "40 ms ran as halves");
    const whole = run(100);
    const halves = run(50, 50);
    for (let i = 0; i < 3; i++) {
      assert(whole[i] === halves[i], `100 ms: ${whole} against ${halves}`);
    }
  });
});

Deno.test("a move is cut to the time the move clock allows", async () => {
  await onStartMap("budget", (client, _queue, m) => {
    client.move.cmdTime = m.svMoveClock();
    const ran = m.svRunCmd(client, runMove(1000, 0));
    assertNear(ran, m.SV_MOVE_LEAD * 1000, 1e-6, "ran");
    assert(m.svRunCmd(client, runMove(10, 0)) === 0, "ran past the lead");
    assert(m.svRunCmd(client, runMove(NaN, 0)) === 0, "ran a NaN length");
    assert(m.svRunCmd(client, runMove(-5, 0)) === 0, "ran backwards");
  });
});

/** What spyPostThink records of a PlayerPostThink */
interface PostThinkCall {
  frametime: number;
  qcframetime: number;
  rewound: boolean;
}

/**
 * Runs fn(calls) with the progs' PlayerPostThink swapped for SUB_Remove, whose
 * remove(self) builtin is swapped for one that records, per call, the
 * frametime and whether antilag rewinds the player's traces
 */
async function spyPostThink(
  ent: Edict,
  fn: (calls: PostThinkCall[]) => void | Promise<void>,
) {
  const { prGlobalStruct, qcvm } = await import("../../src/vm/progs.ts");
  const { edFindFunctionIndex } = await import("../../src/vm/edict.ts");
  const antilag = await import("../../src/server/antilag.ts");
  const { sv } = await import("../../src/server/state.ts");
  const globals = prGlobalStruct();
  const vm = qcvm;
  const postThink = globals.PlayerPostThink;
  const remove = vm.prBuiltins[15];
  const calls: PostThinkCall[] = [];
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
      client.move.cmdTime = m.svMoveClock();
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

Deno.test("PlayerPostThink runs once for a 150 ms move's steps, and not for a packet that ran nothing", async () => {
  await onStartMap("postthink-split", async (client, queue, m) => {
    await spyPostThink(client.edict, (calls) => {
      client.move.cmdTime = m.svMoveClock();
      queue.push(move({ sequence: 1, msec: 150, forwardmove: 400 }));
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assertNear(calls[0].frametime, 0.0375, 1e-9, "a step's frametime");

      // moves the clock doesn't allow yet run nothing (svRunClients first
      // moves the clock on a frame)
      calls.length = 0;
      client.move.cmdTime = m.svMoveClock() + 0.05 + m.SV_MOVE_LEAD;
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
        "../../src/vm/progs.ts"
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
        client.move.cmdTime = m.svMoveClock();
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
      client.move.runs = true;
      // 120 ms behind once svRunClients moves the clock on a frame
      client.move.cmdTime = m.svMoveClock() + 0.05 - m.SV_MOVE_LAG - 0.12;
      m.svRunClients();
      assert(calls.length === 1, "PlayerPostThink ran " + calls.length);
      assertNear(calls[0].frametime, 0.03, 1e-9, "a step of the fill");
      assert(!calls[0].rewound, "a fill rewound");
    });
  });
});

Deno.test("a client that stops sending moves is moved once it falls behind", async () => {
  await onStartMap("silent", (client, queue, m) => {
    queue.push(move({ sequence: 1, msec: 50 }));
    m.svRunClients();
    const sent = client.move.cmdTime;

    // within the lag nothing runs for it
    m.svRunClients();
    m.svRunClients();
    assert(client.move.cmdTime === sent, "moved within the lag");

    for (let i = 0; i < 10; i++) m.svRunClients();
    assertNear(
      client.move.cmdTime,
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
    assertNear(client.move.cmdTime - clock, sent, 1e-6, "every move ran");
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
    const raw: number[] = [];
    const ticked: number[] = [];
    let last: number[] | null = null;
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
    const spread = (steps: number[]) => Math.max(...steps) / Math.min(...steps);
    assert(spread(raw) > 1.5, "the moves were even: " + spread(raw));
    assert(spread(ticked) < 1.1, "steps sent: " + ticked.join(" "));
    assert(Math.abs(client.move.age) <= m.SV_MOVE_AGE_MAX, "age");
  });
});

Deno.test("a player standing still is sent where it is", async () => {
  await onStartMap("tickstill", (client, queue, m) => {
    queue.push(move({ sequence: 1, msec: 50 }));
    m.svRunClients();
    client.edict.v.velocity.fill(0);
    client.move.age = 0.03;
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
  const names = [
    "button3",
    "button4",
    "button5",
    "button6",
    "button7",
    "button8",
  ] as const;
  names.forEach((name, i) => prExtfields[name] = 105 + i);
  prExtfields.movement = 111;

  try {
    // button3, button5 and button8, with attack held too
    queue.push(move({ sequence: 1, forwardmove: 200, buttons: 0x95 }));
    assert(read(), "client kept");
    const field = (ofs: number) => edict._fieldAccessor.getFloat(ofs);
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
    client.signon.stage = 2; // spawn taken
    client.move.sequence = -1;
    queue.push(move({ sequence: 900 }));
    m.svRunClients();
    queue.push(
      Uint8Array.of(clc_stringcmd, ...new TextEncoder().encode("begin"), 0),
    );
    m.svRunClients();

    queue.push(move({ sequence: 0, msec: 14, forwardmove: 400 }));
    m.svRunClients();
    assert(client.move.sequence === 0, `sequence ${client.move.sequence}`);
    assert(client.edict.v.velocity[0] !== 0, "the move did not run");
  });
});

Deno.test("svRequestCsprogs: only the program the server spawned with is sent, and once at a time", async () => {
  const { svRequestCsprogs } = await import(
    "../../src/server/client_messages.ts"
  );
  const { Client, CSDOWNLOAD_NONE, CSDOWNLOAD_REFUSE, sv } = await import(
    "../../src/server/state.ts"
  );
  const saved = [
    sv.csprogsData,
    sv.csprogsHash,
    sv.csprogsSize,
  ] as const;
  try {
    sv.csprogsData = new Uint8Array(10);
    sv.csprogsHash = 0xdeadbeef | 0; // as the hello holds it
    sv.csprogsSize = 10;
    const ask = (hash: number, size: number) => {
      const client = new Client();
      svRequestCsprogs(client, hash, size);
      return client.csqc.downloadPos;
    };
    assert(new Client().csqc.downloadPos === CSDOWNLOAD_NONE, "a new client");
    assert(ask(0xdeadbeef | 0, 10) === 0, "its identity starts at byte 0");
    assert(ask(0xdeadbeef, 10) === 0, "unsigned, as a client reads the hello");
    assert(ask(0xdeadbeee, 10) === CSDOWNLOAD_REFUSE, "another hash");
    assert(ask(0xdeadbeef, 11) === CSDOWNLOAD_REFUSE, "another size");
    assert(ask(0, 0) === CSDOWNLOAD_REFUSE, "no identity");

    const busy = new Client();
    busy.csqc.downloadPos = 4096;
    svRequestCsprogs(busy, 0xdeadbeef, 10);
    assert(
      busy.csqc.downloadPos === 4096,
      "a second request doesn't restart it",
    );

    sv.csprogsData = null; // none, or too big to send
    assert(ask(0xdeadbeef, 10) === CSDOWNLOAD_REFUSE, "no program to send");

    // each refusal is logged, as the client only says so on its own console
    const original = console.log;
    const lines: string[] = [];
    console.log = (line) => lines.push(line);
    try {
      ask(0xdeadbeef, 10);
    } finally {
      console.log = original;
    }
    assert(
      lines.join("|") ===
        "Download refused: the client program asked for isn't this server's",
      "log: " + lines.join("|"),
    );
  } finally {
    [sv.csprogsData, sv.csprogsHash, sv.csprogsSize] = saved;
  }
});

Deno.test("SV_RunClients drops a client whose connection fails through playerDeps", () => {
  // netGetMessage returns -1 on a disconnected socket
  const client = makeClient({
    active: true,
    netconnection: Object.assign(new NetSocket(), { disconnected: true }),
    edict: new Edict(1, 106),
  });
  const dropped: [crash: boolean, hold?: DropHold][] = [];
  const restore = SV_TestState({
    svs: { maxclients: 1, clients: [client] },
  });
  const oldDrop = playerDeps.svDropClient;
  playerDeps.svDropClient = (_client, crash, _reason, hold) =>
    dropped.push([crash, hold]);
  try {
    svRunClients();
  } finally {
    playerDeps.svDropClient = oldDrop;
    restore();
  }
  assertJson(dropped, [[false, DropHold.Hold]], "one drop, its place held");
});

/**
 * Stage 5 PR 6's exact match: the server's moves (svReadClientMove) and the
 * client's prediction of them (playerMove, which the driver shares)
 * leave the same float origin after every move, from the same start
 */
async function exactMatch(address: string, msec: number) {
  const client = await import("../../src/client/predict/prediction.ts");
  const { cl } = await import("../../src/client/session.ts");
  await onStartMap(address, (sc, queue, m) => {
    const ent = sc.edict;
    const oldWorld = cl.worldmodel;
    const frametime = hostTiming.hostFrametime;
    try {
      cl.worldmodel = m.sv.worldmodel;
      hostTiming.hostFrametime = msec * 0.001;
      let from = new client.PlayerState();
      from.origin.set(ent.v.origin);
      from.velocity.set(ent.v.velocity);
      from.onground = (ent.v.flags & FL_ONGROUND) !== 0;
      from.waterlevel = -1;
      const moves = Math.ceil(1200 / msec);
      for (let i = 0; i < moves; i++) {
        const t = i * msec;
        // walk, hold jump from 300 to 500 ms, jump again at 800
        const buttons = (t >= 300 && t < 500) || (t >= 800 && t < 900) ? 2 : 0;
        queue.push(move({ sequence: i + 1, msec, forwardmove: 400, buttons }));
        m.svRunClients();
        const cmd = runMove(msec);
        cmd.buttons = buttons;
        const to = new client.PlayerState();
        client.clRunPlayerPhysics(from, to, cmd, 3, false, null);
        from = to;
        const sv = Array.from(ent.v.origin).join();
        const pred = Array.from(to.origin).join();
        assert(
          sv === pred,
          `${msec} ms move ${i}: server ${sv}, client ${pred}`,
        );
      }
    } finally {
      cl.worldmodel = oldWorld;
      hostTiming.hostFrametime = frametime;
    }
  });
}

for (const msec of [14, 60, 120]) {
  Deno.test(`the server's moves and the client's prediction match exactly at ${msec} ms`, async () => {
    await exactMatch(`exact${msec}`, msec);
  });
}

Deno.test("a pmove step holds the jump it ran, and a NetQuake step the button it read", async () => {
  const { prExtfuncs } = await import("../../src/vm/progs_init.ts");
  await onStartMap(
    "jumpheld",
    (client, queue, m) =>
      withProgsFunctions([() => {}], ([physics]) => {
        const ent = client.edict;
        const was = prExtfuncs.SV_PlayerPhysics;
        try {
          // pmove: the jump runs and stays held, the water jump is pmove's own
          queue.push(move({ sequence: 1, msec: 50, buttons: 2 }));
          m.svRunClients();
          assertEqual(client.pmove.jumpHeld, 2, "pmove's held jump");
          assert(ent.v.velocity[2] > 200, "jumped: " + ent.v.velocity[2]);

          // NetQuake's physics (a progs with SV_PlayerPhysics): held as read,
          // and no water jump left for a later pmove step
          prExtfuncs.SV_PlayerPhysics = physics;
          client.pmove.waterJumpTime = 0.5;
          queue.push(move({ sequence: 2, msec: 50, buttons: 0 }));
          m.svRunClients();
          assertEqual(client.pmove.jumpHeld, 0, "released on a NetQuake step");
          assertEqual(client.pmove.waterJumpTime, 0, "no water jump after it");
          queue.push(move({ sequence: 3, msec: 50, buttons: 2 }));
          m.svRunClients();
          assertEqual(client.pmove.jumpHeld, 2, "held on a NetQuake step");
        } finally {
          prExtfuncs.SV_PlayerPhysics = was;
        }
      }),
  );
});

/** The engine's state a test of the override path changes, put back by restore */
async function overrideState(client: PlayerClient) {
  const { prExtfuncs } = await import("../../src/vm/progs_init.ts");
  const { prGlobalStruct } = await import("../../src/vm/progs.ts");
  const g = prGlobalStruct();
  const ent = client.edict;
  const saved = {
    physics: prExtfuncs.SV_PlayerPhysics,
    command: prExtfuncs.SV_RunClientCommand,
    pre: g.PlayerPreThink,
    post: g.PlayerPostThink,
    origin: Float32Array.from(ent.v.origin),
    velocity: Float32Array.from(ent.v.velocity),
    flags: ent.v.flags,
    teleport: ent.v.teleport_time,
    think: ent.v.think,
    nextthink: ent.v.nextthink,
    touch: ent.v.touch,
    cmdTime: client.move.cmdTime,
  };
  return {
    prExtfuncs,
    g,
    restore(clock = true) {
      prExtfuncs.SV_PlayerPhysics = saved.physics;
      prExtfuncs.SV_RunClientCommand = saved.command;
      g.PlayerPreThink = saved.pre;
      g.PlayerPostThink = saved.post;
      ent.v.origin.set(saved.origin);
      ent.v.velocity.set(saved.velocity);
      ent.v.flags = saved.flags;
      ent.v.teleport_time = saved.teleport;
      ent.v.think = saved.think;
      ent.v.nextthink = saved.nextthink;
      ent.v.touch = saved.touch;
      if (clock) client.move.cmdTime = saved.cmdTime;
      client.pmove.waterJumpTime = 0;
      client.pmove.jumpHeld = 0;
    },
  };
}

Deno.test("SV_RunClientCommand runs after PlayerPreThink and the think, each step, and PlayerPostThink once", async () => {
  const { prExecuteProgram } = await import("../../src/vm/exec.ts");
  const { svInput } = await import("../../src/server/qc_overrides.ts");
  await onStartMap("rcc-order", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const { g } = state;
    const order: string[] = [];
    const pre = g.PlayerPreThink;
    const post = g.PlayerPostThink;
    try {
      await withProgsFunctions([
        () => {
          order.push("pre");
          prExecuteProgram(pre);
        },
        () => {
          order.push("post");
          prExecuteProgram(post);
        },
        () => order.push("think"),
        () => {
          order.push(`command ${svInput.msec} ${svInput.impulse}`);
          // the player is still self after its think
          assertEqual(g.self, prEdictToProg(ent), "self");
        },
      ], ([fPre, fPost, fThink, fCommand]) => {
        g.PlayerPreThink = fPre;
        g.PlayerPostThink = fPost;
        state.prExtfuncs.SV_RunClientCommand = fCommand;
        ent.v.think = fThink;
        ent.v.nextthink = m.sv.time;
        // 100 ms is two steps of 50; the impulse goes with the first
        queue.push(move({ sequence: 1, msec: 100, impulse: 1 }));
        m.svRunClients();
        assertJson(order, [
          "pre",
          "think",
          "command 50 1",
          "pre",
          "command 50 0",
          "post",
        ], "the order");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("an SV_RunClientCommand step that crosses a portal turns the move's next steps", async () => {
  await onStartMap("rcc-portal", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const seen: number[][] = [];
    try {
      await withProgsFunctions([
        () => {
          seen.push([...ent.v.v_angle]);
          if (seen.length === 1) {
            // as a crossing in runstandardplayerphysics leaves it
            // (pmove_driver.ts)
            ent.v.v_angle.set([0, 90, 0]);
            client.teleport.portalStepTurned = true;
          }
        },
      ], ([fCommand]) => {
        state.prExtfuncs.SV_RunClientCommand = fCommand;
        // 100 ms is two steps of 50
        queue.push(move({ sequence: 1, msec: 100 }));
        m.svRunClients();
        assertJson(seen, [[0, 0, 0], [0, 90, 0]], "the second step turned");
        assertEqual(client.teleport.portalStepTurned, false, "cleared");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("an SV_RunClientCommand step fires a trigger once, with and without #347", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
  const { svLinkEdict } = await import("../../src/sim/world.ts");
  await onStartMap("rcc-trigger", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const trigger = edAlloc();
    const cleanup: (() => void)[] = [];
    let fired = 0;
    try {
      const bot = makeBot(edAlloc, ent.v.origin);
      bot.v.origin[2] += 400; // well clear of the trigger
      cleanup.push(() => edFree(bot));
      await withProgsFunctions([
        () => fired++,
        () => {},
        () => svRunStandardPlayerPhysics(ent),
        () => svRunStandardPlayerPhysics(bot),
      ], ([fTouch, fNothing, fPmove, fBot]) => {
        trigger.v.solid = SOLID_TRIGGER;
        trigger.v.touch = fTouch;
        trigger.v.origin.set(ent.v.origin);
        trigger.v.mins.set([-64, -64, -64]);
        trigger.v.maxs.set([64, 64, 64]);
        svLinkEdict(m.sv.world, trigger, false);

        let sequence = 1;
        for (
          const [name, fn] of [
            ["no #347", fNothing],
            ["#347", fPmove],
            ["#347 on a bot only", fBot],
          ] as const
        ) {
          state.prExtfuncs.SV_RunClientCommand = fn;
          fired = 0;
          queue.push(move({ sequence: sequence++, msec: 50 }));
          m.svRunClients();
          assertEqual(fired, 1, name + ": the trigger fired once");
        }
      });
    } finally {
      for (const f of cleanup) f();
      edFree(trigger);
      state.restore();
    }
  });
});

Deno.test("an SV_RunClientCommand of only #347 moves as the pmove step", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  await onStartMap("rcc-parity", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    // a frame's time each, so both runs keep the same move clock
    const moves = [
      { msec: 50, forwardmove: 400 },
      { msec: 50, forwardmove: 400 },
      { msec: 50, forwardmove: -200 },
      { msec: 50 },
    ];
    let sequence = 1;
    const run = () => {
      const after: number[][] = [];
      for (const mv of moves) {
        queue.push(move({ ...mv, sequence: sequence++ }));
        m.svRunClients();
        after.push([...ent.v.origin, ...ent.v.velocity, ent.v.flags]);
      }
      return after;
    };
    try {
      let runs = 0;
      await withProgsFunctions([
        () => {
          runs++;
          svRunStandardPlayerPhysics(prProgToEdict(state.g.self));
        },
      ], ([fPmove]) => {
        const pmove = run();
        state.restore(false);
        state.prExtfuncs.SV_RunClientCommand = fPmove;
        const override = run();
        assertJson(override, pmove, "the same moves");
        assertEqual(runs, moves.length, "SV_RunClientCommand ran");
        assert(pmove[0][0] !== override[3][0], "it moved");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("#347 on a player keeps a teleporter's lock and starts no water jump", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  await onStartMap("rcc-teleport", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    try {
      await withProgsFunctions([
        () => svRunStandardPlayerPhysics(ent),
        () => {
          // as id1's CheckWaterJump leaves them
          ent.v.teleport_time = m.sv.time + 2;
          ent.v.flags |= m.FL_WATERJUMP;
        },
      ], ([fPmove, fPre]) => {
        state.prExtfuncs.SV_RunClientCommand = fPmove;
        state.g.PlayerPreThink = fPre;
        // as id1's teleport_touch leaves it: off the ground, and locked
        const lock = m.sv.time + 0.7;
        ent.v.teleport_time = lock;
        ent.v.origin[2] += 20;
        ent.v.flags &= ~m.FL_ONGROUND;
        queue.push(move({ sequence: 1, msec: 50, forwardmove: -400 }));
        m.svRunClients();
        assertEqual(ent.v.teleport_time, Math.fround(lock), "the lock is kept");
        assertEqual(client.pmove.waterJumpTime, 0, "no water jump");
        assertEqual(ent.v.flags & m.FL_WATERJUMP, 0, "no FL_WATERJUMP");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("a client behind the move clock gets no fill from SV_RunClientCommand: the time passes", async () => {
  await onStartMap("rcc-fill", async (client, _queue, m) => {
    const state = await overrideState(client);
    let calls = 0;
    try {
      await withProgsFunctions([() => calls++], ([fRun]) => {
        state.prExtfuncs.SV_RunClientCommand = fRun;
        client.move.runs = true;
        const origin = Array.from(client.edict.v.origin);
        // 120 ms behind once svRunClients moves the clock on a frame
        client.move.cmdTime = m.svMoveClock() + 0.05 - m.SV_MOVE_LAG - 0.12;
        m.svRunClients();
        assertEqual(calls, 0, "SV_RunClientCommand ran");
        assertNear(
          client.move.cmdTime,
          m.svMoveClock() - m.SV_MOVE_LAG,
          1e-9,
          "the time passed",
        );
        assertJson(Array.from(client.edict.v.origin), origin, "not moved");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("an SV_RunClientCommand step leaves what PlayerPreThink and the function set, without #347", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  await onStartMap("rcc-own-locks", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    let written = 0;
    let own = 0;
    try {
      await withProgsFunctions([
        () => {}, // the mod moves the player itself
        () => {
          // as id1's CheckWaterJump leaves them
          written = ent.v.teleport_time = m.sv.time + 2;
          ent.v.flags |= m.FL_WATERJUMP;
        },
        () => {
          // the mod's own lock, then #347
          own = ent.v.teleport_time = m.sv.time + 0.5;
          svRunStandardPlayerPhysics(ent);
        },
      ], ([fOwn, fPre, fLocked]) => {
        state.prExtfuncs.SV_RunClientCommand = fOwn;
        state.g.PlayerPreThink = fPre;
        ent.v.teleport_time = 0;
        queue.push(move({ sequence: 1, msec: 50, forwardmove: 400 }));
        m.svRunClients();
        assertEqual(
          ent.v.teleport_time,
          Math.fround(written),
          "PreThink's lock",
        );
        assert((ent.v.flags & m.FL_WATERJUMP) !== 0, "PreThink's FL_WATERJUMP");

        // a lock the function sets before #347 is a teleporter's: kept
        state.prExtfuncs.SV_RunClientCommand = fLocked;
        queue.push(move({ sequence: 2, msec: 50, forwardmove: 400 }));
        m.svRunClients();
        assertEqual(ent.v.teleport_time, Math.fround(own), "the mod's lock");
      });
    } finally {
      ent.v.flags &= ~m.FL_WATERJUMP;
      ent.v.teleport_time = 0;
      state.restore();
    }
  });
});

Deno.test("#347 on a bot inside a player's step keeps the bot's water jump", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
  const { svLinkEdict } = await import("../../src/sim/world.ts");
  await onStartMap("rcc-bot-lock", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const bot = edAlloc();
    let written = 0;
    try {
      await withProgsFunctions([
        () => {
          // the bot's lock is the player's PreThink's by value only
          bot.v.teleport_time = written;
          svRunStandardPlayerPhysics(bot);
        },
        () => {
          written = ent.v.teleport_time = m.sv.time + 2;
        },
      ], ([fRun, fPre]) => {
        state.prExtfuncs.SV_RunClientCommand = fRun;
        state.g.PlayerPreThink = fPre;
        bot.v.solid = SOLID_SLIDEBOX;
        bot.v.movetype = m.MOVETYPE_WALK;
        bot.v.health = 100;
        bot.v.mins.set([-16, -16, -24]);
        bot.v.maxs.set([16, 16, 32]);
        bot.v.size.set([32, 32, 56]);
        bot.v.origin.set(ent.v.origin);
        bot.v.origin[2] += 100;
        svLinkEdict(m.sv.world, bot, false);
        queue.push(move({ sequence: 1, msec: 50 }));
        m.svRunClients();
        assert(
          bot.v.teleport_time > m.sv.time + 1,
          "the bot's water jump: " + (bot.v.teleport_time - m.sv.time),
        );
      });
    } finally {
      edFree(bot);
      ent.v.teleport_time = 0;
      state.restore();
    }
  });
});

Deno.test("a trigger whose touch runs #347 on another edict leaves the step's own touches", async () => {
  const { svRunStandardPlayerPhysics } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
  const { svLinkEdict } = await import("../../src/sim/world.ts");
  await onStartMap("rcc-nested", async (client, queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const trigger = edAlloc();
    const bot = edAlloc();
    const box = edAlloc();
    const others: number[] = [];
    let botTouches = 0;
    try {
      await withProgsFunctions([
        () => svRunStandardPlayerPhysics(bot),
        () => others.push(prNumForEdict(prProgToEdict(state.g.other))),
        () => botTouches++,
      ], ([fTrigger, fPlayerTouch, fBoxTouch]) => {
        ent.v.touch = fPlayerTouch;
        trigger.v.solid = SOLID_TRIGGER;
        trigger.v.touch = fTrigger;
        trigger.v.origin.set(ent.v.origin);
        trigger.v.mins.set([-64, -64, -64]);
        trigger.v.maxs.set([64, 64, 64]);
        svLinkEdict(m.sv.world, trigger, false);
        // a bot falling onto a box, well above the player
        bot.v.solid = SOLID_SLIDEBOX;
        bot.v.movetype = m.MOVETYPE_WALK;
        bot.v.health = 100;
        bot.v.mins.set([-16, -16, -24]);
        bot.v.maxs.set([16, 16, 32]);
        bot.v.size.set([32, 32, 56]);
        bot.v.origin.set(ent.v.origin);
        bot.v.origin[2] += 100;
        bot.v.velocity[2] = -100;
        svLinkEdict(m.sv.world, bot, false);
        box.v.solid = SOLID_BBOX;
        box.v.touch = fBoxTouch;
        box.v.origin.set(bot.v.origin);
        box.v.origin[2] -= 24.5;
        box.v.mins.set([-16, -16, -8]);
        box.v.maxs.set([16, 16, 0]);
        box.v.size.set([32, 32, 8]);
        svLinkEdict(m.sv.world, box, false);

        queue.push(move({ sequence: 1, msec: 50 }));
        m.svRunClients();
        assert(botTouches > 0, "the bot touched the box");
        // standing still, the player touches nothing itself; read after
        // the link, its list would be the bot's
        assertJson(others, [], "the player's touches");
      });
    } finally {
      edFree(trigger);
      edFree(bot);
      edFree(box);
      state.restore();
    }
  });
});

Deno.test("SV_PlayerPhysics replaces SV_ClientThink's acceleration, and the player still moves", async () => {
  await onStartMap("playerphysics", async (client, queue, m) => {
    const ent = client.edict;
    const { svInput } = await import("../../src/server/qc_overrides.ts");
    const state = await overrideState(client);
    const lengths: number[] = [];
    let runs = 0;
    try {
      await withProgsFunctions([() => {
        runs++;
        ent.v.velocity.set([100, 0, 0]);
        lengths.push(svInput.msec);
      }, () => {}], ([fPhysics, fCommand]) => {
        state.prExtfuncs.SV_PlayerPhysics = fPhysics;
        // a client with no move yet: the frame's length
        client.move.runs = false;
        m.svRunClients();
        assertJson(lengths, [50], "the frame's SV_PlayerPhysics");
        runs = 0;
        const x = ent.v.origin[0];
        queue.push(move({ sequence: 1, msec: 50, forwardmove: -400 }));
        m.svRunClients();
        assertEqual(runs, 1, "SV_PlayerPhysics ran once");
        assertEqual(ent.v.velocity[0], 100, "no acceleration");
        assertNear(ent.v.origin[0] - x, 5, 0.01, "moved by its velocity");

        // with SV_RunClientCommand, which moves the player instead
        state.prExtfuncs.SV_RunClientCommand = fCommand;
        queue.push(move({ sequence: 2, msec: 50 }));
        m.svRunClients();
        assertEqual(runs, 1, "SV_PlayerPhysics doesn't run");
      });
    } finally {
      state.restore();
    }
  });
});

Deno.test("a step offered to pmove takes NetQuake's path when the player is no longer eligible after PlayerPreThink", async () => {
  await onStartMap("ineligible", (client, _queue, m) => {
    const ent = client.edict;
    const z = ent.v.origin[2];
    try {
      // as if PreThink had made it noclip: NetQuake's noclip goes through
      // the floor where pmove would stand on it
      ent.v.movetype = m.MOVETYPE_NOCLIP;
      ent.v.velocity.set([0, 0, -400]);
      client.pmove.waterJumpTime = 0.5;
      hostTiming.hostFrametime = 0.05;
      assert(m.svPhysicsPmoveStep(client, ent, 2, 50), "the step ran");
      assertNear(ent.v.origin[2], z - 20, 1e-3, "noclip moved it 20 down");
      assertEqual(
        client.pmove.waterJumpTime,
        0,
        "no pmove water jump after it",
      );
      assertEqual(client.pmove.jumpHeld, 2, "the command's jump, held");
    } finally {
      ent.v.movetype = m.MOVETYPE_WALK;
      ent.v.velocity.set([0, 0, 0]);
    }
  });
});

/** A solid WALK edict with no client, in the player's box, at origin */
function makeBot(edAlloc: () => Edict, origin: Vec3Read) {
  const bot = edAlloc();
  bot.v.solid = SOLID_SLIDEBOX;
  bot.v.movetype = 3; // MOVETYPE_WALK
  bot.v.health = 100;
  bot.v.mins.set([-16, -16, -24]);
  bot.v.maxs.set([16, 16, 32]);
  bot.v.size.set([32, 32, 56]);
  bot.v.origin.set(origin);
  return bot;
}

Deno.test("#347 runs the input_* globals as the mod left them, for a time it bounds", async () => {
  const qc = await import("../../src/server/qc_overrides.ts");
  const { edFindGlobal } = await import("../../src/vm/edict.ts");
  const { qcvm } = await import("../../src/vm/progs.ts");
  await onStartMap("pmove-inputs", async (client) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const g = qc.svInputGlobals;
    const savedGlobals = { ...g };
    const f = qcvm.prGlobalsFloat;
    const saved = Float32Array.from(f);
    const offset = (name: string) => {
      const def = edFindGlobal(name);
      assertExists(def, name);
      return def.ofs;
    };
    try {
      // globals the start map's progs has, standing in for input_*
      g.timelength = offset("parm9");
      g.buttons = offset("parm10");
      g.movevalues = offset("v_right");
      qc.svInputStep(50, 2, 0, 0);
      qc.svWriteInputs(client);
      assertEqual(f[g.timelength], Math.fround(0.05), "input_timelength");
      assertEqual(f[g.buttons], 2, "input_buttons");

      const start = Float32Array.from(ent.v.origin);
      const after = (timelength: number, forward: number) => {
        ent.v.origin.set(start);
        ent.v.velocity.fill(0);
        f[g.timelength] = timelength;
        f[g.buttons] = 0;
        f.set([forward, 0, 0], g.movevalues);
        qc.svRunStandardPlayerPhysics(ent);
        return [...ent.v.origin, ...ent.v.velocity];
      };
      assertJson(after(0, 400), [...start, 0, 0, 0], "no time: no move");
      assertJson(after(-0.05, 400), [...start, 0, 0, 0], "a time < 0: no move");
      assertJson(after(NaN, 400), [...start, 0, 0, 0], "NaN: no move");
      const moved = after(0.05, 400);
      assert(moved[3] > 0, "the mod's movevalues: " + moved);
      assertJson(after(5, 400), after(1, 400), "bounded to 1 s");
    } finally {
      Object.assign(g, savedGlobals);
      f.set(saved);
      state.restore();
    }
  });
});

Deno.test("#347 writes back the ground entity and the water type", async () => {
  const {
    pfRunstandardplayerphysics,
    svRunStandardPlayerPhysics,
    svInputStep,
  } = await import("../../src/server/qc_overrides.ts");
  const { qcvm } = await import("../../src/vm/progs.ts");
  const { OFS_PARM0 } = await import("../../src/vm/opcodes.ts");
  const { edFindFieldOffset, prExtfields } = await import(
    "../../src/vm/edict.ts"
  );
  await onStartMap("pmove-ground", async (client, _queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const flagsField = prExtfields.pmove_flags;
    try {
      assert(
        qcvm.prBuiltins[347] === pfRunstandardplayerphysics,
        "the server's #347",
      );
      svInputStep(50, 0, 0, 0);
      ent.v.groundentity = prEdictToProg(prEdictNum(1));
      ent.v.watertype = -3; // CONTENTS_WATER
      qcvm.prGlobalsInt[OFS_PARM0] = prEdictToProg(ent);
      qcvm.prBuiltins[347]();
      assertEqual(ent.v.groundentity, 0, "standing on the world");
      assertEqual(ent.v.watertype, -1, "CONTENTS_EMPTY");
      assert((ent.v.flags & m.FL_ONGROUND) !== 0, "on the ground");

      // with .pmove_flags, the player's held jump is the field's
      prExtfields.pmove_flags = edFindFieldOffset("ltime"); // a stand-in
      const start = Float32Array.from(ent.v.origin);
      for (const [held, jumps] of [[1, false], [0, true]] as const) {
        ent.v.origin.set(start);
        ent.v.velocity.fill(0);
        ent.v.ltime = held;
        client.pmove.jumpHeld = 0;
        svInputStep(50, 2, 0, 0);
        svRunStandardPlayerPhysics(ent);
        assertEqual(ent.v.velocity[2] > 200, jumps, "held " + held);
        assertEqual(ent.v.ltime, 1, "held after it");
      }
    } finally {
      prExtfields.pmove_flags = flagsField;
      ent.v.ltime = 0;
      state.restore();
    }
  });
});

Deno.test("#347 moves a bot by Quakespasm-Spiked's mapping: its water jump in teleport_time, its held jump in .pmove_flags", async () => {
  const { svRunStandardPlayerPhysics, svInputStep } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { edAlloc, edFree, edFindFieldOffset, prExtfields } = await import(
    "../../src/vm/edict.ts"
  );
  const { svLinkEdict } = await import("../../src/sim/world.ts");
  await onStartMap("pmove-bot", async (client, _queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const flagsField = prExtfields.pmove_flags;
    // the player's spot, with the player out of it
    const bot = makeBot(edAlloc, ent.v.origin);
    const solid = ent.v.solid;
    try {
      ent.v.solid = 0;
      svLinkEdict(m.sv.world, ent, false);
      svLinkEdict(m.sv.world, bot, false);
      prExtfields.pmove_flags = edFindFieldOffset("ltime"); // a stand-in
      bot.v.ltime = 0;

      // a water jump, in the air: QSS keeps it in teleport_time
      bot.v.origin[2] += 30;
      bot.v.teleport_time = m.sv.time + 0.7;
      // QW's JumpButton counts a water jump down
      svInputStep(50, 2, 0, 0);
      svRunStandardPlayerPhysics(bot);
      assertNear(bot.v.teleport_time, m.sv.time + 0.65, 1e-3, "less 50 ms");
      assertEqual(bot.v.flags & m.FL_WATERJUMP, 0, "no FL_WATERJUMP");
      bot.v.teleport_time = 0;
      bot.v.ltime = 0;
      svRunStandardPlayerPhysics(bot);
      assertEqual(bot.v.teleport_time, 0, "none started");
      bot.v.ltime = 0;

      // the jump: held in .pmove_flags, and not repeated while held
      bot.v.origin.set(ent.v.origin);
      bot.v.velocity.fill(0);
      bot.v.flags |= m.FL_ONGROUND;
      svInputStep(50, 2, 0, 0);
      svRunStandardPlayerPhysics(bot);
      assert(bot.v.velocity[2] > 200, "jumped: " + bot.v.velocity[2]);
      assertEqual(bot.v.ltime, 1, "PMF_JUMP_HELD");
      assertEqual(client.pmove.jumpHeld, 0, "not the client's");
      bot.v.origin.set(ent.v.origin);
      bot.v.velocity.fill(0);
      svRunStandardPlayerPhysics(bot);
      assert(bot.v.velocity[2] <= 0, "held: no jump " + bot.v.velocity[2]);

      // a bot's health is not read: with none, it still jumps
      bot.v.health = 0;
      bot.v.ltime = 0;
      bot.v.origin.set(ent.v.origin);
      bot.v.velocity.fill(0);
      svRunStandardPlayerPhysics(bot);
      assert(bot.v.velocity[2] > 200, "no health: " + bot.v.velocity[2]);
    } finally {
      prExtfields.pmove_flags = flagsField;
      ent.v.solid = solid;
      edFree(bot);
      svLinkEdict(m.sv.world, ent, false);
      state.restore();
    }
  });
});

Deno.test("#347 flies a MOVETYPE_FLY edict by PM_FLY, with no gravity, and walks the next one", async () => {
  const { svRunStandardPlayerPhysics, svInputStep, svInput } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { svPmove, svPmoveFill } = await import(
    "../../src/server/pmove_driver.ts"
  );
  const { PM_MOVETYPE_WALK } = await import(
    "../../src/sim/pmove/pmove_state.ts"
  );
  await onStartMap("pmove-fly", async (client, _queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    try {
      svInputStep(50, 0, 0, 0);
      ent.v.origin[2] += 20;
      ent.v.flags &= ~m.FL_ONGROUND;
      const start = Float32Array.from(ent.v.origin);
      ent.v.movetype = m.MOVETYPE_FLY;
      ent.v.velocity.set([100, 0, 0]);
      svRunStandardPlayerPhysics(ent);
      // PM_FLY's friction, 4: 100 less 100 * 4 * 0.05, where NetQuake's fly
      // keeps 100 in the air
      assertJson(
        [ent.v.origin[0] - start[0], ent.v.origin[2] - start[2]],
        [4, 0],
        "flies 0.05 s at 80, level",
      );
      assertJson([...ent.v.velocity], [80, 0, 0], "no gravity");

      // its up move rises, and a held jump doesn't jump
      svInputStep(50, 2, 0, 0); // BUTTON_JUMP
      svInput.movevalues.set([0, 0, 200]);
      ent.v.origin.set(start);
      ent.v.velocity.fill(0);
      svRunStandardPlayerPhysics(ent);
      assert(
        ent.v.velocity[2] > 0 && ent.v.velocity[2] < 200,
        "rises, no jump: " + ent.v.velocity[2],
      );
      assert(ent.v.origin[2] > start[2], "rises: " + ent.v.origin[2]);
      svInputStep(50, 0, 0, 0);
      svInput.movevalues.fill(0);

      // the same move walks: it falls
      ent.v.movetype = m.MOVETYPE_WALK;
      ent.v.origin.set(start);
      ent.v.velocity.set([100, 0, 0]);
      svRunStandardPlayerPhysics(ent);
      assert(ent.v.velocity[2] < 0, "walks: falls " + ent.v.velocity[2]);

      // a pmove step after a fly walks
      ent.v.movetype = m.MOVETYPE_FLY;
      svRunStandardPlayerPhysics(ent);
      svPmoveFill(client, ent, 50, 0, 0);
      assertJson(
        [svPmove.movetype, svPmove.nqphysics],
        [PM_MOVETYPE_WALK, false],
        "the step's state",
      );
    } finally {
      ent.v.movetype = m.MOVETYPE_WALK;
      state.restore();
    }
  });
});

Deno.test("#347 moves no MOVETYPE_NONE edict, and runs no touches for one that is not solid", async () => {
  const { svRunStandardPlayerPhysics, svInputStep } = await import(
    "../../src/server/qc_overrides.ts"
  );
  const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
  const { svLinkEdict } = await import("../../src/sim/world.ts");
  await onStartMap("pmove-none", async (client, _queue, m) => {
    const ent = client.edict;
    const state = await overrideState(client);
    const bot = makeBot(edAlloc, ent.v.origin);
    const box = edAlloc();
    let touches = 0;
    try {
      await withProgsFunctions([() => touches++], ([fTouch]) => {
        svInputStep(50, 0, 0, 0);
        // in the air, where a walk would fall
        ent.v.movetype = m.MOVETYPE_NONE;
        ent.v.origin[2] += 20;
        ent.v.flags &= ~m.FL_ONGROUND;
        const z = ent.v.origin[2];
        svRunStandardPlayerPhysics(ent);
        assertEqual(ent.v.origin[2], z, "MOVETYPE_NONE doesn't move");

        // a bot falling onto a box, well above the player
        bot.v.origin[2] += 100;
        box.v.solid = SOLID_BBOX;
        box.v.touch = fTouch;
        box.v.origin.set(bot.v.origin);
        box.v.origin[2] -= 24.5;
        box.v.mins.set([-16, -16, -8]);
        box.v.maxs.set([16, 16, 0]);
        box.v.size.set([32, 32, 8]);
        svLinkEdict(m.sv.world, box, false);
        const start = Float32Array.from(bot.v.origin);
        for (const [solid, want] of [[0, 0], [SOLID_SLIDEBOX, 1]]) {
          bot.v.solid = solid;
          bot.v.origin.set(start);
          bot.v.velocity.set([0, 0, -100]);
          touches = 0;
          svRunStandardPlayerPhysics(bot);
          assertEqual(touches > 0 ? 1 : 0, want, "solid " + solid);
        }
      });
    } finally {
      ent.v.movetype = m.MOVETYPE_WALK;
      edFree(box);
      edFree(bot);
      state.restore();
    }
  });
});

Deno.test("a player whose box grows into a wall is put back, and one whose box stays is left to pmove", async () => {
  const { svTestEntityPosition } = await import("../../src/sim/world.ts");
  await onStartMap("boxstuck", (client, queue, m) => {
    const ent = client.edict;
    const spawn = Float32Array.from(ent.v.origin);
    const standard = [-16, -16, -24, 16, 16, 32];
    const setBox = (b: number[]) => {
      ent.v.mins.set(b.slice(0, 3));
      ent.v.maxs.set(b.slice(3, 6));
    };
    queue.push(move({ sequence: 1, msec: 50 }));
    m.svRunClients();
    // a place inside the wall, deep enough that pmove's nudge can't free it
    let found = false;
    for (let dx = 1; dx < 400 && !found; dx++) {
      for (const sign of [1, -1]) {
        ent.v.origin.set([spawn[0] + sign * dx, spawn[1], spawn[2]]);
        if (svTestEntityPosition(m.sv.world, ent) !== null) {
          for (let k = 0; k < 3; k++) ent.v.origin[0] += sign;
          found = svTestEntityPosition(m.sv.world, ent) !== null;
          break;
        }
      }
    }
    assert(found, "a wall to be stuck in");
    const stuck = Float32Array.from(ent.v.origin);
    ent.v.oldorigin.set(spawn);
    // the box is the same: nobody checks (pmove's own nudge is all there is)
    queue.push(move({ sequence: 2, msec: 50 }));
    m.svRunClients();
    const stayed = svTestEntityPosition(m.sv.world, ent) !== null;
    assert(stayed, "control: pmove alone leaves a deep player stuck");
    // the box changes: the NetQuake check puts it back at .oldorigin
    ent.v.origin.set(stuck);
    ent.v.oldorigin.set(spawn);
    setBox([-16, -16, -24, 16, 16, 12]);
    queue.push(move({ sequence: 3, msec: 50 }));
    m.svRunClients();
    assert(
      svTestEntityPosition(m.sv.world, ent) === null,
      "stuck after the box changed; same box stayed stuck: " + stayed,
    );
    setBox(standard);
  });
});
