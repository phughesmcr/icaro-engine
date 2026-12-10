// cl_fte.ts: a whole demo with FTE protocol extensions, played on a headless
// client. fixtures/qss_midmap.dem is Quakespasm-Spiked's (4c0c55f) `record` at
// its default settings, started mid-game on LibreQuake's lq_e1m1: protocol 999
// with replacement deltas. The expected values are what QSS held when it
// played the same file.
import { assert, assertEqual, assertNear } from "../../support/assert.js";

const { headless_init, headless_frame } = await import(
  "../../../src/app/headless_host.ts"
);
const { contentGame } = await import("../../../src/app/client_games.ts");
const { clPlayDemoFromData } = await import(
  "../../../src/core/client/cl_demo.ts"
);
const { cl, cls, clEntities } = await import(
  "../../../src/core/client/client.ts"
);
const { SIGNONS } = await import("../../../src/core/host/client_host.ts");
const { STAT_AMMO, STAT_HEALTH } = await import(
  "../../../src/core/common/engine_defs.ts"
);

await headless_init(contentGame);

Deno.test("a Quakespasm-Spiked demo at its default settings plays to the end", async () => {
  const bytes = Deno.readFileSync(
    new URL("./fixtures/qss_midmap.dem", import.meta.url),
  );
  clPlayDemoFromData(bytes.slice().buffer);

  // what the last frame of playback saw; stopping clears the client
  let last = null;
  for (let i = 0; i < 2000 && cls.demoplayback; i++) {
    headless_frame();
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
  assert(last !== null, "never signed on");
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
