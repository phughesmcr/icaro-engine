// Fidelity finding F8: the Levels and Mods menus (Ironwail menu.c
// M_Menu_Maps_f, M_Menu_Mods_f and their list box)

import type { ClientServices } from "../../../src/game-api/game_module.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const cmd = await import("../../../src/console/cmd.ts");
const common = await import("../../../src/console/args.ts");
common.comSetContent(
  (await import("../../../src/games/quake/content.ts")).quakeContent,
);
const cvar_registry = await import(
  "../../../src/console/cvar_registry.ts"
);
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
const pak = await import("../../../src/fs/game_files.ts");
await import("../../../src/host/commands/register.ts");
const { hostSetGameSwitcher } = await import(
  "../../../src/host/commands/game_switch.ts"
);
const { drawGetVirtualHeight, drawGetVirtualWidth, drawSetExternals } =
  await import(
    "../../../src/ui/canvas.ts"
  );
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
import { menuState } from "../../../src/ui/menu/menu_state.ts";
import { mMenuCanvasScale } from "../../../src/ui/menu/draw.ts";
import { mMapsSetGame } from "../../../src/ui/menu/maps.ts";
import { quakeMapsMenu } from "../../../src/games/quake/menu_levels.ts";
import { cls } from "../../../src/client/session.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import {
  inputDriverInstall,
  inputDriverRecord,
} from "../../../src/platform/ports/input_port.ts";
import {
  TC_BindClient,
  TC_RestoreState,
  TC_SetState,
} from "../../support/client_bind.ts";

await import("../../support/server_calls.ts");

// The characters of the last frame, by row
const screen = new Map<number, Map<number, number>>();
const sounds: string[] = [];
const ran: string[] = [];

const services = {
  drawCachePic: () => ({ width: 240, height: 112 }),
  drawPic: () => {},
  drawTransPic: () => {},
  drawSubPic: () => {},
  drawFadeScreen: () => {},
  drawCharacter: (x, y, code) => {
    const row = screen.get(y) ?? new Map<number, number>();
    screen.set(y, row.set(x, code));
  },
  sLocalSound: (name) => sounds.push(name),
  inRequestPointerLock: () => {},
} satisfies Partial<ClientServices>;

// The menu is centred in the 2D screen
const originX = () => (drawGetVirtualWidth() - 320) >> 1;
const originY = () => (drawGetVirtualHeight() - 200) >> 1;

/** Draws a frame; returns its rows of text by their y in the 320x200 menu */
function frame(): Map<number, string> {
  screen.clear();
  menu_dispatch.mDraw();
  const rows = new Map<number, string>();
  for (const [y, chars] of screen) {
    let text = "";
    let last: number | null = null;
    for (const [x, code] of [...chars].sort(([a], [b]) => a - b)) {
      if (last !== null) text += " ".repeat(Math.max(0, (x - last) / 8 - 1));
      last = x;
      const c = code & 127;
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
  menu_dispatch.mDraw();
  for (const chars of screen.values()) {
    const xs = [...chars.keys()].sort((a, b) => a - b);
    const arrow = xs.find((x) => chars.get(x) === 12 || chars.get(x) === 13);
    if (arrow === undefined) continue;
    let name = "";
    for (let x = arrow + 8;; x += 8) {
      const code = chars.get(x);
      if (code === undefined) break;
      const c = code & 127;
      if (c === 32 || c === 46) break;
      name += String.fromCharCode(c);
    }
    return name;
  }
  return "";
}

function press(...list: number[]): void {
  for (const key of list) menu_dispatch.mKeydown(key);
}

const type = (word: string) => press(...[...word].map((c) => c.charCodeAt(0)));

/** Runs what the menu queued; the commands it sent */
function sent() {
  ran.length = 0;
  cmd.cbufExecute();
  return ran.join("; ");
}

function pointer(
  fn: typeof menu_dispatch.mMousemove,
  vx: number,
  vy: number,
): void {
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  fn(vx + originX(), vy + originY(), w, h);
}

const move = (vx: number, vy: number) =>
  pointer(menu_dispatch.mMousemove, vx, vy);
const tap = (vx: number, vy: number) =>
  pointer((x, y, w, h) => menu_dispatch.mTouchInput(x, y, w, h), vx, vy);
function click(vx: number, vy: number): void {
  pointer(menu_dispatch.mMouseButton, vx, vy);
  menu_dispatch.mKeydown(keyCodes.K_MOUSE1);
}

function menuTest(name: string, fn: () => void | Promise<void>): void {
  Deno.test(name, async () => {
    using _window = stubGlobal("window", { devicePixelRatio: 1 });
    const oldArgv = comArgsState.comArgv;
    const oldRegistered = comArgsState.registered;
    const oldRealtime = hostTiming.realtime;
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
          "skill",
          "game",
          "campaign",
        ]
      ) {
        cmd.cmdAddCommand(command, () => {
          const args: string[] = [];
          for (let i = 0; i < cmd.cmdArgc(); i++) args.push(cmd.cmdArgv(i));
          ran.push(args.join(" "));
        });
      }
      menu.mInit();
      TC_BindClient(services);
      common.comInitArgv(["quake"]);
      comArgsState.registered = new cvar_registry.Cvar("registered", "1");
      comArgsState.registered.value = 1;
      hostSetGameSwitcher(() => {});
      sounds.length = 0;
      await fn();
    } finally {
      hostSetGameSwitcher(null);
      comArgsState.registered = oldRegistered;
      common.comInitArgv(oldArgv ?? []);
      hostTiming.realtime = oldRealtime;
      TC_RestoreState();
      menuState.mState = menu_state_ns.m_none;
      keyState.keyDest = keyCodes.key_game;
    }
  });
}

type PakEntry = [name: string, length: number];

// A pak of these entries, all zeros
function makePak(entries: PakEntry[]): Uint8Array {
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
const maps = (...names: string[]) =>
  names.map((name): PakEntry => [`maps/${name}.bsp`, MAP]);
// twenty add-on levels, so that the list scrolls
const levels = Array.from(
  { length: 20 },
  (_, i) => "m" + String(i + 1).padStart(2, "0"),
);

let mounted: Promise<void> | null = null;

/** id1 with its maps, mymod with more, and another game directory */
function mount(): Promise<void> {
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
    await pak.comAddPakSequence(gamedata + "/id1/pak0.pak");
    await pak.comAddPakSequence(gamedata + "/mymod/pak0.pak");
    comArgsState.comModified = modified; // test paks are not id's pak0
  })();
  return mounted;
}

// The list menus' rows are 8 pixels from this y when they fill the screen
const LIST_TOP = 32;
const LIST_ROWS = 19;
const rowY = (row: number) => LIST_TOP + row * 8 + 4;

menuTest("with no maps or mods the menus say so", () => {
  cmd.cmdExecuteString("menu_maps");
  assertEqual(menuState.mState, menu_state_ns.m_maps, "Levels menu");
  assertEqual(text().includes("No maps found"), true, text());
  press(
    keyCodes.K_DOWNARROW,
    keyCodes.K_END,
    keyCodes.K_PGDN,
    keyCodes.K_ENTER,
  );
  assertEqual(menuState.mState, menu_state_ns.m_maps, "Enter does nothing");
  assertEqual(sent(), "", "and sends nothing");

  press(keyCodes.K_ESCAPE);
  cmd.cmdExecuteString("menu_mods");
  const shown = text();
  assertEqual(shown.includes("No other mods found."), true, shown);
  assertEqual(shown.includes("?game=<directory>"), true, shown);
  assertEqual(selected(), "id1", "the running game is still listed");
  press(keyCodes.K_ENTER);
  assertEqual(
    menuState.mState,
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
    press(keyCodes.K_ENTER);
    assertEqual(sent(), "game id1", "the way back");
  });
}

menuTest(
  "Maps and Mods are rows of the Single Player and main menus",
  () => {
    cmd.cmdExecuteString("menu_main");
    assertEqual(text().includes("MODS"), true, "the row without menumods.lmp");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 32 + 3 * 20 + 10),
      3,
      "fourth row",
    );
    press(
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_ENTER,
    );
    assertEqual(menuState.mState, menu_state_ns.m_mods, "main menu: Mods");
    press(keyCodes.K_ESCAPE);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "Escape: where it came from",
    );

    cmd.cmdExecuteString("menu_singleplayer");
    assertEqual(text().includes("MAPS"), true, "the row without sp_maps.lmp");
    click(100, 32 + 3 * 20 + 10);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_maps,
      "Single Player: Maps",
    );
    press(keyCodes.K_ESCAPE);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_singleplayer,
      "Escape goes back",
    );

    press(keyCodes.K_ESCAPE);
    cmd.cmdExecuteString("togglemenu");
    assertEqual(menuState.mState, menu_state_ns.m_none, "menu closed");
    cmd.cmdExecuteString("menu_mods");
    press(keyCodes.K_ESCAPE);
    assertEqual(
      keyState.keyDest,
      keyCodes.key_game,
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
      press(keyCodes.K_DOWNARROW);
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
    press(keyCodes.K_DOWNARROW);
    assertEqual(selected(), "mystart", "wraps to the top");
    press(keyCodes.K_UPARROW);
    assertEqual(selected(), "dm1", "and back");

    press(keyCodes.K_HOME);
    assertEqual(selected(), "mystart", "Home");
    press(keyCodes.K_END);
    assertEqual(selected(), "dm1", "End");
    press(keyCodes.K_HOME, keyCodes.K_PGDN);
    assertEqual(selected(), "m18", "Page Down: the last row in view");
    press(keyCodes.K_PGUP);
    assertEqual(selected(), "mystart", "Page Up");
  },
);

menuTest("Levels and Mods take their titles from the game", async () => {
  await mount();
  let rechecks = 0;
  mMapsSetGame({
    ...quakeMapsMenu,
    recheck: () => rechecks++,
    baseHeading: () => "Our levels",
    levelTitle: (name, base) => base && name === "e1m1" ? "First Steps" : "",
    dirTitle: (dir) => dir === "other" ? "Another Game" : "",
  });
  try {
    cmd.cmdExecuteString("menu_maps");
    press(keyCodes.K_END);
    const shown = text();
    for (const title of ["Our levels", "First Steps"]) {
      assertEqual(shown.includes(title), true, title + " in\n" + shown);
    }
    assertEqual(shown.includes("Quake"), false, shown);
    cmd.cmdExecuteString("menu_mods");
    assertEqual(text().includes("Another Game"), true, text());
    assertEqual(rechecks, 2, "once as each menu opens");
  } finally {
    mMapsSetGame(quakeMapsMenu);
  }
});

menuTest(
  "typing searches the Levels list, as Ironwail's list box does",
  async () => {
    await mount();
    hostTiming.realtime = 100;
    cmd.cmdExecuteString("menu_maps");
    type("m1");
    assertEqual(selected(), "m10", "first name with m1 after the cursor");
    const inside = [...frame().keys()].every((y) => y >= 0 && y <= 192);
    assertEqual(inside, true, "drawn inside the 320x200 menu");
    assertEqual(text().includes("Search: m1"), true, text());
    press(keyCodes.K_DOWNARROW);
    assertEqual(selected(), "m11", "arrows go to the next match");

    sounds.length = 0;
    type("x");
    assertEqual(sounds.join(), "misc/menu2.wav", "no match: error sound");
    assertEqual(text().includes("Search: m1"), true, "and not added");
    press(keyCodes.K_BACKSPACE);
    assertEqual([...frame().values()].includes("Search: m"), true, "backspace");

    press(keyCodes.K_ESCAPE);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_maps,
      "Escape clears the search",
    );
    assertEqual(text().includes("Search:"), false, "search gone");

    type("slip");
    assertEqual(selected(), "e1m1", "titles are searched too");
    hostTiming.realtime += 5;
    assertEqual(text().includes("Search:"), false, "the search times out");
  },
);

menuTest(
  "choosing a level starts it as a new single player game",
  async () => {
    await mount();
    TC_SetState({ sv: { active: true } });
    cmd.cmdExecuteString("menu_maps");
    press(keyCodes.K_DOWNARROW, keyCodes.K_ENTER);
    assertEqual(menuState.mState, menu_state_ns.m_skill, "asks the skill");
    assertEqual(sent(), "", "nothing started yet");
    press(keyCodes.K_ENTER);
    assertEqual(menuState.mState, menu_state_ns.m_none, "menu closed");
    assertEqual(keyState.keyDest, keyCodes.key_game, "back in the game");
    assertEqual(
      sent(),
      "disconnect; maxplayers 1; deathmatch 0; coop 0; campaign 0; skill 1; map m01",
      "commands",
    );
  },
);

menuTest("the Skill menu: keys, Escape, mouse and touch", async () => {
  await mount();
  cmd.cmdExecuteString("menu_maps");
  press(keyCodes.K_DOWNARROW, keyCodes.K_ENTER);
  assertEqual(menuState.mState, menu_state_ns.m_skill, "Skill menu");
  for (const name of ["Easy", "Normal", "Hard", "Nightmare"]) {
    assertEqual(text().includes(name), true, name + " in\n" + text());
  }

  // arrows wrap; the cursor starts on the current skill
  press(keyCodes.K_DOWNARROW, keyCodes.K_DOWNARROW, keyCodes.K_DOWNARROW);
  press(keyCodes.K_ENTER);
  assertEqual(sent().endsWith("skill 0; map m01"), true, ran.join("; "));

  // Escape goes back to the list, on the map
  cmd.cmdExecuteString("menu_maps");
  press(keyCodes.K_DOWNARROW, keyCodes.K_ENTER, keyCodes.K_ESCAPE);
  assertEqual(menuState.mState, menu_state_ns.m_maps, "back to Levels");
  assertEqual(selected(), "m01", "on the map");
  assertEqual(sent(), "", "nothing started");

  // a mouse click on a row starts at that skill
  press(keyCodes.K_ENTER);
  click(100, 56 + 2 * 24 + 10);
  assertEqual(menuState.mState, menu_state_ns.m_none, "started");
  assertEqual(sent().endsWith("skill 2; map m01"), true, ran.join("; "));

  // a tap too
  cmd.cmdExecuteString("menu_maps");
  press(keyCodes.K_ENTER);
  tap(100, 56 + 3 * 24 + 10);
  assertEqual(sent().endsWith("skill 3; map mystart"), true, ran.join("; "));
});

menuTest("a game without skills goes straight to the map", async () => {
  await mount();
  mMapsSetGame({ ...quakeMapsMenu, hasSkills: () => false });
  try {
    cmd.cmdExecuteString("menu_maps");
    press(keyCodes.K_DOWNARROW, keyCodes.K_ENTER);
    assertEqual(menuState.mState, menu_state_ns.m_none, "no Skill menu");
    assertEqual(sent().endsWith("campaign 0; map m01"), true, ran.join("; "));
  } finally {
    mMapsSetGame(quakeMapsMenu);
  }
});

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
  assertEqual(menuState.mState, menu_state_ns.m_maps, "the Maps row");
  assertEqual(selected(), "mystart", "not echo's argument");
});

menuTest("Levels by mouse and touch", async () => {
  await mount();
  cmd.cmdExecuteString("menu_maps");
  move(100, rowY(3));
  assertEqual(selected(), "m03", "hover selects");

  press(keyCodes.K_MWHEELDOWN);
  assertEqual(selected(), "m06", "the row now under the mouse");
  assertEqual(menu_dispatch.mMenuRowAt(100, rowY(0)), 3, "first row shown");
  press(keyCodes.K_MWHEELUP);

  // the dots below the list page down, those above page up
  tap(100, LIST_TOP + LIST_ROWS * 8 + 4);
  assertEqual(
    menu_dispatch.mMenuRowAt(100, rowY(18)) > 18,
    true,
    "paged down",
  );
  assertEqual(menuState.mState, menu_state_ns.m_maps, "still in the menu");
  tap(100, LIST_TOP - 4);
  assertEqual(menu_dispatch.mMenuRowAt(100, rowY(0)), 0, "paged up");

  // the scrollbar, in the last column: jumps to the click
  const barX = 8 + 37 * 8 + 4;
  click(barX, LIST_TOP + LIST_ROWS * 8 - 1);
  assertEqual(
    menu_dispatch.mMenuRowAt(100, rowY(18)) >= 28,
    true,
    "scrolled to end",
  );
  click(barX, LIST_TOP);
  assertEqual(
    menu_dispatch.mMenuRowAt(100, rowY(0)),
    0,
    "scrolled to the start",
  );

  // touch: a tap on an unselected row chooses it
  tap(100, rowY(5));
  assertEqual(menuState.mState, menu_state_ns.m_skill, "a tap asks the skill");
  press(keyCodes.K_ENTER);
  assertEqual(sent().endsWith("map m05"), true, ran.join("; "));

  cmd.cmdExecuteString("menu_maps");
  click(100, rowY(2));
  press(keyCodes.K_ENTER);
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

    press(keyCodes.K_ENTER);
    assertEqual(sent(), "", "the running game: no command");
    assertEqual(menuState.mState, menu_state_ns.m_main, "main menu");

    cmd.cmdExecuteString("menu_mods");
    press(keyCodes.K_DOWNARROW, keyCodes.K_ENTER);
    assertEqual(sent(), "game other", "game <dir>");
    assertEqual(menuState.mState, menu_state_ns.m_main, "main menu");

    cmd.cmdExecuteString("menu_mods");
    type("id");
    press(keyCodes.K_ENTER);
    assertEqual(sent(), "game id1", "typed, back to id1");

    cmd.cmdExecuteString("menu_mods");
    tap(100, shortRowY(2));
    assertEqual(sent(), "game other", "one tap");
  },
);

// A short list is centred, its rows at their first y
function shortRowY(row: number): number {
  for (let y = 0; y < 200; y++) {
    if (menu_dispatch.mMenuRowAt(100, y) === row) return y + 4;
  }
  throw new Error("no row " + row);
}

menuTest("Mods says why a switch would be refused", async () => {
  await mount();
  hostSetGameSwitcher(null);
  cmd.cmdExecuteString("menu_mods");
  assertEqual(text().includes("restart with -game <dir>"), true, text());

  comArgsState.registered = null;
  cmd.cmdExecuteString("menu_mods");
  assertEqual(text().includes("registered version"), true, text());
});

/** Runs fn as if the touch menu overlay were up; setTouch can change that */
async function withTouchMenu(
  fn: (setTouch: (on: boolean) => void) => void | Promise<void>,
): Promise<void> {
  let shown = true;
  inputDriverInstall({ ...inputDriverRecord(), touchMenuShown: () => shown });
  try {
    await fn((on) => shown = on);
  } finally {
    inputDriverInstall({ ...inputDriverRecord(), touchMenuShown: () => false });
  }
}

// With the touch menu up: six rows, 24 pixels each
const TOUCH_ROWS = 6;
const touchY = (row: number) => listTop() + row * 24 + 12;
// the list is centred, and its height depends on the rows
function listTop() {
  let y = 0;
  while (menu_dispatch.mMenuRowAt(100, y) < 0) y++;
  return y;
}
const visibleRows = () =>
  Array.from(
    { length: TOUCH_ROWS },
    (_, i) => menu_dispatch.mMenuRowAt(100, touchY(i)),
  );

menuTest("touch: the list menus' rows are finger-sized", async () => {
  await mount();
  await withTouchMenu((setTouch) => {
    // opened before the overlay is up, as from the console
    setTouch(false);
    cmd.cmdExecuteString("menu_maps m05");
    frame();
    setTouch(true);
    assertEqual(selected(), "m05", "the cursor stays in view");

    press(keyCodes.K_HOME);
    const rows = frame();
    const top = listTop();
    assertEqual(
      menu_dispatch.mMenuRowAt(100, top + 23),
      0,
      "row 0 is 24 tall",
    );
    assertEqual(
      menu_dispatch.mMenuRowAt(100, top + 24 * TOUCH_ROWS),
      -1,
      "end",
    );
    assertEqual(selected(), "mystart", "text drawn in its row");
    assertEqual(rows.get(top + 8)?.startsWith("mystart"), true, "centred");
    assertEqual(
      /^Levels {2}1-\d+ of \d+$/.test(rows.get(top - 24) ?? ""),
      true,
      "the counter follows the title: " + rows.get(top - 24),
    );

    // the Back button covers the menu from about x 247 on small phones
    screen.clear();
    menu_dispatch.mDraw();
    const title = screen.get(originY() + top - 24);
    assertExists(title);
    const right = Math.max(...title.keys()) - originX() + 8;
    assertEqual(right <= 240, true, "counter ends at " + right);

    // the bands above and below the rows page
    const before = visibleRows().find((row) => row >= 0);
    tap(100, top + 24 * TOUCH_ROWS + 12);
    const after = visibleRows().find((row) => row >= 0);
    assertExists(before);
    assertExists(after);
    assertEqual(after > before, true, "paged down");
    tap(100, top - 12);
    assertEqual(visibleRows().find((row) => row >= 0), before, "and up");

    // the scrollbar spans the taller rows
    tap(308, top + 24 * TOUCH_ROWS - 1);
    const last = visibleRows()[TOUCH_ROWS - 1];
    press(keyCodes.K_END);
    assertEqual(visibleRows()[TOUCH_ROWS - 1], last, "its foot: the end");

    // one tap starts the level, after a question when that ends a game
    press(keyCodes.K_HOME);
    tap(100, touchY(2));
    assertEqual(menuState.mState, menu_state_ns.m_skill, "then the skill");
    press(keyCodes.K_ENTER);
    assertEqual(sent().endsWith("map m02"), true, ran.join("; "));

    ran.length = 0;
    const state = cls.state;
    try {
      cls.state = 2;
      cmd.cmdExecuteString("menu_maps");
      frame();
      tap(100, touchY(2));
      assertEqual(keys.keyModalActive(), true, "asks first");
      assertEqual(sent(), "", "nothing yet");
      keys.keyEvent("y".charCodeAt(0), true);
      keys.keyEvent("y".charCodeAt(0), false);
      press(keyCodes.K_ENTER);
      assertEqual(sent().includes("map "), true, ran.join("; "));
    } finally {
      Object.assign(cls, { state });
    }
  });
});

menuTest("touch, a phone held upright: Levels fills the screen", async () => {
  await mount();
  await withTouchMenu(() => {
    drawSetExternals({ vid: { width: 375, height: 812 } });
    try {
      cmd.cmdExecuteString("menu_maps");
      menu_dispatch.mDraw();
      const scale = mMenuCanvasScale();
      const rows = new Map<number, number[]>();
      for (let y = -400; y < 600; y++) {
        const row = menu_dispatch.mMenuRowAt(100, y);
        if (row >= 0) rows.set(row, [...(rows.get(row) ?? []), y]);
      }
      const last = [...rows.values()].at(-1);
      assertExists(last);
      assertEqual(rows.size > 12, true, rows.size + " rows");
      assertEqual(last.length * scale > 42, true, "tall");
      assertEqual(last[0] > 200, true, "past Quake's menu");

      // the whole of the bands that page takes taps
      const firstRow = [...rows.values()][0];
      const at = (y: number) =>
        menu_dispatch.mTouchInput(150, (y - 100) * scale + 406, 375, 812);
      const shows = () => menu_dispatch.mMenuRowAt(100, firstRow[0]);
      const before = shows();
      at(last[last.length - 1] + last.length - 2);
      assertEqual(menuState.mState, menu_state_ns.m_maps, "still open");
      assertEqual(shows() > before, true, "paged down");
      at(firstRow[0] - firstRow.length + 2);
      assertEqual(menuState.mState, menu_state_ns.m_maps, "and still");
      assertEqual(shows(), before, "paged up");
      const y = last[last.length >> 1];
      menu_dispatch.mTouchInput(150, (y - 100) * scale + 406, 375, 812);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_skill,
        "and a tap there acts",
      );
      press(keyCodes.K_ENTER);
      assertEqual(sent().includes("map "), true, "and starts the map");
    } finally {
      drawSetExternals({ vid: { width: 640, height: 480 } });
    }
  });
});

// The menu port's rows: the cursor's row is the one the arrow is on
menuTest(
  "Levels and Mods publish their items as rows, blank lines left out",
  async () => {
    await mount();
    const check = (prefix: string) => {
      const state = menu_dispatch.mAgentState();
      const rows = state.rows;
      assertExists(rows);
      assertEqual(rows.length > 0, true, prefix + " rows");
      assertEqual(new Set(rows.map((r) => r.id)).size, rows.length, "ids");
      for (const r of rows) {
        assertEqual(r.id.startsWith(prefix + "."), true, r.id);
        assertEqual(/^[a-z]+\.[a-z0-9_]+$/.test(r.id), true, "id " + r.id);
        assertEqual(r.label.length > 0, true, r.id + " label");
        assertEqual(r.kind, "button", r.id + " kind");
      }
      assertEqual(rows[state.cursor].label, selected(), prefix + " cursor row");
      return rows;
    };

    cmd.cmdExecuteString("menu_maps");
    let rows = check("maps");
    assertEqual(rows.some((r) => r.id === "maps.e1m1"), true, "e1m1");
    assertEqual(
      rows.some((r) => r.id.startsWith("maps.line_")),
      true,
      "the headings are rows of text",
    );
    // every level, past the blank lines around the base game's heading
    const levelRows = rows.filter((r) =>
      r.id.startsWith("maps.line_") === false
    );
    for (let i = 0; i < levelRows.length; i++) {
      press(keyCodes.K_DOWNARROW);
      check("maps");
    }
    assertEqual(
      rows.findIndex((r) => r.id.startsWith("maps.line_")) <
        rows.findLastIndex((r) => r.id.startsWith("maps.line_") === false),
      true,
      "levels follow the heading",
    );

    press(keyCodes.K_ESCAPE);
    cmd.cmdExecuteString("menu_mods");
    rows = check("mods");
    assertEqual(rows.some((r) => r.id === "mods.mymod"), true, "mymod");
    press(keyCodes.K_DOWNARROW);
    check("mods");
  },
);
