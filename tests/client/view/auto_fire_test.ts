// auto_fire.ts and games/quake/auto_fire_rules.ts: when touch_autofire holds
// attack, with which weapons, and at whom.
// @ts-nocheck: a fake world, models and snapshot

import { assertEqual } from "../../support/assert.ts";
import { makeHull } from "../../support/hull.ts";

await import("../../support/server_calls.ts");
await import("../../support/client_calls.ts");

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { autoFireFrame, touch_autofire } = await import(
  "../../../src/client/view/auto_fire.ts"
);
const { quakeAutoFireRules } = await import(
  "../../../src/games/quake/auto_fire_rules.ts"
);
const { cl, clEntities, cls } = await import("../../../src/client/session.ts");
const { clState } = await import("../../../src/client/client_state.ts");
const { clSendMove, inAttack } = await import("../../../src/client/input.ts");
const {
  clGetEntityFrame,
  clGetValidSequence,
  clSetPlayerInfo,
  clSetServerSequence,
  clSetValidSequence,
} = await import("../../../src/client/predict/prediction.ts");
const { touchArea } = await import("../../../src/platform/ports/touch_port.ts");
const { MAX_NET_DRIVERS, netDrivers } = await import(
  "../../../src/net/socket.ts"
);
const { ca_connected, SIGNONS } = await import(
  "../../../src/host/client_port.ts"
);
const {
  GAME_COOP,
  GAME_DEATHMATCH,
  PF_DEAD,
  PS_BOX,
  PS_BSP,
} = await import("../../../src/net/protocol/protocol_defs.ts");
const { CONTENTS_EMPTY, CONTENTS_SOLID, CONTENTS_WATER } = await import(
  "../../../src/sim/model/bspfile.ts"
);
const { STAT_HEALTH, STAT_WEAPON } = await import(
  "../../../src/sim/limits.ts"
);
const { mod_alias, mod_brush } = await import(
  "../../../src/sim/model/types.ts"
);

/** A model whose space past x = `wall` is solid */
function brushModel(wall: number, contents = CONTENTS_EMPTY) {
  return {
    name: "maps/test.bsp",
    type: mod_brush,
    nodes: [{ contents }],
    hulls: [makeHull({
      firstclipnode: 0,
      lastclipnode: 0,
      planes: [{ type: 0, normal: new Float32Array([1, 0, 0]), dist: wall }],
      clipnodes: [{
        planenum: 0,
        children: [CONTENTS_SOLID, CONTENTS_EMPTY],
      }],
    })],
  };
}

function aliasModel(name: string) {
  return {
    name,
    type: mod_alias,
    cache: { data: { frames: [{ name: "stand1" }, { name: "death3" }] } },
  };
}

// cl.modelPrecache indices
const SOLDIER = 1;
const BARREL = 2;
const PLAYER = 3;
const EYES = 4;
const DOOR = 5;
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
const weapon = (name: string) => 10 + WEAPONS.indexOf(name);

const client = { autoFireRules: () => quakeAutoFireRules };
const fire = (inGame = true) => autoFireFrame(inGame, client);

interface Thing {
  model: number;
  x: number;
  solid?: number;
  frame?: number;
}

let sequence = 0;

/** Puts `things` in the current snapshot, as entities 3 up */
function snapshot(...things: Thing[]) {
  const seq = clGetValidSequence();
  const frame = clGetEntityFrame(seq);
  frame.invalid = false;
  frame.packetEntities.numEntities = things.length;
  things.forEach((thing, i) => {
    const state = frame.packetEntities.state(i);
    // past the players, which are entities 1 and 2
    state.number = 3 + i;
    state.modelindex = thing.model;
    state.solid = thing.solid ?? PS_BOX;
    state.frame = thing.frame ?? 0;
    state.skin = 0;
    state.mins.set([-16, -16, -24]);
    state.maxs.set([16, 16, 40]);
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
function otherPlayer(colors: number, flags = 0, model = PLAYER) {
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
 * with a wall at x = 2000, and touch_autofire on.
 */
function scene(run: () => void) {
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
    cl.scores = [{ colors: 0 }, { colors: 0 }];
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
    touch_autofire.value = 1;
    run();
  } finally {
    touch_autofire.value = 0;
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
const later = () => cl.time += 1;

Deno.test("auto-fire fires at a live monster under the crosshair", () =>
  scene(() => {
    assertEqual(fire(), false, "nothing there");
    snapshot({ model: SOLDIER, x: 100 });
    assertEqual(fire(), true);
    cl.viewangles[1] = 45;
    later();
    assertEqual(fire(), false, "looking past it");
  }));

Deno.test("auto-fire leaves corpses, scenery and what is behind walls", () =>
  scene(() => {
    // SOLID_NOT: a corpse, a downed zombie, a pickup
    snapshot({ model: SOLDIER, x: 100, solid: 0 });
    assertEqual(fire(), false, "a corpse");
    snapshot({ model: SOLDIER, x: 100, frame: 1 });
    assertEqual(fire(), false, "still solid, but dying");
    snapshot({ model: BARREL, x: 100 });
    assertEqual(fire(), false, "an explosive box");
    snapshot({ model: SOLDIER, x: 200 }, { model: BARREL, x: 100 });
    assertEqual(fire(), false, "a monster behind a box");
    snapshot({ model: SOLDIER, x: 100 }, { model: DOOR, x: 0, solid: PS_BSP });
    assertEqual(fire(), false, "a monster behind a door");
    cl.worldmodel = brushModel(50);
    snapshot({ model: SOLDIER, x: 100 });
    assertEqual(fire(), false, "a monster behind a wall");
  }));

Deno.test("auto-fire goes by the weapon", () =>
  scene(() => {
    const at = (name: string, x: number) => {
      cl.stats[STAT_WEAPON] = weapon(name);
      snapshot({ model: SOLDIER, x });
      later();
      return fire();
    };
    for (const name of ["v_shot", "v_shot2", "v_nail", "v_nail2", "v_light"]) {
      assertEqual(at(name, 100), true, name);
    }
    for (const name of ["v_rock", "v_rock2"]) {
      assertEqual(at(name, 100), false, name);
    }
    assertEqual(at("v_axe", 100), false, "out of reach");
    assertEqual(at("v_axe", 70), true, "within reach");
    assertEqual(at("v_shot2", 900), false, "too far for spread");
    assertEqual(at("v_light", 900), false, "past the bolt");
    assertEqual(at("v_nail", 900), true);
  }));

Deno.test("auto-fire never discharges the lightning gun in water", () =>
  scene(() => {
    cl.stats[STAT_WEAPON] = weapon("v_light");
    snapshot({ model: SOLDIER, x: 100 });
    cl.inwater = true;
    assertEqual(fire(), false, "waist deep");
    cl.inwater = false;
    cl.worldmodel = brushModel(2000, CONTENTS_WATER);
    assertEqual(fire(), false, "feet in it");
    cl.stats[STAT_WEAPON] = weapon("v_shot");
    assertEqual(fire(), true, "a shotgun still does");
  }));

Deno.test("auto-fire shoots deathmatch enemies, never teammates or the dead", () =>
  scene(() => {
    cl.maxclients = 2;
    cl.gametype = GAME_DEATHMATCH;
    otherPlayer(4);
    assertEqual(fire(), true, "another colour");
    later();
    otherPlayer(0);
    assertEqual(fire(), false, "the same colour");
    otherPlayer(4, PF_DEAD);
    assertEqual(fire(), false, "dead");
    otherPlayer(4, 0, EYES);
    assertEqual(fire(), false, "invisible");
    cl.gametype = GAME_COOP;
    otherPlayer(4);
    assertEqual(fire(), false, "coop");
  }));

Deno.test("auto-fire stops at once when a teammate steps in front", () =>
  scene(() => {
    cl.maxclients = 2;
    snapshot({ model: SOLDIER, x: 300 });
    assertEqual(fire(), true);
    otherPlayer(0);
    assertEqual(fire(), false);
  }));

Deno.test("auto-fire lingers briefly, and lets go on everything else", () =>
  scene(() => {
    const see = () => {
      snapshot({ model: SOLDIER, x: 100 });
      assertEqual(fire(), true);
      snapshot();
    };
    see();
    cl.time += 0.05;
    assertEqual(fire(), true, "just lost");
    cl.time += 0.1;
    assertEqual(fire(), false, "gone");

    const stops: [string, () => void, () => void][] = [
      ["off", () => touch_autofire.value = 0, () => touch_autofire.value = 1],
      ["pad or mouse", () => touchArea.active = false, () => {
        touchArea.active = true;
      }],
      ["layout editor", () => touchArea.editingLayout = true, () => {
        touchArea.editingLayout = false;
      }],
      ["dead", () => cl.stats[STAT_HEALTH] = 0, () => {
        cl.stats[STAT_HEALTH] = 100;
      }],
      ["demo", () => cls.demoplayback = true, () => cls.demoplayback = false],
      ["intermission", () => cl.intermission = 1, () => cl.intermission = 0],
      ["camera", () => cl.viewentity = 5, () => cl.viewentity = 1],
    ];
    for (const [name, stop, restore] of stops) {
      see();
      stop();
      assertEqual(fire(), false, name);
      restore();
      assertEqual(fire(), false, name + " leaves no linger");
    }
    see();
    assertEqual(fire(false), false, "a menu or the console");
    see();
    cl.stats[STAT_WEAPON] = weapon("v_rock2");
    assertEqual(fire(), false, "a rocket launcher drawn");
  }));

Deno.test("auto-fire is never in a game that names no rules", () =>
  scene(() => {
    snapshot({ model: SOLDIER, x: 100 });
    assertEqual(autoFireFrame(true, { autoFireRules: () => null }), false);
  }));

Deno.test("auto-fire adds to the move's attack and leaves a held FIRE alone", () =>
  scene(() => {
    const driver = MAX_NET_DRIVERS - 1;
    const saved = {
      driver: netDrivers[driver],
      netcon: cls.netcon,
      frame: clState.csqcInputFrame,
      attack: inAttack.state,
      down: inAttack.down[0],
    };
    let buttons = 0;
    const sent = () => {
      clSendMove({ forwardmove: 0, sidemove: 0, upmove: 0 });
      return buttons & 1;
    };
    try {
      netDrivers[driver] = { sendUnreliableMessage: () => 1 };
      cls.netcon = { driver, disconnected: false, sendSequence: 0 };
      clState.csqcInputFrame = (cmd) => buttons = cmd.buttons;
      inAttack.state = 0;
      clState.clAutoFire = true;
      assertEqual(sent(), 1, "auto-fire");
      clState.clAutoFire = false;
      assertEqual(sent(), 0, "let go");
      inAttack.down[0] = 200;
      inAttack.state = 1;
      clState.clAutoFire = fire();
      assertEqual(sent(), 1, "FIRE held with nothing to shoot");
      assertEqual(inAttack.state & 1, 1);
      assertEqual(inAttack.down[0], 200);
    } finally {
      netDrivers[driver] = saved.driver;
      cls.netcon = saved.netcon;
      clState.csqcInputFrame = saved.frame;
      clState.clAutoFire = false;
      inAttack.state = saved.attack;
      inAttack.down[0] = saved.down;
    }
  }));
