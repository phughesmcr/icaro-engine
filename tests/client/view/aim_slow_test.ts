// aim_slow.ts: how much of a finger drag's turn is left with the crosshair on,
// near and away from a live enemy.
// @ts-nocheck: a fake world, models and snapshot

import { assertEqual, assertNear } from "../../support/assert.ts";

const {
  aimScene,
  brushModel,
  client,
  fire,
  otherPlayer,
  snapshot,
  weapon,
  BARREL,
  DOOR,
  SOLDIER,
} = await import("../../support/aim_scene.ts");
const { aimSlowAmount, touch_aimslow } = await import(
  "../../../src/client/view/aim_slow.ts"
);
const { touch_autofire } = await import(
  "../../../src/client/view/auto_fire.ts"
);
const { touchAimFrame } = await import(
  "../../../src/client/view/touch_aim.ts"
);
const { cl } = await import("../../../src/client/session.ts");
const { touchArea } = await import("../../../src/platform/ports/touch_port.ts");
const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
const { PS_BSP, GAME_DEATHMATCH } = await import(
  "../../../src/net/protocol/protocol_defs.ts"
);
const { STAT_HEALTH, STAT_WEAPON } = await import(
  "../../../src/sim/limits.ts"
);

/** The fake world with touch_aimslow 0.4, and moves long enough to settle */
const scene = (run: () => void) =>
  aimScene(() => {
    const frametime = hostTiming.hostFrametime;
    hostTiming.hostFrametime = 1;
    touch_aimslow.value = 0.4;
    try {
      run();
    } finally {
      hostTiming.hostFrametime = frametime;
    }
  });

/** The drag's look scale after a move */
function drag(): number {
  fire();
  return touchArea.dragLookScale;
}

/** Turns the view so that it passes `degrees` outside a box `x` ahead */
function aimPast(x: number, degrees: number): void {
  // the near face's corner is the edge: half a width aside, 16 units closer
  cl.viewangles[1] = Math.atan2(16, x - 16) * 180 / Math.PI + degrees;
}

Deno.test("aim slowdown is full on an enemy and eases off from its edge", () =>
  scene(() => {
    assertNear(drag(), 1, 1e-6, "nothing there");
    for (const x of [100, 1000]) {
      cl.viewangles[1] = 0;
      snapshot({ model: SOLDIER, x });
      assertNear(drag(), 0.6, 1e-6, "on it at " + x);
      aimPast(x, 2); // halfway out, near or far
      assertNear(drag(), 0.8, 0.01, "near it at " + x);
      aimPast(x, 5);
      assertNear(drag(), 1, 1e-6, "away from it at " + x);
    }
  }));

Deno.test("aim slowdown changes over time, and needs no weapon that auto-fires", () =>
  scene(() => {
    cl.stats[STAT_WEAPON] = weapon("v_rock2");
    snapshot({ model: SOLDIER, x: 100 });
    hostTiming.hostFrametime = 1 / 72;
    const first = drag();
    assertEqual(first < 1 && first > 0.8, true, "part of the way: " + first);
    for (let i = 0; i < 72; i++) drag();
    assertNear(drag(), 0.6, 1e-3);
    snapshot();
    const back = drag();
    assertEqual(back > 0.6 && back < 0.8, true, "and part back: " + back);
  }));

Deno.test("aim slowdown leaves walls, doors, corpses and teammates alone", () =>
  scene(() => {
    snapshot({ model: SOLDIER, x: 100, solid: 0 });
    assertNear(drag(), 1, 1e-6, "a corpse");
    snapshot({ model: BARREL, x: 100 });
    assertNear(drag(), 1, 1e-6, "scenery");
    snapshot({ model: SOLDIER, x: 100 }, { model: DOOR, x: 0, solid: PS_BSP });
    assertNear(drag(), 1, 1e-6, "behind a door");
    // the enemy is still there behind an explosive box, if not for the gun
    snapshot({ model: SOLDIER, x: 200 }, { model: BARREL, x: 100 });
    assertNear(drag(), 0.6, 1e-6, "behind a box");
    cl.maxclients = 2;
    snapshot({ model: SOLDIER, x: 300 });
    otherPlayer(0);
    assertNear(drag(), 1, 1e-6, "a teammate in front of a monster");
    cl.gametype = GAME_DEATHMATCH;
    otherPlayer(4);
    assertNear(drag(), 0.6, 1e-6, "a deathmatch enemy");
    cl.worldmodel = brushModel(50);
    assertNear(drag(), 1, 1e-6, "behind a wall");
  }));

Deno.test("aim slowdown is gone at once when it is off or out of play", () =>
  scene(() => {
    snapshot({ model: SOLDIER, x: 100 });
    const stops: [string, () => void, () => void][] = [
      ["off", () => touch_aimslow.value = 0, () => touch_aimslow.value = 0.4],
      ["pad or mouse", () => touchArea.active = false, () => {
        touchArea.active = true;
      }],
      ["layout editor", () => touchArea.editingLayout = true, () => {
        touchArea.editingLayout = false;
      }],
      ["intermission", () => cl.intermission = 1, () => cl.intermission = 0],
      ["dead", () => cl.stats[STAT_HEALTH] = 0, () => {
        cl.stats[STAT_HEALTH] = 100;
      }],
    ];
    hostTiming.hostFrametime = 1 / 72;
    for (const [name, stop, resume] of stops) {
      for (let i = 0; i < 20; i++) drag();
      assertEqual(touchArea.dragLookScale < 0.65, true, name + " from slow");
      stop();
      assertEqual(drag(), 1, name);
      resume();
    }
    for (let i = 0; i < 20; i++) drag();
    assertEqual(
      (touchAimFrame(false, client), touchArea.dragLookScale),
      1,
      "menu",
    );
  }));

Deno.test("aim slowdown does nothing in a game that names no rules", () =>
  scene(() => {
    snapshot({ model: SOLDIER, x: 100 });
    touchAimFrame(true, { autoFireRules: () => null });
    assertEqual(touchArea.dragLookScale, 1);
  }));

Deno.test("aim slowdown and auto-fire share a move", () =>
  scene(() => {
    touch_autofire.value = 1;
    snapshot({ model: SOLDIER, x: 100 });
    assertEqual(fire(), true);
    assertNear(touchArea.dragLookScale, 0.6, 1e-6);
  }));

Deno.test("touch_aimslow is held to 0 to 0.8", () => {
  const value = touch_aimslow.value;
  try {
    for (const [set, amount] of [[1, 0.8], [5, 0.8], [-1, 0], [NaN, 0]]) {
      touch_aimslow.value = set;
      assertEqual(aimSlowAmount(), amount, String(set));
    }
  } finally {
    touch_aimslow.value = value;
  }
});
