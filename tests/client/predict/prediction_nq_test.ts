// Client prediction against the NetQuake server's player physics.
//
// The differential tests run the server's own svClientThink / svWalkMove
// (player.ts, physics.ts) and the client's clPredictUsercmd in
// NetQuake-physics mode over the same synthetic map, frame by frame, and
// require the same origin and velocity.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
} from "../../../src/sim/model/bspfile.ts";
import { msgBeginReading, msgReadAngle16 } from "../../../src/net/msg_read.ts";
import { msgWriteAngle16 } from "../../../src/net/msg_write.ts";
import { szClear } from "../../../src/net/sizebuf.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
} from "../../../src/sim/mathlib.ts";
import { Edict } from "../../../src/vm/progs.ts";
import { svRecursiveHullCheck } from "../../../src/sim/world.ts";
import { Trace } from "../../../src/sim/trace.ts";
import {
  NQFIX_CREASE_VELOCITY,
  NQFIX_ENTITY_GROUND,
  NQFIX_MAXVELOCITY_LENGTH,
  sv_gameplayfix_maxvelocitylength,
} from "../../../src/sim/phys_cvars.ts";
import {
  pm_bunnyspeedcap,
  sv_edgefriction,
  sv_gameplayfix_creasevelocity,
  sv_gameplayfix_entityground,
  svAddGravity,
  svCheckStuck,
  svCheckWater,
  svWalkMove,
} from "../../../src/server/physics.ts";
import { svCheckVelocity } from "../../../src/sim/check_velocity.ts";
import { svClientThink } from "../../../src/server/player.ts";
import { SOLID_BSP, SOLID_SLIDEBOX } from "../../../src/sim/limits.ts";
import { sv, svUser } from "../../../src/server/state.ts";
import {
  FL_JUMPRELEASED,
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_WALK,
} from "../../../src/sim/edict_constants.ts";
import { SV_TestState } from "../../support/sv_test_state.ts";
import { pmInitBoxHull } from "../../../src/sim/pmove/pmove.ts";
import {
  cl_nqpmove,
  clPredictUsercmd,
  clQuantizeAngle,
  movevars,
  PlayerState,
  pmove,
} from "../../../src/client/predict/prediction.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { msgState } from "../../../src/net/msg_state.ts";

// svCheckVelocity names a NaN entity through worldDeps (src/wire/world.ts)
await import("../../support/server_calls.ts");

// Synthetic map, in world units:
//   - floor top at z = 0 for x < 64, lower floor at z = -200 beyond (a ledge)
//   - wall face at y = 100 (solid for y >= 100)
// Hull 1 is the same brushes expanded by the player box (-16 -16 -24, 16 16 32).
function axisPlane(type, dist) {
  const normal = new Float32Array(3);
  normal[type] = 1;
  return { type: type, dist: dist, normal: normal, signbits: 0 };
}

function makeHull(wallY, ledgeX, floorZ, lowFloorZ) {
  // node 0: y >= wallY solid, else node 1
  // node 1: x >= ledgeX -> node 3 (low floor), else node 2 (high floor)
  // node 2: z >= floorZ empty, else solid
  // node 3: z >= lowFloorZ empty, else solid
  return {
    firstclipnode: 0,
    lastclipnode: 3,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_SOLID, 1]) },
      { planenum: 1, children: new Int16Array([3, 2]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
      {
        planenum: 3,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [
      axisPlane(1, wallY),
      axisPlane(0, ledgeX),
      axisPlane(2, floorZ),
      axisPlane(2, lowFloorZ),
    ],
    clipMins: new Float32Array(3),
    clipMaxs: new Float32Array(3),
  };
}

const dryWorld = {
  name: "test",
  hulls: [
    makeHull(100, 64, 0, -200),
    makeHull(100 - 16, 64 + 16, 0 + 24, -200 + 24),
  ],
};

// A pool: water below z = 0 down to a floor at z = -500. Water only
// exists in hull 0; the clip hulls only know solid and empty.
const CONTENTS_WATER = -3;
const poolWorld = {
  name: "pool",
  hulls: [{
    firstclipnode: 0,
    lastclipnode: 1,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_EMPTY, 1]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_WATER, CONTENTS_SOLID]),
      },
    ],
    planes: [axisPlane(2, 0), axisPlane(2, -500)],
  }, {
    firstclipnode: 0,
    lastclipnode: 0,
    clipnodes: [{
      planenum: 0,
      children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
    }],
    planes: [axisPlane(2, -500 + 24)],
  }],
};

// A 16-unit step up at x = 0 (floor z = 0 before it, z = 16 after)
function stepHull(stepX, lowZ, highZ) {
  return {
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([2, 1]) },
      {
        planenum: 1,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axisPlane(0, stepX), axisPlane(2, lowZ), axisPlane(2, highZ)],
  };
}
const stepWorld = {
  name: "step",
  hulls: [stepHull(0, 0, 16), stepHull(-16, 24, 40)],
};

// A pool with a wall to climb out over: water below z = 0 (floor z = -500),
// a wall for x >= 0 up to z = 10, and a ceiling at z = 30 that holds a
// water-jumping player in the water (waterlevel 1) for the whole jump.
const ledgePoolWorld = {
  name: "ledge pool",
  hulls: [{
    firstclipnode: 0,
    lastclipnode: 4,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_SOLID, 1]) },
      { planenum: 1, children: new Int16Array([2, 3]) },
      { planenum: 2, children: new Int16Array([3, CONTENTS_SOLID]) },
      { planenum: 3, children: new Int16Array([CONTENTS_EMPTY, 4]) },
      {
        planenum: 4,
        children: new Int16Array([CONTENTS_WATER, CONTENTS_SOLID]),
      },
    ],
    planes: [
      axisPlane(2, 30),
      axisPlane(0, 0),
      axisPlane(2, 10),
      axisPlane(2, 0),
      axisPlane(2, -500),
    ],
  }, {
    // the ceiling, less the player's 32, covers the wall's top
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_SOLID, 1]) },
      { planenum: 1, children: new Int16Array([CONTENTS_SOLID, 2]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axisPlane(2, 30 - 32), axisPlane(0, -16), axisPlane(2, -476)],
  }],
};

let worldmodel = dryWorld;

// Server side: the real sv_user / sv_phys code with svMove over the hulls
const worldEdict = new Edict(0, 106);
worldEdict.v.solid = SOLID_BSP;

function testSV_Move(_world, start, mins, maxs, end) {
  const point = mins[0] === 0 && mins[1] === 0 && mins[2] === 0 &&
    maxs[0] === 0 && maxs[1] === 0 && maxs[2] === 0;
  const hull = worldmodel.hulls[point ? 0 : 1];

  const trace = new Trace();
  trace.fraction = 1;
  trace.allsolid = true;
  trace.endpos.set(end);
  svRecursiveHullCheck(hull, hull.firstclipnode, 0, 1, start, end, trace);
  if (trace.fraction !== 1 || trace.startsolid) {
    trace.ent = worldEdict;
  }
  return trace;
}

function testSV_PointContents(_world, p) {
  let num = 0;
  while (num >= 0) {
    const hull = worldmodel.hulls[0];
    const node = hull.clipnodes[num];
    const plane = hull.planes[node.planenum];
    const d = p[plane.type] - plane.dist;
    num = d < 0 ? node.children[1] : node.children[0];
  }
  return num;
}

function testSV_TestEntityPosition(world, ent) {
  const trace = testSV_Move(
    world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ent.v.origin,
  );
  return trace.startsolid ? worldEdict : null;
}

// WinQuake V_CalcRoll with the default cl_rollangle 2 / cl_rollspeed 200
const _roll_f = new Float32Array(3);
const _roll_r = new Float32Array(3);
const _roll_u = new Float32Array(3);
function testV_CalcRoll(angles, velocity) {
  angleVectors(angles, _roll_f, _roll_r, _roll_u);
  let side = dotProduct(velocity, _roll_r);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);
  side = side < 200 ? side * 2 / 200 : 2;
  return side * sign;
}

const hostClient = { cmd: { forwardmove: 0, sidemove: 0, upmove: 0 } };

// The server state and the hand-built hulls every test in this file runs
// over, set once for the whole file.
SV_TestState({
  sv: { time: 0, edicts: [worldEdict], numEdicts: 1 },
  globals: { self: 0, other: 0, time: 0 },
  phys: {
    svMove: testSV_Move,
    svPointContents: testSV_PointContents,
    svTestEntityPosition: testSV_TestEntityPosition,
    svLinkEdict: () => {},
  },
  user: { vCalcRoll: testV_CalcRoll },
  client: hostClient,
});

// Read an angle back the way svReadClientMove does
const _anglebuf = {
  maxsize: 4,
  cursize: 0,
  data: new Uint8Array(4),
  allowoverflow: false,
  overflowed: false,
};
function netAngle(f) {
  const old = msgState.netMessage;
  msgState.netMessage = _anglebuf;
  try {
    szClear(_anglebuf);
    msgWriteAngle16(_anglebuf, f);
    msgBeginReading();
    return msgReadAngle16();
  } finally {
    msgState.netMessage = old;
  }
}

function makePlayer(origin, velocity, viewangles, onground) {
  const ent = new Edict(1, 106);
  ent.v.origin.set(origin);
  ent.v.velocity.set(velocity);
  ent.v.mins.set([-16, -16, -24]);
  ent.v.maxs.set([16, 16, 32]);
  ent.v.view_ofs.set([0, 0, 22]);
  ent.v.solid = SOLID_SLIDEBOX;
  ent.v.movetype = MOVETYPE_WALK;
  ent.v.health = 100;
  ent.v.flags = FL_JUMPRELEASED | (onground ? FL_ONGROUND : 0);
  ent.v.angles[0] = -netAngle(viewangles[0]) / 3;
  ent.v.angles[1] = netAngle(viewangles[1]);
  ent.v.oldorigin.set(origin); // as its last svCheckStuck left it
  return ent;
}

// id1's QuakeC as its progs.dat runs it: every operation rounds to float32
// (the QC VM's globals and fields), and time and frametime are float32.
const f32 = Math.fround;
const _qc_forward = new Float32Array(3);
const _qc_right = new Float32Array(3);
const _qc_up = new Float32Array(3);
const _qc_start = new Float32Array(3);
const _qc_end = new Float32Array(3);

// client.qc WaterMove, from where it damps the velocity
function qcWaterMove(ent, dt) {
  if (ent.v.waterlevel === 0 || (ent.v.flags & FL_WATERJUMP) !== 0) {
    return;
  }
  // self.velocity = self.velocity - 0.8*self.waterlevel*frametime*self.velocity
  const f = f32(f32(f32(0.8) * ent.v.waterlevel) * f32(dt));
  for (let i = 0; i < 3; i++) {
    ent.v.velocity[i] = ent.v.velocity[i] - f32(f * ent.v.velocity[i]);
  }
}

// client.qc checkWaterJump. Its normalize ( v_forward ) discards the result.
function qcCheckWaterJump(ent) {
  angleVectors(ent.v.angles, _qc_forward, _qc_right, _qc_up);
  _qc_start.set(ent.v.origin);
  _qc_start[2] = _qc_start[2] + 8;
  _qc_forward[2] = 0;
  for (let i = 0; i < 3; i++) {
    _qc_end[i] = _qc_start[i] + f32(_qc_forward[i] * 24);
  }
  let trace = testSV_Move(null, _qc_start, vec3Origin, vec3Origin, _qc_end);
  if (f32(trace.fraction) < 1) {
    // solid at waist
    _qc_start[2] = f32(_qc_start[2] + ent.v.maxs[2]) - 8;
    for (let i = 0; i < 3; i++) {
      _qc_end[i] = _qc_start[i] + f32(_qc_forward[i] * 24);
      ent.v.movedir[i] = trace.plane.normal[i] * -50;
    }
    trace = testSV_Move(null, _qc_start, vec3Origin, vec3Origin, _qc_end);
    if (f32(trace.fraction) === 1) {
      // open at eye level
      ent.v.flags |= FL_WATERJUMP;
      ent.v.velocity[2] = 225;
      ent.v.flags &= ~FL_JUMPRELEASED;
      ent.v.teleport_time = f32(sv.time) + 2;
    }
  }
}

// client.qc PlayerJump, less its sounds
function qcPlayerJump(ent) {
  if (ent.v.flags & FL_WATERJUMP) {
    return;
  }
  if (ent.v.waterlevel >= 2) {
    ent.v.velocity[2] = ent.v.watertype === CONTENTS_WATER ? 100 : 50;
    return;
  }
  if ((ent.v.flags & FL_ONGROUND) && (ent.v.flags & FL_JUMPRELEASED)) {
    ent.v.flags &= ~(FL_JUMPRELEASED | FL_ONGROUND);
    ent.v.velocity[2] += 270;
  }
}

// One server frame for a client: svRunClients, then svPhysicsClient
// with id1's PlayerPreThink reduced to its movement (WaterMove's drag,
// checkWaterJump, PlayerJump).
function serverFrame(ent, viewangles, move, buttons, dt) {
  hostTiming.hostFrametime = dt;
  svUser.svPlayer = ent;

  for (let i = 0; i < 3; i++) {
    ent.v.v_angle[i] = netAngle(viewangles[i]);
  }
  hostClient.cmd.forwardmove = move[0];
  hostClient.cmd.sidemove = move[1];
  hostClient.cmd.upmove = move[2];
  hostClient.edict = ent;

  svClientThink(hostClient);

  // QC PlayerPreThink
  qcWaterMove(ent, dt);
  if (ent.v.waterlevel === 2) {
    qcCheckWaterJump(ent);
  }
  if (buttons & 2) {
    qcPlayerJump(ent);
  } else {
    ent.v.flags |= FL_JUMPRELEASED;
  }

  svCheckVelocity(ent);
  if (!svCheckWater(ent) && !(ent.v.flags & FL_WATERJUMP)) {
    svAddGravity(ent);
  }
  svCheckStuck(ent);
  svWalkMove(ent);
}

// Client side: CL_PredictUsercmd in NetQuake mode over the same hulls
function setupClientWorld(world) {
  pmove.numphysent = 1;
  pmove.physents[0].model = world;
  pmove.physents[0].origin.fill(0);
  pmove.physents[0].info = 0;
}

function runDifferential(name, opts) {
  // the client's frametime is msec * 0.001: give the server the same double
  const dt = (opts.dt * 1000) * 0.001;
  const tolerance = opts.tolerance ?? 0.01;
  const viewanglesAt = typeof opts.viewangles === "function" ?
    opts.viewangles :
    () => opts.viewangles;
  worldmodel = opts.world || dryWorld;
  const ent = makePlayer(
    opts.origin,
    opts.velocity,
    viewanglesAt(0),
    opts.onground,
  );
  svCheckWater(ent); // last frame's waterlevel
  sv.time = 10;
  if (opts.teleport) ent.v.teleport_time = sv.time + opts.teleport; // QC: time + 0.7
  if (opts.punch) ent.v.punchangle.set(opts.punch);

  let from = new PlayerState();
  let to = new PlayerState();
  from.origin.set(opts.origin);
  from.velocity.set(opts.velocity);
  from.onground = opts.onground;
  // what svc_playerinfo PF_TELEPORT and svc_clientdata carry
  from.teleporttime = opts.teleport || 0;
  if (opts.punch) from.punchangle.set(opts.punch);

  const cmd = {
    msec: dt * 1000,
    angles: new Float32Array(3),
    forwardmove: opts.move[0],
    sidemove: opts.move[1],
    upmove: opts.move[2],
    buttons: 0,
  };
  setupClientWorld(worldmodel);

  for (let frame = 0; frame < opts.frames; frame++) {
    const buttons = opts.buttons ? opts.buttons(frame) : 0;
    cmd.buttons = buttons;
    const viewangles = viewanglesAt(frame);
    for (let i = 0; i < 3; i++) {
      cmd.angles[i] = clQuantizeAngle(viewangles[i]);
    }
    if (opts.before) opts.before(frame, ent, from);

    serverFrame(ent, viewangles, opts.move, buttons, dt);
    sv.time += dt; // sv.time advances after svPhysics
    clPredictUsercmd(from, to, cmd, false, false);

    for (let i = 0; i < 3; i++) {
      assertNear(
        to.origin[i],
        ent.v.origin[i],
        tolerance,
        `${name} frame ${frame} origin[${i}]`,
      );
      assertNear(
        to.velocity[i],
        ent.v.velocity[i],
        tolerance,
        `${name} frame ${frame} velocity[${i}]`,
      );
    }
    if (to.onground !== ((ent.v.flags & FL_ONGROUND) !== 0)) {
      throw new Error(
        `${name} frame ${frame}: onground ${to.onground}, server ${
          ent.v.flags & FL_ONGROUND
        }`,
      );
    }

    const t = from;
    from = to;
    to = t;
  }

  return ent;
}

function withNQ(fn) {
  const oldNQ = cl_nqpmove.value;
  const oldEdge = sv_edgefriction.value;
  const oldNumPhysent = pmove.numphysent;
  try {
    cl_nqpmove.value = 1;
    sv_edgefriction.value = movevars.edgefriction;
    return fn();
  } finally {
    cl_nqpmove.value = oldNQ;
    sv_edgefriction.value = oldEdge;
    pmove.numphysent = oldNumPhysent;
  }
}

Deno.test("NQ prediction: walking while looking down matches the server (pitch/3, no renormalise)", () => {
  withNQ(() => {
    const ent = runDifferential("pitch 80", {
      dt: 1 / 72,
      frames: 60,
      onground: true,
      origin: [-400, -200, 24],
      velocity: [0, 0, 0],
      viewangles: [80, 33.7, 0],
      move: [320, 0, 0],
    });
    // sanity: looking down really does slow the server's player
    // to cos( 80 / 3 ) * 320 = 286 (QW pmove would reach 320)
    const speed = Math.hypot(ent.v.velocity[0], ent.v.velocity[1]);
    if (Math.abs(speed - 286) > 1) {
      throw new Error(`expected pitch to slow the player, got ${speed}`);
    }
  });
});

Deno.test("NQ prediction: running off a ledge matches the server (edge friction, fall)", () => {
  withNQ(() => {
    const stops = runDifferential("ledge", {
      dt: 0.0137,
      frames: 50,
      onground: true,
      origin: [20, 0, 24],
      velocity: [150, 0, 0],
      viewangles: [0, 0, 0],
      move: [0, 0, 0],
    });
    assert(
      stops.v.velocity[0] === 0 && stops.v.origin[0] < 64,
      `expected the server's player to stop before the edge, at ${stops.v.origin}`,
    );
    const falls = runDifferential("ledge run", {
      dt: 0.0137,
      frames: 50,
      onground: true,
      origin: [-100, 0, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 0, 0],
      move: [400, 120, 0],
    });
    assert(
      (falls.v.flags & FL_ONGROUND) === 0 && falls.v.velocity[2] < 0,
      `expected the server's player to fall off the edge, at ${falls.v.origin}`,
    );
  });
});

Deno.test("NQ prediction: sliding along a wall matches the server (SV_WallFriction)", () => {
  withNQ(() => {
    const ent = runDifferential("wall", {
      dt: 1 / 60,
      frames: 40,
      onground: true,
      origin: [-300, 70, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 80, 0],
      move: [400, 0, 0],
    });
    // against the wall (y 100, less the player's 16), still sliding along it
    assertNear(ent.v.origin[1], 84, 0.05, "server's player at the wall"); // less DIST_EPSILON
    assert(ent.v.velocity[0] > 0, "server's player slides along the wall");
  });
});

Deno.test("NQ prediction: climbing a step matches the server (SV_WalkMove step-up)", () => {
  withNQ(() => {
    const ent = runDifferential("step", {
      dt: 1 / 72,
      frames: 60,
      onground: true,
      world: stepWorld,
      origin: [-100, 0, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 20, 0],
      move: [320, 0, 0],
    });
    if (ent.v.origin[0] < 0 || ent.v.origin[2] < 39.9) {
      throw new Error(
        `expected the server's player on the step, at ${ent.v.origin}`,
      );
    }
  });
});

Deno.test("NQ prediction: jumping matches the server (friction and accel before +270)", () => {
  withNQ(() => {
    const ent = runDifferential("jump", {
      dt: 0.02,
      frames: 60,
      onground: true,
      origin: [-400, 0, 24],
      velocity: [200, 0, 0],
      viewangles: [0, 10, 0],
      move: [400, -200, 0],
      buttons: (frame) => (frame < 3 || (frame > 40 && frame < 45)) ? 2 : 0,
    });
    assert(
      (ent.v.flags & FL_ONGROUND) === 0 && ent.v.origin[2] > 24,
      `expected the server's player in the air after the second jump, at ${ent.v.origin}`,
    );
  });
});

Deno.test("NQ prediction: sv_maxvelocity clamp matches the server", () => {
  withNQ(() => {
    const ent = runDifferential("maxvelocity", {
      dt: 0.05,
      frames: 4,
      onground: false,
      origin: [-400, 0, 1000],
      velocity: [2500, -3000, -2500],
      viewangles: [0, 0, 0],
      move: [0, 0, 0],
    });
    assertEqual(ent.v.velocity[0], 2000, "server clamped x to sv_maxvelocity");
    assertEqual(ent.v.velocity[1], -2000, "server clamped y to sv_maxvelocity");
  });
});

Deno.test("NQ prediction: a NaN velocity is zeroed as on the server", () => {
  withNQ(() => {
    const ent = runDifferential("nan velocity", {
      dt: 0.05,
      frames: 3,
      onground: false,
      origin: [-400, 0, 1000],
      velocity: [NaN, 100, 0],
      viewangles: [0, 0, 0],
      move: [0, 0, 0],
    });
    assertEqual(ent.v.velocity[0], 0, "server zeroed the NaN");
  });
});

Deno.test("NQ prediction: swimming matches the server (SV_WaterMove, QC drag)", () => {
  withNQ(() => {
    runDifferential("swim", {
      dt: 1 / 72,
      frames: 60,
      onground: false,
      world: poolWorld,
      origin: [0, 0, -200],
      velocity: [0, 0, 0],
      viewangles: [30, 45, 0],
      move: [400, 100, 0],
    });
    runDifferential("sink", {
      dt: 1 / 72,
      frames: 60,
      onground: false,
      world: poolWorld,
      origin: [0, 0, -200],
      velocity: [100, 0, 0],
      viewangles: [0, 0, 0],
      move: [0, 0, 0],
    });
    runDifferential("dive in", {
      dt: 0.02,
      frames: 40,
      onground: false,
      world: poolWorld,
      origin: [0, 0, 60],
      velocity: [0, 0, -300],
      viewangles: [60, 0, 0],
      move: [300, 0, 0],
    });
  });
});

Deno.test("CL_QuantizeAngle matches the MSG_WriteAngle16 / MSG_ReadAngle16 round trip", () => {
  for (let f = -400; f <= 400; f += 0.37) {
    assertNear(clQuantizeAngle(f), netAngle(f), 0, `angle ${f}`);
  }
});

Deno.test("QW-mode split runs a 255 ms command as the server does, 4 steps of 63.75 ms", () => {
  const oldNQ = cl_nqpmove.value;
  const oldNumPhysent = pmove.numphysent;
  try {
    cl_nqpmove.value = 0;
    pmove.numphysent = 0; // open space: no collisions

    const from = new PlayerState();
    const to = new PlayerState();
    from.velocity.set([100, 0, 0]);
    const cmd = {
      msec: 255,
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };

    clPredictUsercmd(from, to, cmd, false, false);

    // 4 x 63.75 ms of free fall (QW's whole-msec halves ran 8 x 31 ms,
    // 248 ms): x = 100 * 0.255; vz = -800 * 0.255
    assertNear(to.origin[0], 100 * 0.255, 0.001, "distance covered");
    assertNear(to.velocity[2], -800 * 0.255, 0.001, "gravity applied");
    if (cmd.msec !== 255) {
      throw new Error("command msec was modified");
    }
  } finally {
    cl_nqpmove.value = oldNQ;
    pmove.numphysent = oldNumPhysent;
  }
});

Deno.test("NQ-mode split keeps fractional msec over the 100 ms limit", () => {
  withNQ(() => {
    pmove.numphysent = 0;
    const from = new PlayerState();
    const to = new PlayerState();
    from.origin.set([0, 0, 1000]);
    from.velocity.set([100, 0, 0]);
    const cmd = {
      msec: 250.5,
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };

    clPredictUsercmd(from, to, cmd, false, false);
    assertNear(to.origin[0], 100 * 0.2505, 0.001, "distance covered");
  });
});

Deno.test("NQ prediction: the teleporter back-move lock matches the server", () => {
  withNQ(() => {
    // walking backwards for 0.35 s after a teleport: the server zeroes fmove
    // until sv.time passes teleport_time, so the player stays put, then moves
    const ent = runDifferential("teleport lock", {
      dt: 1 / 72,
      frames: 60,
      onground: true,
      teleport: 0.35,
      origin: [-400, -200, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 0, 0],
      move: [-320, 0, 0],
    });
    // 60 frames is 0.83 s: the lock ended and the player really moved back
    if (ent.v.velocity[0] > -100) {
      throw new Error(
        "expected movement once the lock ended, got " + ent.v.velocity[0],
      );
    }
  });
});

Deno.test("NQ prediction: moving forward is not locked by teleport_time", () => {
  withNQ(() => {
    const ent = runDifferential("teleport forward", {
      dt: 1 / 72,
      frames: 30,
      onground: true,
      teleport: 0.35,
      origin: [-400, -200, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 0, 0],
      move: [320, 0, 0],
    });
    assertNear(ent.v.velocity[0], 320, 0.01, "server's player runs forward");
  });
});

Deno.test("NQ prediction: punchangle shifts the move angles as on the server", () => {
  withNQ(() => {
    // a weapon kick: 20 degrees of pitch and 12 of yaw, dropping 10 deg/s
    const ent = runDifferential("punch", {
      dt: 1 / 72,
      frames: 40,
      onground: true,
      punch: [-20, 12, 0],
      origin: [-400, -200, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 0, 0],
      move: [320, 0, 0],
    });
    // the kick turned the move: velocity has a y component
    if (Math.abs(ent.v.velocity[1]) < 1) {
      throw new Error(
        "expected the punch yaw to bend the move, got " + ent.v.velocity[1],
      );
    }
  });
});

Deno.test("NQ prediction: the teleport time and punchangle run down per step, also when a command is split", () => {
  withNQ(() => {
    worldmodel = dryWorld;
    setupClientWorld(worldmodel);
    const from = new PlayerState();
    const to = new PlayerState();
    from.origin.set([-400, -200, 24]);
    from.onground = true;
    from.teleporttime = 0.5;
    from.punchangle.set([-4, 0, 0]);
    const cmd = {
      msec: 250,
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };
    clPredictUsercmd(from, to, cmd, false, false); // 3 steps of 83 ms
    assertNear(to.teleporttime, 0.25, 0.001, "teleporttime after 250 ms");
    // DropPunchAngle: 10 degrees a second
    assertNear(to.punchangle[0], -1.5, 0.001, "punch pitch after 250 ms");
    assertEqual(to.punchangle[1], 0, "punch yaw");
  });
});

Deno.test("NQ prediction: the water-jump probe reaches 24 * cos ( pitch ) as id1's QuakeC does", () => {
  withNQ(() => {
    // 17 units from the wall, looking 42 degrees off it and down 60 (an
    // ent->v.angles pitch of 20): 24 * cos 20 * cos 42 = 16.8 falls short
    const short = runDifferential("water jump short", {
      dt: 1 / 72,
      frames: 30,
      onground: false,
      world: ledgePoolWorld,
      origin: [-17, 0, -10],
      velocity: [0, 0, 0],
      viewangles: [60, 42, 0],
      move: [0, 0, 0],
    });
    assert(
      (short.v.flags & FL_WATERJUMP) === 0,
      "expected the server's probe to fall short of the wall",
    );

    // 30 degrees off: 24 * cos 20 * cos 30 = 19.5 reaches it
    const jumps = runDifferential("water jump", {
      dt: 1 / 72,
      frames: 10,
      onground: false,
      world: ledgePoolWorld,
      origin: [-17, 0, -10],
      velocity: [0, 0, 0],
      viewangles: [60, 30, 0],
      move: [0, 0, 0],
    });
    assert(
      (jumps.v.flags & FL_WATERJUMP) !== 0,
      "expected the server's player to water jump",
    );
  });
});

Deno.test("NQ prediction: V_CalcRoll reads last frame's angles as on the server, while turning", () => {
  withNQ(() => {
    // strafing while turning 4 degrees a frame and looking down: the roll
    // tilts the right vector, by an amount that depends on last frame's yaw
    runDifferential("strafe turn", {
      dt: 1 / 72,
      frames: 72,
      onground: true,
      origin: [-400, -200, 24],
      velocity: [0, 0, 0],
      viewangles: (frame) => [70, frame * 4, 0],
      move: [100, 350, 0],
      tolerance: 0,
    });
  });
});

Deno.test("NQ prediction: air control matches the server to the bit (SV_AirAccelerate renormalises the capped wishvel)", () => {
  withNQ(() => {
    // k = 2 differs in the last bit if the capped wishvel isn't renormalised
    for (let k = 0; k < 50; k++) {
      const yaw = (k * 37.3) % 360, pitch = ((k * 13.7) % 140) - 70;
      const fm = 200 + (k * 7) % 300, sm = ((k * 11) % 700) - 350;
      runDifferential(`air strafe ${yaw} ${pitch} ${fm} ${sm}`, {
        dt: 0.02,
        frames: 10,
        onground: false,
        origin: [-400, -200, 600],
        velocity: [100, 50, 0],
        viewangles: [pitch, yaw, 0],
        move: [fm, sm, 0],
        tolerance: 0,
      });
    }
  });
});

Deno.test("NQ prediction: QuakeC's water drag matches the server to the bit (float32 operations)", () => {
  withNQ(() => {
    runDifferential("swim exact", {
      dt: 0.02,
      frames: 60,
      onground: false,
      world: poolWorld,
      origin: [0, 0, -200],
      velocity: [37, -11, 5],
      viewangles: [30, 45, 0],
      move: [400, 100, 0],
      tolerance: 0,
    });
  });
});

Deno.test("NQ prediction: the punched pitch matches the server to the bit (v_angle + punchangle rounded first)", () => {
  withNQ(() => {
    for (let pitch = -70; pitch <= 70; pitch += 9.7) {
      runDifferential(`punch exact ${pitch}`, {
        dt: 0.02,
        frames: 20,
        onground: true,
        punch: [-17.3, 4.1, 0],
        origin: [-400, -200, 24],
        velocity: [0, 0, 0],
        viewangles: [pitch, 20, 0],
        move: [320, 0, 0],
        tolerance: 0,
      });
    }
  });
});

Deno.test("NQ prediction: a player pushed into the floor goes back to its last clear origin, as SV_CheckStuck does", () => {
  withNQ(() => {
    // on frame 10 something the client is told about (a lift, a QC
    // setorigin) puts the player 4 units into the floor
    const ent = runDifferential("stuck", {
      dt: 1 / 72,
      frames: 20,
      onground: true,
      origin: [-300, -200, 24],
      velocity: [0, 0, 0],
      viewangles: [0, 0, 0],
      move: [320, 0, 0],
      before: (frame, ent, from) => {
        if (frame === 10) {
          ent.v.origin[2] -= 4;
          from.origin[2] -= 4;
        }
      },
    });
    assertNear(ent.v.origin[2], 24, 0.05, "server's player back on the floor");
  });
});

Deno.test("NQ prediction: a player stuck beyond SV_CheckStuck's reach moves out of solid as SV_Move lets it", () => {
  withNQ(() => {
    // 24 units into the floor, 10 from its edge: no spot svCheckStuck
    // tries is clear, and svMove doesn't stop a trace that starts in solid
    const ent = runDifferential("deep stuck", {
      dt: 1 / 72,
      frames: 10,
      onground: false,
      origin: [70, 0, 0],
      velocity: [1000, 0, 0],
      viewangles: [0, 0, 0],
      move: [0, 0, 0],
    });
    assert(
      ent.v.origin[0] > 80,
      `expected the server's player out, at ${ent.v.origin}`,
    );
  });
});

// The opt-in sv_gameplayfix_* movement options: the server's cvars and the
// client's _movevars mask, set together for one test.
function withFixes(mask, fn, bunnycap = 0) {
  const cvars = [
    [sv_gameplayfix_maxvelocitylength, NQFIX_MAXVELOCITY_LENGTH],
    [sv_gameplayfix_entityground, NQFIX_ENTITY_GROUND],
    [sv_gameplayfix_creasevelocity, NQFIX_CREASE_VELOCITY],
  ];
  const old = cvars.map(([cvar]) => cvar.value);
  const oldMask = movevars.gameplayfix;
  const oldCap = [pm_bunnyspeedcap.value, movevars.bunnyspeedcap];
  try {
    cvars.forEach(([cvar, bit]) => cvar.value = (mask & bit) !== 0 ? 1 : 0);
    movevars.gameplayfix = mask;
    pm_bunnyspeedcap.value = movevars.bunnyspeedcap = bunnycap;
    return fn();
  } finally {
    cvars.forEach(([cvar], i) => cvar.value = old[i]);
    movevars.gameplayfix = oldMask;
    [pm_bunnyspeedcap.value, movevars.bunnyspeedcap] = oldCap;
  }
}

Deno.test("NQ prediction: sv_gameplayfix_maxvelocitylength clamps the vector as the server does", () => {
  const run = (mask) =>
    withFixes(mask, () =>
      withNQ(() =>
        runDifferential("maxvelocity length", {
          dt: 0.05,
          frames: 4,
          onground: false,
          origin: [-400, 0, 1000],
          velocity: [2500, -3000, -2500],
          viewangles: [0, 0, 0],
          move: [0, 0, 0],
        })
      ));

  const off = run(0);
  assertEqual(off.v.velocity[0], 2000, "default: each component clamped");
  const on = run(NQFIX_MAXVELOCITY_LENGTH);
  const v = on.v.velocity;
  // the last frame's gravity comes after the clamp
  assertNear(Math.hypot(v[0], v[1], v[2] + 40), 2000, 0.5, "length clamped");
  assertNear(v[0] / v[1], 2500 / -3000, 0.001, "direction kept");
});

Deno.test("NQ prediction: pm_bunnyspeedcap stops strafing from gaining speed, as on the server", () => {
  const run = (cap, speed) =>
    withFixes(0, () =>
      withNQ(() =>
        runDifferential("bunnyspeedcap", {
          dt: 0.02,
          frames: 40,
          onground: false,
          origin: [-400, -200, 900],
          velocity: [speed, 0, 0],
          // strafing and turning with the velocity, as a strafe-jump does:
          // each frame's wish is across the velocity, where the gain is
          viewangles: (frame) => [0, frame * 5.4, 0],
          move: [0, -320, 0],
          tolerance: 0,
        })
      ), cap);
  const speedOf = (ent) => Math.hypot(ent.v.velocity[0], ent.v.velocity[1]);

  assert(speedOf(run(0, 320)) > 330, "default: strafing gains speed");
  assert(speedOf(run(1, 320)) <= 320.001, "1: speed stays at sv_maxspeed");
  const capped = speedOf(run(1.05, 320));
  assert(capped > 330 && capped <= 336.001, `1.05: stops at 336 ${capped}`);
  // a rocket jump's or knockback's speed is kept, not cut to sv_maxspeed
  const fast = speedOf(run(1, 600));
  assert(fast <= 600.001 && fast > 590, `1: 600 stays ${fast}`);
});

Deno.test("NQ prediction: stepping up with sv_gameplayfix_entityground on still matches the server", () => {
  withFixes(NQFIX_ENTITY_GROUND, () =>
    withNQ(() => {
      runDifferential("step up, entityground", {
        dt: 1 / 72,
        frames: 60,
        onground: true,
        origin: [-100, 0, 24],
        velocity: [0, 0, 0],
        viewangles: [0, 20, 0],
        move: [320, 0, 0],
        world: stepWorld,
      });
    }));
});

// A vertical corner of 135 degrees: solid for x >= 100 and for x + y >= 200,
// empty above a floor at z = 0. The planes of an octagonal room.
function cornerHull(grow) {
  const s = Math.SQRT1_2;
  const diagonal = {
    type: 3,
    dist: 200 * s + grow * 2 * s,
    normal: new Float32Array([s, s, 0]),
    signbits: 0,
  };
  return {
    firstclipnode: 0,
    lastclipnode: 2,
    clipnodes: [
      { planenum: 0, children: new Int16Array([CONTENTS_SOLID, 1]) },
      { planenum: 1, children: new Int16Array([CONTENTS_SOLID, 2]) },
      {
        planenum: 2,
        children: new Int16Array([CONTENTS_EMPTY, CONTENTS_SOLID]),
      },
    ],
    planes: [axisPlane(0, 100 - grow), diagonal, axisPlane(2, grow ? 24 : 0)],
    clipMins: new Float32Array(3),
    clipMaxs: new Float32Array(3),
  };
}
const cornerWorld = { name: "corner", hulls: [cornerHull(0), cornerHull(16)] };

Deno.test("NQ prediction: sv_gameplayfix_creasevelocity keeps a fall down a 135 degree corner, as on the server", () => {
  const run = (mask) =>
    withFixes(mask, () =>
      withNQ(() =>
        runDifferential("corner", {
          dt: 1 / 72,
          frames: 50,
          onground: false,
          world: cornerWorld,
          origin: [82, 146, 400],
          velocity: [92, 38, 0],
          viewangles: [0, 22.5, 0], // straight into the corner
          move: [320, 0, 0],
        })
      ));

  // id's crease slide scales the velocity by sin squared of the corner
  // (0.5 here) every frame, so the player hangs in the corner
  const off = run(0);
  assert(off.v.velocity[2] > -40, `default: slow fall ${off.v.velocity[2]}`);
  const on = run(NQFIX_CREASE_VELOCITY);
  assert(on.v.velocity[2] < -400, `on: falls freely ${on.v.velocity[2]}`);
});

Deno.test("NQ prediction: sv_gameplayfix_entityground grounds the player on a box physent, not only on brushes", () => {
  const land = (mask) =>
    withFixes(mask, () =>
      withNQ(() => {
        worldmodel = dryWorld;
        setupClientWorld(dryWorld);
        pmInitBoxHull();
        // a box standing on the floor, its top at z = 50
        const box = pmove.physents[1];
        box.model = null;
        box.origin.set([-200, -100, 0]);
        box.mins.set([-32, -32, 0]);
        box.maxs.set([32, 32, 50]);
        box.contents = 0;
        box.info = 2;
        pmove.numphysent = 2;

        let from = new PlayerState();
        let to = new PlayerState();
        from.origin.set([-200, -100, 120]);
        from.nqvalid = false;
        const cmd = {
          msec: 1000 / 72,
          angles: new Float32Array(3),
          forwardmove: 0,
          sidemove: 0,
          upmove: 0,
          buttons: 0,
        };
        let grounded = false;
        for (let frame = 0; frame < 40; frame++) {
          clPredictUsercmd(from, to, cmd, false, false);
          grounded = to.onground;
          [from, to] = [to, from];
        }
        assertNear(from.origin[2], 74, 0.1, "stands on the box's top");
        return grounded;
      }));

  assertEqual(land(0), false, "default: a box is not ground");
  assertEqual(land(NQFIX_ENTITY_GROUND), true, "on: it is");
});
