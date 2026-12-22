// precache.ts: models and sounds precached after loading, for the clients and
// the savegames.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { sv } from "../../src/server/state.ts";
import { Client } from "../../src/server/state.ts";
import {
  PRECACHE_MODEL,
  PRECACHE_SOUND,
  SAVE_BLOCK,
  svLatePrecache,
  svLoadExtended,
  svSaveExtended,
  svSendLatePrecaches,
} from "../../src/server/precache.ts";
import { SizeBuf, szAlloc } from "../../src/net/sizebuf.ts";
import { serverState } from "../support/server_state.ts";
import { svcdp_precache } from "../../src/net/protocol/protocol_defs.ts";
import { msgState } from "../../src/net/msg_read.ts";
import {
  msgReadByte,
  msgReadShort,
  msgReadString,
} from "../../src/net/msg_read.ts";

await import("../support/model_bind.ts");
serverState.sv = sv;

function buffer(size) {
  const sb = new SizeBuf();
  szAlloc(sb, size);
  return sb;
}

function level() {
  sv.modelPrecache = ["", "maps/start.bsp", "*1"];
  sv.models = [null, null, null];
  sv.soundPrecache = ["", "misc/talk.wav"];
  sv.particlePrecache.fill(null);
  sv.latePrecache = [];
}

// What a client reads from the bytes in a buffer
function read(sb) {
  msgState.netMessage = sb;
  msgState.msgReadCount = 0;
  msgState.msgBadRead = false;
  const out = [];
  while (msgState.msgReadCount < sb.cursize) {
    assertEqual(msgReadByte(), svcdp_precache, "the message");
    const code = msgReadShort() & 0xffff;
    out.push([code >> 14, code & 0x3fff, msgReadString()]);
  }
  return out;
}

Deno.test("a client is sent the late precaches once, in order, as many as fit", () => {
  level();
  svLatePrecache(PRECACHE_MODEL, 3, "progs/new.mdl");
  svLatePrecache(PRECACHE_SOUND, 2, "misc/new.wav");
  const joiner = new Client();
  joiner.message = buffer(1024);
  assert(svSendLatePrecaches(joiner), "all");
  assertEqual(
    JSON.stringify(read(joiner.message)),
    JSON.stringify([[0, 3, "progs/new.mdl"], [2, 2, "misc/new.wav"]]),
    "a model and a sound",
  );
  joiner.message.cursize = 0;
  assert(svSendLatePrecaches(joiner), "nothing more");
  assertEqual(joiner.message.cursize, 0, "not twice");

  // a client signing on again (prespawn sets it to 0), and one with no room
  const tight = new Client();
  tight.message = buffer(24);
  tight.message.maxsize = 24;
  assert(!svSendLatePrecaches(tight), "no room for the second");
  assertEqual(tight.lateidx, 1, "the first went");
  tight.message.cursize = 0;
  assert(svSendLatePrecaches(tight), "the rest, in the next message");
  assertEqual(tight.lateidx, 2, "all");
});

Deno.test("a savegame keeps the names a precache after loading numbered", () => {
  level();
  const lines = ["}"];
  svSaveExtended(lines);
  assert(
    lines.some((l) => l === 'sv.model_precache 1 "maps/start.bsp"'),
    "map's",
  );
  assert(!lines.some((l) => l.includes('"*1"')), "no submodel");

  sv.modelPrecache[3] = "progs/new.mdl";
  sv.soundPrecache[2] = "misc/new.wav";
  sv.particlePrecache[2] = "TE_PUFF";
  lines.length = 0;
  lines.push("}");
  svSaveExtended(lines);

  // a map's spawn functions precache what they did, and none of the late ones
  level();
  svLoadExtended(lines);
  assertEqual(sv.modelPrecache[3], "progs/new.mdl", "model restored by number");
  assertEqual(sv.soundPrecache[2], "misc/new.wav", "sound restored by number");
  assertEqual(sv.particlePrecache[2], "TE_PUFF", "effect restored by number");
  assertEqual(sv.modelPrecache[1], "maps/start.bsp", "the map's stays");
  assertEqual(sv.latePrecache.length, 0, "nobody is told: they sign on after");

  level();
  svLoadExtended(["}"]);
  assertEqual(sv.modelPrecache[3], undefined, "a save without them");

  // a damaged save's empty names are passed over, and the lines after them read
  level();
  svLoadExtended([
    SAVE_BLOCK,
    'sv.model_precache 3 ""',
    'sv.sound_precache 2 ""',
    'sv.sound_precache 3 "misc/new.wav"',
  ]);
  assertEqual(sv.modelPrecache[3], undefined, "no model without a name");
  assertEqual(sv.soundPrecache[2], undefined, "no sound without a name");
  assertEqual(sv.soundPrecache[3], "misc/new.wav", "the next line");
});
