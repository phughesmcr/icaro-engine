// The local server in a real module Worker (src/app/server_worker.ts), with
// the headless host as its page (server_worker_link.ts): the page's client
// signs on to a map the Worker runs, plays, changes level, saves and loads,
// while the page's own sv never runs.

import { assert, assertEqual } from "../support/assert.js";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_server_worker,
  headless_wait_signon,
} from "../../src/app/headless_host.ts";
import { contentGame } from "../../src/app/client_games.ts";
import { Dev_WriteRefusal } from "../../src/app/dev/guard.ts";
import { cl, cls } from "../../src/core/client/client.ts";
import { SIGNONS } from "../../src/core/host/client_host.ts";
import { cbufAddText } from "../../src/core/console/cmd.ts";
import { cvarFindVar, cvarSet } from "../../src/core/console/cvar.ts";
import { localServer } from "../../src/core/host/local_server.ts";
import { Host_AutoSave } from "../../src/core/host/host_cmd.ts";
import { STAT_HEALTH } from "../../src/core/common/engine_defs.ts";
import { AUTOSAVE_META_KEY } from "../../src/platform/browser/autosave.ts";
import { sv } from "../../src/core/server/server.ts";
import { Storage_GetSetting } from "../../src/platform/ports/storage_port.ts";
import { GD_BASE_MAPS } from "../../gamedata/game_data.ts";
import { TD_WithBasePak } from "../support/test_data.js";

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs frames, with the event loop between them, until until() or max. */
async function framesUntil(until, max, what) {
  for (let i = 0; i < max; i++) {
    if (until()) return;
    headless_frame();
    await nextTask();
  }
  if (until() === false) throw new Error(what + " after " + max + " frames");
}

Deno.test("a server in a Worker runs single player for the page's client", async () => {
  await TD_WithBasePak((pak) =>
    headless_init(contentGame, { pak, server_worker: true })
  );
  const worker = headless_server_worker();
  assert(worker !== null, "no server Worker");
  try {
    await headless_map(GD_BASE_MAPS.hub, 3000);
    assertEqual(cls.signon, SIGNONS, "signed on");
    assert(sv.active === false, "the page ran the server itself");
    assert(localServer().active === true, "the page doesn't see the server");
    assertEqual(localServer().name, GD_BASE_MAPS.hub, "the server's map");
    assertEqual(localServer().activeClients, 1, "the server's players");
    assertEqual(
      cl.worldmodel.name,
      "maps/" + GD_BASE_MAPS.hub + ".bsp",
      "the client's map",
    );

    // the game runs: the server's time reaches the client
    const start = cl.mtime[0];
    await framesUntil(() => cl.mtime[0] > start + 1, 2000, "no server time");

    // a server cvar typed on the page reaches the Worker, and its broadcast
    // of the change (sv_gravity is a server cvar) reaches the client
    const gravity = cvarFindVar("sv_gravity");
    const before = gravity.string;
    try {
      cvarSet("sv_gravity", "400");
      cbufAddText("changelevel " + GD_BASE_MAPS.next + "\n");
      // the client hears of it by the server's reconnect, as a joiner does
      await framesUntil(
        () =>
          localServer().name === GD_BASE_MAPS.next &&
          cls.signon === SIGNONS &&
          cl.worldmodel !== null &&
          cl.worldmodel.name === "maps/" + GD_BASE_MAPS.next + ".bsp",
        3000,
        "the client didn't follow the changelevel",
      );
      assertEqual(
        cvarFindVar("sv_gravity").string,
        "400",
        "the page's cvar after the level change",
      );
    } finally {
      cvarSet("sv_gravity", before);
    }

    // save: the Worker writes the slot, the page keeps it
    cbufAddText("save sw_test\n");
    await framesUntil(
      () => Storage_GetSetting("quake_save_sw_test") !== null,
      2000,
      "no save",
    );
    const saved = Storage_GetSetting("quake_save_sw_test");
    assert(saved.includes(GD_BASE_MAPS.next), "the save's map");

    // load it back from the hub
    await headless_map(GD_BASE_MAPS.hub, 3000);
    assertEqual(localServer().name, GD_BASE_MAPS.hub, "back on the hub");
    const spawnCount = localServer().spawnCount;
    cbufAddText("load sw_test\n");
    await framesUntil(
      () => localServer().spawnCount !== spawnCount,
      2000,
      "no load",
    );
    await headless_wait_signon(3000);
    assertEqual(localServer().name, GD_BASE_MAPS.next, "the loaded map");
    assertEqual(
      cl.worldmodel.name,
      "maps/" + GD_BASE_MAPS.next + ".bsp",
      "the client's loaded map",
    );

    // restart with sv_autoload 3: the Worker loads the last save itself, and
    // the client, still connected, follows its reconnect
    const loaded = localServer().spawnCount;
    const autoload = cvarFindVar("sv_autoload").string;
    try {
      cvarSet("sv_autoload", "3");
      cbufAddText("restart\n");
      await framesUntil(
        () =>
          localServer().spawnCount !== loaded && cls.signon === SIGNONS &&
          cl.stats[STAT_HEALTH] > 0,
        3000,
        "no restart",
      );
    } finally {
      cvarSet("sv_autoload", autoload);
    }
    assertEqual(localServer().name, GD_BASE_MAPS.next, "the restarted map");

    // the page's hide autosave: the Worker saves, the page keeps the record
    assertEqual(
      Storage_GetSetting(AUTOSAVE_META_KEY),
      null,
      "a record already",
    );
    // the restart wait can end on the old signon, before the client follows
    // the reconnect, and Host_AutoSave asks nothing until it is signed on
    let frame = 0;
    await framesUntil(
      () => {
        if (frame++ % 20 === 0 && cls.signon === SIGNONS) Host_AutoSave();
        return Storage_GetSetting(AUTOSAVE_META_KEY) !== null;
      },
      1000,
      "no autosave record",
    );
    assert(
      Storage_GetSetting("quake_save_autosave") !== null,
      "no autosave slot",
    );

    // The dev functions write the server's state in this page: they point
    // at ?serverworker=0
    const refusal = Dev_WriteRefusal();
    assert(
      refusal !== null && refusal.includes("?serverworker=0"),
      "dev write in Worker mode: " + refusal,
    );

    // maxplayers reaches the Worker, whose running server refuses it, as C's
    cbufAddText("maxplayers 4\n");
    for (let i = 0; i < 20; i++) {
      headless_frame();
      await nextTask();
    }
    assertEqual(localServer().maxClients, 1, "not while a server runs");

    // a missing map leaves the game running
    cbufAddText("map sw_no_such_map\n");
    for (let i = 0; i < 100; i++) {
      headless_frame();
      await nextTask();
    }
    assertEqual(localServer().name, GD_BASE_MAPS.next, "still running");
    assertEqual(cls.signon, SIGNONS, "still signed on");

    // record <name> <map>: the map starts in the Worker, the page records
    // from the connect that follows, and plays the demo back
    cbufAddText("record sw_demo " + GD_BASE_MAPS.hub + "\n");
    await framesUntil(
      () =>
        localServer().name === GD_BASE_MAPS.hub && cls.signon === SIGNONS &&
        cls.demorecording === true,
      3000,
      "no recording",
    );
    for (let i = 0; i < 36; i++) {
      headless_frame();
      await nextTask();
    }
    cbufAddText("stop\n");
    headless_frame();
    assert(cls.demorecording === false, "still recording");
    cbufAddText("disconnect\n");
    headless_frame();
    cbufAddText("playdemo sw_demo\n");
    headless_frame();
    assert(cls.demoplayback === true, "the demo was not found");
    await headless_wait_signon(3000);
    assertEqual(
      cl.worldmodel.name,
      "maps/" + GD_BASE_MAPS.hub + ".bsp",
      "the demo's map",
    );
    cbufAddText("disconnect\n");
    headless_frame();
    await headless_map(GD_BASE_MAPS.hub, 3000);

    // disconnect ends the Worker's game
    cbufAddText("disconnect\n");
    headless_frame();
    assert(localServer().active === false, "disconnect left it running");
    await framesUntil(() => cls.signon === 0, 10, "still signed on");
  } finally {
    worker.stop();
  }
});
