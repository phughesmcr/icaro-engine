// client_data.ts: svc_clientdata.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import {
  msgBeginReading,
  msgReadByte,
  msgReadLong,
  msgReadShort,
  msgState,
} from "../../src/net/msg_read.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { SizeBuf, szAlloc } from "../../src/net/sizebuf.ts";
import { Edict } from "../../src/vm/edict_mem.ts";
import { progsDeps, qcvm } from "../../src/vm/progs.ts";
import {
  DEFAULT_VIEWHEIGHT,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_ITEMS,
  SU_NAILS2,
  SU_ROCKETS2,
  SU_SHELLS2,
  SU_WEAPON,
  svc_clientdata,
} from "../../src/games/shared/protocol.ts";
import { sv, svUser } from "../../src/server/state.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { prExtfields } from "../../src/vm/edict.ts";
import { svWriteClientdataToMessage } from "../../src/server/client_data.ts";
import { msgWriteByte } from "../../src/net/msg_write.ts";
import { serverState } from "../support/server_state.ts";
await import("../support/server_calls.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");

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

Deno.test("SV_WriteClientdataToMessage writes the game module's svc_clientdata", () => {
  const oldGame = serverState.game;
  const oldPlayer = svUser.svPlayer;
  const ent = new Edict(1, 105);
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  try {
    serverState.game = {
      ...quakeGame,
      writeClientdata: (_ent, out) => msgWriteByte(out, 0x5a),
    };
    svUser.svPlayer = ent;
    svWriteClientdataToMessage(ent, msg);
    assertEqual(msg.cursize, 1, "only the module's writer");
    assertEqual(msg.data[0], 0x5a, "the module's byte");
  } finally {
    serverState.game = oldGame;
    svUser.svPlayer = oldPlayer;
  }
});

// Reads the svc_clientdata of an entity with no view height, punch or velocity
// as the client does (FitzQuake's layout, Icaro's short weapon model), and
// the end of the message; returns the stats the way clParseClientdata sums them
function readClientdata(ent) {
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  svUser.svPlayer = ent;
  svWriteClientdataToMessage(ent, msg);
  const old = msgState.netMessage;
  msgState.netMessage = msg;
  try {
    msgBeginReading();
    assertEqual(msgReadByte(), svc_clientdata, "clientdata opcode");
    let bits = msgReadShort() & 0xFFFF;
    if (bits & SU_EXTEND1) bits |= msgReadByte() << 16;
    const d = {};
    msgReadLong(); // items
    d.armor = bits & SU_ARMOR ? msgReadByte() : 0;
    msgReadShort(); // weapon model
    msgReadShort(); // health
    d.ammo = msgReadByte();
    d.shells = msgReadByte();
    d.nails = msgReadByte();
    d.rockets = msgReadByte();
    d.cells = msgReadByte();
    d.weapon = msgReadByte();
    if (bits & SU_ARMOR2) d.armor |= msgReadByte() << 8;
    if (bits & SU_AMMO2) d.ammo |= msgReadByte() << 8;
    if (bits & SU_SHELLS2) d.shells |= msgReadByte() << 8;
    if (bits & SU_NAILS2) d.nails |= msgReadByte() << 8;
    if (bits & SU_ROCKETS2) d.rockets |= msgReadByte() << 8;
    if (bits & SU_CELLS2) d.cells |= msgReadByte() << 8;
    assertEqual(msgState.msgBadRead, false, "no read past the end");
    assertEqual(
      msg.cursize,
      msgState.msgReadCount,
      "the message is read to its end",
    );
    return d;
  } finally {
    msgState.netMessage = old;
  }
}

Deno.test("SV_WriteClientdataToMessage carries ammo and armour above 255, in FitzQuake's high bytes", () => {
  const ent = new Edict(1, 105);
  const oldPlayer = svUser.svPlayer;
  const oldMission = comArgsState.missionPack;
  try {
    comArgsState.missionPack = false;
    ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;
    ent.v.armorvalue = 250;
    ent.v.currentammo = 70000; // more than a short holds
    ent.v.ammo_shells = 300;
    ent.v.ammo_nails = 255;
    ent.v.ammo_rockets = 256;
    ent.v.ammo_cells = -4;
    ent.v.weapon = 4;
    const d = readClientdata(ent);
    assertEqual(d.armor, 250, "armour");
    assertEqual(d.ammo, 65535, "ammo past 65535 stops there");
    assertEqual(d.shells, 300, "shells");
    assertEqual(d.nails, 255, "nails");
    assertEqual(d.rockets, 256, "rockets");
    assertEqual(d.cells, 0, "negative cells");
    assertEqual(d.weapon, 4, "weapon");
    ent.v.armorvalue = 0;
    ent.v.ammo_shells = 20;
    assertEqual(readClientdata(ent).shells, 20, "a small count");
  } finally {
    comArgsState.missionPack = oldMission;
    svUser.svPlayer = oldPlayer;
  }
});

Deno.test("SV_WriteClientdataToMessage always sends a mission pack's weapon byte", () => {
  const ent = new Edict(1, 105);
  const oldPlayer = svUser.svPlayer;
  const oldMission = comArgsState.missionPack;
  try {
    comArgsState.missionPack = true;
    ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;
    ent.v.ammo_shells = 7;
    ent.v.ammo_cells = 9;
    ent.v.weapon = 4096; // a bit: its number goes
    assertEqual(readClientdata(ent).weapon, 12, "the bit's number");
    ent.v.weapon = 0; // none: a byte still goes, and the shells follow it
    const d = readClientdata(ent);
    assertEqual(d.weapon, 255, "no weapon");
    assertEqual(d.shells, 7, "shells, not shifted");
    assertEqual(d.cells, 9, "cells, not shifted");
  } finally {
    comArgsState.missionPack = oldMission;
    svUser.svPlayer = oldPlayer;
  }
});
