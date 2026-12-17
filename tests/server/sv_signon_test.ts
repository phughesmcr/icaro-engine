// Signon buffers (johnfitz/Ironwail): SV_ReserveSignonSpace splits the
// signon into buffers without splitting a message, and svSendClientMessages
// sends a prespawning client one buffer per message, then svc_signonnum 2.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { SizeBuf, szWrite } from "../../src/net/sizebuf.ts";
import { MAX_MSGLEN } from "../../src/games/quake/constants.ts";
import * as net from "../../src/net/socket.ts";
import {
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_LERPFINISH,
  ICAP_OPT_PUSHSTOP,
  ICARO_REVISION,
  PROTOCOL_ICARO,
  svc_print,
  svc_serverinfo,
  svc_signonnum,
} from "../../src/games/shared/protocol.ts";
import {
  Client,
  PRESPAWN_DONE,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  PRESPAWN_SIGNONMSG,
  sv,
  svs,
} from "../../src/server/state.ts";
import {
  SIGNON_SIZE,
  svReserveSignonSpace,
} from "../../src/server/signon_buffer.ts";
import { svCheckMovevars, svSendServerinfo } from "../../src/server/signon.ts";
import { svSendClientMessages } from "../../src/server/datagram.ts";
import { prInitBuiltins } from "../../src/server/builtins/server_builtins.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
} from "../../src/vm/opcodes.ts";
import { prSetStringsData } from "../../src/vm/progs.ts";
import { hostState } from "../../src/host/host_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import { serverState } from "../support/server_state.ts";
import { quakeGame } from "../../src/games/quake/game.ts";

await import("../support/server_calls.ts");

function makeBuffer(size) {
  const sb = new SizeBuf();
  sb.data = new Uint8Array(size);
  sb.maxsize = size;
  return sb;
}

function filler(n, value) {
  return new Uint8Array(n).fill(value);
}

// Swap in a fresh signon (one empty buffer, as svSpawnServer leaves it)
// and restore the real one afterwards
function withSignon(fn) {
  const saved = {
    signon: sv.signon,
    buffers: sv.signonBuffers,
    num: sv.numSignonBuffers,
  };
  try {
    const first = makeBuffer(SIGNON_SIZE);
    sv.signon = first;
    sv.signonBuffers = [first];
    sv.numSignonBuffers = 1;
    fn();
  } finally {
    sv.signon = saved.signon;
    sv.signonBuffers = saved.buffers;
    sv.numSignonBuffers = saved.num;
  }
}

Deno.test("SV_ReserveSignonSpace starts a new buffer rather than split a message", () => {
  withSignon(() => {
    const RECORD = 35;
    const perBuffer = Math.floor(SIGNON_SIZE / RECORD);
    const records = perBuffer * 2 + 10;
    for (let i = 0; i < records; i++) {
      svReserveSignonSpace(RECORD);
      szWrite(sv.signon, filler(RECORD, i & 0xff), RECORD);
    }

    assert(
      sv.numSignonBuffers === 3,
      `expected 3 buffers, got ${sv.numSignonBuffers}`,
    );
    assert(
      sv.signon === sv.signonBuffers[2],
      "sv.signon is not the last buffer",
    );
    let total = 0;
    for (let i = 0; i < sv.numSignonBuffers; i++) {
      const sb = sv.signonBuffers[i];
      assert(
        sb.cursize % RECORD === 0,
        `buffer ${i} splits a record (${sb.cursize} bytes)`,
      );
      assert(
        sb.cursize <= sb.maxsize && sb.maxsize === SIGNON_SIZE,
        `buffer ${i} size`,
      );
      total += sb.cursize;
    }
    assert(total === records * RECORD, `lost bytes: ${total}`);
    assert(
      SIGNON_SIZE + 2 < MAX_MSGLEN,
      "a buffer and svc_signonnum must fit in one client message",
    );
  });
});

// svSendClientMessages over a fake net driver
const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;

function withClient(fn) {
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const savedMaxclients = svs.maxclients;
  const savedClients = svs.clients;
  const savedHostClient = hostState.hostClient;
  const rd = sv.reliableDatagram;
  const savedRd = { data: rd.data, maxsize: rd.maxsize, cursize: rd.cursize };
  const savedEdicts = sv.edicts;

  const sent = [];
  net.netDrivers[FAKE_DRIVER] = {
    initialized: true,
    canSendMessage() {
      return true;
    },
    qSendMessage(_sock, data) {
      sent.push(data.data.slice(0, data.cursize));
      return 1;
    },
  };

  const client = new Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = MAX_MSGLEN;
  client.active = true;
  client.spawned = false;
  client.netconnection = { driver: FAKE_DRIVER, disconnected: false };

  try {
    svs.maxclients = 1;
    svs.clients = [client];
    sv.edicts = null; // nothing for svCleanupEnts to do
    rd.data = new Uint8Array(1024);
    rd.maxsize = 1024;
    rd.cursize = 0;
    svCheckMovevars(); // sync the movevars snapshot so no _movevars is queued
    rd.cursize = 0;

    withSignon(() => fn(client, sent));
  } finally {
    net.netDrivers[FAKE_DRIVER] = savedDriver;
    svs.maxclients = savedMaxclients;
    svs.clients = savedClients;
    hostState.hostClient = savedHostClient;
    rd.data = savedRd.data;
    rd.maxsize = savedRd.maxsize;
    rd.cursize = savedRd.cursize;
    sv.edicts = savedEdicts;
  }
}

// Fill the signon with buffers of the given sizes, each byte set to its
// buffer's index + 10 so the sent messages can be told apart
function fillSignon(sizes) {
  for (let i = 0; i < sizes.length; i++) {
    if (i > 0) {
      svReserveSignonSpace(SIGNON_SIZE); // force a new buffer
    }
    szWrite(sv.signon, filler(sizes[i], i + 10), sizes[i]);
  }
  assert(
    sv.numSignonBuffers === sizes.length,
    `set up ${sv.numSignonBuffers} buffers`,
  );
}

function isBuffer(msg, index, size) {
  if (msg.length < size) {
    return false;
  }
  for (let i = 0; i < size; i++) {
    if (msg[i] !== index + 10) {
      return false;
    }
  }
  return true;
}

Deno.test("a prespawning client gets one signon buffer per message, then svc_signonnum 2", () => {
  withClient((client, sent) => {
    fillSignon([3000, 3000, 500]);
    client.sendsignon = PRESPAWN_SIGNONBUFS;
    client.signonidx = 0;

    svSendClientMessages();
    assert(
      sent.length === 1 && sent[0].length === 3000 &&
        isBuffer(sent[0], 0, 3000),
      "frame 1: buffer 0",
    );

    svSendClientMessages();
    assert(
      sent.length === 2 && sent[1].length === 3000 &&
        isBuffer(sent[1], 1, 3000),
      "frame 2: buffer 1",
    );

    svSendClientMessages();
    const last = sent[2];
    assert(
      sent.length === 3 && last.length === 502 && isBuffer(last, 2, 500),
      "frame 3: buffer 2",
    );
    assert(
      last[500] === svc_signonnum && last[501] === 2,
      "frame 3: svc_signonnum 2 after the last buffer",
    );
    assert(
      client.sendsignon === PRESPAWN_DONE,
      `sendsignon ${client.sendsignon} after the flush`,
    );

    // done: queued data waits for the next signon stage
    szWrite(client.message, filler(4, 1), 4);
    svSendClientMessages();
    assert(sent.length === 3, "sent a non-signon message before spawn");
  });
});

Deno.test("svc_signonnum 2 waits for the next message when only the last buffer fits", () => {
  withClient((client, sent) => {
    fillSignon([SIGNON_SIZE]);
    client.sendsignon = PRESPAWN_SIGNONBUFS;
    client.signonidx = 0;
    // the buffer fits exactly, the 2 bytes of svc_signonnum don't
    const pending = MAX_MSGLEN - SIGNON_SIZE - 1;
    szWrite(client.message, filler(pending, 1), pending);

    svSendClientMessages();
    assert(
      sent.length === 1 && sent[0].length === pending + SIGNON_SIZE,
      "frame 1: pending data and the buffer",
    );
    assert(
      client.sendsignon === PRESPAWN_SIGNONMSG,
      `frame 1: sendsignon ${client.sendsignon}`,
    );

    svSendClientMessages();
    assert(
      sent.length === 2 && sent[1].length === 2,
      "frame 2: svc_signonnum alone",
    );
    assert(
      sent[1][0] === svc_signonnum && sent[1][1] === 2,
      "frame 2: svc_signonnum 2",
    );
    assert(client.sendsignon === PRESPAWN_DONE, "signon finished");
  });
});

Deno.test("pending reliable data is sent first when a signon buffer does not fit with it", () => {
  withClient((client, sent) => {
    fillSignon([SIGNON_SIZE]);
    client.sendsignon = PRESPAWN_SIGNONBUFS;
    client.signonidx = 0;
    szWrite(client.message, filler(MAX_MSGLEN - 100, 1), MAX_MSGLEN - 100);

    svSendClientMessages();
    assert(
      sent.length === 1 && sent[0].length === MAX_MSGLEN - 100,
      "frame 1: only the pending data",
    );
    assert(
      client.signonidx === 0 && client.sendsignon === PRESPAWN_SIGNONBUFS,
      "frame 1: buffer still queued",
    );

    svSendClientMessages();
    assert(
      sent.length === 2 && isBuffer(sent[1], 0, SIGNON_SIZE),
      "frame 2: the buffer",
    );
    assert(
      sent[1][SIGNON_SIZE] === svc_signonnum && sent[1][SIGNON_SIZE + 1] === 2,
      "frame 2: svc_signonnum 2",
    );
    assert(client.sendsignon === PRESPAWN_DONE, "signon finished");
  });
});

Deno.test("PRESPAWN_FLUSH (SV_SendServerinfo, Host_Spawn_f) flushes once", () => {
  withClient((client, sent) => {
    client.sendsignon = PRESPAWN_FLUSH;
    szWrite(client.message, filler(10, 1), 10);
    svSendClientMessages();
    assert(sent.length === 1, "message not sent");
    assert(
      client.sendsignon === PRESPAWN_DONE,
      `sendsignon ${client.sendsignon}`,
    );

    szWrite(client.message, filler(10, 1), 10);
    svSendClientMessages();
    assert(sent.length === 1, "sent again before the next signon stage");
  });
});

// pfAmbientsound reserves its room in the signon. Its PROTOCOL_ICARO
// record (int32 coords, short sound index) is 17 bytes, Ironwail's
// reservation; a buffer with 16 bytes free moves it to a new buffer.
const PF_AMBIENTSOUND = 74;

Deno.test("PF_ambientsound reserves signon space before writing", () => {
  const oldBuiltins = qcvm.prBuiltins;
  const oldNumBuiltins = qcvm.prNumbuiltins;
  const oldGlobalStruct = qcvm.prGlobalStruct;
  const oldGlobalsFloat = qcvm.prGlobalsFloat;
  const oldGlobalsInt = qcvm.prGlobalsInt;
  const oldStrings = qcvm.prStringsData;
  const oldProgsSV = serverState.sv;
  const oldPrecache = sv.soundPrecache;

  try {
    const buffer = new ArrayBuffer(64 * 4);
    qcvm.prGlobalStruct = {};
    qcvm.prGlobalsFloat = new Float32Array(buffer);
    qcvm.prGlobalsInt = new Int32Array(buffer);
    prInitBuiltins();
    serverState.sv = sv;
    prSetStringsData(new TextEncoder().encode("\0ambience/wind2.wav\0"));
    sv.soundPrecache = ["", "ambience/wind2.wav"];

    withSignon(() => {
      szWrite(sv.signon, filler(SIGNON_SIZE - 16, 1), SIGNON_SIZE - 16);
      qcvm.prGlobalsFloat.set([64, 128, 32], OFS_PARM0);
      qcvm.prGlobalsInt[OFS_PARM1] = 1;
      qcvm.prGlobalsFloat[OFS_PARM2] = 1;
      qcvm.prGlobalsFloat[OFS_PARM3] = 3;
      qcvm.prBuiltins[PF_AMBIENTSOUND]();

      assert(
        sv.numSignonBuffers === 2,
        `expected a new buffer, got ${sv.numSignonBuffers}`,
      );
      assert(
        sv.signonBuffers[0].cursize === SIGNON_SIZE - 16,
        "the full buffer was written to",
      );
      assert(
        sv.signonBuffers[1].cursize === 17,
        `record size ${sv.signonBuffers[1].cursize}`,
      );
    });
  } finally {
    qcvm.prBuiltins = oldBuiltins;
    qcvm.prNumbuiltins = oldNumBuiltins;
    qcvm.prGlobalStruct = oldGlobalStruct;
    qcvm.prGlobalsFloat = oldGlobalsFloat;
    qcvm.prGlobalsInt = oldGlobalsInt;
    prSetStringsData(oldStrings);
    serverState.sv = oldProgsSV;
    sv.soundPrecache = oldPrecache;
  }
});

// docs/design/protocol-design.md, "The hello": 1015, the 0 marker, the revision,
// the game profile and the two capability word lists, then the body.
Deno.test("SV_SendServerinfo opens with the versioned hello", () => {
  const savedMaxclients = svs.maxclients;
  const savedClients = svs.clients;
  const savedEdicts = sv.edicts;
  const savedModels = sv.modelPrecache;
  const savedSounds = sv.soundPrecache;
  const savedGame = serverState.game;
  const savedHash = sv.csprogsHash;
  const savedSize = sv.csprogsSize;
  try {
    serverState.game = quakeGame; // the game module supplies the profile
    sv.csprogsHash = 0xdeadbeef | 0;
    sv.csprogsSize = 123456;
    const client = new Client();
    client.message.data = client.msgbuf;
    client.message.maxsize = MAX_MSGLEN;
    svs.maxclients = 4;
    svs.clients = [client];
    sv.edicts = [{ v: { message: -1, sounds: 0 } }];
    sv.modelPrecache = [null, "maps/x.bsp"];
    sv.soundPrecache = [null];
    client.deltaSequence = 5;
    svSendServerinfo(client);
    assert(client.deltaSequence === -1, "no delta base from the last level");

    const m = client.message.data;
    const view = new DataView(m.buffer, 0, client.message.cursize);
    assert(m[0] === svc_print, "svc_print first");
    let o = m.indexOf(0, 1) + 1; // past the version string
    const expected = [
      [svc_serverinfo, 1, "svc_serverinfo"],
      [PROTOCOL_ICARO, 4, "PROTOCOL_ICARO"],
      [0, 1, "hello marker"],
      [ICARO_REVISION, 2, "revision"],
    ];
    for (const [value, size, what] of expected) {
      const got = size === 1 ?
        view.getUint8(o) :
        size === 2 ?
        view.getInt16(o, true) :
        view.getInt32(o, true);
      assert(got === value, `${what}: expected ${value}, got ${got}`);
      o += size;
    }
    const game = new TextDecoder().decode(m.subarray(o, m.indexOf(0, o)));
    assert(game === "quake", `game profile ${game}`);
    o += game.length + 1;
    assert(m[o] === 0, "no required capability words");
    assert(m[o + 1] === 1, "one optional capability word");
    assert(
      view.getInt32(o + 2, true) ===
        (ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS | ICAP_OPT_PUSHSTOP),
      "ICAP_OPT_LERPFINISH, ENTEFFECTS and PUSHSTOP",
    );
    assertEqual(view.getInt32(o + 6, true), sv.csprogsHash, "csprogs hash");
    assertEqual(view.getInt32(o + 10, true), sv.csprogsSize, "csprogs size");
    assert(m[o + 14] === 4, "then maxclients");
  } finally {
    sv.csprogsHash = savedHash;
    sv.csprogsSize = savedSize;
    svs.maxclients = savedMaxclients;
    svs.clients = savedClients;
    sv.edicts = savedEdicts;
    sv.modelPrecache = savedModels;
    sv.soundPrecache = savedSounds;
    serverState.game = savedGame;
  }
});
