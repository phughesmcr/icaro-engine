// auto_fire.ts and games/quake/auto_fire_rules.ts: when touch_autofire holds
// attack, with which weapons, and at whom.

import { assertEqual } from "../../support/assert.ts";
import { fakeNetDriver } from "../../support/fake_net_driver.ts";
import { makeSocket } from "../../support/make_socket.ts";

const {
  aimScene,
  brushModel,
  fire,
  later,
  otherPlayer,
  snapshot,
  weapon,
  BARREL,
  DOOR,
  EYES,
  SOLDIER,
} = await import("../../support/aim_scene.ts");
const { touch_autofire } = await import(
  "../../../src/client/view/auto_fire.ts"
);
const { touchAimFrame } = await import(
  "../../../src/client/view/touch_aim.ts"
);
const { cl, cls, Usercmd } = await import("../../../src/client/session.ts");
const { clState } = await import("../../../src/client/client_state.ts");
const { clSendMove, inAttack } = await import("../../../src/client/input.ts");
const { touchArea } = await import("../../../src/platform/ports/touch_port.ts");
const { MAX_NET_DRIVERS, netDrivers } = await import(
  "../../../src/net/socket.ts"
);
const { GAME_COOP, GAME_DEATHMATCH, PF_DEAD, PS_BSP } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { CONTENTS_WATER } = await import("../../../src/sim/model/bspfile.ts");
const { STAT_HEALTH, STAT_WEAPON } = await import(
  "../../../src/sim/limits.ts"
);

/** The fake world with touch_autofire on */
const scene = (run: () => void) =>
  aimScene(() => {
    touch_autofire.value = 1;
    run();
  });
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
    assertEqual(touchAimFrame(true, { autoFireRules: () => null }), false);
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
      clSendMove(new Usercmd());
      return buttons & 1;
    };
    try {
      netDrivers[driver] = fakeNetDriver({
        sendUnreliableMessage: () => 1,
      });
      cls.netcon = makeSocket({ driver });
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
