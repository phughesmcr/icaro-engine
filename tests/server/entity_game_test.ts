// The server's TypeScript entity API (src/server/entity_game.ts) on Icaro's
// game and base, in a server-only realm (tests/support/server_realm.ts): its
// first entity, trigger_ts_print (src/games/icaro/ts_entities.ts), its
// handlers, physics and messages. The player is a peer
// (tests/support/net_driver.ts), whose centerprints are read from what the
// server sent it. The process holds one server, so the tests run in order.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import { serverRealm, spawnMap, step } from "../support/server_realm.ts";
import { serverPeer } from "../support/net_driver.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { conDebugPort } from "../../src/platform/ports/condebug_port.ts";
import { SOLID_BBOX, SOLID_NOT, SOLID_TRIGGER } from "../../src/sim/limits.ts";
import { MOVETYPE_PUSH, MOVETYPE_TOSS } from "../../src/sim/edict_constants.ts";
import { sv, svs } from "../../src/server/state.ts";
import { svEntityGame } from "../../src/server/entity_game.ts";
import {
  edAlloc,
  edClearEdict,
  edFindFunctionIndex,
  edFree,
  edParseEdict,
  edWrite,
  prExtfields,
} from "../../src/vm/edict.ts";
import { edRows, prEdicts, prGetString } from "../../src/vm/progs.ts";
import { entityIndex } from "@phughesmcr/miski";
import { assertThrows } from "@std/assert";
import { SizeBuf } from "../../src/net/sizebuf.ts";
import {
  msgWriteByte,
  msgWriteCoord,
  msgWriteShort,
  msgWriteString,
} from "../../src/net/msg_write.ts";
import {
  svc_centerprint,
  svc_icaro_ext,
} from "../../src/net/protocol/protocol_defs.ts";
import {
  MULTICAST_ALL_U,
  MULTICAST_ONE_R,
  MULTICAST_PVS_U,
} from "../../src/game-api/entity_game.ts";

await serverRealm({ map: GD_BASE_MAPS.hub });
const peer = await serverPeer("icaro");
peer.connect();

/** One frame, as the headless host ran them. */
const headlessFrame = () => step(1, 1 / 72);

/** Loads map, and signs the player on again (svSpawnServer keeps it). */
function headlessMap(map) {
  spawnMap(map);
  peer.signon();
}

/** Whether bytes holds part at `at`. */
function holdsAt(bytes, part, at) {
  for (let j = 0; j < part.length; j++) {
    if (bytes[at + j] !== part[j]) return false;
  }
  return true;
}

/** How many times part is in bytes. */
function count(bytes, part) {
  let n = 0;
  for (let i = 0; i + part.length <= bytes.length; i++) {
    if (holdsAt(bytes, part, i)) n++;
  }
  return n;
}

/**
 * The centerprints of text sent to the player since the last clear(): what
 * the client's centerprint showed (scrSetAgentHook), as svc_centerprint text.
 */
function centerprints(text) {
  const part = [svc_centerprint, ...new TextEncoder().encode(text), 0];
  let from = peer.reliable.length;
  return {
    get length() {
      let n = 0;
      for (let i = from; i < peer.reliable.length; i++) {
        n += count(peer.reliable[i], part);
      }
      return n;
    },
    set length(_zero) {
      from = peer.reliable.length;
    },
    join(sep) {
      return Array(this.length).fill(text).join(sep);
    },
  };
}

// trigger_ts_print, the first TypeScript entity (src/games/icaro/ts_entities.ts)

const MESSAGE = "a TypeScript trigger";

/**
 * Loads the hub with a trigger_ts_print where the player stands, or `up`
 * units above.
 */
async function hubWithTsPrint(fn, up = 0) {
  headlessMap(GD_BASE_MAPS.hub);
  const p = sv.edicts[1].v.origin;
  const o = [p[0], p[1], p[2] + up];
  const wm = sv.worldmodel;
  // the model stays cached, and each load of it sets its entities again
  // (Mod_LoadEntities): append to whatever it sets
  let loaded = wm.entities;
  Object.defineProperty(wm, "entities", {
    configurable: true,
    get: () =>
      loaded +
      '{\n"classname" "trigger_ts_print"\n"origin" "' +
      o[0] + " " + o[1] + " " + o[2] + '"\n"message" "' + MESSAGE + '"\n}\n',
    set: (v) => loaded = v,
  });
  // the player can touch it in the frames the map's signon runs
  const prints = centerprints(MESSAGE);
  try {
    headlessMap(GD_BASE_MAPS.hub);
  } finally {
    delete wm.entities;
    wm.entities = loaded;
  }
  await fn(prints);
}

function tsPrintEdict() {
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && prGetString(e.v.classname) === "trigger_ts_print") return e;
  }
  return null;
}

function framesUntil(seconds) {
  const end = sv.time + seconds;
  // bounded, since a Host_Error stops the server's clock
  for (let i = 0; i < seconds * 200 && sv.time < end; i++) headlessFrame();
  assert(sv.time >= end, "the server ran to " + end + ", not " + sv.time);
}

Deno.test("icaro: trigger_ts_print spawns, prints to a client that walks into it, and rearms after 2 s", async () => {
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    assert(e !== null, "a trigger_ts_print spawned");
    assert(e.tsTouch !== 0, "its touch is TypeScript's");
    assertEqual(e.v.touch, 0, "its QuakeC touch");
    for (let i = 0; i < 10 && prints.length === 0; i++) headlessFrame();
    assertEqual(prints.join("|"), MESSAGE, "the client's centerprint");
    assertEqual(e.v.solid, SOLID_NOT, "it rests");
    assert(e.tsThink !== 0, "it thinks");
    // it was touched in this frame or one the signon ran
    const wait = e.v.nextthink - sv.time;
    assert(wait > 1.5 && wait <= 2, "it rearms in 2 s: " + wait);

    framesUntil(1.5);
    assertEqual(prints.length, 1, "no print while it rests");
    framesUntil(1);
    assertEqual(prints.length, 2, "it rearms and the client touches it again");
  });
});

Deno.test("icaro: a freed trigger_ts_print has no handlers, and a save keeps them by name", async () => {
  await hubWithTsPrint(() => {
    const e = tsPrintEdict();
    headlessFrame(); // touched, so it has a think as well
    assert(e.tsThink !== 0 && e.tsTouch !== 0, "both handlers");

    const lines = [];
    edWrite(lines, e);
    assert(lines.includes('"ts_think" "ts_print_rearm"'), lines.join("\n"));
    assert(lines.includes('"ts_touch" "ts_print_touch"'), lines.join("\n"));

    const copy = edAlloc();
    edParseEdict(lines.slice(1).join("\n"), copy);
    assertEqual(copy.tsThink, e.tsThink, "think by name");
    assertEqual(copy.tsTouch, e.tsTouch, "touch by name");

    // a server's console isn't initialized; its prints reach the log
    const printed = [];
    const sink = conDebugPort.sink;
    conDebugPort.sink = (txt) => printed.push(txt);
    const other = edAlloc();
    try {
      edParseEdict('"ts_think" "no_such_think"\n}\n', other);
    } finally {
      conDebugPort.sink = sink;
    }
    assertEqual(other.tsThink, 0, "an unknown name leaves none");
    assert(printed.join("").includes("no_such_think"), printed.join(""));

    edFree(e);
    assertEqual(e.tsThink, 0, "think after edFree");
    assertEqual(e.tsTouch, 0, "touch after edFree");
    edFree(copy);
    edFree(other);
  });
});

Deno.test("icaro: a classname QuakeC spawns is QuakeC's, though TypeScript registers it", () => {
  const spawned = [];
  svEntityGame.registerSpawn("info_player_start", (ent) => spawned.push(ent));
  headlessMap(GD_BASE_MAPS.hub);
  assertEqual(spawned.length, 0, "TypeScript's spawn ran");
  let found = false;
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && prGetString(e.v.classname) === "info_player_start") {
      found = true;
    }
  }
  assert(found, "QuakeC's info_player_start spawned");
});

const tsHandle = (e) => edRows(prEdicts()).handles[e.index];

Deno.test("icaro: a QuakeC think or touch word wins over a TypeScript one, and setThink and setTouch clear the word", async () => {
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    const SUB_Null = edFindFunctionIndex("SUB_Null");
    assert(SUB_Null > 0, "SUB_Null");
    headlessFrame();
    assertEqual(e.v.solid, SOLID_NOT, "touched, so it rests");

    // the rearm is TypeScript's; a QuakeC think word runs instead. The
    // player stands in it, so a rearm would print again at once.
    e.v.think = SUB_Null;
    prints.length = 0;
    framesUntil(2.1);
    assertEqual(prints.length, 0, "QuakeC's think ran, not the rearm");
    assertEqual(e.v.solid, SOLID_NOT, "still resting");
    svEntityGame.setThink(tsHandle(e), e.tsThink);
    assertEqual(e.v.think, 0, "setThink clears the word");
    svEntityGame.setNextThink(tsHandle(e), sv.time);
    headlessFrame();
    assert(prints.length === 1 || e.v.solid === SOLID_TRIGGER, "the rearm ran");

    // the trigger is armed and the player stands in it
    prints.length = 0;
    const touch = e.tsTouch;
    e.v.touch = SUB_Null;
    framesUntil(0.5);
    assertEqual(prints.length, 0, "QuakeC's touch ran, not TypeScript's");
    svEntityGame.setTouch(tsHandle(e), touch);
    assertEqual(e.v.touch, 0, "setTouch clears the word");
    headlessFrame();
    assertEqual(prints.join("|"), MESSAGE, "TypeScript's touch ran");
  });
});

Deno.test("icaro: clearing an edict, live or not, clears its TypeScript handlers", async () => {
  await hubWithTsPrint(() => {
    headlessFrame();
    const e = tsPrintEdict();
    assert(e.tsThink !== 0 && e.tsTouch !== 0, "both handlers");
    edClearEdict(e); // live: clearFields
    assertEqual(e.tsThink + "," + e.tsTouch, "0,0", "a live edict");
    edFree(e);
    e.tsThink = 1; // as if left over
    e.tsTouch = 1;
    edClearEdict(e); // not live: Miski's createAt
    assertEqual(e.tsThink + "," + e.tsTouch, "0,0", "a freed slot");
    edFree(e);
  });
});

Deno.test("icaro: a pusher runs a TypeScript think, and a thrown entity a TypeScript touch", () => {
  headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const movetype = api.field("movetype");
  const origin = api.field("origin");
  const velocity = api.field("velocity");

  let thought = 0;
  const think = api.registerThink("test_pusher_think", () => thought++);
  const pusher = api.spawn();
  api.setFloat(pusher, movetype, MOVETYPE_PUSH);
  api.setThink(pusher, think);
  // a pusher thinks on its own clock, as QuakeC sets self.ltime + ...
  api.setNextThink(pusher, api.getFloat(pusher, api.field("ltime")) + 0.1);
  framesUntil(0.3);
  assertEqual(thought, 1, "svPhysicsPusher ran the think");

  const others = [];
  const touch = api.registerTouch(
    "test_toss_touch",
    (_self, other) => others.push(other),
  );
  const toss = api.spawn();
  api.setFloat(toss, movetype, MOVETYPE_TOSS);
  api.setSolid(toss, SOLID_BBOX);
  api.setSize(toss, [-1, -1, -1], [1, 1, 1]);
  api.setVector(toss, origin, sv.edicts[1].v.origin);
  api.setVector(toss, velocity, [0, 0, -800]);
  api.link(toss, false);
  api.setTouch(toss, touch);
  // as a missile: its owner, the player it starts in, doesn't block it
  api.setEntity(toss, api.field("owner"), tsHandle(sv.edicts[1]));
  framesUntil(0.5);
  assert(others.length > 0, "svImpact ran the touch");
  assertEqual(others[0], tsHandle(sv.edicts[0]), "on the world");
  api.remove(pusher);
  api.remove(toss);
  assert(!api.isAlive(toss), "remove frees it");
});

Deno.test("icaro: getEntity reads an entity field's handle, and the sentinel outside the table", () => {
  headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const enemy = api.field("enemy");
  const ent = api.spawn();
  assertEqual(api.getEntity(ent, enemy), tsHandle(sv.edicts[0]), "world");
  api.setEntity(ent, enemy, tsHandle(sv.edicts[1]));
  assertEqual(sv.edicts[entityIndex(ent)].v.enemy, 1, "the edict number");
  assertEqual(api.getEntity(ent, enemy), tsHandle(sv.edicts[1]), "player");
  assert(api.isClient(api.getEntity(ent, enemy)), "a client");
  assert(!api.isClient(ent), "not a client");
  assert(!api.isClient(tsHandle(sv.edicts[0])), "the world isn't a client");
  assert(
    !api.isClient(tsHandle(sv.edicts[svs.maxclients + 1])),
    "nor the slot after the last client's",
  );
  sv.edicts[entityIndex(ent)].v.enemy = sv.numEdicts + 3;
  assertEqual(api.getEntity(ent, enemy), 0xFFFFFFFF, "a slot never claimed");
  sv.edicts[entityIndex(ent)].v.enemy = edRows(prEdicts()).handles.length + 3;
  assertEqual(api.getEntity(ent, enemy), 0xFFFFFFFF, "outside the table");
  assertThrows(() => api.setEntity(ent, enemy, 0xFFFFFFFF), Error);
  api.remove(ent);
});

Deno.test("icaro: trigger_ts_print ignores a box that falls through it", async () => {
  // 56 above the player's origin: the trigger's box starts 8 above its head
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    framesUntil(0.2);
    assertEqual(prints.length, 0, "the player is below it");
    assertEqual(e.v.solid, SOLID_TRIGGER, "armed");

    const api = svEntityGame;
    const drop = () => {
      const box = api.spawn();
      api.setFloat(box, api.field("movetype"), MOVETYPE_TOSS);
      api.setSolid(box, SOLID_BBOX);
      api.setSize(box, [-4, -4, -4], [4, 4, 4]);
      api.setVector(box, api.field("origin"), e.v.origin);
      api.link(box, false);
      framesUntil(0.3);
      api.remove(box);
      return box;
    };

    // a box falling from its middle touches it
    const own = e.tsTouch;
    const touched = [];
    api.setTouch(
      tsHandle(e),
      api.registerTouch(
        "test_spy_touch",
        (_self, other) => touched.push(other),
      ),
    );
    const first = drop();
    assert(touched.includes(first), "the box touched it");

    api.setTouch(tsHandle(e), own);
    drop();
    assertEqual(prints.length, 0, "no print for a box");
    assertEqual(e.v.solid, SOLID_TRIGGER, "still armed");
  }, 56);
});

Deno.test("icaro: a TS physics handler replaces an entity's movetype, and a client's", () => {
  headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const origin = api.field("origin");
  const velocity = api.field("velocity");
  assertEqual(api.field("customphysics"), -1, "the base's progs has none");

  // a tossed entity would fall; its physics holds it and counts
  const held = [];
  const hold = api.registerPhysics("test_hold", (self) => held.push(self));
  const box = api.spawn();
  api.setFloat(box, api.field("movetype"), MOVETYPE_TOSS);
  api.setSolid(box, SOLID_BBOX);
  api.setSize(box, [-4, -4, -4], [4, 4, 4]);
  api.setVector(box, origin, sv.edicts[1].v.origin);
  api.setVector(box, velocity, [0, 0, -800]);
  api.link(box, false);
  const z = sv.edicts[entityIndex(box)].v.origin[2];
  api.setPhysics(box, hold);
  framesUntil(0.2);
  assert(held.length > 0 && held.every((e) => e === box), "it ran on the box");
  assertEqual(sv.edicts[entityIndex(box)].v.origin[2], z, "the toss didn't");
  api.setPhysics(box, 0);
  framesUntil(0.2);
  assert(sv.edicts[entityIndex(box)].v.origin[2] < z, "it falls without");
  api.remove(box);

  // the player: svPhysicsClient runs it in place of the walk
  const player = tsHandle(sv.edicts[1]);
  const moved = [];
  const still = api.registerPhysics("test_player", (self) => moved.push(self));
  const start = [...sv.edicts[1].v.origin];
  api.setPhysics(player, still);
  try {
    api.setVector(player, velocity, [300, 0, 300]);
    framesUntil(0.2);
    assert(moved.length > 0, "it ran on the player");
    assertEqual([...sv.edicts[1].v.origin].join(), start.join(), "no walk");
  } finally {
    api.setPhysics(player, 0);
    api.setVector(player, velocity, [0, 0, 0]);
  }
});

Deno.test("icaro: a TS physics id is saved by name, and cleared with the edict", () => {
  headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const id = api.registerPhysics("test_saved", () => {});
  const ent = api.spawn();
  const e = sv.edicts[entityIndex(ent)];
  api.setPhysics(ent, id);
  const lines = [];
  edWrite(lines, e);
  assert(lines.includes('"ts_physics" "test_saved"'), lines.join("\n"));
  const copy = edAlloc();
  edParseEdict(lines.slice(1).join("\n"), copy);
  assertEqual(copy.tsPhysics, id, "physics by name");

  edClearEdict(e); // live: clearFields
  assertEqual(e.tsPhysics, 0, "a live edict");
  api.setPhysics(ent, id);
  edFree(e);
  assertEqual(e.tsPhysics, 0, "edFree");
  e.tsPhysics = id; // as if left over
  edClearEdict(e); // not live: createAt
  assertEqual(e.tsPhysics, 0, "a freed slot");
  edFree(e);
  edFree(copy);

  // a program with .customphysics: setPhysics zeroes it, so the id runs.
  // The base's has none, so a spare field stands in for it.
  const saved = prExtfields.customphysics;
  const other = sv.edicts[entityIndex(api.spawn())];
  prExtfields.customphysics = api.field("frags");
  try {
    other._fieldAccessor.setInt32(prExtfields.customphysics, 5);
    api.setPhysics(tsHandle(other), id);
    assertEqual(other._fieldAccessor.getInt32(prExtfields.customphysics), 0);
  } finally {
    prExtfields.customphysics = saved;
    edFree(other);
  }
});

Deno.test("icaro: a game message reaches the player, reliable and not", () => {
  headlessMap(GD_BASE_MAPS.hub);
  const m = svEntityGame.messages;
  const player = tsHandle(sv.edicts[1]);
  const send = (id, to, client) => {
    m.begin(id);
    m.writeByte(9);
    m.writeCoord(-12.5);
    m.writeString("hi");
    return m.send(to, sv.edicts[1].v.origin, client);
  };
  /** svc_icaro_ext, the id, the length and the payload, as the client reads */
  const expected = (id) => {
    const sb = new SizeBuf();
    sb.data = new Uint8Array(64);
    sb.maxsize = 64;
    msgWriteByte(sb, svc_icaro_ext);
    msgWriteShort(sb, id);
    msgWriteShort(sb, 8); // 1 + 4 + 3 bytes of payload
    msgWriteByte(sb, 9);
    msgWriteCoord(sb, -12.5);
    msgWriteString(sb, "hi");
    return sb.data.slice(0, sb.cursize);
  };
  const reliable = peer.reliable.length;
  const unreliable = peer.unreliable.length;
  const sent = (list, from, id) => {
    let n = 0;
    for (let i = from; i < list.length; i++) n += count(list[i], expected(id));
    return n;
  };
  // from a think, as a game sends: the frame clears sv.datagram first
  const results = [];
  const think = svEntityGame.registerThink("test_send_messages", () => {
    results.push(
      send(0x8000, MULTICAST_ONE_R, player),
      send(0x8001, MULTICAST_ALL_U, null),
      send(0x8002, MULTICAST_PVS_U, null),
    );
  });
  const sender = svEntityGame.spawn();
  svEntityGame.setThink(sender, think);
  svEntityGame.setNextThink(sender, sv.time);
  for (let i = 0; i < 20 && results.length === 0; i++) headlessFrame();
  headlessFrame(); // a reliable one goes with the next message
  assertEqual(results.join(), "true,true,true", "each reached a buffer");
  assertEqual(sent(peer.reliable, reliable, 0x8000), 1, "one, reliable");
  assertEqual(sent(peer.unreliable, unreliable, 0x8001), 1, "all, unreliable");
  assertEqual(sent(peer.unreliable, unreliable, 0x8002), 1, "pvs, unreliable");
  svEntityGame.remove(sender);
});
