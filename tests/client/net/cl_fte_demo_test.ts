// fte.ts: a whole demo with FTE protocol extensions, played on a headless
// client. fixtures/qss_midmap.dem is Quakespasm-Spiked's (4c0c55f) `record` at
// its default settings, started mid-game on LibreQuake's lq_e1m1: protocol 999
// with replacement deltas. The expected values are what QSS held when it
// played the same file.

import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../../support/assert.ts";

const { headlessInit, headlessFrame } = await import(
  "../../../apps/headless/host.ts"
);
const { contentGame } = await import("../../../src/games/client_registry.ts");
const { clPlayDemoFromData } = await import(
  "../../../src/client/net/demo.ts"
);
const { cl, cls, clEntities } = await import(
  "../../../src/client/session.ts"
);
const { SIGNONS } = await import("../../../src/host/client_port.ts");
const { STAT_AMMO, STAT_HEALTH } = await import(
  "../../../src/sim/limits.ts"
);

await headlessInit(contentGame, { menuPorts: null });

Deno.test("a Quakespasm-Spiked demo at its default settings plays to the end", async () => {
  const bytes = Deno.readFileSync(
    new URL("./fixtures/qss_midmap.dem", import.meta.url),
  );
  clPlayDemoFromData(bytes.slice().buffer);

  // what the last frame of playback saw; stopping clears the client
  let last: {
    time: number;
    health: number;
    ammo: number;
    items: number;
    viewheight: number;
    statics: number;
    drawn: number;
    origin: number[];
    yaw: number;
  } | null = null;
  for (let i = 0; i < 2000 && cls.demoplayback; i++) {
    headlessFrame();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!cls.demoplayback || cls.signon !== SIGNONS) continue;
    let drawn = 0;
    for (let n = 1; n < cl.numEntities; n++) {
      if (clEntities[n].model !== null) drawn++;
    }
    const player = clEntities[cl.viewentity];
    last = {
      time: cl.mtime[0],
      health: cl.stats[STAT_HEALTH],
      ammo: cl.stats[STAT_AMMO],
      items: cl.items,
      viewheight: cl.viewheight,
      statics: cl.numStatics,
      drawn,
      origin: Array.from(player.msgOrigins[0]),
      yaw: player.msgAngles[0][1],
    };
  }

  assert(!cls.demoplayback, "the demo didn't end");
  assertExists(last, "never signed on");
  assertNear(last.time, 13.388, 0.001, "server time");
  assertEqual(last.health, 100, "health");
  assertEqual(last.ammo, 20, "ammo, after firing 5 shells");
  assertEqual(last.items, 4353, "items");
  assertEqual(last.viewheight, 22, "viewheight");
  assertEqual(last.statics, 32, "static entities");
  assert(last.drawn > 0, "no entity linked");
  assertNear(last.origin[0], 1000.8, 0.1, "player x");
  assertNear(last.origin[1], 1624, 0.1, "player y");
  assertNear(last.yaw, -104.3, 0.1, "player yaw");
});
