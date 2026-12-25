// The server's side of the one pmove (pmove_driver.ts): the physents a pmove
// step moves against, on the start map

import {
  assert,
  assertEqual,
  assertJson,
  assertNear,
} from "../support/assert.ts";
import type { Vec3Read } from "../../src/sim/mathlib.ts";

const { serverRealm } = await import("../support/server_realm.ts");
await serverRealm({ map: "start" });

const { Client, sv, svs } = await import("../../src/server/state.ts");
const { Model } = await import("../../src/sim/model/types.ts");
const { svLinkEdict } = await import("../../src/sim/world.ts");
const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
const { prEdictNum, prEdictToProg } = await import("../../src/vm/edict_mem.ts");
const { prGetString } = await import("../../src/vm/progs_strings.ts");
const { svBuildPhysents, svPmove } = await import(
  "../../src/server/pmove_driver.ts"
);
const { SOLID_BBOX, SOLID_BSP, SOLID_SLIDEBOX, SOLID_TRIGGER } = await import(
  "../../src/sim/limits.ts"
);
const { sv_maxvelocity } = await import("../../src/sim/phys_cvars.ts");
const { svTeleportReset, svTeleportTurn } = await import(
  "../../src/server/teleport.ts"
);
const { TURN_PORTAL } = await import("../../src/sim/teleport_turn.ts");

/** An edict with a box of half-size 16 at origin, linked */
function box(origin: Vec3Read, solid: number = SOLID_BBOX) {
  const ent = edAlloc();
  ent.v.solid = solid;
  ent.v.mins.set([-16, -16, -16]);
  ent.v.maxs.set([16, 16, 16]);
  ent.v.size.set([32, 32, 32]);
  ent.v.origin.set(origin);
  svLinkEdict(sv.world, ent, false);
  return ent;
}

/** The edict numbers of state's physents after the world */
function infos() {
  const out = [];
  for (let i = 1; i < svPmove.numphysent; i++) {
    out.push(svPmove.physents[i].info);
  }
  return out;
}

Deno.test("svBuildPhysents takes the world and the nearby solids the client would, brushes first", () => {
  const player = prEdictNum(1);
  player.v.solid = SOLID_SLIDEBOX;
  player.v.mins.set([-16, -16, -24]);
  player.v.maxs.set([16, 16, 32]);
  player.v.size.set([32, 32, 56]);
  player.v.health = 100;
  player.v.origin.set([0, 0, 0]);
  svLinkEdict(sv.world, player, false);

  const made = [];
  try {
    const near = box([100, 0, 0]);
    const far = box([1000, 0, 0]);
    const back = box([-1000, 0, 0]);
    const owned = box([0, 100, 0]);
    owned.v.owner = prEdictToProg(player);
    const trigger = box([0, -100, 0], SOLID_TRIGGER);
    const point = box([-100, 0, 0]);
    point.v.size.set([0, 0, 0]);
    const water = box([0, 0, 100]);
    water.v.skin = -3;
    // a brush model's entity, as a door or lift: its own inline model
    const brush = box([50, -50, 0], SOLID_BSP);
    const inline = sv.models.findIndex((m) => m?.name?.startsWith("*"));
    assert(inline > 0, "the start map has a brush model");
    brush.v.modelindex = inline;
    made.push(near, far, back, owned, trigger, point, water, brush);

    svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
    assertEqual(svPmove.physents[0].model, sv.worldmodel, "the world");
    const got = infos();
    assert(got.includes(near.index), "the near box");
    assert(got.includes(water.index), "the water box");
    assertEqual(got[0], brush.index, "the brush first");
    assertEqual(svPmove.physents[1].model, sv.models[inline], "its model");
    for (
      const [ent, why] of [
        [far, "far"],
        [back, "far behind"],
        [owned, "the player's own"],
        [trigger, "a trigger"],
        [point, "a point"],
        [player, "the player"],
      ] as const
    ) {
      assert(!got.includes(ent.index), `took ${why}`);
    }
    const waterPe = svPmove.physents[1 + got.indexOf(water.index)];
    assertEqual(waterPe.contents, -3, "a negative skin is the contents");
    assertEqual(waterPe.model, null, "a box");
    // every brush before every box
    let boxes = false;
    for (let i = 1; i < svPmove.numphysent; i++) {
      const isBox = svPmove.physents[i].model === null;
      assert(!(boxes && !isBox), `brush after a box at ${i}`);
      boxes ||= isBox;
    }

    // a brush model with no player hull is left out, as the client does
    const hulless = sv.models.length;
    // a new Model's hulls start at clipnode 0, which is none
    sv.models[hulless] = Object.assign(new Model(), { name: "*fake" });
    try {
      brush.v.modelindex = hulless;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(!infos().includes(brush.index), "a brush with no player hull");
    } finally {
      sv.models.length = hulless;
      brush.v.modelindex = inline;
    }

    // a dead player is left out, as the client leaves out PF_DEAD: this
    // realm has one client slot, so the box stands in for a second
    const maxclients = svs.maxclients;
    try {
      svs.maxclients = near.index;
      near.v.health = 100;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(infos().includes(near.index), "a live player");
      near.v.health = 0;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(!infos().includes(near.index), "a dead player");
      svs.maxclients = 0;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(infos().includes(near.index), "not a player: health is not read");
    } finally {
      svs.maxclients = maxclients;
    }

    // a faster sv_maxvelocity grows the box
    const old = sv_maxvelocity.value;
    try {
      sv_maxvelocity.value = 20000;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(infos().includes(far.index), "2000 units in a step");
    } finally {
      sv_maxvelocity.value = old;
    }
  } finally {
    for (const ent of made) edFree(ent);
    player.v.solid = 0;
    svLinkEdict(sv.world, player, false);
  }
});

const svDriver = await import("../../src/server/pmove_driver.ts");
const {
  svPmoveEligible,
  svPmoveFill,
  svMovevars,
  svPmoveLevel,
  svPmoveSnapshot,
  svPmovePopTouches,
  svPmovePushTouches,
  svPmoveTouchCount,
  svPmoveTouched,
  svPmoveUndoJumps,
  svPmoveWriteBack,
} = await import("../../src/server/pmove_driver.ts");
const { edFindFieldOffset, prExtfields } = await import(
  "../../src/vm/edict.ts"
);
const { prExtfuncs } = await import("../../src/vm/progs_init.ts");
const { qcvm } = await import("../../src/vm/progs.ts");
const {
  FL_JUMPRELEASED,
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} = await import("../../src/sim/edict_constants.ts");
const { BUTTON_JUMP } = await import("../../src/sim/pmove/pmove_state.ts");

/** info_player_start's origin, 1 up, where a player box fits */
function spawnSpot() {
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = prEdictNum(i);
    if (!e.free && prGetString(e.v.classname) === "info_player_start") {
      return [e.v.origin[0], e.v.origin[1], e.v.origin[2] + 1];
    }
  }
  throw new Error("no info_player_start");
}

/** Edict 1 as a standing WALK player */
function walker() {
  const ent = prEdictNum(1);
  ent.v.movetype = MOVETYPE_WALK;
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  return ent;
}

Deno.test("svPmoveEligible takes a WALK player of any box", () => {
  const ent = walker();
  assert(svPmoveEligible(ent), "a WALK player");

  ent.v.movetype = MOVETYPE_NOCLIP;
  assert(!svPmoveEligible(ent), "noclip");
  ent.v.movetype = MOVETYPE_WALK;

  ent.v.maxs[2] = 0;
  assert(svPmoveEligible(ent), "a crouched box: pmove traces it");
  ent.v.maxs[2] = 32;
  ent.v.mins[0] = -15;
  assert(svPmoveEligible(ent), "a narrower box");
  ent.v.mins[0] = -16;

  for (const name of ["SV_PlayerPhysics", "SV_RunClientCommand"] as const) {
    const was = prExtfuncs[name];
    try {
      prExtfuncs[name] = 1;
      assert(!svPmoveEligible(ent), `a progs with ${name}`);
    } finally {
      prExtfuncs[name] = was;
    }
  }

  // .customphysics and .pausetime stand in on fields this progs has
  const custom = qcvm.extfields.customphysics;
  const pause = prExtfuncs.pausetime;
  try {
    qcvm.extfields.customphysics = edFindFieldOffset("think");
    ent.v.think = 0;
    assert(svPmoveEligible(ent), "no .customphysics function");
    ent.v.think = 1;
    assert(!svPmoveEligible(ent), "a .customphysics function");
    ent.v.think = 0;

    prExtfuncs.pausetime = edFindFieldOffset("teleport_time");
    ent.v.teleport_time = sv.time + 1;
    assert(!svPmoveEligible(ent), "paused");
    ent.v.teleport_time = sv.time - 1;
    assert(svPmoveEligible(ent), "the pause ran out");
  } finally {
    qcvm.extfields.customphysics = custom;
    prExtfuncs.pausetime = pause;
    ent.v.teleport_time = 0;
  }
  assert(svPmoveEligible(ent), "a WALK player again");
});

Deno.test("svPmoveUndoJumps takes back id1's jumps and keeps a mod's", () => {
  const ent = walker();
  const f32 = Math.fround;
  const level = svPmoveLevel.waterdrag;
  /** A standing player whose PreThink then sets velocity_z to z */
  const jump = (
    z: number,
    released = false,
    flags = FL_ONGROUND | FL_JUMPRELEASED,
  ) => {
    ent.v.flags = flags;
    ent.v.velocity.set([0, 0, -10]);
    ent.v.waterlevel = 0;
    ent.v.teleport_time = 0;
    svPmoveSnapshot(ent);
    ent.v.velocity[2] = z;
    if (!released) ent.v.flags &= ~FL_JUMPRELEASED;
    return svPmoveUndoJumps(ent, 0, 0.1);
  };
  try {
    svPmoveLevel.waterdrag = false;
    assertEqual(jump(f32(-10 + 270)), 0, "PlayerJump: no hold");
    assertEqual(ent.v.velocity[2], -10, "PlayerJump's 270 undone");

    assertEqual(jump(300), BUTTON_JUMP, "a mod's jump holds the button");
    assertEqual(ent.v.velocity[2], 300, "a mod's fast jump stays");

    assertEqual(jump(100), 0, "a slow mod jump");
    assertEqual(ent.v.velocity[2], 100 - 270, "playerMove's 270 makes it up");

    assertEqual(jump(f32(-10 + 270), true), 0, "still released: no jump");
    assertEqual(ent.v.velocity[2], f32(-10 + 270), "left as PreThink set it");

    assertEqual(jump(f32(-10 + 270), false, FL_JUMPRELEASED), 0, "in the air");
    assertEqual(ent.v.velocity[2], f32(-10 + 270), "not jumpable: left");

    // CheckWaterJump: 225 and a new teleport_time, both put back
    ent.v.flags = 0;
    ent.v.velocity.set([0, 0, 40]);
    ent.v.teleport_time = 5;
    svPmoveSnapshot(ent);
    ent.v.velocity[2] = 225;
    ent.v.teleport_time = 7;
    ent.v.flags |= FL_WATERJUMP;
    svPmoveUndoJumps(ent, 0, 0.1);
    assertEqual(ent.v.velocity[2], 40, "the water jump's 225 undone");
    assertEqual(ent.v.teleport_time, 5, "teleport_time put back");
    assertEqual(ent.v.flags & FL_WATERJUMP, 0, "FL_WATERJUMP put back");

    // id1's WaterMove dragged velocity_z before the jump
    svPmoveLevel.waterdrag = true;
    ent.v.flags = FL_ONGROUND | FL_JUMPRELEASED;
    ent.v.velocity.set([0, 0, -10]);
    ent.v.waterlevel = 1;
    svPmoveSnapshot(ent);
    const dragged = f32(-10 - f32(f32(f32(f32(0.8) * 1) * f32(0.1)) * -10));
    ent.v.velocity[2] = f32(dragged + 270);
    ent.v.flags &= ~FL_JUMPRELEASED;
    svPmoveUndoJumps(ent, 0, 0.1);
    assertEqual(ent.v.velocity[2], dragged, "the drag kept, the jump undone");

    // a progs that drags x and y but jumps from the undragged velocity_z
    ent.v.flags = FL_ONGROUND | FL_JUMPRELEASED;
    ent.v.velocity.set([0, 0, -10]);
    svPmoveSnapshot(ent);
    ent.v.velocity[2] = f32(-10 + 270);
    ent.v.flags &= ~FL_JUMPRELEASED;
    assertEqual(svPmoveUndoJumps(ent, 0, 0.1), 0, "an undragged jump: no hold");
    assertEqual(ent.v.velocity[2], -10, "the undragged jump undone");
  } finally {
    svPmoveLevel.waterdrag = level;
    ent.v.flags = 0;
    ent.v.waterlevel = 0;
    ent.v.teleport_time = 0;
  }
});

Deno.test("svPmoveWriteBack keeps .oldorigin where the box is clear", () => {
  const ent = walker();
  const start = [...ent.v.origin];
  const client = svs.clients[0];
  try {
    svBuildPhysents(svPmove, ent, 0.1, sv_maxvelocity.value);
    // an open spot: the world's own origin is inside the start map's void
    const spot = spawnSpot();
    svPmove.origin.set(spot);
    svPmove.oldbuttons = BUTTON_JUMP | 1;
    svPmove.waterjumptime = 0.5;
    ent.v.oldorigin.set([1, 2, 3]);
    svPmoveWriteBack(client, ent);
    assertEqual(
      client.pmove.jumpHeld,
      BUTTON_JUMP,
      "only the jump bit is held",
    );
    assertEqual(client.pmove.waterJumpTime, 0.5, "the water jump left");
    assert((ent.v.flags & FL_WATERJUMP) !== 0, "FL_WATERJUMP while it runs");
    assertJson([...ent.v.oldorigin], spot, "a clear box: .oldorigin moves");

    svPmove.origin.set([1e5, 1e5, 1e5]); // outside the world: solid
    svPmove.waterjumptime = 0;
    ent.v.oldorigin.set([1, 2, 3]);
    svPmoveWriteBack(client, ent);
    assertJson([...ent.v.oldorigin], [1, 2, 3], "stuck: .oldorigin kept");
    assertEqual(ent.v.flags & FL_WATERJUMP, 0, "the water jump is over");
  } finally {
    ent.v.origin.set(start);
    ent.v.flags = 0;
    client.pmove.jumpHeld = 0;
    client.pmove.waterJumpTime = 0;
  }
});

Deno.test("svPmovePushTouches keeps each touched edict once, in order, a frame per move", () => {
  const s = svPmove;
  s.numphysent = 3;
  s.physents[0].info = 0;
  s.physents[1].info = 7;
  s.physents[2].info = 9;
  s.numtouch = 5;
  [2, 0, 2, 1, 0].forEach((v, i) => s.touchindex[i] = v);
  const outer = svPmovePushTouches();
  try {
    assertEqual(svPmoveTouchCount(outer), 3, "three edicts");
    // a touch's move pushes its own frame over the outer one
    s.numtouch = 1;
    s.touchindex[0] = 1;
    const inner = svPmovePushTouches();
    assertEqual(svPmoveTouchCount(inner), 1, "the inner move's one touch");
    assertEqual(svPmoveTouched(inner, 0), 7, "the inner move's touch");
    svPmovePopTouches(inner);
    assertJson(
      [0, 1, 2].map((i) => svPmoveTouched(outer, i)),
      [9, 0, 7],
      "the outer move's touches, in first touch order",
    );
  } finally {
    svPmovePopTouches(outer);
  }
  s.numtouch = 0;
  const none = svPmovePushTouches();
  assertEqual(svPmoveTouchCount(none), 0, "no touches");
  svPmovePopTouches(none);
  assertEqual(svPmovePushTouches(), none, "popped back to the bottom");
  svPmovePopTouches(none);
});

Deno.test("svPmoveDetectDrag notes id1's water drag once it is exact", () => {
  const { svPmoveDetectDrag, svPmoveNewLevel } = svDriver;
  const ent = walker();
  const f32 = Math.fround;
  const scale = f32(f32(f32(0.8) * 2) * f32(0.05));
  /** PreThink in water at level 2 that leaves velocity x and y */
  const drag = (vx: number, vy: number, x: number, y: number, flags = 0) => {
    svPmoveNewLevel();
    ent.v.flags = flags;
    ent.v.waterlevel = 2;
    ent.v.velocity.set([vx, vy, 0]);
    svPmoveSnapshot(ent);
    ent.v.velocity.set([x, y, 123]);
    svPmoveDetectDrag(ent, 0.05);
    return svPmoveLevel.waterdrag;
  };
  const dx = f32(100 - f32(scale * 100));
  const dy = f32(-50 - f32(scale * -50));
  try {
    assert(drag(100, -50, dx, dy), "id1's drag, velocity_z aside");
    assert(!drag(100, -50, dx, -50), "y not dragged");
    assert(!drag(100, -50, 100, dy), "x not dragged");
    assert(!drag(0, 0, 0, 0), "standing still proves nothing");
    assert(!drag(100, -50, dx, dy, FL_WATERJUMP), "no drag in a water jump");
    ent.v.waterlevel = 0;
    svPmoveNewLevel();
    svPmoveSnapshot(ent);
    svPmoveDetectDrag(ent, 0.05);
    assert(!svPmoveLevel.waterdrag, "out of water");
    drag(100, -50, dx, dy);
    ent.v.velocity.set([100, -50, 0]);
    svPmoveSnapshot(ent);
    svPmoveDetectDrag(ent, 0.05); // undragged, on the same level
    assert(svPmoveLevel.waterdrag, "once seen, kept for the level");
  } finally {
    svPmoveNewLevel();
    ent.v.flags = 0;
    ent.v.waterlevel = 0;
  }
});

Deno.test("svPmoveFill moves by the command and the player's own gravity", () => {
  const ent = walker();
  const client = svs.clients[0];
  const field = prExtfields.gravity;
  try {
    ent.v.health = 100;
    ent.v.teleport_time = sv.time + 0.25;
    client.cmd.forwardmove = 200;
    client.pmove.waterJumpTime = 0.3;
    svPmoveFill(client, ent, 30, BUTTON_JUMP, 0);
    assertEqual(svPmove.cmd.msec, 30, "the step's msec");
    assertEqual(svPmove.cmd.forwardmove, 200, "the command's move");
    assertEqual(svPmove.cmd.buttons, BUTTON_JUMP, "the command's buttons");
    assertEqual(svPmove.waterjumptime, 0.3, "the client's water jump");
    assertNear(svPmove.teleporttime, 0.25, 1e-6, "the lock left");
    assertEqual(svMovevars.entgravity, 1, "no .gravity field: 1");

    // .gravity stands in on a field this progs has
    prExtfields.gravity = edFindFieldOffset("teleport_time");
    ent.v.teleport_time = 0.5;
    svPmoveFill(client, ent, 30, 0, 0);
    assertEqual(svMovevars.entgravity, 0.5, ".gravity");
    assertEqual(svPmove.teleporttime, 0, "an old lock is none");
    ent.v.teleport_time = 0;
    svPmoveFill(client, ent, 30, 0, 0);
    assertEqual(svMovevars.entgravity, 1, ".gravity 0 is 1");
  } finally {
    prExtfields.gravity = field;
    ent.v.teleport_time = 0;
    client.cmd.forwardmove = 0;
    client.pmove.waterJumpTime = 0;
  }
});

const { SOLID_PORTAL } = await import("../../src/sim/limits.ts");
const { playerMove, pmTestPlayerPosition } = await import(
  "../../src/sim/pmove/pmove.ts"
);
const { svMoveInto } = await import("../../src/sim/world.ts");
const { Trace } = await import("../../src/sim/trace.ts");
const { svInput, svRunStandardPlayerPhysics } = await import(
  "../../src/server/qc_overrides.ts"
);
const { prGlobalStruct } = await import("../../src/vm/progs.ts");
const { prGlobalVector } = await import("../../src/vm/progs.ts");
const { OFS_PARM0, OFS_PARM1, OFS_RETURN } = await import(
  "../../src/vm/opcodes.ts"
);

/** A SOLID_PORTAL edict, its hole size square, its box thin along x */
function portalEdict(origin: Vec3Read, angles: Vec3Read, size = 128) {
  const ent = edAlloc();
  const half = size / 2;
  ent.v.solid = SOLID_PORTAL;
  ent.v.mins.set([0, -half, -half]);
  ent.v.maxs.set([8, half, half]);
  ent.v.size.set([8, size, size]);
  ent.v.impulse = size;
  ent.v.origin.set(origin);
  ent.v.angles.set(angles);
  svLinkEdict(sv.world, ent, false);
  return ent;
}

Deno.test("svBuildPhysents adds every portal last, however far, but the player's own", () => {
  const player = walker();
  player.v.solid = SOLID_SLIDEBOX;
  player.v.size.set([32, 32, 56]);
  player.v.health = 100;
  player.v.origin.set([0, 0, 0]);
  svLinkEdict(sv.world, player, false);
  const made = [];
  try {
    const near = box([100, 0, 0]);
    const far = portalEdict([5000, 0, 0], [0, 90, 0]);
    const other = portalEdict([-3000, 0, 0], [-90, 0, 0], 96);
    const owned = portalEdict([0, 200, 0], [0, 0, 0]);
    owned.v.owner = prEdictToProg(player);
    const point = portalEdict([0, -200, 0], [0, 0, 0]);
    point.v.size.set([0, 0, 0]);
    made.push(near, far, other, owned, point);

    svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
    const got = infos();
    assertJson(got.slice(-2), [far.index, other.index], "the portals, last");
    assert(got.includes(near.index), "the box");
    const pe = svPmove.physents[svPmove.numphysent - 1];
    assert(pe.isportal, "a portal");
    assertEqual(pe.size, 96, "its hole's size, .impulse");
    assertJson([...pe.angles], [-90, 0, 0], "its angles");
    assertEqual(pe.model, null, "a box");
    for (let i = 0; i < svPmove.numphysent - 2; i++) {
      assert(!svPmove.physents[i].isportal, `${i} is no portal`);
    }

    // with no transform to take a player through, none
    const transform = svPmove.portalTransform;
    try {
      svPmove.portalTransform = null;
      svBuildPhysents(svPmove, player, 0.1, sv_maxvelocity.value);
      assert(!infos().includes(far.index), "no transform: no portals");
    } finally {
      svPmove.portalTransform = transform;
    }
  } finally {
    for (const ent of made) edFree(ent);
    player.v.solid = 0;
    svLinkEdict(sv.world, player, false);
  }
});

Deno.test("a player walks through a portal by its camera_transform, turned with it", () => {
  const ent = walker();
  const client = svs.clients[0];
  const start = [...ent.v.origin];
  const field = prExtfields.camera_transform;
  // a function bound to a builtin stands in for the portal's QuakeC
  const fnum = qcvm.prFunctions.findIndex((f, i) =>
    i > 0 && f.firstStatement < 0
  );
  const builtin = -qcvm.prFunctions[fnum].firstStatement;
  const saved = qcvm.prBuiltins[builtin];
  const spot = spawnSpot();
  // facing the player, 24 ahead of their origin
  const portal = portalEdict([spot[0] + 24, spot[1], spot[2]], [0, 180, 0]);
  const g = prGlobalStruct();
  const calls: {
    self: number;
    org: number[];
    angles: number[];
    forward: number[];
    right: number[];
    up: number[];
  }[] = [];
  try {
    prExtfields.camera_transform = edFindFieldOffset("think");
    portal.v.think = fnum;
    qcvm.prBuiltins[builtin] = () => {
      const pmOrigin = [...svPmove.origin];
      calls.push({
        self: g.self,
        org: [...prGlobalVector(OFS_PARM0)],
        angles: [...prGlobalVector(OFS_PARM1)],
        forward: [...g.v_forward],
        right: [...g.v_right],
        up: [...g.v_up],
      });
      // runstandardplayerphysics in it moves no one
      svRunStandardPlayerPhysics(ent);
      assertJson([...svPmove.origin], pmOrigin, "#347 inside left pmove");
      g.self = 0;
      // out 64 back, turned a quarter to the left
      const o = prGlobalVector(OFS_PARM0);
      prGlobalVector(OFS_RETURN).set([o[0] - 64, o[1], o[2]]);
      const turn = (v: Vec3Read) => [-v[1], v[0], v[2]];
      g.v_forward = turn(g.v_forward);
      g.v_right = turn(g.v_right);
      g.v_up = turn(g.v_up);
    };

    ent.v.health = 100;
    svInput.msec = 100; // a step's command, which #347 would run
    ent.v.origin.set(spot);
    ent.v.velocity.set([320, 0, 0]);
    ent.v.v_angle.set([0, 0, 0]);
    client.cmd.forwardmove = 320;
    g.self = prEdictToProg(ent);
    svTeleportReset(client);
    client.move.sequence = 40;
    svPmoveFill(client, ent, 100, 0, 0);
    svBuildPhysents(svPmove, ent, 0.1, sv_maxvelocity.value);
    playerMove(svPmove, svMovevars);
    assertEqual(g.self, prEdictToProg(ent), "self restored");
    svPmoveWriteBack(client, ent);

    assertEqual(calls.length, 2, "the move, then the view");
    const [move, view] = calls;
    assertEqual(move.self, prEdictToProg(portal), "self is the portal");
    assertNear(move.org[0], spot[0] + 24, 0.1, "parm0: where they hit it");
    assertJson(move.angles, [0, 0, 0], "parm1: the view");
    assert(move.forward[0] > 0, `v_forward: the velocity ${move.forward}`);
    assert(move.right[0] > 0, `v_right: the rest ${move.right}`);
    assertJson(move.up, [0, 0, -1], "v_up: gravity's direction");
    assertJson(view.forward.map(Math.round), [1, 0, 0], "the view's forward");
    assertJson(view.up.map(Math.round), [0, 0, 1], "the view's up");

    assert(svPmove.crossedPortal, "crossed");
    assertNear(svPmove.velocity[0], 0, 1e-3, "no speed along x");
    assert(svPmove.velocity[1] > 0, `turned left: ${svPmove.velocity}`);
    assert(svPmove.origin[0] < spot[0] - 30, `out back: ${svPmove.origin}`);
    assertNear(ent.v.v_angle[1], 90, 1e-3, "v_angle turned");
    // numbered for the client, the moves after it turned by it
    assertEqual(client.teleport.count, 1, "a turn");
    assertEqual(client.teleport.kind[1], TURN_PORTAL, "a crossing's");
    assertEqual(client.teleport.portalTurnMove, 40, "of this move");
    assert(client.teleport.portalStepTurned, "the next step's angles");
    const later = new Float32Array([0, 10, 0]);
    svTeleportTurn(client, 0, 0, later);
    assertNear(later[1], 100, 1e-3, "a late move turned with it");

    // not over a turn QuakeC has set this frame
    ent.v.v_angle.set([0, 45, 0]);
    ent.v.fixangle = 1;
    svPmoveWriteBack(client, ent);
    assertJson([...ent.v.v_angle], [0, 45, 0], ".fixangle: v_angle kept");
    assertEqual(client.teleport.count, 1, ".fixangle: no crossing's turn");
  } finally {
    qcvm.prBuiltins[builtin] = saved;
    svTeleportReset(client);
    svInput.msec = 0;
    prExtfields.camera_transform = field;
    edFree(portal);
    ent.v.origin.set(start);
    ent.v.velocity.set([0, 0, 0]);
    ent.v.v_angle.set([0, 0, 0]);
    ent.v.fixangle = 0;
    ent.v.flags = 0;
    client.cmd.forwardmove = 0;
  }
});

Deno.test("svPmoveWriteBack keeps .oldorigin out of a portal's hole", () => {
  const ent = walker();
  const client = svs.clients[0];
  const start = [...ent.v.origin];
  const spot = spawnSpot();
  const down = [spot[0], spot[1], spot[2] - 256];
  const floor = svMoveInto(
    sv.world,
    spot,
    ent.v.mins,
    ent.v.maxs,
    down,
    0,
    ent,
    new Trace(),
  );
  assert(floor.fraction < 1, "a floor under the spawn");
  // a portal in the floor, facing up, its box's top on the floor
  const portal = portalEdict(
    [spot[0], spot[1], floor.endpos[2] - 24],
    [-90, 0, 0],
  );
  portal.v.mins.set([-64, -64, -8]);
  portal.v.maxs.set([64, 64, 0]);
  svLinkEdict(sv.world, portal, false);
  try {
    svBuildPhysents(svPmove, ent, 0.1, sv_maxvelocity.value);
    // half into the floor, through the hole
    svPmove.origin.set([spot[0], spot[1], floor.endpos[2] - 16]);
    assert(pmTestPlayerPosition(svPmove, svPmove.origin), "fits the hole");
    ent.v.oldorigin.set([1, 2, 3]);
    svPmoveWriteBack(client, ent);
    assertJson([...ent.v.oldorigin], [1, 2, 3], "in the hole: kept");
  } finally {
    edFree(portal);
    ent.v.origin.set(start);
    ent.v.flags = 0;
  }
});

Deno.test("svPmoveFill puts the edict's own box in the move, and svPmoveNoPredict lets the client predict it", () => {
  const ent = walker();
  const client = new Client();
  client.move.runs = true;
  try {
    ent.v.mins.set([-16, -16, -24]);
    ent.v.maxs.set([16, 16, 12]);
    svPmoveFill(new Client(), ent, 20, 0, 0);
    assert(
      Array.from(svDriver.svPmove.maxs).join() === "16,16,12",
      "maxs: " + svDriver.svPmove.maxs,
    );
    assert(
      !svDriver.svPmoveNoPredict(client, ent),
      "a crouching box is predicted",
    );
    ent.v.mins.set([-32, -32, -24]);
    ent.v.maxs.set([32, 32, 32]);
    svPmoveFill(new Client(), ent, 20, 0, 0);
    assert(svDriver.svPmove.mins[0] === -32, "mins");
    assert(
      !svDriver.svPmoveNoPredict(client, ent),
      "a 64 wide box is predicted",
    );
    // the same player, moved by SV_Physics with the frame
    client.move.runs = false;
    assert(svDriver.svPmoveNoPredict(client, ent), "its moves don't run");
  } finally {
    ent.v.mins.set([-16, -16, -24]);
    ent.v.maxs.set([16, 16, 32]);
  }
});
