// Icaro's own game (src/games/icaro/) on Icaro's base, with the headless host
// and its server in the Worker: its menus, its HUD, and what it leaves to a
// client program (csprogs.dat). The process holds one host, so the tests
// share it and run in order.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import { makeScore, NamedPic, picName } from "../../support/hud_fakes.ts";
import { stubWindow } from "../../support/stub_window.ts";
import type {
  ClientServices,
  GameClient,
} from "../../../src/game-api/game_module.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { localServer, setLocalServer } from "../../../src/host/local_server.ts";
import { frames, framesUntil } from "../../support/worker_frames.ts";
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
  cmdServerMayRun,
} from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { cvarFindVar, cvarSet } from "../../../src/console/cvar.ts";
import {
  STAT_ACTIVEWEAPON,
  STAT_HEALTH,
  STAT_WEAPON,
} from "../../../src/sim/limits.ts";
import { gameClientState } from "../../../src/host/game_client.ts";
import { keyEvent } from "../../../src/console/keys/keys.ts";
import { hostWriteConfiguration } from "../../../src/host/startup.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { touchArea } from "../../../src/platform/ports/touch_port.ts";
import { vid } from "../../../src/platform/vid_state.ts";
import { conState } from "../../../src/console/console_state.ts";
import {
  type CsqcDraw,
  csqcDraw,
} from "../../../src/client/csqc/draw_calls.ts";
import { comLoadCsprogs } from "../../../src/fs/game_files.ts";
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
  agentStep,
} from "../../../apps/headless/agent/api.ts";
import { agentServerLink } from "../../../apps/headless/agent/server_link.ts";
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

const printed: string[] = [];
conSetAgentHook((txt) => printed.push(txt));
await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, {
    pak,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "../../../apps/headless/agent/server_worker_entry.ts",
      import.meta.url,
    ),
    menuPorts: null,
  })
);
conSetAgentHook(null);
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
// the agent's lockstep steps wait for it, as the dev tools' sessions link it
agentServerLink(serverWorker);
globalThis.addEventListener("unload", () => serverWorker.stop());
// vidGetPixelRatio reads it; after hostInit, which adds listeners to a window
if (!("window" in globalThis)) stubWindow({ devicePixelRatio: 1 });

function gameClient(): GameClient {
  const { client } = gameClientState;
  assertExists(client, "Icaro's client");
  return client;
}
const client = gameClient();

/** The cvar of this name, which must exist */
function cvarOf(name: string) {
  const v = cvarFindVar(name);
  assertExists(v, name);
  return v;
}

/** The open menu's rows */
function menuRows() {
  const rows = mMenuRows();
  assertExists(rows, "the menu has rows");
  return rows;
}

function press(key: number): void {
  keyEvent(key, true);
  keyEvent(key, false);
}

const labels = () => menuRows().map((row) => row.label).join(", ");

/** Opens the main menu and chooses the row with this label. */
function choose(label: string): void {
  cmdExecuteString("menu_main", srcCommand);
  const target = menuRows().findIndex((row) => row.label === label);
  assert(target >= 0, "no row " + label + " in " + labels());
  for (let i = 0; i < 10 && mAgentState().cursor !== target; i++) {
    press(K_DOWNARROW);
  }
  assertEqual(mAgentState().cursor, target, "the cursor reaches " + label);
  press(K_ENTER);
}

/** What fn draws: how many pictures, and the characters and strings. */
function drawn(fn: () => void) {
  const saved = { ...qcServices };
  const subpics: number[] = [];
  const strings: string[] = [];
  const out = { pics: 0, subpics, text: "", strings };
  Object.assign(
    qcServices,
    {
      drawPic: () => out.pics++,
      drawTransPic: () => out.pics++,
      drawSubPic: (_x, _y, _pic, srcY) => out.subpics.push(srcY),
      drawCharacter: (_x, _y, c) => out.text += String.fromCharCode(c & 127),
      drawString: (_x, _y, str) => out.strings.push(str),
    } satisfies Partial<ClientServices>,
  );
  try {
    fn();
  } finally {
    Object.assign(qcServices, saved);
  }
  return out;
}

function withHealth<T>(health: number, fn: () => T): T {
  const saved = cl.stats[STAT_HEALTH];
  cl.stats[STAT_HEALTH] = cl.statsf[STAT_HEALTH] = health;
  try {
    return fn();
  } finally {
    cl.stats[STAT_HEALTH] = cl.statsf[STAT_HEALTH] = saved;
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

Deno.test("icaro: a server may open a guest's invite screen, and no other menu", () => {
  assertEqual(cmdServerMayRun("menu_invite"), true);
  assertEqual(cmdServerMayRun("menu_multiplayer"), false);
});

Deno.test("icaro: the menu before a game has no Continue or Save", () => {
  cmdExecuteString("menu_main", srcCommand);
  assertEqual(labels(), "New Game, Load, Rooms, Options, Quit", "rows");
  press(K_ESCAPE);
});

Deno.test("icaro: it plays the base's maps", async () => {
  await headlessMap(GD_BASE_MAPS.next);
  assertEqual(cls.state, ca_connected, "cls.state");
  assertEqual(cls.signon, SIGNONS, "cls.signon");
  assertEqual(localServer().name, GD_BASE_MAPS.next, "map");
  assertEqual(cl.stats[STAT_HEALTH], 100, "health");

  // the base's player has no weapons, so the touch controls show no weapon
  // buttons; a game over the base has them once its player does
  assertEqual(client.downOnlyDives(), true, "the base's QuakeC ignores DOWN");
  assertEqual(client.wheelCoversWeapons(), false, "a game over it may add");
  assertEqual(client.hasWeapons(cl.items, cl.stats), false, "the base");
  const sigils = 0xf0000000 | 0;
  assertEqual(client.hasWeapons(sigils, cl.stats), false, "sigils");
  assertEqual(client.hasWeapons(1, cl.stats), true, "a shotgun");
  for (const stat of [STAT_WEAPON, STAT_ACTIVEWEAPON]) {
    const stats = cl.stats.slice();
    stats[stat] = 1;
    assertEqual(client.hasWeapons(0, stats), true, "stat " + stat);
  }

  const time = cl.time;
  await frames(72);
  assert(cl.time - time > 0.9, "a second of frames ran " + (cl.time - time));

  // forwarded to the Worker; its stat comes back in a later frame
  cmdExecuteString("give h 42", srcCommand);
  await framesUntil(() => cl.stats[STAT_HEALTH] === 42, 500, "no give h");
  assertEqual(cl.stats[STAT_HEALTH], 42, "give h");
});

Deno.test("icaro: the agent reports health and menus", async () => {
  agentAttach("lockstep");
  try {
    const text = agentObserve({ events: false });
    assert(text.includes("hp=42"), text);
    assert(!/\bweapon=/.test(text), text);
    assert(!/\barmor=/.test(text), text);
    assert(!/\bkeys=/.test(text), text);
    const json = agentObserve({ format: "json", events: false });
    assertExists(json.player, "the player");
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
    assertExists(menu, "a menu");
    assertEqual(menu.menu, "main", JSON.stringify(menu));
    assert(menu.rows.some((row) => row.label === "Options"), "options row");
    agentKey("escape");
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
  assertExists(main.rows, "main's rows");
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
    ] as const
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
  assertExists(credits.rows, "credits' rows");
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
  const server = localServer();
  setLocalServer({ ...server, maxClients: 4 });
  try {
    out = drawn(() => client.drawMenu());
    assertEqual(out.subpics.join(), "0,20,40,80,100,120", "rows in a room");
  } finally {
    setLocalServer(server);
  }
  press(K_ESCAPE);
});

Deno.test("icaro: a room can start on any mounted map", () => {
  cmdExecuteString("menu_gameoptions", srcCommand);
  assertEqual(menuState.mState, m_gameoptions, "screen");
  const { rooms } = menuGame;
  const [episode] = rooms.episodes();
  const names: string[] = [];
  for (let i = 0; i < episode.levels; i++) names.push(rooms.level(i).name);
  assertEqual(names.join(), "start,next", "levels");
  drawn(() => client.drawMenu());
  press(K_ESCAPE);
  press(K_ESCAPE);
  press(K_ESCAPE);
});

// A phone on its side, one upright and a computer, in CSS pixels: the insets,
// the touch buttons' row and the canvas CSQC draws on.
type ScreenLayout = [
  width: number,
  height: number,
  insets: Partial<typeof touchArea>,
  bar: [left: number, top: number, right: number, bottom: number],
];
const SCREENS = {
  landscape: [844, 390, { insetLeft: 47, insetRight: 47 }, [59, 12, 201, 52]],
  lefthanded: [844, 390, { insetLeft: 47 }, [643, 12, 785, 52]],
  upright: [390, 844, { insetTop: 47 }, [12, 59, 154, 99]],
  "upright, full row": [360, 740, {}, [12, 12, 290, 92]],
  computer: [1280, 720, {}, [0, 0, 0, 0]],
} satisfies Record<string, ScreenLayout>;
type ScreenName = keyof typeof SCREENS;
const SCREEN_NAMES = Object.keys(SCREENS) as ScreenName[];

/** What a client program drew, and the area it covers in CSS pixels */
interface ProgramDrawing {
  pics: string[];
  strings: string[];
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const newDrawing = (): ProgramDrawing => ({
  pics: [],
  strings: [],
  left: Infinity,
  top: Infinity,
  right: 0,
  bottom: 0,
});

/** Calls a GameClient member and returns what the program drew */
type Draw = (
  member: "drawHud" | "drawIntermission" | "drawFinale",
) => ProgramDrawing;

/**
 * Runs fn(draw) with the base pak's client program on one of SCREENS.
 */
function withProgram(screen: ScreenName, fn: (draw: Draw) => void): void {
  const [width, height, insets, bar] = SCREENS[screen];
  const saved = { draw: { ...csqcDraw }, area: { ...touchArea } };
  const size = [vid.width, vid.height];
  const unit = width > height ? height / 260 : 1; // CSS pixels
  let out = newDrawing();
  const cover = (x: number, y: number, w: number, h: number) => {
    out.left = Math.min(out.left, x * unit);
    out.top = Math.min(out.top, y * unit);
    out.right = Math.max(out.right, (x + w) * unit);
    out.bottom = Math.max(out.bottom, (y + h) * unit);
  };
  Object.assign(
    csqcDraw,
    {
      drawCachePicQC: (name) => new NamedPic(name, 100, 24),
      drawFillEx: (x, y, w, h) => cover(x, y, w, h),
      drawGetVirtualHeight: () => height / unit,
      drawGetVirtualWidth: () => width / unit,
      drawRawStringEx: (_x, _y, _w, _h, text) => out.strings.push(text),
      drawResetClipping: () => {},
      drawSubPicScaled: (x, y, w, h, pic) => {
        cover(x, y, w, h);
        out.pics.push(picName(pic).replace("gfx/", ""));
      },
    } satisfies Partial<CsqcDraw>,
  );
  Object.assign(touchArea, insets, {
    barLeft: bar[0],
    barTop: bar[1],
    barRight: bar[2],
    barBottom: bar[3],
  });
  [vid.width, vid.height] = [width, height];
  try {
    assert(clLoadCSProgsFrom(comLoadCsprogs), "the base pak has no program");
    fn((member) => {
      out = newDrawing();
      client[member]();
      return out;
    });
  } finally {
    clShutdownCSProgs();
    Object.assign(csqcDraw, saved.draw);
    Object.assign(touchArea, saved.area);
    [vid.width, vid.height] = size;
  }
}

Deno.test("icaro: the HUD is a face and the health's digits", () => {
  withProgram("computer", (draw) => {
    const pics = (health: number) =>
      withHealth(health, () => draw("drawHud").pics.join());
    assertEqual(pics(100), "face1,num_0,num_0,num_1", "100");
    assertEqual(pics(42), "face3,num_2,num_4", "42");
    assertEqual(pics(7), "face5,anum_7", "7 is red");
    assertEqual(pics(-30), "face5,anum_0", "below 0 shows 0");
    assertEqual(client.hudLines(100, 1), 0, "lines taken from the view");

    const viewsize = cvarOf("viewsize").string;
    cvarSet("viewsize", "120");
    try {
      assertEqual(pics(100), "", "viewsize 120 hides it");
    } finally {
      cvarSet("viewsize", viewsize);
    }
  });
});

Deno.test("icaro: the HUD keeps to the top, clear of the notch, the touch buttons and the messages", () => {
  for (const screen of SCREEN_NAMES) {
    withProgram(screen, (draw) => {
      const r = withHealth(100, () => draw("drawHud"));
      const [width, height] = SCREENS[screen];
      const a = touchArea;
      assert(
        r.left >= a.insetLeft && r.right <= width - a.insetRight &&
          r.top >= a.insetTop && r.bottom < height / 4,
        screen + ": on screen, at the top: " + JSON.stringify(r),
      );
      assert(
        r.left >= a.barRight || r.right <= a.barLeft || r.top >= a.barBottom,
        screen + ": clear of the buttons: " + JSON.stringify(r),
      );
      assert(conState.conHudTop >= r.bottom, screen + ": messages are below");
    });
    assertEqual(conState.conHudTop, 0, "the room goes with the program");
  }
});

Deno.test("icaro: +showscores lists the players, most frags first", () => {
  const saved = { scores: cl.scores, maxclients: cl.maxclients };
  const player = (name: string, frags: number) => makeScore({ name, frags });
  cl.maxclients = 4;
  cl.scores = [
    player("ann", 3),
    player("", 0),
    player("bob", 12),
    player("cat", -1),
  ];
  const LIST = "12,bob,3,ann,-1,cat";
  try {
    withProgram("upright", (draw) => {
      assertEqual(draw("drawHud").strings.join(), "", "not held");
      cmdExecuteString("+showscores", srcCommand);
      assertEqual(draw("drawHud").strings.join(), LIST, "held");
      cmdExecuteString("-showscores", srcCommand);
      assertEqual(draw("drawHud").strings.join(), "", "released");

      cl.intermission = 1;
      const over = draw("drawIntermission");
      assertEqual(over.pics.join(), "complete.lmp", "no health, a title");
      assertEqual(over.strings.join(), LIST, "players at intermission");

      cl.intermission = 2;
      const end = draw("drawFinale");
      assertEqual(end.pics.join(), "finale.lmp", "the finale's title");
      assert(conState.conHudTop >= end.bottom, "its text is below the title");

      cl.intermission = 0;
      assert(draw("drawHud").pics[0].startsWith("face"), "then the health");
    });
  } finally {
    cl.intermission = 0;
    cmdExecuteString("-showscores", srcCommand);
    Object.assign(cl, saved);
  }
});

Deno.test("icaro: a run's clock, pickups and countdown are under the health, on every screen", () => {
  const saved = { time: cl.time, stats: cl.statsf.slice() };
  const stats = (values: ArrayLike<number> | Record<number, number>) => {
    for (const [i, value] of Object.entries(values)) {
      cl.stats[Number(i)] = cl.statsf[Number(i)] = value;
    }
  };
  try {
    for (const screen of SCREEN_NAMES) {
      withProgram(screen, (draw) => {
        const hud = () => draw("drawHud");
        stats({ 32: 0, 33: 0, 34: 0, 35: 0, 36: 0 });
        assertEqual(hud().strings.join(), "", "a map with none");

        stats({ 35: 2, 36: 10 });
        assertEqual(hud().strings.join(), "2/10", "pickups and no clock");
        stats({ 35: 0, 36: 0 });

        cl.time = 100;
        stats({ 32: 1 });
        assertEqual(hud().strings.join(), "0:00.0", "in the start area");
        stats({ 32: 2, 33: 25.25, 34: 112.5, 35: 3, 36: 10 });
        const r = hud();
        assertEqual(r.strings.join(), "1:14.7,3/10,Ends 12", "on the way");
        const [width, height] = SCREENS[screen];
        const a = touchArea;
        assert(
          r.left >= a.insetLeft && r.right <= width - a.insetRight &&
            r.bottom < height / 2 && conState.conHudTop >= r.bottom &&
            (r.left >= a.barRight || r.right <= a.barLeft ||
              r.top >= a.barBottom),
          screen + ": clear of the rest: " + JSON.stringify(r),
        );
        stats({ 32: 3, 33: 3605.018 });
        assertEqual(hud().strings[0], "60:05.02", "finished");
      });
    }
  } finally {
    cl.time = saved.time;
    stats(saved.stats);
  }
});

Deno.test("icaro: the results list who finished, fastest first, then the rest by frags", () => {
  const saved = { maxclients: cl.maxclients, scores: cl.scores };
  const stats = [32, 40, 41, 42, 43].map((i) => [i, cl.statsf[i]] as const);
  const set = (i: number, value: number) => cl.stats[i] = cl.statsf[i] = value;
  cl.maxclients = 4;
  cl.scores = ["ann", "bob", "cat", "dan"].map((name, i) =>
    makeScore({ name, frags: i })
  );
  try {
    for (const screen of SCREEN_NAMES) {
      withProgram(screen, (draw) => {
        set(32, 3);
        set(40, 61.5);
        set(42, 9.04);
        cl.intermission = 1;
        const r = draw("drawIntermission");
        assertEqual(
          r.strings.join(),
          "2,cat,0:09.04,0,ann,1:01.50,3,dan,1,bob",
          screen,
        );
        assert(r.left >= 0 && r.right <= SCREENS[screen][0], screen + " fits");
      });
    }
  } finally {
    cl.intermission = 0;
    for (const [i, value] of stats) set(i, value);
    Object.assign(cl, saved);
  }
});

Deno.test("icaro: with no client program the health is a line of text", () => {
  const line = (member: "drawHud" | "drawIntermission") =>
    drawn(client[member]).strings.join();
  assertEqual(withHealth(42, () => line("drawHud")), "HEALTH 42", "health");
  cl.intermission = 1;
  try {
    assertEqual(line("drawHud"), "", "not at intermission");
    assertEqual(line("drawIntermission"), "LEVEL COMPLETE", "intermission");
  } finally {
    cl.intermission = 0;
  }
});

Deno.test("icaro: New Game asks before it ends a game", () => {
  choose("New Game");
  assert(localServer().active, "the game still runs");
  press(K_ESCAPE);
  cbufExecute();
  assert(localServer().active, "and does after escape");
  assertEqual(keyState.keyDest, key_menu, "back at the menu");
  press(K_ESCAPE);
});

Deno.test("icaro: a config saved under Quake's module runs, and Quake's settings outlive this one's", () => {
  const volume = cvarOf("volume").string;
  localStorage.setItem("quake_cvar_hudstyle", "2"); // as Quake's module leaves it
  localStorage.setItem(
    "quake_config",
    'bind "1" "impulse 1"\nhudstyle "2"\nvolume "0.25"\nscr_sbaralpha "1"\n',
  );
  const lines: string[] = [];
  conSetAgentHook((txt) => lines.push(txt));
  try {
    cmdExecuteString("exec config.cfg", srcCommand);
    cbufExecute();
    assertEqual(/unknown/i.test(lines.join("")), false, lines.join(""));
    assertEqual(cvarOf("volume").value, 0.25, "a setting both have");
    assertEqual(hostWriteConfiguration(), true, "saved");
    const config = localStorage.getItem("quake_config");
    assertExists(config, "the saved config");
    assert(config.includes('bind "1" "impulse 1"'), "Quake's key");
    assertEqual(localStorage.getItem("quake_cvar_hudstyle"), "2", "hudstyle");
  } finally {
    conSetAgentHook(null);
    cvarSet("volume", volume);
  }
});
