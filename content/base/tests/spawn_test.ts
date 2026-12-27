// Where the base's QuakeC (content/base/qc/client.qc) puts players in a game with more
// than one: spawn selection and the telefrag. A file of its own because the
// server needs 16 client slots (play_test.ts plays alone). A server realm with
// players who have no connection (tests/support/guests.ts). The realm boots
// once per process, so the tests run in order.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { serverRealm, spawnMap } from "../../../tests/support/server_realm.ts";
import { fileURLToPath } from "node:url";
import { cvarSetValue } from "../../../src/console/cvar.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { prGlobalStruct } from "../../../src/vm/progs.ts";
import { svs } from "../../../src/server/state.ts";
import {
  guestEdict as player,
  guestFrames,
  guestJoin as join_guest,
  guestPlace,
  guestRunQc as run_qc,
  guests,
} from "../../../tests/support/guests.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { Map_StartOrigins } from "../gen/map.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));
const MAX_PLAYERS = 16;

// the realm mounts the base pak built from these
const sources = Base_ReadSources(BASE_DIR);
const startOrigin = Map_StartOrigins(sources, "info_player_start")[0];

await serverRealm({ argv: ["-listen", `${MAX_PLAYERS}`] });

/** Loads a map with player 0 alone in it */
function load(map: string, coop: 0 | 1): void {
  for (let i = 0; i < svs.maxclients; i++) svs.clients[i].active = false;
  cvarSetValue("coop", coop);
  cvarSetValue("deathmatch", coop === 1 ? 0 : 1);
  spawnMap(map);
  join_guest(0);
}

/** Server frames with every player in `walking` holding forward, facing yaw */
function frames(n: number, walking: readonly number[] = [], yaw = 180): void {
  guests.forEach((guest, i) => {
    guest.forward = walking.includes(i) ? 200 : 0;
    if (guest.forward !== 0) guest.yaw = yaw;
  });
  guestFrames(n);
}

/** Puts a player at x, y on the floor */
function place(i: number, x: number, y: number): void {
  guestPlace(i, x, y, startOrigin[2]);
}

/** The pairs of active players whose hulls (32 x 32 x 56) overlap */
function overlaps() {
  const out: string[] = [];
  for (let i = 0; i < svs.maxclients; i++) {
    for (let j = i + 1; j < svs.maxclients; j++) {
      if (svs.clients[i].active === false) continue;
      if (svs.clients[j].active === false) continue;
      const a = player(i).v.origin;
      const b = player(j).v.origin;
      if (
        Math.abs(a[0] - b[0]) < 32 && Math.abs(a[1] - b[1]) < 32 &&
        Math.abs(a[2] - b[2]) < 56
      ) out.push(i + "+" + j);
    }
  }
  return out.join();
}

function at(i: number, origin: readonly number[]): boolean {
  const o = player(i).v.origin;
  return Math.abs(o[0] - origin[0]) < 1 && Math.abs(o[1] - origin[1]) < 1;
}

/** Walks the players and checks that each one gets somewhere */
function assert_all_walk(who: readonly number[]): void {
  frames(10);
  const before = who.map((i) => player(i).v.origin[0]);
  frames(15, who);
  who.forEach((i, n) => {
    const moved = before[n] - player(i).v.origin[0];
    assert(moved > 10, "player " + i + " moved " + moved);
  });
}

Deno.test("base spawn: in coop a second player joins beside the first, and both walk", () => {
  load("start", 1);
  assert(at(0, startOrigin), "the first player is at the start");
  join_guest(1);
  frames(5);
  assertEqual(overlaps(), "", "overlapping players");
  assert(at(0, startOrigin), "the first player stays at the start");
  assert_all_walk([0, 1]);
});

for (const map of ["start", "next"]) {
  Deno.test(`base spawn: a full deathmatch of ${map} has every player apart and able to walk`, () => {
    load(map, 0);
    for (let i = 1; i < MAX_PLAYERS; i++) {
      join_guest(i);
      frames(2);
    }
    assertEqual(overlaps(), "", "overlapping players");
    for (let i = 0; i < MAX_PLAYERS; i++) {
      assertEqual(prGetString(player(i).v.classname), "player", "classname");
    }
    // away from the pool in start and the exit in next, both to the east
    assert_all_walk([...Array(MAX_PLAYERS).keys()]);
  });
}

Deno.test("base spawn: kill respawns a player clear of the others", () => {
  load("start", 0);
  join_guest(1);
  join_guest(2);
  frames(2);
  for (let n = 0; n < 8; n++) {
    run_qc(1, prGlobalStruct().ClientKill);
    frames(2);
    assertEqual(overlaps(), "", "overlapping players after kill " + n);
  }
});

Deno.test("base spawn: with every spawn point taken, the player on the one used is moved to a clear one", () => {
  load("start", 1);
  const spots = Map_StartOrigins(sources, "info_player_coop");
  assertEqual(spots.length, MAX_PLAYERS - 1, "coop spots besides the start");
  // players on all but the first two spots, and one between those two, which
  // is close enough to both that neither is chosen but touches neither
  for (let i = 1; i <= 13; i++) {
    join_guest(i);
    place(i, spots[i + 1][0], spots[i + 1][1]);
  }
  join_guest(14);
  place(
    14,
    (spots[0][0] + spots[1][0]) / 2,
    (spots[0][1] + spots[1][1]) / 2,
  );
  frames(30);
  assertEqual(overlaps(), "", "before the last player joins");
  assert(at(0, startOrigin), "player 0 is at the start");

  join_guest(15);
  frames(30);
  assert(at(15, startOrigin), "the new player is at the start");
  assert(
    at(0, spots[0]) || at(0, spots[1]),
    "player 0 was moved to a clear spot: " + [...player(0).v.origin],
  );
  assertEqual(overlaps(), "", "overlapping players");
});

Deno.test("base spawn: a player who left doesn't hold a spawn point", () => {
  load("start", 1);
  join_guest(1);
  run_qc(1, prGlobalStruct().ClientDisconnect);
  svs.clients[1].active = false;
  assertEqual(player(1).v.solid, 0, "the empty slot is not solid");
  run_qc(0, prGlobalStruct().ClientDisconnect);
  join_guest(2);
  assert(at(2, startOrigin), "the start is free again");
});
