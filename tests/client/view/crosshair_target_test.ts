// crosshair_target.ts: what it reports of the nearest enemy, for those who
// read more than whether to fire.
// @ts-nocheck: a fake world, model and snapshot

import { assertEqual, assertNear } from "../../support/assert.ts";
import { makeHull } from "../../support/hull.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";

await import("../../support/server_calls.ts");
await import("../../support/client_calls.ts");

const { clCrosshairTarget, crosshairTargetNone } = await import(
  "../../../src/client/view/crosshair_target.ts"
);
const { cl, clEntities } = await import("../../../src/client/session.ts");
const { clGetEntityFrame, clGetValidSequence, clSetValidSequence } =
  await import("../../../src/client/predict/prediction.ts");
const { PS_BOX } = await import("../../../src/net/protocol/protocol_defs.ts");
const { CONTENTS_EMPTY } = await import("../../../src/sim/model/bspfile.ts");
const { mod_brush } = await import("../../../src/sim/model/types.ts");

const rules = {
  monsterModels: new Set(["progs/ogre.mdl"]),
  playerModel: "progs/player.mdl",
};

/** A world with nothing in it */
const emptyWorld = {
  type: mod_brush,
  hulls: [makeHull({
    firstclipnode: CONTENTS_EMPTY,
    lastclipnode: 0,
    planes: [],
    clipnodes: [],
  })],
};

Deno.test("the crosshair target says how far and how many degrees off", () => {
  const old = {
    world: cl.worldmodel,
    model: cl.modelPrecache[1],
    maxclients: cl.maxclients,
    seq: clGetValidSequence(),
  };
  try {
    cl.worldmodel = emptyWorld;
    cl.modelPrecache[1] = { name: "progs/ogre.mdl", type: mod_brush };
    cl.maxclients = 1;
    clSetValidSequence(1);
    const frame = clGetEntityFrame(1);
    frame.invalid = false;
    frame.packetEntities.numEntities = 2;
    [[300, 0], [100, 100]].forEach(([x, y], i) => {
      const state = new EntityState();
      state.number = 3 + i;
      state.modelindex = 1;
      state.solid = PS_BOX;
      state.mins.set([-16, -16, -16]);
      state.maxs.set([16, 16, 16]);
      frame.packetEntities.store(i, state);
      clEntities[3 + i].origin.set([x, y, 0]);
    });
    const out = crosshairTargetNone();
    const eye = new Float32Array(3);
    const angles = new Float32Array(3);

    clCrosshairTarget(eye, angles, rules, out);
    assertEqual(out.entity, 3, "under, though farther than the other");
    assertEqual(out.under, true);
    assertEqual(out.distance, 284);
    assertEqual(out.degreesOff, 0);

    angles[1] = 30;
    clCrosshairTarget(eye, angles, rules, out);
    assertEqual(out.entity, 4, "nearest in angle");
    assertEqual(out.under, false);
    assertNear(out.degreesOff, 15, 0.01);
    assertNear(out.distance, Math.hypot(100, 100), 0.01);

    angles[1] = 180;
    clCrosshairTarget(eye, angles, rules, out);
    assertEqual(out.entity, 0, "both behind");
  } finally {
    cl.worldmodel = old.world;
    cl.modelPrecache[1] = old.model;
    cl.maxclients = old.maxclients;
    clSetValidSequence(old.seq);
  }
});
