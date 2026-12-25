// menu.ts: menus, saving and scaling.

import type {
  AutoFireRules,
  ClientServices,
} from "../../../src/game-api/game_module.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { stubWindow } from "../../support/stub_window.ts";
import { pagedRows } from "../../support/menu_pages.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { menuState } from "../../../src/ui/menu/menu_state.ts";
import { sv_aim } from "../../../src/sim/server_cvars.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import {
  TC_BindClient,
  TC_RestoreState,
  TC_SetState,
} from "../../support/client_bind.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/world_surfaces.ts");
const { saveSetGameDir } = await import(
  "../../../src/platform/save_names.ts"
);
const cmd = await import("../../../src/console/cmd.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_levels = await import("../../../src/games/quake/menu_levels.ts");
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
const menu_touch = await import(
  "../../../src/ui/menu/touch.ts"
);
const { BIG_TITLE } = await import("../../../src/ui/menu/big_rows.ts");
const menu_gameoptions = await import(
  "../../../src/ui/menu/gameoptions.ts"
);
const menu_draw = await import(
  "../../../src/ui/menu/draw.ts"
);
stubWindow({ devicePixelRatio: 1 });
const cvar = await import("../../../src/console/cvar.ts");
const { drawGetVirtualWidth } = await import("../../../src/ui/canvas.ts");
const { scrModalYesNoAt } = await import("../../../src/ui/screen/modal.ts");
const { wireInput } = await import("../../../src/wire/client.ts");
wireInput(null);
// The drivers this file loads, as a root's compose installs them
const { inputDriverDefaults, inputDriverInstall, inputDriverRecord } =
  await import(
    "../../../src/platform/ports/input_port.ts"
  );
const { touchDriver } = await import(
  "../../../src/platform/browser/touch/touch.ts"
);
inputDriverInstall({ ...inputDriverDefaults, ...touchDriver });
const { vidDriverInstall } = await import("../../../src/platform/vid_state.ts");
const { videoDriver } = await import("../../../src/platform/browser/video.ts");
vidDriverInstall(videoDriver);
cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
menu.mInit();
TC_BindClient();

/** The open menu's rows */
function menuRows() {
  const rows = menu_dispatch.mMenuRows();
  assertExists(rows, "the menu has rows");
  return rows;
}
type MenuRow = ReturnType<typeof menuRows>[number];

function cvarOf(name: string) {
  const v = cvar.cvarFindVar(name);
  assertExists(v, name);
  return v;
}

/** The registered cvar, which comInit makes */
function registeredCvar() {
  const { registered } = comArgsState;
  assertExists(registered, "registered");
  return registered;
}

Deno.test("customize controls binds printable and named keys", () => {
  const oldBindings = keyState.keybindings.slice();

  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    keyState.keybindings.fill(null);

    cmd.cmdExecuteString("menu_keys");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(49);
    cmd.cbufExecute();
    assertEqual(keyState.keybindings[49], "+attack", "printable key binding");

    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(keyCodes.K_MOUSE1);
    cmd.cbufExecute();
    assertEqual(
      keyState.keybindings[keyCodes.K_MOUSE1],
      "+attack",
      "mouse key binding",
    );
  } finally {
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
  }
});

Deno.test("customize controls has Ironwail's zoom rows after center view", () => {
  const oldBindings = keyState.keybindings.slice();

  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    cmd.cmdExecuteString("menu_keys");

    // Bind one key on every row in turn, going once round the list
    const rows = [];
    for (let i = 0; i < 64; i++) {
      keyState.keybindings.fill(null);
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      menu_dispatch.mKeydown(49);
      // the modifier row takes pad buttons only
      if (menuState.bindGrab) menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      cmd.cbufExecute();
      rows.push(keyState.keybindings[49]);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    const at = rows.indexOf("centerview");
    assertEqual(
      rows.slice(at, at + 3).join(" "),
      "centerview togglezoom +zoom",
      "zoom rows",
    );
  } finally {
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
  }
});

Deno.test("the game options menu offers the registered episodes only when registered", async () => {
  const common = await import("../../../src/host/content_check.ts");
  common.comInit(); // creates the registered cvar
  const old = registeredCvar().value;
  try {
    registeredCvar().value = 0;
    assertEqual(
      menu_levels.mNumEpisodes(),
      2,
      "shareware: Welcome, Doomed Dimension",
    );
    registeredCvar().value = 1;
    assertEqual(
      menu_levels.mNumEpisodes(),
      7,
      "registered adds E2-E4, the end and the id1 DM maps",
    );
  } finally {
    registeredCvar().value = old;
  }
});

// The middle of a row on screen, in menu space
function rowMiddle(row: number): number {
  const ys = [];
  for (let y = 0; y < 200; y++) {
    if (menu_dispatch.mMenuRowAt(160, y) === row) ys.push(y);
  }
  if (ys.length === 0) throw new Error("row " + row + " isn't shown");
  return ys[0] + ys.length / 2;
}

Deno.test("touch menus: Touch Controls page, slider taps and Setup rows", async () => {
  const cvar = await import("../../../src/console/cvar.ts");
  const touch = await import("../../../src/platform/browser/touch/touch.ts");
  const sound = await import("../../../src/audio/channels.ts");
  const { touch_autofire } = await import(
    "../../../src/client/view/auto_fire.ts"
  );
  const { gameClientState } = await import("../../../src/host/game_client.ts");
  const { touch_aimslow } = await import(
    "../../../src/client/view/aim_slow.ts"
  );
  const { drawGetVirtualHeight, drawGetVirtualWidth } = await import(
    "../../../src/ui/canvas.ts"
  );

  const pageCvars = [
    "touch_sensitivity",
    "touch_gyro",
    "touch_aimassist",
    "touch_size",
    "touch_lefthanded",
    "touch_look_screen",
    "touch_look_accel",
    "touch_autofire",
    "touch_aimslow",
  ];
  const changed = [
    ...pageCvars,
    "sv_aim",
    "volume",
    "viewsize",
    "sensitivity",
  ];
  let saved: [name: string, value: string][] = [];
  const client = gameClientState.client;
  assertExists(client);
  // a game has auto-fire rules, or (null) has none
  const gameRules = (rules: AutoFireRules | null) =>
    gameClientState.client = { ...client, autoFireRules: () => rules };
  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    if (cvar.cvarFindVar("touch_sensitivity") === null) {
      touch.touchRegisterCvars();
    }
    if (cvar.cvarFindVar("volume") === null) {
      cvar.cvarRegisterVariable(sound.volume);
    }
    for (const [name, value] of [["viewsize", "100"], ["sensitivity", "3"]]) {
      if (cvar.cvarFindVar(name) === null) {
        cvar.cvarRegisterVariable({
          name,
          string: value,
          value: Number(value),
        });
      }
    }
    if (cvar.cvarFindVar("sv_aim") === null) {
      cvar.cvarRegisterVariable(sv_aim);
    }
    if (cvar.cvarFindVar("touch_hud") === null) {
      cvar.cvarRegisterVariable({ name: "touch_hud", string: "1", value: 1 });
    }
    if (cvar.cvarFindVar("touch_autofire") === null) {
      cvar.cvarRegisterVariable(touch_autofire);
    }
    if (cvar.cvarFindVar("touch_aimslow") === null) {
      cvar.cvarRegisterVariable(touch_aimslow);
    }
    saved = changed.map((name) => [name, cvar.cvarVariableString(name)]);

    // Tap at a point in the 320x200 menu space
    const w = drawGetVirtualWidth();
    const h = drawGetVirtualHeight();
    const tap = (vx: number, vy: number) =>
      menu_dispatch.mTouchInput(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
    const show = (name: string) => {
      menu_touch.mTouchShowRow(name);
      return rowMiddle(cursor());
    };
    const cursor = () => menu_dispatch.mAgentState().cursor;
    const near = (a: number, b: number, m: string) =>
      assertEqual(
        Math.abs(a - b) < 1e-6,
        true,
        m + " (" + a + " vs " + b + ")",
      );

    // Options row 14 opens the Touch Controls page. A game without auto-fire
    // rules has no Auto-Fire row
    const rowIds = () => menuRows().map((r) => r.id);
    gameRules(null);
    cmd.cmdExecuteString("menu_options");
    tap(100, 32 + 14 * 8 + 4);
    assertEqual(rowIds().length, 6, "no rules");
    assertEqual(rowIds().includes("touch.autofire"), false, "no Auto-Fire");
    menu_touch.mTouchShowRow("touch_gyro");
    assertEqual(rowIds().includes("touch.aimslow"), false, "no Aim Slowdown");
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    gameRules({
      monsterModels: new Set(),
      playerModel: "",
      weapons: new Map(),
    });
    tap(100, 32 + 14 * 8 + 4);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_touch,
      "Touch controls row opens the page",
    );
    for (const name of pageCvars) cvar.cvarReset(name);

    // Its rows are big: a finger acts on the first tap, on any row
    const top = BIG_TITLE;
    const rowH = menu_draw.M_BIG_ROW;
    assertEqual(rowIds()[3], "touch.autofire", "after Aim Assist");
    const auto = show("touch_autofire");
    menu_touch.mTouchShowRow("touch_sensitivity"); // the cursor is elsewhere
    tap(100, auto);
    assertEqual(touch_autofire.value, 1, "one tap toggles");

    // Look Speed: ends of the slider and the middle, snapped to 0.25
    const look = show("touch_sensitivity");
    tap(300, look);
    near(touch.touch_sensitivity.value, 3, "right end is the maximum");
    tap(210, look);
    near(touch.touch_sensitivity.value, 0.25, "left cap is the minimum");
    tap(256, look);
    near(touch.touch_sensitivity.value, 1.75, "middle snaps to a step");
    // the port's row has the slider's ends, left then right
    const row = (id: string) => menuRows().find((r) => r.id === id);
    const speed = row("touch.sensitivity");
    assertExists(speed, "Look Speed");
    assertEqual(
      [speed.kind, speed.value, speed.min, speed.max].join(" "),
      "slider 1.75 0.25 3",
      "Look Speed row",
    );
    // Tapping a slider's label steps it up
    tap(100, look);
    near(touch.touch_sensitivity.value, 2, "label tap steps up");

    // Presets: a tap on a name sets it; anything else in its values is Custom
    const preset = () => row("touch.preset")?.value;
    const presetY = top + rowH / 2;
    assertEqual(preset(), "Custom", "after the changes above");
    tap(130, presetY);
    assertEqual(preset(), "Simple", "first name");
    near(touch.touch_size.value, 1.3, "Simple has larger buttons");
    assertEqual(touch_autofire.value, 1, "no preset touches auto-fire");
    near(cvarOf("sv_aim").value, 0.93, "and writes sv_aim");
    tap(270, presetY);
    assertEqual(preset(), "Gyro", "third name");
    assertEqual(touch.touch_gyro.value, 2, "gyro while aiming");
    near(cvarOf("sv_aim").value, 1, "aim assist off again");
    tap(200, presetY);
    assertEqual(preset(), "Standard", "second name");
    for (const name of Object.keys(menu_touch.TOUCH_PRESETS)) {
      const v = cvarOf(name);
      assertEqual(v.string, v.defaultString, name + " at its default");
    }
    tap(60, presetY);
    assertEqual(preset(), "Standard", "the label changes nothing");
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(preset(), "Gyro", "right steps the preset");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(preset(), "Simple", "Enter wraps to the first");
    cvar.cvarSet("sv_aim", "1"); // set elsewhere: the value in use counts
    assertEqual(preset(), "Custom", "aim assist no longer matches");
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(preset(), "Gyro", "left from Custom takes the last");

    // Seven rows fit: no "More" button, and Advanced is the last row
    assertEqual(menuRows().length, 7, "first page");
    tap(100, top + 6 * rowH + rowH / 2);
    assertEqual(row("touch.sensitivity"), undefined, "Advanced page");
    assertEqual(menuState.mState, menu_state_ns.m_touch, "same menu");
    assertEqual(cursor(), 0, "from its first row");
    assertEqual(rowIds()[0], "touch.aimslow", "Aim Slowdown on top");
    tap(300, show("touch_aimslow"));
    near(touch_aimslow.value, 0.8, "Aim Slowdown maximum");

    // Gyro Aiming is a choice: a tap steps it, wrapping
    cvar.cvarSetValue("touch_gyro", 2);
    const gyro = show("touch_gyro");
    tap(100, gyro);
    assertEqual(touch.touch_gyro.value, 3, "tap steps the choice");
    tap(100, gyro);
    assertEqual(touch.touch_gyro.value, 0, "and wraps to off");
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(touch.touch_gyro.value, 3, "left from off wraps");

    // A list too long to show at once: "More" scrolls it, and so does the
    // cursor; rows keep their index
    const count = menuRows().length;
    assertEqual(count, 15, "with Quake's Touch HUD");
    const first = menu_dispatch.mMenuRowAt(160, top + 4);
    assertEqual(first, 0, "scrolled to the top");
    tap(160, top + 6 * rowH + 12);
    assertEqual(menu_dispatch.mMenuRowAt(160, top + 4), 6, "the rest");
    assertEqual(cursor(), 6, "the cursor comes along");
    tap(160, top + 6 * rowH + 12);
    assertEqual(menu_dispatch.mMenuRowAt(160, top + 4), 9, "the last rows");
    tap(160, top + 6 * rowH + 12);
    assertEqual(menu_dispatch.mMenuRowAt(160, top + 4), 0, "back to the top");
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    assertEqual(cursor(), count - 1, "up wraps to the last row");
    assertEqual(menu_dispatch.mMenuRowAt(160, top + 4), 9, "and shows it");

    // Only the weapons hint owed: the row brings them all back
    cvar.cvarSetValue("touch_hints", 2);
    tap(100, show("touch_hud") - rowH); // the row above
    assertEqual(cvar.cvarVariableValue("touch_hints"), 1, "all the hints");

    const screenOn = show("touch_look_screen");
    tap(100, screenOn);
    assertEqual(touch.touch_look_screen.value, 0, "Look Screen-Size toggles");
    tap(300, show("touch_look_accel"));
    near(touch.touch_look_accel.value, 2, "Look Acceleration maximum");

    // Escape goes back to the first page, on the row that opened this one
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(menuState.mState, menu_state_ns.m_touch, "first page");
    assertEqual(cursor(), 6, "on Advanced");

    // Escape goes back to Options; a tap on the Sound Volume slider (row 8) sets it
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(menuState.mState, menu_state_ns.m_options, "back to Options");
    tap(220, 32 + 8 * 8 + 4);
    near(sound.volume.value, 0, "volume at the left end");
    tap(256, 32 + 8 * 8 + 4);
    near(sound.volume.value, 0.5, "volume in the middle");

    // Screen size (row 4) and mouse speed (row 6) have their own ranges
    tap(292, 32 + 4 * 8 + 4);
    near(
      cvarOf("viewsize").value,
      120,
      "screen size at the right end",
    );
    tap(220, 32 + 4 * 8 + 4);
    near(
      cvarOf("viewsize").value,
      30,
      "screen size at the left end",
    );
    tap(256, 32 + 6 * 8 + 4);
    near(
      cvarOf("sensitivity").value,
      6,
      "mouse speed in the middle",
    );

    // Setup: the name row only takes the cursor, Accept Changes leaves the menu
    cmd.cmdExecuteString("menu_setup");
    assertEqual(menuState.mState, menu_state_ns.m_setup, "setup menu open");
    tap(100, 42);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_setup,
      "name row stays in setup",
    );
    tap(100, 126);
    assertEqual(
      menuState.mState === menu_state_ns.m_setup,
      false,
      "Accept Changes leaves setup",
    );
  } finally {
    gameClientState.client = client;
    for (const [name, value] of saved) cvar.cvarSet(name, value);
  }
});

Deno.test("with the touch overlay up, Options has finger-sized rows that act on the first tap", async () => {
  const cvar = await import("../../../src/console/cvar.ts");
  const touch = await import("../../../src/platform/browser/touch/touch.ts");
  const sound = await import("../../../src/audio/channels.ts");
  const { drawGetVirtualHeight, drawGetVirtualWidth } = await import(
    "../../../src/ui/canvas.ts"
  );

  const driver = { ...inputDriverRecord() }; // the record is live
  inputDriverInstall({ ...driver, touchMenuShown: () => true });
  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();
    if (cvar.cvarFindVar("touch_sensitivity") === null) {
      touch.touchRegisterCvars();
    }
    if (cvar.cvarFindVar("volume") === null) {
      cvar.cvarRegisterVariable(sound.volume);
    }

    const w = drawGetVirtualWidth();
    const h = drawGetVirtualHeight();
    const tap = (vx: number, vy: number) =>
      menu_dispatch.mTouchInput(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);

    // Eighteen rows, six at a time, with "More" below them
    cmd.cmdExecuteString("menu_options");
    const page = (row: number) => {
      for (let i = 0; menu_dispatch.mMenuRowAt(160, 40) !== row; i++) {
        if (i === 5) throw new Error("no page starts with row " + row);
        tap(160, 186);
      }
    };
    page(6);
    cvar.cvarSet("volume", "0.7");
    tap(220, rowMiddle(8));
    assertEqual(sound.volume.value, 0, "one tap sets a slider");

    page(12);
    tap(100, rowMiddle(14));
    assertEqual(menuState.mState, menu_state_ns.m_touch, "and opens a page");

    // Every menu a finger meets fits its rows to it
    for (const name of ["main", "singleplayer", "multiplayer", "keys"]) {
      cmd.cmdExecuteString("menu_" + name);
      assertEqual(
        rowMiddle(1) - rowMiddle(0) >= 21,
        true,
        name + "'s rows are tall",
      );
    }

    // and the long ones page through every row
    const pages = (name: string) => {
      const count = menuRows().length;
      // (a list's gaps are rows to the pages but none to the agent)
      assertEqual(pagedRows().length, count, name);
      // the menus keep their cursors, and later tests start from the first row
      cursorTo(menuRows()[0].id);
    };
    for (const name of ["load", "keys", "gameoptions"]) {
      cmd.cmdExecuteString("menu_" + name);
      pages(name);
    }

    // New Game asks a guest in a room too, but only for a tap
    const { cls } = await import("../../../src/client/session.ts");
    const state = cls.state;
    try {
      cls.state = 2;
      cmd.cmdExecuteString("menu_singleplayer");
      tap(160, rowMiddle(0));
      assertEqual(keys.keyModalActive(), true, "a tap asks");
      keys.keyEvent("n".charCodeAt(0), true);
      keys.keyEvent("n".charCodeAt(0), false);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_singleplayer,
        "and No stays",
      );
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(keys.keyModalActive(), false, "Enter doesn't");
      assertEqual(keyState.keyDest, keyCodes.key_game, "and starts");
      cmd.cbufInit();
    } finally {
      Object.assign(cls, { state });
    }

    cmd.cmdExecuteString("menu_options");
    page(12);
    tap(100, rowMiddle(15));
    pages("advanced");
    tap(100, rowMiddle(0));
    assertEqual(menu_dispatch.mAgentState().name, "advanced_page", "opened");
    pages("advanced page");
  } finally {
    inputDriverInstall(driver);
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("the game options menu offers LibreQuake's levels once it is mounted, only those that exist", async () => {
  const pak = await import("../../../src/fs/game_files.ts");
  const common = await import("../../../src/host/content_check.ts");
  common.comInit();
  const registered = registeredCvar().value;
  registeredCvar().value = 1;
  // the virtual maps stay: game_files.ts has no way to remove one
  try {
    menu.mInit();
    // id1's list first, with id1's sixth episode (the end) selected
    cmd.cmdExecuteString("menu_gameoptions");
    for (let i = 0; i < 7; i++) menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    for (let i = 0; i < 5; i++) {
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    }
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "end",
      "id1's sixth episode",
    );
    for (let i = 0; i < 7; i++) menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);

    const fake = new Uint8Array(4);
    // the lite release: the start map and episode 0
    for (const n of ["start", "lq_e0m1", "lq_e0m2", "lq_e0m8"]) {
      pak.comAddVirtualFile("maps/" + n + ".bsp", fake);
    }
    // opening the menu looks again (it cached "not mounted") and brings the
    // selection back inside LibreQuake's two episodes
    cmd.cmdExecuteString("menu_gameoptions");
    assertEqual(
      menu_levels.mNumEpisodes(),
      2,
      "Start and Episode 0, not id1's",
    );
    assertEqual(menu_gameoptions.mStartLevel().name, "start", "first level");

    const seen: string[] = [];
    // cursor to Episode (row 7)
    for (let i = 0; i < 7; i++) menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    // on Episode: one right, then the levels one by one
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    for (let i = 0; i < 3; i++) {
      seen.push(menu_gameoptions.mStartLevel().name);
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    }
    assertEqual(
      seen.join(" "),
      "lq_e0m1 lq_e0m2 lq_e0m8",
      "only the levels the lite pak has",
    );

    // the third right wrapped round
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "lq_e0m1",
      "the level list wraps",
    );
  } finally {
    registeredCvar().value = registered;
  }
});

Deno.test("load menu discovers and opens browser save slots, rerelease ones by their comment", () => {
  const saved = new Map<string, string>();
  const comment = "THE_NECROPOLIS_KILLS_12_15_____________";
  // a 2021 rerelease save, written on Windows: its comment follows the game
  saved.set("quake_save_s0", "6\r\nid1\r\n" + comment + "\r\nrest");
  saved.set("quake_save_s19", "5\n" + comment + "\nrest");
  // another game directory's, which the list must not show
  saved.set("quake_save:hipnotic:s1", "5\nnot_id1s\nrest");
  using _storage = stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
  });

  keyState.keyDest = keyCodes.key_game;
  let loadedSlot: string | null = null;
  const glyphs: number[] = [];

  try {
    cmd.cbufInit();
    cmd.cmdInit();
    cmd.cmdAddCommand("load", () => {
      loadedSlot = cmd.cmdArgv(1);
    });
    menu.mInit();
    TC_BindClient(
      {
        drawCachePic: () => ({ width: 0, height: 0 }),
        drawCharacter: (x, y, code) => {
          if (y === 52 && x >= 16 && x < 16 + 39 * 8) {
            glyphs.push(code - 128);
          }
        },
        sLocalSound: () => {},
        inRequestPointerLock: () => {},
      } satisfies Partial<ClientServices>,
    );

    cmd.cmdExecuteString("menu_load");
    assertEqual(menuState.mState, menu_state_ns.m_load, "load menu state");
    assertEqual(
      keyState.keyDest,
      keyCodes.key_menu,
      "load menu key destination",
    );
    menu_dispatch.mDraw();
    const drawnComment = String.fromCharCode(...glyphs.slice(0, 39));
    assertEqual(drawnComment, comment.replace(/_/g, " "), "save comment text");

    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(loadedSlot, "s0", "selected save slot");
    assertEqual(
      menuState.mState,
      menu_state_ns.m_none,
      "closed load menu state",
    );
    assertEqual(keyState.keyDest, keyCodes.key_game, "game key destination");

    // QuakeSpasm menu.c MAX_SAVEGAMES 20: up from the first slot is s19
    cmd.cmdExecuteString("menu_load");
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(loadedSlot, "s19", "last save slot");

    // Down from s0 to s1: unused in id1, so Enter loads nothing
    loadedSlot = null;
    cmd.cmdExecuteString("menu_load");
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(loadedSlot, null, "another directory's save listed");
    // in that directory the same row is its own
    saveSetGameDir("hipnotic");
    cmd.cmdExecuteString("menu_load");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(loadedSlot, "s1", "the running directory's save");
  } finally {
    saveSetGameDir(null);
  }
});

// gl_draw's default video is 640x480 at devicePixelRatio 1, and the element
// is the same size. The automatic UI scale is 2 (a 320x240 screen);
// scr_menuscale 1 gives a 640x480 menu canvas.
const W = 640;

const H = 480;

function withScale(value: number, fn: () => void): void {
  const old = menu_draw.scr_menuscale.string;
  try {
    cvar.cvarSet("scr_menuscale", String(value));
    fn();
  } finally {
    cvar.cvarSet("scr_menuscale", old);
    keyState.keyDest = keyCodes.key_game;
  }
}

// Click at an element point in the main menu; returns the menu state
function clickMain(x: number, y: number): number {
  cmd.cmdExecuteString("menu_main");
  menu_dispatch.mMouseButton(x, y, W, H);
  menu_dispatch.mKeydown(keyCodes.K_MOUSE1);
  return menuState.mState;
}

Deno.test("a menu that takes taps fits the screen whatever scr_menuscale says", () => {
  const driver = { ...inputDriverRecord() }; // the record is live
  inputDriverInstall({ ...driver, touchMenuShown: () => true });
  try {
    // LibreQuake's config sets 3; 1 is smaller than the fit, which is 2
    for (const size of [0, 1, 3]) {
      withScale(size, () => {
        assertEqual(menu_draw.mMenuCanvasScale(), 2, `scr_menuscale ${size}`);
      });
    }
  } finally {
    inputDriverInstall(driver);
  }
});

Deno.test("the mouse maps through the menu scale", () => {
  // Element ( 260, 202 ): menu ( 130, 81 ) at scale 2, Options (row 2)
  withScale(
    0,
    () =>
      assertEqual(
        clickMain(260, 202),
        menu_state_ns.m_options,
        "automatic scale",
      ),
  );

  // The same point is menu ( 100, 62 ) at scale 1, Multiplayer (row 1)
  withScale(
    1,
    () =>
      assertEqual(
        clickMain(260, 202),
        menu_state_ns.m_multiplayer,
        "scr_menuscale 1",
      ),
  );

  // Clamped to what fits 320x200: min( 640 / 320, 480 / 200 ) = 2
  withScale(
    5,
    () =>
      assertEqual(clickMain(260, 202), menu_state_ns.m_options, "clamped to 2"),
  );
});

Deno.test("M_Draw restores the automatic scale", () => {
  withScale(1, () => {
    cmd.cmdExecuteString("menu_main");
    menu_dispatch.mDraw();
    assertEqual(
      drawGetVirtualWidth(),
      320,
      "automatic virtual width after drawing",
    );
  });
});

// The YES and NO hit points on the 320x240 screen the dialog is drawn on
function modalYesNo() {
  let yes: [x: number, y: number] | null = null;
  let no: [x: number, y: number] | null = null;
  for (let y = 0; y < 240 && (yes === null || no === null); y++) {
    for (let x = 0; x < 320; x++) {
      const c = scrModalYesNoAt(x, y);
      if (c === 1 && yes === null) yes = [x, y];
      if (c === 0 && no === null) no = [x, y];
    }
  }
  if (yes === null || no === null) {
    throw new Error("test setup: no YES/NO hit boxes");
  }
  return { yes, no };
}

Deno.test("YES and NO take taps further around them than clicks", () => {
  const driver = { ...inputDriverRecord() };
  const height = () => {
    const { yes } = modalYesNo();
    let y = yes[1];
    while (scrModalYesNoAt(yes[0], y) === 1) y++;
    return y - yes[1];
  };
  try {
    assertEqual(height(), 24, "for a mouse");
    inputDriverInstall({ ...driver, touchMenuShown: () => true });
    assertEqual(height(), 48, "for a finger");
  } finally {
    inputDriverInstall(driver);
  }
});

// audio_ui_test.ts covers the dialog's keys, the touch delay and the quit menu
Deno.test("the modal YES/NO is hit by the mouse and by touch on the automatic scale", () => {
  TC_SetState({ hostTiming: { realtime: 100 } });
  withScale(1, () => {
    cmd.cmdExecuteString("menu_main");
    let answer: boolean | null = null;
    keys.keyBeginModal((yes) => {
      answer = yes;
    });

    try {
      const { yes, no } = modalYesNo();
      menu_dispatch.mMousemove(no[0] * 2, no[1] * 2, W, H);
      assertEqual(keys.keyModalYes(), false, "NO under the mouse");
      menu_dispatch.mMousemove(yes[0] * 2, yes[1] * 2, W, H);
      assertEqual(keys.keyModalYes(), true, "YES under the mouse");

      menu_dispatch.mTouchInput(yes[0] * 2, yes[1] * 2, W, H);
      assertEqual(keys.keyModalActive(), false, "answered by touch");
      assertEqual(answer, true, "YES");
    } finally {
      if (keys.keyModalActive()) {
        keys.keyEvent(keyCodes.K_ESCAPE, true);
        keys.keyEvent(keyCodes.K_ESCAPE, false);
      }
      TC_RestoreState();
    }
  });
});

Deno.test("the menu is drawn on the menu canvas", () => {
  const drawn: [x: number, y: number][] = [];
  TC_BindClient(
    {
      drawCachePic: () => ({ width: 100, height: 20 }),
      drawTransPic: (x, y) => drawn.push([x, y]),
      drawPic: () => {},
      drawSubPic: () => {},
      drawCharacter: () => {},
    } satisfies Partial<ClientServices>,
  );

  // qplaque is the first pic, at menu ( 16, 4 )
  withScale(0, () => {
    cmd.cmdExecuteString("menu_main");
    drawn.length = 0;
    menu_dispatch.mDraw();
    assertEqual(drawn[0].join(","), "16,24", "centred in 320x240");
  });

  withScale(1, () => {
    cmd.cmdExecuteString("menu_main");
    drawn.length = 0;
    menu_dispatch.mDraw();
    assertEqual(drawn[0].join(","), "176,144", "centred in 640x480");
  });
});

// Moves the cursor to a row (the menus keep it between visits)
function cursorTo(id: string): void {
  const target = menuRows().findIndex((r) => r.id === id);
  assertEqual(target >= 0, true, "row " + id);
  for (
    let i = 0;
    i < 64 && menu_dispatch.mAgentState().cursor !== target;
    i++
  ) {
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
  }
}

// The rows the open menu draws in its label column, top to bottom
async function drawnLabels() {
  const { drawGetVirtualWidth } = await import("../../../src/ui/canvas.ts");
  const lines = new Map<number, string>();
  TC_BindClient(
    {
      drawCachePic: () => ({ width: 0, height: 0 }),
      drawPic: () => {},
      drawTransPic: () => {},
      drawCharacter: (x, y, code) => {
        const mx = x - ((drawGetVirtualWidth() - 320) >> 1);
        if (mx < 16 || mx >= 200 || code < 128) return; // values, cursor
        lines.set(y, (lines.get(y) ?? "") + String.fromCharCode(code - 128));
      },
      sLocalSound: () => {},
    } satisfies Partial<ClientServices>,
  );
  menu_dispatch.mDraw();
  return [...lines].sort((a, b) => a[0] - b[0]).map((l) => l[1].trim());
}

Deno.test("every options row has a stable id and the label it draws", async () => {
  try {
    cmd.cmdExecuteString("menu_options");
    const rows = menuRows();
    assertEqual(
      rows.map((r) => r.id.replace("options.", "")).join(" "),
      "controls console reset texture_filtering screen_size brightness " +
        "mouse_speed music_volume sound_volume always_run invert_mouse " +
        "lookspring lookstrafe crosshair touch advanced game_data video " +
        "credits",
      "ids",
    );
    assertEqual(
      rows.map((r) => r.label).join("|"),
      (await drawnLabels()).join("|"),
      "labels",
    );
    for (const r of rows) {
      assertEqual(r.value !== null, r.kind !== "button", r.id + " value");
    }
    // the cursor walks exactly these rows
    cursorTo("options.controls");
    for (let i = 0; i < rows.length; i++) {
      assertEqual(menu_dispatch.mAgentState().cursor, i, "cursor");
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    assertEqual(menu_dispatch.mAgentState().cursor, 0, "cursor wraps");
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
    TC_BindClient();
  }
});

Deno.test("a page packaged for itch.io has no Game data row", async () => {
  const documentStub = stubGlobal("document", {
    querySelector: (selector: string) =>
      selector.includes('"icaro-itch"') ? { getAttribute: () => "1" } : null,
  });
  try {
    cmd.cmdExecuteString("menu_options");
    const rows = menuRows();
    assertEqual(rows.some((r) => r.id === "options.game_data"), false, "row");
    assertEqual(
      rows.map((r) => r.label).join("|"),
      (await drawnLabels()).join("|"),
      "labels",
    );
    // the rows below it still do their own things
    cursorTo("options.video");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(menuState.mState, menu_state_ns.m_video, "video");
  } finally {
    documentStub[Symbol.dispose]();
    cmd.cmdExecuteString("menu_options");
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
    TC_BindClient();
  }
});

Deno.test("every menu with rows gives them unique ids and labels", () => {
  const check = (name: string) => {
    const rows = menuRows();
    assertEqual(rows.length > 0, true, name + " has rows");
    assertEqual(
      new Set(rows.map((r) => r.id)).size,
      rows.length,
      name + " ids are unique",
    );
    for (const r of rows) {
      assertEqual(r.label.length > 0, true, r.id + " has a label");
      assertEqual(/^[a-z]+\.[a-z0-9_]+$/.test(r.id), true, "id " + r.id);
    }
    return rows;
  };
  try {
    TC_BindClient();
    for (const name of ["main", "singleplayer", "multiplayer", "quit"]) {
      cmd.cmdExecuteString("menu_" + name);
      check(name);
    }
    cmd.cmdExecuteString("menu_keys");
    assertEqual(check("keys")[0].id, "keys.attack", "keys id");
    cmd.cmdExecuteString("menu_options");
    cursorTo("options.touch");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    check("touch");
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    cursorTo("options.advanced");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    const pages = check("advanced").length;
    for (let i = 0; i < pages; i++) {
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(menuState.mState, menu_state_ns.m_advpage, "page open");
      const rows = check("page " + i);
      assertEqual(rows.at(-1)?.id, "advpage.reset", "last row");
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("New Game queues single-player cvars before the map", async () => {
  const { mNewGame } = await import(
    "../../../src/ui/menu/main.ts"
  );
  cmd.cbufInit();
  try {
    mNewGame();
    const lines: string[] = [];
    cmd.cbufExecute((line) => {
      lines.push(line.trim());
    });
    assertEqual(
      lines.join("; "),
      "maxplayers 1; deathmatch 0; coop 0; map start",
      "queued",
    );
  } finally {
    cmd.cbufInit();
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

// MENU ROWS (the menu port: game_module.ts ClientMenuRow)

const ROW_KINDS = [
  "button",
  "toggle",
  "slider",
  "choice",
  "binding",
  "pic",
  "text",
];

// The open menu's rows, checked against what their kinds promise
function portRows(name: string): MenuRow[] {
  const state = menu_dispatch.mAgentState();
  const rows = state.rows;
  assertExists(rows, name + " has rows");
  assertEqual(rows.length > 0, true, name + " has rows");
  assertEqual(new Set(rows.map((r) => r.id)).size, rows.length, name + " ids");
  assertEqual(
    state.cursor >= -1 && state.cursor < rows.length,
    true,
    name + " cursor " + state.cursor + " indexes its rows",
  );
  for (const r of rows) {
    const what = name + " " + r.id;
    assertEqual(
      Object.keys(r).join(" "),
      "id label kind value min max caret",
      what + " fields",
    );
    assertEqual(/^[a-z]+\.[a-z0-9_]+$/.test(r.id), true, what + " id");
    assertEqual(r.label.length > 0, true, what + " label");
    assertEqual(ROW_KINDS.includes(r.kind), true, what + " kind " + r.kind);
    if (r.kind === "slider" && r.min === null) {
      // a slider whose screen prints its value carries that text instead
      assertEqual(r.max, null, what + " no ends");
      assertEqual(typeof r.value, "string", what + " drawn value");
    } else if (r.kind === "slider") {
      const v = Number(r.value);
      assertExists(r.min, what + " min");
      assertExists(r.max, what + " max");
      const lo = Math.min(r.min, r.max);
      const hi = Math.max(r.min, r.max);
      assertEqual(v >= lo && v <= hi, true, what + " " + r.value + " in range");
    } else {
      assertEqual(r.min === null && r.max === null, true, what + " no range");
    }
    if (r.kind === "text") {
      assertEqual(typeof r.value, "string", what + " text");
      assertExists(r.value, what + " text");
      assertEqual(
        r.caret === null || (r.caret >= 0 && r.caret <= r.value.length),
        true,
        what + " caret",
      );
    } else {
      assertEqual(r.caret, null, what + " no caret");
    }
    if (r.kind === "pic") {
      assertEqual(
        /^gfx\/.+\.lmp$/.test(r.value ?? ""),
        true,
        what + " pak path",
      );
    }
    if (r.kind === "toggle") {
      assertEqual(
        r.value === "on" || r.value === "off",
        true,
        what + " on/off",
      );
    }
  }
  return rows;
}

Deno.test("every menu a player can reach publishes its rows", () => {
  TC_BindClient();
  try {
    for (
      const name of [
        "main",
        "singleplayer",
        "load",
        "multiplayer",
        "setup",
        "options",
        "keys",
        "video",
        "credits",
        "quit",
        "gameoptions",
      ]
    ) {
      cmd.cmdExecuteString("menu_" + name);
      assertEqual(menu_dispatch.mAgentState().name, name, "menu_" + name);
      portRows(name);
    }
    menuState.mState = menu_state_ns.m_save; // Save needs a running game
    assertEqual(portRows("save")[0].id, "save.s0", "save slot");
    cmd.cmdExecuteString("help");
    portRows("help");
    cmd.cmdExecuteString("menu_options");
    cursorTo("options.touch");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    portRows("touch");
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    cursorTo("options.advanced");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    const pages = portRows("advanced").length;
    for (let i = 0; i < pages; i++) {
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      portRows("page " + i);
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("the options sliders publish their cvars' values and ends", async () => {
  const { scr_viewsize } = await import("../../../src/client/cvars.ts");
  const { sensitivity } = await import("../../../src/client/connection.ts");
  const { volume } = await import("../../../src/audio/channels.ts");
  const { v_gamma } = await import("../../../src/client/view/view.ts");
  const cvars = [scr_viewsize, v_gamma, sensitivity, volume];
  const saved = cvars.map((c) => c.value);
  try {
    scr_viewsize.value = 75;
    v_gamma.value = 0.75;
    sensitivity.value = 3;
    volume.value = 2; // off the track: published at its end
    cmd.cmdExecuteString("menu_options");
    const byId = new Map(portRows("options").map((r) => [r.id, r]));
    const slider = (id: string) => {
      const r = byId.get("options." + id);
      assertExists(r, id);
      return [r.kind, r.value, r.min, r.max].join(" ");
    };
    assertEqual(slider("screen_size"), "slider 75 30 120", "screen size");
    assertEqual(slider("brightness"), "slider 0.75 1 0.5", "brightness");
    assertEqual(slider("mouse_speed"), "slider 3 1 11", "mouse speed");
    assertEqual(slider("sound_volume"), "slider 1 0 1", "volume");
    assertEqual(byId.get("options.crosshair")?.kind, "toggle", "a toggle");
  } finally {
    cvars.forEach((c, i) => c.value = saved[i]);
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("Texture Filtering flips between Ironwail's Classic and Smooth modes", async () => {
  const { drawTextureModeF } = await import("../../../src/ui/draw_init.ts");
  const tf = await import("../../../src/render/shared/texture_filter.ts");
  if (!cmd.cmdExists("gl_texturemode")) {
    cmd.cmdAddCommand("gl_texturemode", drawTextureModeF);
  }
  const saved = { ...tf.glTexFilter };
  TC_BindClient({ sLocalSound: () => {} });
  const press = () => {
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    return tf.glTexFilter.glFilterMin;
  };
  try {
    // GLQuake's default, which the toggle shows as on
    tf.glTexFilter.glFilterMin = tf.GL_LINEAR_MIPMAP_NEAREST;
    tf.glTexFilter.glFilterMax = tf.GL_LINEAR;
    cmd.cmdExecuteString("menu_options");
    cursorTo("options.texture_filtering");
    assertEqual(press(), tf.GL_NEAREST_MIPMAP_LINEAR, "off: Classic");
    assertEqual(press(), tf.GL_LINEAR_MIPMAP_LINEAR, "on: Smooth, trilinear");
    assertEqual(tf.glTexFilter.glFilterMax, tf.GL_LINEAR, "linear magnify");
    assertEqual(press(), tf.GL_NEAREST_MIPMAP_LINEAR, "off again");
  } finally {
    Object.assign(tf.glTexFilter, saved);
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
    TC_BindClient();
  }
});

// What each Advanced page row prints as its value, top to bottom: white text
// that starts at ADV_VALUE_X (the page's title starts left of it)
function drawnAdvValues() {
  const lines = new Map<number, { x: number; text: string }>();
  TC_BindClient(
    {
      drawCachePic: () => ({ width: 0, height: 0 }),
      drawPic: () => {},
      drawTransPic: () => {},
      drawCharacter: (x, y, code) => {
        const mx = x - ((drawGetVirtualWidth() - 320) >> 1);
        if (code < 32 || code >= 128) return; // labels, slider, cursor
        const line = lines.get(y) ?? { x: mx, text: "" };
        line.text += String.fromCharCode(code);
        lines.set(y, line);
      },
      sLocalSound: () => {},
    } satisfies Partial<ClientServices>,
  );
  menu_dispatch.mDraw();
  return [...lines].filter((l) => l[1].x === 156).sort((a, b) => a[0] - b[0])
    .map((l) => l[1].text);
}

Deno.test("the Advanced pages' rows carry the values they print", async () => {
  const { a11yRowText } = await import(
    "../../../src/platform/browser/a11y_mirror.ts"
  );
  const { r_lavaalpha } = await import(
    "../../../src/render/frontend/refdef.ts"
  );
  if (cvar.cvarFindVar("r_lavaalpha") === null) {
    cvar.cvarRegisterVariable(r_lavaalpha);
  }
  const lava = cvarOf("r_lavaalpha");
  const saved = lava.value;
  let sliders = 0;
  let lavaRow: MenuRow | null = null;
  try {
    lava.value = 0;
    cmd.cmdExecuteString("menu_options");
    cursorTo("options.advanced");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    const pages = menuRows().length;
    for (let i = 0; i < pages; i++) {
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      const rows = portRows("page " + i).filter((r) =>
        r.id !== "advpage.reset"
      );
      assertEqual(
        rows.map((r) => r.value).join("|"),
        drawnAdvValues().join("|"),
        "page " + i + " values as drawn",
      );
      for (const r of rows) {
        if (r.kind === "slider") sliders++;
        if (r.id === "advpage.r_lavaalpha") lavaRow = r;
      }
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
  } finally {
    lava.value = saved;
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
    TC_BindClient();
  }
  assertEqual(sliders > 0, true, "the pages have sliders");
  assertExists(lavaRow, "Lava opacity is on a page");
  assertEqual(
    [lavaRow.kind, lavaRow.value, lavaRow.min, lavaRow.max].join(" "),
    "slider water  ",
    "its zero name, no ends",
  );
  assertEqual(a11yRowText(lavaRow), "Lava opacity: water", "read as drawn");
});

Deno.test("Setup's name is a text row that takes typing under the cursor", () => {
  try {
    cmd.cmdExecuteString("menu_setup");
    let rows = portRows("setup");
    assertEqual(
      rows.map((r) => r.id).join(" "),
      "setup.name setup.shirt setup.pants setup.accept",
      "ids",
    );
    assertEqual(menu_dispatch.mAgentState().cursor, 3, "starts on Accept");
    assertEqual(rows[0].caret, null, "no caret off the name");
    cursorTo("setup.name");
    menu_dispatch.mKeydown("z".charCodeAt(0));
    rows = portRows("setup");
    assertEqual(rows[0].kind, "text", "kind");
    const name = rows[0].value;
    assertExists(name, "a name");
    assertEqual(name.endsWith("z"), true, "typed: " + name);
    assertEqual(rows[0].caret, name.length, "caret at the end");
    cursorTo("setup.shirt");
    const before = Number(portRows("setup")[1].value);
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(
      Number(portRows("setup")[1].value),
      (before + 1) % 14,
      "shirt colour",
    );
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("Load lists its slots, and help its page as a picture", () => {
  try {
    cmd.cmdExecuteString("menu_load");
    const slots = portRows("load");
    assertEqual(slots.length, 20, "QuakeSpasm's 20 slots");
    assertEqual(slots[0].label, "Slot 1", "slot label");
    assertEqual(typeof slots[0].value, "string", "slot comment");
    const before = menu_dispatch.mAgentState().cursor;
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    assertEqual(
      menu_dispatch.mAgentState().cursor,
      (before + 1) % 20,
      "cursor",
    );

    cmd.cmdExecuteString("help");
    let page = portRows("help")[0];
    assertEqual(
      [page.kind, page.label, page.value].join("|"),
      "pic|Help page 1 of 6|gfx/help0.lmp",
      "first page",
    );
    assertEqual(menu_dispatch.mAgentState().cursor, 0, "the page has focus");
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    page = portRows("help")[0];
    assertEqual(page.value, "gfx/help1.lmp", "next page");
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("Game Options' rows follow its cursor and show what it draws", async () => {
  try {
    cmd.cmdExecuteString("menu_gameoptions");
    const rows = portRows("gameoptions");
    assertEqual(
      rows.slice(0, 9).map((r) => r.id.replace("gameoptions.", "")).join(
        " ",
      ),
      // no lobby here, so no Listed row (menu_room_list_test.ts)
      "begin maxplayers game_type teamplay skill fraglimit timelimit " +
        "episode level",
      "ids in cursor order",
    );
    cursorTo("gameoptions.begin");
    for (let i = 0; i < 9; i++) {
      assertEqual(menu_dispatch.mAgentState().cursor, i, "cursor " + i);
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    const { coop, skill, teamplay } = await import(
      "../../../src/sim/rules_cvars.ts"
    );
    const cvars = [coop, skill, teamplay];
    const saved = cvars.map((c) => c.value);
    const value = (id: string) => {
      const row = portRows("gameoptions").find((r) =>
        r.id === "gameoptions." + id
      );
      assertExists(row, id);
      return row.value;
    };
    try {
      skill.value = 2;
      assertEqual(value("skill"), "Hard difficulty", "skill");
      coop.value = 0;
      teamplay.value = 0;
      assertEqual(value("game_type"), "Deathmatch", "deathmatch");
      const noTeams = value("teamplay");
      coop.value = 1;
      teamplay.value = 1;
      assertEqual(value("game_type"), "Cooperative", "coop");
      assertEqual(value("teamplay") !== noTeams, true, "teamplay 1's name");
      assertEqual(value("teamplay") !== "Cooperative", true, "not the type");
    } finally {
      cvars.forEach((c, i) => c.value = saved[i]);
    }
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});

Deno.test("the credits publish each line they draw", () => {
  try {
    cmd.cmdExecuteString("menu_credits");
    const rows = portRows("credits");
    assertEqual(rows.length, 17, "lines");
    assertEqual(rows[0].label, "Quake version 1.09 by id Software", "first");
    assertEqual(
      rows.at(-1)?.label,
      "github.com/phughesmcr/icaro-engine",
      "last",
    );
    assertEqual(menu_dispatch.mAgentState().cursor, -1, "no cursor");
  } finally {
    keyState.keyDest = keyCodes.key_game;
    menuState.mState = menu_state_ns.m_none;
  }
});
