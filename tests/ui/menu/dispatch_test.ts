// The shared menus with a game that isn't Quake: the screens use its pictures,
// go back to its menus, and list its keys, levels and teamplay names.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { TC_BindClient } from "../../support/client_bind.ts";

const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const { keybindings, keyStringToKeynum } = await import(
  "../../../src/console/keys/tables.ts"
);
const cmd = await import("../../../src/console/cmd.ts");
const state = await import("../../../src/ui/menu/menu_state.ts");
const dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const options = await import(
  "../../../src/ui/menu/options.ts"
);
const menuKeys = await import("../../../src/ui/menu/keys.ts");
const save = await import("../../../src/ui/menu/save.ts");
const multiplayer = await import(
  "../../../src/ui/menu/multiplayer.ts"
);
const gameoptions = await import(
  "../../../src/ui/menu/gameoptions.ts"
);

cmd.cbufInit();

const { vidRendererSetting, vidSetRendererSetting } = await import(
  "../../../src/platform/vid_state.ts"
);
const opened = [];
const pics = new Set();
const pic = { width: 100, height: 20 };

const game = {
  screens: {
    [state.m_options]: options.optionsScreen,
    [state.m_video]: options.videoScreen,
    [state.m_keys]: menuKeys.keysScreen,
    [state.m_load]: save.loadScreen,
    [state.m_multiplayer]: multiplayer.multiplayerScreen,
    [state.m_gameoptions]: gameoptions.gameOptionsScreen,
  },
  mMenuMainF: () => opened.push("main"),
  mMenuSinglePlayerF: () => opened.push("load's parent"),
  mMenuMultiPlayerF: multiplayer.mMenuMultiPlayerF,
  mMenuOptionsF: options.mMenuOptionsF,
  mMenuCreditsF: () => opened.push("credits"),
  pics: {
    plaque: "my/plaque",
    options: "my/options",
    keys: "my/keys",
    load: "my/load",
    save: "my/save",
    multiplayer: "my/multiplayer",
    multiplayerRows: "my/rows",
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
  dispatch.mDraw();
  return [...pics].filter((name) => name.startsWith("my/")).join();
}

function setUp() {
  TC_BindClient({
    drawCachePic(name) {
      pics.add(name);
      return pic;
    },
  });
  dispatch.mInitMenus(game);
  opened.length = 0;
}

function tearDown() {
  state.menuState.mState = state.m_none;
  state.setKeyDest(keyCodes.key_game);
}

Deno.test("shared menus draw the game's pictures and go back to its menus", () => {
  setUp();
  try {
    options.mMenuOptionsF();
    assertEqual(drawn(), "my/plaque,my/options", "options");
    dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(opened.join(), "main", "options' parent");

    save.mMenuLoadF();
    assertEqual(drawn(), "my/load", "load");
    dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(opened.join(), "main,load's parent", "load's parent");

    multiplayer.mMenuMultiPlayerF();
    assertEqual(drawn(), "my/plaque,my/multiplayer,my/rows", "multiplayer");
  } finally {
    tearDown();
  }
});

Deno.test("Options > Video chooses the renderer, which undoes a fallback to WebGL2", () => {
  setUp();
  try {
    vidSetRendererSetting("webgl"); // as a lost WebGPU device leaves it
    options.mMenuOptionsF();
    // the row above Credits, the last
    dispatch.mKeydown(keyCodes.K_UPARROW);
    dispatch.mKeydown(keyCodes.K_UPARROW);
    dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(state.menuState.mState, state.m_video);
    assertEqual(dispatch.mMenuRows()[0].value, "WebGL2");

    dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(vidRendererSetting(), "auto");
    dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(vidRendererSetting(), "webgpu");
    dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(state.menuState.mState, state.m_options);
  } finally {
    vidSetRendererSetting("auto");
    tearDown();
  }
});

Deno.test("the keys menu lists the game's commands, however few", () => {
  setUp();
  try {
    menuKeys.mMenuKeysF();
    assertEqual(
      dispatch.mMenuRows().map((row) => row.id + "=" + row.label).join(),
      "keys.attack=fire,keys.jump=jump",
      "rows",
    );
    // a list shorter than the screen doesn't scroll
    dispatch.mKeydown(keyCodes.K_MWHEELDOWN);
    assertEqual(dispatch.mMenuRowAt(20, 48), 0, "first row");
    assertEqual(dispatch.mMenuRowAt(20, 56), 1, "second row");
    assertEqual(dispatch.mMenuRowAt(20, 64), -1, "below the list");
    dispatch.mDraw();
  } finally {
    tearDown();
  }
});

Deno.test("the game options menu offers the game's levels", () => {
  setUp();
  try {
    gameoptions.mGameOptionsResetLevel();
    gameoptions.mMenuGameOptionsF();
    dispatch.mDraw();
    assertEqual(gameoptions.mStartLevel().name, "m1", "first level");
    for (let i = 0; i < 8; i++) dispatch.mKeydown(keyCodes.K_DOWNARROW);
    dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(gameoptions.mStartLevel().name, "m2", "next level");
    dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(gameoptions.mStartLevel().name, "m1", "wraps");
  } finally {
    tearDown();
  }
});

Deno.test("a menu the game has no screen for does nothing", () => {
  setUp();
  try {
    state.setKeyDest(keyCodes.key_menu);
    state.menuState.mState = state.m_help;
    dispatch.mDraw();
    dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(dispatch.mMenuRowAt(20, 48), -1, "no row");
    assert(dispatch.mMenuRows() === null, "no rows as text");
    assertEqual(dispatch.mAgentState().cursor, -1, "no cursor");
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
    dispatch.mKeydown(keyCodes.K_ENTER);
    for (const name of pressed) keys.keyEvent(key(name), true);
    cmd.cbufExecute();
    for (const name of pressed) keys.keyEvent(key(name), false);
    cmd.cbufExecute();
  };
  const bound = (name) => keybindings[key(name)] ?? "";
  keys.keyInit(); // the "bind" command
  try {
    for (const name of names) keys.keySetBinding(key(name), "");
    menuKeys.mMenuKeysF();
    dispatch.mKeydown(keyCodes.K_DOWNARROW); // the modifier row
    grab("q");
    assert(state.menuState.bindGrab, "a keyboard key is not taken");
    dispatch.mKeydown(keyCodes.K_ESCAPE);
    grab("LSHOULDER");
    assertEqual(bound("LSHOULDER"), "+altmodifier");

    dispatch.mKeydown(keyCodes.K_UPARROW); // fire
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
