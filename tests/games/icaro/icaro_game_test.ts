// Icaro's own game (src/games/icaro/) on Icaro's base, with the headless host:
// its menus, its HUD, and what it leaves to a client program (csprogs.dat).
// The process holds one host, so the tests share it and run in order.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import {
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import {
  cbufExecute,
  cmdExecuteString,
  cmdExists,
} from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { cvarFindVar, cvarSet } from "../../../src/console/cvar.ts";
import {
  SOLID_BBOX,
  SOLID_NOT,
  SOLID_TRIGGER,
  STAT_HEALTH,
} from "../../../src/sim/limits.ts";
import {
  MOVETYPE_PUSH,
  MOVETYPE_TOSS,
} from "../../../src/sim/edict_constants.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import { keyEvent } from "../../../src/console/keys/keys.ts";
import { hostWriteConfiguration } from "../../../src/host/startup.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { OP_ADD_F, OP_DONE } from "../../../src/vm/opcodes.ts";
import { clQcvm } from "../../../src/vm/progs_state.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { sv, svs } from "../../../src/server/state.ts";
import { touchPort } from "../../../src/platform/ports/touch_port.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  key_game,
  key_menu,
} from "../../../src/platform/key_codes.ts";
import {
  agentAttach,
  agentDetach,
  agentHelp,
  agentKey,
  agentMenu,
  agentObserve,
  agentRLObserve,
  agentRLSpec,
  agentStep,
} from "../../../apps/headless/agent/api.ts";
import { defaultCfg } from "../../../src/games/icaro/default_cfg.ts";
import { mAgentState, mMenuRows } from "../../../src/ui/menu/dispatch.ts";
import { menuGame } from "../../../src/ui/menu/game.ts";
import {
  m_credits,
  m_gameoptions,
  m_load,
  m_main,
  m_multiplayer,
  m_none,
  m_options,
  m_quit,
  m_save,
  menuState,
} from "../../../src/ui/menu/menu_state.ts";
import { qcServices } from "../../../src/games/shared/qc_services.ts";
import { svEntityGame } from "../../../src/server/entity_game.ts";
import {
  edAlloc,
  edClearEdict,
  edFindFunctionIndex,
  edFree,
  edParseEdict,
  edWrite,
  prExtfields,
} from "../../../src/vm/edict.ts";
import { edRows, prEdicts, prGetString } from "../../../src/vm/progs.ts";
import { entityIndex } from "@phughesmcr/miski";
import { assertThrows } from "@std/assert";
import { scrSetAgentHook } from "../../../src/ui/screen/center_print.ts";
import {
  msgReadByte,
  msgReadCoord,
  msgReadString,
} from "../../../src/net/msg_read.ts";
import {
  MULTICAST_ALL_U,
  MULTICAST_ONE_R,
  MULTICAST_PVS_U,
} from "../../../src/game-api/entity_game.ts";

const printed = [];
conSetAgentHook((txt) => printed.push(txt));
await TD_WithBasePak((pak) =>
  headlessInit(contentGame, { pak, menuPorts: null })
);
conSetAgentHook(null);
// vidGetPixelRatio reads it; after hostInit, which adds listeners to a window
globalThis.window ??= { devicePixelRatio: 1 };

const client = gameClientState.client;

function press(key) {
  keyEvent(key, true);
  keyEvent(key, false);
}

const labels = () => mMenuRows().map((row) => row.label).join(", ");

/** Opens the main menu and chooses the row with this label. */
function choose(label) {
  cmdExecuteString("menu_main", srcCommand);
  const target = mMenuRows().findIndex((row) => row.label === label);
  assert(target >= 0, "no row " + label + " in " + labels());
  for (let i = 0; i < 10 && mAgentState().cursor !== target; i++) {
    press(K_DOWNARROW);
  }
  assertEqual(mAgentState().cursor, target, "the cursor reaches " + label);
  press(K_ENTER);
}

/** What fn draws: how many pictures, and the characters and strings. */
function drawn(fn) {
  const saved = { ...qcServices };
  const out = { pics: 0, subpics: [], text: "", strings: [] };
  Object.assign(qcServices, {
    drawPic: () => out.pics++,
    drawTransPic: () => out.pics++,
    drawSubPic: (_x, _y, _pic, srcY) => out.subpics.push(srcY),
    drawCharacter: (_x, _y, c) => out.text += String.fromCharCode(c & 127),
    drawString: (_x, _y, str) => out.strings.push(str),
  });
  try {
    fn();
  } finally {
    Object.assign(qcServices, saved);
  }
  return out;
}

function withHealth(health, fn) {
  const saved = cl.stats[STAT_HEALTH];
  cl.stats[STAT_HEALTH] = health;
  try {
    return fn();
  } finally {
    cl.stats[STAT_HEALTH] = saved;
  }
}

Deno.test("icaro: it starts with nothing unknown or missing", () => {
  const text = printed.join("");
  assert(!/unknown command|failed to load/i.test(text), text);
  for (const name of ["give", "menu_main", "+showscores"]) {
    assert(cmdExists(name), name + " is missing");
  }
  assert(cvarFindVar("hudstyle") === null, "Quake's HUD was registered");
});

Deno.test("icaro: every command its default config binds exists", () => {
  for (const m of defaultCfg.matchAll(/^bind \S+ "?([^"\n]+)"?$/gm)) {
    for (const command of m[1].split(";")) {
      const name = command.trim().split(" ")[0];
      assert(cmdExists(name), name + " is missing");
    }
  }
});

Deno.test("icaro: the menu before a game has no Continue or Save", () => {
  cmdExecuteString("menu_main", srcCommand);
  assertEqual(labels(), "New Game, Load, Rooms, Options, Quit", "rows");
  press(K_ESCAPE);
});

Deno.test("icaro: it plays the base's maps", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  assertEqual(cls.state, ca_connected, "cls.state");
  assertEqual(cls.signon, SIGNONS, "cls.signon");
  assertEqual(sv.name, GD_BASE_MAPS.hub, "map");
  assertEqual(cl.stats[STAT_HEALTH], 100, "health");

  const time = cl.time;
  for (let i = 0; i < 72; i++) headlessFrame();
  assert(cl.time - time > 0.9, "a second of frames ran " + (cl.time - time));

  cmdExecuteString("give h 42", srcCommand);
  for (let i = 0; i < 10; i++) headlessFrame();
  assertEqual(cl.stats[STAT_HEALTH], 42, "give h");
});

Deno.test("icaro: the agent reports health and menus, and the rl spec matches", async () => {
  agentAttach("lockstep");
  try {
    const text = agentObserve({ events: false });
    assert(text.includes("hp=42"), text);
    assert(!/\bweapon=/.test(text), text);
    assert(!/\barmor=/.test(text), text);
    assert(!/\bkeys=/.test(text), text);
    const json = agentObserve({ format: "json", events: false });
    assertEqual(json.player.hp, 42, "hp");
    assertEqual(json.player.weapon, undefined, "no weapon");
    assertEqual(json.player.armor, undefined, "no armor");
    assertEqual(json.player.keys, undefined, "no keys");
    assertEqual(json.player.powerups, undefined, "no powerups");
    const step = await agentStep({ buttons: "forward" }, 4, { events: false });
    assert(step.includes("hp="), step.split("\n")[0]);
    const help = agentHelp();
    assert(help.startsWith("Icaro Engine agent API"), help.slice(0, 40));
    assert(!help.includes("axe"), "help names a Quake weapon");
    agentKey("escape");
    const menu = agentMenu();
    assert(menu !== null && menu.menu === "main", JSON.stringify(menu));
    assert(menu.rows.some((row) => row.label === "Options"), "options row");
    agentKey("escape");
    const spec = agentRLSpec({ ents: 2, rays: 4, map: 0 });
    const obs = agentRLObserve({ ents: 2, rays: 4, map: 0 });
    assertEqual(obs.length, spec.size, "rl size " + obs.length);
    const names = spec.fields.map((field) => field.name);
    assert(names.includes("health") && names.includes("time"), names.join(" "));
    assert(
      !names.includes("weapon") && !names.includes("armor"),
      names.join(" "),
    );
    assertEqual(spec.action.nvec.at(-1), 1, "weapon action");
  } finally {
    if (agentMenu() !== null) agentKey("escape");
    agentDetach();
  }
});

Deno.test("icaro: each main menu row opens its screen, and escape leaves it", () => {
  cmdExecuteString("menu_main", srcCommand);
  assertEqual(
    labels(),
    "Continue, New Game, Load, Save, Rooms, Options, Quit",
    "rows in a game",
  );
  // the menu port has the rows the game shows, cursor on one of them
  const main = client.menuState();
  assertEqual(main.name, "main", "main's name");
  assertEqual(main.rows.map((row) => row.id)[0], "main.continue", "first id");
  assert(
    main.cursor >= 0 && main.cursor < main.rows.length,
    "cursor " + main.cursor,
  );
  assert(
    main.rows.every((row) =>
      row.kind === "button" && row.min === null && row.caret === null
    ),
    "buttons",
  );

  for (
    const [label, state] of [
      ["Load", m_load],
      ["Save", m_save],
      ["Rooms", m_multiplayer],
      ["Options", m_options],
      ["Quit", m_quit],
    ]
  ) {
    choose(label);
    assertEqual(menuState.mState, state, label + "'s screen");
    drawn(() => client.drawMenu());
    press(K_ESCAPE);
    assertEqual(menuState.mState, m_main, "escape from " + label);
  }

  choose("Continue");
  assertEqual(menuState.mState, m_none, "Continue closes the menu");
  assertEqual(keyState.keyDest, key_game, "and goes back to the game");

  cmdExecuteString("menu_credits", srcCommand);
  assertEqual(menuState.mState, m_credits, "credits");
  assert(
    drawn(() => client.drawMenu()).text.includes("Icaro Engine"),
    "the credits name the engine",
  );
  // the menu port: each drawn line a row, the last the source code
  const credits = client.menuState();
  assertEqual(credits.name, "credits", "credits' name");
  assertEqual(
    credits.rows.map((row) => row.label).join("|"),
    "Icaro Engine|Based on three-quake by mrdoob|With code from|" +
      "Quake, by id Software|QuakeSpasm and Ironwail|Colours|" +
      "Quake's palette (public domain)|Source code|" +
      "github.com/phughesmcr/icaro-engine",
    "credits' rows",
  );
  press(K_ESCAPE);
  assertEqual(menuState.mState, m_options, "credits go back to Options");
  press(K_ESCAPE);
  press(K_ESCAPE);
  assertEqual(keyState.keyDest, key_game, "escape closes the main menu");
});

Deno.test("icaro: the main menu draws the rows that show, from the base's art", () => {
  cmdExecuteString("menu_main", srcCommand);
  let out = drawn(() => client.drawMenu());
  // Continue to Quit, 20 pixels each; Launcher is the app's
  assertEqual(out.subpics.join(), "0,20,40,60,80,100,120", "rows");

  // Save goes with a single player game
  const saved = svs.maxclients;
  svs.maxclients = 4;
  try {
    out = drawn(() => client.drawMenu());
    assertEqual(out.subpics.join(), "0,20,40,80,100,120", "rows in a room");
  } finally {
    svs.maxclients = saved;
  }
  press(K_ESCAPE);
});

Deno.test("icaro: a room can start on any mounted map", () => {
  cmdExecuteString("menu_gameoptions", srcCommand);
  assertEqual(menuState.mState, m_gameoptions, "screen");
  const { rooms } = menuGame;
  const [episode] = rooms.episodes();
  const names = [];
  for (let i = 0; i < episode.levels; i++) names.push(rooms.level(i).name);
  assertEqual(names.join(), "start,next", "levels");
  drawn(() => client.drawMenu());
  press(K_ESCAPE);
  press(K_ESCAPE);
  press(K_ESCAPE);
});

Deno.test("icaro: the HUD is a face and the health's digits", () => {
  const pics = (health) => withHealth(health, () => drawn(client.drawHud).pics);
  assertEqual(pics(100), 4, "100");
  assertEqual(pics(42), 3, "42");
  assertEqual(pics(7), 2, "7");
  assertEqual(pics(0), 2, "0");
  assertEqual(pics(-30), 2, "below 0 shows 0");
  assertEqual(client.hudLines(100, 1), 0, "lines taken from the view");

  const rect = () => touchPort.sbarGetFootprint()[0];
  assert(rect().w > 0 && rect().h > 0, "the touch controls know its place");

  const viewsize = cvarFindVar("viewsize").string;
  cvarSet("viewsize", "120");
  try {
    assertEqual(pics(100), 0, "viewsize 120 hides it");
    assertEqual(rect().w, 0, "its place then");
  } finally {
    cvarSet("viewsize", viewsize);
  }
});

Deno.test("icaro: +showscores lists the players, most frags first", () => {
  const saved = { scores: cl.scores, maxclients: cl.maxclients };
  const player = (name, frags) => ({ name, frags, colors: 0 });
  cl.maxclients = 4;
  cl.scores = [
    player("ann", 3),
    player("", 0),
    player("bob", 12),
    player("cat", -1),
  ];
  try {
    assertEqual(drawn(client.drawHud).strings.length, 0, "not held");
    cmdExecuteString("+showscores", srcCommand);
    const out = drawn(client.drawHud);
    assertEqual(out.strings.join(), "bob,ann,cat", "names");
    // each number is drawn from its last digit
    assertEqual(out.text, "2131-", "frags");
    cmdExecuteString("-showscores", srcCommand);
    assertEqual(drawn(client.drawHud).strings.length, 0, "released");

    cl.intermission = 1;
    assertEqual(drawn(client.drawHud).pics, 0, "no health at intermission");
    const over = drawn(client.drawIntermission);
    assertEqual(over.strings.length, 3, "players at intermission");
    assertEqual(over.pics, 1, "its title");
  } finally {
    cl.intermission = 0;
    cmdExecuteString("-showscores", srcCommand);
    Object.assign(cl, saved);
  }
});

Deno.test("icaro: a csprogs.dat HUD replaces it", () => {
  const w = new ProgsWriter();
  const one = w.float(1);
  const runs = {};
  for (const name of ["CSQC_DrawHud", "CSQC_DrawScores"]) {
    const ofs = runs[name] = w.global("n_" + name, 2);
    w.function(name, {}, () => [[OP_ADD_F, ofs, one, ofs], [OP_DONE]]);
  }
  const data = w.build({ crc: PROGHEADER_CRC });
  const ran = (name) => clQcvm.prGlobalsFloat[runs[name]];

  assert(clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null), "load");
  try {
    assertEqual(drawn(client.drawHud).pics, 0, "the game's pictures");
    assertEqual(ran("CSQC_DrawHud"), 1, "CSQC_DrawHud runs");
    assertEqual(client.hudLines(100, 1), 0, "lines taken from the view");
    assertEqual(touchPort.sbarGetFootprint()[0].w, 0, "footprint");

    const before = ran("CSQC_DrawScores");
    cl.intermission = 1;
    assertEqual(drawn(client.drawIntermission).pics, 0, "intermission");
    assertEqual(ran("CSQC_DrawScores"), before + 1, "CSQC_DrawScores runs");
  } finally {
    cl.intermission = 0;
    clShutdownCSProgs();
  }
  assert(drawn(client.drawHud).pics > 0, "the health is back without it");
});

Deno.test("icaro: New Game asks before it ends a game", () => {
  choose("New Game");
  assert(sv.active, "the game still runs");
  press(K_ESCAPE);
  cbufExecute();
  assert(sv.active, "and does after escape");
  assertEqual(keyState.keyDest, key_menu, "back at the menu");
  press(K_ESCAPE);
});

Deno.test("icaro: a config saved under Quake's module runs, and Quake's settings outlive this one's", () => {
  const volume = cvarFindVar("volume").string;
  localStorage.setItem("quake_cvar_hudstyle", "2"); // as Quake's module leaves it
  localStorage.setItem(
    "quake_config",
    'bind "1" "impulse 1"\nhudstyle "2"\nvolume "0.25"\nscr_sbaralpha "1"\n',
  );
  const lines = [];
  conSetAgentHook((txt) => lines.push(txt));
  try {
    cmdExecuteString("exec config.cfg", srcCommand);
    cbufExecute();
    assertEqual(/unknown/i.test(lines.join("")), false, lines.join(""));
    assertEqual(cvarFindVar("volume").value, 0.25, "a setting both have");
    assertEqual(hostWriteConfiguration(), true, "saved");
    const config = localStorage.getItem("quake_config");
    assert(config.includes('bind "1" "impulse 1"'), "Quake's key");
    assertEqual(localStorage.getItem("quake_cvar_hudstyle"), "2", "hudstyle");
  } finally {
    conSetAgentHook(null);
    cvarSet("volume", volume);
  }
});

// trigger_ts_print, the first TypeScript entity (src/games/icaro/ts_entities.ts)

const MESSAGE = "a TypeScript trigger";

/**
 * Loads the hub with a trigger_ts_print where the player stands, or `up`
 * units above.
 */
async function hubWithTsPrint(fn, up = 0) {
  await headlessMap(GD_BASE_MAPS.hub);
  const p = sv.edicts[1].v.origin;
  const o = [p[0], p[1], p[2] + up];
  const wm = sv.worldmodel;
  // the model stays cached, and each load of it sets its entities again
  // (Mod_LoadEntities): append to whatever it sets
  let loaded = wm.entities;
  Object.defineProperty(wm, "entities", {
    configurable: true,
    get: () =>
      loaded +
      '{\n"classname" "trigger_ts_print"\n"origin" "' +
      o[0] + " " + o[1] + " " + o[2] + '"\n"message" "' + MESSAGE + '"\n}\n',
    set: (v) => loaded = v,
  });
  // the player can touch it in the frames the map's signon runs
  const prints = [];
  scrSetAgentHook((str) => prints.push(str));
  try {
    try {
      await headlessMap(GD_BASE_MAPS.hub);
    } finally {
      delete wm.entities;
      wm.entities = loaded;
    }
    await fn(prints);
  } finally {
    scrSetAgentHook(null);
  }
}

function tsPrintEdict() {
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && prGetString(e.v.classname) === "trigger_ts_print") return e;
  }
  return null;
}

function framesUntil(seconds) {
  const end = sv.time + seconds;
  // bounded, since a Host_Error stops the server's clock
  for (let i = 0; i < seconds * 200 && sv.time < end; i++) headlessFrame();
  assert(sv.time >= end, "the server ran to " + end + ", not " + sv.time);
}

Deno.test("icaro: trigger_ts_print spawns, prints to a client that walks into it, and rearms after 2 s", async () => {
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    assert(e !== null, "a trigger_ts_print spawned");
    assert(e.tsTouch !== 0, "its touch is TypeScript's");
    assertEqual(e.v.touch, 0, "its QuakeC touch");
    for (let i = 0; i < 10 && prints.length === 0; i++) headlessFrame();
    assertEqual(prints.join("|"), MESSAGE, "the client's centerprint");
    assertEqual(e.v.solid, SOLID_NOT, "it rests");
    assert(e.tsThink !== 0, "it thinks");
    // it was touched in this frame or one the signon ran
    const wait = e.v.nextthink - sv.time;
    assert(wait > 1.5 && wait <= 2, "it rearms in 2 s: " + wait);

    framesUntil(1.5);
    assertEqual(prints.length, 1, "no print while it rests");
    framesUntil(1);
    assertEqual(prints.length, 2, "it rearms and the client touches it again");
  });
});

Deno.test("icaro: a freed trigger_ts_print has no handlers, and a save keeps them by name", async () => {
  await hubWithTsPrint(() => {
    const e = tsPrintEdict();
    headlessFrame(); // touched, so it has a think as well
    assert(e.tsThink !== 0 && e.tsTouch !== 0, "both handlers");

    const lines = [];
    edWrite(lines, e);
    assert(lines.includes('"ts_think" "ts_print_rearm"'), lines.join("\n"));
    assert(lines.includes('"ts_touch" "ts_print_touch"'), lines.join("\n"));

    const copy = edAlloc();
    edParseEdict(lines.slice(1).join("\n"), copy);
    assertEqual(copy.tsThink, e.tsThink, "think by name");
    assertEqual(copy.tsTouch, e.tsTouch, "touch by name");

    printed.length = 0;
    conSetAgentHook((txt) => printed.push(txt));
    const other = edAlloc();
    try {
      edParseEdict('"ts_think" "no_such_think"\n}\n', other);
    } finally {
      conSetAgentHook(null);
    }
    assertEqual(other.tsThink, 0, "an unknown name leaves none");
    assert(printed.join("").includes("no_such_think"), printed.join(""));

    edFree(e);
    assertEqual(e.tsThink, 0, "think after edFree");
    assertEqual(e.tsTouch, 0, "touch after edFree");
    edFree(copy);
    edFree(other);
  });
});

Deno.test("icaro: a classname QuakeC spawns is QuakeC's, though TypeScript registers it", async () => {
  const spawned = [];
  svEntityGame.registerSpawn("info_player_start", (ent) => spawned.push(ent));
  await headlessMap(GD_BASE_MAPS.hub);
  assertEqual(spawned.length, 0, "TypeScript's spawn ran");
  let found = false;
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && prGetString(e.v.classname) === "info_player_start") {
      found = true;
    }
  }
  assert(found, "QuakeC's info_player_start spawned");
});

const tsHandle = (e) => edRows(prEdicts()).handles[e.index];

Deno.test("icaro: a QuakeC think or touch word wins over a TypeScript one, and setThink and setTouch clear the word", async () => {
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    const SUB_Null = edFindFunctionIndex("SUB_Null");
    assert(SUB_Null > 0, "SUB_Null");
    headlessFrame();
    assertEqual(e.v.solid, SOLID_NOT, "touched, so it rests");

    // the rearm is TypeScript's; a QuakeC think word runs instead. The
    // player stands in it, so a rearm would print again at once.
    e.v.think = SUB_Null;
    prints.length = 0;
    framesUntil(2.1);
    assertEqual(prints.length, 0, "QuakeC's think ran, not the rearm");
    assertEqual(e.v.solid, SOLID_NOT, "still resting");
    svEntityGame.setThink(tsHandle(e), e.tsThink);
    assertEqual(e.v.think, 0, "setThink clears the word");
    svEntityGame.setNextThink(tsHandle(e), sv.time);
    headlessFrame();
    assert(prints.length === 1 || e.v.solid === SOLID_TRIGGER, "the rearm ran");

    // the trigger is armed and the player stands in it
    prints.length = 0;
    const touch = e.tsTouch;
    e.v.touch = SUB_Null;
    framesUntil(0.5);
    assertEqual(prints.length, 0, "QuakeC's touch ran, not TypeScript's");
    svEntityGame.setTouch(tsHandle(e), touch);
    assertEqual(e.v.touch, 0, "setTouch clears the word");
    headlessFrame();
    assertEqual(prints.join("|"), MESSAGE, "TypeScript's touch ran");
  });
});

Deno.test("icaro: clearing an edict, live or not, clears its TypeScript handlers", async () => {
  await hubWithTsPrint(() => {
    headlessFrame();
    const e = tsPrintEdict();
    assert(e.tsThink !== 0 && e.tsTouch !== 0, "both handlers");
    edClearEdict(e); // live: clearFields
    assertEqual(e.tsThink + "," + e.tsTouch, "0,0", "a live edict");
    edFree(e);
    e.tsThink = 1; // as if left over
    e.tsTouch = 1;
    edClearEdict(e); // not live: Miski's createAt
    assertEqual(e.tsThink + "," + e.tsTouch, "0,0", "a freed slot");
    edFree(e);
  });
});

Deno.test("icaro: a pusher runs a TypeScript think, and a thrown entity a TypeScript touch", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const movetype = api.field("movetype");
  const origin = api.field("origin");
  const velocity = api.field("velocity");

  let thought = 0;
  const think = api.registerThink("test_pusher_think", () => thought++);
  const pusher = api.spawn();
  api.setFloat(pusher, movetype, MOVETYPE_PUSH);
  api.setThink(pusher, think);
  // a pusher thinks on its own clock, as QuakeC sets self.ltime + ...
  api.setNextThink(pusher, api.getFloat(pusher, api.field("ltime")) + 0.1);
  framesUntil(0.3);
  assertEqual(thought, 1, "svPhysicsPusher ran the think");

  const others = [];
  const touch = api.registerTouch(
    "test_toss_touch",
    (_self, other) => others.push(other),
  );
  const toss = api.spawn();
  api.setFloat(toss, movetype, MOVETYPE_TOSS);
  api.setSolid(toss, SOLID_BBOX);
  api.setSize(toss, [-1, -1, -1], [1, 1, 1]);
  api.setVector(toss, origin, sv.edicts[1].v.origin);
  api.setVector(toss, velocity, [0, 0, -800]);
  api.link(toss, false);
  api.setTouch(toss, touch);
  // as a missile: its owner, the player it starts in, doesn't block it
  api.setEntity(toss, api.field("owner"), tsHandle(sv.edicts[1]));
  framesUntil(0.5);
  assert(others.length > 0, "svImpact ran the touch");
  assertEqual(others[0], tsHandle(sv.edicts[0]), "on the world");
  api.remove(pusher);
  api.remove(toss);
  assert(!api.isAlive(toss), "remove frees it");
});

Deno.test("icaro: getEntity reads an entity field's handle, and the sentinel outside the table", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const enemy = api.field("enemy");
  const ent = api.spawn();
  assertEqual(api.getEntity(ent, enemy), tsHandle(sv.edicts[0]), "world");
  api.setEntity(ent, enemy, tsHandle(sv.edicts[1]));
  assertEqual(sv.edicts[entityIndex(ent)].v.enemy, 1, "the edict number");
  assertEqual(api.getEntity(ent, enemy), tsHandle(sv.edicts[1]), "player");
  assert(api.isClient(api.getEntity(ent, enemy)), "a client");
  assert(!api.isClient(ent), "not a client");
  assert(!api.isClient(tsHandle(sv.edicts[0])), "the world isn't a client");
  assert(
    !api.isClient(tsHandle(sv.edicts[svs.maxclients + 1])),
    "nor the slot after the last client's",
  );
  sv.edicts[entityIndex(ent)].v.enemy = sv.numEdicts + 3;
  assertEqual(api.getEntity(ent, enemy), 0xFFFFFFFF, "a slot never claimed");
  sv.edicts[entityIndex(ent)].v.enemy = edRows(prEdicts()).handles.length + 3;
  assertEqual(api.getEntity(ent, enemy), 0xFFFFFFFF, "outside the table");
  assertThrows(() => api.setEntity(ent, enemy, 0xFFFFFFFF), Error);
  api.remove(ent);
});

Deno.test("icaro: trigger_ts_print ignores a box that falls through it", async () => {
  // 56 above the player's origin: the trigger's box starts 8 above its head
  await hubWithTsPrint((prints) => {
    const e = tsPrintEdict();
    framesUntil(0.2);
    assertEqual(prints.length, 0, "the player is below it");
    assertEqual(e.v.solid, SOLID_TRIGGER, "armed");

    const api = svEntityGame;
    const drop = () => {
      const box = api.spawn();
      api.setFloat(box, api.field("movetype"), MOVETYPE_TOSS);
      api.setSolid(box, SOLID_BBOX);
      api.setSize(box, [-4, -4, -4], [4, 4, 4]);
      api.setVector(box, api.field("origin"), e.v.origin);
      api.link(box, false);
      framesUntil(0.3);
      api.remove(box);
      return box;
    };

    // a box falling from its middle touches it
    const own = e.tsTouch;
    const touched = [];
    api.setTouch(
      tsHandle(e),
      api.registerTouch(
        "test_spy_touch",
        (_self, other) => touched.push(other),
      ),
    );
    const first = drop();
    assert(touched.includes(first), "the box touched it");

    api.setTouch(tsHandle(e), own);
    drop();
    assertEqual(prints.length, 0, "no print for a box");
    assertEqual(e.v.solid, SOLID_TRIGGER, "still armed");
  }, 56);
});

Deno.test("icaro: a TS physics handler replaces an entity's movetype, and a client's", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const origin = api.field("origin");
  const velocity = api.field("velocity");
  assertEqual(api.field("customphysics"), -1, "the base's progs has none");

  // a tossed entity would fall; its physics holds it and counts
  const held = [];
  const hold = api.registerPhysics("test_hold", (self) => held.push(self));
  const box = api.spawn();
  api.setFloat(box, api.field("movetype"), MOVETYPE_TOSS);
  api.setSolid(box, SOLID_BBOX);
  api.setSize(box, [-4, -4, -4], [4, 4, 4]);
  api.setVector(box, origin, sv.edicts[1].v.origin);
  api.setVector(box, velocity, [0, 0, -800]);
  api.link(box, false);
  const z = sv.edicts[entityIndex(box)].v.origin[2];
  api.setPhysics(box, hold);
  framesUntil(0.2);
  assert(held.length > 0 && held.every((e) => e === box), "it ran on the box");
  assertEqual(sv.edicts[entityIndex(box)].v.origin[2], z, "the toss didn't");
  api.setPhysics(box, 0);
  framesUntil(0.2);
  assert(sv.edicts[entityIndex(box)].v.origin[2] < z, "it falls without");
  api.remove(box);

  // the player: svPhysicsClient runs it in place of the walk
  const player = tsHandle(sv.edicts[1]);
  const moved = [];
  const still = api.registerPhysics("test_player", (self) => moved.push(self));
  const start = [...sv.edicts[1].v.origin];
  api.setPhysics(player, still);
  try {
    api.setVector(player, velocity, [300, 0, 300]);
    framesUntil(0.2);
    assert(moved.length > 0, "it ran on the player");
    assertEqual([...sv.edicts[1].v.origin].join(), start.join(), "no walk");
  } finally {
    api.setPhysics(player, 0);
    api.setVector(player, velocity, [0, 0, 0]);
  }
});

Deno.test("icaro: a TS physics id is saved by name, and cleared with the edict", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const api = svEntityGame;
  const id = api.registerPhysics("test_saved", () => {});
  const ent = api.spawn();
  const e = sv.edicts[entityIndex(ent)];
  api.setPhysics(ent, id);
  const lines = [];
  edWrite(lines, e);
  assert(lines.includes('"ts_physics" "test_saved"'), lines.join("\n"));
  const copy = edAlloc();
  edParseEdict(lines.slice(1).join("\n"), copy);
  assertEqual(copy.tsPhysics, id, "physics by name");

  edClearEdict(e); // live: clearFields
  assertEqual(e.tsPhysics, 0, "a live edict");
  api.setPhysics(ent, id);
  edFree(e);
  assertEqual(e.tsPhysics, 0, "edFree");
  e.tsPhysics = id; // as if left over
  edClearEdict(e); // not live: createAt
  assertEqual(e.tsPhysics, 0, "a freed slot");
  edFree(e);
  edFree(copy);

  // a program with .customphysics: setPhysics zeroes it, so the id runs.
  // The base's has none, so a spare field stands in for it.
  const saved = prExtfields.customphysics;
  const other = sv.edicts[entityIndex(api.spawn())];
  prExtfields.customphysics = api.field("frags");
  try {
    other._fieldAccessor.setInt32(prExtfields.customphysics, 5);
    api.setPhysics(tsHandle(other), id);
    assertEqual(other._fieldAccessor.getInt32(prExtfields.customphysics), 0);
  } finally {
    prExtfields.customphysics = saved;
    edFree(other);
  }
});

Deno.test("icaro: a game message reaches the client game over the loopback, reliable and not", async () => {
  await headlessMap(GD_BASE_MAPS.hub);
  const m = svEntityGame.messages;
  const got = [];
  client.message = (id, length) => {
    got.push(
      [id, length, msgReadByte(), msgReadCoord(), msgReadString()].join(),
    );
  };
  try {
    const player = tsHandle(sv.edicts[1]);
    const send = (id, to, client) => {
      m.begin(id);
      m.writeByte(9);
      m.writeCoord(-12.5);
      m.writeString("hi");
      return m.send(to, sv.edicts[1].v.origin, client);
    };
    // from a think, as a game sends: the frame clears sv.datagram first
    const sent = [];
    const think = svEntityGame.registerThink("test_send_messages", () => {
      sent.push(
        send(0x8000, MULTICAST_ONE_R, player),
        send(0x8001, MULTICAST_ALL_U, null),
        send(0x8002, MULTICAST_PVS_U, null),
      );
    });
    const sender = svEntityGame.spawn();
    svEntityGame.setThink(sender, think);
    svEntityGame.setNextThink(sender, sv.time);
    for (let i = 0; i < 20 && got.length < 3; i++) headlessFrame();
    assertEqual(sent.join(), "true,true,true", "each reached a buffer");
    // 1 + 4 + 3 bytes of payload
    assertEqual(
      got.sort().join("|"),
      "32768,8,9,-12.5,hi|32769,8,9,-12.5,hi|32770,8,9,-12.5,hi",
      "each message, whole",
    );
  } finally {
    delete client.message;
  }
});
