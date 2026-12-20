// signon.ts: the movevars.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { SizeBuf, szClear } from "../../src/net/sizebuf.ts";
import { svc_stufftext } from "../../src/games/shared/protocol.ts";
import { Client, sv } from "../../src/server/state.ts";
import { assertEquals, assertNotEquals } from "@std/assert";

import {
  sv_gameplayfix_maxvelocitylength,
  sv_maxvelocity,
} from "../../src/sim/phys_cvars.ts";

import { svCheckMovevars } from "../../src/server/signon.ts";
import {
  sv_altnoclip,
  sv_edgefriction,
  sv_waterfriction,
} from "../../src/sim/server_cvars.ts";
await import("../support/server_calls.ts");

// _movevars carries sv_waterfriction as arg 9 and edgefriction, sv_maxvelocity
// and sv_altnoclip as args 11 to 13, and svCheckMovevars re-sends it when any
// of them changes.
function stufftextOf(msg) {
  assert(
    msg.cursize > 0 && msg.data[0] === svc_stufftext,
    "expected a stufftext",
  );
  return new TextDecoder().decode(msg.data.subarray(1, msg.cursize - 1));
}

const MOVEVARS_ARGS = [
  [sv_waterfriction, 9, 4],
  [sv_edgefriction, 11, 3],
  [sv_maxvelocity, 12, 1500],
  [sv_altnoclip, 13, 1],
];

Deno.test("SV_CheckMovevars re-sends when a sv_gameplayfix_* movement option changes", () => {
  const msg = sv.reliableDatagram;
  const oldData = msg.data, oldMax = msg.maxsize;
  const old = sv_gameplayfix_maxvelocitylength.value;
  try {
    msg.data = new Uint8Array(1024);
    msg.maxsize = 1024;
    svCheckMovevars();
    szClear(msg);

    sv_gameplayfix_maxvelocitylength.value = 1;
    svCheckMovevars();
    const args = stufftextOf(msg).trim().split(" ");
    assertEqual(args.length, 16, "the mask and pm_bunnyspeedcap are 14 and 15");
    assertEqual(args[14], "1", "NQFIX_MAXVELOCITY_LENGTH");
    szClear(msg);

    sv_gameplayfix_maxvelocitylength.value = 0;
    svCheckMovevars();
    const off = stufftextOf(msg).trim().split(" ");
    assertEqual(off.length, 14, "off again: the original 13 arguments");
  } finally {
    sv_gameplayfix_maxvelocitylength.value = old;
    svCheckMovevars();
    szClear(msg);
    msg.data = oldData;
    msg.maxsize = oldMax;
  }
});

Deno.test("SV_CheckMovevars re-sends on a sv_waterfriction, edgefriction, sv_maxvelocity or sv_altnoclip change", () => {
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

Deno.test("_movevars sends the water drag clients predict as arg 16, and svCheckMovevars re-sends it when detection or sv_predict_waterdrag changes it", async () => {
  const { sv_predict_waterdrag } = await import(
    "../../src/sim/server_cvars.ts"
  );
  const { svPmoveLevel } = await import("../../src/server/pmove_driver.ts");
  const msg = sv.reliableDatagram;
  const oldData = msg.data, oldMax = msg.maxsize;
  const old = [sv_predict_waterdrag.value, svPmoveLevel.waterdrag];
  const sent = () => {
    const args = stufftextOf(msg).trim().split(" ");
    szClear(msg);
    return args;
  };
  try {
    msg.data = new Uint8Array(1024);
    msg.maxsize = 1024;
    sv_predict_waterdrag.value = -1;
    svPmoveLevel.waterdrag = false;
    svCheckMovevars();
    szClear(msg);

    svPmoveLevel.waterdrag = true; // a pmove step saw id1's drag
    svCheckMovevars();
    let args = sent();
    assertEqual(args.length, 17, "the mask, pm_bunnyspeedcap and the drag");
    assertEqual(args.slice(14).join(), "0,0,0.8", "detected");

    sv_predict_waterdrag.value = 0;
    svCheckMovevars();
    assertEqual(sent().length, 14, "never: the drag is left off");

    svPmoveLevel.waterdrag = false;
    sv_predict_waterdrag.value = 1;
    svCheckMovevars();
    args = sent();
    assertEqual(args[16], "0.8", "always, undetected");

    svCheckMovevars();
    assertEqual(msg.cursize, 0, "nothing changed, nothing to send");
  } finally {
    [sv_predict_waterdrag.value, svPmoveLevel.waterdrag] = old;
    svCheckMovevars();
    szClear(msg);
    msg.data = oldData;
    msg.maxsize = oldMax;
  }
});

Deno.test("svCheckEntGravity sends a client its player's .gravity as entgravity, once, and again after a broadcast", async () => {
  const { svCheckEntGravity } = await import("../../src/server/signon.ts");
  const { prExtfields } = await import("../../src/vm/edict.ts");
  const field = prExtfields.gravity;
  let gravity = 0;
  const message = new SizeBuf();
  message.data = new Uint8Array(512);
  message.maxsize = 512;
  const client = {
    message,
    pmove: { entgravitySent: 1 },
    edict: { _fieldAccessor: { getFloat: () => gravity } },
  };
  const sent = () => {
    if (message.cursize === 0) return null;
    const args = stufftextOf(message).trim().split(" ");
    szClear(message);
    return args[10];
  };
  try {
    prExtfields.gravity = 0; // a progs with .gravity
    svCheckEntGravity(client, false);
    assertEqual(sent(), null, ".gravity 0 is 1: nothing to send");
    gravity = 0.5;
    svCheckEntGravity(client, false);
    assertEqual(sent(), "0.5", "low gravity sent");
    svCheckEntGravity(client, false);
    assertEqual(sent(), null, "sent once");
    svCheckEntGravity(client, true);
    assertEqual(sent(), "0.5", "again after a broadcast's entgravity 1");
    gravity = 0;
    svCheckEntGravity(client, false);
    assertEqual(sent(), "1", "back to 1");
    prExtfields.gravity = -1;
    gravity = 0.5;
    svCheckEntGravity(client, false);
    assertEqual(sent(), null, "no .gravity field: 1");
  } finally {
    prExtfields.gravity = field;
  }
});

/** Changes every field of a record, to a value its constructor doesn't give */
function dirty(record) {
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (typeof value === "number") record[key] = value + 7;
    else if (typeof value === "boolean") record[key] = !value;
    else if (value === null) record[key] = new Uint32Array(2).fill(5);
    else if (ArrayBuffer.isView(value)) value.fill(3);
    else if (typeof value === "object") dirty(value);
  }
}

Deno.test("svConnectClient's Object.assign(client, new Client()) resets every record of the slot", () => {
  const records = [
    "hold",
    "signon",
    "pmove",
    "teleport",
    "antilag",
    "move",
    "rate",
    "csqc",
    "flood",
  ];

  const client = new Client();
  for (const key of records) dirty(client[key]);
  for (const key of records) assertNotEquals(client[key], new Client()[key]);

  Object.assign(client, new Client());
  const fresh = new Client();
  for (const key of records) assertEquals(client[key], fresh[key], key);
  // each client has records of its own
  for (const key of records) assert(client[key] !== fresh[key], key);
});
