// The base's map entities (content/base/qc/triggers.qc, movers.qc and
// targets.qc), pads (pads.qc) and the sky (sky.qc), played by one to three players in a room built here: doors, a
// button, lifts, trains, walls, triggers, teleporters, lights and pads. The boxes
// have no faces, so how they look is for the browser (docs/wiki/trenchbroom.md).

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { serverRealm, spawnMap } from "../../../tests/support/server_realm.ts";
import {
  guestDatagrams,
  guestEdict,
  guestFrames,
  guestJoin,
  guestPlace,
  guestRunQc,
  guests,
  guestSoundCount,
} from "../../../tests/support/guests.ts";
import { required } from "../../../tests/support/required.ts";
import { comAddPack, comOpenBlobPak } from "../../../src/fs/game_files.ts";
import { cvarSetValue } from "../../../src/console/cvar.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { FL_ONGROUND } from "../../../src/sim/edict_constants.ts";
import { edFindField } from "../../../src/vm/edict.ts";
import { edNewString } from "../../../src/vm/edict_text.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { prGlobalStruct } from "../../../src/vm/progs.ts";
import type { Edict } from "../../../src/vm/edict_mem.ts";
import { sv, svs } from "../../../src/server/state.ts";
import {
  PE_MODEL,
  PE_MOREBITS,
  svc_icaro_static,
  svc_lightstyle,
  svc_spawnstaticsound2,
  svc_temp_entity,
  TEDP_PARTICLERAIN,
} from "../../../src/net/protocol/protocol_defs.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { Room_Build, Room_Parse, type RoomEntity } from "../gen/room.ts";
import type { Vec3 } from "../gen/vec.ts";

const FLOOR = 24; // a standing player's origin
const START: Vec3 = [64, 64, FLOOR];

type Keys = RoomEntity["keys"];

/** A trigger_multiple to stand on, that fires target */
const pad = (x: number, y: number, keys: Keys): RoomEntity => ({
  keys: { classname: "trigger_multiple", wait: "1", ...keys },
  mins: [x - 8, y - 8, 0],
  maxs: [x + 8, y + 8, 16],
});

const corner = (
  targetname: string,
  origin: string,
  keys: Keys,
): RoomEntity => ({
  keys: { classname: "path_corner", targetname, origin, ...keys },
});

/** A func_pad, 8 high, in the pads' own map */
const step = (x: number, y: number, keys: Keys = {}): RoomEntity => ({
  keys: { classname: "func_pad", target: "way", ...keys },
  mins: [x - 24, y - 24, 0],
  maxs: [x + 24, y + 24, 8],
});

// two pads, a door they hold open, and a wall that shows each firing
const PADS: readonly RoomEntity[] = [
  step(300, 100, { targetname: "left" }),
  step(300, 300),
  {
    keys: {
      classname: "func_door",
      targetname: "way",
      angle: "-1",
      wait: "1",
      speed: "400",
    },
    mins: [600, 160, 0],
    maxs: [616, 240, 128],
  },
  {
    keys: { classname: "func_wall", targetname: "way" },
    mins: [0, 1000, 200],
    maxs: [16, 1016, 216],
  },
  // one for everybody
  step(300, 600, { target: "all", count: "-1" }),
  {
    keys: { classname: "func_wall", targetname: "all" },
    mins: [32, 1000, 200],
    maxs: [48, 1016, 216],
  },
  {
    keys: { classname: "trigger_once", killtarget: "left" },
    mins: [880, 880, 0],
    maxs: [920, 920, 32],
  },
  {
    keys: { classname: "trigger_finish", wait: "-1" },
    mins: [880, 80, 0],
    maxs: [920, 120, 32],
  },
  // fires late, at a door with a beam above it and a target of its own
  step(300, 800, { target: "press", delay: "1", count: "1" }),
  {
    keys: {
      classname: "func_door",
      targetname: "press",
      angle: "-1",
      wait: "1",
      target: "pressed",
    },
    mins: [568, 768, 0],
    maxs: [632, 832, 64],
  },
  {
    keys: { classname: "func_wall" },
    mins: [568, 768, 150],
    maxs: [632, 832, 166],
  },
  {
    keys: { classname: "func_wall", targetname: "pressed" },
    mins: [64, 1000, 200],
    maxs: [80, 1016, 216],
  },
];

const light = (keys: Keys): RoomEntity => ({
  keys: { classname: "light", origin: "512 512 200", ...keys },
});

const ENTITIES: readonly RoomEntity[] = [
  // two doors that meet, so they are one, with a wall that shows their firing
  {
    keys: { classname: "func_door", angle: "270", message: "Come closer" },
    mins: [304, 0, 0],
    maxs: [320, 64, 128],
  },
  {
    keys: { classname: "func_door", angle: "90", target: "opened" },
    mins: [304, 64, 0],
    maxs: [320, 128, 128],
  },
  {
    keys: { classname: "func_wall", targetname: "opened" },
    mins: [0, 1000, 200],
    maxs: [16, 1016, 216],
  },
  // a button in the east wall, and the door it toggles
  {
    keys: {
      classname: "func_button",
      angle: "0",
      target: "gate",
      delay: "0.5",
      message: "The gate moves",
    },
    mins: [1008, 480, 0],
    maxs: [1024, 544, 64],
  },
  {
    keys: {
      classname: "func_door",
      targetname: "gate",
      angle: "-1",
      spawnflags: "32",
      sounds: "2",
      message: "Shut",
    },
    mins: [800, 480, 0],
    maxs: [816, 544, 128],
  },
  // a door that starts open and shuts for good
  {
    keys: {
      classname: "func_door",
      targetname: "trap",
      angle: "-1",
      spawnflags: "1",
      wait: "-1",
    },
    mins: [800, 900, 0],
    maxs: [816, 964, 128],
  },
  pad(700, 932, { target: "trap" }),
  // a lift, and one that waits at the top until it is fired
  {
    keys: { classname: "func_plat", height: "128" },
    mins: [400, 400, 0],
    maxs: [528, 528, 136],
  },
  {
    keys: { classname: "func_plat", targetname: "lift", height: "112" },
    mins: [400, 700, 112],
    maxs: [528, 828, 128],
  },
  pad(300, 764, { target: "lift" }),
  // a trigger_once that removes one wall and fires another
  {
    keys: {
      classname: "trigger_once",
      killtarget: "barrier",
      target: "lamp",
    },
    mins: [56, 292, 0],
    maxs: [72, 308, 16],
  },
  {
    keys: { classname: "func_wall", targetname: "barrier" },
    mins: [160, 260, 0],
    maxs: [176, 340, 128],
  },
  {
    keys: { classname: "func_wall", targetname: "lamp" },
    mins: [0, 968, 200],
    maxs: [16, 984, 216],
  },
  // one that works again after a second, facing north only
  pad(64, 400, { target: "north", angle: "90" }),
  {
    keys: { classname: "func_wall", targetname: "north" },
    mins: [0, 936, 200],
    maxs: [16, 952, 216],
  },
  // a teleporter, and one that works only when fired
  {
    keys: { classname: "trigger_teleport", target: "there" },
    mins: [56, 500, 0],
    maxs: [72, 516, 64],
  },
  {
    keys: {
      classname: "info_teleport_destination",
      targetname: "there",
      origin: "200 600 8",
      angle: "90",
    },
  },
  {
    keys: {
      classname: "trigger_teleport",
      target: "there",
      targetname: "gateway",
    },
    mins: [56, 600, 0],
    maxs: [72, 616, 64],
  },
  pad(64, 700, { target: "gateway" }),
  // a train that waits to be fired, goes east, waits, then up and back
  {
    keys: {
      classname: "func_train",
      targetname: "train",
      target: "west",
      sounds: "1",
    },
    mins: [0, 0, 100],
    maxs: [128, 96, 116],
  },
  corner("west", "600 200 40", { target: "east", wait: "-1" }),
  corner("east", "800 200 40", { target: "above", wait: "1" }),
  corner("above", "800 200 104", { target: "west" }),
  pad(900, 700, { target: "train" }),
  // one that starts by itself, towards the east wall, where its path ends
  {
    keys: { classname: "func_train", target: "from" },
    mins: [0, 0, 100],
    maxs: [32, 64, 164],
  },
  corner("from", "800 600 1", { target: "to" }),
  corner("to", "976 600 1", {}),
  // a wall that is only seen
  {
    keys: { classname: "func_illusionary" },
    mins: [200, 420, 0],
    maxs: [216, 484, 128],
  },
  // two pads to count to three, and what the counter fires
  pad(600, 900, { target: "count" }),
  pad(600, 960, { target: "count" }),
  {
    keys: {
      classname: "trigger_counter",
      targetname: "count",
      count: "3",
      target: "relay",
    },
    mins: [0, 0, 200],
    maxs: [16, 16, 216],
  },
  {
    keys: {
      classname: "trigger_relay",
      targetname: "relay",
      target: "counted",
      delay: "0.5",
      message: "Three it is",
      origin: "8 8 208",
    },
  },
  {
    keys: { classname: "func_wall", targetname: "counted" },
    mins: [0, 904, 200],
    maxs: [16, 920, 216],
  },
  // two relays that fire each other and a wall
  pad(700, 800, { target: "ring" }),
  ...Array.from({ length: 2 }, () => ({
    keys: { classname: "trigger_relay", targetname: "ring", target: "ring" },
  })),
  {
    keys: { classname: "func_wall", targetname: "ring" },
    mins: [0, 872, 200],
    maxs: [16, 888, 216],
  },
  // three that do so after delays, two of them in step
  pad(300, 960, { target: "clock" }),
  ...["0.1", "0.1", "0.17"].map((delay) => ({
    keys: {
      classname: "trigger_relay",
      targetname: "clock",
      target: "clock",
      delay,
    },
  })),
  // relays fired twice in a tic, by two triggers and by two relays, and what
  // counts their fires
  ...[160, 240].map((x): RoomEntity => ({
    keys: { classname: "trigger_once", target: "both" },
    mins: [x - 8, 952, 0],
    maxs: [x + 8, 968, 16],
  })),
  pad(500, 960, { target: "fork" }),
  ...[["both", "pair"], ["fork", "join"], ["fork", "join"], ["join", "pair"]]
    .map(([targetname, target]) => ({
      keys: { classname: "trigger_relay", targetname, target },
    })),
  {
    keys: { classname: "trigger_counter", targetname: "pair", target: "lamp" },
    mins: [0, 0, 240],
    maxs: [16, 16, 250],
  },
  // a counter that doesn't tell
  pad(400, 960, { target: "quiet" }),
  {
    keys: {
      classname: "trigger_counter",
      targetname: "quiet",
      target: "lamp",
      spawnflags: "1",
    },
    mins: [0, 0, 220],
    maxs: [16, 16, 236],
  },
  // what removes the lift that waits to be fired
  pad(300, 900, { killtarget: "lift" }),
  // a train between two corners in one place
  {
    keys: { classname: "func_train", target: "here", sounds: "1" },
    mins: [0, 0, 100],
    maxs: [32, 32, 116],
  },
  corner("here", "960 40 200", { target: "here too" }),
  corner("here too", "960 40 200", { target: "here" }),
  // a jump pad, a wind to the east, and a push that works once
  {
    keys: { classname: "trigger_push", angle: "-1", speed: "50" },
    mins: [184, 834, 0],
    maxs: [216, 866, 16],
  },
  {
    keys: { classname: "trigger_push", speed: "20" },
    mins: [500, 40, 0],
    maxs: [900, 160, 64],
  },
  {
    keys: {
      classname: "trigger_push",
      angle: "90",
      speed: "40",
      spawnflags: "1",
    },
    mins: [84, 834, 0],
    maxs: [116, 866, 16],
  },
  // lights: two that a pad switches, with the styles the light tool gives
  // them, and two for the light tool only
  pad(600, 700, { target: "lights" }),
  light({ targetname: "lights", style: "32", spawnflags: "1" }),
  light({ targetname: "lights", style: "33" }),
  light({ style: "5" }),
  light({}),
  { keys: { classname: "ambient_water1", origin: "100 200 30" } },
  { keys: { classname: "ambient_wind2", origin: "300 200 30" } },
];

// a day of 48 seconds that starts at noon, so two seconds are an hour
const DAY: readonly RoomEntity[] = [
  {
    keys: {
      classname: "env_day",
      origin: "512 512 200",
      wait: "48",
      count: "12",
    },
  },
];
// storms a few seconds apart, over half the room, on a day that stands still
const WEATHER: readonly RoomEntity[] = [
  {
    keys: {
      classname: "env_day",
      origin: "512 512 200",
      wait: "10000000",
      count: "12",
    },
  },
  {
    keys: { classname: "env_weather", spawnflags: "1", wait: "4", delay: "30" },
    mins: [512, 0, 0],
    maxs: [1024, 1024, 256],
  },
];

await serverRealm({ argv: ["-listen", "4"] });
comAddPack(required(
  await comOpenBlobPak(
    new Blob([Pak_Write(
      Object.entries({
        entities: ENTITIES,
        pads: PADS,
        day: DAY,
        weather: WEATHER,
      }).map(([name, entities]) => ({
        name: `maps/${name}.bsp`,
        data: Room_Build(
          Room_Parse(name, {
            title: name,
            size: [1024, 1024, 256],
            light: [64, 176],
            start: { origin: START, angle: 0 },
            spawns: [[64, 160, FLOOR], [64, 256, FLOOR]],
          }),
          entities,
        ),
      })),
    )]),
    "pak1.pak",
  ),
  "pak1.pak",
));
cvarSetValue("deathmatch", 0);
cvarSetValue("coop", 1);

/** Starts the map again with this many players, on the floor, at tic seconds */
function load(players = 1, tic = 0.1, map = "entities") {
  for (const client of svs.clients) client.active = false;
  spawnMap(map);
  hostTiming.hostFrametime = tic;
  for (let i = 0; i < players; i++) guestJoin(i);
  guestDatagrams.length = 0;
  seconds(0.5);
}

function seconds(n: number): void {
  guestFrames(Math.round(n / hostTiming.hostFrametime));
}

const edicts = () => required(sv.edicts, "edicts").slice(0, sv.numEdicts);

/** The nth entity of a class that is still there, or undefined */
function findEntity(classname: string, n = 0): Edict | undefined {
  return edicts().filter((e) =>
    e.free === false && prGetString(e.v.classname) === classname
  ).at(n);
}

const entity = (classname: string, n = 0) =>
  required(findEntity(classname, n), `${classname} ${n}`);

function findWall(targetname: string): Edict | undefined {
  return edicts().find((e) =>
    e.free === false && prGetString(e.v.targetname) === targetname
  );
}

const wall = (targetname: string) => required(findWall(targetname), targetname);

function walk(i: number, yaw: number, time: number): void {
  guests[i].yaw = yaw;
  guests[i].forward = 200;
  seconds(time);
  guests[i].forward = 0;
}

/** How often an entity has played one of the movers' sounds since load() */
const played = (ent: Edict, name: string) =>
  guestSoundCount(edicts().indexOf(ent), 2, "movers/" + name + ".wav");

/** Whether what a joining client is sent has these bytes in a row */
function signonHas(bytes: readonly number[]): boolean {
  const signon = required(sv.signon, "a signon");
  const sent = signon.data.subarray(0, signon.cursize);
  return sent.some((_, i) => bytes.every((b, j) => sent[i + j] === b));
}

const origin = (i: number) => [...guestEdict(i).v.origin];

function assertNear(
  actual: number,
  expected: number,
  what: string,
  slack = 1,
): void {
  assert(
    Math.abs(actual - expected) <= slack,
    `${what}: ${actual}, not ${expected}`,
  );
}

function assertApart() {
  const a = origin(0);
  const b = origin(1);
  assert(
    Math.abs(a[0] - b[0]) >= 32 || Math.abs(a[1] - b[1]) >= 32 ||
      Math.abs(a[2] - b[2]) >= 56,
    `the players overlap: ${a} and ${b}`,
  );
}

Deno.test("base entities: doors that meet open together for a player who comes near, and close behind them", () => {
  load();
  const south = entity("func_door", 0);
  const north = entity("func_door", 1);
  seconds(1);
  assertEqual(south.v.origin[1], 0, "shut while nobody is near");

  // 64 units and the loader's two, less the lip of 8
  guestPlace(0, 270, 64, FLOOR);
  seconds(1.5);
  assertNear(south.v.origin[1], -58, "the south door's way");
  assertNear(north.v.origin[1], 58, "the north door's way");
  assertEqual(wall("opened").v.frame, 1, "opening fires the target");
  seconds(5);
  assertNear(south.v.origin[1], -58, "open while the player is near");

  walk(0, 0, 1.5);
  assert(origin(0)[0] > 400, "walked through to " + origin(0));
  seconds(5);
  assertEqual(south.v.origin[1], 0, "the south door shut again");
  assertEqual(north.v.origin[1], 0, "the north door shut again");
});

Deno.test("base entities: a door that closes on one player opens again, whoever else is there", () => {
  load(2);
  const south = entity("func_door", 0);
  guestPlace(0, 270, 64, FLOOR);
  guestPlace(1, 270, 100, FLOOR);
  seconds(1);
  // player 1 stays in the doorway, where the trigger can't see them
  guestPlace(0, 100, 300, FLOOR);
  guestPlace(1, 312, 64, FLOOR);
  entity("door_field").v.solid = 0;
  let closing = false;
  let reopened = false;
  for (let i = 0; i < 160; i++) {
    const before = south.v.origin[1];
    guestFrames(1);
    if (south.v.origin[1] > before) closing = true;
    if (closing && south.v.origin[1] < before) reopened = true;
  }
  assert(closing, "the door never came back");
  assert(reopened, "the door never turned back");
  assertEqual(guestEdict(1).v.health, 100, "the player in the door is unhurt");

  guestPlace(1, 200, 300, FLOOR);
  seconds(6);
  assertEqual(south.v.origin[1], 0, "shut once the doorway is clear");
});

Deno.test("base entities: a button fires its target after its delay, and a toggled door stays until the next press", () => {
  load();
  const button = entity("func_button");
  const gate = wall("gate");

  // the door itself only says that it is shut
  guestPlace(0, 770, 512, FLOOR);
  walk(0, 0, 0.5);
  assertEqual(gate.v.origin[2], 0, "the gate doesn't open to a touch");
  assert(guests[0].heard.includes("Shut"), "the gate's message");

  guestPlace(0, 980, 512, FLOOR);
  walk(0, 0, 0.2);
  assert(button.v.origin[0] > 0, "the button goes in");
  seconds(0.5);
  assertEqual(button.v.frame, 1, "pressed");
  assertEqual(gate.v.origin[2], 0, "the gate waits for the delay");
  assert(!guests[0].heard.includes("The gate moves"), "so does the message");
  guestPlace(0, 900, 512, FLOOR);
  seconds(6);
  assert(guests[0].heard.includes("The gate moves"), "the button's message");
  assertNear(gate.v.origin[2], 122, "the gate stays open");
  assertEqual(button.v.frame, 0, "the button is out");
  assertEqual(button.v.origin[0], 0, "where it was");

  guestPlace(0, 980, 512, FLOOR);
  walk(0, 0, 0.2);
  guestPlace(0, 900, 512, FLOOR);
  seconds(6);
  assertEqual(gate.v.origin[2], 0, "the second press shuts the gate");
});

Deno.test("base entities: a door that starts open shuts when fired, and stays with wait -1", () => {
  load();
  const trap = wall("trap");
  assertNear(trap.v.origin[2], 122, "it starts open");
  guestPlace(0, 700, 932, FLOOR);
  seconds(0.1);
  guestPlace(0, 100, 300, FLOOR);
  seconds(8);
  assertEqual(trap.v.origin[2], 0, "it is shut");
});

Deno.test("base entities: a lift takes two players up, waits for them, and goes back down", () => {
  load(2);
  const plat = entity("func_plat", 0);
  seconds(1);
  assertEqual(plat.v.origin[2], -128, "it waits at the bottom");

  guestPlace(0, 440, 464, FLOOR + 9);
  guestPlace(1, 490, 464, FLOOR + 9);
  seconds(6);
  assertEqual(plat.v.origin[2], 0, "up, and still there");
  for (const i of [0, 1]) {
    assertNear(origin(i)[2], 136 + FLOOR, "player " + i + " rode up");
    assert((guestEdict(i).v.flags & FL_ONGROUND) !== 0, "and stands");
  }

  // one leaves and it stays for the other
  walk(0, 180, 1);
  seconds(3);
  assertNear(origin(0)[2], FLOOR, "player 0 walked off");
  assertEqual(plat.v.origin[2], 0, "up for player 1");
  walk(1, 0, 1);
  seconds(4);
  assertEqual(plat.v.origin[2], -128, "down with nobody on it");
});

Deno.test("base entities: a lift with a targetname waits at the top, and goes back up rather than crush a player", () => {
  load(2);
  const lift = wall("lift");
  seconds(4);
  assertEqual(lift.v.origin[2], 0, "at the top until it is fired");

  // player 1 is under it when player 0 calls it
  guestPlace(1, 464, 764, FLOOR);
  guestPlace(0, 300, 764, FLOOR);
  guestFrames(1);
  guestPlace(0, 200, 764, FLOOR);
  let lowest = 0;
  for (let i = 0; i < 40; i++) {
    guestFrames(1);
    lowest = Math.min(lowest, lift.v.origin[2]);
  }
  assert(lowest < -20 && lowest > -60, "it came down to " + lowest);
  assertNear(origin(1)[2], FLOOR, "player 1 is on the floor", 0.1);
  assertEqual(guestEdict(1).v.health, 100, "and unhurt");

  guestPlace(1, 200, 900, FLOOR);
  seconds(6);
  assertEqual(lift.v.origin[2], -112, "down once they leave");
  guestPlace(1, 464, 764, FLOOR + 17);
  seconds(2);
  assertEqual(lift.v.origin[2], 0, "then an ordinary lift");
});

Deno.test("base entities: a lift that was removed is neither raised nor heard", () => {
  load(2);
  const lift = wall("lift");
  guestPlace(1, 300, 764, FLOOR);
  guestFrames(1);
  guestPlace(1, 300, 600, FLOOR);
  seconds(1.5);
  guestPlace(1, 300, 900, FLOOR);
  seconds(0.2);
  assertEqual(lift.free, true, "removed at the bottom");
  guestPlace(0, 464, 764, FLOOR);
  seconds(0.5);
  assertEqual(played(lift, "move"), 1, "only its way down was heard");
});

Deno.test("base entities: trigger_once removes its killtarget and fires its target, one time", () => {
  load();
  const trigger = entity("trigger_once");
  guestPlace(0, 64, 300, FLOOR);
  guestFrames(1);
  assertEqual(findWall("barrier"), undefined, "the barrier is gone");
  assertEqual(wall("lamp").v.frame, 1, "the lamp is on");
  seconds(2);
  assertEqual(wall("lamp").v.frame, 1, "and was fired once");
  assertEqual(trigger.free, true, "the trigger is gone");
  walk(0, 0, 1);
  assert(origin(0)[0] > 200, "walked through where the barrier was");
});

Deno.test("base entities: trigger_multiple fires again after its wait, for a player facing its angle", () => {
  load();
  guests[0].yaw = 270;
  guestPlace(0, 64, 400, FLOOR);
  seconds(2);
  assertEqual(wall("north").v.frame, 0, "not for one who looks south");
  guests[0].yaw = 90;
  guestFrames(2);
  assertEqual(wall("north").v.frame, 1, "for one who looks north");
  seconds(0.8);
  assertEqual(wall("north").v.frame, 1, "not before its wait is over");
  seconds(0.3);
  assertEqual(wall("north").v.frame, 0, "then again");
});

Deno.test("base entities: a teleporter takes players to its destination, one after the other", () => {
  load(2);
  guestPlace(0, 64, 480, FLOOR);
  walk(0, 90, 0.1);
  // out of the far side at 300 units a second, facing the spot's angle
  assertNear(origin(0)[0], 200, "x");
  assert(origin(0)[1] >= 600, "y " + origin(0)[1]);
  assertEqual(guests[0].yaw, 90, "the way it faces");
  assert(guestEdict(0).v.velocity[1] > 100, "moving out of it");

  // the second finds the first standing there
  guestPlace(0, 200, 600, FLOOR);
  guestPlace(1, 64, 508, FLOOR);
  seconds(0.5);
  assertNear(origin(1)[0], 200, "the second player's x");
  assertApart();
  assertNear(origin(0)[0], START[0], "the first is at a spawn point");
});

Deno.test("base entities: a teleporter with a targetname works only when it is fired", () => {
  load(2);
  guestPlace(0, 64, 608, FLOOR);
  seconds(1);
  assertNear(origin(0)[1], 608, "nothing happens");
  guestPlace(1, 64, 700, FLOOR);
  seconds(0.2);
  assertNear(origin(0)[0], 200, "fired, it takes the player who waits there");
  guestPlace(1, 300, 900, FLOOR);
  seconds(1);
  guestPlace(0, 64, 608, FLOOR);
  seconds(1);
  assertNear(origin(0)[1], 608, "and then rests again");
});

Deno.test("base entities: a train carries two players along its path, and waits where it is told", () => {
  rideTrain(0.1);
  rideTrain(1 / 72);
});

function rideTrain(tic: number): void {
  load(3, tic);
  const train = wall("train");
  // its lowest corner, a unit outside the brush, is on its path_corner's
  const fire = () => {
    guestPlace(2, 900, 700, FLOOR);
    guestFrames(1);
    guestPlace(2, 900, 880, FLOOR);
  };
  const at = () => [0, 1, 2].map((i) => train.v.origin[i] + train.v.mins[i]);
  const assertAt = (expected: Vec3, what: string) =>
    expected.forEach((v, i) => assertNear(at()[i], v, what + ": " + at()));
  seconds(1);
  assertAt([600, 200, 40], "at its first corner until it is fired");

  // the top is 17 above the corner
  guestPlace(0, 640, 249, 57 + FLOOR);
  guestPlace(1, 690, 249, 57 + FLOOR);
  seconds(0.2);
  fire();
  seconds(1);
  assertNear(at()[0], 700, "half way east", 10);
  seconds(1.5);
  assertAt([800, 200, 40], "waiting in the east");
  for (const i of [0, 1]) {
    assertNear(origin(i)[0], 840 + 50 * i, "player " + i + " rode east", 2);
    assert((guestEdict(i).v.flags & FL_ONGROUND) !== 0, "and stands");
  }
  fire();
  seconds(0.3);
  assertAt([800, 200, 40], "firing it again changes nothing");

  let highest = 0;
  for (let i = 0; i < 10 / tic; i++) {
    guestFrames(1);
    highest = Math.max(highest, at()[2]);
    for (const j of [0, 1]) {
      assertNear(origin(j)[2], at()[2] + 17 + FLOOR, "player " + j, 2);
    }
  }
  assertNear(highest, 104, "it went up", 3);
  assertAt([600, 200, 40], "back at the first corner, for good");
  for (const i of [0, 1]) {
    assertNear(origin(i)[0], 640 + 50 * i, "player " + i + " is back", 4);
    assertEqual(guestEdict(i).v.health, 100, "unhurt");
  }
  assertApart();
  // off at two of three legs: it goes straight on at a corner without a wait
  assertEqual(played(train, "move"), 2, "heard setting off");
  assertEqual(played(train, "stop"), 2, "heard stopping");
}

Deno.test("base entities: a train between corners in one place isn't heard again and again", () => {
  load(); // it has set off by then
  const train = entity("func_train", 2);
  guestDatagrams.length = 0;
  seconds(3);
  assertEqual(played(train, "move"), 0, "setting off");
  assertEqual(played(train, "stop"), 0, "stopping");
});

Deno.test("base entities: a train without a targetname starts by itself, is held by a player, and stops where its path ends", () => {
  load(2);
  const train = entity("func_train", 1);
  const x = () => train.v.origin[0] + train.v.mins[0];
  guestPlace(0, 1000, 632, FLOOR);
  seconds(4);
  // it needs 33 units, and the player 32, of what is left to the wall, and
  // moves 10 in a frame
  assert(x() >= 949 && x() <= 959, "held at " + x());
  assertEqual(guestEdict(0).v.health, 100, "the player is unhurt");
  guestPlace(0, 900, 300, FLOOR);
  seconds(1);
  assertNear(x(), 976, "then it goes on to the last corner");
  seconds(2);
  assertNear(x(), 976, "and stays");
  assertEqual(entity("func_train", 1), train, "it isn't removed");
  assertEqual(played(train, "move"), 0, "silent without sounds");
});

Deno.test("base entities: a func_illusionary is part of the level and is walked through", () => {
  load();
  assertEqual(findEntity("func_illusionary"), undefined, "its edict is free");
  const box = ENTITIES.filter((e) => e.mins !== undefined)
    .findIndex((e) => e.keys.classname === "func_illusionary");
  const model = sv.modelPrecache.indexOf("*" + (box + 1));
  assert(
    signonHas([svc_icaro_static, PE_MOREBITS, PE_MODEL >> 8, model, 0]),
    "clients are sent it",
  );
  guestPlace(0, 150, 452, FLOOR);
  walk(0, 0, 1);
  assert(origin(0)[0] > 250, "walked through to " + origin(0));
});

Deno.test("base entities: a counter fires its relay on the last count, once, whoever counts", () => {
  load(2);
  const step = (i: number, y: number) => {
    guestPlace(i, 600, y, FLOOR);
    guestFrames(1);
    guestPlace(i, 500 + 50 * i, 600, FLOOR);
    seconds(1.2);
  };
  step(0, 900);
  step(1, 960);
  assert(guests[0].heard.includes("2 to go"), "player 0 is told");
  assert(guests[1].heard.includes("1 to go"), "player 1 is told");
  assert(!guests[1].heard.includes("2 to go"), "what they did themselves");
  assertEqual(wall("counted").v.frame, 0, "not yet");

  guestPlace(0, 600, 900, FLOOR);
  guestFrames(2);
  guestPlace(0, 500, 600, FLOOR);
  seconds(0.2);
  assertEqual(wall("counted").v.frame, 0, "the relay waits for its delay");
  seconds(0.5);
  assertEqual(wall("counted").v.frame, 1, "fired");
  assert(guests[0].heard.includes("Three it is"), "the relay's message");
  assert(!guests[1].heard.includes("Three it is"), "is for who set it off");

  for (let i = 0; i < 4; i++) {
    step(1, 960);
    assertEqual(wall("counted").v.frame, 1, "and not again");
  }
});

Deno.test("base entities: a counter with spawnflag 1 doesn't tell the player", () => {
  load();
  for (const frame of [0, 1]) {
    guestPlace(0, 400, 960, FLOOR);
    guestFrames(1);
    guestPlace(0, 500, 600, FLOOR);
    seconds(1.2);
    assertEqual(wall("lamp").v.frame, frame, "fired the second time");
  }
  const { heard } = guests[0];
  assert(!/to go|last one/.test(heard), "told: " + heard);
});

Deno.test("base entities: a relay without a delay passes on every fire in a tic", () => {
  load(2);
  guestPlace(0, 160, 960, FLOOR);
  guestPlace(1, 240, 960, FLOOR);
  guestFrames(1);
  assertEqual(wall("lamp").v.frame, 1, "two triggers count as two");

  load();
  guestPlace(0, 500, 960, FLOOR);
  guestFrames(1);
  assertEqual(wall("lamp").v.frame, 1, "and so do two relays");
});

Deno.test("base entities: relays that fire each other stop", () => {
  load();
  guestPlace(0, 700, 800, FLOOR);
  guestFrames(1);
  const ring = required(sv.edicts, "edicts").filter((e) =>
    prGetString(e.v.targetname) === "ring" && e.v.frame === 1
  );
  assertEqual(ring.length, 1, "the wall was fired");

  // with delays they go on, but the fires don't multiply
  guestPlace(0, 300, 960, FLOOR);
  guestFrames(1);
  guestPlace(0, 500, 600, FLOOR);
  seconds(0.5);
  const pending = () =>
    edicts().filter((e) =>
      e.free === false && prGetString(e.v.classname) === "fire_later"
    ).length;
  for (let i = 0; i < 10; i++) {
    seconds(0.5);
    assert(pending() > 0 && pending() <= 6, "pending: " + pending());
  }
});

Deno.test("base entities: a trigger_push throws players up, blows them along, or works once", () => {
  load(2);
  guestPlace(0, 200, 850, FLOOR);
  guestPlace(1, 520, 100, FLOOR);
  let highest = 0;
  for (let i = 0; i < 40; i++) {
    guestFrames(1);
    highest = Math.max(highest, origin(0)[2]);
  }
  // 500 units a second against a gravity of 800
  assertNear(highest, FLOOR + 156, "the jump pad's height", 30);
  assert(origin(1)[0] > 850, "the wind took player 1 to " + origin(1));

  guestPlace(0, 100, 850, FLOOR);
  seconds(0.5);
  assert(origin(0)[1] > 900, "pushed north to " + origin(0));
  guestPlace(0, 100, 850, FLOOR);
  seconds(0.5);
  assertNear(origin(0)[1], 850, "the second time it is gone");
});

Deno.test("base entities: a fired light changes its style, and the rest are for the light tool", () => {
  load();
  assertEqual(findEntity("light", 1) !== undefined, true, "two lights stay");
  assertEqual(findEntity("light", 2), undefined, "and no more");
  const { lightstyles } = sv;
  assertEqual(lightstyles[32], "a", "the one that starts off");
  assertEqual(lightstyles[33], "m", "the one that starts on");
  for (const [on, off] of [[32, 33], [33, 32]]) {
    guests[0].heard = "";
    guestPlace(0, 600, 700, FLOOR);
    guestFrames(1);
    guestPlace(0, 500, 600, FLOOR);
    seconds(1.2);
    assertEqual(lightstyles[on], "m", on + " is on");
    assertEqual(lightstyles[off], "a", off + " is off");
    const sent = String.fromCharCode(svc_lightstyle, on) + "m";
    assert(guests[0].heard.includes(sent), "the player is sent it");
  }
  for (let style = 1; style <= 11; style++) {
    assert(
      new Set(lightstyles[style]).size > 1,
      "style " + style + " is animated",
    );
  }
});

Deno.test("base entities: an ambient sound is sent to who joins, and leaves no entity", () => {
  load();
  for (
    const [classname, name, x] of [
      ["ambient_water1", "ambience/water1.wav", 100],
      ["ambient_wind2", "ambience/wind2.wav", 300],
    ] as const
  ) {
    assertEqual(findEntity(classname), undefined, classname + " is gone");
    const message = new Uint8Array(15);
    const view = new DataView(message.buffer);
    message[0] = svc_spawnstaticsound2;
    [x, 200, 30].forEach((v, i) => view.setFloat32(1 + 4 * i, v, true));
    view.setInt16(13, sv.soundPrecache.indexOf(name), true);
    assert(signonHas([...message]), name + " is in the signon");
  }
});

Deno.test("base entities: a lift, a button and a door with sounds are heard, and a door without is silent", () => {
  load();
  const plat = entity("func_plat", 0);
  guestPlace(0, 464, 464, FLOOR + 9);
  seconds(0.5);
  assertEqual(played(plat, "move"), 1, "the lift sets off");
  assertEqual(played(plat, "stop"), 0, "and is on its way");
  seconds(1);
  assertEqual(played(plat, "stop"), 1, "the lift is up");

  guestPlace(0, 980, 512, FLOOR);
  walk(0, 0, 0.2);
  guestPlace(0, 270, 64, FLOOR);
  seconds(3);
  assertEqual(played(entity("func_button"), "button"), 1, "the button");
  assertEqual(played(wall("gate"), "move"), 1, "the gate sets off");
  assertEqual(played(wall("gate"), "stop"), 1, "and is open");
  const door = entity("func_door", 0);
  assert(door.v.origin[1] < -50, "the silent door is open too");
  assertEqual(played(door, "move"), 0, "without a sound");
});

/** The last sky a player was sent: density, red, green, blue and seconds */
const sky = (i: number) => {
  const skies = [...guests[i].heard.matchAll(/fog ([\d. ]+)\n/g)];
  return required(skies.at(-1), "a sky")[1].split(" ").map(Number);
};

const suns = () => [20, 21, 22].map((style) => sv.lightstyles[style]).join("");

Deno.test("base entities: the suns and the sky go round with the day, and who joins sees them as they are", () => {
  load(1, 0.1, "day");
  assertEqual(suns(), "yaa", "noon");
  seconds(2);
  const noon = sky(0);
  assert(noon[3] > noon[1], "a blue sky");
  seconds(10);
  assertEqual(suns()[2], "y", "a low sun in the evening");
  assert(suns()[0] < "m", "in place of the high one");
  const dusk = sky(0);
  assert(dusk[1] > dusk[3], "a red sky");
  seconds(12);
  assertEqual(suns(), "aaa", "midnight");
  const night = sky(0);
  assert(Math.max(...night.slice(1, 4)) < 0.15, "a dark sky");
  guestJoin(1);
  seconds(0.1);
  const first = required(guests[1].heard.match(/fog ([\d. ]+)\n/), "a sky")[1]
    .split(" ").map(Number);
  assertEqual(first.at(-1), 0, "who joins has no noon fading out");
  assert(Math.max(...first.slice(1, 4)) < 0.15, "but the same dark sky");
  seconds(9.5);
  assertEqual(suns()[1], "y", "the dawn's sun");
});

Deno.test("base entities: a map without a day sends who joins its own fog, not the last map's sky", () => {
  load(1, 0.1, "pads");
  assertEqual(sky(0).join(" "), "0 0.3 0.3 0.3 0", "no fog");
  const { ofs } = required(edFindField("fog"), "fog");
  edicts()[0]._intView[ofs] = edNewString("0.02 0.1 0.2 0.3");
  guestJoin(1);
  seconds(0.1);
  assertEqual(sky(1).map((n) => +n.toFixed(3)).join(" "), "0.02 0.1 0.2 0.3 0");
});

Deno.test("base entities: the weather clouds over, rains in its brush, thunders and clears up", () => {
  load(1, 0.1, "weather");
  const weather = entity("env_weather");
  /** Where each rain message since the last call is, as [mins, maxs] */
  const rain = () => {
    const bytes = new Uint8Array(guestDatagrams.splice(0));
    const view = new DataView(bytes.buffer);
    const found: number[][] = [];
    for (let i = 0; i < bytes.length - 26; i++) {
      if (bytes[i] !== svc_temp_entity || bytes[i + 1] !== TEDP_PARTICLERAIN) {
        continue;
      }
      found.push(
        [0, 1, 2, 3, 4, 5].map((k) => view.getFloat32(i + 2 + k * 4, true)),
      );
    }
    return found;
  };
  const sounded = (name: string) => {
    const number = sv.soundPrecache.indexOf("ambience/" + name + ".wav");
    const entity = edicts().indexOf(weather);
    return guestDatagrams.some((_, i) =>
      (guestDatagrams[i] | guestDatagrams[i + 1] << 8) >> 3 === entity &&
      guestDatagrams[i + 2] === number
    );
  };
  assertEqual(rain().length, 0, "dry at first");
  assertEqual(suns(), "yaa", "and sunny");

  seconds(6 + 10 + 3); // the longest it stays dry, and clouds over
  assert(sounded("rain1"), "the rain is heard");
  assert(sounded("thunder1"), "and the thunder");
  const drops = rain();
  assert(drops.length > 0, "it rains");
  for (const box of drops) {
    // setmodel makes a brush's bounds a unit bigger
    assertEqual(
      box.join(),
      "511,-1,177,1025,1025,257",
      "from the brush's top",
    );
  }
  const flashes = new Set();
  for (let i = 0; i < 260; i++) {
    seconds(0.1);
    flashes.add(suns()[0]);
  }
  assert(flashes.has("k") && flashes.has("m"), "a dull light, and a flash");

  rain();
  let dry = false;
  for (let i = 0; i < 20 && !dry; i++) {
    seconds(0.5);
    dry = rain().length === 0;
  }
  assert(dry, "it stops");
});

const ON_PAD = FLOOR + 8;
const OPEN = 122;
/** How often a func_wall is fired in n seconds */
function firings(shown: Edict, n: number): number {
  let fired = 0;
  for (let left = Math.round(n / hostTiming.hostFrametime); left > 0; left--) {
    const before = shown.v.frame;
    guestFrames(1);
    if (shown.v.frame !== before) fired++;
  }
  return fired;
}
const doorUp = () => entity("func_door").v.origin[2];
const pressed = () =>
  [0, 1, 2].map((n) => findEntity("func_pad", n)?.v.frame ?? "-").join("");

Deno.test("base entities: pads hold a door open while two players stand on them, together or apart", () => {
  for (const apart of [true, false]) {
    load(2, 0.1, "pads");
    assertEqual(pressed(), "000", "nobody is on them");
    guestPlace(0, 284, 100, ON_PAD);
    seconds(1);
    assertEqual(pressed(), "100", "one shows that it is pressed");
    assert(guests[0].heard.includes("1 more player needed"), "and who waits");
    assertEqual(guests[1].heard.includes("needed"), false, "not the others");
    assertEqual(doorUp(), 0, "one isn't enough");

    guestPlace(1, 317, apart ? 300 : 100, ON_PAD);
    assertEqual(firings(entity("func_wall"), 3.5), 1, "they fire it once");
    assertNear(doorUp(), OPEN, "the door is open for longer than its wait");
    guestPlace(1, 500, 900, FLOOR);
    seconds(0.8);
    assertNear(doorUp(), OPEN, "and for its wait after one leaves");
    seconds(1.5);
    assertEqual(doorUp(), 0, "then it shuts");
  }
});

Deno.test("base entities: pads never need more players than are still on their way", () => {
  load(1, 0.1, "pads");
  guestPlace(0, 300, 100, ON_PAD);
  seconds(1);
  assertNear(doorUp(), OPEN, "one alone gets through");

  load(3, 0.1, "pads");
  guestPlace(0, 300, 600, ON_PAD);
  guestPlace(1, 900, 100, FLOOR); // finishes
  seconds(1);
  assertEqual(wall("all").v.frame, 0, "there is another on their way");
  guestRunQc(2, prGlobalStruct().ClientDisconnect);
  svs.clients[2].active = false;
  seconds(0.5);
  assertEqual(wall("all").v.frame, 1, "until they leave");
});

Deno.test("base entities: pads go on working when a killtarget has removed one", () => {
  load(2, 0.1, "pads");
  guestPlace(1, 900, 900, FLOOR);
  seconds(0.5);
  guestPlace(0, 284, 300, ON_PAD);
  guestPlace(1, 317, 300, ON_PAD);
  seconds(1);
  assertNear(doorUp(), OPEN, "the other holds them both");

  // while they stand there
  load(3, 0.1, "pads");
  guestPlace(0, 284, 300, ON_PAD);
  guestPlace(1, 317, 300, ON_PAD);
  seconds(1);
  guestPlace(2, 900, 900, FLOOR);
  assertEqual(firings(entity("func_wall"), 1), 0, "it isn't fired again");
  assertEqual(findEntity("func_pad", 3), undefined, "a pad is gone");
  assertNear(doorUp(), OPEN, "and the door is held");
});

Deno.test("base entities: pads fire after their delay, and a door they hold against a player fires its own target once", () => {
  load(2, 0.1, "pads");
  const press = entity("func_door", 1);
  guestPlace(1, 600, 800, FLOOR + 64); // on the door, under the beam
  guestPlace(0, 300, 800, ON_PAD);
  seconds(0.9);
  assertEqual(press.v.origin[2], 0, "not before the delay");
  let highest = 0;
  let fired = 0;
  for (let i = 0; i < 40; i++) {
    fired += firings(wall("pressed"), 0.1);
    highest = Math.max(highest, press.v.origin[2]);
  }
  assert(highest > 10 && highest < 50, "the player is in the way: " + highest);
  assertEqual(fired, 1, "the door's target");
});
