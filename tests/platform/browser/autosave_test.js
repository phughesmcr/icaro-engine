// Autosave on hide (src/platform/browser/autosave.ts, host_cmd.ts Host_AutoSave
// and
// Host_MaybeOfferContinue): when to save, when to offer Continue, and the
// save slot round trip on the headless host. Then Ironwail's autosave during
// play (host.ts Host_CheckAutosave, sv_autosave) and autoload (host_cmd.ts
// Host_AutoLoad, sv_autoload): when it saves and what death loads.

import { assert } from "../../support/assert.js";
import { Con_SetPrintFunctions } from "../../../src/core/common/common.ts";
import { Con_DPrintf, Con_Printf } from "../../../src/core/console/console.ts";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../../../src/app/headless_host.ts";
import { contentGame } from "../../../src/app/client_games.ts";
import { ca_connected, cl, cls } from "../../../src/core/client/client.ts";
import {
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
  sv,
  svs,
} from "../../../src/core/server/server.ts";
import { Cbuf_AddText, Cbuf_Execute } from "../../../src/core/console/cmd.ts";
import { Cvar_FindVar, Cvar_SetValue } from "../../../src/core/console/cvar.ts";
import {
  Host_AutoSave,
  Host_AutosaveVisible,
  Host_MaybeOfferContinue,
} from "../../../src/core/host/host_cmd.ts";
import { Host_CheckAutosave } from "../../../src/core/host/host.ts";
import { host_timing } from "../../../src/core/host/host_state.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { Key_Event, Key_ModalActive } from "../../../src/core/keys/keys.ts";
import {
  Autosave_EncodeMeta,
  AUTOSAVE_MAX_AGE_MS,
  AUTOSAVE_META_KEY,
  Autosave_OfferDecision,
  Autosave_ParseMeta,
  Autosave_UrlBlocksOffer,
} from "../../../src/platform/browser/autosave.ts";
import { Storage_ListSettingKeys } from "../../../src/platform/ports/storage_port.ts";
import { GD_BASE_MAPS } from "../../../gamedata/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.js";

// --- pure rules ---

Deno.test("autosave: the offer is skipped for ?room=, ?map= and ?agent=", () => {
  assert(Autosave_UrlBlocksOffer("") === false, "empty");
  assert(
    Autosave_UrlBlocksOffer("?game=rogue&skill=2") === false,
    "other params",
  );
  assert(Autosave_UrlBlocksOffer("?room=abc") === true, "room");
  assert(Autosave_UrlBlocksOffer("?map=e1m1&skill=1") === true, "map");
  assert(Autosave_UrlBlocksOffer("?agent=lockstep") === true, "agent");
});

Deno.test("autosave: meta records expire, and bad ones are ignored", () => {
  const now = 1_000_000_000_000;
  assert(
    Autosave_ParseMeta(Autosave_EncodeMeta(now - 1000, "e1m1"), now).map ===
      "e1m1",
    "fresh",
  );
  assert(
    Autosave_ParseMeta(
      Autosave_EncodeMeta(now - AUTOSAVE_MAX_AGE_MS - 1, "e1m1"),
      now,
    ) === null,
    "stale",
  );
  assert(
    Autosave_ParseMeta(Autosave_EncodeMeta(now + 5000, "e1m1"), now) === null,
    "from the future",
  );
  assert(Autosave_ParseMeta(null, now) === null, "missing");
  assert(Autosave_ParseMeta("not json", now) === null, "malformed");
  assert(Autosave_ParseMeta('{"t":"x","map":1}', now) === null, "wrong types");
});

Deno.test("autosave: offer decision", () => {
  const now = 1_000_000_000_000;
  const base = {
    search: "",
    now,
    metaText: Autosave_EncodeMeta(now - 1000, "e1m1"),
    saveExists: true,
    connected: false,
    dedicated: false,
    modalActive: false,
    ready: true,
  };
  const decide = (over) => Autosave_OfferDecision({ ...base, ...over });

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
      metaText: Autosave_EncodeMeta(now - AUTOSAVE_MAX_AGE_MS - 1, "e1m1"),
    }) === "skip",
    "stale",
  );
  assert(decide({ saveExists: false }) === "skip", "save gone");
});

// --- the save slot on the headless host (shares one host, runs in order) ---

await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));

const SLOT_KEY = "quake_save_autosave";
const MAP = GD_BASE_MAPS.hub;

Deno.test("autosave: hiding a running game writes the reserved slot only", async () => {
  await headless_map(MAP);
  for (let i = 0; i < 30; i++) headless_frame();

  localStorage.setItem("quake_save_s0", "player save");
  localStorage.removeItem(SLOT_KEY);
  localStorage.removeItem(AUTOSAVE_META_KEY);

  assert(Host_AutoSave() === true, "saved");
  assert(
    localStorage.getItem("quake_save_s0") === "player save",
    "s0 was overwritten",
  );
  const text = localStorage.getItem(SLOT_KEY);
  assert(text !== null && text.split("\n").length > 100, "no save in the slot");
  assert(
    text.split("\n")[0] === "5",
    "save version line: " + text.split("\n")[0],
  );
  assert(
    text.split("\n")[19] === MAP,
    "map line: " + text.split("\n")[19],
  );
  assert(
    Autosave_ParseMeta(localStorage.getItem(AUTOSAVE_META_KEY), Date.now())
      .map === MAP,
    "meta",
  );

  // pagehide after visibilitychange: same moment, no second write
  assert(Host_AutoSave() === false, "saved the same moment twice");

  // the player came back: the live game is the one to keep
  Host_AutosaveVisible();
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "meta not consumed on visible",
  );
});

Deno.test("autosave: coming back to the page keeps an autosave an earlier page wrote", () => {
  Host_AutosaveVisible(); // forget any write by an earlier test
  localStorage.setItem(
    AUTOSAVE_META_KEY,
    Autosave_EncodeMeta(Date.now(), MAP),
  );
  try {
    Host_AutosaveVisible();
    assert(
      localStorage.getItem(AUTOSAVE_META_KEY) !== null,
      "an earlier page's autosave was consumed",
    );
  } finally {
    localStorage.removeItem(AUTOSAVE_META_KEY);
  }
});

Deno.test("autosave: a full localStorage writes nothing and leaves no meta", async () => {
  await headless_map(MAP);
  for (let i = 0; i < 30; i++) headless_frame();
  Host_AutosaveVisible(); // a fresh moment for the duplicate guard
  localStorage.removeItem(SLOT_KEY);
  localStorage.removeItem(AUTOSAVE_META_KEY);

  // headless_init's localStorage is a plain in-memory object, so its
  // setItem can be swapped (on a real Storage this would store a key)
  const setItem = localStorage.setItem;
  localStorage.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  let saved;
  try {
    saved = Host_AutoSave();
  } finally {
    localStorage.setItem = setItem;
  }
  assert(saved === false, "reported a save that failed");
  assert(localStorage.getItem(SLOT_KEY) === null, "slot written");
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "meta written with no save behind it",
  );
});

Deno.test("autosave: refusals match save, without printing", () => {
  const check = (what, setup) => {
    localStorage.removeItem(SLOT_KEY);
    localStorage.removeItem(AUTOSAVE_META_KEY);
    Host_AutosaveVisible();
    const printed = [];
    const restore = setup();
    Con_SetPrintFunctions(
      (fmt) => printed.push(fmt),
      (fmt) => printed.push(fmt),
    );
    try {
      assert(Host_AutoSave() === false, what + ": saved");
      assert(
        localStorage.getItem(SLOT_KEY) === null,
        what + ": wrote the slot",
      );
      assert(printed.length === 0, what + ": printed " + printed.join(""));
    } finally {
      Con_SetPrintFunctions(Con_Printf, Con_DPrintf); // as Host_Init set them
      restore();
    }
  };

  check("intermission", () => {
    const old = cl.intermission;
    cl.intermission = 1;
    return () => {
      cl.intermission = old;
    };
  });
  check("multiplayer", () => {
    const old = svs.maxclients;
    svs.maxclients = 2;
    return () => {
      svs.maxclients = old;
    };
  });
  check("nomonsters", () => {
    const old = sv.nomonsters;
    sv.nomonsters = true;
    return () => {
      sv.nomonsters = old;
    };
  });
  check("demo playback", () => {
    const old = cls.demoplayback;
    cls.demoplayback = true;
    return () => {
      cls.demoplayback = old;
    };
  });
  check("dead player", () => {
    const v = svs.clients[0].edict.v;
    const old = v.health;
    v.health = 0;
    return () => {
      v.health = old;
    };
  });
  check("not spawned", () => {
    const old = svs.clients[0].spawned;
    svs.clients[0].spawned = false;
    return () => {
      svs.clients[0].spawned = old;
    };
  });
  check("no local game", () => {
    const old = sv.active;
    sv.active = false;
    return () => {
      sv.active = old;
    };
  });
  check("web_autosave 0", () => {
    const old = Cvar_FindVar("web_autosave").value;
    Cvar_SetValue("web_autosave", 0);
    return () => {
      Cvar_SetValue("web_autosave", old);
    };
  });
});

Deno.test("autosave: the offer loads the autosave on yes and consumes it", async () => {
  await headless_map(MAP);
  for (let i = 0; i < 30; i++) headless_frame();
  assert(Host_AutoSave() === true, "saved");

  // a fresh page load: no game running
  cbufRun("disconnect");
  assert(sv.active === false, "server still active");

  // the browser plays the title demo behind the main menu: not a game, so
  // the offer still comes
  const state = cls.state;
  cls.state = ca_connected;
  cls.demoplayback = true;
  let offered = false;
  try {
    for (let i = 0; i < 10 && offered === false; i++) {
      offered = Host_MaybeOfferContinue();
    }
  } finally {
    cls.state = state;
    cls.demoplayback = false;
  }

  assert(
    offered === true && Key_ModalActive() === true,
    "no prompt over the title demo",
  );

  Key_Event("y".charCodeAt(0), true);
  Key_Event("y".charCodeAt(0), false);
  assert(Key_ModalActive() === false, "prompt still up");
  assert(localStorage.getItem(AUTOSAVE_META_KEY) === null, "not consumed");

  await headless_wait_signon();
  assert(
    sv.active === true && sv.name === MAP,
    "autosave not loaded: " + sv.name,
  );
});

Deno.test("autosave: no on declines and map consumes", () => {
  localStorage.setItem(
    AUTOSAVE_META_KEY,
    Autosave_EncodeMeta(Date.now(), MAP),
  );
  cbufRun("disconnect");
  let offered = false;
  for (let i = 0; i < 10 && offered === false; i++) {
    offered = Host_MaybeOfferContinue();
  }
  assert(Key_ModalActive() === true, "no prompt");
  Key_Event("n".charCodeAt(0), true);
  Key_Event("n".charCodeAt(0), false);
  assert(sv.active === false, "a decline started a game");
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "decline did not consume",
  );

  localStorage.setItem(
    AUTOSAVE_META_KEY,
    Autosave_EncodeMeta(Date.now(), MAP),
  );
  cbufRun("map " + MAP);
  assert(
    localStorage.getItem(AUTOSAVE_META_KEY) === null,
    "map did not consume",
  );
});

function cbufRun(text) {
  Cbuf_AddText(text + "\n");
  headless_frame();
}

// --- Ironwail's autosave during play (host.ts Host_CheckAutosave) ---

const AUTOSAVE_PREFIX = "quake_save_autosave/";
const LEVEL_KEY = AUTOSAVE_PREFIX + MAP;

const player = () => svs.clients[0].edict.v;

async function newGame() {
  cbufRun("map " + MAP);
  await headless_wait_signon();
  for (let i = 0; i < 30; i++) headless_frame();
  removeSaves();
}

function removeSaves() {
  for (const key of Storage_ListSettingKeys()) {
    if (key.startsWith("quake_save_")) localStorage.removeItem(key);
  }
}

// A healthy player standing still, `elapsed` seconds after the last autosave
function calm(elapsed) {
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
  Object.assign(sv.autosave, {
    secret_boost: 0,
    prev_health: 100,
    prev_secrets: qcvm.pr_global_struct.found_secrets,
    time: 1000 - elapsed,
    hurt_time: 0,
    shoot_time: 0,
    cheat: 0,
  });
}

// Runs one check and the command it queued
function checkSaves() {
  localStorage.removeItem(LEVEL_KEY);
  Host_CheckAutosave();
  Cbuf_Execute();
  return localStorage.getItem(LEVEL_KEY) !== null;
}

Deno.test("sv_autosave: Ironwail's cvars, defaults and archive flags", () => {
  for (
    const [name, value] of [
      ["sv_autosave", "1"],
      ["sv_autosave_interval", "30"],
      ["sv_autoload", "2"],
    ]
  ) {
    const cvar = Cvar_FindVar(name);
    assert(cvar !== null && cvar.default_string === value, name + " default");
    assert(cvar.archive === true, name + " is not archived");
  }
});

Deno.test("sv_autosave: saves autosave/<map> once the interval has passed", async () => {
  await newGame();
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

Deno.test("sv_autosave: what holds a save back", async () => {
  await newGame();
  const held = (what, change, elapsed = 100) => {
    calm(elapsed);
    const undo = change();
    try {
      assert(checkSaves() === false, what + ": saved");
    } finally {
      if (undo !== undefined) undo();
    }
  };
  const cvar = (name, value) => () => {
    const old = Cvar_FindVar(name).value;
    Cvar_SetValue(name, value);
    return () => Cvar_SetValue(name, old);
  };

  held("sv_autosave 0", cvar("sv_autosave", 0));
  held("interval 0", cvar("sv_autosave_interval", 0));
  held("multiplayer", () => {
    svs.maxclients = 2;
    return () => svs.maxclients = 1;
  });
  held("intermission", () => {
    cl.intermission = 1;
    return () => cl.intermission = 0;
  });
  held("dead", () => {
    player().health = 0;
  });
  held("just hurt", () => {
    player().health = 90;
  });
  held("hurt 2 s ago", () => {
    sv.autosave.hurt_time = 998;
  });
  held("firing", () => {
    player().button0 = 1;
  });
  held("fired 2 s ago", () => {
    sv.autosave.shoot_time = 998;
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
    Cvar_SetValue("sv_autosave_interval", 1);
    return () => Cvar_SetValue("sv_autosave_interval", 30);
  }, 2);
  held("time with cheats", () => {
    sv.autosave.cheat = 80;
  });

  // time with cheats on is counted and nothing else is
  calm(100);
  player().movetype = MOVETYPE_NOCLIP;
  const frametime = host_timing.host_frametime;
  host_timing.host_frametime = 0.5;
  try {
    Host_CheckAutosave();
  } finally {
    host_timing.host_frametime = frametime;
    player().movetype = MOVETYPE_WALK;
  }
  assert(sv.autosave.cheat === 0.5, "cheat time " + sv.autosave.cheat);
});

Deno.test("sv_autosave: Ironwail's score", async () => {
  await newGame();
  const at = (what, elapsed, change, saves) => {
    calm(elapsed);
    change();
    assert(checkSaves() === saves, what);
  };
  const health = (now, before = now) => () => {
    player().health = now;
    sv.autosave.prev_health = before;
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
    sv.autosave.prev_secrets = -1;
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

Deno.test("sv_autosave: the server frame checks, and the save command runs", async () => {
  await newGame();
  calm(100);
  headless_frame(); // Host_ServerFrame queues the command
  headless_frame(); // which runs
  assert(localStorage.getItem(LEVEL_KEY) !== null, "no autosave from a frame");
});

Deno.test("sv_autosave: only one autosave/ save is kept in storage", async () => {
  await newGame();
  localStorage.setItem(AUTOSAVE_PREFIX + "other", "old");
  localStorage.setItem(SLOT_KEY, "web slot");
  localStorage.setItem("quake_save_s0", "player save");
  calm(30);
  assert(checkSaves() === true, "no save");
  assert(
    localStorage.getItem(AUTOSAVE_PREFIX + "other") === null,
    "the other map's autosave stayed",
  );
  assert(localStorage.getItem(SLOT_KEY) === "web slot", "web slot removed");
  assert(localStorage.getItem("quake_save_s0") === "player save", "s0");
});

// --- Ironwail's autoload (host_cmd.c Host_AutoLoad) ---
// Each test that depends on sv_autoload sets it, so a config can't change what
// it sees.

// ammo_shells marks which state came back: the base's progs give none at a new
// level start
const NEW_LEVEL_SHELLS = 0;
const mark = (n) => player().ammo_shells = n;

async function die(command = "restart") {
  player().health = 0;
  Cbuf_AddText(command + "\n");
  Cbuf_Execute();
  await headless_wait_signon();
}

async function withAutoload(value, fn) {
  const saved = Cvar_FindVar("sv_autoload").string;
  Cvar_SetValue("sv_autoload", value);
  try {
    await fn();
  } finally {
    Cvar_SetValue("sv_autoload", Number(saved));
  }
}

function expectShells(n, what) {
  assert(
    player().ammo_shells === n,
    what + ": " + player().ammo_shells + " shells, not " + n,
  );
}

Deno.test("sv_autoload: death loads the last autosave, save or load", async () => {
  await withAutoload(2, async () => {
    await newGame();
    calm(30);
    mark(61);
    assert(checkSaves() === true, "no autosave");
    mark(3);
    await die();
    expectShells(61, "after the autosave");
    assert(player().health === 100, "still dead");
    assert(sv.time - sv.autosave.time < 1, "autosave time after a load");

    mark(62);
    cbufRun("save s0");
    mark(3);
    await die();
    expectShells(62, "after a manual save");

    mark(63);
    cbufRun("save s1");
    cbufRun("load s0");
    await headless_wait_signon();
    mark(3);
    await die();
    expectShells(62, "after a load");
  });
});

Deno.test("sv_autoload: 0 never, 2 when dead, 3 always", async () => {
  const run = async (value, alive, loads) => {
    await newGame();
    mark(61);
    cbufRun("save s0");
    mark(3);
    await withAutoload(value, async () => {
      if (alive) {
        cbufRun("restart");
        await headless_wait_signon();
      } else {
        await die();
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

Deno.test("sv_autoload: 1 asks, and no restarts the level", async () => {
  await withAutoload(1, async () => {
    for (const [key, shells] of [["y", 61], ["n", NEW_LEVEL_SHELLS]]) {
      await newGame();
      mark(61);
      cbufRun("save s0");
      mark(3);
      player().health = 0;
      Cbuf_AddText("restart\n");
      Cbuf_Execute();
      assert(Key_ModalActive() === true, "no prompt");
      expectShells(3, "did not wait for the answer");
      cbufRun("restart"); // the progs ask again while the prompt is up
      expectShells(3, "a second restart did not wait");

      Key_Event(key.charCodeAt(0), true);
      Key_Event(key.charCodeAt(0), false);
      cbufRun("");
      await headless_wait_signon();
      expectShells(shells, "answer " + key);
      if (key === "n") assert(sv.lastsave === "", "lastsave kept");
    }
  });
});

Deno.test("sv_autoload: 1, an answer after the game moved on does nothing", async () => {
  await withAutoload(1, async () => {
    await newGame();
    cbufRun("save s0");
    player().health = 0;
    cbufRun("restart");
    assert(Key_ModalActive() === true, "no prompt");
    cbufRun("map " + MAP);
    await headless_wait_signon();
    mark(7);
    Key_Event("n".charCodeAt(0), true);
    Key_Event("n".charCodeAt(0), false);
    cbufRun("");
    await headless_wait_signon();
    expectShells(7, "the old prompt restarted the new game");
  });
});

Deno.test("sv_autosave: a full storage gives up the autosave for another save", async () => {
  await newGame();
  const setItem = localStorage.setItem;
  // full for as long as an autosave/ save is there
  const fill = () => {
    localStorage.setItem = (key, value) => {
      if (
        Storage_ListSettingKeys().some((k) => k.startsWith(AUTOSAVE_PREFIX))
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
        assert(Host_AutoSave() === true, "hidden-tab save failed");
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
    Host_AutosaveVisible();
  }
});

Deno.test("sv_autoload: no save, or a lost one, restarts the level", async () => {
  await withAutoload(2, async () => {
    await newGame();
    assert(sv.lastsave === "", "lastsave after map");
    mark(3);
    await die();
    expectShells(NEW_LEVEL_SHELLS, "no save");

    cbufRun("save s0");
    localStorage.removeItem("quake_save_s0");
    mark(3);
    await die();
    expectShells(NEW_LEVEL_SHELLS, "lost save");

    cbufRun("save s0");
    localStorage.setItem("quake_save_s0", "4\nold version\n");
    mark(3);
    await die();
    expectShells(NEW_LEVEL_SHELLS, "wrong version");
  });
});

Deno.test("sv_autoload: changelevel to the same map loads, another map forgets", async () => {
  await withAutoload(2, async () => {
    await newGame();
    mark(61);
    cbufRun("save s0");
    mark(3);
    await die("changelevel " + MAP);
    expectShells(61, "same map");

    sv.autosave.time = 5000;
    cbufRun("map " + MAP);
    await headless_wait_signon();
    assert(sv.lastsave === "" && sv.autosave.time === 0, "state kept over map");

    cbufRun("save s0");
    cbufRun("changelevel " + GD_BASE_MAPS.next);
    for (let i = 0; i < 200 && sv.name !== GD_BASE_MAPS.next; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      headless_frame();
    }
    await headless_wait_signon();
    assert(sv.name === GD_BASE_MAPS.next, "no changelevel: " + sv.name);
    assert(sv.lastsave === "", "lastsave kept over changelevel");
    removeSaves();
  });
});
