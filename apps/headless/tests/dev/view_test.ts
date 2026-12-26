// apps/headless/dev/view.ts: the exact view and the freeze, through the session
// runner (tools/dev/) on Icaro's base, each session in a child process. What
// the pictures differ by is measured in a browser (tools/dev/README.md).

import {
  assert,
  assertJson,
  assertRejects,
} from "../../../../tests/support/assert.ts";
import { dev_open, type DevSession } from "../../mcp/sessions.ts";
import type { DevViewResult } from "../../dev/view.ts";
import type { Entity } from "../../../../src/sim/entity_types.ts";
import { GD_BASE_MAPS } from "../../../../src/platform/deno/game_data.ts";

const view = (s: DevSession, fn: string, ...args: unknown[]) =>
  s.dev("view", fn, ...args);

interface State {
  time: number;
  oldtime: number;
  realtime: number;
  frametime: number;
  cvars: number[];
  syncbases: number;
  swapped: boolean;
}

/** What a freeze changes or a frozen draw substitutes */
function state(s: DevSession): Promise<State> {
  return s.eval(async (load) => {
    const { cl, clEntities } = await load("src/client/session.ts");
    const { hostTiming } = await load("src/sim/frame_clock.ts");
    const { cvarVariableValue } = await load("src/console/cvar.ts");
    const kept =
      ((globalThis as { __random?: () => number }).__random ??= Math.random);
    return {
      time: cl.time,
      oldtime: cl.oldtime,
      realtime: hostTiming.realtime,
      frametime: hostTiming.hostFrametime,
      cvars: ["gl_clear", "r_drawviewmodel", "con_notifytime", "scr_showfps"]
        .map(cvarVariableValue),
      syncbases: clEntities.filter((e: Entity) => e.syncbase !== 0).length,
      swapped: Math.random !== kept,
    };
  });
}

const random = (s: DevSession): Promise<number[]> =>
  s.eval(() => [Math.random(), Math.random()]);

Deno.test("dev view: the player is put at an exact view", async () => {
  const s = await dev_open({ base: "icaro" });
  try {
    await assertRejects(
      () => view(s, "set", { fov: 90 }),
      /view set refused: this process runs no server/,
      "a view before a map",
    );
    await assertRejects(
      () => view(s, "freeze", {}),
      /view freeze refused: this process runs no server/,
      "a freeze before a map",
    );
    await s.map(GD_BASE_MAPS.hub);
    await s.step({ tics: 8 });
    const refused: [arg: Record<string, unknown>, error: RegExp][] = [
      [{}, /view set wants/],
      [{ origin: [1, 2] }, /origin wants three numbers/],
      [{ angles: [0, "north", 0] }, /angles wants three numbers/],
      [{ fov: 200 }, /fov is from 10 to 170/],
    ];
    for (const [arg, error] of refused) {
      await assertRejects(
        () => view(s, "set", arg),
        error,
        JSON.stringify(arg),
      );
    }

    const start = await view(s, "set", { fov: 90 });
    const origin = [
      start.origin[0] + 16,
      start.origin[1],
      start.origin[2] + 40,
    ];
    const at: DevViewResult = await view(s, "set", {
      origin,
      angles: [20, 135, 0],
      fov: 100,
    });
    assert(
      at.origin.every((n, i) => Math.abs(n - origin[i]) <= 0.2),
      "origin " + at.origin,
    );
    assertJson([at.angles, at.fov], [[20, 135, 0], 100], "angles and fov");
    assertJson(at.eye[2] - at.origin[2], 22, "the eye above the origin");

    // noclip with no velocity: it stays
    await s.step({ tics: 72 });
    assertJson((await view(s, "set", { fov: 100 })).origin, at.origin, "stays");
    assertJson(
      await view(s, "draw"),
      { drawn: false, vieworg: null, viewangles: null },
      "nothing renders headless",
    );
    assertJson(await view(s, "thaw"), "ok", "a function returning nothing");
  } finally {
    await s.close();
  }
});

Deno.test("dev view: a freeze runs to a time with the same randoms", async () => {
  const a = await dev_open({ base: "icaro" });
  const b = await dev_open({ base: "icaro" });
  try {
    await a.map(GD_BASE_MAPS.hub);
    await b.map(GD_BASE_MAPS.hub);
    await b.step({ tics: 30 }); // as a slower load would leave it
    const before = await state(a);

    await assertRejects(
      () => view(a, "freeze", { time: before.time - 1 }),
      /time is from cl\.time/,
      "a time already past",
    );
    await assertRejects(
      () => view(a, "freeze", { seed: 1.5 }),
      /seed is a whole number/,
      "a seed",
    );
    assertJson((await state(a)).swapped, false, "refused before any change");

    const [one, two] = [
      await view(a, "freeze", { time: 4 }),
      await view(b, "freeze", { time: 4 }),
    ];
    assertJson(one.time, two.time, "the same tic");
    assert(Math.abs(one.time - 4) <= 1 / 72, "at " + one.time);
    assertJson(await random(a), await random(b), "the same randoms");

    const frozen = await state(a);
    assertJson([frozen.syncbases, frozen.swapped], [0, true], "frozen");
    await view(a, "draw");
    assertJson(await state(a), frozen, "a frozen draw puts everything back");

    await a.step({ tics: 8 });
    assert((await state(a)).time > one.time, "the game still runs");

    await view(a, "thaw");
    assertJson((await state(a)).swapped, false, "Math.random is back");

    // a guest, as a hosted room has: active, and not on the loopback socket
    await b.serverEval(async (load) => {
      const { svs } = await load("src/server/state.ts");
      svs.clients[1] ??= { ...svs.clients[0] };
      svs.clients[1].active = true;
      svs.clients[1].netconnection = null;
    });
    const calls: [fn: string, arg?: unknown][] = [
      ["set", { fov: 90 }],
      ["freeze", {}],
      ["draw"],
    ];
    for (const [fn, arg] of calls) {
      await assertRejects(
        () => view(b, fn, ...(arg === undefined ? [] : [arg])),
        new RegExp(`view ${fn} refused: client 1 is not the loopback one`),
        fn + " with a guest",
      );
    }
    await view(b, "thaw");
  } finally {
    await a.close();
    await b.close();
  }
});
