// A touch player, a wall and things to aim at: the fake world shared by the
// tests of client/view/auto_fire.ts and aim_slow.ts.

import { makeBrushModel } from "./brush_model.ts";
import { makeHull } from "./hull.ts";
import { EntityState } from "../../src/sim/entity_types.ts";
import { Model } from "../../src/sim/model/types.ts";
import { AliasHdr, MAliasFrameDesc } from "../../src/sim/model/types_alias.ts";

await import("./server_calls.ts");
await import("./client_calls.ts");

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const { touch_autofire } = await import("../../src/client/view/auto_fire.ts");
const { touch_aimslow } = await import("../../src/client/view/aim_slow.ts");
const { touchAimFrame } = await import("../../src/client/view/touch_aim.ts");
const { quakeAutoFireRules } = await import(
  "../../src/games/quake/auto_fire_rules.ts"
);
const { cl, clEntities, cls, Scoreboard } = await import(
  "../../src/client/session.ts"
);
const { clState } = await import("../../src/client/client_state.ts");
const {
  clGetEntityFrame,
  clGetValidSequence,
  clSetPlayerInfo,
  clSetServerSequence,
  clSetValidSequence,
} = await import("../../src/client/predict/prediction.ts");
const { touchArea } = await import("../../src/platform/ports/touch_port.ts");
const { ca_connected, SIGNONS } = await import(
  "../../src/host/client_port.ts"
);
const {
  GAME_COOP,
  PS_BOX,
  PS_BSP,
} = await import("../../src/net/protocol/protocol_defs.ts");
const { CONTENTS_EMPTY, CONTENTS_SOLID } = await import(
  "../../src/sim/model/bspfile.ts"
);
const { STAT_HEALTH, STAT_WEAPON } = await import(
  "../../src/sim/limits.ts"
);
const { mod_alias, mod_brush } = await import("../../src/sim/model/types.ts");

/** A model whose space past x = `wall` is solid */
export function brushModel(wall: number, contents = CONTENTS_EMPTY) {
  return makeBrushModel({
    name: "maps/test.bsp",
    type: mod_brush,
    root: { contents },
    hulls: [makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      planes: [{ type: 0, normal: new Float32Array([1, 0, 0]), dist: wall }],
      clipnodes: [{
        planenum: 0,
        children: [CONTENTS_SOLID, CONTENTS_EMPTY],
      }],
    })],
  });
}

export function aliasModel(name: string): Model {
  const frames = ["stand1", "death3"].map((frame) =>
    Object.assign(new MAliasFrameDesc(), { name: frame })
  );
  const data = Object.assign(new AliasHdr(), { frames });
  return Object.assign(new Model(), { name, type: mod_alias, cache: { data } });
}

// cl.modelPrecache indices
export const SOLDIER = 1;
export const BARREL = 2;
export const PLAYER = 3;
export const EYES = 4;
export const DOOR = 5;
const WEAPONS = [
  "v_axe",
  "v_shot",
  "v_shot2",
  "v_nail",
  "v_nail2",
  "v_rock",
  "v_rock2",
  "v_light",
];
export const weapon = (name: string) => 10 + WEAPONS.indexOf(name);

export const client = { autoFireRules: () => quakeAutoFireRules };
export const fire = (inGame = true) => touchAimFrame(inGame, client);

export interface Thing {
  model: number;
  x: number;
  solid?: number;
  frame?: number;
}

let sequence = 0;

/** Puts `things` in the current snapshot, as entities 3 up */
export function snapshot(...things: Thing[]) {
  const seq = clGetValidSequence();
  const frame = clGetEntityFrame(seq);
  frame.invalid = false;
  frame.packetEntities.numEntities = things.length;
  things.forEach((thing, i) => {
    const state = new EntityState();
    // past the players, which are entities 1 and 2
    state.number = 3 + i;
    state.modelindex = thing.model;
    state.solid = thing.solid ?? PS_BOX;
    state.frame = thing.frame ?? 0;
    state.skin = 0;
    state.mins.set([-16, -16, -24]);
    state.maxs.set([16, 16, 40]);
    frame.packetEntities.store(i, state);
    clEntities[3 + i].origin.set(
      state.solid === PS_BSP ? [0, 0, 0] : [
        thing.x,
        0,
        0,
      ],
    );
  });
}

/** Another player in slot 1, at x = 100 */
export function otherPlayer(colors: number, flags = 0, model = PLAYER) {
  cl.scores[1].colors = colors;
  clEntities[2].origin.set([100, 0, 0]);
  clSetPlayerInfo(
    1,
    [100, 0, 0],
    [0, 0, 0],
    0,
    flags,
    0,
    0,
    0,
    0,
    null,
    model,
    0,
  );
}

/**
 * A touch player at the origin looking along +x with a shotgun, in a world
 * with a wall at x = 2000, and touch_autofire and touch_aimslow off.
 */
export function aimScene(run: () => void) {
  const saved = {
    state: cls.state,
    signon: cls.signon,
    demo: cls.demoplayback,
    stats: cl.stats.slice(),
    models: cl.modelPrecache.slice(0, 20),
    scores: cl.scores,
    maxclients: cl.maxclients,
    touch: touchArea.active,
    seq: clGetValidSequence(),
  };
  try {
    cls.state = ca_connected;
    cls.signon = SIGNONS;
    cls.demoplayback = false;
    cl.stats[STAT_HEALTH] = 100;
    cl.stats[STAT_WEAPON] = weapon("v_shot");
    cl.intermission = 0;
    cl.paused = 0;
    cl.inwater = false;
    cl.viewentity = cl.playerentity = 1;
    cl.viewheight = 22;
    cl.viewangles.fill(0);
    cl.gametype = GAME_COOP;
    cl.maxclients = 1;
    cl.scores = [new Scoreboard(), new Scoreboard()];
    cl.time = 10;
    cl.worldmodel = brushModel(2000);
    cl.modelPrecache[SOLDIER] = aliasModel("progs/soldier.mdl");
    cl.modelPrecache[BARREL] = aliasModel("maps/b_explob.bsp");
    cl.modelPrecache[PLAYER] = aliasModel("progs/player.mdl");
    cl.modelPrecache[EYES] = aliasModel("progs/eyes.mdl");
    cl.modelPrecache[DOOR] = brushModel(50);
    for (const name of WEAPONS) {
      cl.modelPrecache[weapon(name)] = aliasModel(`progs/${name}.mdl`);
    }
    clEntities[1].origin.fill(0);
    clState.clPredictionActive = false;
    // a new one each time, so no player of an earlier scene is still in it
    clSetServerSequence(++sequence);
    clSetValidSequence(sequence);
    snapshot();
    touchArea.active = true;
    touch_autofire.value = 0;
    touch_aimslow.value = 0;
    run();
  } finally {
    touch_autofire.value = 0;
    touch_aimslow.value = 0;
    fire();
    touchArea.active = saved.touch;
    cls.state = saved.state;
    cls.signon = saved.signon;
    cls.demoplayback = saved.demo;
    cl.stats.set(saved.stats);
    cl.scores = saved.scores;
    cl.maxclients = saved.maxclients;
    cl.worldmodel = null;
    saved.models.forEach((model, i) => cl.modelPrecache[i] = model);
    clSetValidSequence(saved.seq);
  }
}

/** A scene's time moves past the linger */
export const later = () => cl.time += 1;
