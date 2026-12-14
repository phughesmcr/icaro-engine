// client_data.ts: svc_clientdata.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { SizeBuf, szAlloc } from "../../src/net/sizebuf.ts";
import { Edict, progsDeps } from "../../src/vm/progs.ts";
import {
  DEFAULT_VIEWHEIGHT,
  SU_ITEMS,
  SU_WEAPON,
  svc_clientdata,
} from "../../src/games/shared/protocol.ts";
import { sv, svUser } from "../../src/server/state.ts";
import { prAllocEdicts, prExtfields } from "../../src/vm/edict.ts";
import { svWriteClientdataToMessage } from "../../src/server/client_data.ts";
import { serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
await import("../support/server_calls.ts");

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
