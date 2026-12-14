// The server's side of the one pmove (pmove_driver.ts): the physents a pmove
// step moves against, on the start map
// @ts-nocheck: the edict fields are set by hand

import { assert, assertEqual } from "../support/assert.ts";

const { serverRealm } = await import("../support/server_realm.ts");
await serverRealm({ map: "start" });

const { sv, svs } = await import("../../src/server/state.ts");
const { svLinkEdict } = await import("../../src/server/world.ts");
const { edAlloc, edFree } = await import("../../src/vm/edict.ts");
const { prEdictNum, prEdictToProg } = await import("../../src/vm/progs.ts");
const { svBuildPhysents, svPmove } = await import(
  "../../src/server/pmove_driver.ts"
);
const { SOLID_BBOX, SOLID_BSP, SOLID_SLIDEBOX, SOLID_TRIGGER } = await import(
  "../../src/sim/limits.ts"
);
const { sv_maxvelocity } = await import("../../src/server/physics.ts");

/** An edict with a box of half-size 16 at origin, linked */
function box(origin, solid = SOLID_BBOX) {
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
      ]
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
    sv.models[hulless] = { name: "*fake", hulls: [null, { firstclipnode: 0 }] };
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
