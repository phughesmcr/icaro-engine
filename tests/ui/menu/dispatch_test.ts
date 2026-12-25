// The shared menus with a game that isn't Quake: the screens use its pictures,
// go back to its menus, and list its keys, levels and teamplay names.

import { keyState } from "../../../src/console/keys/key_state.ts";
import { assert, assertEqual } from "../../support/assert.ts";
import type { MenuGame } from "../../../src/ui/menu/game.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
import { menuRows } from "../../support/menu_pages.ts";

const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const { keyStringToKeynum } = await import(
  "../../../src/console/keys/tables.ts"
);
const cmd = await import("../../../src/console/cmd.ts");
const { defaultPakFs } = await import("../../../src/fs/game_files.ts");
const quakeCfg = await import("../../../src/games/quake/default_cfg.ts");
const icaroCfg = await import("../../../src/games/icaro/default_cfg.ts");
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
const opened: string[] = [];
const pics = new Set<string>();
const pic = { width: 100, height: 20 };

const game: MenuGame = {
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
    drawCachePic(name: string) {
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
    assertEqual(menuRows()[0].value, "WebGL2");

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
      menuRows().map((row) => row.id + "=" + row.label).join(),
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
  const saved = names.map((name) => keyState.keybindings[key(name)]);
  const grab = (...pressed: string[]) => {
    dispatch.mKeydown(keyCodes.K_ENTER);
    for (const name of pressed) keys.keyEvent(key(name), true);
    cmd.cbufExecute();
    for (const name of pressed) keys.keyEvent(key(name), false);
    cmd.cbufExecute();
  };
  const bound = (name: string) => keyState.keybindings[key(name)] ?? "";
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

// The keys menu's own rows, and a mod's bindlist.lst
const REQUIRED = [
  "+forward",
  "+back",
  "+moveleft",
  "+moveright",
  "+jump",
  "+moveup",
  "+movedown",
  "+speed",
  "+strafe",
  "+left",
  "+right",
  "+lookup",
  "+lookdown",
  "centerview",
  "messagemode",
  "+voip",
];
const COMMANDS = [
  ...REQUIRED.filter((command) => command !== "+voip"), // not Icaro's
  "menu_load",
  "menu_save",
  "menu_options",
  "screenshot",
  "+showscores",
  "+attack",
  "+mlook",
  "impulse",
  "say",
  'a"b',
];

function withKeysMenu(bindlist: string | null, fn: () => void): void {
  const { loadFileAsString } = defaultPakFs;
  const rows = game.bindnames;
  setUp();
  cmd.cmdInit();
  keys.keyInit();
  for (const name of COMMANDS) {
    if (!cmd.cmdExists(name)) cmd.cmdAddCommand(name, () => {});
  }
  const saved = keyState.keybindings.slice();
  try {
    keyState.keybindings.fill(null);
    game.bindnames = menuKeys.keysBindnames([["+attack", "fire"]]);
    defaultPakFs.loadFileAsString = (name) =>
      name === "bindlist.lst" ? bindlist : null;
    fn();
  } finally {
    defaultPakFs.loadFileAsString = loadFileAsString;
    game.bindnames = rows;
    keyState.keybindings.splice(0, keyState.keybindings.length, ...saved);
    tearDown();
  }
}

const labels = () => menuRows().map((row) => row.label);

Deno.test("the keys menu has quick save, quick load and the menus, found by the keys default.cfg binds", () => {
  for (
    const [cfg, name] of [[quakeCfg, "Quake"], [icaroCfg, "Icaro"]] as const
  ) {
    withKeysMenu(null, () => {
      cmd.cbufAddText(cfg.defaultCfg);
      cmd.cbufExecute();
      menuKeys.mMenuKeysF();
      const value = (id: string) =>
        menuRows().find((row) => row.id === "keys." + id)?.value;
      assertEqual(value("quicksave"), "F6", name + " quick save");
      assertEqual(value("quickload"), "F9", name + " quick load");
      assertEqual(value("menu_load"), "F3", name + " load menu");
      assertEqual(value("menu_save"), "F2", name + " save menu");
      assertEqual(value("menu_options"), "F4", name + " options menu");
      assert(value("screenshot")?.includes("F12"), name + " screenshot");
      assertEqual(value("showscores"), "TAB", name + " scores");
      // not registered here
      assertEqual(value("menu_maps"), undefined, name + " maps menu");

      // binding the quick save keeps its ";" in one binding
      while (dispatch.mAgentState().cursor !== 0) {
        dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      const ids = menuRows().map((row) => row.id);
      while (ids[dispatch.mAgentState().cursor] !== "keys.quicksave") {
        dispatch.mKeydown(keyCodes.K_DOWNARROW);
      }
      dispatch.mKeydown(keyCodes.K_ENTER);
      dispatch.mKeydown(keyStringToKeynum("q"));
      assertEqual(
        keyState.keybindings[keyStringToKeynum("q")],
        "echo Quicksaving...; wait; save quick",
        game + " bound",
      );
    });
  }
});

Deno.test("bindlist.lst adds a mod's rows, with gaps that take no cursor, and drops what the menu has", () => {
  const list = [
    "// a mod's keys",
    ...REQUIRED.map((command) => `"${command}" "x"`),
    '"impulse 100" "Mod gun"',
    '"-"',
    '"impulse 101" "Mod gun 2"',
    '"+mlook" "Mouse look"', // deprecated
    '"nosuchcommand" "Ghost"', // not a command
    '"+jump" "Jump again"', // one of the movement rows
    '"+attack" "Fire"', // a weapon row, which a list may take over
    "",
  ].join("\r\n");
  withKeysMenu(list, () => {
    menuKeys.mMenuKeysF();
    assertEqual(labels().slice(0, 3).join(), "Mod gun,Mod gun 2,Fire");
    assertEqual(labels().includes("Mouse look"), false, "deprecated");
    assertEqual(labels().includes("Ghost"), false, "no such command");
    assertEqual(labels().includes("Jump again"), false, "a movement row");
    assertEqual(labels().includes("fire"), false, "taken over, not twice");
    assertEqual(labels().includes("mouse look"), true, "the menu's own");

    // the gap between the two takes no cursor, with keys or the mouse
    assertEqual(dispatch.mMenuRowAt(20, 48), 0, "first row");
    assertEqual(dispatch.mMenuRowAt(20, 56), -1, "the gap");
    assertEqual(dispatch.mMenuRowAt(20, 64), 2, "after the gap");
    dispatch.mKeydown(keyCodes.K_DOWNARROW);
    assertEqual(dispatch.mAgentState().cursor, 1, "Down skips the gap");
    dispatch.mKeydown(keyCodes.K_UPARROW);
    assertEqual(dispatch.mAgentState().cursor, 0, "and Up");
    dispatch.mKeydown(keyCodes.K_UPARROW);
    assertEqual(dispatch.mAgentState().cursor, menuRows().length - 1);
  });
});

Deno.test("bindlist.lst is ignored when a required row is missing, or too long", () => {
  const without = REQUIRED.slice(0, -1)
    .map((command) => `"${command}" "x"`).join("\n");
  withKeysMenu(null, () => {
    menuKeys.mMenuKeysF();
    const plain = labels().join();
    defaultPakFs.loadFileAsString = () => without + '\n"impulse 100" "Mod"';
    menuKeys.mMenuKeysF();
    assertEqual(labels().join(), plain, "no +voip: the list is ignored");

    const all = REQUIRED.map((command) => `"${command}" "x"`).join("\n");
    defaultPakFs.loadFileAsString = () =>
      all + '\n"impulse 100" "Mod"' + "\n//" + "x".repeat(70000);
    menuKeys.mMenuKeysF();
    assertEqual(labels().join(), plain, "70000 bytes of comment: ignored");

    defaultPakFs.loadFileAsString = () => all + '\n"impulse 100" "Mod"';
    menuKeys.mMenuKeysF();
    assertEqual(labels()[0], "Mod", "the complete list is read");
    // a gap sets a mod's rows off from the game's weapons
    assertEqual(dispatch.mMenuRowAt(20, 48), 0, "the mod's row");
    assertEqual(dispatch.mMenuRowAt(20, 56), -1, "a gap");
    assertEqual(dispatch.mMenuRowAt(20, 64), 2, "then the weapons");
    // and with no list there is none first
    defaultPakFs.loadFileAsString = () => null;
    menuKeys.mMenuKeysF();
    assertEqual(dispatch.mMenuRowAt(20, 48), 0, "no gap without a list");
    assertEqual(labels()[0], "fire");
  });
});

Deno.test("bindlist.lst has a bounded number of rows, and a row's command can't leave its quotes", () => {
  const all = REQUIRED.map((command) => `"${command}" "x"`).join("\n");
  const many = Array.from({ length: 400 }, (_, i) => `"impulse ${i}" "m${i}"`);
  const evil = [
    'a"b "Quote"', // a token that holds a quote
    '"say hi; quit" "Say"', // a ";" is for the command buffer to read, inside quotes
    'say\x01 "Control"',
  ];
  withKeysMenu(all + "\n" + many.join("\n") + "\n" + evil.join("\n"), () => {
    menuKeys.mMenuKeysF();
    const mods = labels().filter((label) => /^m\d+$/.test(label));
    // (the 128 rows count those whose command is not found, such as +voip)
    assertEqual(
      mods.length >= 120 && mods.length <= 128,
      true,
      "at most 128 rows of a list: " + mods.length,
    );
    assertEqual(labels().includes("Quote"), false, "a command with a quote");
    assertEqual(labels().includes("Control"), false, "a control character");
  });
  withKeysMenu(all + "\n" + evil.join("\n"), () => {
    menuKeys.mMenuKeysF();
    const q = keyStringToKeynum("q");
    const ids = menuRows().map((row) => row.label);
    while (ids[dispatch.mAgentState().cursor] !== "Say") {
      dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    dispatch.mKeydown(keyCodes.K_ENTER);
    dispatch.mKeydown(q);
    assertEqual(keyState.keybindings[q], "say hi; quit", "bound as it is");
    assert(
      keys.keyWriteBindings().includes('bind "q" "say hi; quit"\n'),
      "and saved inside its quotes",
    );
  });
});
