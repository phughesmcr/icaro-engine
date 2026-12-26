// The base's runs (content/base/qc/run.qc), played by one to three players in a
// room built here: checkpoints, the clock, the finish, the results and
// pickups. What the HUD draws of them is in tests/games/icaro/icaro_game_test.ts.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { serverRealm, spawnMap } from "../../../tests/support/server_realm.ts";
import {
  guestEdict,
  guestFrames,
  guestJoin,
  guestPlace,
  guestRunQc,
  guests,
} from "../../../tests/support/guests.ts";
import { required } from "../../../tests/support/required.ts";
import { comAddPack, comOpenBlobPak } from "../../../src/fs/game_files.ts";
import { cvarSetValue } from "../../../src/console/cvar.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { FL_ONGROUND } from "../../../src/sim/edict_constants.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { prGlobalStruct, qcvm } from "../../../src/vm/progs.ts";
import type { Edict } from "../../../src/vm/edict_mem.ts";
import { edFindField, edFindGlobal } from "../../../src/vm/edict.ts";
import { svCustomizeEntity } from "../../../src/server/candidates.ts";
import { sv, svCustomstats, svs } from "../../../src/server/state.ts";
import { svc_intermission } from "../../../src/net/protocol/protocol_defs.ts";
import { Pak_Write } from "../../../tools/formats/pak.ts";
import { Room_Build, Room_Parse, type RoomEntity } from "../gen/room.ts";
import type { Vec3 } from "../gen/vec.ts";

const FLOOR = 24; // a standing player's origin
const START: Vec3 = [64, 64, FLOOR];
const TIC = 1 / 64; // a fraction that floats hold

type Keys = RoomEntity["keys"];

const brush = (
  classname: string,
  x: number,
  y: number,
  keys: Keys = {},
  half = 16,
): RoomEntity => ({
  keys: { classname, ...keys },
  mins: [x - half, y - half, 0],
  maxs: [x + half, y + half, 32],
});
const lamp = (targetname: string): RoomEntity => ({
  keys: { classname: "func_wall", targetname },
  mins: [1000, 1000, 200],
  maxs: [1010, 1010, 210],
});
const pickup = (x: number, y: number, keys: Keys = {}): RoomEntity => ({
  keys: { classname: "item_pickup", origin: `${x} ${y} 24`, ...keys },
});

const CHECKPOINTS: readonly RoomEntity[] = [
  brush("trigger_checkpoint", 300, 100, { angle: "90" }),
  brush("trigger_checkpoint", 300, 300, { target: "mark", message: "Halfway" }),
  {
    keys: {
      classname: "info_teleport_destination",
      targetname: "mark",
      origin: "400 300 0",
      angle: "180",
    },
  },
  brush("trigger_respawn", 500, 100, { message: "Oops" }),
  // a pillar with room for one, and the checkpoint on it
  {
    keys: { classname: "func_wall" },
    mins: [680, 280, 0],
    maxs: [720, 320, 40],
  },
  {
    keys: { classname: "trigger_checkpoint", targetname: "pillar" },
    mins: [680, 280, 40],
    maxs: [720, 320, 72],
  },
  // lava beside a checkpoint: 48 units to the east, where a second player
  // would come back first
  brush("trigger_checkpoint", 300, 700),
  brush("trigger_respawn", 380, 700, {}, 24),
  brush("trigger_once", 362, 700, { message: "Wrong" }, 8),
  // a post narrower than a player, with a ledge of the same height near it
  {
    keys: { classname: "func_wall" },
    mins: [688, 688, 0],
    maxs: [712, 712, 40],
  },
  {
    keys: { classname: "func_wall" },
    mins: [770, 660, 0],
    maxs: [830, 740, 40],
  },
  {
    keys: { classname: "trigger_checkpoint", message: "Post" },
    mins: [688, 688, 40],
    maxs: [712, 712, 72],
  },
  // two that a player can be in at once
  brush("trigger_checkpoint", 500, 300, { message: "First" }),
  brush("trigger_checkpoint", 540, 300, { message: "Second" }),
  // two platforms with lava between them, under one checkpoint
  {
    keys: { classname: "func_wall" },
    mins: [200, 780, 0],
    maxs: [280, 860, 100],
  },
  {
    keys: { classname: "func_wall" },
    mins: [440, 780, 0],
    maxs: [520, 860, 100],
  },
  {
    keys: { classname: "trigger_respawn" },
    mins: [280, 740, 0],
    maxs: [440, 900, 20],
  },
  {
    keys: { classname: "trigger_checkpoint", message: "Gap" },
    mins: [220, 800, 100],
    maxs: [500, 840, 160],
  },
  // a bridge over lava that a trigger takes away, with a checkpoint on it
  {
    keys: { classname: "func_wall", targetname: "bridge" },
    mins: [800, 500, 0],
    maxs: [1000, 600, 100],
  },
  {
    keys: { classname: "trigger_respawn" },
    mins: [760, 460, 0],
    maxs: [1020, 640, 20],
  },
  {
    keys: { classname: "trigger_checkpoint" },
    mins: [880, 530, 100],
    maxs: [920, 570, 132],
  },
  brush("trigger_once", 900, 400, { killtarget: "bridge" }),
  // a balcony, and a checkpoint with its middle past the edge
  {
    keys: { classname: "func_wall" },
    mins: [100, 900, 0],
    maxs: [200, 1000, 150],
  },
  {
    keys: { classname: "trigger_checkpoint", message: "Balcony" },
    mins: [160, 930, 150],
    maxs: [300, 970, 182],
  },
  // a door to stand on, and a checkpoint with its middle past the door's edge
  {
    keys: { classname: "func_door", targetname: "shut" },
    mins: [100, 600, 0],
    maxs: [200, 700, 100],
  },
  {
    keys: { classname: "trigger_checkpoint", message: "Door" },
    mins: [160, 630, 100],
    maxs: [300, 670, 132],
  },
  // one whose target is in the lava
  brush("trigger_checkpoint", 700, 900, { target: "lava" }),
  {
    keys: {
      classname: "info_teleport_destination",
      targetname: "lava",
      origin: "360 820 0",
    },
  },
  // a brush that reaches into the floor, and one that hangs over it
  {
    keys: { classname: "trigger_checkpoint", message: "Low" },
    mins: [280, 480, -60],
    maxs: [320, 520, 40],
  },
  {
    keys: { classname: "trigger_checkpoint", message: "High" },
    mins: [480, 480, 70],
    maxs: [520, 520, 130],
  },
];

const MAPS = {
  checkpoints: CHECKPOINTS,
  course: [
    ...CHECKPOINTS,
    brush("trigger_timer", 64, 64, {}, 40),
    brush("trigger_finish", 800, 100, {
      map: "next",
      wait: "5",
      target: "flag",
      killtarget: "line",
      targetname: "line",
    }),
    lamp("flag"),
  ],
  // no timer, no map, no limit, and somewhere to see the results from
  endless: [
    brush("trigger_finish", 800, 100, { wait: "-1" }),
    {
      keys: {
        classname: "info_intermission",
        origin: "512 512 200",
        mangle: "30 45 0",
      },
    },
  ],
  pickups: [
    pickup(300, 100, { target: "all", targetname: "first" }),
    pickup(400, 100, { target: "all", count: "5" }),
    lamp("all"),
    pickup(300, 300, { target: "each", spawnflags: "1" }),
    pickup(400, 300, { target: "each", spawnflags: "1" }),
    lamp("each"),
    // a start area, and something that takes the first pickup away
    brush("trigger_timer", 64, 64, {}, 40),
    brush("trigger_once", 600, 600, { killtarget: "first" }),
  ],
  invites: [
    brush("trigger_invite", 300, 100, { targetname: "spot" }),
    brush("trigger_invite", 300, 300),
    brush("trigger_once", 600, 600, { killtarget: "spot" }),
  ],
} satisfies Record<string, readonly RoomEntity[]>;

await serverRealm({ argv: ["-listen", "4"] });
comAddPack(required(
  await comOpenBlobPak(
    new Blob([Pak_Write(
      Object.entries(MAPS).map(([name, entities]) => ({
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

function load(map: keyof typeof MAPS, players = 1): void {
  for (const client of svs.clients) client.active = false;
  spawnMap(map);
  hostTiming.hostFrametime = TIC;
  for (let i = 0; i < players; i++) guestJoin(i);
  seconds(0.25);
}

const seconds = (n: number) => guestFrames(Math.round(n / TIC));

function visit(i: number, x: number, y: number, z = FLOOR): void {
  guestPlace(i, x, y, z);
  guestFrames(1);
}

const fieldOfs = (name: string) => required(edFindField(name), name).ofs;
const field = (ent: Edict, name: string) => ent._floatView[fieldOfs(name)];
const player = (i: number, name: string) => field(guestEdict(i), name);
const global = (name: string) =>
  qcvm.prGlobalsFloat[required(edFindGlobal(name), name).ofs];
const origin = (i: number) => [...guestEdict(i).v.origin];
const isDuring = () => global("results_at") > 0;
const leave = (i: number) => {
  guestRunQc(i, prGlobalStruct().ClientDisconnect);
  svs.clients[i].active = false;
};
const entities = () =>
  required(sv.edicts, "edicts").slice(0, sv.numEdicts)
    .filter((e) => e.free === false);
const find = (targetname: string) =>
  entities().find((e) => prGetString(e.v.targetname) === targetname);
const named = (targetname: string) => required(find(targetname), targetname);

function assertAt(i: number, [x, y, z]: Vec3, what: string, slack = 1): void {
  const at = origin(i);
  assert(
    Math.hypot(at[0] - x, at[1] - y) <= slack && Math.abs(at[2] - z) <= 4,
    `${what}: at ${at}, not ${[x, y, z]}`,
  );
  assert((guestEdict(i).v.flags & FL_ONGROUND) !== 0, what + ": standing");
}

Deno.test("base runs: a player who falls goes back to the last checkpoint they touched", () => {
  load("checkpoints");
  visit(0, 500, 100);
  seconds(0.5);
  assertAt(0, START, "none yet: the start");
  assert(guests[0].heard.includes("Oops"), "the pit's message");

  visit(0, 300, 100);
  seconds(0.5);
  assertEqual(guests[0].heard.split("Checkpoint").length, 2, "told once");
  visit(0, 500, 100);
  seconds(0.5);
  assertEqual(guests[0].yaw, 90, "facing the checkpoint's angle");
  assertAt(0, [300, 100, FLOOR], "in the middle of the trigger");

  visit(0, 300, 300);
  assert(guests[0].heard.includes("Halfway"), "a message of its own");
  visit(0, 500, 100);
  seconds(0.5);
  assertAt(0, [400, 300, FLOOR], "at the checkpoint's target");

  for (const x of [300, 500]) {
    visit(0, x, 500, x === 300 ? FLOOR : 60);
    visit(0, 500, 100);
    seconds(0.5);
    assertAt(0, [x, 500, FLOOR], "on the floor, wherever the brush ends");
  }

  visit(0, 400, 300);
  visit(0, 300, 300);
  visit(0, 900, 900);
  guestRunQc(0, prGlobalStruct().ClientKill);
  seconds(0.5);
  assertAt(0, [400, 300, FLOOR], "kill does the same");
  assertEqual(svCustomstats.length, 0, "a map with no clock sends none");
});

Deno.test("base runs: players who fall together come back side by side", () => {
  load("checkpoints", 3);
  for (let i = 0; i < 3; i++) visit(i, 300, 100);
  for (let i = 0; i < 3; i++) guestPlace(i, 500, 100, FLOOR);
  guestFrames(1);
  seconds(0.5);
  for (let i = 0; i < 3; i++) {
    assertAt(i, [300, 100, FLOOR], "player " + i, 49);
    for (let j = 0; j < i; j++) {
      const [a, b] = [origin(i), origin(j)];
      assert(
        Math.abs(a[0] - b[0]) >= 32 || Math.abs(a[1] - b[1]) >= 32,
        `${i} and ${j} overlap: ${a} and ${b}`,
      );
    }
  }
});

Deno.test("base runs: nobody comes back in what they fell into, or off the post they stood on", () => {
  load("checkpoints", 2);
  visit(0, 300, 700);
  visit(1, 300, 700);
  guestPlace(0, 300, 700, FLOOR);
  guests[1].heard = "";
  visit(1, 500, 100);
  seconds(1);
  assertEqual(guests[1].heard.split("Oops").length, 2, "one fall");
  const [x, y] = origin(1);
  assert(Math.hypot(x - 300, y - 700) < 97 && x < 340, `beside: ${x} ${y}`);
  assertEqual(guests[1].heard.includes("Wrong"), false, "and nowhere else");

  visit(0, 700, 700, 40 + FLOOR);
  visit(0, 500, 100);
  seconds(0.5);
  const at = origin(0);
  assertEqual([at[0], at[1]].join(), "700,700", "on the post");
  assert(at[2] > 60, "and not under it");
});

Deno.test("base runs: a checkpoint over a drop is where the first player in it stood", () => {
  load("checkpoints");
  const on = 100 + FLOOR;
  visit(0, 360, 820, on);
  assertEqual(guests[0].heard.includes("Gap"), false, "not from the air");
  seconds(1);
  assertAt(0, START, "so they fall to the start");

  visit(0, 240, 820, on);
  seconds(0.1);
  assert(guests[0].heard.includes("Gap"), "but standing in it");
  for (let i = 0; i < 2; i++) {
    visit(0, 360, 820, on);
    seconds(1);
    assertAt(0, [240, 820, on], "back on the platform");
  }

  // reached in the air, with a floor a long way under the middle
  const high = 150 + FLOOR;
  visit(0, 180, 950, high + 20);
  assertEqual(guests[0].heard.includes("Balcony"), false, "not on the way");
  seconds(1);
  assert(guests[0].heard.includes("Balcony"), "but on landing");
  visit(0, 500, 100);
  seconds(1);
  assertAt(0, [180, 950, high], "on the balcony, not under it");

  visit(0, 900, 550, on);
  seconds(0.1);
  visit(0, 900, 400);
  visit(0, 500, 100);
  seconds(3);
  assertAt(0, START, "the bridge has gone");

  visit(0, 700, 900);
  visit(0, 500, 100);
  seconds(1);
  assertAt(0, START, "a target in the lava is no use");
});

Deno.test("base runs: a checkpoint over a drop is not where a player on a mover stood", () => {
  load("checkpoints");
  // landing on a door, in a checkpoint whose middle is past its edge
  visit(0, 180, 650, 100 + FLOOR + 20);
  seconds(1);
  assertAt(0, [180, 650, 100 + FLOOR], "standing on the door");
  visit(0, 500, 100);
  seconds(1);
  assertAt(0, START, "not back on the door");
});

Deno.test("base runs: a player in two checkpoints has the first until they leave it", () => {
  load("checkpoints");
  visit(0, 520, 300);
  seconds(1);
  const first = guests[0].heard.includes("First") ? "First" : "Second";
  const other = first === "First" ? "Second" : "First";
  assertEqual(guests[0].heard.split(first).length, 2, "told once");
  assertEqual(guests[0].heard.includes(other), false, "of one");
  visit(0, other === "First" ? 480 : 560, 300);
  assert(guests[0].heard.includes(other), "then the other");
});

Deno.test("base runs: where there is no room beside a checkpoint, who stands on it makes way", () => {
  load("checkpoints", 2);
  visit(1, 700, 300, 40 + FLOOR);
  visit(1, 900, 900);
  visit(0, 700, 300, 40 + FLOOR);
  seconds(0.5);
  visit(1, 500, 100);
  seconds(0.5);
  assertAt(1, [700, 300, 40 + FLOOR], "the one who fell");
  assertAt(0, START, "the one who stood there");
});

Deno.test("base runs: a player who has to make way keeps their run", () => {
  load("course", 2);
  for (const i of [1, 0]) {
    visit(i, 700, 300, 40 + FLOOR);
    if (i === 1) visit(1, 900, 900);
  }
  seconds(2);
  const clock = player(0, "run_clock");
  visit(1, 500, 100);
  seconds(1);
  assertAt(0, START, "who stood there");
  assertEqual(player(0, "run_state"), 2, "still going");
  assertEqual(player(0, "run_clock"), clock, "since the same time");
  visit(0, 600, 600);
  seconds(0.5);
  visit(0, 64, 64);
  assertEqual(player(0, "run_state"), 1, "walking back in begins again");
});

Deno.test("base runs: the clock starts on leaving the start area, and again after a return to it", () => {
  load("course");
  assertEqual(player(0, "run_state"), 1, "waiting");
  assertEqual(player(0, "run_clock"), 0, "at 0");
  seconds(2);
  guestPlace(0, 300, 100, FLOOR);
  const left = sv.time;
  seconds(1);
  assertEqual(player(0, "run_state"), 2, "going");
  assert(Math.abs(player(0, "run_clock") - left) <= 2 * TIC, "since it left");

  visit(0, 64, 64);
  assertEqual(player(0, "run_state"), 1, "waiting again");
  visit(0, 500, 100);
  seconds(0.5);
  assertAt(0, START, "with no checkpoint left over from the last run");
});

Deno.test("base runs: the first to finish starts the countdown, and then everyone sees the results", () => {
  load("course", 2);
  guestPlace(0, 600, 600, FLOOR);
  guestPlace(1, 600, 700, FLOOR);
  seconds(3);
  visit(0, 800, 100);
  const time = player(0, "run_clock");
  assert(Math.abs(time - 3) <= 4 * TIC, "its time: " + time);
  assertEqual(global("run_times[0]"), time, "for everyone's list");
  assertEqual(player(0, "run_state"), 3, "done");
  assert(
    guests[1].heard.includes("guest0") &&
      guests[1].heard.includes(" finished in "),
    "the others are told: " + guests[1].heard,
  );
  assertEqual(named("flag").v.frame, 1, "its target is fired");
  assertEqual(find("line"), undefined, "and it can remove itself");

  seconds(4.5);
  assertEqual(isDuring(), false, "the other has 5 seconds");
  guests[0].heard = guests[1].heard = "";
  visit(0, 64, 64);
  assertEqual(player(0, "run_clock"), time, "a finished run stays finished");
  const told = (i: number) =>
    guests[i].heard.includes(String.fromCharCode(svc_intermission));
  assert(!told(0) && !told(1), "nobody is told yet");
  seconds(0.7);
  assertEqual(isDuring(), true, "then the results");
  for (const i of [0, 1]) {
    assertEqual(guestEdict(i).v.movetype, 0, "player " + i + " stops");
    assert(told(i), "player " + i + " is told");
  }

  guestJoin(2);
  seconds(0.1);
  assertEqual(guestEdict(2).v.movetype, 0, "one who joins now stops too");
  assert(told(2), "and is told");
  assertEqual(global("run_times[1]"), 0, "one who didn't finish has no time");

  guests[1].buttons = 2;
  seconds(2);
  assertEqual(svs.changelevelIssued, false, "time to read them");
  seconds(1.2);
  assertEqual(svs.changelevelIssued, true, "then a jump goes on");
});

Deno.test("base runs: the results come at once when nobody is left to wait for, and end by themselves", () => {
  load("endless", 3);
  visit(0, 800, 100);
  seconds(60);
  assertEqual(isDuring(), false, "a wait of -1 has no limit");
  leave(1);
  visit(2, 800, 100);
  seconds(0.2);
  assertEqual(isDuring(), true, "two finished and one left");
  assertEqual(origin(0).join(), "512,512,200", "seen from info_intermission");
  assertEqual(guestEdict(0).v.angles[0], 30, "looking along its mangle");
  seconds(19);
  assertEqual(svs.changelevelIssued, false, "the results stay");
  seconds(1.5);
  assertEqual(svs.changelevelIssued, true, "for 20 seconds");
});

Deno.test("base runs: a pickup is for the first who comes, and the last one fires their target", () => {
  load("pickups", 2);
  assertEqual(global("pickups_all"), 8, "what there is to collect");
  visit(0, 300, 100);
  visit(1, 300, 100);
  assertEqual(guestEdict(0).v.frags, 1, "the first has it");
  assertEqual(guestEdict(1).v.frags, 0, "the second doesn't");
  assertEqual(named("all").v.frame, 0, "one is left");
  visit(1, 400, 100);
  assertEqual(guestEdict(1).v.frags, 5, "worth its count");
  assertEqual(named("all").v.frame, 1, "that was the last");
  seconds(0.2);
  assertEqual(
    entities().filter((e) => prGetString(e.v.model) === "progs/pickup.mdl")
      .length,
    2,
    "both are gone",
  );
});

Deno.test("base runs: a pickup that a killtarget removes is no longer counted", () => {
  load("pickups");
  visit(0, 600, 600);
  assertEqual(global("pickups_all"), 7, "one less to collect");
  visit(0, 400, 100);
  assertEqual(named("all").v.frame, 1, "what is left is the last");
});

Deno.test("base runs: a pickup with spawnflag 1 is there for every player once", () => {
  load("pickups", 2);
  const ofs = fieldOfs("customizeentityforclient");
  const coin = required(
    entities().find((e) =>
      prGetString(e.v.classname) === "item_pickup" && e.v.spawnflags === 1
    ),
    "an item_pickup with spawnflag 1",
  );
  const seen = (i: number) =>
    svCustomizeEntity(coin._intView[ofs], coin, guestEdict(i));
  visit(0, 300, 300);
  seconds(0.2);
  assertEqual(guestEdict(0).v.frags, 1, "once, however long they stay");
  assertEqual(seen(0), false, "gone for who has it");
  assertEqual(seen(1), true, "there for who hasn't");

  visit(1, 400, 300);
  assertEqual(named("each").v.frame, 0, "nobody has both");
  visit(0, 400, 300);
  assertEqual(named("each").v.frame, 1, "one player has");

  visit(0, 64, 64);
  assertEqual(guestEdict(0).v.frags, 0, "a new run starts with none");
  assertEqual(seen(0), true, "and they are back");
  visit(0, 300, 300);
  leave(0);
  guestJoin(0);
  assertEqual(guestEdict(0).v.frags, 0, "with no score");
  assertEqual(seen(0), true, "there for the next player in the slot");
});

Deno.test("base runs: a trigger_invite opens the invite screen for whoever walks in, once each time", () => {
  load("invites", 2);
  const asked = (i: number) =>
    guests[i].heard.split("menu_invite\n").length - 1;

  visit(0, 300, 100);
  seconds(1);
  assertEqual(asked(0), 1, "once, however long they stay");
  assertEqual(asked(1), 0, "and only for them");
  visit(1, 300, 100);
  assertEqual(asked(1), 1, "somebody else has their own");

  visit(0, 500, 100);
  assertEqual(asked(0), 1, "not for walking out");
  visit(0, 300, 100);
  assertEqual(asked(0), 2, "again when they come back");
  visit(0, 300, 300);
  seconds(0.1);
  assertEqual(asked(0), 3, "or go to another");

  visit(1, 600, 600);
  visit(1, 300, 300);
  assertEqual(asked(1), 2, "also when the one they were in is gone");
});
