// Autosave on hide (src/platform/browser/autosave.ts, host/commands/save_page.ts
// hostAutoSave and hostMaybeOfferContinue): when to save, when to offer
// Continue, and the save slot round trip on the headless host, whose server is
// in its Worker. The server's autosave and autoload are
// tests/server/autosave_test.ts.

import { saveDecode } from "../../../src/platform/save_store.ts";
import { assert, assertExists } from "../../support/assert.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import {
  conDPrintf,
  conPrintf,
  conSetAgentHook,
} from "../../../src/console/console.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
  headlessWaitSignon,
} from "../../../apps/headless/host.ts";
import {
  frames,
  framesUntil,
  framesUntilSpawn,
} from "../../support/worker_frames.ts";
import {
  type LocalServer,
  localServer,
  localServerLink,
  setLocalServerLink,
} from "../../../src/host/local_server.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { ca_connected } from "../../../src/host/client_port.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import {
  hostAutoSave,
  hostAutosaveVisible,
  hostMaybeOfferContinue,
  hostSaveForReload,
  hostSkipContinueOffer,
} from "../../../src/host/commands/save_page.ts";
import { keyEvent, keyModalActive } from "../../../src/console/keys/keys.ts";
import {
  AUTOSAVE_MAX_AGE_MS,
  AUTOSAVE_META_KEY,
  autosaveConsume,
  autosaveEncodeMeta,
  autosaveOfferDecision,
  autosaveParseMeta,
  autosaveReadMeta,
  autosaveUrlBlocksOffer,
  autosaveWriteMeta,
} from "../../../src/platform/browser/autosave.ts";
import { saveSetGameDir } from "../../../src/platform/save_names.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";

// --- pure rules ---

Deno.test("autosave: the offer is skipped for ?room=, ?connect=, ?map= and ?agent=", () => {
  assert(autosaveUrlBlocksOffer("") === false, "empty");
  assert(
    autosaveUrlBlocksOffer("?game=rogue&skill=2") === false,
    "other params",
  );
  assert(autosaveUrlBlocksOffer("?room=abc") === true, "room");
  assert(autosaveUrlBlocksOffer("?connect=a") === true, "connect");
  assert(autosaveUrlBlocksOffer("?map=e1m1&skill=1") === true, "map");
  assert(autosaveUrlBlocksOffer("?agent=lockstep") === true, "agent");
});

Deno.test("autosave: meta records expire, and bad ones are ignored", () => {
  const now = 1_000_000_000_000;
  assert(
    autosaveParseMeta(autosaveEncodeMeta(now - 1000, "e1m1"), now)?.map ===
      "e1m1",
    "fresh",
  );
  const slotOf = (meta: { slot?: unknown }) =>
    autosaveParseMeta(JSON.stringify({ t: now, map: "e1m1", ...meta }), now)
      ?.slot ?? null;
  assert(slotOf({ slot: "autosave/e1m1" }) === "autosave/e1m1", "slot");
  assert(slotOf({}) === "autosave", "a record that names no slot");
  assert(slotOf({ slot: 'x"; quit' }) === null, "a slot that ends the quotes");
  assert(slotOf({ slot: "x\nquit" }) === null, "a slot with a line break");
  assert(slotOf({ slot: 3 }) === null, "a slot that isn't text");
  assert(
    autosaveParseMeta(
      autosaveEncodeMeta(now - AUTOSAVE_MAX_AGE_MS - 1, "e1m1"),
      now,
    ) === null,
    "stale",
  );
  assert(
    autosaveParseMeta(autosaveEncodeMeta(now + 5000, "e1m1"), now) === null,
    "from the future",
  );
  assert(autosaveParseMeta(null, now) === null, "missing");
  assert(autosaveParseMeta("not json", now) === null, "malformed");
  assert(autosaveParseMeta('{"t":"x","map":1}', now) === null, "wrong types");
});

Deno.test("autosave: each game directory has its own record", () => {
  try {
    autosaveWriteMeta(1000, "start");
    saveSetGameDir("hipnotic");
    assert(autosaveReadMeta() === null, "another directory's record offered");
    autosaveWriteMeta(1000, "hip1m1");
    autosaveConsume();
    saveSetGameDir(null);
    assert(autosaveParseMeta(autosaveReadMeta(), 2000)?.map === "start");
  } finally {
    saveSetGameDir(null);
    autosaveConsume();
  }
});

Deno.test("autosave: offer decision", () => {
  const now = 1_000_000_000_000;
  const base: Parameters<typeof autosaveOfferDecision>[0] = {
    search: "",
    now,
    metaText: autosaveEncodeMeta(now - 1000, "e1m1"),
    saveExists: true,
    connected: false,
    dedicated: false,
    modalActive: false,
    ready: true,
  };
  const decide = (over: Partial<typeof base>) =>
    autosaveOfferDecision({ ...base, ...over });

  assert(decide({}) === "offer", "offer");
  assert(decide({ ready: false }) === "wait", "not ready");
  assert(decide({ modalActive: true }) === "wait", "modal up");
  assert(decide({ search: "?room=x" }) === "skip", "room");
  assert(decide({ search: "?map=e1m1" }) === "skip", "map");
  assert(decide({ search: "?agent=realtime" }) === "skip", "agent");
  assert(decide({ connected: true }) === "skip", "game already started");
  assert(decide({ dedicated: true }) === "skip", "dedicated");
  assert(decide({ metaText: null }) === "skip", "consumed");
  assert(
    decide({
      metaText: autosaveEncodeMeta(now - AUTOSAVE_MAX_AGE_MS - 1, "e1m1"),
    }) === "skip",
    "stale",
  );
  assert(decide({ saveExists: false }) === "skip", "save gone");
});

// --- the save slot on the headless host (shares one host, runs in order) ---

await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, {
    pak,
    menuPorts: null,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../../../apps/headless/dev/server_worker_entry.ts",
      import.meta.url,
    ),
  })
);
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());

/** The modules the evals below load, by path */
interface ServerModules {
  "src/console/cvar.ts": typeof import("../../../src/console/cvar.ts");
  "src/platform/ports/storage_port.ts":
    typeof import("../../../src/platform/ports/storage_port.ts");
  "src/server/state.ts": typeof import("../../../src/server/state.ts");
}
type Load = <P extends keyof ServerModules>(
  path: P,
) => Promise<ServerModules[P]>;

/**
 * Runs fn(load, ...args) in the server's Worker (the dev entry's eval), which
 * gets only its source: it can use nothing else from this file. The answer is
 * a copy of what fn returns, hence the cast.
 */
const onServer = <R, A extends unknown[]>(
  fn: (load: Load, ...args: A) => Promise<R>,
  ...args: A
) => serverWorker.probe("eval", [fn.toString(), ...args]) as Promise<R>;

/** Kills the player on the server, which then won't save */
const killPlayer = () =>
  onServer(async (load) => {
    const { svs } = await load("src/server/state.ts");
    const { edict } = svs.clients[0];
    if (edict === null) throw new Error("the player has no edict");
    edict.v.health = 0;
  });

const SLOT_KEY = "quake_save_autosave";
const MAP = GD_BASE_MAPS.hub;

async function cbufRun(text: string) {
  cbufAddText(text + "\n");
  await frames(1);
}

/** What fn and the server's answers to it printed */
async function printing(fn: () => void): Promise<string> {
  const printed: string[] = [];
  const capture = (...args: unknown[]) => printed.push(args.join(" "));
  conSetPrintFunctions(capture, capture);
  try {
    fn();
    cbufAddText("ping\n");
    await framesUntil(
      () => printed.join("").includes("Client ping times:"),
      500,
      "no ping reply",
    );
  } finally {
    conSetPrintFunctions(conPrintf, conDPrintf); // as hostInit set them
  }
  return printed.join("");
}

/**
 * Frames until the server has answered a ping: it has handled what the page
 * sent before it, an autosave request included.
 */
async function served() {
  let out = "";
  conSetAgentHook((txt) => out += txt);
  try {
    cbufAddText("ping\n");
    await framesUntil(
      () => out.includes("Client ping times:\n"),
      500,
      "no ping reply",
    );
  } finally {
    conSetAgentHook(null);
  }
  return out;
}

let games = 0;

/**
 * A new game, and some frames for the server to have the player in it. Each
 * runs one more: the server writes a moment once, by map and time.
 */
async function startMap() {
  await headlessMap(MAP);
  await frames(30 + games++);
}

/** The slot the page's record offers, null with no record */
const recorded = () =>
  autosaveParseMeta(localStorage.getItem(AUTOSAVE_META_KEY), Date.now())
    ?.slot ?? null;

/** The page is hidden: waits for the server's autosave to be recorded */
async function hide() {
  localStorage.removeItem(AUTOSAVE_META_KEY);
  hostAutoSave();
  await framesUntil(
    () => recorded() === "autosave",
    500,
    "no autosave record",
  );
}

Deno.test("autosave: hiding a running game writes the reserved slot only", async () => {
  await startMap();

  localStorage.setItem("quake_save_s0", "player save");
  localStorage.removeItem(SLOT_KEY);

  await hide();
  assert(
    localStorage.getItem("quake_save_s0") === "player save",
    "slot s0 touched",
  );
  const stored = localStorage.getItem(SLOT_KEY);
  const text = stored === null ? null : saveDecode(stored);
  assertExists(text, "no save in the slot");
  assert(text.split("\n").length > 100, "no save in the slot");
  assert(
    text.split("\n")[0] === "5",
    "save version line: " + text.split("\n")[0],
  );
  assert(
    text.split("\n")[19] === MAP,
    "map line: " + text.split("\n")[19],
  );
  assert(
    autosaveParseMeta(localStorage.getItem(AUTOSAVE_META_KEY), Date.now())
      ?.map === MAP,
    "meta",
  );

  // pagehide after visibilitychange, with no tick between: the same moment,
  // which the server writes once
  await frames(2);
  const setItem = localStorage.setItem;
  let writes = 0;
  localStorage.setItem = (key, value) => {
    if (key === SLOT_KEY) writes++;
    setItem.call(localStorage, key, value);
  };
  try {
    hostAutoSave();
    hostAutoSave();
    await served();
  } finally {
    localStorage.setItem = setItem;
  }
  assert(writes === 1, "writes of one moment: " + writes);

  // the player came back: the live game is the one to keep
  hostAutosaveVisible();
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "meta not consumed on visible",
  );
});

Deno.test("autosave: coming back to the page keeps an autosave an earlier page wrote", () => {
  hostAutosaveVisible(); // forget any write by an earlier test
  localStorage.setItem(
    AUTOSAVE_META_KEY,
    autosaveEncodeMeta(Date.now(), MAP),
  );
  try {
    hostAutosaveVisible();
    assert(
      localStorage.getItem(AUTOSAVE_META_KEY) !== null,
      "an earlier page's autosave was consumed",
    );
  } finally {
    localStorage.removeItem(AUTOSAVE_META_KEY);
  }
});

Deno.test("autosave: a full localStorage writes nothing and leaves no meta", async () => {
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(SLOT_KEY);
  localStorage.removeItem(AUTOSAVE_META_KEY);

  // headlessInit's localStorage is a plain in-memory object, so its
  // setItem can be swapped (on a real Storage this would store a key)
  const setItem = localStorage.setItem;
  localStorage.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  let out;
  try {
    out = await printing(hostAutoSave);
  } finally {
    localStorage.setItem = setItem;
  }
  assert(out.includes("couldn't save"), "no error: " + out);
  assert(localStorage.getItem(SLOT_KEY) === null, "slot written");
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "meta written with no save behind it",
  );
});

/** Frames until probe(), which asks the server's Worker, answers true */
async function serverUntil(
  probe: () => Promise<boolean>,
  max: number,
  what: string,
) {
  for (let i = 0; i < max; i++) {
    if (await probe()) return;
    await frames(1);
  }
  throw new Error(what + " after " + max + " frames");
}

const LEVEL_SLOT = "autosave/" + MAP;
const LEVEL_KEY = "quake_save_" + LEVEL_SLOT;

/** The server's last save, and the save keys of its Worker's store */
const serverSaves = () =>
  onServer(async (load) => {
    const { sv } = await load("src/server/state.ts");
    const port = await load("src/platform/ports/storage_port.ts");
    const keys = port.storageListSettingKeys();
    return { lastsave: sv.lastsave, keys };
  });

/** Runs fn while setItem throws, as a full storage does, where full(key) */
async function whileFull(
  full: (key: string) => boolean,
  fn: () => Promise<void>,
) {
  const setItem = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (full(key)) throw new DOMException("full", "QuotaExceededError");
    setItem.call(localStorage, key, value);
  };
  try {
    return await fn();
  } finally {
    localStorage.setItem = setItem;
  }
}

Deno.test("autosave: a full localStorage gives up the level's autosave for the hide save", async () => {
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(SLOT_KEY);
  await cbufRun("save " + LEVEL_SLOT + " 0");
  await served();
  assert(localStorage.getItem(LEVEL_KEY) !== null, "no level autosave");
  assert((await serverSaves()).lastsave === LEVEL_SLOT, "not the last save");

  // full for as long as the level's autosave is there
  await whileFull(
    (key) => key === SLOT_KEY && localStorage.getItem(LEVEL_KEY) !== null,
    hide,
  );
  assert(localStorage.getItem(SLOT_KEY) !== null, "no room made");
  assert(localStorage.getItem(LEVEL_KEY) === null, "level autosave kept");
  await served();
  const server = await serverSaves();
  assert(server.lastsave === "autosave", "lastsave " + server.lastsave);
  assert(server.keys.includes(LEVEL_KEY) === false, "the Worker kept it");
});

Deno.test("autosave: a save the page can't store is not the server's last one", async () => {
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(SLOT_KEY);
  localStorage.removeItem("quake_save_s1");
  await cbufRun("save " + LEVEL_SLOT + " 0");
  await served();

  await whileFull(
    (key) => key.startsWith("quake_save_") && key !== LEVEL_KEY,
    async () => {
      await cbufRun("save s1");
      await served();
      await served(); // what the page answered has reached the Worker
      const server = await serverSaves();
      assert(server.lastsave === LEVEL_SLOT, "lastsave " + server.lastsave);
      assert(server.keys.includes("quake_save_s1") === false, "Worker kept it");
      assert(localStorage.getItem(LEVEL_KEY) !== null, "pruned for nothing");

      // the hide save isn't stored either: the record stays with the save
      // that is
      hostAutoSave();
      await served();
      assert(recorded() === LEVEL_SLOT, "recorded " + recorded());
    },
  );

  // with room again the same moment is written, not "already saved"
  await onServer(async (load) => {
    (await load("src/server/state.ts")).sv.paused = true;
  });
  await whileFull((key) => key === SLOT_KEY, async () => {
    hostAutoSave();
    await served();
    await served();
  });
  assert(localStorage.getItem(SLOT_KEY) === null, "slot written when full");
  await hide();
  assert(localStorage.getItem(SLOT_KEY) !== null, "not written again");
});

Deno.test("autosave: a page closed outright has recorded the game's newest save", async () => {
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(AUTOSAVE_META_KEY);
  hostAutoSave(); // as pagehide: what isn't done on return never is
  assert(recorded() === null, "a new game offers " + recorded());
  await served();

  await cbufRun("save " + LEVEL_SLOT + " 0");
  await served();
  hostAutosaveVisible();
  assert(recorded() === null, "not consumed on visible");
  hostAutoSave();
  assert(recorded() === LEVEL_SLOT, "recorded " + recorded());
  await served();
  assert(recorded() === "autosave", "the hide save didn't replace it");

  // the next page offers that save, and yes loads it
  hostAutosaveVisible();
  await cbufRun("save " + LEVEL_SLOT + " 0");
  await served();
  hostAutoSave();
  const record = localStorage.getItem(AUTOSAVE_META_KEY);
  assertExists(record, "no record");
  await served();
  localStorage.removeItem(SLOT_KEY);
  localStorage.setItem(AUTOSAVE_META_KEY, record);
  await cbufRun("disconnect");
  await framesUntil(() => !localServer().active, 500, "server still active");
  let offered = false;
  for (let i = 0; i < 10 && offered === false; i++) {
    offered = hostMaybeOfferContinue();
  }
  assert(keyModalActive() === true, "no prompt");
  const spawnCount = localServer().spawnCount;
  keyEvent("y".charCodeAt(0), true);
  keyEvent("y".charCodeAt(0), false);
  await framesUntilSpawn(spawnCount);
  await headlessWaitSignon();
  assert((await serverSaves()).lastsave === LEVEL_SLOT, "another save loaded");

  // a loaded game falls back on the save it came from; a deleted one, on none
  hostAutoSave();
  assert(recorded() === LEVEL_SLOT, "after load: " + recorded());
  await served();
  hostAutosaveVisible();
  localStorage.removeItem(SLOT_KEY);
  hostAutoSave();
  assert(recorded() === null, "offers a deleted save: " + recorded());
  await served();
  hostAutosaveVisible();
});

Deno.test("autosave: only this page's own single-player game records a save", async () => {
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(AUTOSAVE_META_KEY);
  localStorage.setItem("quake_save_s0", "player save");
  const ownView = localServer();
  const ownLink = localServerLink();
  assertExists(ownLink, "the server's Worker has a link");
  const link = { ...ownLink, lastSave: "s0", autosave() {} };
  const view = {
    active: true,
    name: MAP,
    maxClients: 1,
    spawnCount: ownView.spawnCount,
    activeClients: 1,
  };
  const recordedWith = (over: Partial<LocalServer>) => {
    setLocalServerLink({ ...view, ...over }, link);
    hostAutoSave();
    const slot = recorded();
    localStorage.removeItem(AUTOSAVE_META_KEY);
    return slot;
  };
  try {
    assert(recordedWith({}) === "s0", "a running game");
    assert(recordedWith({ maxClients: 4 }) === null, "a multiplayer game");
    assert(recordedWith({ active: false }) === null, "another host's game");
  } finally {
    setLocalServerLink(ownView, ownLink);
    hostAutosaveVisible();
    localStorage.removeItem("quake_save_s0");
  }
});

/** hostSaveForReload, with the frames that carry the Worker's answer */
async function saveForReload() {
  const saved = hostSaveForReload();
  let answered = false;
  saved.then(() => answered = true);
  await framesUntil(() => answered, 500, "no answer");
  return await saved;
}

Deno.test("autosave: a reload into another renderer saves the game, whatever web_autosave says", async () => {
  await startMap();
  localStorage.removeItem(SLOT_KEY);
  await cbufRun("web_autosave 0");
  try {
    const game = await saveForReload();
    assertExists(game, "no game saved");
    assert(game.slot === "autosave", "slot: " + game.slot);
    assert(game.map === MAP, "map: " + game.map);
    assert(localStorage.getItem(SLOT_KEY) !== null, "nothing stored");
  } finally {
    await cbufRun("web_autosave 1");
  }

  // a level still loading has nothing to save: the last save stands in
  const { signon } = cls;
  cls.signon = 0;
  try {
    const loading = await saveForReload();
    assertExists(loading, "no save while loading");
    assert(loading.map === MAP, "map while loading: " + loading.map);
    assert(loading.slot === "autosave", "slot while loading: " + loading.slot);
  } finally {
    cls.signon = signon;
  }

  // the page it loads brings the game back itself: nothing is offered
  hostSkipContinueOffer();
  try {
    assert(hostMaybeOfferContinue() === true, "offer pending");
    assert(keyModalActive() === false, "prompted");
  } finally {
    hostSkipContinueOffer(false);
  }

  // a game the Worker won't save: the newest save stored, never a new one
  await killPlayer();
  const dead = await saveForReload();
  assertExists(dead, "no save for a dead player");
  const last = localServerLink()?.lastSave;
  assert(dead.slot === last, "slot: " + dead.slot + ", last: " + last);

  await cbufRun("disconnect");
  await framesUntil(() => !localServer().active, 500, "server still active");
  assert(await saveForReload() === null, "no game, nothing to save");
});

type MaybePromise<T> = T | Promise<T>;

Deno.test("autosave: refusals match save, without printing", async () => {
  // reached: null when setup changed the server's state itself, else a probe
  // of the Worker for what the page's next ticks tell it
  const check = async (
    what: string,
    setup: () => MaybePromise<() => MaybePromise<void>>,
    reached: (() => Promise<boolean>) | null = null,
  ) => {
    await startMap();
    hostAutosaveVisible();
    localStorage.removeItem(SLOT_KEY);
    localStorage.removeItem(AUTOSAVE_META_KEY);
    const restore = await setup();
    try {
      if (reached !== null) {
        await serverUntil(reached, 500, what + " never reached the server");
      }
      const out = await printing(hostAutoSave);
      assert(
        localStorage.getItem(SLOT_KEY) === null,
        what + ": wrote the slot",
      );
      assert(
        /can't|cannot|not playing|error/i.test(out) === false,
        what + ": printed " + out,
      );
    } finally {
      await restore();
    }
  };

  await check(
    "intermission",
    () => {
      cl.intermission = 1;
      return () => {
        cl.intermission = 0;
      };
    },
    // the page's tick carries cl.intermission to the Worker's localClient
    () =>
      onServer(async (load) =>
        (await load("src/server/state.ts")).localClientPort
          .localClient().intermission !== 0
      ),
  );
  await check("multiplayer", async () => {
    await onServer(async (load) => {
      (await load("src/server/state.ts")).svs.maxclients = 2;
    });
    return () =>
      onServer(async (load) => {
        (await load("src/server/state.ts")).svs.maxclients = 1;
      });
  });
  await check("nomonsters", async () => {
    await onServer(async (load) => {
      (await load("src/server/state.ts")).sv.nomonsters = true;
    });
    return () => {};
  });
  await check("dead player", async () => {
    await killPlayer();
    return () => {};
  });
  await startMap();
  hostAutosaveVisible();
  localStorage.removeItem(SLOT_KEY);
  cls.demoplayback = true;
  hostAutoSave();
  cls.demoplayback = false;
  await served();
  assert(localStorage.getItem(SLOT_KEY) === null, "demo playback: wrote");
});

Deno.test("autosave: the offer loads the autosave on yes, and its game consumes it", async () => {
  await startMap();
  localStorage.removeItem(SLOT_KEY);
  await hide();

  await cbufRun("disconnect");
  await framesUntil(() => !localServer().active, 500, "server still active");

  // a game the Worker is still loading is the player's: no offer over it
  const ownView = localServer();
  const ownLink = localServerLink();
  assertExists(ownLink, "the server's Worker has a link");
  setLocalServerLink(ownView, { ...ownLink, spawning: true });
  try {
    while (hostMaybeOfferContinue() === false);
    assert(keyModalActive() === false, "a prompt over a starting game");
  } finally {
    setLocalServerLink(ownView, ownLink);
  }

  // the browser plays the title demo behind the main menu: not a game, so
  // the offer still comes
  const state = cls.state;
  cls.state = ca_connected;
  cls.demoplayback = true;
  let offered = false;
  try {
    for (let i = 0; i < 10 && offered === false; i++) {
      offered = hostMaybeOfferContinue();
    }
  } finally {
    cls.state = state;
    cls.demoplayback = false;
  }

  assert(
    offered === true && keyModalActive() === true,
    "no prompt over the title demo",
  );

  // a Worker that fails before the game has spawned: a reload offers it again
  const spawnCount = localServer().spawnCount;
  let asked = "";
  setLocalServerLink(ownView, {
    ...ownLink,
    spawn(text, _mapfile, _save, done) {
      asked = text;
      done(false);
    },
  });
  try {
    keyEvent("y".charCodeAt(0), true);
    keyEvent("y".charCodeAt(0), false);
    assert(keyModalActive() === false, "prompt still up");
    await frames(2);
  } finally {
    setLocalServerLink(ownView, ownLink);
  }
  assert(asked === '"load" "autosave"', "asked the Worker for: " + asked);
  assert(recorded() === "autosave", "consumed by a game that didn't start");

  cbufAddText(asked + "\n");
  await framesUntilSpawn(spawnCount);
  await headlessWaitSignon();
  assert(
    localServer().active && localServer().name === MAP,
    "autosave not loaded: " + localServer().name,
  );
  assert(recorded() === null, "not consumed");
});

Deno.test("autosave: no on declines and map consumes", async () => {
  localStorage.setItem(
    AUTOSAVE_META_KEY,
    autosaveEncodeMeta(Date.now(), MAP),
  );
  await cbufRun("disconnect");
  await framesUntil(() => !localServer().active, 500, "server still active");
  let offered = false;
  for (let i = 0; i < 10 && offered === false; i++) {
    offered = hostMaybeOfferContinue();
  }
  assert(keyModalActive() === true, "no prompt");
  keyEvent("n".charCodeAt(0), true);
  keyEvent("n".charCodeAt(0), false);
  await frames(5);
  assert(!localServer().active, "a decline started a game");
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "decline did not consume",
  );

  localStorage.setItem(
    AUTOSAVE_META_KEY,
    autosaveEncodeMeta(Date.now(), MAP),
  );
  const spawnCount = localServer().spawnCount;
  await cbufRun("map " + MAP);
  await framesUntilSpawn(spawnCount);
  await headlessWaitSignon();
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "map did not consume",
  );
});

Deno.test("sv_autoload 1: the Worker asks on the page; yes loads, no restarts", async () => {
  /** The server's time, its last save and whether it asked (svAutoLoad) */
  const server = () =>
    onServer(async (load) => {
      const { sv } = await load("src/server/state.ts");
      return { time: sv.time, lastsave: sv.lastsave };
    });
  const autoload = (value: number) =>
    onServer(async (load, v: number) => {
      (await load("src/console/cvar.ts")).cvarSetValue("sv_autoload", v);
    }, value);
  await autoload(1);
  try {
    for (const yes of [true, false]) {
      await startMap();
      await cbufRun("save s11_autoload");
      await served();
      const saved = (await server()).time;
      await frames(60);
      await killPlayer();
      const spawnCount = localServer().spawnCount;
      await cbufRun("restart");
      await framesUntil(() => keyModalActive(), 500, "no prompt");
      await frames(10);
      assert(localServer().spawnCount === spawnCount, "did not wait");
      const key = (yes ? "y" : "n").charCodeAt(0);
      keyEvent(key, true);
      keyEvent(key, false);
      await framesUntilSpawn(spawnCount);
      await headlessWaitSignon();
      const after = await server();
      if (yes) {
        assert(Math.abs(after.time - saved) < 0.5, "yes: not the save's time");
        assert(after.lastsave !== "", "yes: lastsave lost");
      } else {
        assert(after.time < saved, "no: not a fresh level: " + after.time);
        assert(after.lastsave === "", "no: lastsave kept");
      }
    }
  } finally {
    await autoload(2);
    localStorage.removeItem("quake_save_s11_autoload");
  }
});

Deno.test("autosave: without the server's Worker there is no offer", async () => {
  await cbufRun("disconnect");
  await framesUntil(() => !localServer().active, 500, "server still active");
  localStorage.setItem(SLOT_KEY, "a save");
  localStorage.setItem(
    AUTOSAVE_META_KEY,
    autosaveEncodeMeta(Date.now(), MAP),
  );
  const ownView = localServer();
  const ownLink = localServerLink();
  setLocalServerLink(null, null);
  try {
    assert(hostMaybeOfferContinue() === true, "asks again next frame");
    assert(keyModalActive() === false, "offered a load that would refuse");
    assert(
      localStorage.getItem(AUTOSAVE_META_KEY) !== null,
      "record consumed",
    );
  } finally {
    setLocalServerLink(ownView, ownLink);
  }
});
