// Ironwail's autosave during play (server/autosave.ts hostCheckAutosave,
// sv_autosave) and autoload (server/commands/level.ts svAutoLoad,
// sv_autoload): when the server saves and what death loads. A server-only
// realm (support/server_realm.ts) with the page's level and save commands,
// as the server Worker has them, and its player a peer; the local client
// the autosave asks about is a view the test sets, as the page reports its
// own to a Worker (setLocalClient). The hidden-tab save and the Continue
// offer are the page's: tests/platform/browser/autosave_test.ts.
// The realm boots once per process, so the tests share it and run in order.

import { assert, assertExists } from "../support/assert.ts";
import { fakeGameClient } from "../support/host_fakes.ts";
import { serverRealm, step } from "../support/server_realm.ts";
import { serverPeer } from "../support/net_driver.ts";
import { sv, svs } from "../../src/server/state.ts";
import {
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
} from "../../src/sim/edict_constants.ts";
import { cbufAddText, cbufExecute } from "../../src/console/cmd.ts";
import { cvarFindVar, cvarSetValue } from "../../src/console/cvar.ts";
import { hostCheckAutosave } from "../../src/server/autosave.ts";
import { svReconnect } from "../../src/server/commands/level.ts";
import {
  hostAutoSaveServer,
  svInvalidateSave,
} from "../../src/server/commands/save.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { qcvm } from "../../src/vm/progs.ts";
import { setLocalClient } from "../../src/host/local_player.ts";
import { gameClientState } from "../../src/host/game_client.ts";
import { hostSetAskPage } from "../../src/host/ask_load.ts";
import { AUTOSAVE_META_KEY } from "../../src/platform/browser/autosave.ts";
import { storageListSettingKeys } from "../../src/platform/ports/storage_port.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";

const SLOT_KEY = "quake_save_autosave";
const MAP = GD_BASE_MAPS.hub;

await serverRealm({ map: MAP, levelCommands: true });
const peer = await serverPeer("autosave");
peer.connect();

// The player at this machine, as a Worker's page reports it: in the game
// and signed on
const local = {
  present: true,
  inGame: true,
  signedOn: true,
  intermission: 0,
  levelName: "",
  killedMonsters: 0,
  totalMonsters: 0,
};
setLocalClient(local);

/**
 * What headlessWaitSignon waited for: the player signed on again after a
 * level change, or joined again after `map` shut the server down
 */
function waitSignon() {
  if (peer.client.active !== true) peer.connect(true);
  else if (peer.client.spawned !== true) peer.signon();
  step(1);
}

function cbufRun(text: string) {
  cbufAddText(text + "\n");
  step(1);
}

// --- Ironwail's autosave during play (host.ts Host_CheckAutosave) ---

const AUTOSAVE_PREFIX = "quake_save_autosave/";
const LEVEL_KEY = AUTOSAVE_PREFIX + MAP;

function player() {
  const { edict } = svs.clients[0];
  assertExists(edict);
  return edict.v;
}

function newGame() {
  cbufRun("map " + MAP);
  waitSignon();
  step(30);
  removeSaves();
}

function removeSaves() {
  for (const key of storageListSettingKeys()) {
    if (key.startsWith("quake_save_")) localStorage.removeItem(key);
  }
}

// A healthy player standing still, `elapsed` seconds after the last autosave
function calm(elapsed: number) {
  const v = player();
  v.health = 100;
  v.armortype = 0;
  v.armorvalue = 0;
  v.button0 = 0;
  v.movetype = MOVETYPE_WALK;
  v.flags = (v.flags | 0) & ~(FL_GODMODE | FL_NOTARGET);
  v.watertype = -1;
  v.teleport_time = 0;
  v.velocity[0] = v.velocity[1] = v.velocity[2] = 0;
  sv.time = 1000;
  assertExists(qcvm.prGlobalStruct);
  Object.assign(sv.autosave, {
    secretBoost: 0,
    prevHealth: 100,
    prevSecrets: qcvm.prGlobalStruct.found_secrets,
    time: 1000 - elapsed,
    hurtTime: 0,
    shootTime: 0,
    cheat: 0,
  });
}

// Runs one check and the command it queued
function checkSaves() {
  localStorage.removeItem(LEVEL_KEY);
  hostCheckAutosave();
  cbufExecute();
  return localStorage.getItem(LEVEL_KEY) !== null;
}

// --- Ironwail's autoload (host_cmd.c Host_AutoLoad) ---
// Each test that depends on sv_autoload sets it, so a config can't change what
// it sees.

// ammo_shells marks which state came back: the base's progs give none at a new
// level start
const NEW_LEVEL_SHELLS = 0;
const mark = (n: number) => player().ammo_shells = n;

function die(command = "restart") {
  player().health = 0;
  cbufAddText(command + "\n");
  cbufExecute();
  waitSignon();
}

async function withAutoload(value: number, fn: () => void | Promise<void>) {
  const autoload = cvarFindVar("sv_autoload");
  assertExists(autoload);
  const saved = autoload.string;
  cvarSetValue("sv_autoload", value);
  try {
    await fn();
  } finally {
    cvarSetValue("sv_autoload", Number(saved));
  }
}

function expectShells(n: number, what: string) {
  assert(
    player().ammo_shells === n,
    what + ": " + player().ammo_shells + " shells, not " + n,
  );
}

Deno.test("sv_autosave: saves autosave/<map> once the interval has passed", () => {
  newGame();
  localStorage.setItem("quake_save_s0", "player save");
  localStorage.removeItem(AUTOSAVE_META_KEY);

  calm(29);
  assert(checkSaves() === false, "saved before the interval");
  calm(30);
  assert(checkSaves() === true, "no save after the interval");
  assert(sv.lastsave === "autosave/" + MAP, "lastsave");
  assert(sv.autosave.time === 1000, "time not recorded");
  assert(checkSaves() === false, "saved again at once");

  // the hidden-tab save's slot, record and the menu's slots are left alone
  assert(localStorage.getItem(SLOT_KEY) === null, "wrote the web slot");
  assert(localStorage.getItem(AUTOSAVE_META_KEY) === null, "wrote the record");
  assert(localStorage.getItem("quake_save_s0") === "player save", "s0");
});

Deno.test("sv_autosave: what holds a save back", () => {
  newGame();
  // change may return what undoes it
  const held = (
    what: string,
    change: () => void | (() => void),
    elapsed = 100,
  ) => {
    calm(elapsed);
    const undo = change();
    try {
      assert(checkSaves() === false, what + ": saved");
    } finally {
      if (undo !== undefined) undo();
    }
  };
  const cvar = (name: string, value: number) => () => {
    const found = cvarFindVar(name);
    assertExists(found);
    const old = found.value;
    cvarSetValue(name, value);
    return () => cvarSetValue(name, old);
  };

  held("sv_autosave 0", cvar("sv_autosave", 0));
  held("interval 0", cvar("sv_autosave_interval", 0));
  held("multiplayer", () => {
    svs.maxclients = 2;
    return () => svs.maxclients = 1;
  });
  held("intermission", () => {
    local.intermission = 1;
    return () => local.intermission = 0;
  });
  held("dead", () => {
    player().health = 0;
  });
  held("just hurt", () => {
    player().health = 90;
  });
  held("hurt 2 s ago", () => {
    sv.autosave.hurtTime = 998;
  });
  held("firing", () => {
    player().button0 = 1;
  });
  held("fired 2 s ago", () => {
    sv.autosave.shootTime = 998;
  });
  held("moving", () => {
    player().velocity[0] = 101;
  });
  held("MOVETYPE_NONE", () => {
    player().movetype = MOVETYPE_NONE;
  });
  held("noclip", () => {
    player().movetype = MOVETYPE_NOCLIP;
  });
  held("god", () => {
    player().flags = (player().flags | 0) | FL_GODMODE;
  });
  held("notarget", () => {
    player().flags = (player().flags | 0) | FL_NOTARGET;
  });
  held("under 3 s", () => {
    cvarSetValue("sv_autosave_interval", 1);
    return () => cvarSetValue("sv_autosave_interval", 30);
  }, 2);
  held("time with cheats", () => {
    sv.autosave.cheat = 80;
  });

  // time with cheats on is counted and nothing else is
  calm(100);
  player().movetype = MOVETYPE_NOCLIP;
  const frametime = hostTiming.hostFrametime;
  hostTiming.hostFrametime = 0.5;
  try {
    hostCheckAutosave();
  } finally {
    hostTiming.hostFrametime = frametime;
    player().movetype = MOVETYPE_WALK;
  }
  assert(sv.autosave.cheat === 0.5, "cheat time " + sv.autosave.cheat);
});

Deno.test("a save during a reconnect has the player alive, and none is made in an intermission", () => {
  newGame();
  const socket = peer.client.netconnection;
  assertExists(socket);
  const address = socket.address;
  socket.address = "LOCAL";
  const save = (name: string) => {
    cbufAddText("save " + name + "\n");
    cbufExecute();
    return storageListSettingKeys().includes("quake_save_" + name);
  };
  try {
    calm(100);
    mark(61);
    const solid = player().solid;
    svReconnect();
    assert(peer.client.spawned === false, "not signing on");
    assert(checkSaves() === true, "no autosave");
    assert(save("rejoin") === true, "no save");
    waitSignon();
    for (const name of ["rejoin", "autosave/" + MAP]) {
      mark(3);
      cbufRun('load "' + name + '"');
      waitSignon();
      expectShells(61, name);
      assert(player().deadflag === 0, name + ": dead");
      assert(player().solid === solid, name + ": not solid");
    }

    // the page has no intermission from its serverinfo to its svc_intermission
    local.intermission = 1;
    svReconnect();
    local.intermission = 0;
    calm(100);
    assert(checkSaves() === false, "an autosave in the intermission");
    assert(save("inter") === false, "a save in the intermission");
    waitSignon();
  } finally {
    local.intermission = 0;
    socket.address = address;
  }
  newGame();
  calm(100);
  assert(checkSaves() === true, "no autosave on the next level");
});

Deno.test("sv_autosave: Ironwail's score", () => {
  newGame();
  const at = (
    what: string,
    elapsed: number,
    change: () => void,
    saves: boolean,
  ) => {
    calm(elapsed);
    change();
    assert(checkSaves() === saves, what);
  };
  const health = (now: number, before = now) => () => {
    player().health = now;
    sv.autosave.prevHealth = before;
  };

  // low health saves less often; armor counts toward the 100
  at("50 health, 45 s", 45, health(50), false);
  at("50 health, 60 s", 60, health(50), true);
  at("armor makes it up", 30, () => {
    health(50)();
    player().armortype = 0.5;
    player().armorvalue = 100;
  }, true);
  // picking up health, a secret or a teleport brings it forward
  at("25 s", 25, () => {}, false);
  at("health pickup", 25, health(100, 80), true);
  at("secret", 25, () => {
    sv.autosave.prevSecrets = -1;
  }, true);
  at("teleport", 16, () => {
    player().teleport_time = sv.time;
  }, true);
  // moving puts it back
  at("walking at 80", 33, () => {
    player().velocity[1] = 80;
  }, false);
  at("walking at 80, later", 36, () => {
    player().velocity[1] = 80;
  }, true);
  // a scratch at full health (over 100, as with a megahealth) is not "hurt"
  at("rot from 150", 30, health(149, 150), true);
});

Deno.test("sv_autosave: the server frame checks, and the save command runs", () => {
  newGame();
  calm(100);
  step(1); // hostServerFrame queues the command
  step(1); // which runs
  assert(localStorage.getItem(LEVEL_KEY) !== null, "no autosave from a frame");
});

Deno.test("sv_autosave: an autosave keeps the other maps' in storage", () => {
  newGame();
  localStorage.setItem(AUTOSAVE_PREFIX + "other", "old");
  localStorage.setItem(SLOT_KEY, "web slot");
  localStorage.setItem("quake_save_s0", "player save");
  calm(30);
  assert(checkSaves() === true, "no save");
  assert(
    localStorage.getItem(AUTOSAVE_PREFIX + "other") === "old",
    "the other map's autosave was removed",
  );
  assert(localStorage.getItem(SLOT_KEY) === "web slot", "web slot removed");
  assert(localStorage.getItem("quake_save_s0") === "player save", "s0");
});

Deno.test("sv_autoload: death loads the last autosave, save or load", async () => {
  await withAutoload(2, () => {
    newGame();
    calm(30);
    mark(61);
    assert(checkSaves() === true, "no autosave");
    mark(3);
    die();
    expectShells(61, "after the autosave");
    assert(player().health === 100, "still dead");
    assert(sv.time - sv.autosave.time < 1, "autosave time after a load");

    mark(62);
    cbufRun("save s0");
    mark(3);
    die();
    expectShells(62, "after a manual save");

    mark(63);
    cbufRun("save s1");
    cbufRun("load s0");
    waitSignon();
    mark(3);
    die();
    expectShells(62, "after a load");
  });
});

Deno.test("sv_autoload: 0 never, 2 when dead, 3 always", async () => {
  const run = async (value: number, alive: boolean, loads: boolean) => {
    newGame();
    mark(61);
    cbufRun("save s0");
    mark(3);
    await withAutoload(value, () => {
      if (alive) {
        cbufRun("restart");
        waitSignon();
      } else {
        die();
      }
    });
    expectShells(
      loads ? 61 : NEW_LEVEL_SHELLS,
      "sv_autoload " + value + (alive ? " alive" : " dead"),
    );
  };

  await run(0, false, false);
  await run(2, false, true);
  await run(2, true, false);
  await run(3, true, true);
});

Deno.test("sv_autoload: no save, or a lost one, restarts the level", async () => {
  await withAutoload(2, () => {
    newGame();
    assert(sv.lastsave === "", "lastsave after map");
    mark(3);
    die();
    expectShells(NEW_LEVEL_SHELLS, "no save");

    cbufRun("save s0");
    localStorage.removeItem("quake_save_s0");
    mark(3);
    die();
    expectShells(NEW_LEVEL_SHELLS, "lost save");

    cbufRun("save s0");
    localStorage.setItem("quake_save_s0", "4\nold version\n");
    mark(3);
    die();
    expectShells(NEW_LEVEL_SHELLS, "wrong version");
  });
});

Deno.test("sv_autoload: changelevel to the same map loads, another map forgets", async () => {
  await withAutoload(2, async () => {
    newGame();
    mark(61);
    cbufRun("save s0");
    mark(3);
    die("changelevel " + MAP);
    expectShells(61, "same map");

    sv.autosave.time = 5000;
    cbufRun("map " + MAP);
    waitSignon();
    assert(sv.lastsave === "" && sv.autosave.time === 0, "state kept over map");

    cbufRun("save s0");
    cbufRun("changelevel " + GD_BASE_MAPS.next);
    for (let i = 0; i < 200 && sv.name !== GD_BASE_MAPS.next; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      step(1);
    }
    waitSignon();
    assert(sv.name === GD_BASE_MAPS.next, "no changelevel: " + sv.name);
    assert(sv.lastsave === "", "lastsave kept over changelevel");
    removeSaves();
  });
});

Deno.test("sv_autosave: a full storage gives up the autosave for another save", () => {
  newGame();
  const setItem = localStorage.setItem;
  // full for as long as an autosave/ save is there
  const fill = () => {
    localStorage.setItem = (key, value) => {
      if (
        storageListSettingKeys().some((k) => k.startsWith(AUTOSAVE_PREFIX))
      ) {
        if (key !== LEVEL_KEY) {
          throw new DOMException("full", "QuotaExceededError");
        }
      }
      setItem.call(localStorage, key, value);
    };
  };
  try {
    for (const key of ["quake_save_s0", SLOT_KEY]) {
      localStorage.removeItem(key);
      calm(30);
      assert(checkSaves() === true, "no autosave");
      fill();
      if (key === SLOT_KEY) {
        assert(hostAutoSaveServer() === "written", "hidden-tab save failed");
        assert(sv.lastsave === "autosave", "lastsave " + sv.lastsave);
      } else {
        cbufRun("save s0");
        assert(sv.lastsave === "s0", "lastsave " + sv.lastsave);
      }
      localStorage.setItem = setItem;
      assert(localStorage.getItem(key) !== null, key + " not written");
      assert(localStorage.getItem(LEVEL_KEY) === null, "autosave kept");
    }

    // and an autosave takes the room of another map's
    localStorage.setItem(AUTOSAVE_PREFIX + "other", "old");
    fill();
    calm(60);
    assert(checkSaves() === true, "no autosave in a full storage");
  } finally {
    localStorage.setItem = setItem;
  }
});

Deno.test("a hide autosave is the same moment only in the same game", () => {
  newGame();
  assert(hostAutoSaveServer() === "written", "not saved");
  assert(hostAutoSaveServer() === "same", "one moment saved twice");
  // deleted from the Game data panel: the slot no longer holds it
  localStorage.removeItem(SLOT_KEY);
  svInvalidateSave("autosave");
  assert(hostAutoSaveServer() === "written", "a deleted save taken as held");
  const time = sv.time;
  // a loaded save or a restart can reach the time the last one was saved at
  newGame();
  sv.time = time;
  assert(hostAutoSaveServer() === "written", "another game taken for it");
  localStorage.removeItem(SLOT_KEY);
});

// --- sv_autoload 1's ask callback (svAutoLoad), with a fake screen ---
// No realm has both a server and a screen: the server's Worker asks its page
// (host/ask_load.ts hostSetAskPage), and a room's server loads without asking.
// The page's half, in the Worker, is tests/platform/browser/autosave_test.ts.

/** Runs fn with a screen to ask on; answer is the pending prompt's */
function withScreen(
  fn: (prompted: () => boolean, answer: (yes: boolean) => void) => void,
) {
  const saved = gameClientState.client;
  let pending: ((yes: boolean) => void) | null = null;
  gameClientState.client = fakeGameClient({
    ...saved,
    modalMessage: (_text, done) => pending = done,
    beginLoadingPlaque() {},
    endLoadingPlaque() {},
  });
  const prompted = () => pending !== null;
  const answer = (yes: boolean) => {
    assertExists(pending, "no prompt");
    pending(yes);
    pending = null;
    cbufExecute();
    waitSignon();
  };
  try {
    fn(prompted, answer);
  } finally {
    gameClientState.client = saved;
  }
}

Deno.test("sv_autoload: 1 asks, and no restarts the level", async () => {
  await withAutoload(1, () => {
    for (
      const [yes, shells] of [[true, 61], [false, NEW_LEVEL_SHELLS]] as const
    ) {
      newGame();
      mark(61);
      cbufRun("save s0");
      mark(3);
      player().health = 0;
      withScreen((prompted, answer) => {
        cbufRun("restart");
        assert(prompted(), "no prompt");
        expectShells(3, "did not wait for the answer");
        cbufRun("restart"); // the progs ask again while the prompt is up
        expectShells(3, "a second restart did not wait");
        answer(yes);
      });
      expectShells(shells, "answer " + yes);
      if (yes === false) assert(sv.lastsave === "", "lastsave kept");
    }
  });
});

/**
 * Runs fn in a server Worker's realm: no screen, and a page to ask on
 * (hostSetAskPage); answer is the page's reply to the last ask.
 */
function withPage(
  fn: (asked: () => number, answer: (yes: boolean) => void) => void,
) {
  const saved = gameClientState.client;
  const asks: ((yes: boolean) => void)[] = [];
  gameClientState.client = null;
  hostSetAskPage((done) => asks.push(done));
  const answer = (yes: boolean) => {
    assert(asks.length > 0, "the page wasn't asked");
    asks[0](yes);
    asks.length = 0;
    cbufExecute();
    waitSignon();
  };
  try {
    fn(() => asks.length, answer);
  } finally {
    hostSetAskPage(null);
    gameClientState.client = saved;
  }
}

Deno.test("sv_autoload: 1 in a Worker asks its page, and no restarts the level", async () => {
  await withAutoload(1, () => {
    for (
      const [yes, shells] of [[true, 61], [false, NEW_LEVEL_SHELLS]] as const
    ) {
      newGame();
      mark(61);
      cbufRun("save s0");
      mark(3);
      player().health = 0;
      withPage((asked, answer) => {
        cbufRun("restart");
        assert(asked() === 1, "the page asked " + asked() + " times");
        expectShells(3, "did not wait for the page");
        answer(yes);
      });
      expectShells(shells, "answer " + yes);
      if (yes === false) assert(sv.lastsave === "", "lastsave kept");
    }
  });
});

Deno.test("sv_autoload: 1 with no screen and no page loads without asking", async () => {
  await withAutoload(1, () => {
    newGame();
    mark(61);
    cbufRun("save s0");
    mark(3);
    player().health = 0;
    const saved = gameClientState.client;
    gameClientState.client = null; // a room's, or a headless server's
    try {
      cbufRun("restart");
      waitSignon();
    } finally {
      gameClientState.client = saved;
    }
    expectShells(61, "loaded");
  });
});

Deno.test("sv_autoload: 1, an answer after the game moved on does nothing", async () => {
  await withAutoload(1, () => {
    newGame();
    cbufRun("save s0");
    player().health = 0;
    withScreen((_prompted, answer) => {
      cbufRun("restart");
      cbufRun("map " + MAP);
      waitSignon();
      mark(7);
      answer(false);
    });
    expectShells(7, "the old prompt restarted the new game");
  });
});
