// The local server in a real module Worker (apps/web/src/server_worker.ts), with
// the headless host as its page (server_worker_link.ts): the page's client
// signs on to a map the Worker runs, plays, changes level, saves and loads,
// while the page's own sv never runs.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import { saveDecode } from "../../../src/platform/save_store.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
  headlessWaitSignon,
} from "../../headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { devWriteRefusal } from "../../headless/dev/guard.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { clientHostState, SIGNONS } from "../../../src/host/client_port.ts";
import { clrPhase, clrRemember } from "../../../src/client/net/reconnect.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { cbufAddText, cbufExecute } from "../../../src/console/cmd.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSet,
} from "../../../src/console/cvar.ts";
import { localServer } from "../../../src/host/local_server.ts";
import { hostAutoSave } from "../../../src/host/commands/save_page.ts";
import { STAT_HEALTH } from "../../../src/sim/limits.ts";
import { hostState } from "../../../src/host/host_state.ts";
import { storageListSettingKeys } from "../../../src/platform/ports/storage_port.ts";
import { TD_BasePakBytes } from "../../../tests/support/test_data.ts";
import {
  autosaveMetaKey,
  autosaveParseMeta,
} from "../../../src/platform/browser/autosave.ts";
import { sv } from "../../../src/server/state.ts";
import { r_showbboxes } from "../../../src/render/frontend/debug_view.ts";
import {
  storageGetSetting,
  storageSetSetting,
} from "../../../src/platform/ports/storage_port.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../../tests/support/test_data.ts";

import { qcServices } from "../../../src/games/shared/qc_services.ts";
import { mNewGame } from "../../../src/ui/menu/main.ts";
import { mKeydown } from "../../../src/ui/menu/dispatch.ts";
import { K_ENTER } from "../../../src/platform/key_codes.ts";

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

async function frames(count) {
  for (let i = 0; i < count; i++) {
    headlessFrame();
    await nextTask();
  }
}

/**
 * A QuakeSpasm .vis file for a base map: the map's own leafs and visibility,
 * with a byte added to the visibility so a load that took it shows.
 */
function externalVis(map) {
  const pak = TD_BasePakBytes();
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const text = (ofs, len) =>
    new TextDecoder().decode(pak.subarray(ofs, ofs + len)).split("\0")[0];
  const dir = view.getInt32(4, true);
  let bsp = null;
  for (let at = dir; at < dir + view.getInt32(8, true); at += 64) {
    if (text(at, 56) !== "maps/" + map + ".bsp") continue;
    const start = view.getInt32(at + 56, true);
    bsp = pak.slice(start, start + view.getInt32(at + 60, true));
  }
  assert(bsp !== null, "no " + map + " in the base pak");
  const header = new DataView(bsp.buffer);
  const lump = (i) => {
    const start = header.getInt32(4 + i * 8, true);
    return bsp.subarray(start, start + header.getInt32(8 + i * 8, true));
  };
  const visibility = lump(4);
  const leafs = lump(10);
  const length = visibility.length + 1;

  // vispatch_t: char mapname[32], int filelen, then the two sized blocks
  const body = 4 + length + 4 + leafs.length;
  const file = new Uint8Array(36 + body);
  const out = new DataView(file.buffer);
  file.set(new TextEncoder().encode(map + ".bsp"));
  out.setInt32(32, body, true);
  out.setInt32(36, length, true);
  file.set(visibility, 40);
  out.setInt32(40 + length, leafs.length, true);
  file.set(leafs, 44 + length);
  return { file, length };
}

/** Runs frames, with the event loop between them, until until() or max. */
async function framesUntil(until, max, what) {
  for (let i = 0; i < max; i++) {
    if (until()) return;
    headlessFrame();
    await nextTask();
  }
  if (until() === false) throw new Error(what + " after " + max + " frames");
}

// as the renderer does on a page, before the Worker is sent the cvars
cvarRegisterVariable(r_showbboxes);

Deno.test("a server in a Worker runs single player for the page's client", async () => {
  // an external .vis for the map changelevel goes to, which the page reads
  // only if it knows that map is its server's world
  const gameDir = await Deno.makeTempDir({ prefix: "icaro-worker-test-" });
  const vis = externalVis(GD_BASE_MAPS.next);
  await Deno.mkdir(gameDir + "/maps");
  await Deno.writeFile(
    gameDir + "/maps/" + GD_BASE_MAPS.next + ".vis",
    vis.file,
  );
  globalThis.addEventListener(
    "unload",
    () => Deno.removeSync(gameDir, { recursive: true }),
  );
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, {
      pak,
      pakSequence: true, // as a page mounts id1, so the game directory is one
      gameDirs: [gameDir],
      serverWorker: true,
      menuPorts: null,
    })
  );
  const worker = headlessServerWorker();
  assert(worker !== null, "no server Worker");
  {
    await headlessMap(GD_BASE_MAPS.hub, 3000);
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
        cl.worldmodel.visdata.length,
        vis.length,
        "the page's copy of the server's world didn't take the .vis",
      );
      assertEqual(
        cvarFindVar("sv_gravity").string,
        "400",
        "the page's cvar after the level change",
      );
    } finally {
      cvarSet("sv_gravity", before);
    }

    // a max_edicts change prints its notice once: the page prints it, and the
    // Worker, which gets the mirrored value, doesn't send a second
    const notices = [];
    conSetPrintFunctions((fmt, ...args) => notices.push(fmt), () => {});
    const edicts = cvarFindVar("max_edicts").string;
    try {
      cvarSet("max_edicts", "9000");
      await framesUntil(
        () => false,
        300,
        "",
      ).catch(() => {});
    } finally {
      conSetPrintFunctions(null, null);
      cvarSet("max_edicts", edicts);
    }
    assertEqual(
      notices.filter((n) => n.includes("max_edicts")).length,
      1,
      "the max_edicts notice",
    );

    // save: the Worker writes the slot, the page keeps it
    // id1's save of the same slot is another game directory's
    storageSetSetting("quake_save_sw_test", "id1's");
    // (the Worker's and the page's hostInit name it from their mounts)
    const dir = gameDir.split(/[\\/]/).pop().toLowerCase();
    const slot = "quake_save:" + dir + ":sw_test";
    cbufAddText("save sw_test\n");
    await framesUntil(
      () =>
        storageGetSetting(slot) !== null ||
        storageGetSetting("quake_save_sw_test") !== "id1's",
      2000,
      "no save",
    );
    assertEqual(storageGetSetting("quake_save_sw_test"), "id1's", "id1's slot");
    const saved = storageGetSetting(slot);
    assert(
      saveDecode(saved).includes("\n" + GD_BASE_MAPS.next + "\n"),
      "the save's map",
    );

    // load it back from the hub
    await headlessMap(GD_BASE_MAPS.hub, 3000);
    assertEqual(localServer().name, GD_BASE_MAPS.hub, "back on the hub");
    const spawnCount = localServer().spawnCount;
    cbufAddText("load sw_test\n");
    await framesUntil(
      () => localServer().spawnCount !== spawnCount,
      2000,
      "no load",
    );
    await headlessWaitSignon(3000);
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
      storageGetSetting(autosaveMetaKey()),
      null,
      "a record already",
    );
    // the restart wait can end on the old signon, before the client follows
    // the reconnect, and hostAutoSave asks nothing until it is signed on
    let frame = 0;
    await framesUntil(
      () => {
        if (frame++ % 20 === 0 && cls.signon === SIGNONS) hostAutoSave();
        // the event's own record may name an older save until the slot's comes
        const record = storageGetSetting(autosaveMetaKey());
        return autosaveParseMeta(record, Date.now())?.slot === "autosave";
      },
      1000,
      "no autosave record",
    );
    assert(
      storageGetSetting("quake_save:" + dir + ":autosave") !== null,
      "no autosave slot",
    );

    // The dev functions need a harness linked to the Worker: they point at
    // ?agent
    const refusal = devWriteRefusal();
    assert(
      refusal !== null && refusal.includes("?agent"),
      "dev write in Worker mode: " + refusal,
    );

    // maxplayers reaches the Worker, whose running server refuses it, as C's
    cbufAddText("maxplayers 4\n");
    for (let i = 0; i < 20; i++) {
      headlessFrame();
      await nextTask();
    }
    assertEqual(localServer().maxClients, 1, "not while a server runs");

    // a missing map leaves the game running
    cbufAddText("map sw_no_such_map\n");
    for (let i = 0; i < 100; i++) {
      headlessFrame();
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
      headlessFrame();
      await nextTask();
    }
    cbufAddText("stop\n");
    headlessFrame();
    assert(cls.demorecording === false, "still recording");
    cbufAddText("disconnect\n");
    headlessFrame();
    cbufAddText("playdemo sw_demo\n");
    headlessFrame();
    assert(cls.demoplayback === true, "the demo was not found");
    await headlessWaitSignon(3000);
    assertEqual(
      cl.worldmodel.name,
      "maps/" + GD_BASE_MAPS.hub + ".bsp",
      "the demo's map",
    );
    cbufAddText("disconnect\n");
    headlessFrame();
    await headlessMap(GD_BASE_MAPS.hub, 3000);

    // disconnect ends the Worker's game
    cbufAddText("disconnect\n");
    headlessFrame();
    assert(localServer().active === false, "disconnect left it running");
    await framesUntil(() => cls.signon === 0, 10, "still signed on");
  }
});

// runs after the test above, on the host and Worker it started
Deno.test("reconnect joins the local game again, and a level change signs on once", async () => {
  // the signon drops, and comes back on the level the server was running
  const rejoin = async (map) => {
    const spawns = localServer().spawnCount;
    const time = cl.mtime[0];
    const health = cl.stats[STAT_HEALTH];
    assert(health > 0, "the player is dead");
    cbufAddText("reconnect\n");
    headlessFrame();
    assert(cls.signon !== SIGNONS, "still signed on");
    await headlessWaitSignon(1000);
    await framesUntil(() => cl.mtime[0] > time, 100, "the time went back");
    assertEqual(cl.worldmodel.name, "maps/" + map + ".bsp", "the level");
    assertEqual(localServer().spawnCount, spawns, "the level started again");
    assertEqual(cl.stats[STAT_HEALTH], health, "the player's health");
    // and only once
    for (let i = 0; i < 50; i++) {
      await frames(1);
      assertEqual(cls.signon, SIGNONS, "signed on twice");
    }
  };

  await headlessMap(GD_BASE_MAPS.hub, 3000);
  await frames(50);
  await rejoin(GD_BASE_MAPS.hub);
  await rejoin(GD_BASE_MAPS.hub);

  // the server's own "reconnect" isn't another one
  const spawns = localServer().spawnCount;
  cbufAddText("changelevel " + GD_BASE_MAPS.next + "\n");
  await framesUntil(
    () => localServer().spawnCount !== spawns && cls.signon !== SIGNONS,
    2000,
    "no level change",
  );
  await headlessWaitSignon(3000);
  for (let i = 0; i < 50; i++) {
    await frames(1);
    assertEqual(cls.signon, SIGNONS, "signed on twice");
  }
  await rejoin(GD_BASE_MAPS.next);

  // a loaded game's player stays as it was
  cbufAddText("save sw_rejoin\n");
  await framesUntil(
    () => storageListSettingKeys().some((key) => key.includes("sw_rejoin")),
    500,
    "not saved",
  );
  cbufAddText("load sw_rejoin\n");
  await framesUntil(() => cls.signon !== SIGNONS, 2000, "no load");
  await headlessWaitSignon(3000);
  await frames(50);
  await rejoin(GD_BASE_MAPS.next);

  cbufAddText("disconnect\n");
  headlessFrame();
});

// runs after the test above, on the host and Worker it started
Deno.test("a game the player leaves before it has spawned doesn't start", async () => {
  const map = "map " + GD_BASE_MAPS.hub + "\n";
  const quit = () => {
    cbufExecute(); // the map, when it was queued in this frame
    cbufAddText("menu_quit\n");
    cbufExecute();
    mKeydown(121); // y
  };
  const type = (text) => () => cbufAddText(text);
  for (
    const [name, leave] of [
      ["disconnect", type("disconnect\n")],
      ["connect", type('connect "wts://nowhere.test/x"\n')],
      ["quit", quit],
    ]
  ) {
    // in the map's own frame, and in a later one
    for (const wait of [0, 1]) {
      const what = name + " after " + wait + " frames";
      cbufAddText(map);
      if (wait > 0) await frames(wait);
      assert(localServer().active === false, what + ": spawned too soon");
      leave();
      for (let i = 0; i < 100; i++) {
        await frames(1);
        assert(localServer().active === false, what + ": the server runs");
        assert(cls.signon === 0, what + ": pulled back");
      }
    }
  }
  // the one asked for last does, alone
  const spawns = localServer().spawnCount;
  cbufAddText(map + "disconnect\n" + map + map);
  await framesUntil(() => cls.signon === SIGNONS, 3000, "no game");
  assertEqual(localServer().spawnCount, spawns + 1, "games spawned");
  cbufAddText("disconnect\n");
  await frames(2);
});

// runs after the test above, on the host and Worker it started
Deno.test("a game started from a menu over one still starting has its own player count", async () => {
  const services = { ...qcServices };
  const client = clientHostState.host;
  const { onServerShutdown } = client;
  let roomCancelled = false;
  let roomSpawns = 0; // rtc_lobby.ts lists the room once this rises by one
  const hostRoom = () => {
    cbufAddText("menu_gameoptions\n");
    cbufExecute();
    mKeydown(K_ENTER);
  };
  try {
    client.onServerShutdown = (spawnDropped) => {
      if (spawnDropped === true) roomCancelled = true;
    };
    Object.assign(qcServices, {
      netCanHostInBrowser: () => true,
      netLobbyServer: () => "wss://lobby.test",
      netHostRoom: (_config, spawnCount) => {
        roomCancelled = false;
        roomSpawns = spawnCount + 1;
        return new Promise(() => {});
      },
    });
    for (
      const [first, start, players] of [[4, mNewGame, 1], [1, hostRoom, 4]]
    ) {
      // at once, and after the Worker has run the first map (the page, held
      // here, hasn't been told)
      for (const ms of [0, 200]) {
        const what = players + " players over " + first + ", " + ms + " ms";
        cbufAddText(
          "maxplayers " + first + "\nmap " + GD_BASE_MAPS.next + "\n",
        );
        headlessFrame();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
        start();
        await framesUntil(
          () => cls.signon === SIGNONS,
          3000,
          what + ": no game",
        );
        assertEqual(localServer().name, GD_BASE_MAPS.hub, what + ": the map");
        assertEqual(localServer().maxClients, players, what);
        if (start === hostRoom) {
          assert(!roomCancelled, what + ": cancelled");
          assertEqual(localServer().spawnCount, roomSpawns, what + ": spawns");
        }
        cbufAddText("disconnect\n");
        await frames(5);
      }
    }
  } finally {
    Object.assign(qcServices, services);
    client.onServerShutdown = onServerShutdown;
    cbufAddText("maxplayers 1\n");
    await frames(2);
  }
});

// runs after the test above, on the host and Worker it started
Deno.test("reconnect keeps a pause, and works before the first update", async () => {
  const signOnTo = (signon) =>
    framesUntil(() => cls.signon === signon, 1000, "not at signon " + signon);
  const rejoin = async () => {
    cbufAddText("reconnect\n");
    headlessFrame();
    assertEqual(cls.signon, 0, "the signon didn't start again");
    await headlessWaitSignon(1000);
  };
  await headlessMap(GD_BASE_MAPS.hub, 3000);
  await frames(50);

  // the rest of the signon is on its way, and still counts
  for (const signon of [1, 2]) {
    for (const extra of [0, 1]) {
      cbufAddText("reconnect\n");
      headlessFrame();
      await signOnTo(signon);
      await frames(extra);
      cbufAddText("reconnect\n");
      headlessFrame();
      await headlessWaitSignon(1000);
      await frames(20);
      assertEqual(cls.signon, SIGNONS, "signed on again, from " + signon);
    }
  }
  // its begin is on the way, or has just arrived
  for (const extra of [0, 1, 2]) {
    cbufAddText("reconnect\n");
    headlessFrame();
    await signOnTo(SIGNONS - 1);
    await frames(extra);
    await rejoin();
    await frames(20);
    assertEqual(cls.signon, SIGNONS, "signed on again, " + extra);
  }
  // and at a new level
  cbufAddText("map " + GD_BASE_MAPS.next + "\n");
  headlessFrame();
  await signOnTo(SIGNONS - 1);
  await rejoin();

  // while the Worker loads a level, the last remote server isn't joined
  cbufAddText("map " + GD_BASE_MAPS.hub + "\n");
  headlessFrame();
  assertEqual(localServer().active, false, "already loaded");
  clrRemember("ws://127.0.0.1:1/");
  cbufAddText("reconnect\n");
  headlessFrame();
  assertEqual(clrPhase(), "idle", "the game was left");
  await signOnTo(SIGNONS);
  assertEqual(cl.worldmodel.name, "maps/" + GD_BASE_MAPS.hub + ".bsp", "level");

  cbufAddText("pause\n");
  await framesUntil(() => cl.paused === 1, 200, "not paused");
  await rejoin();
  assertEqual(cl.paused, 1, "the page lost the pause");
  const time = cl.mtime[0];
  cbufAddText("pause\n");
  await framesUntil(
    () => cl.paused === 0 && cl.mtime[0] > time,
    500,
    "not resumed",
  );

  cbufAddText("disconnect\n");
  headlessFrame();
});

Deno.test("pause, autosave, noclip, boxes and startdemos with the server in a Worker", async () => {
  const worker = headlessServerWorker();
  try {
    await headlessMap(GD_BASE_MAPS.hub, 3000);

    // pause stops the Worker's time and says so to the client
    cbufAddText("pause\n");
    await framesUntil(() => cl.paused === 1, 200, "not paused");
    await frames(20);
    const pausedAt = cl.mtime[0];
    await frames(100);
    assertEqual(cl.mtime[0], pausedAt, "the server ran while paused");
    cbufAddText("pause\n");
    await framesUntil(
      () => cl.paused === 0 && cl.mtime[0] > pausedAt + 0.5,
      500,
      "not resumed",
    );

    // the periodic autosave is made in the Worker and stored by the page
    const autosaves = () =>
      storageListSettingKeys().filter((key) => key.includes("autosave/"));
    assertEqual(autosaves().length, 0, "a periodic autosave already");
    const interval = cvarFindVar("sv_autosave_interval").string;
    try {
      cvarSet("sv_autosave_interval", "1");
      await framesUntil(
        () => autosaves().length > 0,
        2000,
        "no periodic autosave",
      );
    } finally {
      cvarSet("sv_autosave_interval", interval);
    }
    assert(
      saveDecode(storageGetSetting(autosaves()[0]))
        .includes("\n" + GD_BASE_MAPS.hub + "\n"),
      "the autosave's map",
    );

    // noclip_anglehack reaches the page, again after a level change
    cbufAddText("noclip 1\n");
    await framesUntil(
      () => hostState.noclipAnglehack === true,
      200,
      "no noclip on the page",
    );
    cbufAddText("changelevel " + GD_BASE_MAPS.next + "\n");
    await framesUntil(
      () =>
        // the name comes ahead of the reconnect: the world says the client
        // is on the new map
        cl.worldmodel?.name === "maps/" + GD_BASE_MAPS.next + ".bsp" &&
        cls.signon === SIGNONS && hostState.noclipAnglehack === false,
      3000,
      "noclip kept through the level change",
    );
    cbufAddText("noclip 1\n");
    await framesUntil(
      () => hostState.noclipAnglehack === true,
      200,
      "no noclip after the level change",
    );
    cbufAddText("noclip 0\n");
    await framesUntil(
      () => hostState.noclipAnglehack === false,
      200,
      "noclip still on",
    );

    // r_showbboxes: the server's edicts reach the view the renderer draws
    const view = worker.debugView;
    assertEqual(view.active(), false, "boxes with r_showbboxes 0");
    cbufAddText("r_showbboxes 1\n");
    await framesUntil(() => view.active() === true, 200, "no boxes");
    assert(view.numEdicts() > 1, "no edicts");
    const player = view.player();
    assert(player !== null && player === view.edict(1), "no player");
    const origin = clEntities[cl.viewentity].origin;
    for (let i = 0; i < 3; i++) {
      assert(
        Math.abs(player.v.origin[i] - origin[i]) < 1,
        "the player's box is elsewhere",
      );
    }
    assert(player.v.maxs[2] > player.v.mins[2], "an empty box");
    assertEqual(view.fatPVS(origin).length, 0, "a PVS in mode 1");
    // mode 2 hides what is out of sight, by the server's fat PVS
    cbufAddText("r_showbboxes 2\n");
    await framesUntil(() => view.fatPVS(origin).length > 0, 200, "no PVS");
    cbufAddText("r_showbboxes 0\n");

    // startdemos while the Worker's server runs starts no demo loop
    cls.demonum = 0;
    cbufAddText("startdemos sw_demo\n");
    await frames(5);
    assertEqual(cls.demonum, -1, "the demo loop started over the game");
    assert(cls.demoplayback === false, "a demo is playing");
  } finally {
    cbufAddText("disconnect\n");
    headlessFrame();
    worker.stop();
  }
});
