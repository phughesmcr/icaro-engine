// messages.ts: svStartSound, and copying datagrams without cutting a message.

import { assertEqual } from "../support/assert.ts";
import { msgWriteByte } from "../../src/net/msg_write.ts";
import { SizeBuf, szAlloc } from "../../src/net/sizebuf.ts";
import * as common from "../../src/console/print.ts";
import { Edict } from "../../src/vm/edict_mem.ts";
import {
  SND_LARGEENTITY,
  svc_particle,
  svc_sound,
} from "../../src/games/shared/protocol.ts";
import { sv } from "../../src/server/state.ts";
import { svClearDatagram } from "../../src/server/datagram.ts";
import {
  svCopyClientDatagram,
  svCopyServerDatagram,
  svStartParticle,
  svStartSound,
} from "../../src/server/messages.ts";
import { serverState } from "../support/server_state.ts";
import { MAX_DATAGRAM } from "../../src/games/quake/constants.ts";
await import("../support/server_calls.ts");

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
function withServer(body: (entity: Edict, printed: string[]) => void) {
  const printed: string[] = [];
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

function sound(entity: Edict) {
  svStartSound(entity, 1, "test/a.wav", 255, 1);
}

function particle() {
  svStartParticle(_org, _dir, 73, 20);
}

// a QuakeC MSG_BROADCAST message, written a byte at a time
function qcBytes(n: number) {
  for (let i = 0; i < n; i++) {
    msgWriteByte(sv.datagram, 200 + i);
  }
}

// a client datagram with `room` bytes free after `used` bytes of its own
function clientMsg(used: number, room: number) {
  const msg = new SizeBuf();
  szAlloc(msg, used + room);
  msg.maxsize = used + room; // szAlloc rounds small sizes up to 256
  msg.allowoverflow = false; // as _scdMsg: a bad length check is a hostError
  msg.cursize = used;
  return msg;
}

function assertPrefix(
  msg: SizeBuf,
  used: number,
  length: number,
  label: string,
) {
  assertEqual(msg.cursize, used + length, label + ": bytes copied");
  for (let i = 0; i < length; i++) {
    assertEqual(msg.data[used + i], sv.datagram.data[i], label + ": byte " + i);
  }
}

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
  const priv = (bytes: number[], overflowed = false) => ({
    data: Uint8Array.from(bytes),
    maxsize: 16,
    cursize: bytes.length,
    allowoverflow: true,
    overflowed,
  });
  const out = (size: number) => ({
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
