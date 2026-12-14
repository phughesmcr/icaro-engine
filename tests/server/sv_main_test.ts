// sv_main.ts: datagrams, movevars, the server's per-client messages and the
// server context.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import {
  msgBeginReading,
  msgReadAngle16,
  msgReadByte,
  msgReadCoord,
  msgReadShort,
} from "../../src/net/msg.ts";
import { msgWriteByte } from "../../src/net/msg_io.ts";
import { SizeBuf, szAlloc, szClear } from "../../src/net/sizebuf.ts";
import * as common from "../../src/console/print.ts";
import {
  Edict,
  MAX_ENT_LEAFS,
  prEdictToProg,
  prSetStatements,
  prSetStringsData,
} from "../../src/vm/progs.ts";
import { OP_DONE } from "../../src/vm/opcodes.ts";
import { msgState } from "../../src/net/msg_state.ts";
import {
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_SIDE,
  CM_UP,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  DEFAULT_VIEWHEIGHT,
  PF_COMMAND,
  PF_DEAD,
  PF_MSEC,
  SND_LARGEENTITY,
  SU_ITEMS,
  SU_WEAPON,
  svc_clientdata,
  svc_particle,
  svc_playerinfo,
  svc_sound,
  svc_stufftext,
} from "../../src/games/shared/protocol.ts";
import { Client, sv, svs, svUser } from "../../src/server/state.ts";
import { rBound } from "../../src/render/bound.ts";
import { netState } from "../../src/net/globals.ts";
import { prAllocEdicts, prExtfields } from "../../src/vm/edict.ts";
import {
  sv_edgefriction,
  sv_gameplayfix_entityground,
  sv_maxvelocity,
} from "../../src/server/sv_phys.ts";
import { sv_altnoclip } from "../../src/server/player.ts";
import {
  sv_aim,
  svMainDeps,
  svProtocolF,
} from "../../src/server/server_init.ts";
import { svCheckMovevars, svWriteMovevars } from "../../src/server/signon.ts";
import { svDropClient } from "../../src/server/client_drop.ts";
import {
  svClearDatagram,
  svClientDatagramSize,
  svRateCanPacket,
  svRateCharge,
} from "../../src/server/datagram.ts";
import { svWriteClientdataToMessage } from "../../src/server/client_data.ts";
import {
  svWriteEntitiesToClient,
  svWritePlayersToClient,
} from "../../src/server/entity_send.ts";
import {
  svAddSkyRoomToPVS,
  svFatPVS,
  svParseSkyRoom,
} from "../../src/server/pvs.ts";
import {
  svCopyClientDatagram,
  svCopyServerDatagram,
  svStartParticle,
  svStartSound,
} from "../../src/server/messages.ts";
import { serverState } from "../support/server_state.ts";
import { localServerDeps } from "../../src/host/local_server.ts";
import { bspExternalDeps } from "../../src/sim/model/bsp_external.ts";
import { hostState } from "../../src/host/host_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import {
  DATAGRAM_MTU,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
} from "../../src/games/quake/constants.ts";
import { NetSocket } from "../../src/net/socket.ts";
import { CONTENTS_EMPTY } from "../../src/sim/model/bspfile.ts";
import { hostClearMemory, hostShutdown } from "../../src/host/startup.ts";
import { hostError, hostShutdownServer } from "../../src/host/abort.ts";
import { svRunClients } from "../../src/server/player.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import { progsDeps } from "../../src/vm/progs.ts";
import { playerDeps } from "../../src/server/player.ts";
import { edictDeps } from "../../src/vm/edict.ts";
import { localServerCommand } from "../../src/host/local_server.ts";
import { localClient } from "../../src/host/local_player.ts";
import { hostCmdDeps } from "../../src/host/commands/deps.ts";
// r_showbboxes' view of the server, as the page's compose passes it in
const { rSetDebugServer } = await import(
  "../../src/render/bound.ts"
);
const { svDebugServerView } = await import("../../src/server/server_init.ts");
await import("../support/server_calls.ts");
rSetDebugServer(svDebugServerView);
// read now: the tests below write it through serverState
const wiredBspExternalSv = bspExternalDeps.sv;

// QuakeSpasm and Quakespasm-Spiked's "1" ("ericw -- turn autoaim off by
// default. was 0.93"): pfAim finds no target, so shots go where the player
// looks
Deno.test("sv_aim defaults to 1, autoaim off", () => {
  assertEqual(sv_aim.string, "1", "sv_aim");
  assertEqual(sv_aim.value, 1, "sv_aim value");
});

Deno.test("SV_StartSound encodes the source edict index", () => {
  const oldProgsSV = serverState.sv;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldSound1 = sv.soundPrecache[1];
  const oldSound2 = sv.soundPrecache[2];
  const oldDatagramData = sv.datagram.data;
  const oldDatagramMaxsize = sv.datagram.maxsize;
  const oldDatagramCursize = sv.datagram.cursize;
  const oldDatagramAllowoverflow = sv.datagram.allowoverflow;
  const oldDatagramOverflowed = sv.datagram.overflowed;

  try {
    serverState.sv = sv;
    sv.numEdicts = 8;
    sv.maxEdicts = 600;
    sv.soundPrecache[1] = "test/entity.wav";
    sv.soundPrecache[2] = null;
    sv.datagram.data = new Uint8Array(sv.datagramBuf.length);
    sv.datagram.maxsize = sv.datagramBuf.length;
    sv.datagram.cursize = 0;
    sv.datagram.allowoverflow = true;
    sv.datagram.overflowed = false;

    const entity = new Edict(7, 105);
    svStartSound(entity, 3, "test/entity.wav", 255, 1);

    const data = sv.datagram.data;
    const packedChannel = data[2] | (data[3] << 8);
    assertEqual(sv.datagram.cursize, 17, "sound packet size"); // 5 + 3 int32 coords
    assertEqual(data[0], svc_sound, "service opcode");
    assertEqual(data[1], 0, "optional field mask");
    assertEqual(packedChannel >> 3, 7, "encoded entity index");
    assertEqual(packedChannel & 7, 3, "encoded sound channel");
    assertEqual(data[4], 1, "sound precache index");

    // Quakespasm-Spiked SV_StartSound2: a channel past 7 goes with a large
    // entity, and a volume over 255 is clamped to the default
    sv.datagram.cursize = 0;
    svStartSound(entity, 8, "test/entity.wav", 510, 1);
    assertEqual(data[1], SND_LARGEENTITY, "large entity");
    assertEqual(data[2] | (data[3] << 8), 7, "entity");
    assertEqual(data[4], 8, "channel");
    assertEqual(data[5], 1, "sound precache index after a channel");
  } finally {
    serverState.sv = oldProgsSV;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    sv.soundPrecache[1] = oldSound1;
    sv.soundPrecache[2] = oldSound2;
    sv.datagram.data = oldDatagramData;
    sv.datagram.maxsize = oldDatagramMaxsize;
    sv.datagram.cursize = oldDatagramCursize;
    sv.datagram.allowoverflow = oldDatagramAllowoverflow;
    sv.datagram.overflowed = oldDatagramOverflowed;
  }
});

function writeAndReadItems(ent) {
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  svUser.svPlayer = ent;
  svWriteClientdataToMessage(ent, msg);

  const view = new DataView(msg.data.buffer, msg.data.byteOffset, msg.cursize);
  assertEqual(msg.data[0], svc_clientdata, "clientdata opcode");
  assertEqual(view.getUint16(1, true), SU_ITEMS | SU_WEAPON, "clientdata bits");
  assertEqual(msg.cursize, 17, "clientdata packet size"); // SU_WEAPON is a short
  return view.getUint32(3, true);
}

Deno.test("SV_WriteClientdataToMessage packs an optional items2 field", () => {
  const oldOffset = prExtfields.items2;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldPlayer = svUser.svPlayer;
  const items2Offset = 105;
  const ent = new Edict(1, items2Offset + 1);

  ent.v.items = 0x00123456;
  ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;

  try {
    prExtfields.items2 = items2Offset;
    qcvm.prGlobalStruct = { serverflags: 5 };

    ent._fieldAccessor.setFloat(items2Offset, 3);
    assertEqual(writeAndReadItems(ent), 0x01923456, "items2 packed items");

    ent._fieldAccessor.setFloat(items2Offset, 0);
    assertEqual(writeAndReadItems(ent), 0x00123456, "zero items2 packed items");

    prExtfields.items2 = -1;
    assertEqual(
      writeAndReadItems(ent),
      0x50123456,
      "serverflags fallback items",
    );
  } finally {
    prExtfields.items2 = oldOffset;
    qcvm.prGlobalStruct = oldGlobalStruct;
    svUser.svPlayer = oldPlayer;
  }
});

Deno.test("SV_WriteClientdataToMessage with a dmg_inflictor that names no edict is a Host_Error", () => {
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.numEdicts;
  const oldMaxEdicts = sv.maxEdicts;
  const oldSV = serverState.sv;
  const oldHostError = progsDeps.hostError;
  const oldPlayer = svUser.svPlayer;
  const errors = [];
  try {
    sv.edicts = prAllocEdicts(2, 105);
    sv.numEdicts = 2;
    sv.maxEdicts = 2;
    serverState.sv = sv;
    progsDeps.hostError = (message) => {
      errors.push(message);
      throw new Error(message);
    };
    const ent = sv.edicts[1];
    svUser.svPlayer = ent;
    ent.v.dmg_take = 5;
    ent.v.dmg_inflictor = 1 << 20;
    const msg = new SizeBuf();
    szAlloc(msg, 64);
    try {
      svWriteClientdataToMessage(ent, msg);
    } catch (_) {
      // the hostError
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.numEdicts = oldNumEdicts;
    sv.maxEdicts = oldMaxEdicts;
    serverState.sv = oldSV;
    progsDeps.hostError = oldHostError;
    svUser.svPlayer = oldPlayer;
  }
  assertEqual(errors[0], "bad dmg_inflictor edict number 1048576", "error");
});

Deno.test("SV_DropClient logs the removal with Sys_Printf, as WinQuake's host.c does", () => {
  const oldHostClient = hostState.hostClient;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = netState.netActiveConnections;
  const oldLog = console.log;
  const logged = [];
  const printed = [];

  try {
    const client = new Client();
    client.active = true;
    client.name = "100%s";
    svs.clients = [client];
    svs.maxclients = 1;
    netState.netActiveConnections = 1;
    conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
    console.log = (line) => logged.push(line);

    svDropClient(client, true);
  } finally {
    console.log = oldLog;
    conSetPrintFunctions(null, null);
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    hostState.hostClient = oldHostClient;
    netState.netActiveConnections = oldConnections;
  }

  assertEqual(logged.join("|"), "Client 100%s removed", "system log");
  assertEqual(printed.length, 0, "nothing in the game console");
});

Deno.test("SV_DropClient keeps the leaver's colours, for the corpses it leaves", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = netState.netActiveConnections;
  const oldLog = console.log;
  try {
    const leaver = new Client();
    leaver.active = true;
    leaver.name = "leaver";
    leaver.colors = 0x4c;
    const stayer = new Client();
    stayer.active = true;
    stayer.name = "stayer";
    stayer.message.data = stayer.msgbuf;
    stayer.message.maxsize = stayer.msgbuf.length;
    svs.clients = [leaver, stayer];
    svs.maxclients = 2;
    netState.netActiveConnections = 2;
    console.log = () => {};

    svDropClient(leaver, true);

    assertEqual(leaver.colors, 0x4c, "the server's colours");
    // svc_updatename + slot + "", svc_updatefrags + slot + short: no
    // svc_updatecolors, which would turn the corpses grey
    assertEqual(
      Array.from(stayer.message.data.subarray(0, stayer.message.cursize))
        .join(),
      [13, 0, 0, 14, 0, 0, 0].join(),
      "what the others are told",
    );
  } finally {
    console.log = oldLog;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    netState.netActiveConnections = oldConnections;
  }
});

// Reads the svc_playerinfo svWritePlayersToClient wrote at the start of msg,
// as the client does, up to the end of its usercmd
function readPlayerinfo(msg) {
  const oldNetMessage = msgState.netMessage;
  msgState.netMessage = msg;
  msgBeginReading();
  try {
    const info = { svc: msgReadByte(), slot: msgReadByte() };
    info.flags = msgReadShort();
    info.origin = [msgReadCoord(), msgReadCoord(), msgReadCoord()];
    info.frame = msgReadShort();
    info.msec = (info.flags & PF_MSEC) !== 0 ? msgReadByte() : null;
    if ((info.flags & PF_COMMAND) !== 0) {
      const bits = msgReadByte();
      const angles = [0, 0, 0];
      if ((bits & CM_ANGLE1) !== 0) angles[0] = msgReadAngle16();
      if ((bits & CM_ANGLE2) !== 0) angles[1] = msgReadAngle16();
      if ((bits & CM_ANGLE3) !== 0) angles[2] = msgReadAngle16();
      info.cmd = { angles, forwardmove: 0, sidemove: 0, upmove: 0, buttons: 0 };
      if ((bits & CM_FORWARD) !== 0) info.cmd.forwardmove = msgReadShort();
      if ((bits & CM_SIDE) !== 0) info.cmd.sidemove = msgReadShort();
      if ((bits & CM_UP) !== 0) info.cmd.upmove = msgReadShort();
      if ((bits & CM_BUTTONS) !== 0) info.cmd.buttons = msgReadByte();
    }
    assertEqual(msgState.msgBadRead, false, "the message ends cleanly");
    return info;
  } finally {
    msgState.netMessage = oldNetMessage;
  }
}

Deno.test("SV_WritePlayersToClient keeps sending the body of a client that left or has not spawned, as a dead player", () => {
  withSavedServer(() =>
    withStrings(() => {
      const edicts = prAllocEdicts(5, 105);
      sv.modelPrecache = ["", "progs/player.mdl"];
      sv.time = 1;
      svs.maxclients = 2;
      const clientOf = (i, active, spawned) => ({
        active,
        spawned,
        edict: edicts[i],
        localtime: 0,
        moveAge: 0,
        // stale: the last move the client made before it left
        lastcmd: {
          forwardmove: 400,
          sidemove: 0,
          upmove: 0,
          angles: [9, 8, 7],
        },
      });
      const body = edicts[2];
      body.v.modelindex = 1;
      body.v.model = 0; // a non-empty name (withStrings)
      body.v.health = 100; // id's ClientDisconnect leaves it alive
      body.v.button2 = 1;
      body.v.origin[0] = 100;
      body.v.origin[1] = -50;
      body.v.origin[2] = 24.5;
      body.v.angles[0] = 30;
      body.v.angles[1] = 90;
      body.v.angles[2] = 10;
      body.numLeafs = 1;
      body.leafnums[0] = 0;

      const write = () => {
        const msg = makeMsg(1024);
        // the viewer is a third edict, so only the slots are written
        svWritePlayersToClient(
          svs.clients[0],
          edicts[3],
          new Uint8Array([1]),
          msg,
        );
        return msg;
      };

      // left (neither), and joined but not yet spawned (active only)
      for (const [active, spawned] of [[false, false], [true, false]]) {
        const label = "active " + active + ", spawned " + spawned + ": ";
        svs.clients = [clientOf(1, false, false), clientOf(2, active, spawned)];

        const msg = write();
        const info = readPlayerinfo(msg);
        assertEqual(info.svc, svc_playerinfo, label + "a player is sent");
        assertEqual(info.slot, 1, label + "the slot of the body");
        assert((info.flags & PF_DEAD) !== 0, label + "dead: not moved");
        assertEqual(
          info.origin.join(),
          "100,-50,24.5",
          label + "at the edict's origin",
        );
        assertEqual(info.msec, 0, label + "not aged to the tick");
        assertEqual(info.cmd.forwardmove, 0, label + "not the last move");
        assertEqual(info.cmd.buttons, 0, label + "no held jump");
        // the corpse's yaw, not the leaver's last view angles
        assertEqual(info.cmd.angles[0], 0, label + "pitch 0");
        assertEqual(Math.round(info.cmd.angles[1]), 90, label + "yaw");
        assertEqual(info.cmd.angles[2], 0, label + "roll 0");

        body.free = true; // the progs removed it
        assertEqual(write().cursize, 0, label + "a freed edict");
        body.free = false;

        body.v.modelindex = 0; // nothing to draw: not sent
        assertEqual(write().cursize, 0, label + "a slot without a model");
        body.v.modelindex = 1;
      }
    })
  );
});

// PROTO-1: svCopyServerDatagram copies sv.datagram into a client's datagram
// whole when it fits, as id does (sv_main.c:738-739), and otherwise copies
// whole sound and particle messages from its start while they fit, where id
// copies nothing. QuakeC MSG_BROADCAST bytes between them are never split.
const SOUND_SIZE = 17;

// svc_sound, mask, ent/channel, sound, 3 int32 coords
const PARTICLE_SIZE = 18;

// svc_particle, 3 int32 coords, dir, count, color

const _org = new Float32Array(3);

const _dir = new Float32Array(3);

// Runs body with sv.datagram, the sound precache and the edict count set up
// for svStartSound and svStartParticle, then restores them.
function withServer(body) {
  const printed = [];
  common.conSetPrintFunctions((fmt) => printed.push(fmt), () => {});

  const saved = {
    progs_sv: serverState.sv,
    numEdicts: sv.numEdicts,
    maxEdicts: sv.maxEdicts,
    sound1: sv.soundPrecache[1],
    sound2: sv.soundPrecache[2],
    data: sv.datagram.data,
    maxsize: sv.datagram.maxsize,
    cursize: sv.datagram.cursize,
    allowoverflow: sv.datagram.allowoverflow,
    overflowed: sv.datagram.overflowed,
  };

  try {
    serverState.sv = sv;
    sv.numEdicts = 8;
    sv.maxEdicts = 600;
    sv.soundPrecache[1] = "test/a.wav";
    sv.soundPrecache[2] = null;
    sv.datagram.data = new Uint8Array(MAX_DATAGRAM);
    sv.datagram.maxsize = MAX_DATAGRAM;
    sv.datagram.allowoverflow = true;
    svClearDatagram();

    body(new Edict(7, 105), printed);
  } finally {
    svClearDatagram();
    serverState.sv = saved.progs_sv;
    sv.numEdicts = saved.numEdicts;
    sv.maxEdicts = saved.maxEdicts;
    sv.soundPrecache[1] = saved.sound1;
    sv.soundPrecache[2] = saved.sound2;
    sv.datagram.data = saved.data;
    sv.datagram.maxsize = saved.maxsize;
    sv.datagram.cursize = saved.cursize;
    sv.datagram.allowoverflow = saved.allowoverflow;
    sv.datagram.overflowed = saved.overflowed;
    common.conSetPrintFunctions(null, null);
  }
}

function sound(entity) {
  svStartSound(entity, 1, "test/a.wav", 255, 1);
}

function particle() {
  svStartParticle(_org, _dir, 73, 20);
}

// a QuakeC MSG_BROADCAST message, written a byte at a time
function qcBytes(n) {
  for (let i = 0; i < n; i++) {
    msgWriteByte(sv.datagram, 200 + i);
  }
}

// a client datagram with `room` bytes free after `used` bytes of its own
function clientMsg(used, room) {
  const msg = new SizeBuf();
  szAlloc(msg, used + room);
  msg.maxsize = used + room; // szAlloc rounds small sizes up to 256
  msg.allowoverflow = false; // as _scdMsg: a bad length check is a hostError
  msg.cursize = used;
  return msg;
}

function assertPrefix(msg, used, length, label) {
  assertEqual(msg.cursize, used + length, label + ": bytes copied");
  for (let i = 0; i < length; i++) {
    assertEqual(msg.data[used + i], sv.datagram.data[i], label + ": byte " + i);
  }
}

Deno.test("a server datagram that fits is copied whole, as in id", () => {
  withServer((entity) => {
    particle();
    qcBytes(5);
    sound(entity);
    qcBytes(3); // trailing QuakeC bytes, after the last mark
    const size = sv.datagram.cursize;
    assertEqual(size, PARTICLE_SIZE + 5 + SOUND_SIZE + 3, "datagram size");

    const msg = clientMsg(40, size + 1);
    svCopyServerDatagram(msg);
    assertPrefix(msg, 40, size, "whole");
  });
});

Deno.test("a client's private datagram is copied before the server's when it fits, and always emptied", () => {
  const priv = (bytes, overflowed = false) => ({
    data: Uint8Array.from(bytes),
    maxsize: 16,
    cursize: bytes.length,
    allowoverflow: true,
    overflowed,
  });
  const out = (size) => ({
    data: new Uint8Array(size),
    maxsize: size,
    cursize: 0,
    allowoverflow: false,
    overflowed: false,
  });

  let p = priv([1, 2, 3]);
  let m = out(8);
  svCopyClientDatagram(p, m);
  assertEqual(Array.from(m.data.subarray(0, m.cursize)).join(), "1,2,3");
  assertEqual(p.cursize, 0, "emptied");

  p = priv([1, 2, 3]);
  m = out(3); // id's strict <: exactly full does not fit
  svCopyClientDatagram(p, m);
  assertEqual(m.cursize, 0, "too big for the packet: dropped");
  assertEqual(p.cursize, 0, "and emptied");

  p = priv([1, 2], true);
  m = out(8);
  svCopyClientDatagram(p, m);
  assertEqual(m.cursize, 0, "an overflowed buffer is dropped");
  assertEqual(p.overflowed, false, "and forgiven");
});

Deno.test("a server datagram that does not fit keeps its first whole messages", () => {
  withServer((entity) => {
    particle();
    sound(entity);
    particle();
    sound(entity);
    assertEqual(sv.datagram.data[0], svc_particle, "first message");
    assertEqual(sv.datagram.data[PARTICLE_SIZE], svc_sound, "second message");

    // room for the first two and part of the third
    const two = PARTICLE_SIZE + SOUND_SIZE;
    const msg = clientMsg(100, two + 10);
    svCopyServerDatagram(msg);
    assertPrefix(msg, 100, two, "first two");

    // id's strict <: a message that would fill the datagram exactly is left out
    const exact = clientMsg(100, two);
    svCopyServerDatagram(exact);
    assertPrefix(exact, 100, PARTICLE_SIZE, "strict <");

    const one = clientMsg(100, two + 1);
    svCopyServerDatagram(one);
    assertPrefix(one, 100, two, "one byte more");

    // the whole-copy check is strict too
    const whole = sv.datagram.cursize;
    const full = clientMsg(0, whole);
    svCopyServerDatagram(full);
    assertPrefix(full, 0, whole - SOUND_SIZE, "whole size: partial");

    const none = clientMsg(0, PARTICLE_SIZE);
    svCopyServerDatagram(none);
    assertEqual(none.cursize, 0, "not even the first message fits");
  });
});

Deno.test("QuakeC broadcast bytes between messages are copied whole or not at all", () => {
  withServer((entity) => {
    sound(entity);
    qcBytes(10);
    sound(entity);

    // the first sound and half the QuakeC bytes fit: only the sound
    const msg = clientMsg(0, SOUND_SIZE + 6);
    svCopyServerDatagram(msg);
    assertPrefix(msg, 0, SOUND_SIZE, "QuakeC chunk left out");

    const more = clientMsg(0, SOUND_SIZE + 11);
    svCopyServerDatagram(more);
    assertPrefix(more, 0, SOUND_SIZE + 10, "QuakeC chunk copied whole");
  });
});

Deno.test("a full frame still sends a network client its first particles", () => {
  withServer(() => {
    // svStartParticle stops at MAX_DATAGRAM - 18
    for (let i = 0; i <= MAX_DATAGRAM / PARTICLE_SIZE; i++) {
      particle();
    }
    const count = Math.floor(sv.datagram.cursize / PARTICLE_SIZE);
    assertEqual(sv.datagram.cursize, count * PARTICLE_SIZE, "whole particles");
    if (sv.datagram.cursize <= MAX_DATAGRAM - 2 * PARTICLE_SIZE) {
      throw new Error("sv.datagram not full: " + sv.datagram.cursize);
    }

    // a 1400-byte client datagram with the entity writers' 54 bytes left
    const msg = clientMsg(1346, 54);
    svCopyServerDatagram(msg);
    assertPrefix(msg, 1346, 2 * PARTICLE_SIZE, "two particles");
  });
});

Deno.test("stale marks fall back to id's all-or-nothing copy", () => {
  withServer((entity, printed) => {
    // svClearDatagram forgets the last frame's marks
    sound(entity);
    sound(entity);
    svClearDatagram();
    qcBytes(3 * SOUND_SIZE);
    const cleared = clientMsg(0, SOUND_SIZE + 5);
    svCopyServerDatagram(cleared);
    assertEqual(cleared.cursize, 0, "no marks after SV_ClearDatagram");

    // an overflow clears sv.datagram mid-frame: its marks no longer apply
    svClearDatagram();
    sv.datagram.maxsize = 3 * SOUND_SIZE;
    sound(entity);
    sound(entity);
    qcBytes(SOUND_SIZE + 10); // overflows and clears, then the rest
    assertEqual(sv.datagram.overflowed, true, "overflowed");
    assertEqual(
      printed.some((s) => s.includes("SZ_GetSpace: overflow")),
      true,
      "overflow printed",
    );
    sound(entity);
    const overflowed = clientMsg(0, sv.datagram.cursize - 1);
    svCopyServerDatagram(overflowed);
    assertEqual(overflowed.cursize, 0, "nothing copied after an overflow");

    // cursize reset without svClearDatagram (as svSpawnServer and other
    // tests do): marks past cursize are ignored
    sv.datagram.maxsize = MAX_DATAGRAM;
    sv.datagram.overflowed = false;
    svClearDatagram();
    sound(entity);
    sound(entity);
    sound(entity);
    sv.datagram.cursize = 0;
    qcBytes(2 * SOUND_SIZE);
    const reset = clientMsg(0, SOUND_SIZE + 5);
    svCopyServerDatagram(reset);
    assertEqual(reset.cursize, 0, "marks past cursize ignored");

    // the next mark after such a reset starts a fresh table
    svClearDatagram();
    sound(entity);
    sound(entity);
    sv.datagram.cursize = 0;
    sound(entity);
    qcBytes(2 * SOUND_SIZE);
    const fresh = clientMsg(0, SOUND_SIZE + 5);
    svCopyServerDatagram(fresh);
    assertPrefix(fresh, 0, SOUND_SIZE, "fresh marks");
  });
});

// SV_ClientDatagramSize: FitzQuake/QuakeSpasm give the local client
// MAX_DATAGRAM and network clients DATAGRAM_MTU; here a network client gets
// its driver's datagram limit (sock.maxdatagram), clamped.
// after sv_main.ts: TDZ

Deno.test("the loopback client gets MAX_DATAGRAM, more than id's 1024", () => {
  const sock = new NetSocket();
  sock.address = "LOCAL"; // loopback.ts's server-side socket
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM, "local limit");
  if (!(MAX_DATAGRAM > MAX_DATAGRAM_ID)) {
    throw new Error("MAX_DATAGRAM must exceed id's 1024");
  }
  // a sock.maxdatagram on the loopback socket doesn't shrink it
  sock.maxdatagram = 1150;
  assertEqual(
    svClientDatagramSize(sock),
    MAX_DATAGRAM,
    "local limit ignores maxdatagram",
  );
});

Deno.test("a WebTransport client gets its datagram limit, capped at DATAGRAM_MTU", () => {
  const sock = new NetSocket();
  sock.address = "10.0.0.1:40001";

  // a typical maxDatagramSize less the 9-byte transport header
  sock.maxdatagram = 1150;
  assertEqual(svClientDatagramSize(sock), 1150, "path limit");

  sock.maxdatagram = 1404; // localhost after path MTU discovery
  assertEqual(
    svClientDatagramSize(sock),
    DATAGRAM_MTU,
    "capped at DATAGRAM_MTU",
  );

  sock.maxdatagram = 65527;
  assertEqual(
    svClientDatagramSize(sock),
    DATAGRAM_MTU,
    "a huge value is capped",
  );

  sock.maxdatagram = 1150.7;
  assertEqual(svClientDatagramSize(sock), 1150, "whole bytes");

  // below id's 1024 the floor keeps room for the fixed prefix; the driver
  // sends the rare larger message on its reliable fallback
  sock.maxdatagram = 300;
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM_ID, "floor");
});

Deno.test("an unknown datagram limit falls back to id's MAX_DATAGRAM", () => {
  const sock = new NetSocket();
  sock.address = "10.0.0.1:40001";
  assertEqual(sock.maxdatagram, 0, "a new qsocket_t has no limit");
  assertEqual(svClientDatagramSize(sock), MAX_DATAGRAM_ID, "zero");

  for (const v of [-1, NaN, Infinity, undefined, null, "1200"]) {
    sock.maxdatagram = v;
    assertEqual(
      svClientDatagramSize(sock),
      MAX_DATAGRAM_ID,
      "maxdatagram " + String(v),
    );
  }

  // a driver that never sets the field (as the fakes in sv_signon_test.ts)
  assertEqual(
    svClientDatagramSize({ driver: 0, disconnected: false }),
    MAX_DATAGRAM_ID,
    "no field",
  );
});

// _movevars carries edgefriction, sv_maxvelocity and sv_altnoclip as args 11
// to 13, and svCheckMovevars re-sends it when any of them changes.
function stufftextOf(msg) {
  assert(
    msg.cursize > 0 && msg.data[0] === svc_stufftext,
    "expected a stufftext",
  );
  return new TextDecoder().decode(msg.data.subarray(1, msg.cursize - 1));
}

const MOVEVARS_ARGS = [
  [sv_edgefriction, 11, 3],
  [sv_maxvelocity, 12, 1500],
  [sv_altnoclip, 13, 1],
];

Deno.test("SV_WriteMovevars sends edgefriction, sv_maxvelocity and sv_altnoclip as args 11 to 13", () => {
  const old = MOVEVARS_ARGS.map(([cvar]) => cvar.value);
  try {
    for (const [cvar, , value] of MOVEVARS_ARGS) cvar.value = value;
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    const args = stufftextOf(msg).trim().split(" ");
    assert(
      args[0] === "_movevars" && args.length === 14,
      `got ${args.join(" ")}`,
    );
    for (const [cvar, index, value] of MOVEVARS_ARGS) {
      assertEqual(args[index], String(value), cvar.name);
    }
  } finally {
    MOVEVARS_ARGS.forEach(([cvar], i) => cvar.value = old[i]);
  }
});

Deno.test("SV_CheckMovevars re-sends when a sv_gameplayfix_* movement option changes", () => {
  const msg = sv.reliableDatagram;
  const oldData = msg.data, oldMax = msg.maxsize;
  const old = sv_gameplayfix_entityground.value;
  try {
    msg.data = new Uint8Array(1024);
    msg.maxsize = 1024;
    svCheckMovevars();
    szClear(msg);

    sv_gameplayfix_entityground.value = 1;
    svCheckMovevars();
    const args = stufftextOf(msg).trim().split(" ");
    assertEqual(args.length, 16, "the mask and pm_bunnyspeedcap are 14 and 15");
    assertEqual(args[14], "2", "NQFIX_ENTITY_GROUND");
    szClear(msg);

    sv_gameplayfix_entityground.value = 0;
    svCheckMovevars();
    assertEqual(
      stufftextOf(msg).trim().split(" ").length,
      14,
      "off again: the original 13 arguments",
    );
  } finally {
    sv_gameplayfix_entityground.value = old;
    svCheckMovevars();
    szClear(msg);
    msg.data = oldData;
    msg.maxsize = oldMax;
  }
});

Deno.test("SV_CheckMovevars re-sends on an edgefriction, sv_maxvelocity or sv_altnoclip change", () => {
  const msg = sv.reliableDatagram;
  const oldData = msg.data, oldMax = msg.maxsize;
  const old = MOVEVARS_ARGS.map(([cvar]) => cvar.value);
  try {
    msg.data = new Uint8Array(1024);
    msg.maxsize = 1024;
    svCheckMovevars(); // sync the snapshot
    szClear(msg);
    svCheckMovevars();
    assert(msg.cursize === 0, "nothing changed, nothing to send");

    for (const [cvar, index] of MOVEVARS_ARGS) {
      cvar.value = cvar.value !== 0 ? 0 : 1;
      svCheckMovevars();
      const args = stufftextOf(msg).trim().split(" ");
      assertEqual(args[0], "_movevars", cvar.name + " sent");
      assertEqual(args[index], String(cvar.value), cvar.name);
      szClear(msg);
    }
  } finally {
    MOVEVARS_ARGS.forEach(([cvar], i) => cvar.value = old[i]);
    svCheckMovevars(); // leave the snapshot matching the cvars
    szClear(msg);
    msg.data = oldData;
    msg.maxsize = oldMax;
  }
});

function makeMsg(size) {
  const msg = new SizeBuf();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

// Save and restore every sv field a test may change (hostShutdownServer
// replaces them all).
function withSavedServer(fn) {
  const saved = Object.assign({}, sv);
  const oldProgsSV = serverState.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    return fn();
  } finally {
    Object.assign(sv, saved);
    serverState.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
  }
}

Deno.test("SV_WriteEntitiesToClient sends an entity in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(8, 105);
    serverState.sv = { maxEdicts: 8, numEdicts: 8, edicts };
    sv.numEdicts = 8;
    sv.modelPrecache = ["", "maps/x.bsp", "progs/a.mdl"];
    svs.maxclients = 1;

    const client = new Client();
    const pvs = new Uint8Array([1]); // only leaf 0 visible
    for (const e of [2, 3]) {
      edicts[e].v.modelindex = 2;
      edicts[e].v.model = 0;
    }

    return withStrings(() => {
      for (const [e, count] of [[2, MAX_ENT_LEAFS], [3, MAX_ENT_LEAFS - 1]]) {
        edicts[e].numLeafs = count;
        for (let i = 0; i < count; i++) {
          edicts[e].leafnums[i] = 8 + i; // none of them visible
        }
      }

      svWriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
      const pack = client.frames[0].entities;
      assert(
        pack.numEntities === 1,
        `expected 1 entity, got ${pack.numEntities}`,
      );
      assert(
        pack.state(0).number === 2,
        `sent entity ${pack.state(0).number}, expected the 16-leaf one`,
      );
    });
  });
});

// prGetString reads prStringsData: give offset 0 a one-letter string, so
// v.model = 0 is a non-empty model name
function withStrings(fn) {
  const oldData = qcvm.prStringsData;
  try {
    prSetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    prSetStringsData(oldData);
  }
}

Deno.test("SV_WritePlayersToClient sends a player in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(4, 105);
    sv.modelPrecache = ["", "progs/player.mdl"];
    sv.time = 1;
    svs.maxclients = 2;
    svs.clients = [];
    for (let i = 0; i < 2; i++) {
      edicts[i + 1].v.modelindex = 1;
      svs.clients.push({
        active: true,
        spawned: true,
        edict: edicts[i + 1],
        localtime: 0,
        lastcmd: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
      });
    }

    const pvs = new Uint8Array([1]); // only leaf 0 visible
    const other = edicts[2];

    for (
      const [count, expectSent] of [[MAX_ENT_LEAFS, true], [
        MAX_ENT_LEAFS - 1,
        false,
      ]]
    ) {
      other.numLeafs = count;
      for (let i = 0; i < count; i++) {
        other.leafnums[i] = 8 + i;
      }

      // the viewer is skipped by the PVS test, so only `other` can be sent
      const msg = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, msg);
      const before = msg.cursize;

      svs.clients[1].active = false;
      const alone = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, alone);
      svs.clients[1].active = true;

      assert(
        (before > alone.cursize) === expectSent,
        `${count} leafs: sent ${before} bytes, ${alone.cursize} without the other player`,
      );
    }
  });
});

Deno.test("nodrawtoclient and its kin keep an entity or player from a client", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(10, 125);
    serverState.sv = { maxEdicts: 10, numEdicts: 10, edicts };
    sv.numEdicts = 10;
    sv.modelPrecache = ["", "progs/player.mdl", "progs/a.mdl"];
    svs.maxclients = 2;
    const clientOf = (i) => ({
      active: true,
      spawned: true,
      edict: edicts[i],
      localtime: 0,
      lastcmd: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
    });
    svs.clients = [clientOf(1), clientOf(2)];
    const viewer = prEdictToProg(edicts[1]);
    const other = prEdictToProg(edicts[2]);

    const fields = [
      "nodrawtoclient",
      "drawonlytoclient",
      "viewmodelforclient",
      "exteriormodeltoclient",
    ];
    const saved = { ...prExtfields };
    fields.forEach((name, i) => prExtfields[name] = 105 + i);
    prExtfields.customizeentityforclient = -1;

    // entity number: field set on it, its value, and whether the viewer gets it
    const cases = [
      [3, "nodrawtoclient", viewer, false],
      [4, "nodrawtoclient", other, true],
      [5, "drawonlytoclient", viewer, true],
      [6, "drawonlytoclient", other, false],
      [7, "viewmodelforclient", other, false],
      [8, "exteriormodeltoclient", viewer, false],
      [9, "exteriormodeltoclient", other, true],
    ];
    try {
      for (const [e, name, value] of cases) {
        edicts[e].v.modelindex = 2;
        edicts[e]._fieldAccessor.setInt32(prExtfields[name], value);
      }
      for (let e = 1; e < 10; e++) {
        edicts[e].numLeafs = 1;
        edicts[e].leafnums[0] = 0;
      }
      const pvs = new Uint8Array([1]);

      withStrings(() => {
        const client = new Client();
        svWriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
        const pack = client.frames[0].entities;
        const sent = [];
        for (let i = 0; i < pack.numEntities; i++) {
          sent.push(pack.state(i).number);
        }
        assert(
          sent.join() === cases.filter((c) => c[3]).map((c) => c[0]).join(),
          "sent " + sent.join(),
        );
      });

      const both = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, both);
      edicts[2]._fieldAccessor.setInt32(prExtfields.nodrawtoclient, viewer);
      const hidden = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, hidden);
      assert(hidden.cursize < both.cursize, "the other player is hidden");

      edicts[1]._fieldAccessor.setInt32(prExtfields.nodrawtoclient, viewer);
      const own = makeMsg(1024);
      svWritePlayersToClient(svs.clients[0], edicts[1], pvs, own);
      assert(own.cursize === hidden.cursize, "a player still gets themself");
    } finally {
      Object.assign(prExtfields, saved);
    }
  });
});

Deno.test("customizeentityforclient hides an entity by returning 0, with self and other put back", () => {
  withSavedServer(() => {
    const edicts = prAllocEdicts(3, 109);
    serverState.sv = { maxEdicts: 3, numEdicts: 3, edicts };
    sv.numEdicts = 3;
    svs.maxclients = 1;
    const savedField = prExtfields.customizeentityforclient;
    const saved = {
      prFunctions: qcvm.prFunctions,
      prGlobalStruct: qcvm.prGlobalStruct,
      prGlobalsFloat: qcvm.prGlobalsFloat,
      prGlobalsInt: qcvm.prGlobalsInt,
      prStatements: qcvm.prStatements,
    };
    const buffer = new ArrayBuffer(64 * 4);
    const result = 40; // the global the function returns
    try {
      qcvm.prGlobalsFloat = new Float32Array(buffer);
      qcvm.prGlobalsInt = new Int32Array(buffer);
      qcvm.prGlobalStruct = { self: 7, other: 8 };
      qcvm.prFunctions = [null, {
        firstStatement: 0,
        parmStart: 0,
        locals: 0,
        profile: 0,
        sName: 0,
        sFile: 0,
        numparms: 0,
        parmSize: [],
      }];
      prSetStatements([{ op: OP_DONE, a: result, b: 0, c: 0 }]);
      prExtfields.customizeentityforclient = 105;
      edicts[2].v.modelindex = 1;
      edicts[2].numLeafs = 1;
      edicts[2].leafnums[0] = 0;
      edicts[2]._fieldAccessor.setInt32(105, 1);

      withStrings(() => {
        for (const shown of [0, 1]) {
          qcvm.prGlobalsFloat[result] = shown;
          const client = new Client();
          svWriteEntitiesToClient(
            client,
            edicts[1],
            new Uint8Array([1]),
            makeMsg(1024),
          );
          const count = client.frames[0].entities.numEntities;
          assert(count === shown, `returned ${shown}, sent ${count}`);
        }
      });
      assert(qcvm.prGlobalStruct.self === 7, "self put back");
      assert(qcvm.prGlobalStruct.other === 8, "other put back");
    } finally {
      prExtfields.customizeentityforclient = savedField;
      const { prStatements, ...rest } = saved;
      Object.assign(qcvm, rest);
      prSetStatements(prStatements ?? []);
    }
  });
});

Deno.test("SV_FatPVS is sized from the world model, not a fixed MAX_MAP_LEAFS", () => {
  withSavedServer(() => {
    const leaf = {
      contents: CONTENTS_EMPTY,
      compressedVis: null,
      compressedVisOffset: 0,
    };
    for (const numleafs of [8192, 20000]) {
      sv.worldmodel = { numleafs, leafs: [{}], nodes: [leaf] };
      const pvs = svFatPVS(new Float32Array(3));
      const fatbytes = (numleafs + 31) >> 3;
      // The bits come from modLeafPVS, whose buffer known.ts still
      // sizes from MAX_MAP_LEAFS, so only check fatpvs' own size here.
      assert(
        pvs.length >= fatbytes,
        `${numleafs} leafs: fatpvs has ${pvs.length} bytes, needs ${fatbytes}`,
      );
      assert(
        pvs[0] === 0xff,
        `${numleafs} leafs: no-vis leaf should see everything`,
      );
    }
  });
});

// The calls that go up the server's import graph sit in records the wiring
// fills (src/wire/server.ts); a call left at its default raises "not
// registered" the first time the server needs it (a client dropping, a map
// change). sv and svs sit in their readers' records.
Deno.test("the wiring gives every call up and sv and svs their owner's", () => {
  const slots: [string, unknown, unknown][] = [
    ["progsDeps.sv", progsDeps.sv, sv],
    ["progsDeps.svs", progsDeps.svs, svs],
    ["localServerDeps.sv", localServerDeps.sv, sv],
    ["localServerDeps.svs", localServerDeps.svs, svs],
    ["bspExternalDeps.sv", wiredBspExternalSv, sv],
    ["progsDeps.hostError", progsDeps.hostError, hostError],
    ["svMainDeps.hostClearMemory", svMainDeps.hostClearMemory, hostClearMemory],
    ["hostCmdDeps.hostShutdown", hostCmdDeps.hostShutdown, hostShutdown],
    [
      "hostCmdDeps.hostShutdownServer",
      hostCmdDeps.hostShutdownServer,
      hostShutdownServer,
    ],
    ["playerDeps.svDropClient", playerDeps.svDropClient, svDropClient],
    ["playerDeps.localClient", playerDeps.localClient, localClient],
    [
      "edictDeps.localServerCommand",
      edictDeps.localServerCommand,
      localServerCommand,
    ],
  ];
  for (const [name, value, owner] of slots) {
    if (value !== owner) throw new Error(`${name} is not its owner's`);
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

Deno.test("sv_main gives the renderer's debug view the server's player", () => {
  const prev = svUser.svPlayer;
  const fakePlayer = {
    free: false,
    v: { origin: [0, 0, 0], view_ofs: [0, 0, 22] },
  };
  try {
    svUser.svPlayer = fakePlayer;
    assertEqual(
      rBound.rDebugserver.player(),
      fakePlayer,
      "the DebugServerView returns the active sv_player",
    );
  } finally {
    svUser.svPlayer = prev;
  }
});

/** Snapshots of `size` bytes a client takes from a 20 Hz server */
function paced(rate, size, seconds) {
  const client = new Client();
  client.netconnection = { driver: 1 };
  client.rate = rate;
  let bytes = 0;
  let last = 100;
  let longest = 0;
  for (let tick = 0; tick < seconds * 20; tick++) {
    const now = 100 + tick / 20;
    if (svRateCanPacket(client, now) === false) continue;
    svRateCharge(client, size, now);
    bytes += size + 10; // the transport's header is charged too
    longest = Math.max(longest, now - last);
    last = now;
  }
  return { rate: bytes / seconds, longest };
}

Deno.test("a client's rate holds its bytes down without long gaps (QW Netchan_CanPacket)", () => {
  const low = paced(2000, 190, 100);
  assert(low.rate <= 2020 && low.rate > 1800, "bytes a second " + low.rate);
  assert(low.longest < 0.151, "longest gap " + low.longest);

  const free = paced(100000, 1390, 10);
  assertEqual(free.rate, 28000, "the default holds back nothing");
});

Deno.test("loopback has no budget, and a paused server owes nothing", () => {
  const client = new Client();
  client.rate = 500;
  client.netconnection = { driver: 0 };
  svRateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 0, "loopback");

  client.netconnection = { driver: 1 };
  svRateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 110.02, "owed");
  const paused = sv.paused;
  sv.paused = true;
  try {
    svRateCharge(client, 5000, 101);
  } finally {
    sv.paused = paused;
  }
  assertEqual(client.cleartime, 101, "paused");
});

// Quakespasm-Spiked SV_SetupSkyRoom, SV_WriteEntitiesToClient
Deno.test("the worldspawn skyroom's PVS is added to the viewer's", () => {
  assert(svParseSkyRoom('{\n"classname" "worldspawn"\n}') === null, "none");
  const room = svParseSkyRoom('{\n"_skyroom" "100 0 0 0.5 10 0 0 1"\n}');
  assert(room !== null && room[0] === 100 && room[3] === 0.5, "x and paralax");

  withSavedServer(() => {
    const leaf = (bits) => ({
      contents: CONTENTS_EMPTY,
      compressedVis: new Uint8Array([bits]),
      compressedVisOffset: 0,
    });
    // x > 50 is the room, which sees leaf 2; the viewer's side sees leaf 1
    const node = {
      contents: 0,
      plane: { normal: new Float32Array([1, 0, 0]), dist: 50 },
      children: [leaf(2), leaf(1)],
    };
    sv.worldmodel = { numleafs: 8, leafs: [{}], nodes: [node] };
    const org = new Float32Array(3);

    sv.skyroomPos = null;
    let pvs = svFatPVS(org);
    svAddSkyRoomToPVS(org);
    assert(pvs[0] === 1, `no skyroom: ${pvs[0]}`);

    sv.skyroomPos = room;
    pvs = svFatPVS(org);
    svAddSkyRoomToPVS(org);
    assert(pvs[0] === 3, `with the skyroom: ${pvs[0]}`);
    assert(org[0] === 0, "the view origin is left alone");
    sv.skyroomPos = null;
  });
});

Deno.test("sv_protocol answers as QuakeSpasm's but changes nothing", async () => {
  const { cmdTokenizeString } = await import(
    "../../src/console/cmd.ts"
  );
  const run = (line) => {
    const printed = [];
    conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
    try {
      cmdTokenizeString(line);
      svProtocolF();
    } finally {
      conSetPrintFunctions(null, null);
    }
    return printed.join("");
  };
  assertEqual(run("sv_protocol"), '"sv_protocol" is "1015"\n');
  for (const p of ["15", "666", "999"]) {
    assertEqual(
      run("sv_protocol " + p),
      "Icaro's server always sends protocol 1015; sv_protocol changes nothing\n",
    );
  }
  assertEqual(
    run("sv_protocol 1015"),
    "sv_protocol must be 15 or 666 or 999\n",
  );
  assertEqual(run("sv_protocol 15 666"), "usage: sv_protocol <protocol>\n");
});
