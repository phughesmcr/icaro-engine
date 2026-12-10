// Icaro's own game (src/games/icaro/) on Icaro's base, with the headless host:
// its menus, its HUD, and what it leaves to a client program (csprogs.dat).
// The process holds one host, so the tests share it and run in order.

import { assert, assertEqual } from "../../support/assert.js";
import { ProgsWriter } from "../../support/synthetic_progs.js";
import { TD_WithBasePak } from "../../support/test_data.js";
import { GD_BASE_MAPS } from "../../../gamedata/game_data.ts";
import {
  headless_frame,
  headless_init,
  headless_map,
} from "../../../src/app/headless_host.ts";
import { contentGame } from "../../../src/app/client_games.ts";
import {
  CL_LoadCSProgsFrom,
  CL_ShutdownCSProgs,
} from "../../../src/core/client/cl_csqc.ts";
import { cl, cls } from "../../../src/core/client/client.ts";
import { ca_connected, SIGNONS } from "../../../src/core/host/client_host.ts";
import {
  Cbuf_Execute,
  Cmd_ExecuteString,
  Cmd_Exists,
  src_command,
} from "../../../src/core/console/cmd.ts";
import { Con_SetAgentHook } from "../../../src/core/console/console.ts";
import { Cvar_FindVar, Cvar_Set } from "../../../src/core/console/cvar.ts";
import { STAT_HEALTH } from "../../../src/core/common/engine_defs.ts";
import { game_client_state } from "../../../src/core/game/game_client.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  Key_Event,
  key_game,
  key_menu,
} from "../../../src/core/keys/keys.ts";
import { Host_WriteConfiguration } from "../../../src/core/host/host.ts";
import { key_state } from "../../../src/core/keys/key_state.ts";
import { OP_ADD_F, OP_DONE } from "../../../src/core/progs/pr_comp.ts";
import { cl_qcvm } from "../../../src/core/progs/progs_state.ts";
import { PROGHEADER_CRC } from "../../../src/core/server/progdefs.ts";
import { sv, svs } from "../../../src/core/server/server.ts";
import { input_port } from "../../../src/platform/ports/input_port.ts";
import {
  Agent_Attach,
  Agent_Detach,
  Agent_Help,
  Agent_Key,
  Agent_Menu,
  Agent_Observe,
  Agent_RLObserve,
  Agent_RLSpec,
  Agent_Step,
} from "../../../src/core/agent/agent.ts";
import { default_cfg } from "../../../src/games/icaro/default_cfg.ts";
import {
  M_AgentState,
  M_MenuRows,
} from "../../../src/games/shared/menu/menu_dispatch.ts";
import { menu_game } from "../../../src/games/shared/menu/menu_game.ts";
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
  menu_state,
} from "../../../src/games/shared/menu/menu_state.ts";
import { qc_services } from "../../../src/games/shared/qc_services.ts";

const printed = [];
Con_SetAgentHook((txt) => printed.push(txt));
await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
Con_SetAgentHook(null);
// VID_GetPixelRatio reads it; after Host_Init, which adds listeners to a window
globalThis.window ??= { devicePixelRatio: 1 };

const client = game_client_state.client;

function press(key) {
  Key_Event(key, true);
  Key_Event(key, false);
}

const labels = () => M_MenuRows().map((row) => row.label).join(", ");

/** Opens the main menu and chooses the row with this label. */
function choose(label) {
  Cmd_ExecuteString("menu_main", src_command);
  const target = M_MenuRows().findIndex((row) => row.label === label);
  assert(target >= 0, "no row " + label + " in " + labels());
  for (let i = 0; i < 10 && M_AgentState().cursor !== target; i++) {
    press(K_DOWNARROW);
  }
  assertEqual(M_AgentState().cursor, target, "the cursor reaches " + label);
  press(K_ENTER);
}

/** What fn draws: how many pictures, and the characters and strings. */
function drawn(fn) {
  const saved = { ...qc_services };
  const out = { pics: 0, subpics: [], text: "", strings: [] };
  Object.assign(qc_services, {
    Draw_Pic: () => out.pics++,
    Draw_TransPic: () => out.pics++,
    Draw_SubPic: (_x, _y, _pic, srcY) => out.subpics.push(srcY),
    Draw_Character: (_x, _y, c) => out.text += String.fromCharCode(c & 127),
    Draw_String: (_x, _y, str) => out.strings.push(str),
  });
  try {
    fn();
  } finally {
    Object.assign(qc_services, saved);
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
    assert(Cmd_Exists(name), name + " is missing");
  }
  assert(Cvar_FindVar("hudstyle") === null, "Quake's HUD was registered");
});

Deno.test("icaro: every command its default config binds exists", () => {
  for (const m of default_cfg.matchAll(/^bind \S+ "?([^"\n]+)"?$/gm)) {
    for (const command of m[1].split(";")) {
      const name = command.trim().split(" ")[0];
      assert(Cmd_Exists(name), name + " is missing");
    }
  }
});

Deno.test("icaro: the menu before a game has no Continue or Save", () => {
  Cmd_ExecuteString("menu_main", src_command);
  assertEqual(labels(), "New Game, Load, Rooms, Options, Quit", "rows");
  press(K_ESCAPE);
});

Deno.test("icaro: it plays the base's maps", async () => {
  await headless_map(GD_BASE_MAPS.hub);
  assertEqual(cls.state, ca_connected, "cls.state");
  assertEqual(cls.signon, SIGNONS, "cls.signon");
  assertEqual(sv.name, GD_BASE_MAPS.hub, "map");
  assertEqual(cl.stats[STAT_HEALTH], 100, "health");

  const time = cl.time;
  for (let i = 0; i < 72; i++) headless_frame();
  assert(cl.time - time > 0.9, "a second of frames ran " + (cl.time - time));

  Cmd_ExecuteString("give h 42", src_command);
  for (let i = 0; i < 10; i++) headless_frame();
  assertEqual(cl.stats[STAT_HEALTH], 42, "give h");
});

Deno.test("icaro: the agent reports health and menus, and the rl spec matches", async () => {
  Agent_Attach("lockstep");
  try {
    const text = Agent_Observe({ events: false });
    assert(text.includes("hp=42"), text);
    assert(!/\bweapon=/.test(text), text);
    assert(!/\barmor=/.test(text), text);
    assert(!/\bkeys=/.test(text), text);
    const json = Agent_Observe({ format: "json", events: false });
    assertEqual(json.player.hp, 42, "hp");
    assertEqual(json.player.weapon, undefined, "no weapon");
    assertEqual(json.player.armor, undefined, "no armor");
    assertEqual(json.player.keys, undefined, "no keys");
    assertEqual(json.player.powerups, undefined, "no powerups");
    const step = await Agent_Step({ buttons: "forward" }, 4, { events: false });
    assert(step.includes("hp="), step.split("\n")[0]);
    const help = Agent_Help();
    assert(help.startsWith("Icaro Engine agent API"), help.slice(0, 40));
    assert(!help.includes("axe"), "help names a Quake weapon");
    Agent_Key("escape");
    const menu = Agent_Menu();
    assert(menu !== null && menu.menu === "main", JSON.stringify(menu));
    assert(menu.rows.some((row) => row.label === "Options"), "options row");
    Agent_Key("escape");
    const spec = Agent_RLSpec({ ents: 2, rays: 4, map: 0 });
    const obs = Agent_RLObserve({ ents: 2, rays: 4, map: 0 });
    assertEqual(obs.length, spec.size, "rl size " + obs.length);
    const names = spec.fields.map((field) => field.name);
    assert(names.includes("health") && names.includes("time"), names.join(" "));
    assert(
      !names.includes("weapon") && !names.includes("armor"),
      names.join(" "),
    );
    assertEqual(spec.action.nvec.at(-1), 1, "weapon action");
  } finally {
    if (Agent_Menu() !== null) Agent_Key("escape");
    Agent_Detach();
  }
});

Deno.test("icaro: each main menu row opens its screen, and escape leaves it", () => {
  Cmd_ExecuteString("menu_main", src_command);
  assertEqual(
    labels(),
    "Continue, New Game, Load, Save, Rooms, Options, Quit",
    "rows in a game",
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
    assertEqual(menu_state.m_state, state, label + "'s screen");
    drawn(() => client.drawMenu());
    press(K_ESCAPE);
    assertEqual(menu_state.m_state, m_main, "escape from " + label);
  }

  choose("Continue");
  assertEqual(menu_state.m_state, m_none, "Continue closes the menu");
  assertEqual(key_state.key_dest, key_game, "and goes back to the game");

  Cmd_ExecuteString("menu_credits", src_command);
  assertEqual(menu_state.m_state, m_credits, "credits");
  assert(
    drawn(() => client.drawMenu()).text.includes("Icaro Engine"),
    "the credits name the engine",
  );
  press(K_ESCAPE);
  assertEqual(menu_state.m_state, m_options, "credits go back to Options");
  press(K_ESCAPE);
  press(K_ESCAPE);
  assertEqual(key_state.key_dest, key_game, "escape closes the main menu");
});

Deno.test("icaro: the main menu draws the rows that show, from the base's art", () => {
  Cmd_ExecuteString("menu_main", src_command);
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
  Cmd_ExecuteString("menu_gameoptions", src_command);
  assertEqual(menu_state.m_state, m_gameoptions, "screen");
  const { rooms } = menu_game;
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

  const rect = () => input_port.sbarGetFootprint()[0];
  assert(rect().w > 0 && rect().h > 0, "the touch controls know its place");

  const viewsize = Cvar_FindVar("viewsize").string;
  Cvar_Set("viewsize", "120");
  try {
    assertEqual(pics(100), 0, "viewsize 120 hides it");
    assertEqual(rect().w, 0, "its place then");
  } finally {
    Cvar_Set("viewsize", viewsize);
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
    Cmd_ExecuteString("+showscores", src_command);
    const out = drawn(client.drawHud);
    assertEqual(out.strings.join(), "bob,ann,cat", "names");
    // each number is drawn from its last digit
    assertEqual(out.text, "2131-", "frags");
    Cmd_ExecuteString("-showscores", src_command);
    assertEqual(drawn(client.drawHud).strings.length, 0, "released");

    cl.intermission = 1;
    assertEqual(drawn(client.drawHud).pics, 0, "no health at intermission");
    const over = drawn(client.drawIntermission);
    assertEqual(over.strings.length, 3, "players at intermission");
    assertEqual(over.pics, 1, "its title");
  } finally {
    cl.intermission = 0;
    Cmd_ExecuteString("-showscores", src_command);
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
  const ran = (name) => cl_qcvm.pr_globals_float[runs[name]];

  assert(CL_LoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null), "load");
  try {
    assertEqual(drawn(client.drawHud).pics, 0, "the game's pictures");
    assertEqual(ran("CSQC_DrawHud"), 1, "CSQC_DrawHud runs");
    assertEqual(client.hudLines(100, 1), 0, "lines taken from the view");
    assertEqual(input_port.sbarGetFootprint()[0].w, 0, "footprint");

    const before = ran("CSQC_DrawScores");
    cl.intermission = 1;
    assertEqual(drawn(client.drawIntermission).pics, 0, "intermission");
    assertEqual(ran("CSQC_DrawScores"), before + 1, "CSQC_DrawScores runs");
  } finally {
    cl.intermission = 0;
    CL_ShutdownCSProgs();
  }
  assert(drawn(client.drawHud).pics > 0, "the health is back without it");
});

Deno.test("icaro: New Game asks before it ends a game", () => {
  choose("New Game");
  assert(sv.active, "the game still runs");
  press(K_ESCAPE);
  Cbuf_Execute();
  assert(sv.active, "and does after escape");
  assertEqual(key_state.key_dest, key_menu, "back at the menu");
  press(K_ESCAPE);
});

Deno.test("icaro: a config saved under Quake's module runs, and Quake's settings outlive this one's", () => {
  const volume = Cvar_FindVar("volume").string;
  localStorage.setItem("quake_cvar_hudstyle", "2"); // as Quake's module leaves it
  localStorage.setItem(
    "quake_config",
    'bind "1" "impulse 1"\nhudstyle "2"\nvolume "0.25"\nscr_sbaralpha "1"\n',
  );
  const lines = [];
  Con_SetAgentHook((txt) => lines.push(txt));
  try {
    Cmd_ExecuteString("exec config.cfg", src_command);
    Cbuf_Execute();
    assertEqual(/unknown/i.test(lines.join("")), false, lines.join(""));
    assertEqual(Cvar_FindVar("volume").value, 0.25, "a setting both have");
    assertEqual(Host_WriteConfiguration(), true, "saved");
    const config = localStorage.getItem("quake_config");
    assert(config.includes('bind "1" "impulse 1"'), "Quake's key");
    assertEqual(localStorage.getItem("quake_cvar_hudstyle"), "2", "hudstyle");
  } finally {
    Con_SetAgentHook(null);
    Cvar_Set("volume", volume);
  }
});
