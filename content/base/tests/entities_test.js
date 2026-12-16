// The base's map entities (content/base/qc/triggers.qc, movers.qc and
// targets.qc), played by one and two players in a room built here: doors, a
// button, lifts, walls, triggers and teleporters. The boxes have no faces, so
// how they look is for the browser (docs/wiki/trenchbroom.md).

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { serverRealm, spawnMap } from "../../../tests/support/server_realm.ts";
import {
  guestEdict,
  guestFrames,
  guestJoin,
  guestPlace,
  guests,
} from "../../../tests/support/guests.ts";
import { comAddPack, comOpenBlobPak } from "../../../src/fs/game_files.ts";
import { cvarSetValue } from "../../../src/console/cvar.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { FL_ONGROUND } from "../../../src/sim/edict_constants.ts";
import { prGetString } from "../../../src/vm/progs.ts";
import { sv, svs } from "../../../src/server/state.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { Room_Build, Room_Parse } from "../gen/room.js";

const FLOOR = 24; // a standing player's origin
const START = [64, 64, FLOOR];

/** A trigger_multiple to stand on, that fires target */
const pad = (x, y, keys) => ({
  keys: { classname: "trigger_multiple", wait: "1", ...keys },
  mins: [x - 8, y - 8, 0],
  maxs: [x + 8, y + 8, 16],
});

const ENTITIES = [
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
];

await serverRealm({ argv: ["-listen", "4"] });
comAddPack(
  await comOpenBlobPak(
    new Blob([Pak_Write([{
      name: "maps/entities.bsp",
      data: Room_Build(
        Room_Parse("entities", {
          title: "entities",
          size: [1024, 1024, 256],
          light: [64, 176],
          start: { origin: START, angle: 0 },
          spawns: [[64, 160, FLOOR]],
        }),
        ENTITIES,
      ),
    }])]),
    "pak1.pak",
  ),
);
hostTiming.hostFrametime = 0.05;
cvarSetValue("deathmatch", 0);
cvarSetValue("coop", 1);

/** Starts the map again with this many players, on the floor */
function load(players = 1) {
  for (const client of svs.clients) client.active = false;
  spawnMap("entities");
  for (let i = 0; i < players; i++) guestJoin(i);
  seconds(0.5);
}

function seconds(n) {
  guestFrames(Math.round(n / hostTiming.hostFrametime));
}

/** The nth entity of a class that is still there */
function entity(classname, n = 0) {
  const found = sv.edicts.slice(0, sv.numEdicts).filter((e) =>
    e.free === false && prGetString(e.v.classname) === classname
  );
  return found[n];
}

function wall(targetname) {
  return sv.edicts.slice(0, sv.numEdicts).find((e) =>
    e.free === false && prGetString(e.v.targetname) === targetname
  );
}

function walk(i, yaw, time) {
  guests[i].yaw = yaw;
  guests[i].forward = 200;
  seconds(time);
  guests[i].forward = 0;
}

const origin = (i) => [...guestEdict(i).v.origin];

function assertNear(actual, expected, what, slack = 1) {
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

Deno.test("base entities: trigger_once removes its killtarget and fires its target, one time", () => {
  load();
  guestPlace(0, 64, 300, FLOOR);
  guestFrames(1);
  assertEqual(wall("barrier"), undefined, "the barrier is gone");
  assertEqual(wall("lamp").v.frame, 1, "the lamp is on");
  seconds(2);
  assertEqual(wall("lamp").v.frame, 1, "and was fired once");
  assertEqual(entity("trigger_once"), undefined, "the trigger is gone");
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
