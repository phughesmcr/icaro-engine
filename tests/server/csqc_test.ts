// csqc.ts: CSQC entities (SendEntity, SendFlags, pvsflags), the masks and
// frames that resend what a lost datagram carried, enablecsqc, and the sized
// svcdp_csqcentities the client skips. The progs are built by
// synthetic_progs.ts; its SendEntity calls a builtin that this file's `plan`
// answers, writing to MSG_ENTITY as QuakeC's WriteByte does.

import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { msgBeginReading, msgState } from "../../src/net/msg_read.ts";
import {
  msgWriteByte,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../src/net/msg_write.ts";
import { SizeBuf, szClear, szWrite } from "../../src/net/sizebuf.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
  ev_void,
  OFS_PARM0,
  OFS_PARM1,
  OFS_RETURN,
  OP_CALL0,
  OP_CALL2,
  OP_RETURN,
  OP_STORE_F,
} from "../../src/vm/opcodes.ts";
import { edFindFunctionIndex, prExtfields } from "../../src/vm/edict.ts";
import {
  prAllocEdicts,
  prExtfuncs,
  prLoadProgs,
} from "../../src/vm/progs_init.ts";
import { prInitBuiltins } from "../../src/server/builtins/server_builtins.ts";
import { type Edict, prEdictToProg } from "../../src/vm/edict_mem.ts";
import { prGetString, prSetStringsData } from "../../src/vm/progs_strings.ts";
import { prGlobalStruct, prProfile, qcvm } from "../../src/vm/progs.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import { serverState } from "../support/server_state.ts";
import {
  Client,
  sv,
  svCsqcEntityBuffer,
  svs,
  svUser,
} from "../../src/server/state.ts";
import {
  PVSF_IGNOREPVS,
  PVSF_NOREMOVE,
  SENDFLAG_PRESENT,
  SENDFLAG_USABLE,
  svCsqcAck,
  svCsqcActive,
  svCsqcEnable,
  svCsqcReset,
  svCsqcSnapshot,
  svCsqcWriteEntities,
} from "../../src/server/csqc.ts";
import { svWriteEntitiesToClient } from "../../src/server/entity_send.ts";
import {
  CSQC_ENT_LONG,
  CSQC_ENT_REMOVE,
  PE_UPDATE_BACKUP,
  svcdp_csqcentities,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  clc_icaro_ext,
  clc_nop,
  svc_nop,
} from "../../src/games/shared/protocol.ts";
import { ICARO_EXT_PACKET } from "../../src/net/protocol/protocol_defs.ts";
import { netState } from "../../src/net/globals.ts";
import * as net from "../../src/net/socket.ts";
import * as net_framing from "../../src/net/framing.ts";
import {
  svParsePacket,
  svReadClientMessage,
  svReadQcRequest,
} from "../../src/server/client_messages.ts";
import { QCREQUEST_UINT32 } from "../../src/net/protocol/protocol_defs.ts";
import { parm, ProgsWriter } from "../support/synthetic_progs.ts";
import { makeBrushModel } from "../support/brush_model.ts";
import type { PlayerClient } from "../support/sv_client_fixtures.ts";

const CRC = 5927;
const ENTITYFIELDS = 128;
const SEND_ENTITY = 110;
const SEND_FLAGS = 111;
const PVS_FLAGS = 112;
const SS_ACTIVE = 1;
const MSG_ENTITY = 5;

/** The bytes a SendEntity call writes, or null for a return of 0 */
type SendEntity = (
  entnum: number,
  flags: number,
  to: number,
) => number[] | null;

/** What the next SendEntity does */
let plan: SendEntity = () => null;
/** every SendEntity call */
let calls: [entnum: number, flags: number][] = [];

/**
 * A server progs with the three CSQC fields. send() calls the test's builtin
 * (#1), which runs `plan`; write() writes parm 1 to MSG_ENTITY with the real
 * WriteByte (#52), as QuakeC would.
 */
function csqcProgs() {
  const p = new ProgsWriter();
  p.field("SendEntity", ev_function, SEND_ENTITY);
  p.field("SendFlags", ev_float, SEND_FLAGS);
  p.field("pvsflags", ev_float, PVS_FLAGS);
  const hook = p.builtin("hook", 1);
  const writeByte = p.builtin("WriteByte", 52);
  const dest = p.float(MSG_ENTITY);
  const value = p.float(0x5a);
  const send = p.function("send", {}, () => [
    [OP_CALL0, hook],
    [OP_RETURN, OFS_RETURN],
  ]);
  const write = p.function("write", {}, () => [
    [OP_STORE_F, dest, parm(0)],
    [OP_STORE_F, value, parm(1)],
    [OP_CALL2, writeByte],
    [OP_STORE_F, value, OFS_RETURN],
    [OP_RETURN, OFS_RETURN],
  ]);
  return {
    data: p.build({ crc: CRC, entityfields: ENTITYFIELDS }),
    send,
    write,
  };
}

/** The hook builtin: SendEntity's body */
function sendEntityBuiltin() {
  const self = prGlobalStruct().self;
  const flags = qcvm.prGlobalsFloat[OFS_PARM1];
  calls.push([self, flags]);
  const bytes = plan(self, flags, qcvm.prGlobalsInt[OFS_PARM0]);
  qcvm.prGlobalsFloat[OFS_RETURN] = bytes === null ? 0 : 1;
  if (bytes !== null) {
    const buffer = svCsqcEntityBuffer();
    for (const b of bytes) msgWriteByte(buffer, b);
  }
}

interface CsqcServer {
  client: PlayerClient;
  progs: ReturnType<typeof csqcProgs>;
  edicts: Edict[];
}

/**
 * Loads the progs with `count` edicts and one client (edict 1), runs body and
 * puts the server back. Edicts from 2 are free to be CSQC entities, each in
 * leaf 0 (visible) unless a test moves it.
 */
function withCsqcServer(
  body: (server: CsqcServer) => void,
  { count = 8 } = {},
) {
  const savedSv = serverState.sv;
  const savedSvs = serverState.svs;
  const savedCrc = prProfile.headerCrc;
  const savedFields = Object.assign({}, sv);
  const savedMax = svs.maxclients;
  const savedClients = svs.clients;
  const savedStrings = qcvm.prStringsData;
  const savedBuiltins = qcvm.prBuiltins;
  plan = () => null;
  calls = [];
  prProfile.headerCrc = CRC;

  try {
    const progs = csqcProgs();
    prLoadProgs(progs.data);
    prInitBuiltins();
    qcvm.prBuiltins = qcvm.prBuiltins.slice();
    qcvm.prBuiltins[1] = sendEntityBuiltin;
    serverState.sv = sv;
    serverState.svs = svs;
    const edicts = prAllocEdicts(count, ENTITYFIELDS);
    sv.edicts = edicts;
    sv.numEdicts = count;
    sv.maxEdicts = count;
    sv.state = SS_ACTIVE;
    sv.time = 1;
    svs.maxclients = 1;
    const client = Object.assign(new Client(), { edict: edicts[1] });
    svs.clients = [client];
    for (let e = 2; e < count; e++) {
      const ent = edicts[e];
      ent.numLeafs = 1;
      ent.leafnums[0] = 0;
    }
    prSetStringsData(new Uint8Array([0x61, 0]));
    body({ client, progs, edicts });
  } finally {
    Object.assign(sv, savedFields);
    serverState.sv = savedSv;
    serverState.svs = savedSvs;
    svs.maxclients = savedMax;
    svs.clients = savedClients;
    prProfile.headerCrc = savedCrc;
    prSetStringsData(savedStrings);
    qcvm.prBuiltins = savedBuiltins;
    prExtfields.SendEntity = -1;
    prExtfields.SendFlags = -1;
    prExtfields.pvsflags = -1;
  }
}

function makeMsg(size = 1400) {
  const msg = new SizeBuf();
  msg.data = new Uint8Array(size);
  msg.maxsize = size;
  return msg;
}

/** Makes `edict` a CSQC entity: SendEntity set to send(), flags to `flags` */
function makeCsqc(progs: CsqcServer["progs"], edict: Edict, flags = 0) {
  edict._fieldAccessor.setInt32(SEND_ENTITY, progs.send.number);
  edict._fieldAccessor.setFloat(SEND_FLAGS, flags);
}

/** One datagram's CSQC part: snapshot (all in the PVS unless told), write */
function datagram(
  client: PlayerClient,
  pvs = new Uint8Array([1]),
  msg = makeMsg(),
) {
  svCsqcSnapshot(client, client.edict, pvs);
  svCsqcWriteEntities(client, msg);
  client.outgoingSequence++;
  return msg;
}

/** An entry of an svcdp_csqcentities list */
interface CsqcEntry {
  number: number;
  remove: boolean;
  bytes: number[];
}

/** The entries of an svcdp_csqcentities list */
function parse(msg: SizeBuf, trailing = false): CsqcEntry[] {
  const d = msg.data;
  const out: CsqcEntry[] = [];
  if (msg.cursize === 0) return out;
  assertEqual(d[0], svcdp_csqcentities, "svc");
  let p = 1;
  for (;;) {
    const word = d[p] | (d[p + 1] << 8);
    p += 2;
    if (word === 0) break;
    let number = word & 0x3fff;
    if ((word & CSQC_ENT_LONG) !== 0) number |= d[p++] << 14;
    if ((word & CSQC_ENT_REMOVE) !== 0) {
      out.push({ number, remove: true, bytes: [] });
      continue;
    }
    const length = d[p] | (d[p + 1] << 8);
    p += 2;
    out.push({
      number,
      remove: false,
      bytes: Array.from(d.subarray(p, p + length)),
    });
    p += length;
  }
  if (!trailing) assertEqual(p, msg.cursize, "the list ends the message");
  return out;
}

/** The SendFlags entity `num` has pending for a client that sent enablecsqc */
function pendingBits(client: Client, num: number): number {
  const { bits } = client.csqc;
  assertExists(bits, "no enablecsqc yet");
  return bits[num];
}

Deno.test("enablecsqc allocates the masks, and disablecsqc and a new level reset them", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    assert(!svCsqcActive(client), "off until enablecsqc");
    svCsqcEnable(client, true);
    assert(svCsqcActive(client), "on");
    makeCsqc(progs, edicts[2], 1);
    plan = () => [1];
    datagram(client);
    assert((pendingBits(client, 2) & SENDFLAG_PRESENT) !== 0, "present");

    // enabling again flags what it has to go out whole
    svCsqcEnable(client, true);
    assertEqual(
      pendingBits(client, 2) & SENDFLAG_USABLE,
      SENDFLAG_USABLE,
      "resend",
    );

    svCsqcEnable(client, false);
    assert(!svCsqcActive(client), "off");
    assertEqual(pendingBits(client, 2), 0, "mask cleared");
    svCsqcEnable(client, true);
    svCsqcReset(client);
    assert(!client.csqc.active, "a new level starts without it");
  });
});

Deno.test("a progs without the fields never takes a client's CSQC entities", () => {
  withCsqcServer(({ client }) => {
    svCsqcEnable(client, true);
    prExtfields.SendEntity = -1;
    assert(!svCsqcActive(client), "no SendEntity field");
  });
});

Deno.test("a new entity goes out whole, then only for the flags that change", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[3], 0);
    plan = (self, flags) => [self, flags & 0xff];

    let entries = parse(datagram(client));
    assertEqual(entries.length, 1, "sent");
    assertEqual(entries[0].number, 3, "number");
    assertEqual(calls[0][1], SENDFLAG_USABLE, "every bit for a new one");
    assertEqual(entries[0].bytes.join(), "3,255", "bytes");

    // nothing changed: SendEntity is not asked
    calls = [];
    entries = parse(datagram(client));
    assertEqual(entries.length, 0, "nothing");
    assertEqual(calls.length, 0, "SendEntity not called");

    edicts[3]._fieldAccessor.setFloat(SEND_FLAGS, 4);
    entries = parse(datagram(client));
    assertEqual(calls.length, 1, "called");
    assertEqual(calls[0][1], 4, "the changed flags");
    assertEqual(entries[0].bytes.join(), "3,4", "bytes");
  });
});

Deno.test("QuakeC's WriteByte to MSG_ENTITY writes the update", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    edicts[2]._fieldAccessor.setInt32(SEND_ENTITY, progs.write.number);
    edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 1);
    const entries = parse(datagram(client));
    assertEqual(entries[0].bytes.join(), "90", "the byte the program wrote");
  });
});

Deno.test("SendEntity runs with self and its caller's globals put back", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 1);
    plan = (_self, _flags, to) => {
      assertEqual(to, prEdictToProg(edicts[1]), "to is the client's edict");
      return [];
    };
    prGlobalStruct().self = 7;
    datagram(client);
    assertEqual(prGlobalStruct().self, 7, "self put back");
  });
});

Deno.test("an entity out of the PVS is removed once, and comes back whole", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => [9];
    assertEqual(parse(datagram(client)).length, 1, "sent");

    const outOfPvs = new Uint8Array([0]);
    let entries = parse(datagram(client, outOfPvs));
    assertEqual(entries.length, 1, "removed");
    assert(entries[0].remove && entries[0].number === 2, "a remove for 2");
    assertEqual(parse(datagram(client, outOfPvs)).length, 0, "once");

    calls = [];
    entries = parse(datagram(client));
    assertEqual(entries.length, 1, "sent again");
    assertEqual(calls[0][1], SENDFLAG_USABLE, "whole");
  });
});

Deno.test("PVSF_NOREMOVE keeps it, and PVSF_IGNOREPVS sends it out of the PVS", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    makeCsqc(progs, edicts[3], 0);
    edicts[2]._fieldAccessor.setFloat(PVS_FLAGS, PVSF_NOREMOVE);
    edicts[3]._fieldAccessor.setFloat(PVS_FLAGS, PVSF_IGNOREPVS);
    plan = () => [1];
    const outOfPvs = new Uint8Array([0]);
    let entries = parse(datagram(client, outOfPvs));
    assertEqual(
      entries.map((e) => e.number).join(),
      "3",
      "only the one that asks",
    );

    // 2 is seen, then goes out of sight: no remove
    datagram(client);
    entries = parse(datagram(client, outOfPvs));
    assertEqual(entries.length, 0, "not removed");
  });
});

Deno.test("a freed entity, and one whose SendEntity returns 0, are removed", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    makeCsqc(progs, edicts[3], 0);
    plan = () => [1];
    assertEqual(parse(datagram(client)).length, 2, "both");

    edicts[2].free = true;
    edicts[3]._fieldAccessor.setFloat(SEND_FLAGS, 1);
    plan = () => null;
    const entries = parse(datagram(client));
    assertEqual(
      entries.map((e) => (e.remove ? "-" : "+") + e.number).join(),
      "-2,-3",
      "removes",
    );
    assertEqual(parse(datagram(client)).length, 0, "and no more");
  });
});

Deno.test("an entity that declines is asked again at each datagram while it is new to the client", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => null;
    assertEqual(parse(datagram(client)).length, 0, "nothing to say");
    calls = [];
    datagram(client);
    assertEqual(
      calls.length,
      1,
      "asked with every bit again, as in Quakespasm-Spiked",
    );
    assertEqual(calls[0][1], SENDFLAG_USABLE, "bits");
  });
});

Deno.test("an entity number past 14 bits has a third byte", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    const e = 16385;
    makeCsqc(progs, edicts[e], 0);
    plan = () => [7];
    let entries = parse(datagram(client));
    assertEqual(entries[0].number, e, "number");

    edicts[e].free = true;
    entries = parse(datagram(client));
    assert(entries[0].remove && entries[0].number === e, "remove");
  }, { count: 16390 });
});

Deno.test("the flags of an unacknowledged frame go back, those of an acknowledged one don't", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => [1];
    datagram(client); // sequence 0: everything
    edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 2);
    datagram(client); // sequence 1: flag 2
    edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 0);

    // the client says it has sequence 1 only: sequence 0 was dropped
    svCsqcAck(client, 1);
    calls = [];
    datagram(client);
    assertEqual(calls.length, 1, "asked again");
    assertEqual(calls[0][1], SENDFLAG_USABLE, "for what sequence 0 carried");

    // sequence 2 is acknowledged: nothing is pending
    svCsqcAck(client, 2);
    calls = [];
    datagram(client);
    assertEqual(calls.length, 0, "quiet");
  });
});

Deno.test("a frame's flags go back when its slot comes round with no acknowledgement", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => [1];
    datagram(client); // sequence 0
    for (let i = 1; i < PE_UPDATE_BACKUP; i++) {
      client.outgoingSequence++; // frames with nothing to send
    }
    calls = [];
    datagram(client); // sequence 64, the same slot
    assertEqual(calls.length, 1, "asked again");
    assertEqual(calls[0][1], SENDFLAG_USABLE, "with what was lost");
  });
});

Deno.test("an acknowledgement of a stale, repeated or future sequence changes nothing", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => [1];
    datagram(client);
    datagram(client);
    svCsqcAck(client, 1);
    const before = pendingBits(client, 2);
    svCsqcAck(client, 1); // repeated
    svCsqcAck(client, 0); // stale
    assertEqual(client.csqc.lastAck, 1, "the last one read");
    svCsqcAck(client, client.outgoingSequence); // the frame being built
    svCsqcAck(client, client.outgoingSequence + 5); // from the future
    assertEqual(pendingBits(client, 2), before, "mask");
  });
});

Deno.test("updates past half the room wait for the next datagram, and one too big is dropped", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    for (let e = 2; e < 6; e++) makeCsqc(progs, edicts[e], 0);
    plan = () => new Array(30).fill(1); // 2 + 2 + 30 bytes each
    const msg = datagram(client, new Uint8Array([1]), makeMsg(100));
    const first = parse(msg).length;
    assert(first >= 1 && first < 4, `some fit, not all: ${first}`);
    assert(msg.cursize <= 50, "no more than half of the datagram");

    const second = parse(datagram(client, new Uint8Array([1]), makeMsg(100)));
    assert(second.length >= 1, "the rest come next");
    assertEqual(second[0].number, 2 + first, "from where it stopped");

    // an update that cannot fit in half a datagram never will
    plan = () => new Array(80).fill(1);
    makeCsqc(progs, edicts[7], 0);
    const big = parse(datagram(client, new Uint8Array([1]), makeMsg(100)));
    assert(!big.some((e) => e.number === 7), "dropped");
  });
});

Deno.test("an update larger than a short is dropped, not truncated", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    plan = () => new Array(70000).fill(1);
    const entries = parse(
      datagram(client, new Uint8Array([1]), makeMsg(200000)),
    );
    assertEqual(entries.length, 0, "dropped");
    const buffer = svCsqcEntityBuffer();
    assert(
      buffer.overflowed || buffer.cursize <= 0xffff,
      "the scratch overflowed",
    );
  });
});

Deno.test("a client that takes CSQC entities gets them as updates and not as packet entities", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    for (const e of [2, 3]) {
      edicts[e].v.modelindex = 1;
      edicts[e].v.model = 0;
    }
    makeCsqc(progs, edicts[2], 1);
    svs.clients[0] = client;
    const sent = (c: Client) => {
      c.frames[0].entities.numEntities = 0;
      svWriteEntitiesToClient(c, edicts[1], new Uint8Array([1]), makeMsg());
      return c.frames[0].entities.numEntities;
    };
    sv.modelPrecache = ["", "progs/a.mdl"];
    assertEqual(sent(client), 2, "as packet entities before enablecsqc");
    svCsqcEnable(client, true);
    assertEqual(sent(client), 1, "only the plain one after");
  });
});

Deno.test("PROTOCOL_ICARO's client skips the list by its lengths and reads on", async () => {
  const { clParseServerMessage } = await import(
    "../../src/client/net/parse/message.ts"
  );
  const net_framing = await import("../../src/net/framing.ts");
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    makeCsqc(progs, edicts[3], 0);
    plan = (self) => (self === 2 ? [1, 2, 3] : []);
    const msg = datagram(client);
    assertEqual(parse(msg).length, 2, "two updates");
    edicts[3].free = true;
    plan = () => null;
    const remove = datagram(client);
    assertEqual(parse(remove)[0].remove, true, "and a remove");

    for (const written of [msg, remove]) {
      const saved = {
        data: net_framing.netMessage.data,
        maxsize: net_framing.netMessage.maxsize,
        cursize: net_framing.netMessage.cursize,
      };
      const savedCommon = msgState.netMessage;
      try {
        msgState.netMessage = net_framing.netMessage;
        net_framing.netMessage.data = new Uint8Array(written.cursize + 2);
        net_framing.netMessage.maxsize = written.cursize + 2;
        szClear(net_framing.netMessage);
        net_framing.netMessage.data.set(
          written.data.subarray(0, written.cursize),
        );
        net_framing.netMessage.cursize = written.cursize;
        msgWriteByte(net_framing.netMessage, svc_nop);
        clParseServerMessage();
        assertEqual(
          msgState.msgReadCount,
          written.cursize + 1,
          "read the list and the message after it",
        );
      } finally {
        net_framing.netMessage.data = saved.data;
        net_framing.netMessage.maxsize = saved.maxsize;
        net_framing.netMessage.cursize = saved.cursize;
        msgState.netMessage = savedCommon;
      }
    }
  });
});

Deno.test("the client hands the server's updates and removes to CSQC's hooks, each with its own bytes", async () => {
  const { clParseServerMessage } = await import(
    "../../src/client/net/parse/message.ts"
  );
  const { clState } = await import("../../src/client/client_state.ts");
  const { msgReadByte } = await import("../../src/net/msg_read.ts");
  const net_framing = await import("../../src/net/framing.ts");
  const seen: [hook: string, ...values: number[]][] = [];
  const savedHooks = [clState.csqcEntUpdate, clState.csqcEntRemove];
  clState.csqcEntUpdate = (entnum) => {
    seen.push(["update", entnum, msgReadByte(), msgReadByte(), msgReadByte()]);
  };
  clState.csqcEntRemove = (entnum) => seen.push(["remove", entnum]);
  const savedCommon = msgState.netMessage;
  const saved = [
    net_framing.netMessage.data,
    net_framing.netMessage.maxsize,
    net_framing.netMessage.cursize,
  ] as const;
  const feed = (written: SizeBuf) => {
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(written.cursize + 1);
    net_framing.netMessage.maxsize = written.cursize + 1;
    net_framing.netMessage.data.set(written.data.subarray(0, written.cursize));
    net_framing.netMessage.cursize = written.cursize;
    net_framing.netMessage.data[written.cursize] = svc_nop;
    net_framing.netMessage.cursize++;
    msgBeginReading();
    clParseServerMessage();
    assertEqual(msgState.msgReadCount, written.cursize + 1, "read it all");
  };
  try {
    withCsqcServer(({ client, progs, edicts }) => {
      svCsqcEnable(client, true);
      makeCsqc(progs, edicts[2], 0);
      plan = () => [4, 5, 6];
      feed(datagram(client));
      edicts[2].free = true;
      plan = () => null;
      feed(datagram(client));
    });
  } finally {
    [clState.csqcEntUpdate, clState.csqcEntRemove] = savedHooks;
    msgState.netMessage = savedCommon;
    [
      net_framing.netMessage.data,
      net_framing.netMessage.maxsize,
      net_framing.netMessage.cursize,
    ] = saved;
  }
  assertEqual(
    JSON.stringify(seen),
    JSON.stringify([["update", 2, 4, 5, 6], ["remove", 2]]),
  );
});

/**
 * Runs svSendClientMessages for a spawned client over a fake net driver whose
 * canSendUnreliableMessage is `canSend()`. The world is one leaf with no
 * vis, so every entity is in the PVS. body gets the datagrams sent.
 */
async function withSendingServer(
  canSend: () => boolean,
  body: (server: CsqcServer & { sent: Uint8Array[]; send: () => void }) => void,
) {
  const net = await import("../../src/net/socket.ts");
  const { svSendClientMessages } = await import("../../src/server/datagram.ts");
  const { svCheckMovevars } = await import("../../src/server/signon.ts");
  const driverIndex = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[driverIndex];
  const savedPlayer = svUser.svPlayer;
  const savedWorld = sv.worldmodel;
  const savedPaused = sv.paused;
  const rd = sv.reliableDatagram;
  const savedRd = { data: rd.data, maxsize: rd.maxsize, cursize: rd.cursize };
  const sent: Uint8Array[] = [];
  net.netDrivers[driverIndex] = fakeNetDriver({
    canSendMessage: () => true,
    canSendUnreliableMessage: () => canSend(),
    qSendMessage: () => 1,
    sendUnreliableMessage(_sock, data) {
      sent.push(data.data.slice(0, data.cursize));
      return 1;
    },
  });
  try {
    withCsqcServer(({ client, progs, edicts }) => {
      sv.worldmodel = makeBrushModel({ root: { contents: -1 } });
      svUser.svPlayer = client.edict;
      prSetStringsData(new Uint8Array([0, 0])); // no weapon model to index
      sv.paused = true; // no rate budget to hold a datagram back
      rd.data = new Uint8Array(1024);
      rd.maxsize = 1024;
      rd.cursize = 0;
      svCheckMovevars(); // sync the snapshot so no _movevars is queued
      rd.cursize = 0;
      client.active = true;
      client.spawned = true;
      client.message.data = client.msgbuf;
      client.message.maxsize = client.msgbuf.length;
      client.netconnection = Object.assign(new net.NetSocket(), {
        driver: driverIndex,
      });
      client.edict.v.origin[0] = 0;
      body({ client, progs, edicts, sent, send: svSendClientMessages });
    });
  } finally {
    net.netDrivers[driverIndex] = savedDriver;
    svUser.svPlayer = savedPlayer;
    sv.worldmodel = savedWorld;
    sv.paused = savedPaused;
    rd.data = savedRd.data;
    rd.maxsize = savedRd.maxsize;
    rd.cursize = savedRd.cursize;
  }
}

/** The CSQC entries of a datagram, found by walking to svc 58 after svc_time */
function csqcEntries(datagramBytes: Uint8Array) {
  const at = datagramBytes.indexOf(svcdp_csqcentities, 5);
  if (at < 0) return [];
  const msg = makeMsg(datagramBytes.length);
  msg.data.set(datagramBytes.subarray(at));
  msg.cursize = datagramBytes.length - at;
  return parse(msg, true); // the packet entities follow the list
}

Deno.test("svSendClientMessages writes the CSQC entities and a choked frame keeps their flags", async () => {
  let canSend = true;
  await withSendingServer(
    () => canSend,
    ({ client, progs, edicts, sent, send }) => {
      svCsqcEnable(client, true);
      makeCsqc(progs, edicts[2], 0);
      plan = (self, flags) => [self, flags & 0xff];

      send();
      assertEqual(sent.length, 1, "a datagram went out");
      const first = csqcEntries(sent[0]);
      assertEqual(first.length, 1, "with the entity");
      assertEqual(first[0].number, 2, "its number");
      assertEqual(
        edicts[2]._fieldAccessor.getFloat(SEND_FLAGS),
        0,
        "SendFlags cleared once the frame is out",
      );
      // acknowledged, so nothing comes back
      svCsqcAck(client, (client.outgoingSequence - 1) & 0xff);

      // a change, and the transport is backed up
      edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 4);
      canSend = false;
      send();
      assertEqual(sent.length, 1, "nothing sent while choked");
      assertEqual(client.rate.chokecount, 1, "counted");
      assertEqual(
        edicts[2]._fieldAccessor.getFloat(SEND_FLAGS),
        0,
        "SendFlags cleared even so",
      );

      // the next datagram still carries the change
      canSend = true;
      send();
      assertEqual(sent.length, 2, "sent");
      const later = csqcEntries(sent[1]);
      assertEqual(later.length, 1, "the entity again");
      assertEqual(later[0].bytes.join(), "2,4", "for the flag it changed");
    },
  );
});

Deno.test("a client that acknowledges every second snapshot is sent each flag, and the resends stop", () => {
  withCsqcServer(({ client, progs, edicts }) => {
    svCsqcEnable(client, true);
    makeCsqc(progs, edicts[2], 0);
    const seen = new Set<number>();
    plan = (_self, flags) => {
      for (let b = 0; b < 8; b++) if ((flags & (1 << b)) !== 0) seen.add(b);
      return [1];
    };
    for (let i = 0; i < 24; i++) {
      edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 1 << (i % 8));
      const sequence = client.outgoingSequence;
      datagram(client);
      // every datagram arrives; only the even ones are acknowledged
      if ((sequence & 1) === 0) svCsqcAck(client, sequence & 0xff);
    }
    for (let b = 0; b < 8; b++) assert(seen.has(b), `flag ${b} was sent`);

    // from here nothing changes and every sequence is acknowledged
    edicts[2]._fieldAccessor.setFloat(SEND_FLAGS, 0);
    for (let i = 0; i < 4; i++) {
      const sequence = client.outgoingSequence;
      datagram(client);
      svCsqcAck(client, sequence & 0xff);
    }
    calls = [];
    datagram(client);
    assertEqual(calls.length, 0, "nothing left to resend");
  });
});

// clcfte_qcrequest: the client program's sendevent, run as CSEv_<name>_<types>

/** A CSEv_ function that ran, with its parms */
interface QcEvent {
  name: string;
  self: number;
  /** parm0 .. parm4 */
  ints: number[];
  /** the same words as floats, three to a parm */
  floats: number[];
}

/** The CSEv_ functions that ran */
let events: QcEvent[] = [];

/** A progs with four CSEv_ functions, each calling its own recording builtin */
function eventProgs() {
  const p = new ProgsWriter();
  p.field("SendEntity", ev_function, SEND_ENTITY);
  p.field("SendFlags", ev_float, SEND_FLAGS);
  p.field("pvsflags", ev_float, PVS_FLAGS);
  const names = ["CSEv_ping", "CSEv_say_s", "CSEv_mix_sfvei", "CSEv_big_u"];
  names.forEach((name, i) => {
    const hook = p.builtin("hook" + i, 1 + i);
    p.function(name, {}, () => [[OP_CALL0, hook], [OP_RETURN, OFS_RETURN]]);
  });
  return { data: p.build({ crc: CRC, entityfields: ENTITYFIELDS }), names };
}

function withEvents(
  body: (server: Pick<CsqcServer, "client" | "edicts">) => void,
) {
  withCsqcServer(({ client, edicts }) => {
    const progs = eventProgs();
    prLoadProgs(progs.data);
    prInitBuiltins();
    qcvm.prBuiltins = qcvm.prBuiltins.slice();
    events = [];
    progs.names.forEach((name, i) => {
      qcvm.prBuiltins[1 + i] = () => {
        const ints: number[] = [];
        for (let k = 0; k < 5; k++) {
          ints.push(qcvm.prGlobalsInt[OFS_PARM0 + k * 3]);
        }
        events.push({
          name,
          self: prGlobalStruct().self,
          ints,
          floats: Array.from(
            qcvm.prGlobalsFloat.subarray(OFS_PARM0, OFS_PARM0 + 15),
          ),
        });
      };
    });
    prSetStringsData(new Uint8Array(4096));
    client.spawned = true;
    body({ client, edicts });
  });
}

/** Reads a request written by `write` as the server does; its result */
function readRequest(client: Client, write: (msg: SizeBuf) => void) {
  const msg = makeMsg(512);
  write(msg);
  const saved = msgState.netMessage;
  msgState.netMessage = msg;
  try {
    msgBeginReading();
    const ok = svReadQcRequest(client);
    return { ok, read: msgState.msgReadCount, size: msg.cursize };
  } finally {
    msgState.netMessage = saved;
  }
}

Deno.test("a qcrequest runs CSEv_<name>_<types> with the client as self and its arguments in the parms", () => {
  withEvents(({ client, edicts }) => {
    const r = readRequest(client, (m) => {
      msgWriteByte(m, ev_string);
      msgWriteString(m, "hi");
      msgWriteByte(m, ev_float);
      msgWriteFloat(m, 2.5);
      msgWriteByte(m, ev_vector);
      msgWriteFloat(m, 1);
      msgWriteFloat(m, 2);
      msgWriteFloat(m, 3);
      msgWriteByte(m, ev_entity);
      msgWriteShort(m, 3);
      msgWriteByte(m, ev_ext_integer);
      msgWriteLong(m, -7);
      msgWriteByte(m, ev_void);
      msgWriteString(m, "mix");
    });
    assert(r.ok, "accepted");
    assertEqual(r.read, r.size, "read it whole");
    assertEqual(events.length, 1, "one event");
    const e = events[0];
    assertEqual(e.name, "CSEv_mix_sfvei", "the name and types");
    assertEqual(e.self, prEdictToProg(client.edict), "self is the client");
    assertEqual(prGetString(e.ints[0]), "hi", "string");
    assertEqual(e.floats[3], 2.5, "float");
    assertEqual(e.floats.slice(6, 9).join(), "1,2,3", "vector");
    assertEqual(e.ints[3], prEdictToProg(edicts[3]), "entity");
    assertEqual(e.ints[4], -7, "integer");
  });
});

Deno.test("a qcrequest with no arguments runs CSEv_<name>, and a uint32 one its u function", () => {
  withEvents(({ client }) => {
    assert(
      readRequest(client, (m) => {
        msgWriteByte(m, ev_void);
        msgWriteString(m, "ping");
      }).ok,
      "no arguments",
    );
    assert(
      readRequest(client, (m) => {
        msgWriteByte(m, QCREQUEST_UINT32);
        msgWriteLong(m, 0x7fffffff);
        msgWriteByte(m, ev_void);
        msgWriteString(m, "big");
      }).ok,
      "uint32",
    );
    assertEqual(events.map((e) => e.name).join(), "CSEv_ping,CSEv_big_u");
    assertEqual(events[1].ints[0], 0x7fffffff, "the value");
  });
});

Deno.test("a qcrequest the progs has no function for tells the client and is read whole", () => {
  withEvents(({ client }) => {
    client.message = makeMsg(512);
    const r = readRequest(client, (m) => {
      msgWriteByte(m, ev_float);
      msgWriteFloat(m, 1);
      msgWriteByte(m, ev_void);
      msgWriteString(m, "nothing");
    });
    assert(r.ok && r.read === r.size, "read whole, not a bad client");
    assertEqual(events.length, 0, "nothing ran");
    assert(client.message.cursize > 0, "the client was told");
  });
});

Deno.test("a qcrequest from a client not yet spawned is read and dropped", () => {
  withEvents(({ client }) => {
    client.spawned = false;
    const r = readRequest(client, (m) => {
      msgWriteByte(m, ev_string);
      msgWriteString(m, "x");
      msgWriteByte(m, ev_void);
      msgWriteString(m, "say");
    });
    assert(r.ok && r.read === r.size, "the stream stays in step");
    assertEqual(events.length, 0, "nothing ran");
  });
});

Deno.test("a bad entity number in a qcrequest is the world, and a bad request is false", () => {
  withEvents(({ client, edicts }) => {
    readRequest(client, (m) => {
      msgWriteByte(m, ev_string);
      msgWriteString(m, "");
      msgWriteByte(m, ev_float);
      msgWriteFloat(m, 0);
      msgWriteByte(m, ev_vector);
      for (let i = 0; i < 3; i++) msgWriteFloat(m, 0);
      msgWriteByte(m, ev_entity);
      msgWriteShort(m, 9999);
      msgWriteByte(m, ev_ext_integer);
      msgWriteLong(m, 0);
      msgWriteByte(m, ev_void);
      msgWriteString(m, "mix");
    });
    assertEqual(events[0].ints[3], prEdictToProg(edicts[0]), "the world");

    const bad = (write: (msg: SizeBuf) => void) =>
      readRequest(client, write).ok;
    assertEqual(
      bad((m) => {
        msgWriteByte(m, 77);
        msgWriteString(m, "x");
      }),
      false,
      "an unknown type",
    );
    assertEqual(
      bad((m) => {
        for (let i = 0; i < 8; i++) {
          msgWriteByte(m, ev_float);
          msgWriteFloat(m, 0);
        }
        msgWriteByte(m, ev_void);
        msgWriteString(m, "x");
      }),
      false,
      "eight arguments",
    );
    assertEqual(
      bad((m) => {
        msgWriteByte(m, ev_float);
        msgWriteByte(m, 0);
      }),
      false,
      "truncated",
    );
    assertEqual(
      bad((m) => msgWriteByte(m, ev_void)),
      false,
      "no name",
    );
  });
});

// ICARO_EXT_PACKET: the client program's sendpacket, for the server progs'
// SV_ParseConnectionlessPacket(sender, body)

/** What the hook was called with */
let packets: [self: number, sender: string, body: string][] = [];

function withPacketHook(
  hook: boolean,
  body: (server: Pick<CsqcServer, "client">) => void,
) {
  withCsqcServer(({ client }) => {
    const p = new ProgsWriter();
    p.field("SendEntity", ev_function, SEND_ENTITY);
    p.field("SendFlags", ev_float, SEND_FLAGS);
    p.field("pvsflags", ev_float, PVS_FLAGS);
    const record = p.builtin("record", 1);
    if (hook) {
      p.function("SV_ParseConnectionlessPacket", {}, () => [
        [OP_CALL0, record],
        [OP_RETURN, OFS_RETURN],
      ]);
    }
    prLoadProgs(p.build({ crc: CRC, entityfields: ENTITYFIELDS }));
    prInitBuiltins();
    qcvm.prBuiltins = qcvm.prBuiltins.slice();
    packets = [];
    qcvm.prBuiltins[1] = () => {
      packets.push([
        prGlobalStruct().self,
        prGetString(qcvm.prGlobalsInt[OFS_PARM0]),
        prGetString(qcvm.prGlobalsInt[OFS_PARM0 + 3]),
      ]);
      qcvm.prGlobalsFloat[OFS_RETURN] = 1;
    };
    prSetStringsData(new Uint8Array(8192));
    qcvm.prStringTempindex = 0;
    const saved = prExtfuncs.SV_ParseConnectionlessPacket;
    prExtfuncs.SV_ParseConnectionlessPacket = hook ?
      edFindFunctionIndex("SV_ParseConnectionlessPacket") :
      0;
    client.spawned = true;
    client.netconnection = Object.assign(new net.NetSocket(), {
      address: "10.0.0.7:4455",
    });
    try {
      body({ client });
    } finally {
      prExtfuncs.SV_ParseConnectionlessPacket = saved;
    }
  });
}

Deno.test("a packet runs SV_ParseConnectionlessPacket with the client as self and its address as the sender", () => {
  withPacketHook(true, ({ client }) => {
    assert(svParsePacket(client, "getinfo \xe9", 10), "the progs took it");
    assertEqual(packets.length, 1);
    assertEqual(packets[0][0], prEdictToProg(client.edict), "self");
    assertEqual(packets[0][1], "10.0.0.7:4455", "sender");
    assertEqual(packets[0][2], "getinfo \xe9", "body");
  });
});

Deno.test("a packet is dropped with no hook or for a client that isn't spawned", () => {
  withPacketHook(false, ({ client }) => {
    assert(svParsePacket(client, "x", 10) === false, "no hook");
    assertEqual(packets.length, 0);
  });
  withPacketHook(true, ({ client }) => {
    client.spawned = false;
    assert(svParsePacket(client, "x", 10) === false, "not spawned");
    assertEqual(packets.length, 0);
  });
});

Deno.test("packets are limited to 10 a second with a burst of 10, per client", () => {
  withPacketHook(true, ({ client }) => {
    for (let i = 0; i < 25; i++) svParsePacket(client, "x", 100);
    assertEqual(packets.length, 10, "the burst, and no more at once");

    // a second later the bucket has refilled by the rate
    for (let i = 0; i < 25; i++) svParsePacket(client, "x", 100.5);
    assertEqual(packets.length, 15, "half a second is five more");

    const other = new Client();
    other.edict = client.edict;
    other.spawned = true;
    svParsePacket(other, "x", 100.5);
    assertEqual(packets.length, 16, "another client has its own bucket");
  });
});

/**
 * Runs svReadClientMessage over one reliable message of `bytes` from `client`,
 * as a transport delivers it
 */
function readMessage(client: Client, bytes: Uint8Array) {
  const driver = net.MAX_NET_DRIVERS - 1;
  const sock = new net.NetSocket();
  sock.disconnected = false;
  sock.driver = driver;
  sock.lastMessageTime = Infinity;
  sock.address = "10.0.0.7:4455";
  client.netconnection = sock;
  client.active = true;
  const savedDriver = net.netDrivers[driver];
  const savedData = net_framing.netMessage.data;
  const savedMaxsize = net_framing.netMessage.maxsize;
  const savedPlayer = svUser.svPlayer;
  let given = false;
  net.netDrivers[driver] = fakeNetDriver({
    qGetMessage() {
      if (given) return 0;
      given = true;
      szClear(net_framing.netMessage);
      szWrite(net_framing.netMessage, bytes, bytes.length);
      return 1;
    },
  });
  net_framing.netMessage.data = new Uint8Array(2048);
  net_framing.netMessage.maxsize = 2048;
  try {
    return svReadClientMessage(client);
  } finally {
    svUser.svPlayer = savedPlayer;
    net_framing.netMessage.data = savedData;
    net_framing.netMessage.maxsize = savedMaxsize;
    net.netDrivers[driver] = savedDriver;
  }
}

/** A clc_icaro_ext ICARO_EXT_PACKET of `body` (one byte a char), then clc_nop */
function packetMessage(body: string) {
  return Uint8Array.of(
    clc_icaro_ext,
    ICARO_EXT_PACKET & 0xff,
    ICARO_EXT_PACKET >> 8,
    body.length & 0xff,
    body.length >> 8,
    ...Array.from(body, (c) => c.charCodeAt(0)),
    clc_nop,
  );
}

Deno.test("a packet read from a message gives the progs each byte as its char, 0x80 to 0xff too", () => {
  withPacketHook(true, ({ client }) => {
    let all = "";
    for (let i = 1; i < 256; i++) all += String.fromCharCode(i);
    assert(readMessage(client, packetMessage(all)), "client kept");
    assertEqual(packets.length, 1);
    assertEqual(packets[0][2], all, "body");
  });
});

Deno.test("a packet that will be refused is skipped without its body being built, and the message goes on", () => {
  withPacketHook(true, ({ client }) => {
    client.rate.packetTokens = 0;
    client.rate.packetTime = netState.netTime;
    const body = "x".repeat(1023);
    assert(readMessage(client, packetMessage(body)), "no tokens: kept");
    client.spawned = false;
    client.rate.packetTokens = 5;
    assert(readMessage(client, packetMessage(body)), "unspawned: kept");
    assertEqual(packets.length, 0, "the progs were never called");
    assertEqual(client.rate.packetTokens, 5, "a refused packet costs no token");
  });
  withPacketHook(false, ({ client }) => {
    assert(readMessage(client, packetMessage("x")), "no hook: kept");
  });
});
