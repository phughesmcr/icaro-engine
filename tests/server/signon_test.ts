// signon.ts: the movevars.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { SizeBuf, szClear } from "../../src/net/sizebuf.ts";
import { svc_stufftext } from "../../src/games/shared/protocol.ts";
import { sv } from "../../src/server/state.ts";
import {
  sv_edgefriction,
  sv_gameplayfix_entityground,
  sv_waterfriction,
} from "../../src/server/physics.ts";
import { sv_maxvelocity } from "../../src/sim/phys_cvars.ts";
import { sv_altnoclip } from "../../src/server/player.ts";
import { svCheckMovevars, svWriteMovevars } from "../../src/server/signon.ts";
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

Deno.test("SV_WriteMovevars sends sv_waterfriction as arg 9 and edgefriction, sv_maxvelocity and sv_altnoclip as args 11 to 13", () => {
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
