// The floor probes that id's C runs with MOVE_NOMONSTERS: SV_CheckBottom
// (WinQuake/sv_move.c) and the edge-friction probe in SV_UserFriction
// (WinQuake/sv_user.c). C passes `true` there, which is 1, MOVE_NOMONSTERS,
// so a monster below a ledge is not floor. The port once passed JS `true`,
// which never equals MOVE_NOMONSTERS, so these probes clipped against
// monsters too.

import { assert, assertExists } from "../support/assert.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "../../src/sim/model/bspfile.ts";
import { Model } from "../../src/sim/model/types.ts";
import type { Edict } from "../../src/vm/edict_mem.ts";
import { prAllocEdicts } from "../../src/vm/progs_init.ts";
import { SOLID_BSP, SOLID_SLIDEBOX } from "../../src/sim/limits.ts";
import { sv } from "../../src/server/state.ts";
import {
  FL_FLY,
  FL_ONGROUND,
  MOVETYPE_PUSH,
  MOVETYPE_STEP,
  MOVETYPE_WALK,
} from "../../src/sim/edict_constants.ts";
import { svClearWorld, svLinkEdict } from "../../src/sim/world.ts";
import { svCheckBottom, svNewChaseDir } from "../../src/server/monster_move.ts";
import { svClientThink } from "../../src/server/client_think.ts";
import { serverState } from "../support/server_state.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import { monsterMoveDeps } from "../../src/server/monster_move.ts";
import { makeHull } from "../support/hull.ts";
import { makeClient } from "../support/sv_client_fixtures.ts";
import { zeroedGlobals } from "../support/vm_words.ts";
await import("../support/server_calls.ts");

function axisPlane(type: number, dist: number) {
  const normal = new Float32Array(3);
  normal[type] = 1;
  return { type: type, dist: dist, normal: normal, signbits: 0 };
}

// A ledge: solid floor for x < 0 and z < 0, empty everywhere else, so the
// floor's top is z = 0 and its edge is the plane x = 0. Every probe here is a
// point trace, so hull 0 is the only one used; the others are the same tree.
function ledgeHull() {
  return makeHull({
    clipnodes: [
      { planenum: 0, children: [CONTENTS_EMPTY, 1] },
      { planenum: 1, children: [CONTENTS_EMPTY, CONTENTS_SOLID] },
    ],
    planes: [axisPlane(2, 0), axisPlane(0, 0)],
    firstclipnode: 0,
    lastclipnode: 1,
    clipMins: new Float32Array(3),
    clipMaxs: new Float32Array(3),
  });
}

// A floor for x < -4, z = 0, and a step down of 8 for x > 4, with a drop that
// has no bottom between them
function splitFloorHull() {
  return makeHull({
    clipnodes: [
      { planenum: 0, children: [1, 2] },
      { planenum: 1, children: [CONTENTS_EMPTY, CONTENTS_SOLID] },
      { planenum: 2, children: [CONTENTS_EMPTY, 3] },
      { planenum: 3, children: [CONTENTS_EMPTY, CONTENTS_SOLID] },
    ],
    planes: [
      axisPlane(0, 4),
      axisPlane(2, -8),
      axisPlane(0, -4),
      axisPlane(2, 0),
    ],
    firstclipnode: 0,
    lastclipnode: 3,
    clipMins: new Float32Array(3),
    clipMaxs: new Float32Array(3),
  });
}

const MONSTER_MINS = [-16, -16, -24];
const MONSTER_MAXS = [16, 16, 40];

function placeBox(
  ent: Edict,
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
) {
  for (let i = 0; i < 3; i++) {
    ent.v.origin[i] = origin[i];
    ent.v.mins[i] = mins[i];
    ent.v.maxs[i] = maxs[i];
    ent.v.size[i] = maxs[i] - mins[i];
  }
}

// Returns what fn does over the ledge world, with edict 1 as the mover and
// edict 2 as the other monster, a big one (64 wide, x 0 to 64, y -32 to 32).
// With `below` it stands on nothing past the edge, its top 10 units under the
// floor (within STEPSIZE, 18) and under the mover's overhanging side; without
// it, edict 2 is not linked.
function withLedgeWorld<T>(
  below: boolean,
  fn: (mover: Edict) => T,
  hull = ledgeHull(),
): T {
  const worldmodel = Object.assign(new Model(), {
    type: 0,
    hulls: [hull, hull, hull],
    mins: new Float32Array([-1024, -1024, -1024]),
    maxs: new Float32Array([1024, 1024, 1024]),
  });
  const edicts = prAllocEdicts(3, 105);
  const models = new Array<Model | null>(256).fill(null);
  models[1] = worldmodel;

  const world = edicts[0];
  world.v.solid = SOLID_BSP;
  world.v.movetype = MOVETYPE_PUSH;
  world.v.modelindex = 1;

  const oldProgsSV = serverState.sv;
  const restore = SV_TestState({
    sv: {
      edicts: edicts,
      numEdicts: 3,
      maxEdicts: 3,
      models: models,
      worldmodel: worldmodel,
      time: 1,
    },
    globals: Object.assign(zeroedGlobals(), { time: 1 }),
    frametime: 0.1,
    user: { vCalcRoll: () => 0 },
  });
  try {
    serverState.sv = sv;
    svClearWorld(sv.world);

    const other = edicts[2];
    placeBox(other, [32, 0, -50], [-32, -32, -24], [32, 32, 40]);
    other.v.solid = SOLID_SLIDEBOX;
    other.v.movetype = MOVETYPE_STEP;
    if (below === true) {
      svLinkEdict(sv.world, other, false);
    }

    return fn(edicts[1]);
  } finally {
    restore();
    serverState.sv = oldProgsSV;
    svClearWorld(sv.world);
  }
}

function checkBottomAt(origin: Vec3Read, below: boolean, hull = ledgeHull()) {
  return withLedgeWorld(below, (monster) => {
    placeBox(monster, origin, MONSTER_MINS, MONSTER_MAXS);
    monster.v.solid = SOLID_SLIDEBOX;
    monster.v.movetype = MOVETYPE_STEP;
    svLinkEdict(sv.world, monster, false);
    return svCheckBottom(monster);
  }, hull);
}

Deno.test("SV_NewChaseDir compares whole units, so near-equal axes don't swap", () => {
  const oldRandom = Math.random;
  const oldChangeYaw = monsterMoveDeps.pfChangeyaw;
  const yaw = withLedgeWorld(false, (monster) => {
    Math.random = () => 0;
    monsterMoveDeps.pfChangeyaw = () => {};
    try {
      placeBox(monster, [200, 0, 200], MONSTER_MINS, MONSTER_MAXS);
      monster.v.solid = SOLID_SLIDEBOX;
      monster.v.movetype = MOVETYPE_STEP;
      monster.v.flags = FL_FLY;
      monster.v.ideal_yaw = 225; // so the direct route, 45, is the turnaround
      svLinkEdict(sv.world, monster, false);

      assertExists(sv.edicts);
      const enemy = sv.edicts[2];
      placeBox(enemy, [300.2, 100.8, 200], MONSTER_MINS, MONSTER_MAXS);
      svNewChaseDir(monster, enemy, 8);
      return monster.v.ideal_yaw;
    } finally {
      Math.random = oldRandom;
      monsterMoveDeps.pfChangeyaw = oldChangeYaw;
    }
  });
  // 100.8 against 100.2 truncates to 100 against 100: x is still tried first
  assert(yaw === 0, `tried ${yaw} first`);
});

Deno.test("SV_CheckBottom does not stand a monster at a ledge on the monster below it", () => {
  // feet on the floor (z = 0), well back from the edge
  assert(checkBottomAt([-64, 0, 24], false) === true, "on the floor");
  // x from -24 to 8: the two +x corners hang over the drop
  assert(
    checkBottomAt([-8, 0, 24], false) === false,
    "at the ledge with nothing below",
  );
  assert(
    checkBottomAt([-8, 0, 24], true) === false,
    "at the ledge with a monster below: the probe stood on the monster",
  );
});

Deno.test("SV_CheckBottom wants a floor under the middle, not only the corners", () => {
  assert(
    checkBottomAt([0, 0, 24], false, splitFloorHull()) === false,
    "over a drop between two floors",
  );
  assert(
    checkBottomAt([0, 0, 24], true, splitFloorHull()) === false,
    "nor is a monster in the drop a floor",
  );
});

// Ground speed after one frame of svClientThink with no input, for a player
// on the floor at x = -8 moving +x at 200: the probe 16 units ahead (x = 8)
// is past the edge.
function frictionSpeedAt(originX: number, below: boolean) {
  let speed = -1;
  withLedgeWorld(below, (player) => {
    placeBox(player, [originX, 0, 24], [-16, -16, -24], [16, 16, 32]);
    player.v.solid = SOLID_SLIDEBOX;
    player.v.movetype = MOVETYPE_WALK;
    player.v.health = 100;
    player.v.flags = FL_ONGROUND;
    player.v.velocity[0] = 200;
    svLinkEdict(sv.world, player, false);

    const client = makeClient({ edict: player });
    const restore = SV_TestState({ player: player });
    try {
      svClientThink(client);
    } finally {
      restore();
    }
    speed = player.v.velocity[0];
  });
  return speed;
}

Deno.test("SV_UserFriction applies edge friction with a monster below the edge", () => {
  const floor = frictionSpeedAt(-64, false);
  const edge = frictionSpeedAt(-8, false);
  const edgeAboveMonster = frictionSpeedAt(-8, true);

  assert(edge < floor, `no edge friction at the ledge: ${edge} vs ${floor}`);
  assert(
    edgeAboveMonster === edge,
    `the probe stood on the monster below: ${edgeAboveMonster} vs ${edge}`,
  );
});
