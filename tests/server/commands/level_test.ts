// server/commands/level.ts: the server's half of the level change, in a
// server-only realm (support/server_realm.ts). changelevel to a map that
// isn't there raises hostError before anything else, as QuakeSpasm and
// Ironwail's Host_Changelevel_f do. The page's half (map, the loading
// plaque) is tests/host/commands/level_test.ts.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import {
  changeLevel,
  frame,
  serverRealm,
  spawnMap,
} from "../../support/server_realm.ts";
import { cbufAddText, cmdAddCommand } from "../../../src/console/cmd.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { SizeBuf, szAlloc } from "../../../src/net/sizebuf.ts";
import { msgWriteAngle, msgWriteByte } from "../../../src/net/msg_write.ts";
import { Client, sv, svs } from "../../../src/server/state.ts";
import { assertEquals, assertNotEquals } from "@std/assert";
import {
  svNotePusherThink,
  svPusherMovesOn,
} from "../../../src/server/pusher_stop.ts";
import { loopbackPeer, serverPeer } from "../../support/net_driver.ts";
import {
  svc_cutscene,
  svc_disconnect,
  svc_finale,
  svc_intermission,
  svc_print,
  svc_setangle,
  svc_setpause,
  svc_signonnum,
} from "../../../src/games/shared/protocol.ts";
import { localClient, setLocalClient } from "../../../src/host/local_player.ts";
import { modClearAll } from "../../../src/sim/model/load.ts";
import { svConnectClient } from "../../../src/server/signon.ts";
import { svExecuteUserCommand } from "../../../src/server/client_messages.ts";
import {
  svChangelevelF,
  svReconnect,
} from "../../../src/server/commands/level.ts";
import { OFS_PARM0 } from "../../../src/vm/opcodes.ts";
import { prSetGlobalInt, qcvm } from "../../../src/vm/progs.ts";
import * as net from "../../../src/net/socket.ts";
import { netState } from "../../../src/net/globals.ts";
import { fakeNetDriver } from "../../support/fake_net_driver.ts";
import { openSocket } from "../../support/net_sockets.ts";
import { handPack } from "../../support/hand_pack.ts";
import { comAddPack } from "../../../src/fs/game_files.ts";
import { comLoadFile } from "../../../src/fs/game_files.ts";
import { svMapProblem } from "../../../src/server/spawn.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";

// two players, for what a reconnect leaves alone
await serverRealm({ map: GD_BASE_MAPS.hub, argv: ["-listen", "2"] });
// the server's registrar leaves changelevel to the page's: here it is the
// server's half alone, as the page's calls it
cmdAddCommand("changelevel", () => svChangelevelF(false, () => false));

// What a client's message holds once svReconnect has sent it the level, and
// after its spawn
const unsent = (client: Client) =>
  client.message.data.slice(0, client.message.cursize);
// svc_signonnum 3 ends hostSpawnF's message: the bytes before it
const beforeSignon3 = (client: Client) =>
  Array.from(unsent(client)).slice(0, -2);

// the pool has one loopback connection, so the reconnect tests share it
const local = await loopbackPeer(0);
const remote = await serverPeer("remote", 1);
local.signon();
remote.connect();
frame();

Deno.test("reconnect signs the local client on again, its player as it was", () => {
  const client = local.client;
  assertExists(client.edict);
  const v = client.edict.v;
  v.health = 55;
  v.ammo_shells = 61;
  v.frags = 3;
  const before = [v.solid, v.movetype, v.deadflag, ...v.origin];

  svReconnect();
  assertEqual(unsent(client)[0], svc_print, "the serverinfo comes first");
  assert(client.spawned === false, "still in the game");
  assert(remote.client.spawned === true, "the other player too");
  assert(remote.client.knowntoqc === true, "the other player too");

  // one that has a level on its way gets no other
  const length = client.message.cursize;
  svReconnect();
  assertEqual(client.message.cursize, length, "sent twice");
  assert(client.signon.serverinfoHeld === false, "held for a second signon");

  local.signon();
  assertEqual(v.health, 55, "the health");
  assertEqual(v.ammo_shells, 61, "the ammo");
  assertEqual(v.frags, 3, "the frags");
  assertEqual(
    [v.solid, v.movetype, v.deadflag, ...v.origin].join(),
    before.join(),
    "the player",
  );
});

Deno.test("reconnect leaves a dead player dead", () => {
  const client = local.client;
  assertExists(client.edict);
  const v = client.edict.v;
  const alive = [v.health, v.deadflag, v.solid, v.movetype];
  [v.health, v.deadflag, v.solid, v.movetype] = [-12, 2, 0, 6];
  svReconnect();
  local.signon();
  assertEqual(
    [v.health, v.deadflag, v.solid, v.movetype].join(),
    "-12,2,0,6",
    "the player",
  );
  [v.health, v.deadflag, v.solid, v.movetype] = alive;
});

Deno.test("a client that connects again after a reconnect isn't rejoining", () => {
  const client = local.client;
  assertExists(client.edict);
  const page = { ...localClient(), intermission: 1 };
  setLocalClient(page);
  try {
    svReconnect(); // and the game ends before its spawn
    page.intermission = 0;
    svConnectClient(0);
    assert(client.hold.rejoining === false, "rejoining");
    assertEqual(client.hold.rejoinIntermission, 0, "in an intermission");
    local.signon();
    assert(client.edict.v.health > 0, "not put in the level");
  } finally {
    setLocalClient(null);
  }
});

Deno.test("a level change before a reconnect's spawn puts the player in the new level", () => {
  const client = local.client;
  assertExists(client.edict);
  svReconnect();
  changeLevel(GD_BASE_MAPS.next);
  assertEqual(client.edict.v.health, 0, "in the level before its spawn");
  local.signon();
  assert(client.edict.v.health > 0, "not put in the level");
  assert(client.edict.v.solid !== 0, "not solid");
});

Deno.test("reconnect in a loaded game keeps its pause", () => {
  sv.loadgame = true;
  sv.paused = true;
  try {
    svReconnect();
    local.signon();
    assertEqual(sv.paused, true, "the pause");
  } finally {
    sv.loadgame = false;
    sv.paused = false;
  }
});

Deno.test("reconnect waits for a begin that is still to come", () => {
  const client = local.client;
  const say = (text: string) => svExecuteUserCommand(client, text, false);
  // the svc_signonnum that ends a message the page reads
  const signonnum = () => {
    for (let i = 0; i < 20; i++) {
      frame();
      for (const [, bytes] of local.read()) {
        if (bytes.at(-2) === svc_signonnum) return bytes.at(-1);
      }
    }
    return 0;
  };
  frame(); // the frags of the test above, to everyone
  local.read();
  svReconnect();
  assertEqual(signonnum(), 1);
  say("prespawn");
  assertEqual(signonnum(), 2);
  say("spawn");
  assertEqual(signonnum(), 3);

  // typed again on the page's first frame at signon 3
  svReconnect();
  assertEqual(client.message.cursize, 0, "sent before the begin");
  say("begin");
  assert(client.spawned === false, "the old begin put it in the game");
  assertEqual(signonnum(), 1, "no serverinfo after the begin");
  local.signon();
  assert(client.spawned === true, "not back in the game");
});

Deno.test("reconnect brings back a pause and an intermission", () => {
  const page = { ...localClient(), intermission: 0 };
  setLocalClient(page);
  try {
    const client = local.client;
    assertExists(client.edict);
    const rejoin = () => {
      frame();
      svReconnect();
      page.intermission = 0; // its svc_serverinfo does that
      local.signon();
      return beforeSignon3(client);
    };
    const neither = rejoin();
    // the view is the player's, not its model's
    const view = new SizeBuf();
    szAlloc(view, 16);
    msgWriteByte(view, svc_setangle);
    msgWriteAngle(view, 45);
    client.edict.v.v_angle[0] = 45;
    const bytes = Array.from(view.data.slice(0, view.cursize)).join();
    assert(rejoin().join().includes(bytes), "the view");
    client.edict.v.v_angle[0] = 0;
    const extra = (message: number[]) => message.slice(neither.length).join();

    sv.paused = true;
    assertEqual(extra(rejoin()), [svc_setpause, 1].join(), "the pause");
    sv.paused = false;

    page.intermission = 1;
    assertEqual(extra(rejoin()), [svc_intermission].join(), "intermission");
    // before the page's next tick says it has it
    assertEqual(extra(rejoin()), [svc_intermission].join(), "another one");
    page.intermission = 2;
    assertEqual(extra(rejoin()), [svc_finale, 0].join(), "a finale");
    page.intermission = 3;
    assertEqual(extra(rejoin()), [svc_cutscene, 0].join(), "a cutscene");

    // the next level has none
    spawnMap(GD_BASE_MAPS.hub);
    assertEqual(client.hold.rejoinIntermission, 0, "on the next level");
  } finally {
    setLocalClient(null);
    sv.paused = false;
  }
});

// What a dedicated room does with a level change to a map that won't load
// (svs.survivesBadMap, commands/level.ts): the players stay, are told, and play
// the next map.
function roomMaps() {
  const lumps = new Uint8Array(200);
  const view = new DataView(lumps.buffer);
  view.setInt32(0, 29, true);
  for (let i = 0; i < 15; i++) {
    view.setInt32(4 + i * 8, 124, true);
    view.setInt32(8 + i * 8, 7, true);
  }
  const files = [
    { name: "maps/roombad1.bsp", data: new Uint8Array(3) }, // truncated
    { name: "maps/roombad2.bsp", data: lumps }, // a bad lump
  ].map((f) => ({ ...f, filepos: 0, filelen: f.data.length }));
  comAddPack(handPack({ filename: "roombad.pak", files }));
}

/** QuakeC's changelevel(mapname), as a match ends, and what the console and the first client's message say */
function endMatchAndListen() {
  const said: string[] = [];
  conSetPrintFunctions((text) => said.push(text), null);
  try {
    assertExists(qcvm.prGlobalStruct);
    prSetGlobalInt(OFS_PARM0, qcvm.prGlobalStruct.mapname);
    qcvm.prBuiltins[70]();
    for (let i = 0; i < 3; i++) frame();
  } finally {
    conSetPrintFunctions(null, null);
  }
  return said.join("");
}

Deno.test("a room skips a map that won't load and keeps its players", () => {
  roomMaps();
  const { hub, next } = GD_BASE_MAPS;
  spawnMap(hub);
  local.signon();
  remote.connect();
  frame();
  const spawncount = svs.spawncount;
  svs.survivesBadMap = true;
  svs.mapRotation = [hub, "roombad1", "roombad2", next];
  svs.mapRotationIndex = 0;
  try {
    const said = endMatchAndListen();
    assertEqual(sv.name, next, "the next map that loads");
    assertEqual(svs.mapRotationIndex, 3, "its place in the list");
    assertEqual(svs.spawncount, spawncount + 1, "one new level");
    assert(
      said.includes("Can't load map roombad1"),
      "the first is named: " + said,
    );
    assert(
      said.includes("Can't load map roombad2"),
      "the second is named: " + said,
    );
    assert(said.includes("Going to " + next), "the choice is said: " + said);
    assert(remote.client.active === true, "the players stay");
    assert(local.client.active === true, "the players stay");
  } finally {
    svs.survivesBadMap = false;
    svs.mapRotation = [];
  }
  local.signon();
});

Deno.test("a room whose list ends in a map that won't load restarts the one it runs", () => {
  const { hub } = GD_BASE_MAPS;
  spawnMap(hub);
  local.signon();
  remote.connect();
  frame();
  const spawncount = svs.spawncount;
  svs.survivesBadMap = true;
  svs.mapRotation = [hub, "roombad1"];
  svs.mapRotationIndex = 0;
  try {
    const said = endMatchAndListen();
    assertEqual(sv.name, hub, "the same map");
    assertEqual(svs.spawncount, spawncount + 1, "a restart");
    assert(said.includes("Restarting " + hub), said);
    assert(remote.client.active === true, "the players stay");
  } finally {
    svs.survivesBadMap = false;
    svs.mapRotation = [];
  }
  local.signon();
});

Deno.test("a room with no list stays on its map when QuakeC asks for one that is missing or damaged", async () => {
  const { hub } = GD_BASE_MAPS;
  spawnMap(hub);
  local.signon();
  remote.connect();
  frame();
  svs.survivesBadMap = true;
  try {
    for (const name of ["roombad2", "nosuchroommap"]) {
      const spawncount = svs.spawncount;
      cbufAddText("changelevel " + name + "\n");
      for (let i = 0; i < 3; i++) {
        frame();
        // a map that isn't there is fetched, and found missing, first
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assertEqual(sv.name, hub, name + ": the map");
      assertEqual(svs.spawncount, spawncount + 1, name + ": a restart");
      assert(remote.client.active === true, name + ": the players stay");
      local.signon();
    }
  } finally {
    svs.survivesBadMap = false;
  }
});

Deno.test("changelevel: a missing map ends the game with Host_Error", async () => {
  local.close();
  svs.clients[0].active = false;
  remote.restore();

  let output = "";
  conSetPrintFunctions(
    (fmt, ...args) => output += sprintf(fmt, ...args),
    () => {},
  );
  const ended = [];
  try {
    cbufAddText("changelevel nosuchmap\n");
    // The browser build looks for the file first, so the error takes frames
    for (let i = 0; i < 500 && sv.active; i++) {
      if (frame() === false) ended.push(i);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 10; i++) frame();
  } finally {
    conSetPrintFunctions(null, null);
  }

  assert(sv.active === false, "server still running");
  assert(ended.length === 1, "the frames that ended the game: " + ended);
  assert(
    output.includes("Host_Error: cannot find map maps/nosuchmap.bsp"),
    "output: " + output,
  );
  assert(output.split("Fetching ").length === 2, "fetched once: " + output);

  // A new game starts normally afterwards
  spawnMap(GD_BASE_MAPS.hub);
  assert(sv.active === true, "no new game");
});

Deno.test("changelevel to a damaged map tells the players, who wait for its level", () => {
  const quake2 = new Uint8Array(200);
  quake2.set(new TextEncoder().encode("IBSP"));
  // BSP29, with a lump that isn't a whole number of records
  const lumps = new Uint8Array(200);
  const view = new DataView(lumps.buffer);
  view.setInt32(0, 29, true);
  for (let i = 0; i < 15; i++) {
    view.setInt32(4 + i * 8, 124, true);
    view.setInt32(8 + i * 8, 7, true);
  }
  const maps = {
    short: new Uint8Array(3), // no model
    noversion: new Uint8Array(200).fill(9), // a Host_Error
    quake2, // a warning
    lumps, // a Host_Error, which once was a Sys_Error
  };
  const files = Object.entries(maps).map(([name, data]) => ({
    name: "maps/" + name + ".bsp",
    filepos: 0,
    filelen: data.length,
    data,
  }));
  comAddPack(handPack({ filename: "damaged.pak", files }));
  const player = svs.clients[0];
  const connection = player.netconnection;
  for (const name of Object.keys(maps)) {
    spawnMap(GD_BASE_MAPS.hub);
    const sent: number[] = [];
    const sock = openSocket({ driver: 0, lastMessageTime: Infinity });
    const saved = net.netDrivers[0];
    net.netDrivers[0] = fakeNetDriver({
      canSendMessage: () => true,
      canSendUnreliableMessage: () => true,
      qSendMessage: (_sock, data) => {
        sent.push(...data.data.subarray(0, data.cursize));
        return 1;
      },
      sendUnreliableMessage: () => 1,
      qGetMessage: () => 0,
      checkNewConnections: () => null,
      close() {},
    });
    try {
      netState.netActiveConnections++;
      player.netconnection = sock;
      svConnectClient(0);
      player.spawned = player.knowntoqc = true; // in the last level
      sent.length = 0;
      netState.netRefusedSecrets.push(new Uint8Array(1)); // a kicked player
      cbufAddText("changelevel " + name + "\n");
      let threw = null;
      const original = console.error;
      console.error = () => {};
      try {
        frame();
      } catch (e) {
        threw = e;
      } finally {
        console.error = original;
      }
      assertEqual(threw, null, name + ": " + threw);
      assert(sv.active === false, name + ": still running");
      assert(player.active === false, name + ": the player still waits");
      assertEqual(sent.at(-1), svc_disconnect, name + ": not told");
      assertEqual(netState.netRefusedSecrets.length, 0, name + ": still out");
    } finally {
      net.netDrivers[0] = saved;
    }
  }
  player.netconnection = connection;
  // and the next game starts
  spawnMap(GD_BASE_MAPS.hub);
});

Deno.test("a server with a map list plays the next map, whatever QuakeC asks for", () => {
  // GotoNextMap with samelevel set: changelevel(mapname)
  const endMatch = () => {
    assertExists(qcvm.prGlobalStruct);
    prSetGlobalInt(OFS_PARM0, qcvm.prGlobalStruct.mapname);
    qcvm.prBuiltins[70]();
    // QuakeC may call it again before the map changes
    qcvm.prBuiltins[70]();
    for (let i = 0; i < 3; i++) frame();
    return sv.name;
  };
  const { hub, next } = GD_BASE_MAPS;
  assertEqual(sv.name, hub, "before");
  assertEqual(endMatch(), hub, "without a list");
  svs.mapRotation = [hub, next, next];
  try {
    assertEqual(endMatch(), next, "the second");
    assertEqual(endMatch(), next, "the third");
    assertEqual(svs.mapRotationIndex, 2, "one step for each match");
    assertEqual(endMatch(), hub, "the first again");
  } finally {
    svs.mapRotation = [];
  }
});

// PE_PUSHSTOP: a pusher's think marks it moving on (svNotePusherThink), and a
// never-freed edict has freetime 0 on every level, so the mark must not outlive
// the level
Deno.test("a new level starts with no pusher marked as moving on", () => {
  const num = svs.maxclients + 1;
  const mark = () => {
    assertExists(sv.edicts);
    const ent = sv.edicts[num];
    ent.freetime = 0;
    ent.v.velocity.set([0, 0, 40]);
    svNotePusherThink(ent, true);
    return ent;
  };
  assertEqual(svPusherMovesOn(mark()), true, "marked");
  changeLevel(sv.name);
  assertExists(sv.edicts);
  const ent = sv.edicts[num];
  ent.freetime = 0;
  assertEqual(svPusherMovesOn(ent), false, "the same edict on the new level");
});

/** Changes every field of a record, to a value its constructor doesn't give */
function dirty(record: object) {
  for (const key of Object.keys(record)) {
    const value: unknown = Reflect.get(record, key);
    if (typeof value === "number") Reflect.set(record, key, value + 7);
    else if (typeof value === "boolean") Reflect.set(record, key, !value);
    else if (value === null) {
      Reflect.set(record, key, new Uint32Array(2).fill(5));
    } else if (typeof value === "object") {
      dirty(value); // a typed array too, element by element
    }
  }
}

Deno.test("svConnectClient resets every record of the slot", () => {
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
  ] as const;
  const client = local.client;
  for (const key of records) dirty(client[key]);
  for (const key of records) assertNotEquals(client[key], new Client()[key]);
  const dirtied = records.map((key) => client[key]);

  svConnectClient(0);

  const fresh = new Client();
  fresh.signon.owed = true; // the signon it starts is waiting for its answer
  records.forEach((key, i) => {
    assertEquals(client[key], fresh[key], key);
    assert(client[key] !== dirtied[i], key + " is a new record");
  });
  local.signon();
});

Deno.test("a room that can't load any map, its own included, tells its players and ends the game", () => {
  const { hub } = GD_BASE_MAPS;
  spawnMap(hub);
  // the running level's file goes bad: a restart can't read it
  modClearAll();
  comAddPack(handPack({
    filename: "roomgone.pak",
    files: [{
      name: "maps/" + hub + ".bsp",
      filepos: 0,
      filelen: 3,
      data: new Uint8Array(3),
    }],
  }));
  svs.survivesBadMap = true;
  svs.mapRotation = [hub, "roombad1"];
  svs.mapRotationIndex = 0;
  let said = "";
  conSetPrintFunctions((text) => said += text, () => {});
  const error = console.error;
  console.error = () => {};
  try {
    cbufAddText("changelevel roombad1\n");
    for (let i = 0; i < 3; i++) frame();
  } finally {
    console.error = error;
    conSetPrintFunctions(null, null);
    svs.survivesBadMap = false;
    svs.mapRotation = [];
  }
  assert(said.includes("Can't load map roombad1"), said);
  assert(said.includes("Can't load map " + hub), said);
  assert(said.includes("No map can be loaded"), said);
  assert(sv.active === false, "the game goes on with nothing to play");
});

Deno.test("svMapProblem refuses a world whose headnode is past its hull", () => {
  const good = new Uint8Array(
    comLoadFile("maps/" + GD_BASE_MAPS.next + ".bsp")!,
  );
  const view = (bytes: Uint8Array) => new DataView(bytes.buffer);
  const modelsAt = view(good).getInt32(4 + 14 * 8, true);
  const make = (name: string, hull: number, headnode: number) => {
    const bad = good.slice();
    view(bad).setInt32(modelsAt + 36 + hull * 4, headnode, true);
    const data = bad;
    comAddPack(handPack({
      filename: name + ".pak",
      files: [{
        name: "maps/" + name + ".bsp",
        data,
        filepos: 0,
        filelen: data.length,
      }],
    }));
  };
  make("roomhead0", 0, 30000);
  make("roomhead1", 1, 30000);
  make("roomhead2", 2, 30000);
  assertEqual(svMapProblem(GD_BASE_MAPS.next), null, "the map as shipped");
  for (let h = 0; h < 3; h++) {
    const why = svMapProblem("roomhead" + h);
    assert(why !== null && why.includes("hull " + h), "hull " + h + ": " + why);
  }
});
