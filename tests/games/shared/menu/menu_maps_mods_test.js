// Fidelity finding F8: the Levels and Mods menus (Ironwail menu.c
// M_Menu_Maps_f, M_Menu_Mods_f and their list box)

import { assertEqual } from "../../../support/assert.js";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../../src/render/gl_rsurf.ts");

const cmd = await import("../../../../src/core/console/cmd.ts");
const common = await import("../../../../src/core/common/common.ts");
common.comSetContent(
  (await import("../../../../src/games/quake/content.ts")).quakeContent,
);
const cvar_registry = await import(
  "../../../../src/core/console/cvar_registry.ts"
);
const input_port = await import("../../../../src/platform/ports/input_port.ts");
const pak = await import("../../../../src/core/pak/pak.ts");
const host_cmd = await import("../../../../src/core/host/host_cmd.ts");
const draw = await import("../../../../src/core/draw/gl_draw.ts");
const menu = await import("../../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const menu_state_ns = await import(
  "../../../../src/games/shared/menu/menu_state.ts"
);
import { menu_state } from "../../../../src/games/shared/menu/menu_state.ts";
import { M_Maps_SetGame } from "../../../../src/games/shared/menu/menu_maps.ts";
import { quakeMapsMenu } from "../../../../src/games/quake/menu_levels.ts";
import { keyState } from "../../../../src/core/keys/key_state.ts";
import { comArgsState } from "../../../../src/core/common/com_args_state.ts";
import { host_timing } from "../../../../src/core/host/host_state.ts";
import { INPUT_RegisterDriver } from "../../../../src/platform/ports/input_port.ts";
import {
  TC_BindClient,
  TC_RestoreState,
  TC_SetState,
} from "../../../support/client_bind.js";

// The characters of the last frame, by row
const screen = new Map();
const sounds = [];
const ran = [];

const services = {
  Draw_CachePic: () => ({ width: 240, height: 112 }),
  Draw_Pic: () => {},
  Draw_TransPic: () => {},
  Draw_SubPic: () => {},
  Draw_FadeScreen: () => {},
  Draw_Character: (x, y, code) => {
    if (!screen.has(y)) screen.set(y, new Map());
    screen.get(y).set(x, code);
  },
  sLocalSound: (name) => sounds.push(name),
  IN_RequestPointerLock: () => {},
};

// The menu is centred in the 2D screen
const originX = () => (draw.Draw_GetVirtualWidth() - 320) >> 1;
const originY = () => (draw.Draw_GetVirtualHeight() - 200) >> 1;

/** Draws a frame; returns its rows of text by their y in the 320x200 menu */
function frame() {
  screen.clear();
  menu_dispatch.M_Draw();
  const rows = new Map();
  for (const [y, chars] of screen) {
    let text = "";
    let last = null;
    for (const x of [...chars.keys()].sort((a, b) => a - b)) {
      if (last !== null) text += " ".repeat(Math.max(0, (x - last) / 8 - 1));
      last = x;
      const c = chars.get(x) & 127;
      text += c >= 32 && c < 127 ? String.fromCharCode(c) : "";
    }
    rows.set(y - originY(), text.trim());
  }
  return rows;
}

const text = () => [...frame().values()].join("\n");

/** The name on the row with the arrow cursor (character 12 or 13) */
function selected() {
  screen.clear();
  menu_dispatch.M_Draw();
  for (const chars of screen.values()) {
    const xs = [...chars.keys()].sort((a, b) => a - b);
    const arrow = xs.find((x) => chars.get(x) === 12 || chars.get(x) === 13);
    if (arrow === undefined) continue;
    let name = "";
    for (let x = arrow + 8; chars.has(x); x += 8) {
      const c = chars.get(x) & 127;
      if (c === 32 || c === 46) break;
      name += String.fromCharCode(c);
    }
    return name;
  }
  return "";
}

function press(...list) {
  for (const key of list) menu_dispatch.M_Keydown(key);
}

const type = (word) => press(...[...word].map((c) => c.charCodeAt(0)));

/** Runs what the menu queued; the commands it sent */
function sent() {
  ran.length = 0;
  cmd.cbufExecute();
  return ran.join("; ");
}

function pointer(fn, vx, vy) {
  const w = draw.Draw_GetVirtualWidth();
  const h = draw.Draw_GetVirtualHeight();
  fn(vx + originX(), vy + originY(), w, h);
}

const move = (vx, vy) => pointer(menu_dispatch.M_Mousemove, vx, vy);
const tap = (vx, vy) =>
  pointer((x, y, w, h) => menu_dispatch.M_TouchInput(x, y, w, h, true), vx, vy);
function click(vx, vy) {
  pointer(menu_dispatch.M_MouseButton, vx, vy);
  menu_dispatch.M_Keydown(input_port.K_MOUSE1);
}

function menuTest(name, fn) {
  Deno.test(name, async () => {
    const hadWindow = "window" in globalThis;
    if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
    const oldArgv = comArgsState.comArgv;
    const oldRegistered = comArgsState.registered;
    const oldRealtime = host_timing.realtime;
    try {
      cmd.cbufInit();
      cmd.cmdInit();
      for (
        const command of [
          "disconnect",
          "maxplayers",
          "deathmatch",
          "coop",
          "map",
          "game",
          "campaign",
        ]
      ) {
        cmd.cmdAddCommand(command, () => {
          const args = [];
          for (let i = 0; i < cmd.cmdArgc(); i++) args.push(cmd.cmdArgv(i));
          ran.push(args.join(" "));
        });
      }
      menu.M_Init();
      TC_BindClient(services);
      common.comInitArgv(["quake"]);
      comArgsState.registered = new cvar_registry.Cvar("registered", "1");
      comArgsState.registered.value = 1;
      host_cmd.Host_SetGameSwitcher(() => {});
      sounds.length = 0;
      await fn();
    } finally {
      host_cmd.Host_SetGameSwitcher(null);
      comArgsState.registered = oldRegistered;
      common.comInitArgv(oldArgv ?? []);
      host_timing.realtime = oldRealtime;
      TC_RestoreState();
      menu_state.m_state = menu_state_ns.m_none;
      keyState.keyDest = input_port.key_game;
      if (!hadWindow) delete globalThis.window;
    }
  });
}

// A pak of [name, length] entries, all zeros
function makePak(entries) {
  const dirofs = 12 + entries.reduce((sum, [, len]) => sum + len, 0);
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let filepos = 12;
  entries.forEach(([name, len], i) => {
    const entry = dirofs + 64 * i;
    bytes.set(new TextEncoder().encode(name), entry);
    view.setInt32(entry + 56, filepos, true);
    view.setInt32(entry + 60, len, true);
    filepos += len;
  });
  return bytes;
}

const MAP = 40000; // over ExtraMaps_Init's 32k
const maps = (...names) => names.map((name) => [`maps/${name}.bsp`, MAP]);
// twenty add-on levels, so that the list scrolls
const levels = Array.from(
  { length: 20 },
  (_, i) => "m" + String(i + 1).padStart(2, "0"),
);

let mounted = null;

/** id1 with its maps, mymod with more, and another game directory */
function mount() {
  mounted ??= (async () => {
    const modified = comArgsState.comModified;
    const gamedata = await Deno.makeTempDir();
    for (const dir of ["id1", "mymod", "other"]) {
      await Deno.mkdir(gamedata + "/" + dir);
    }
    await Deno.writeFile(
      gamedata + "/id1/pak0.pak",
      makePak(maps("start", "e1m1", "e1m2", "end", "dm1", "b_bh100")),
    );
    await Deno.writeFile(
      gamedata + "/mymod/pak0.pak",
      makePak(maps("zdm2", "myend", "mystart", ...levels)),
    );
    await Deno.writeFile(gamedata + "/other/pak0.pak", makePak([["a", 1]]));
    await pak.COM_AddPakSequence(gamedata + "/id1/pak0.pak");
    await pak.COM_AddPakSequence(gamedata + "/mymod/pak0.pak");
    comArgsState.comModified = modified; // test paks are not id's pak0
  })();
  return mounted;
}

// The list menus' rows are 8 pixels from this y when they fill the screen
const LIST_TOP = 32;
const LIST_ROWS = 19;
const rowY = (row) => LIST_TOP + row * 8 + 4;

menuTest("with no maps or mods the menus say so", () => {
  cmd.cmdExecuteString("menu_maps");
  assertEqual(menu_state.m_state, menu_state_ns.m_maps, "Levels menu");
  assertEqual(text().includes("No maps found"), true, text());
  press(
    input_port.K_DOWNARROW,
    input_port.K_END,
    input_port.K_PGDN,
    input_port.K_ENTER,
  );
  assertEqual(menu_state.m_state, menu_state_ns.m_maps, "Enter does nothing");
  assertEqual(sent(), "", "and sends nothing");

  press(input_port.K_ESCAPE);
  cmd.cmdExecuteString("menu_mods");
  const shown = text();
  assertEqual(shown.includes("No other mods found."), true, shown);
  assertEqual(shown.includes("?game=<directory>"), true, shown);
  assertEqual(selected(), "id1", "the running game is still listed");
  press(input_port.K_ENTER);
  assertEqual(
    menu_state.m_state,
    menu_state_ns.m_main,
    "choosing it goes back",
  );
  assertEqual(sent(), "", "without switching");
});

// Before mount(), whose other directories would be something else to choose:
// under a mission pack, id1 is the only other row, as in #479's report
for (const pack of ["hipnotic", "rogue"]) {
  menuTest(`under -${pack}, Mods doesn't say there are no others`, () => {
    common.comInitArgv(["quake", "-" + pack]);
    cmd.cmdExecuteString("menu_mods");
    const shown = text();
    assertEqual(shown.includes("1-1 of 1"), true, "only id1: " + shown);
    assertEqual(shown.includes("No other mods"), false, shown);
    press(input_port.K_ENTER);
    assertEqual(sent(), "game id1", "the way back");
  });
}

menuTest(
  "Maps and Mods are rows of the Single Player and main menus",
  () => {
    cmd.cmdExecuteString("menu_main");
    assertEqual(text().includes("MODS"), true, "the row without menumods.lmp");
    assertEqual(
      menu_dispatch.M_MenuRowAt(100, 32 + 3 * 20 + 10),
      3,
      "fourth row",
    );
    press(
      input_port.K_DOWNARROW,
      input_port.K_DOWNARROW,
      input_port.K_DOWNARROW,
      input_port.K_ENTER,
    );
    assertEqual(menu_state.m_state, menu_state_ns.m_mods, "main menu: Mods");
    press(input_port.K_ESCAPE);
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_main,
      "Escape: where it came from",
    );

    cmd.cmdExecuteString("menu_singleplayer");
    assertEqual(text().includes("MAPS"), true, "the row without sp_maps.lmp");
    click(100, 32 + 3 * 20 + 10);
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_maps,
      "Single Player: Maps",
    );
    press(input_port.K_ESCAPE);
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_singleplayer,
      "Escape goes back",
    );

    press(input_port.K_ESCAPE);
    cmd.cmdExecuteString("togglemenu");
    assertEqual(menu_state.m_state, menu_state_ns.m_none, "menu closed");
    cmd.cmdExecuteString("menu_mods");
    press(input_port.K_ESCAPE);
    assertEqual(
      keyState.keyDest,
      input_port.key_game,
      "from the game: back to it",
    );
  },
);

menuTest(
  "Levels lists add-on maps by type, then id1's under a heading",
  async () => {
    await mount();
    cmd.cmdExecuteString("menu_maps");
    assertEqual(selected(), "mystart", "the cursor starts on a start map");
    let shown = text();
    assertEqual(shown.includes("Levels"), true, shown);
    assertEqual(shown.includes("1-19 of 28"), true, shown);

    // start, levels, end, deathmatch
    const order = [selected()];
    for (let i = 0; i < 27; i++) {
      press(input_port.K_DOWNARROW);
      order.push(selected());
    }
    assertEqual(
      order.join(" "),
      ["mystart", ...levels, "myend", "zdm2", "start", "e1m1", "e1m2", "end"]
        .concat("dm1").join(" "),
      "list order, headings skipped",
    );
    shown = text();
    assertEqual(shown.includes("Original Quake levels"), true, shown);
    assertEqual(
      shown.includes("Slipgate Complex"),
      true,
      "id1 level titles",
    );
    press(input_port.K_DOWNARROW);
    assertEqual(selected(), "mystart", "wraps to the top");
    press(input_port.K_UPARROW);
    assertEqual(selected(), "dm1", "and back");

    press(input_port.K_HOME);
    assertEqual(selected(), "mystart", "Home");
    press(input_port.K_END);
    assertEqual(selected(), "dm1", "End");
    press(input_port.K_HOME, input_port.K_PGDN);
    assertEqual(selected(), "m18", "Page Down: the last row in view");
    press(input_port.K_PGUP);
    assertEqual(selected(), "mystart", "Page Up");
  },
);

menuTest("Levels and Mods take their titles from the game", async () => {
  await mount();
  let rechecks = 0;
  M_Maps_SetGame({
    recheck: () => rechecks++,
    baseHeading: () => "Our levels",
    levelTitle: (name, base) => base && name === "e1m1" ? "First Steps" : "",
    dirTitle: (dir) => dir === "other" ? "Another Game" : "",
  });
  try {
    cmd.cmdExecuteString("menu_maps");
    press(input_port.K_END);
    const shown = text();
    for (const title of ["Our levels", "First Steps"]) {
      assertEqual(shown.includes(title), true, title + " in\n" + shown);
    }
    assertEqual(shown.includes("Quake"), false, shown);
    cmd.cmdExecuteString("menu_mods");
    assertEqual(text().includes("Another Game"), true, text());
    assertEqual(rechecks, 2, "once as each menu opens");
  } finally {
    M_Maps_SetGame(quakeMapsMenu);
  }
});

menuTest(
  "typing searches the Levels list, as Ironwail's list box does",
  async () => {
    await mount();
    host_timing.realtime = 100;
    cmd.cmdExecuteString("menu_maps");
    type("m1");
    assertEqual(selected(), "m10", "first name with m1 after the cursor");
    const inside = [...frame().keys()].every((y) => y >= 0 && y <= 192);
    assertEqual(inside, true, "drawn inside the 320x200 menu");
    assertEqual(text().includes("Search: m1"), true, text());
    press(input_port.K_DOWNARROW);
    assertEqual(selected(), "m11", "arrows go to the next match");

    sounds.length = 0;
    type("x");
    assertEqual(sounds.join(), "misc/menu2.wav", "no match: error sound");
    assertEqual(text().includes("Search: m1"), true, "and not added");
    press(input_port.K_BACKSPACE);
    assertEqual([...frame().values()].includes("Search: m"), true, "backspace");

    press(input_port.K_ESCAPE);
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_maps,
      "Escape clears the search",
    );
    assertEqual(text().includes("Search:"), false, "search gone");

    type("slip");
    assertEqual(selected(), "e1m1", "titles are searched too");
    host_timing.realtime += 5;
    assertEqual(text().includes("Search:"), false, "the search times out");
  },
);

menuTest(
  "choosing a level starts it as a new single player game",
  async () => {
    await mount();
    TC_SetState({ sv: { active: true } });
    cmd.cmdExecuteString("menu_maps");
    press(input_port.K_DOWNARROW, input_port.K_ENTER);
    assertEqual(menu_state.m_state, menu_state_ns.m_none, "menu closed");
    assertEqual(keyState.keyDest, input_port.key_game, "back in the game");
    assertEqual(
      sent(),
      "disconnect; maxplayers 1; deathmatch 0; coop 0; campaign 0; map m01",
      "commands",
    );
  },
);

menuTest("menu_maps <map> selects that map", async () => {
  await mount();
  cmd.cmdExecuteString("menu_maps E1M2.bsp");
  assertEqual(selected(), "e1m2", "selected, any case, with .bsp");
  cmd.cmdExecuteString("menu_maps nosuchmap");
  assertEqual(selected(), "mystart", "unknown: the usual cursor");

  // the Single Player row ignores the last command's arguments
  cmd.cmdExecuteString("menu_singleplayer");
  cmd.cmdExecuteString("echo e1m2");
  click(100, 32 + 3 * 20 + 10);
  assertEqual(menu_state.m_state, menu_state_ns.m_maps, "the Maps row");
  assertEqual(selected(), "mystart", "not echo's argument");
});

menuTest("Levels by mouse and touch", async () => {
  await mount();
  cmd.cmdExecuteString("menu_maps");
  move(100, rowY(3));
  assertEqual(selected(), "m03", "hover selects");

  press(input_port.K_MWHEELDOWN);
  assertEqual(selected(), "m06", "the row now under the mouse");
  assertEqual(menu_dispatch.M_MenuRowAt(100, rowY(0)), 3, "first row shown");
  press(input_port.K_MWHEELUP);

  // the dots below the list page down, those above page up
  tap(100, LIST_TOP + LIST_ROWS * 8 + 4);
  assertEqual(
    menu_dispatch.M_MenuRowAt(100, rowY(18)) > 18,
    true,
    "paged down",
  );
  assertEqual(menu_state.m_state, menu_state_ns.m_maps, "still in the menu");
  tap(100, LIST_TOP - 4);
  assertEqual(menu_dispatch.M_MenuRowAt(100, rowY(0)), 0, "paged up");

  // the scrollbar, in the last column: jumps to the click
  const barX = 8 + 37 * 8 + 4;
  click(barX, LIST_TOP + LIST_ROWS * 8 - 1);
  assertEqual(
    menu_dispatch.M_MenuRowAt(100, rowY(18)) >= 28,
    true,
    "scrolled to end",
  );
  click(barX, LIST_TOP);
  assertEqual(
    menu_dispatch.M_MenuRowAt(100, rowY(0)),
    0,
    "scrolled to the start",
  );

  // touch: a tap on an unselected row selects it, a second one chooses it
  tap(100, rowY(5));
  assertEqual(
    menu_state.m_state,
    menu_state_ns.m_maps,
    "first tap only selects",
  );
  assertEqual(selected(), "m05", "selected");
  tap(100, rowY(5));
  assertEqual(menu_state.m_state, menu_state_ns.m_none, "second tap starts it");
  assertEqual(sent().endsWith("map m05"), true, ran.join("; "));

  cmd.cmdExecuteString("menu_maps");
  click(100, rowY(2));
  assertEqual(sent().endsWith("map m02"), true, "a mouse click starts it");
});

menuTest(
  "Mods lists the game directories and switches with game",
  async () => {
    await mount();
    common.comInitArgv(["quake", "-game", "mymod"]);
    cmd.cmdExecuteString("menu_mods");
    const shown = text();
    for (const name of ["Mods", "id1", "mymod", "other", "1-3 of 3"]) {
      assertEqual(shown.includes(name), true, name + " in\n" + shown);
    }
    assertEqual(shown.includes("No other mods"), false, shown);
    assertEqual(shown.includes("restart"), false, "a switch would work");
    assertEqual(selected(), "mymod", "the cursor starts on the running game");

    press(input_port.K_ENTER);
    assertEqual(sent(), "", "the running game: no command");
    assertEqual(menu_state.m_state, menu_state_ns.m_main, "main menu");

    cmd.cmdExecuteString("menu_mods");
    press(input_port.K_DOWNARROW, input_port.K_ENTER);
    assertEqual(sent(), "game other", "game <dir>");
    assertEqual(menu_state.m_state, menu_state_ns.m_main, "main menu");

    cmd.cmdExecuteString("menu_mods");
    type("id");
    press(input_port.K_ENTER);
    assertEqual(sent(), "game id1", "typed, back to id1");

    cmd.cmdExecuteString("menu_mods");
    tap(100, shortRowY(2));
    tap(100, shortRowY(2));
    assertEqual(sent(), "game other", "two taps");
  },
);

// A short list is centred, its rows at their first y
function shortRowY(row) {
  for (let y = 0; y < 200; y++) {
    if (menu_dispatch.M_MenuRowAt(100, y) === row) return y + 4;
  }
  throw new Error("no row " + row);
}

menuTest("Mods says why a switch would be refused", async () => {
  await mount();
  host_cmd.Host_SetGameSwitcher(null);
  cmd.cmdExecuteString("menu_mods");
  assertEqual(text().includes("restart with -game <dir>"), true, text());

  comArgsState.registered = null;
  cmd.cmdExecuteString("menu_mods");
  assertEqual(text().includes("registered version"), true, text());
});

/** Runs fn as if the touch menu overlay were up; setTouch can change that */
async function withTouchMenu(fn) {
  let shown = true;
  INPUT_RegisterDriver({ touchMenuShown: () => shown });
  try {
    await fn((on) => shown = on);
  } finally {
    INPUT_RegisterDriver({ touchMenuShown: () => false });
  }
}

// With the touch menu up: nine rows, 16 pixels each
const TOUCH_ROWS = 9;
const touchY = (row) => LIST_TOP + row * 16 + 8;
const visibleRows = () =>
  Array.from(
    { length: TOUCH_ROWS },
    (_, i) => menu_dispatch.M_MenuRowAt(100, touchY(i)),
  );

menuTest("touch: the list menus' rows are twice as tall", async () => {
  await mount();
  await withTouchMenu((setTouch) => {
    // opened before the overlay is up, as from the console
    setTouch(false);
    cmd.cmdExecuteString("menu_maps m05");
    frame();
    setTouch(true);
    assertEqual(selected(), "m05", "the cursor stays in view");

    press(input_port.K_HOME);
    const rows = frame();
    assertEqual(
      menu_dispatch.M_MenuRowAt(100, LIST_TOP + 15),
      0,
      "row 0 is 16 tall",
    );
    assertEqual(
      menu_dispatch.M_MenuRowAt(100, LIST_TOP + 16 * TOUCH_ROWS),
      -1,
      "end",
    );
    assertEqual(selected(), "mystart", "text drawn in its row");
    assertEqual(rows.get(LIST_TOP + 4)?.startsWith("mystart"), true, "centred");
    assertEqual(
      /^Levels {2}1-\d+ of \d+$/.test(rows.get(8)),
      true,
      "the counter follows the title: " + rows.get(8),
    );

    // the Back button covers the menu from about x 247 on small phones
    screen.clear();
    menu_dispatch.M_Draw();
    const right = Math.max(...screen.get(originY() + 8).keys()) - originX() + 8;
    assertEqual(right <= 240, true, "counter ends at " + right);

    // the bands above and below the rows page
    const before = visibleRows().find((row) => row >= 0);
    tap(100, LIST_TOP + 16 * TOUCH_ROWS + 12);
    const after = visibleRows().find((row) => row >= 0);
    assertEqual(after > before, true, "paged down");
    tap(100, LIST_TOP - 12);
    assertEqual(visibleRows().find((row) => row >= 0), before, "and up");

    // the scrollbar spans the taller rows
    tap(308, LIST_TOP + 16 * TOUCH_ROWS - 1);
    const last = visibleRows()[TOUCH_ROWS - 1];
    press(input_port.K_END);
    assertEqual(visibleRows()[TOUCH_ROWS - 1], last, "its foot: the end");

    // the first tap selects, the second starts the level
    press(input_port.K_HOME);
    tap(100, touchY(2));
    const name = selected();
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_maps,
      "first tap only selects",
    );
    tap(100, touchY(2));
    assertEqual(sent().endsWith("map " + name), true, ran.join("; "));
  });
});
