// network_clip.ts: CSQC's traces against the entities the server sent and
// the other players, over a fake snapshot whose brush is a slab.

import { assert, assertEqual, assertNear } from "../../support/assert.ts";
import { makeHull } from "../../support/hull.ts";
import { makeModel } from "../../support/render_fakes.ts";
import { required } from "../../support/required.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";

await import("../../support/server_calls.ts");
await import("../../support/client_calls.ts");

const { csqcClipToNetwork } = await import(
  "../../../src/client/csqc/network_clip.ts"
);
const { cl, clEntities } = await import("../../../src/client/session.ts");
const {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clGetValidSequence,
  clSetPlayerInfo,
  clSetValidSequence,
} = await import("../../../src/client/predict/prediction.ts");
const { PF_DEAD, PS_BOX, PS_BSP } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../../src/sim/model/bspfile.ts"
);
const { prAllocEdicts } = await import("../../../src/vm/progs_init.ts");
const { mod_brush } = await import("../../../src/sim/model/types.ts");
const { MOVE_NOMONSTERS, MOVE_NORMAL, Trace } = await import(
  "../../../src/sim/trace.ts"
);

// solid from x = -8 to x = 8 of the entity's origin
const slab = makeHull({
  firstclipnode: 0,
  lastclipnode: 1,
  planes: [{ normal: [1, 0, 0], dist: -8 }, { normal: [1, 0, 0], dist: 8 }],
  clipnodes: [
    { planenum: 0, children: [1, CONTENTS_EMPTY] },
    { planenum: 1, children: [CONTENTS_EMPTY, CONTENTS_SOLID] },
  ],
});
const wall = makeModel({
  name: "*1",
  type: mod_brush,
  hulls: [slab, slab, slab],
  mins: new Float32Array([-8, -64, -64]),
  maxs: new Float32Array([8, 64, 64]),
});
// hull 0 as wall's, and hull 1 as the map compiler grows it for a box of
// -16 -16 -24 to 16 16 32, so solid from x = -24 to x = 24
const slab24 = makeHull({
  firstclipnode: 0,
  lastclipnode: 1,
  clipMins: new Float32Array([-16, -16, -24]),
  clipMaxs: new Float32Array([16, 16, 32]),
  planes: [{ normal: [1, 0, 0], dist: -24 }, { normal: [1, 0, 0], dist: 24 }],
  clipnodes: [
    { planenum: 0, children: [1, CONTENTS_EMPTY] },
    { planenum: 1, children: [CONTENTS_EMPTY, CONTENTS_SOLID] },
  ],
});
const hulled = makeModel({
  ...wall,
  name: "*2",
  hulls: [slab, slab24, slab24],
});
const edicts = prAllocEdicts(8, 105);
const world = edicts[0];
const program = edicts[7];
const point = new Float32Array(3);
const v = (x: number, y = 0, z = 0) => new Float32Array([x, y, z]);

/** The trace as svMoveInto leaves it for an open line to end */
function open(end: Float32Array) {
  const t = new Trace();
  t.allsolid = false;
  t.fraction = 1;
  t.endpos.set(end);
  return t;
}

/** An entity of the snapshot, drawn at drawnX, or not yet drawn without one */
interface SnapshotEntity {
  number: number;
  solid: number;
  x: number;
  y?: number;
  skin?: number;
  box?: boolean;
  hulled?: boolean;
  drawnX?: number;
}

/**
 * Runs fn over a snapshot of `entities`, a wall at modelindex 1 (`hulled` at 3),
 * players 1 and 2 in a game of 3, player 1 the local.
 */
function withSnapshot(entities: SnapshotEntity[], fn: () => void) {
  const old = {
    model: cl.modelPrecache[1],
    maxclients: cl.maxclients,
    playerentity: cl.playerentity,
    viewentity: cl.viewentity,
    seq: clGetValidSequence(),
  };
  try {
    cl.modelPrecache[1] = wall;
    cl.modelPrecache[3] = hulled;
    cl.maxclients = 3;
    cl.playerentity = 1;
    cl.viewentity = 1;
    clSetValidSequence(1);
    const frame = clGetEntityFrame(1);
    frame.invalid = false;
    frame.packetEntities.numEntities = entities.length;
    entities.forEach((e, i) => {
      const state = new EntityState();
      state.number = e.number;
      state.modelindex = e.box ? 2 : e.hulled ? 3 : 1;
      state.solid = e.solid;
      state.skin = e.skin ?? 0;
      if (e.box) {
        state.mins.set([-16, -16, -16]);
        state.maxs.set([16, 16, 16]);
      }
      state.origin.set([e.x, e.y ?? 0, 0]);
      frame.packetEntities.store(i, state);
      const ent = clEntities[e.number];
      ent.origin.set([e.drawnX ?? -999, e.y ?? 0, 0]);
      ent.msgtime = e.drawnX !== undefined ? cl.mtime[0] : -1;
    });
    fn();
  } finally {
    cl.modelPrecache[1] = old.model;
    cl.modelPrecache[3] = null;
    cl.maxclients = old.maxclients;
    cl.playerentity = old.playerentity;
    cl.viewentity = old.viewentity;
    clSetValidSequence(old.seq);
  }
}

Deno.test("csqc network clip: a brush entity stops a line, which names the world", () =>
  withSnapshot([{ number: 20, solid: PS_BSP, x: 0 }], () => {
    for (const type of [MOVE_NORMAL, MOVE_NOMONSTERS]) {
      const t = open(v(100));
      const hit = csqcClipToNetwork(
        v(-100),
        point,
        point,
        v(100),
        type,
        world,
        t,
      );
      assertEqual(hit, 20, "the entity's number");
      assertEqual(t.ent, world, "trace_ent is the world");
      assertNear(t.fraction, 92 / 200, 1e-3);
      assert(t.endpos[0] < -8 && t.endpos[0] > -8.1, "at the wall's face");
      assertEqual(t.plane.normal[0], -1);
    }
    // a tracebox clips with the hull for its size
    const t = open(v(100));
    csqcClipToNetwork(
      v(-100),
      v(-16, -16, -24),
      v(16, 16, 32),
      v(100),
      0,
      world,
      t,
    );
    assert(t.fraction < 1, "tracebox stops too");
  }));

Deno.test("csqc network clip: nearer hits, contents volumes and the move's box", () =>
  withSnapshot([
    { number: 20, solid: PS_BSP, x: 0 },
    { number: 21, solid: PS_BSP, x: -50 },
    { number: 22, solid: PS_BSP, x: -80, skin: 253 }, // CONTENTS_WATER's byte
  ], () => {
    let t = open(v(100));
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
      21,
    );
    assertNear(t.fraction, 42 / 200, 1e-3, "the nearer of two, past the water");

    // the program's edict that the trace has already met nearer stays
    t = open(v(100));
    t.fraction = 0.1;
    t.endpos.set([-80, 0, 0]);
    t.ent = program;
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
      0,
    );
    assertEqual(t.ent, program);
    assertEqual(t.fraction, 0.1);

    // a line that stops short of every entity
    t = open(v(-60));
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(-60), 0, world, t),
      0,
    );
    assertEqual(t.fraction, 1);
    assertEqual(t.ent, null);
  }));

Deno.test("csqc network clip: a box entity, unless the move is nomonsters", () =>
  withSnapshot([{ number: 30, solid: PS_BOX, x: 0, box: true }], () => {
    let t = open(v(100));
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
      30,
    );
    assertNear(t.fraction, 84 / 200, 1e-3);
    assertEqual(t.ent, world);
    t = open(v(100));
    assertEqual(
      csqcClipToNetwork(
        v(-100),
        point,
        point,
        v(100),
        MOVE_NOMONSTERS,
        world,
        t,
      ),
      0,
    );
    assertEqual(t.fraction, 1, "nomonsters passes it");
  }));

Deno.test("csqc network clip: the other players who are alive, never the local or viewed one", () =>
  withSnapshot([], () => {
    const place = (j: number, x: number, flags: number) => {
      clSetPlayerInfo(j, v(x), point, 0, flags, 0, 0, 0, 0, null, 1, 0);
      const p = required(clGetPredictedPlayer(j));
      p.origin.set([x, 0, 0]);
      p.serverSequence = clGetServerSequence();
    };
    try {
      place(0, -60, 0); // the local player, nearest
      place(1, 0, 0);
      place(2, -20, PF_DEAD); // nearer than player 2, but dead
      let t = open(v(100));
      assertEqual(
        csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
        2,
      );
      assertNear(t.fraction, 84 / 200, 1e-3, "player 2's box, at x = 0");
      assertEqual(t.ent, world);
      t = open(v(100));
      assertEqual(
        csqcClipToNetwork(
          v(-100),
          point,
          point,
          v(100),
          MOVE_NOMONSTERS,
          world,
          t,
        ),
        0,
      );
      assertEqual(t.fraction, 1, "nomonsters passes players");
      // a trace from inside the local player is not started solid
      t = open(v(-40));
      csqcClipToNetwork(v(-60), point, point, v(-40), 0, world, t);
      assertEqual(t.startsolid, false);
      // nor from inside the player a spectator views
      cl.viewentity = 2;
      t = open(v(100));
      assertEqual(
        csqcClipToNetwork(v(0), point, point, v(100), 0, world, t),
        0,
      );
      assertEqual(t.startsolid, false);
    } finally {
      for (let j = 0; j < 3; j++) {
        required(clGetPredictedPlayer(j)).active = false;
      }
    }
  }));

Deno.test("csqc network clip: the hull for the trace's size, offset by its clip box", () =>
  withSnapshot([{ number: 20, solid: PS_BSP, x: 0, hulled: true }], () => {
    let t = open(v(100));
    csqcClipToNetwork(
      v(-100),
      v(-16, -16, -24),
      v(16, 16, 32),
      v(100),
      0,
      world,
      t,
    );
    assertNear(t.fraction, 76 / 200, 1e-3, "hull 1's face, at x = -24");
    // a box of the same size off centre: hull 1, moved by clipMins - mins
    t = open(v(100));
    csqcClipToNetwork(
      v(-100),
      v(-8, -8, -8),
      v(24, 24, 24),
      v(100),
      0,
      world,
      t,
    );
    assertNear(t.fraction, 68 / 200, 1e-3, "the origin 8 units short of it");
    t = open(v(100));
    csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t);
    assertNear(t.fraction, 92 / 200, 1e-3, "a line, hull 0");
  }));

Deno.test("csqc network clip: where it is drawn, else where the snapshot has it", () =>
  withSnapshot([
    { number: 20, solid: PS_BSP, x: 0, drawnX: 40 },
    { number: 21, solid: PS_BSP, x: 0, y: 200 }, // off the line
  ], () => {
    let t = open(v(100));
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
      20,
    );
    assertNear(t.fraction, 132 / 200, 1e-3, "drawn at x = 40");
    withSnapshot([{ number: 20, solid: PS_BSP, x: 0 }], () => {
      t = open(v(100));
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t);
      assertNear(
        t.fraction,
        92 / 200,
        1e-3,
        "not drawn yet: the snapshot's x = 0",
      );
    });
  }));

Deno.test("csqc network clip: a trace started in a box keeps the wall it meets", () =>
  withSnapshot([{ number: 30, solid: PS_BOX, x: -100, box: true }], () => {
    // svMoveInto met the world at x = 0
    const t = open(v(0));
    t.fraction = 0.5;
    t.ent = world;
    t.plane.normal.set([-1, 0, 0]);
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
      0,
    );
    assertEqual(t.fraction, 0.5, "the wall");
    assertEqual(t.endpos[0], 0);
    assertEqual(t.plane.normal[0], -1);
    assertEqual(t.startsolid, true, "but it started in the box");

    // with nothing else met, the box's trace is taken
    const u = open(v(100));
    assertEqual(
      csqcClipToNetwork(v(-100), point, point, v(100), 0, world, u),
      30,
    );
    assertEqual(u.startsolid, true);
    assertEqual(u.ent, world);
  }));

Deno.test("csqc network clip: no entity's whole state is loaded", () =>
  withSnapshot([
    { number: 20, solid: PS_BSP, x: 0 },
    { number: 21, solid: PS_BSP, x: 0, y: 500 }, // culled
    { number: 30, solid: PS_BOX, x: -50, box: true },
    { number: 31, solid: PS_BOX, x: 0, y: 500, box: true }, // culled
  ], () => {
    const pak = clGetEntityFrame(1).packetEntities;
    const { load } = pak;
    pak.load = () => {
      throw new Error("loaded");
    };
    try {
      const t = open(v(100));
      assertEqual(
        csqcClipToNetwork(v(-100), point, point, v(100), 0, world, t),
        30,
      );
    } finally {
      pak.load = load;
    }
  }));
