// The shared menus with a game that isn't Quake: the screens use its pictures,
// go back to its menus, and list its keys, levels and teamplay names.

import { assert, assertEqual } from "../../../support/assert.js";
import { TC_BindClient } from "../../../support/client_bind.js";

const keys = await import("../../../../src/core/keys/keys.ts");
const input_port = await import("../../../../src/platform/ports/input_port.ts");
const { keybindings, keyStringToKeynum } = await import(
  "../../../../src/core/keys/key_tables.ts"
);
const cmd = await import("../../../../src/core/console/cmd.ts");
const state = await import("../../../../src/games/shared/menu/menu_state.ts");
const dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const options = await import(
  "../../../../src/games/shared/menu/menu_options.ts"
);
const menuKeys = await import("../../../../src/games/shared/menu/menu_keys.ts");
const save = await import("../../../../src/games/shared/menu/menu_save.ts");
const multiplayer = await import(
  "../../../../src/games/shared/menu/menu_multiplayer.ts"
);
const gameoptions = await import(
  "../../../../src/games/shared/menu/menu_gameoptions.ts"
);

cmd.cbufInit();

const opened = [];
const pics = new Set();
const pic = { width: 100, height: 20 };

const game = {
  screens: {
    [state.m_options]: options.optionsScreen,
    [state.m_keys]: menuKeys.keysScreen,
    [state.m_load]: save.loadScreen,
    [state.m_multiplayer]: multiplayer.multiplayerScreen,
    [state.m_gameoptions]: gameoptions.gameOptionsScreen,
  },
  M_Menu_Main_f: () => opened.push("main"),
  M_Menu_SinglePlayer_f: () => opened.push("load's parent"),
  M_Menu_MultiPlayer_f: multiplayer.M_Menu_MultiPlayer_f,
  M_Menu_Options_f: options.M_Menu_Options_f,
  M_Menu_Credits_f: () => opened.push("credits"),
  pics: {
    plaque: "my/plaque",
    options: "my/options",
    keys: "my/keys",
    load: "my/load",
    save: "my/save",
    multiplayer: "my/multiplayer",
    multiplayer_rows: "my/rows",
    player: "my/player",
  },
  bindnames: [["+attack", "fire"], ["+jump", "jump"]],
  rooms: {
    recheck() {},
    episodes: () => [{ description: "Mine", firstLevel: 0, levels: 2 }],
    numEpisodes: () => 1,
    level: (i) =>
      [{ name: "m1", description: "One" }, {
        name: "m2",
        description: "Two",
      }][i],
    teamplayNames: () => ["Off", "Red and blue"],
  },
};

function drawn() {
  pics.clear();
  dispatch.M_Draw();
  return [...pics].filter((name) => name.startsWith("my/")).join();
}

function setUp() {
  TC_BindClient({
    Draw_CachePic(name) {
      pics.add(name);
      return pic;
    },
  });
  dispatch.M_InitMenus(game);
  opened.length = 0;
}

function tearDown() {
  state.menu_state.m_state = state.m_none;
  state.setKeyDest(input_port.key_game);
}

Deno.test("shared menus draw the game's pictures and go back to its menus", () => {
  setUp();
  try {
    options.M_Menu_Options_f();
    assertEqual(drawn(), "my/plaque,my/options", "options");
    dispatch.M_Keydown(input_port.K_ESCAPE);
    assertEqual(opened.join(), "main", "options' parent");

    save.M_Menu_Load_f();
    assertEqual(drawn(), "my/load", "load");
    dispatch.M_Keydown(input_port.K_ESCAPE);
    assertEqual(opened.join(), "main,load's parent", "load's parent");

    multiplayer.M_Menu_MultiPlayer_f();
    assertEqual(drawn(), "my/plaque,my/multiplayer,my/rows", "multiplayer");
  } finally {
    tearDown();
  }
});

Deno.test("the keys menu lists the game's commands, however few", () => {
  setUp();
  try {
    menuKeys.M_Menu_Keys_f();
    assertEqual(
      dispatch.M_MenuRows().map((row) => row.id + "=" + row.label).join(),
      "keys.attack=fire,keys.jump=jump",
      "rows",
    );
    // a list shorter than the screen doesn't scroll
    dispatch.M_Keydown(input_port.K_MWHEELDOWN);
    assertEqual(dispatch.M_MenuRowAt(20, 48), 0, "first row");
    assertEqual(dispatch.M_MenuRowAt(20, 56), 1, "second row");
    assertEqual(dispatch.M_MenuRowAt(20, 64), -1, "below the list");
    dispatch.M_Draw();
  } finally {
    tearDown();
  }
});

Deno.test("the game options menu offers the game's levels", () => {
  setUp();
  try {
    gameoptions.M_GameOptions_ResetLevel();
    gameoptions.M_Menu_GameOptions_f();
    dispatch.M_Draw();
    assertEqual(gameoptions.M_StartLevel().name, "m1", "first level");
    for (let i = 0; i < 8; i++) dispatch.M_Keydown(input_port.K_DOWNARROW);
    dispatch.M_Keydown(input_port.K_RIGHTARROW);
    assertEqual(gameoptions.M_StartLevel().name, "m2", "next level");
    dispatch.M_Keydown(input_port.K_RIGHTARROW);
    assertEqual(gameoptions.M_StartLevel().name, "m1", "wraps");
  } finally {
    tearDown();
  }
});

Deno.test("a menu the game has no screen for does nothing", () => {
  setUp();
  try {
    state.setKeyDest(input_port.key_menu);
    state.menu_state.m_state = state.m_help;
    dispatch.M_Draw();
    dispatch.M_Keydown(input_port.K_ENTER);
    assertEqual(dispatch.M_MenuRowAt(20, 48), -1, "no row");
    assert(dispatch.M_MenuRows() === null, "no rows as text");
    assertEqual(dispatch.M_AgentState().cursor, -1, "no cursor");
  } finally {
    tearDown();
  }
});

Deno.test("binding a pad button takes _ALT with the modifier held, and the modifier row only pad buttons", () => {
  setUp();
  const rows = game.bindnames;
  game.bindnames = [["+attack", "fire"], ["+altmodifier", "alt modifier"]];
  const key = keyStringToKeynum;
  const names = ["LSHOULDER", "ABUTTON", "ABUTTON_ALT", "q"];
  const saved = names.map((name) => keybindings[key(name)]);
  const grab = (...pressed) => {
    dispatch.M_Keydown(input_port.K_ENTER);
    for (const name of pressed) keys.keyEvent(key(name), true);
    cmd.cbufExecute();
    for (const name of pressed) keys.keyEvent(key(name), false);
    cmd.cbufExecute();
  };
  const bound = (name) => keybindings[key(name)] ?? "";
  keys.keyInit(); // the "bind" command
  try {
    for (const name of names) keys.keySetBinding(key(name), "");
    menuKeys.M_Menu_Keys_f();
    dispatch.M_Keydown(input_port.K_DOWNARROW); // the modifier row
    grab("q");
    assert(state.menu_state.bind_grab, "a keyboard key is not taken");
    dispatch.M_Keydown(input_port.K_ESCAPE);
    grab("LSHOULDER");
    assertEqual(bound("LSHOULDER"), "+altmodifier");

    dispatch.M_Keydown(input_port.K_UPARROW); // fire
    grab("LSHOULDER", "ABUTTON");
    assertEqual(bound("LSHOULDER"), "+altmodifier", "the modifier stays");
    assertEqual(bound("ABUTTON_ALT"), "+attack", "with the modifier held");
    assertEqual(bound("ABUTTON"), "", "not the plain key");
    grab("ABUTTON");
    assertEqual(bound("ABUTTON"), "+attack", "alone");
  } finally {
    names.forEach((name, i) => keys.keySetBinding(key(name), saved[i] ?? ""));
    game.bindnames = rows;
    tearDown();
  }
});
