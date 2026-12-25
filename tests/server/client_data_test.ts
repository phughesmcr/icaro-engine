// client_data.ts: svc_clientdata.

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
  SU_ACTIVEWEAPON,
  SU_AMMO,
  SU_ARMOR,
  SU_CELLS,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_HEALTH,
  SU_ICARO_KNOWN,
  SU_ICARO_WEAPONALPHA,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
  SU_NAILS,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_ROCKETS,
  SU_SHELLS,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPONFRAME,
  svc_clientdata,
  svc_damage,
} from "../../src/games/shared/protocol.ts";
import { type Client, sv, svUser } from "../../src/server/state.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { prExtfields } from "../../src/vm/edict.ts";
import { svWriteClientdataToMessage } from "../../src/server/client_data.ts";
import { msgWriteByte } from "../../src/net/msg_write.ts";
import {
  CD_HEALTH,
  CD_SHELLS,
  QUAKE_CLIENTDATA_FIELDS,
} from "../../src/net/protocol/snapshot_state.ts";
import { newServer, serverState } from "../support/server_state.ts";
import { makeClient, withSavedServer } from "../support/sv_client_fixtures.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import type { SvWorldHooks } from "../../src/sim/world.ts";
import { FL_ONGROUND } from "../../src/sim/edict_constants.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
await import("../support/server_calls.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");

function writeAndReadItems(ent: Edict) {
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  svUser.svPlayer = ent;
  svWriteClientdataToMessage(ent, msg);

  const view = new DataView(msg.data.buffer, msg.data.byteOffset, msg.cursize);
  assertEqual(msg.data[0], svc_clientdata, "clientdata opcode");
  // revision 21: only what differs from the defaults
  assertEqual(view.getUint16(1, true), SU_ITEMS, "clientdata bits");
  assertEqual(msg.cursize, 7, "clientdata packet size");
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
    qcvm.prGlobalStruct = Object.assign(zeroedGlobals(), {
      serverflags: 5,
    });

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
  const errors: string[] = [];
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

/** What a field reads as with no base */
const CLIENTDATA_DEFAULTS = {
  viewheight: DEFAULT_VIEWHEIGHT,
  idealpitch: 0,
  punch: [0, 0, 0],
  velocity: [0, 0, 0],
  health: 0,
  items: 0,
  weaponframe: 0,
  armor: 0,
  weaponmodel: 0,
  ammo: 0,
  shells: 0,
  nails: 0,
  rockets: 0,
  cells: 0,
  weapon: 0,
  alpha: 0,
};

// Reads an svc_clientdata in the quake profile's revision 21 layout as the
// client does, each field from `from` where its bit is clear, and the end of
// the message
function decodeClientdata(msg: SizeBuf, from = CLIENTDATA_DEFAULTS) {
  const old = msgState.netMessage;
  msgState.netMessage = msg;
  try {
    msgBeginReading();
    assertEqual(msgReadByte(), svc_clientdata, "clientdata opcode");
    let bits = msgReadShort() & 0xFFFF;
    if (bits & SU_EXTEND1) bits |= msgReadByte() << 16;
    if (bits & SU_EXTEND2) bits |= msgReadByte() << 24;
    assertEqual(bits & ~SU_ICARO_KNOWN, 0, "only known bits");
    const char = () => (msgReadByte() << 24) >> 24;
    const short = () => msgReadShort() & 0xFFFF;
    // in the order they are sent
    const d = {
      bits,
      viewheight: bits & SU_VIEWHEIGHT ? char() : from.viewheight,
      idealpitch: bits & SU_IDEALPITCH ? char() : from.idealpitch,
      punch: [0, 1, 2].map((i) =>
        bits & (SU_PUNCH1 << i) ? char() : from.punch[i]
      ),
      velocity: [0, 1, 2].map((i) =>
        bits & (SU_VELOCITY1 << i) ? char() : from.velocity[i]
      ),
      health: bits & SU_HEALTH ? msgReadShort() : from.health,
      items: bits & SU_ITEMS ? msgReadLong() : from.items,
      onground: (bits & SU_ONGROUND) !== 0,
      inwater: (bits & SU_INWATER) !== 0,
      weaponframe: bits & SU_WEAPONFRAME ? short() : from.weaponframe,
      armor: bits & SU_ARMOR ? short() : from.armor,
      weaponmodel: bits & SU_WEAPON ? short() : from.weaponmodel,
      ammo: bits & SU_AMMO ? short() : from.ammo,
      shells: bits & SU_SHELLS ? short() : from.shells,
      nails: bits & SU_NAILS ? short() : from.nails,
      rockets: bits & SU_ROCKETS ? short() : from.rockets,
      cells: bits & SU_CELLS ? short() : from.cells,
      weapon: bits & SU_ACTIVEWEAPON ? msgReadLong() : from.weapon,
      alpha: bits & SU_ICARO_WEAPONALPHA ? msgReadByte() : from.alpha,
    };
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

// Writes an entity's svc_clientdata from no base and reads it back
function readClientdata(ent: Edict) {
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  svUser.svPlayer = ent;
  svWriteClientdataToMessage(ent, msg);
  return decodeClientdata(msg);
}

Deno.test("SV_WriteClientdataToMessage carries ammo and armour above 255 as shorts", () => {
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
    assertEqual(d.weapon, 4, "weapon");
    // a value past a byte (Alkaline's, the axe's 4096) arrives whole
    ent.v.weapon = 4096;
    assertEqual(readClientdata(ent).weapon, 4096, "the axe, whole");
    ent.v.weapon = 4;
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

Deno.test("SV_WriteClientdataToMessage sends a mission pack's weapon whole too, and none as 0", () => {
  const ent = new Edict(1, 105);
  const oldPlayer = svUser.svPlayer;
  const oldMission = comArgsState.missionPack;
  try {
    comArgsState.missionPack = true;
    ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;
    ent.v.ammo_shells = 7;
    ent.v.ammo_cells = 9;
    ent.v.weapon = 4096; // the bit itself, not its number
    assertEqual(readClientdata(ent).weapon, 4096, "the value");
    ent.v.weapon = 0; // none
    const d = readClientdata(ent);
    assertEqual(d.weapon, 0, "no weapon");
    assertEqual(d.shells, 7, "shells, not shifted");
    assertEqual(d.cells, 9, "cells, not shifted");
  } finally {
    comArgsState.missionPack = oldMission;
    svUser.svPlayer = oldPlayer;
  }
});

Deno.test("svc_clientdata is a delta from the base's client data, and its record is what it wrote", () => {
  const ent = new Edict(1, 105);
  const oldPlayer = svUser.svPlayer;
  const oldMission = comArgsState.missionPack;
  try {
    comArgsState.missionPack = false;
    svUser.svPlayer = ent;
    ent.v.view_ofs[2] = DEFAULT_VIEWHEIGHT;
    ent.v.health = 100;
    ent.v.ammo_shells = 25;
    ent.v.velocity[0] = 320;
    ent.v.flags = 512; // FL_ONGROUND
    const base = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
    const full = new SizeBuf();
    szAlloc(full, 64);
    svWriteClientdataToMessage(ent, full, false, null, base);
    const first = decodeClientdata(full);
    assertEqual(first.health, 100, "health from the defaults");
    assertEqual(first.velocity[0], 20, "velocity / 16");
    assertEqual(base[CD_HEALTH], 100, "the record keeps the health");
    assertEqual(base[CD_SHELLS], 25, "and the shells");

    // nothing changed: the svc and the bits, which carry SU_ONGROUND
    const to = new Int32Array(QUAKE_CLIENTDATA_FIELDS);
    const same = new SizeBuf();
    szAlloc(same, 64);
    svWriteClientdataToMessage(ent, same, false, base, to);
    assertEqual(same.cursize, 3, "an unchanged state is 3 bytes");
    assertEqual(decodeClientdata(same, first).onground, true, "on the ground");
    assertEqual(
      JSON.stringify([...to]),
      JSON.stringify([...base]),
      "the record repeats the base",
    );

    // a value that goes back to its default is sent: it differs from the base
    ent.v.health = 0;
    ent.v.velocity[0] = 0;
    ent.v.flags = 0;
    const back = new SizeBuf();
    szAlloc(back, 64);
    svWriteClientdataToMessage(ent, back, false, base, to);
    const d = decodeClientdata(back, first);
    assertEqual(d.bits, SU_HEALTH | SU_VELOCITY1, "health and velocity");
    assertEqual(d.health, 0, "health 0");
    assertEqual(d.velocity[0], 0, "velocity 0");
    assertEqual(d.shells, 25, "the shells are the base's");
    assertEqual(d.onground, false, "off the ground");
  } finally {
    comArgsState.missionPack = oldMission;
    svUser.svPlayer = oldPlayer;
  }
});

/** Runs fn with the one player of a server, and its client */
function withPlayer(
  fn: (ent: Edict, client: Client) => void,
  phys: SvWorldHooks = {},
) {
  withSavedServer(() => {
    const edicts = prAllocEdicts(2, 105);
    const [, ent] = edicts;
    serverState.sv = newServer({ maxEdicts: 2, numEdicts: 2, edicts });
    const client = makeClient({ edict: ent });
    const restore = SV_TestState({
      svs: { maxclients: 1, clients: [client] },
      globals: zeroedGlobals(),
      player: ent,
      phys,
    });
    try {
      fn(ent, client);
    } finally {
      restore();
    }
  });
}

/** The first byte of ent's client data message */
function firstByte(ent: Edict) {
  const msg = new SizeBuf();
  szAlloc(msg, 64);
  svWriteClientdataToMessage(ent, msg);
  return msg.data[0];
}

// WinQuake sv_main.c SV_WriteClientdataToMessage
Deno.test("damage is sent once", () => {
  withPlayer((ent) => {
    ent.v.dmg_take = 10;
    ent.v.dmg_save = 5;
    assertEqual(firstByte(ent), svc_damage, "the hit");
    assertEqual(firstByte(ent), svc_clientdata, "then none");
  });
});

Deno.test("a fixangle is numbered as a turn of its client", () => {
  withPlayer((ent, client) => {
    ent.v.fixangle = 1;
    ent.v.angles[1] = 90;
    firstByte(ent);
    assertEqual(client.teleport.count, 1, "turns");
  });
});

// WinQuake sv_user.c SV_SetIdealPitch, which SV_WriteClientdataToMessage calls
Deno.test("client data sets the ideal pitch, 0 on a level floor", () => {
  withPlayer((ent) => {
    ent.v.flags = FL_ONGROUND;
    ent.v.idealpitch = 5;
    firstByte(ent);
    assertEqual(ent.v.idealpitch, 0, "ideal pitch");
  }, {
    svMoveInto: (_world, _start, _mins, _maxs, _end, _type, _ent, trace) =>
      Object.assign(trace, { allsolid: false, fraction: 0.5 }),
  });
});
