// sv_main.ts: datagrams, movevars, the server's per-client messages and the
// server context.
import { assert, assertEqual } from "../../support/assert.js";
import {
  Con_SetPrintFunctions,
  MSG_WriteByte,
  sizebuf_t,
  SZ_Alloc,
  SZ_Clear,
} from "../../../src/core/common/common.ts";
import * as common from "../../../src/core/common/common.ts";
import {
  edict_t,
  EDICT_TO_PROG,
  MAX_ENT_LEAFS,
  PR_SetStatements,
  PR_SetStringsData,
} from "../../../src/core/progs/progs.ts";
import { OP_DONE } from "../../../src/core/progs/pr_comp.ts";
import {
  DEFAULT_VIEWHEIGHT,
  SND_LARGEENTITY,
  SU_ITEMS,
  SU_WEAPON,
  svc_clientdata,
  svc_particle,
  svc_sound,
  svc_stufftext,
} from "../../../src/games/shared/protocol.ts";
import { client_t, sv, svs } from "../../../src/core/server/server.ts";
import { r_bound } from "../../../src/core/draw/r_bind.ts";
import { net_state } from "../../../src/core/net/net_state.ts";
import {
  PR_AllocEdicts,
  pr_extfields,
} from "../../../src/core/progs/pr_edict.ts";
import {
  sv_edgefriction,
  sv_maxvelocity,
} from "../../../src/core/server/sv_phys.ts";
import { sv_altnoclip } from "../../../src/core/server/sv_user.ts";
import {
  SV_AddSkyRoomToPVS,
  sv_aim,
  SV_CheckMovevars,
  SV_ClearDatagram,
  SV_ClientDatagramSize,
  SV_CopyServerDatagram,
  SV_DropClient,
  SV_FatPVS,
  SV_ParseSkyRoom,
  SV_RateCanPacket,
  SV_RateCharge,
  SV_StartParticle,
  SV_StartSound,
  SV_WriteClientdataToMessage,
  SV_WriteEntitiesToClient,
  SV_WriteMovevars,
  SV_WritePlayersToClient,
} from "../../../src/core/server/sv_main.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import { host_state } from "../../../src/core/host/host_state.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import {
  DATAGRAM_MTU,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
} from "../../../src/games/quake/quakedef.ts";
import { qsocket_t } from "../../../src/core/net/net.ts";
import { CONTENTS_EMPTY } from "../../../src/core/model/bspfile.ts";
import {
  Host_ClearMemory,
  Host_Error,
  Host_Shutdown,
  Host_ShutdownServer,
} from "../../../src/core/host/host.ts";
import { SV_RunClients } from "../../../src/core/server/sv_user.ts";
import { SV_TestState } from "../../support/sv_test_state.js";

// QuakeSpasm and Quakespasm-Spiked's "1" ("ericw -- turn autoaim off by
// default. was 0.93"): PF_aim finds no target, so shots go where the player
// looks
Deno.test("sv_aim defaults to 1, autoaim off", () => {
  assertEqual(sv_aim.string, "1", "sv_aim");
  assertEqual(sv_aim.value, 1, "sv_aim value");
});

Deno.test("SV_StartSound encodes the source edict index", () => {
  const oldProgsSV = server_context.sv;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldSound1 = sv.sound_precache[1];
  const oldSound2 = sv.sound_precache[2];
  const oldDatagramData = sv.datagram.data;
  const oldDatagramMaxsize = sv.datagram.maxsize;
  const oldDatagramCursize = sv.datagram.cursize;
  const oldDatagramAllowoverflow = sv.datagram.allowoverflow;
  const oldDatagramOverflowed = sv.datagram.overflowed;

  try {
    server_context.sv = sv;
    sv.num_edicts = 8;
    sv.max_edicts = 600;
    sv.sound_precache[1] = "test/entity.wav";
    sv.sound_precache[2] = null;
    sv.datagram.data = new Uint8Array(sv.datagram_buf.length);
    sv.datagram.maxsize = sv.datagram_buf.length;
    sv.datagram.cursize = 0;
    sv.datagram.allowoverflow = true;
    sv.datagram.overflowed = false;

    const entity = new edict_t(7, 105);
    SV_StartSound(entity, 3, "test/entity.wav", 255, 1);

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
    SV_StartSound(entity, 8, "test/entity.wav", 510, 1);
    assertEqual(data[1], SND_LARGEENTITY, "large entity");
    assertEqual(data[2] | (data[3] << 8), 7, "entity");
    assertEqual(data[4], 8, "channel");
    assertEqual(data[5], 1, "sound precache index after a channel");
  } finally {
    server_context.sv = oldProgsSV;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    sv.sound_precache[1] = oldSound1;
    sv.sound_precache[2] = oldSound2;
    sv.datagram.data = oldDatagramData;
    sv.datagram.maxsize = oldDatagramMaxsize;
    sv.datagram.cursize = oldDatagramCursize;
    sv.datagram.allowoverflow = oldDatagramAllowoverflow;
    sv.datagram.overflowed = oldDatagramOverflowed;
  }
});

function writeAndReadItems(ent) {
  const msg = new sizebuf_t();
  SZ_Alloc(msg, 64);
  host_state.sv_player = ent;
  SV_WriteClientdataToMessage(ent, msg);

  const view = new DataView(msg.data.buffer, msg.data.byteOffset, msg.cursize);
  assertEqual(msg.data[0], svc_clientdata, "clientdata opcode");
  assertEqual(view.getUint16(1, true), SU_ITEMS | SU_WEAPON, "clientdata bits");
  assertEqual(msg.cursize, 17, "clientdata packet size"); // SU_WEAPON is a short
  return view.getUint32(3, true);
}

Deno.test("SV_WriteClientdataToMessage packs an optional items2 field", () => {
  const oldOffset = pr_extfields.items2;
  const oldGlobalStruct = qcvm.pr_global_struct;
  const oldPlayer = host_state.sv_player;
  const items2Offset = 105;
  const ent = new edict_t(1, items2Offset + 1);

  ent.v.items = 0x00123456;
  ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;

  try {
    pr_extfields.items2 = items2Offset;
    qcvm.pr_global_struct = { serverflags: 5 };

    ent._fieldAccessor.setFloat(items2Offset, 3);
    assertEqual(writeAndReadItems(ent), 0x01923456, "items2 packed items");

    ent._fieldAccessor.setFloat(items2Offset, 0);
    assertEqual(writeAndReadItems(ent), 0x00123456, "zero items2 packed items");

    pr_extfields.items2 = -1;
    assertEqual(
      writeAndReadItems(ent),
      0x50123456,
      "serverflags fallback items",
    );
  } finally {
    pr_extfields.items2 = oldOffset;
    qcvm.pr_global_struct = oldGlobalStruct;
    host_state.sv_player = oldPlayer;
  }
});

Deno.test("SV_WriteClientdataToMessage with a dmg_inflictor that names no edict is a Host_Error", () => {
  const oldEdicts = sv.edicts;
  const oldNumEdicts = sv.num_edicts;
  const oldMaxEdicts = sv.max_edicts;
  const oldSV = server_context.sv;
  const oldHostError = server_context.Host_Error;
  const oldPlayer = host_state.sv_player;
  const errors = [];
  try {
    sv.edicts = PR_AllocEdicts(2, 105);
    sv.num_edicts = 2;
    sv.max_edicts = 2;
    server_context.sv = sv;
    server_context.Host_Error = (message) => {
      errors.push(message);
      throw new Error(message);
    };
    const ent = sv.edicts[1];
    host_state.sv_player = ent;
    ent.v.dmg_take = 5;
    ent.v.dmg_inflictor = 1 << 20;
    const msg = new sizebuf_t();
    SZ_Alloc(msg, 64);
    try {
      SV_WriteClientdataToMessage(ent, msg);
    } catch (_) {
      // the Host_Error
    }
  } finally {
    sv.edicts = oldEdicts;
    sv.num_edicts = oldNumEdicts;
    sv.max_edicts = oldMaxEdicts;
    server_context.sv = oldSV;
    server_context.Host_Error = oldHostError;
    host_state.sv_player = oldPlayer;
  }
  assertEqual(errors[0], "bad dmg_inflictor edict number 1048576", "error");
});

Deno.test("SV_DropClient logs the removal with Sys_Printf, as WinQuake's host.c does", () => {
  const oldHostClient = host_state.host_client;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = net_state.net_activeconnections;
  const oldLog = console.log;
  const logged = [];
  const printed = [];

  try {
    const client = new client_t();
    client.active = true;
    client.name = "100%s";
    svs.clients = [client];
    svs.maxclients = 1;
    net_state.net_activeconnections = 1;
    Con_SetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
    console.log = (line) => logged.push(line);

    SV_DropClient(client, true);
  } finally {
    console.log = oldLog;
    Con_SetPrintFunctions(null, null);
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    host_state.host_client = oldHostClient;
    net_state.net_activeconnections = oldConnections;
  }

  assertEqual(logged.join("|"), "Client 100%s removed", "system log");
  assertEqual(printed.length, 0, "nothing in the game console");
});

// PROTO-1: SV_CopyServerDatagram copies sv.datagram into a client's datagram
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
// for SV_StartSound and SV_StartParticle, then restores them.
function withServer(body) {
  const printed = [];
  common.Con_SetPrintFunctions((fmt) => printed.push(fmt), () => {});

  const saved = {
    progs_sv: server_context.sv,
    num_edicts: sv.num_edicts,
    max_edicts: sv.max_edicts,
    sound1: sv.sound_precache[1],
    sound2: sv.sound_precache[2],
    data: sv.datagram.data,
    maxsize: sv.datagram.maxsize,
    cursize: sv.datagram.cursize,
    allowoverflow: sv.datagram.allowoverflow,
    overflowed: sv.datagram.overflowed,
  };

  try {
    server_context.sv = sv;
    sv.num_edicts = 8;
    sv.max_edicts = 600;
    sv.sound_precache[1] = "test/a.wav";
    sv.sound_precache[2] = null;
    sv.datagram.data = new Uint8Array(MAX_DATAGRAM);
    sv.datagram.maxsize = MAX_DATAGRAM;
    sv.datagram.allowoverflow = true;
    SV_ClearDatagram();

    body(new edict_t(7, 105), printed);
  } finally {
    SV_ClearDatagram();
    server_context.sv = saved.progs_sv;
    sv.num_edicts = saved.num_edicts;
    sv.max_edicts = saved.max_edicts;
    sv.sound_precache[1] = saved.sound1;
    sv.sound_precache[2] = saved.sound2;
    sv.datagram.data = saved.data;
    sv.datagram.maxsize = saved.maxsize;
    sv.datagram.cursize = saved.cursize;
    sv.datagram.allowoverflow = saved.allowoverflow;
    sv.datagram.overflowed = saved.overflowed;
    common.Con_SetPrintFunctions(null, null);
  }
}

function sound(entity) {
  SV_StartSound(entity, 1, "test/a.wav", 255, 1);
}

function particle() {
  SV_StartParticle(_org, _dir, 73, 20);
}

// a QuakeC MSG_BROADCAST message, written a byte at a time
function qcBytes(n) {
  for (let i = 0; i < n; i++) {
    MSG_WriteByte(sv.datagram, 200 + i);
  }
}

// a client datagram with `room` bytes free after `used` bytes of its own
function clientMsg(used, room) {
  const msg = new sizebuf_t();
  SZ_Alloc(msg, used + room);
  msg.maxsize = used + room; // SZ_Alloc rounds small sizes up to 256
  msg.allowoverflow = false; // as _scdMsg: a bad length check is a Host_Error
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
    SV_CopyServerDatagram(msg);
    assertPrefix(msg, 40, size, "whole");
  });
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
    SV_CopyServerDatagram(msg);
    assertPrefix(msg, 100, two, "first two");

    // id's strict <: a message that would fill the datagram exactly is left out
    const exact = clientMsg(100, two);
    SV_CopyServerDatagram(exact);
    assertPrefix(exact, 100, PARTICLE_SIZE, "strict <");

    const one = clientMsg(100, two + 1);
    SV_CopyServerDatagram(one);
    assertPrefix(one, 100, two, "one byte more");

    // the whole-copy check is strict too
    const whole = sv.datagram.cursize;
    const full = clientMsg(0, whole);
    SV_CopyServerDatagram(full);
    assertPrefix(full, 0, whole - SOUND_SIZE, "whole size: partial");

    const none = clientMsg(0, PARTICLE_SIZE);
    SV_CopyServerDatagram(none);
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
    SV_CopyServerDatagram(msg);
    assertPrefix(msg, 0, SOUND_SIZE, "QuakeC chunk left out");

    const more = clientMsg(0, SOUND_SIZE + 11);
    SV_CopyServerDatagram(more);
    assertPrefix(more, 0, SOUND_SIZE + 10, "QuakeC chunk copied whole");
  });
});

Deno.test("a full frame still sends a network client its first particles", () => {
  withServer(() => {
    // SV_StartParticle stops at MAX_DATAGRAM - 18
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
    SV_CopyServerDatagram(msg);
    assertPrefix(msg, 1346, 2 * PARTICLE_SIZE, "two particles");
  });
});

Deno.test("stale marks fall back to id's all-or-nothing copy", () => {
  withServer((entity, printed) => {
    // SV_ClearDatagram forgets the last frame's marks
    sound(entity);
    sound(entity);
    SV_ClearDatagram();
    qcBytes(3 * SOUND_SIZE);
    const cleared = clientMsg(0, SOUND_SIZE + 5);
    SV_CopyServerDatagram(cleared);
    assertEqual(cleared.cursize, 0, "no marks after SV_ClearDatagram");

    // an overflow clears sv.datagram mid-frame: its marks no longer apply
    SV_ClearDatagram();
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
    SV_CopyServerDatagram(overflowed);
    assertEqual(overflowed.cursize, 0, "nothing copied after an overflow");

    // cursize reset without SV_ClearDatagram (as SV_SpawnServer and other
    // tests do): marks past cursize are ignored
    sv.datagram.maxsize = MAX_DATAGRAM;
    sv.datagram.overflowed = false;
    SV_ClearDatagram();
    sound(entity);
    sound(entity);
    sound(entity);
    sv.datagram.cursize = 0;
    qcBytes(2 * SOUND_SIZE);
    const reset = clientMsg(0, SOUND_SIZE + 5);
    SV_CopyServerDatagram(reset);
    assertEqual(reset.cursize, 0, "marks past cursize ignored");

    // the next mark after such a reset starts a fresh table
    SV_ClearDatagram();
    sound(entity);
    sound(entity);
    sv.datagram.cursize = 0;
    sound(entity);
    qcBytes(2 * SOUND_SIZE);
    const fresh = clientMsg(0, SOUND_SIZE + 5);
    SV_CopyServerDatagram(fresh);
    assertPrefix(fresh, 0, SOUND_SIZE, "fresh marks");
  });
});

// SV_ClientDatagramSize: FitzQuake/QuakeSpasm give the local client
// MAX_DATAGRAM and network clients DATAGRAM_MTU; here a network client gets
// its driver's datagram limit (sock.maxdatagram), clamped.
// after sv_main.ts: TDZ

Deno.test("the loopback client gets MAX_DATAGRAM, more than id's 1024", () => {
  const sock = new qsocket_t();
  sock.address = "LOCAL"; // net_loop.ts's server-side socket
  assertEqual(SV_ClientDatagramSize(sock), MAX_DATAGRAM, "local limit");
  if (!(MAX_DATAGRAM > MAX_DATAGRAM_ID)) {
    throw new Error("MAX_DATAGRAM must exceed id's 1024");
  }
  // a sock.maxdatagram on the loopback socket doesn't shrink it
  sock.maxdatagram = 1150;
  assertEqual(
    SV_ClientDatagramSize(sock),
    MAX_DATAGRAM,
    "local limit ignores maxdatagram",
  );
});

Deno.test("a WebTransport client gets its datagram limit, capped at DATAGRAM_MTU", () => {
  const sock = new qsocket_t();
  sock.address = "10.0.0.1:40001";

  // a typical maxDatagramSize less the 9-byte transport header
  sock.maxdatagram = 1150;
  assertEqual(SV_ClientDatagramSize(sock), 1150, "path limit");

  sock.maxdatagram = 1404; // localhost after path MTU discovery
  assertEqual(
    SV_ClientDatagramSize(sock),
    DATAGRAM_MTU,
    "capped at DATAGRAM_MTU",
  );

  sock.maxdatagram = 65527;
  assertEqual(
    SV_ClientDatagramSize(sock),
    DATAGRAM_MTU,
    "a huge value is capped",
  );

  sock.maxdatagram = 1150.7;
  assertEqual(SV_ClientDatagramSize(sock), 1150, "whole bytes");

  // below id's 1024 the floor keeps room for the fixed prefix; the driver
  // sends the rare larger message on its reliable fallback
  sock.maxdatagram = 300;
  assertEqual(SV_ClientDatagramSize(sock), MAX_DATAGRAM_ID, "floor");
});

Deno.test("an unknown datagram limit falls back to id's MAX_DATAGRAM", () => {
  const sock = new qsocket_t();
  sock.address = "10.0.0.1:40001";
  assertEqual(sock.maxdatagram, 0, "a new qsocket_t has no limit");
  assertEqual(SV_ClientDatagramSize(sock), MAX_DATAGRAM_ID, "zero");

  for (const v of [-1, NaN, Infinity, undefined, null, "1200"]) {
    sock.maxdatagram = v;
    assertEqual(
      SV_ClientDatagramSize(sock),
      MAX_DATAGRAM_ID,
      "maxdatagram " + String(v),
    );
  }

  // a driver that never sets the field (as the fakes in sv_signon_test.js)
  assertEqual(
    SV_ClientDatagramSize({ driver: 0, disconnected: false }),
    MAX_DATAGRAM_ID,
    "no field",
  );
});

// _movevars carries edgefriction, sv_maxvelocity and sv_altnoclip as args 11
// to 13, and SV_CheckMovevars re-sends it when any of them changes.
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
    const msg = new sizebuf_t();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    SV_WriteMovevars(msg);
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

Deno.test("SV_CheckMovevars re-sends on an edgefriction, sv_maxvelocity or sv_altnoclip change", () => {
  const msg = sv.reliable_datagram;
  const oldData = msg.data, oldMax = msg.maxsize;
  const old = MOVEVARS_ARGS.map(([cvar]) => cvar.value);
  try {
    msg.data = new Uint8Array(1024);
    msg.maxsize = 1024;
    SV_CheckMovevars(); // sync the snapshot
    SZ_Clear(msg);
    SV_CheckMovevars();
    assert(msg.cursize === 0, "nothing changed, nothing to send");

    for (const [cvar, index] of MOVEVARS_ARGS) {
      cvar.value = cvar.value !== 0 ? 0 : 1;
      SV_CheckMovevars();
      const args = stufftextOf(msg).trim().split(" ");
      assertEqual(args[0], "_movevars", cvar.name + " sent");
      assertEqual(args[index], String(cvar.value), cvar.name);
      SZ_Clear(msg);
    }
  } finally {
    MOVEVARS_ARGS.forEach(([cvar], i) => cvar.value = old[i]);
    SV_CheckMovevars(); // leave the snapshot matching the cvars
    SZ_Clear(msg);
    msg.data = oldData;
    msg.maxsize = oldMax;
  }
});

function makeMsg(size) {
  const msg = new sizebuf_t();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

// Save and restore every sv field a test may change (Host_ShutdownServer
// replaces them all).
function withSavedServer(fn) {
  const saved = Object.assign({}, sv);
  const oldProgsSV = server_context.sv;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;

  try {
    return fn();
  } finally {
    Object.assign(sv, saved);
    server_context.sv = oldProgsSV;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
  }
}

Deno.test("SV_WriteEntitiesToClient sends an entity in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = PR_AllocEdicts(8, 105);
    server_context.sv = { max_edicts: 8, num_edicts: 8, edicts };
    sv.num_edicts = 8;
    sv.model_precache = ["", "maps/x.bsp", "progs/a.mdl"];
    svs.maxclients = 1;

    const client = new client_t();
    const pvs = new Uint8Array([1]); // only leaf 0 visible
    for (const e of [2, 3]) {
      edicts[e].v.modelindex = 2;
      edicts[e].v.model = 0;
    }

    return withStrings(() => {
      for (const [e, count] of [[2, MAX_ENT_LEAFS], [3, MAX_ENT_LEAFS - 1]]) {
        edicts[e].num_leafs = count;
        for (let i = 0; i < count; i++) {
          edicts[e].leafnums[i] = 8 + i; // none of them visible
        }
      }

      SV_WriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
      const pack = client.frames[0].entities;
      assert(
        pack.num_entities === 1,
        `expected 1 entity, got ${pack.num_entities}`,
      );
      assert(
        pack.state(0).number === 2,
        `sent entity ${pack.state(0).number}, expected the 16-leaf one`,
      );
    });
  });
});

// PR_GetString reads pr_strings_data: give offset 0 a one-letter string, so
// v.model = 0 is a non-empty model name
function withStrings(fn) {
  const oldData = qcvm.pr_strings_data;
  try {
    PR_SetStringsData(new Uint8Array([0x61, 0]));
    return fn();
  } finally {
    PR_SetStringsData(oldData);
  }
}

Deno.test("SV_WritePlayersToClient sends a player in MAX_ENT_LEAFS leafs even if none is visible", () => {
  withSavedServer(() => {
    const edicts = PR_AllocEdicts(4, 105);
    sv.model_precache = ["", "progs/player.mdl"];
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
      other.num_leafs = count;
      for (let i = 0; i < count; i++) {
        other.leafnums[i] = 8 + i;
      }

      // the viewer is skipped by the PVS test, so only `other` can be sent
      const msg = makeMsg(1024);
      SV_WritePlayersToClient(svs.clients[0], edicts[1], pvs, msg);
      const before = msg.cursize;

      svs.clients[1].active = false;
      const alone = makeMsg(1024);
      SV_WritePlayersToClient(svs.clients[0], edicts[1], pvs, alone);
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
    const edicts = PR_AllocEdicts(10, 125);
    server_context.sv = { max_edicts: 10, num_edicts: 10, edicts };
    sv.num_edicts = 10;
    sv.model_precache = ["", "progs/player.mdl", "progs/a.mdl"];
    svs.maxclients = 2;
    const clientOf = (i) => ({
      active: true,
      spawned: true,
      edict: edicts[i],
      localtime: 0,
      lastcmd: { forwardmove: 0, sidemove: 0, upmove: 0, angles: [0, 0, 0] },
    });
    svs.clients = [clientOf(1), clientOf(2)];
    const viewer = EDICT_TO_PROG(edicts[1]);
    const other = EDICT_TO_PROG(edicts[2]);

    const fields = [
      "nodrawtoclient",
      "drawonlytoclient",
      "viewmodelforclient",
      "exteriormodeltoclient",
    ];
    const saved = { ...pr_extfields };
    fields.forEach((name, i) => pr_extfields[name] = 105 + i);
    pr_extfields.customizeentityforclient = -1;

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
        edicts[e]._fieldAccessor.setInt32(pr_extfields[name], value);
      }
      for (let e = 1; e < 10; e++) {
        edicts[e].num_leafs = 1;
        edicts[e].leafnums[0] = 0;
      }
      const pvs = new Uint8Array([1]);

      withStrings(() => {
        const client = new client_t();
        SV_WriteEntitiesToClient(client, edicts[1], pvs, makeMsg(1024));
        const pack = client.frames[0].entities;
        const sent = [];
        for (let i = 0; i < pack.num_entities; i++) {
          sent.push(pack.state(i).number);
        }
        assert(
          sent.join() === cases.filter((c) => c[3]).map((c) => c[0]).join(),
          "sent " + sent.join(),
        );
      });

      const both = makeMsg(1024);
      SV_WritePlayersToClient(svs.clients[0], edicts[1], pvs, both);
      edicts[2]._fieldAccessor.setInt32(pr_extfields.nodrawtoclient, viewer);
      const hidden = makeMsg(1024);
      SV_WritePlayersToClient(svs.clients[0], edicts[1], pvs, hidden);
      assert(hidden.cursize < both.cursize, "the other player is hidden");

      edicts[1]._fieldAccessor.setInt32(pr_extfields.nodrawtoclient, viewer);
      const own = makeMsg(1024);
      SV_WritePlayersToClient(svs.clients[0], edicts[1], pvs, own);
      assert(own.cursize === hidden.cursize, "a player still gets themself");
    } finally {
      Object.assign(pr_extfields, saved);
    }
  });
});

Deno.test("customizeentityforclient hides an entity by returning 0, with self and other put back", () => {
  withSavedServer(() => {
    const edicts = PR_AllocEdicts(3, 109);
    server_context.sv = { max_edicts: 3, num_edicts: 3, edicts };
    sv.num_edicts = 3;
    svs.maxclients = 1;
    const savedField = pr_extfields.customizeentityforclient;
    const saved = {
      pr_functions: qcvm.pr_functions,
      pr_global_struct: qcvm.pr_global_struct,
      pr_globals_float: qcvm.pr_globals_float,
      pr_globals_int: qcvm.pr_globals_int,
      pr_statements: qcvm.pr_statements,
    };
    const buffer = new ArrayBuffer(64 * 4);
    const result = 40; // the global the function returns
    try {
      qcvm.pr_globals_float = new Float32Array(buffer);
      qcvm.pr_globals_int = new Int32Array(buffer);
      qcvm.pr_global_struct = { self: 7, other: 8 };
      qcvm.pr_functions = [null, {
        first_statement: 0,
        parm_start: 0,
        locals: 0,
        profile: 0,
        s_name: 0,
        s_file: 0,
        numparms: 0,
        parm_size: [],
      }];
      PR_SetStatements([{ op: OP_DONE, a: result, b: 0, c: 0 }]);
      pr_extfields.customizeentityforclient = 105;
      edicts[2].v.modelindex = 1;
      edicts[2].num_leafs = 1;
      edicts[2].leafnums[0] = 0;
      edicts[2]._fieldAccessor.setInt32(105, 1);

      withStrings(() => {
        for (const shown of [0, 1]) {
          qcvm.pr_globals_float[result] = shown;
          const client = new client_t();
          SV_WriteEntitiesToClient(
            client,
            edicts[1],
            new Uint8Array([1]),
            makeMsg(1024),
          );
          const count = client.frames[0].entities.num_entities;
          assert(count === shown, `returned ${shown}, sent ${count}`);
        }
      });
      assert(qcvm.pr_global_struct.self === 7, "self put back");
      assert(qcvm.pr_global_struct.other === 8, "other put back");
    } finally {
      pr_extfields.customizeentityforclient = savedField;
      const { pr_statements, ...rest } = saved;
      Object.assign(qcvm, rest);
      PR_SetStatements(pr_statements ?? []);
    }
  });
});

Deno.test("SV_FatPVS is sized from the world model, not a fixed MAX_MAP_LEAFS", () => {
  withSavedServer(() => {
    const leaf = {
      contents: CONTENTS_EMPTY,
      compressed_vis: null,
      compressed_vis_offset: 0,
    };
    for (const numleafs of [8192, 20000]) {
      sv.worldmodel = { numleafs, leafs: [{}], nodes: [leaf] };
      const pvs = SV_FatPVS(new Float32Array(3));
      const fatbytes = (numleafs + 31) >> 3;
      // The bits come from Mod_LeafPVS, whose buffer mod_shared.ts still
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

// server_context (src/core/host/server_context.ts) carries the calls that go up
// the server's import graph. Its owners fill it when they load; a slot left
// at its default raises "not registered" the first time the server needs it
// (a client dropping, a map change).
Deno.test("server_context: every slot is its owner's", () => {
  const expected = {
    sv,
    svs,
    Host_Error,
    Host_ClearMemory,
    Host_Shutdown,
    Host_ShutdownServer,
    SV_DropClient,
  };
  for (const [name, value] of Object.entries(expected)) {
    if (server_context[name] !== value) {
      throw new Error(`server_context.${name} is not its owner's`);
    }
  }
});

Deno.test("SV_RunClients drops a client whose connection fails through server_context", () => {
  // NET_GetMessage returns -1 on a disconnected socket
  const client = {
    active: true,
    netconnection: { disconnected: true },
    edict: {},
  };
  const dropped = [];
  const restore = SV_TestState({
    svs: { maxclients: 1, clients: [client] },
  });
  const oldDrop = server_context.SV_DropClient;
  server_context.SV_DropClient = (_client, crash) => dropped.push(crash);
  try {
    SV_RunClients();
  } finally {
    server_context.SV_DropClient = oldDrop;
    restore();
  }
  if (dropped.length !== 1 || dropped[0] !== false) {
    throw new Error(`expected one SV_DropClient(false), got ${dropped}`);
  }
});

Deno.test("sv_main gives the renderer's debug view the server's player", () => {
  const prev = host_state.sv_player;
  const fakePlayer = {
    free: false,
    v: { origin: [0, 0, 0], view_ofs: [0, 0, 22] },
  };
  try {
    host_state.sv_player = fakePlayer;
    assertEqual(
      r_bound.r_debugserver.player(),
      fakePlayer,
      "the DebugServerView returns the active sv_player",
    );
  } finally {
    host_state.sv_player = prev;
  }
});

/** Snapshots of `size` bytes a client takes from a 20 Hz server */
function paced(rate, size, seconds) {
  const client = new client_t();
  client.netconnection = { driver: 1 };
  client.rate = rate;
  let bytes = 0;
  let last = 100;
  let longest = 0;
  for (let tick = 0; tick < seconds * 20; tick++) {
    const now = 100 + tick / 20;
    if (SV_RateCanPacket(client, now) === false) continue;
    SV_RateCharge(client, size, now);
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
  const client = new client_t();
  client.rate = 500;
  client.netconnection = { driver: 0 };
  SV_RateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 0, "loopback");

  client.netconnection = { driver: 1 };
  SV_RateCharge(client, 5000, 100);
  assertEqual(client.cleartime, 110.02, "owed");
  const paused = sv.paused;
  sv.paused = true;
  try {
    SV_RateCharge(client, 5000, 101);
  } finally {
    sv.paused = paused;
  }
  assertEqual(client.cleartime, 101, "paused");
});

// Quakespasm-Spiked SV_SetupSkyRoom, SV_WriteEntitiesToClient
Deno.test("the worldspawn skyroom's PVS is added to the viewer's", () => {
  assert(SV_ParseSkyRoom('{\n"classname" "worldspawn"\n}') === null, "none");
  const room = SV_ParseSkyRoom('{\n"_skyroom" "100 0 0 0.5 10 0 0 1"\n}');
  assert(room !== null && room[0] === 100 && room[3] === 0.5, "x and paralax");

  withSavedServer(() => {
    const leaf = (bits) => ({
      contents: CONTENTS_EMPTY,
      compressed_vis: new Uint8Array([bits]),
      compressed_vis_offset: 0,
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
    let pvs = SV_FatPVS(org);
    SV_AddSkyRoomToPVS(org);
    assert(pvs[0] === 1, `no skyroom: ${pvs[0]}`);

    sv.skyroomPos = room;
    pvs = SV_FatPVS(org);
    SV_AddSkyRoomToPVS(org);
    assert(pvs[0] === 3, `with the skyroom: ${pvs[0]}`);
    assert(org[0] === 0, "the view origin is left alone");
    sv.skyroomPos = null;
  });
});
