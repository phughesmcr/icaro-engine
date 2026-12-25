import "../../support/page_hooks.ts";
import { assertEqual } from "../../support/assert.ts";
import { menuRows, pagedRows } from "../../support/menu_pages.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import type { ClientServices } from "../../../src/game-api/game_module.ts";
import type { NetRoomConfig } from "../../../src/net/transports.ts";
import { keyState } from "../../../src/console/keys/key_state.ts"; // The web multiplayer menus and the page's ?server= link: the lobby address
// is checked before it reaches the command buffer, it is kept in the page
// URL, and Start Game sends one room request at a time.

const cmd = await import("../../../src/console/cmd.ts");
const common = await import("../../../src/host/content_check.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { menuState } from "../../../src/ui/menu/menu_state.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
import {
  localServer,
  type LocalServerLink,
  setLocalServerLink,
} from "../../../src/host/local_server.ts";
import * as cvar from "../../../src/console/cvar.ts";
import * as rules from "../../../src/sim/rules_cvars.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
import {
  shellDefaults,
  shellInstall,
} from "../../../src/platform/ports/shell_port.ts";
import { shellWebDriver } from "../../../src/platform/browser/shell_web.ts";
import { cls } from "../../../src/client/session.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { scrSetAgentHook } from "../../../src/ui/screen/center_print.ts";
const sys = await import("../../../src/platform/sys.ts");

function fakeLocation(search: string) {
  return { origin: "https://example.test", pathname: "/play/", search: search };
}

/** Runs fn on a page opened with this query string */
function withSearch(search: string, fn: () => void): void {
  using _location = stubGlobal("location", fakeLocation(search));
  fn();
}

// Fake `connect` and `bind` commands that record what reaches them.
let commandsReady = false;

function initCommands() {
  cmd.cbufInit();
  if (commandsReady === true) return;
  cmd.cmdInit();
  commandsReady = true;
}

// MENU-2: the lobby address can't inject commands

Deno.test("Sys_ParseLobbyURL accepts a WebSocket lobby with a plain path, and nothing unsafe", () => {
  assertEqual(
    sys.sysParseLobbyURL("wss://quake.example/mp"),
    "wss://quake.example/mp",
    "tunnel prefix",
  );
  assertEqual(
    sys.sysParseLobbyURL("wss://quake.example/mp/"),
    "wss://quake.example/mp",
    "trailing slash",
  );
  for (
    const [raw, want] of [
      ["WS://127.0.0.1:4433", "ws://127.0.0.1:4433"],
      ["wss://[::1]:4433", "wss://[::1]:4433"],
      ["wss://my_lobby.example", "wss://my_lobby.example"],
    ]
  ) {
    assertEqual(sys.sysParseLobbyURL(raw), want, raw);
  }
  const bad = [
    'wss://a.example/mp";bind w quit;"',
    "wss://a.example/m p",
    "wss://a.example/mp?room=x",
    "wss://a.example/mp#x",
    "wss://u:p@a.example/mp",
    "wss://a.example/%22",
    "wss://a.example/it's",
    "wss://a.example/mp\nquit",
    "wss://a.example\\mp",
    "wss://a.example;quit",
    "wss://a.example:99999",
    "wss://",
    "",
    "lobby.example:4433",
    "https://lobby.example",
    "wts://lobby.example:4433",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ];
  for (const raw of bad) {
    assertEqual(sys.sysParseLobbyURL(raw), null, JSON.stringify(raw));
  }
});

Deno.test("Sys_PageURL names the content the page runs, keeps a valid server=, adds room= and drops the rest", () => {
  withSearch(
    "?server=wss%3A%2F%2Flobby.example%2Fmp&game=rogue&room=OLD1&foo=1",
    () => {
      const server = "&server=wss%3A%2F%2Flobby.example%2Fmp";
      try {
        sys.sysSetPageContent("id1", ["rogue"]);
        assertEqual(
          sys.sysPageURL("AB12"),
          "https://example.test/play/?room=AB12&base=id1&game=rogue" + server,
          "room, content and server",
        );
        assertEqual(
          sys.sysPageURL(null),
          "https://example.test/play/?base=id1&game=rogue" + server,
          "cleared room keeps base, game and server",
        );
        sys.sysSetPageContent("icaro", ["mygame"]);
        assertEqual(
          sys.sysPageURL(null),
          "https://example.test/play/?base=icaro&game=mygame" + server,
          "a game over Icaro's base: a reload doesn't ask for id's data",
        );
        sys.sysSetPageContent("librequake");
        assertEqual(
          sys.sysPageURL("AB12"),
          "https://example.test/play/?room=AB12&base=librequake" + server,
          "LibreQuake played without the address's pack: the link has none",
        );
        assertEqual(
          sys.sysPageURL(null),
          "https://example.test/play/?" + server.slice(1),
          "no game directory: the launcher's own pick stands",
        );
      } finally {
        sys.sysSetPageContent(null);
      }
    },
  );
  withSearch("?server=%22;bind%20w%20quit;%22&room=OLD1", () => {
    assertEqual(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12",
      "invalid server dropped",
    );
  });
  withSearch("?room=OLD1", () => {
    assertEqual(
      sys.sysPageURL(null),
      "https://example.test/play/",
      "nothing kept",
    );
  });
});

Deno.test("Sys_LeaveGameURL takes room= off the address, except once when it is kept", () => {
  const replaced: unknown[] = [];
  using _location = stubGlobal("location", fakeLocation("?room=AB12"));
  using _history = stubGlobal("history", {
    replaceState: (_data: unknown, _unused: string, url: unknown) =>
      replaced.push(url),
  });
  sys.sysKeepGameURL(true);
  sys.sysLeaveGameURL();
  assertEqual(replaced.length, 0, "a room being brought back stays");
  sys.sysLeaveGameURL();
  assertEqual(
    replaced.join(),
    "https://example.test/play/",
    "the next game leaves the room",
  );
});

// Start Game

const OPTIONS = {
  coop: 1,
  teamplay: 2,
  skill: 3,
  fraglimit: 40,
  timelimit: 15,
};
const hosted: NetRoomConfig[] = [];
const pageUrls: string[] = [];
let canHost = true;
let hostReply: () => Promise<unknown> = () =>
  Promise.resolve({ id: "ABCD2345", public: true });

function initMenu() {
  common.comInit(); // registered cvar, read by the episode list
  keys.keyInit();
  menu.mInit();
  TC_BindClient(
    {
      netMultiplayerAvailable: () => true,
      netLobbyServer: () =>
        sys.sysParseLobbyURL(
          new URLSearchParams(globalThis.location.search).get("server"),
        ),
      netCanHostInBrowser: () => canHost,
      netQueryRooms: () => Promise.resolve({ publicRooms: true, rooms: [] }),
      netHostRoom: (config) => {
        hosted.push(config);
        return hostReply();
      },
    } satisfies Partial<ClientServices>,
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const ROOM_URL =
  "https://example.test/play/?room=ABCD2345&server=wss%3A%2F%2Flobby.example%2Fmp";

const unused = () => {
  throw new Error("these menus don't call it");
};
/** A Worker's link: the menus only ask whether there is one */
const LINK: LocalServerLink = {
  command: unused,
  ran: unused,
  spawn: unused,
  spawning: false,
  shutdown: unused,
  autosave: unused,
  invalidateSave: unused,
  lastSave: null,
  viewthing: unused,
};

interface StartGame {
  /** the page's query string */
  search?: string;
  link: LocalServerLink | null;
  /** runs once the room is hosted, before the page is put back */
  then?: () => void | Promise<void>;
}

/** Opens Start Game, sets the options and presses begin game */
async function beginGame(
  { search = "?server=wss://lobby.example/mp", link, then = () => {} }:
    StartGame,
): Promise<string[]> {
  initCommands();
  // The client registers these in hostInitLocal, which this test doesn't run
  for (
    const rule of [
      rules.coop,
      rules.teamplay,
      rules.skill,
      rules.fraglimit,
      rules.timelimit,
    ]
  ) {
    if (cvar.cvarFindVar(rule.name) === null) cvar.cvarRegisterVariable(rule);
  }
  for (const [name, value] of Object.entries(OPTIONS)) {
    cvar.cvarSet(name, String(value));
  }
  initMenu();
  hosted.length = 0;
  pageUrls.length = 0;
  const commands: string[] = [];
  const location = fakeLocation(search);
  const replaceState = (_state: unknown, _title: string, url: string) => {
    pageUrls.push(url);
    location.search = new URL(url).search;
  };
  using _location = stubGlobal("location", location);
  using _history = stubGlobal("history", { replaceState });
  try {
    setLocalServerLink(localServer(), link);
    cmd.cmdExecuteString("menu_gameoptions");
    await settle(); // the lobby says it has a list: Listed is shown
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW); // Max players
    for (let i = 0; i < 20; i++) {
      menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    }
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_UPARROW); // Listed
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW); // begin game
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute((line) => commands.push(line));
    await settle();
    await then();
  } finally {
    setLocalServerLink(null, null);
    cmd.cbufInit();
    keyState.keyDest = keyCodes.key_game;
  }
  return commands;
}

Deno.test("Start Game starts a listen server and registers the room with the lobby", async () => {
  hostReply = () => Promise.resolve({ id: "ABCD2345", public: true });
  const commands = await beginGame({ link: LINK });
  assertEqual(
    commands.map((line) => line.trim().split(" ")[0]).join(" "),
    "maxplayers listen noexit samelevel map",
    "the server's rules, then its map",
  );
  assertEqual(commands[0].trim(), "maxplayers 16", "the most a room holds");
  assertEqual(hosted.length, 1, "one room");
  assertEqual(hosted[0].public, true, "listed, as the menu's row says");
  assertEqual(
    JSON.stringify(hosted[0].options),
    JSON.stringify(OPTIONS),
    "the menu's options",
  );
  assertEqual(menuState.mState, menu_state_ns.m_invite, "the link to share");
  assertEqual(pageUrls.join(), ROOM_URL, "the address to share");
});

const rowValue = (id: string) => menuRows().find((row) => row.id === id)?.value;

/** Presses Enter on the invite in a browser with this navigator; its status */
async function shareInvite(navigator: unknown): Promise<string | undefined> {
  using _navigator = stubGlobal("navigator", navigator);
  menu_dispatch.mKeydown(keyCodes.K_ENTER);
  await settle();
  return menuRows().find((row) => row.id === "invite.status")?.label;
}

Deno.test("a host's invite shares the room's link, or copies it, and always shows it", async () => {
  hostReply = () => Promise.resolve({ id: "ABCD2345", public: false });
  const calls: string[] = [];
  const refuse = (name: string) => () => {
    calls.push(name);
    return Promise.reject(new DOMException("no", "NotAllowedError"));
  };
  const share = (data: { url: string }) =>
    Promise.resolve(void calls.push("share " + data.url));
  const writeText = (text: string) =>
    Promise.resolve(void calls.push("copy " + text));
  const closeSheet = () =>
    Promise.reject(new DOMException("closed", "AbortError"));
  shellInstall(shellWebDriver);
  try {
    await beginGame({
      link: LINK,
      then: async () => {
        for (
          const [navigator, want, says] of [
            [{ share, clipboard: { writeText } }, "share " + ROOM_URL, null],
            [{ clipboard: { writeText } }, "copy " + ROOM_URL, "Link copied"],
            [{ share: closeSheet, clipboard: { writeText } }, "", null],
            [
              { share: refuse("share"), clipboard: { writeText } },
              "share,copy " + ROOM_URL,
              "Link copied",
            ],
            [
              { clipboard: { writeText: refuse("copy") } },
              "copy",
              "Can't share here: use the code above",
            ],
            // a plain http:// page
            [{}, "", "Can't share here: use the code above"],
          ] as const
        ) {
          calls.length = 0;
          const status = await shareInvite(navigator);
          assertEqual(calls.join(), want, "where the link went");
          assertEqual(status ?? null, says, "what the screen says");
          assertEqual(rowValue("invite.code"), "ABCD2345", "the code");
          assertEqual(rowValue("invite.link"), ROOM_URL, "the link");
        }
      },
    });
  } finally {
    shellInstall(shellDefaults);
  }
});

Deno.test("an itch.io game's invite is its itch page, shown to type where it can't be copied", async () => {
  hostReply = () => Promise.resolve({ id: "ABCD2345", public: false });
  const copied: string[] = [];
  const writeText = (text: string) => Promise.resolve(void copied.push(text));
  const refuse = () =>
    Promise.reject(new DOMException("no", "NotAllowedError"));
  shellInstall(shellWebDriver);
  try {
    for (
      const [url, typed] of [
        // 40 characters fill the menu's line, and 41 don't fit
        [
          "https://maker.itch.io/swarm-party/",
          "maker.itch.io/swarm-party/?room=ABCD2345",
        ],
        [
          "https://maker.itch.io/swarm-partys/",
          "Can't share here: use the code above",
        ],
      ]
    ) {
      const document = {
        querySelector: (selector: string) =>
          selector === 'meta[name="icaro-itch"]' ?
            { getAttribute: () => url } :
            null,
      };
      using _document = stubGlobal("document", document);
      await beginGame({
        link: LINK,
        then: async () => {
          const link = url + "?room=ABCD2345";
          assertEqual(rowValue("invite.link"), link, "the link");
          assertEqual(rowValue("invite.code"), "ABCD2345", "the code");
          assertEqual(pageUrls.join(), ROOM_URL, "the page's own address");
          assertEqual(
            await shareInvite({ clipboard: { writeText } }),
            "Link copied",
          );
          assertEqual(copied.pop(), link, "what was copied");
          const refused = { share: refuse, clipboard: { writeText: refuse } };
          assertEqual(await shareInvite(refused), typed, "neither works");
        },
      });
    }
  } finally {
    shellInstall(shellDefaults);
  }
});

Deno.test("the Multiplayer menu opens the invite while the page is in a room", async () => {
  const state = cls.state;
  try {
    await beginGame({
      link: LINK,
      then: () => {
        menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
        assertEqual(menuState.mState, menu_state_ns.m_none, "back to the game");

        cmd.cmdExecuteString("menu_multiplayer");
        assertEqual(menuRows().length, 3, "not in a game");

        cls.state = 2; // ca_connected
        cmd.cmdExecuteString("menu_multiplayer");
        menu_dispatch.mKeydown(keyCodes.K_UPARROW); // wraps to the last row
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        assertEqual(menuState.mState, menu_state_ns.m_invite, "the invite");
        assertEqual(rowValue("invite.link"), ROOM_URL, "the link");
        menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
        assertEqual(menuState.mState, menu_state_ns.m_multiplayer, "back");
      },
    });
  } finally {
    cls.state = state;
  }
});

Deno.test("a map's invite spot opens the invite, and a server can't force it on anybody", async () => {
  const { realtime } = hostTiming;
  const said: string[] = [];
  scrSetAgentHook((text) => said.push(text));
  const { demoplayback, signon } = cls;
  const server = (line: string) => {
    cmd.cbufAddServerText(line + "\n");
    cmd.cbufExecute();
    return menuState.mState === menu_state_ns.m_invite &&
      keyState.keyDest === keyCodes.key_menu;
  };
  const close = () => {
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    assertEqual(menuState.mState, menu_state_ns.m_none, "back to the game");
    assertEqual(keyState.keyDest, keyCodes.key_game, "playing");
  };
  try {
    await beginGame({
      link: LINK,
      then: () => {
        close();
        cls.signon = 4; // SIGNONS
        assertEqual(server("menu_invite"), false, "it has just been open");
        hostTiming.realtime += 6;
        assertEqual(server("menu_invite https://evil.test"), true, "opened");
        assertEqual(rowValue("invite.link"), ROOM_URL, "this page's link");
        hostTiming.realtime += 60;
        menu_dispatch.mDraw();
        close();
        assertEqual(server("menu_invite"), false, "open until just now");

        hostTiming.realtime += 6;
        for (const dest of [keyCodes.key_console, keyCodes.key_message]) {
          keyState.keyDest = dest;
          assertEqual(server("menu_invite"), false, "over " + dest);
          assertEqual(keyState.keyDest, dest, "left alone");
        }
        cmd.cmdExecuteString("menu_multiplayer");
        assertEqual(server("menu_invite"), false, "over a menu");
        menuState.mState = menu_state_ns.m_none;
        keyState.keyDest = keyCodes.key_game;
        cls.demoplayback = true;
        assertEqual(server("menu_invite"), false, "in a demo");
        cls.demoplayback = demoplayback;
        cls.signon = 1;
        assertEqual(server("menu_invite"), false, "while connecting");
        cls.signon = 4; // SIGNONS

        // the player's own server, and the player at the console
        cmd.cmdExecuteString("menu_invite");
        assertEqual(
          menuState.mState,
          menu_state_ns.m_invite,
          "a host's own map",
        );
        close();
        keyState.keyDest = keyCodes.key_console;
        cmd.cmdExecuteString("menu_invite");
        assertEqual(menuState.mState, menu_state_ns.m_none, "but not there");
        keyState.keyDest = keyCodes.key_game;
        assertEqual(said.length, 0, "nothing to say");

        globalThis.location.search = "";
        cmd.cmdExecuteString("menu_invite");
        assertEqual(menuState.mState, menu_state_ns.m_none, "no room");
        assertEqual(said.length, 1, "says why");
      },
    });
  } finally {
    scrSetAgentHook(null);
    hostTiming.realtime = realtime;
    cls.demoplayback = demoplayback;
    cls.signon = signon;
  }
});

Deno.test("Start Game that can't host stays on the menu and says why", async () => {
  const reasons: string[] = [];
  for (
    const game of [
      { link: LINK, search: "?server=%22;bind%20w%20quit;%22" },
      { link: null },
      { link: LINK, host: false },
    ]
  ) {
    canHost = game.host !== false;
    try {
      assertEqual((await beginGame(game)).length, 0, "no commands");
    } finally {
      canHost = true;
    }
    assertEqual(hosted.length, 0, "no room");
    assertEqual(menuState.mState, menu_state_ns.m_gameoptions, "on the menu");
    reasons.push(menuState.mReturnReason);
  }
  assertEqual(
    reasons.join("|"),
    "?server= refused|No local server to host with|" +
      "This browser can't host: no WebRTC",
    "reasons",
  );
});

Deno.test("Start Game that fails after the map began opens the menu again and says why", async () => {
  const reason = "Too many rooms created. Wait a minute and try again.";
  const fail = (cancelled: boolean) => () =>
    Promise.reject(Object.assign(new Error(reason), { cancelled }));
  hostReply = fail(false);
  await beginGame({ link: LINK });
  assertEqual(menuState.mState, menu_state_ns.m_gameoptions, "on the menu");
  assertEqual(menuState.mReturnReason, reason, "why");

  hostReply = fail(true);
  await beginGame({ link: LINK });
  assertEqual(menuState.mState, menu_state_ns.m_none, "replaced: no menu");
});

// The host's players screen

const { msgState } = await import("../../../src/net/msg_read.ts");
const { SizeBuf, szClear } = await import("../../../src/net/sizebuf.ts");
const { msgWriteByte, msgWriteString } = await import(
  "../../../src/net/msg_write.ts"
);
const { msgBeginReading } = await import("../../../src/net/msg_read.ts");
const { clParseSvcUpdatename } = await import(
  "../../../src/client/net/parse/svc.ts"
);
const { cl, Scoreboard } = await import("../../../src/client/session.ts");

const nameMessage = new SizeBuf({ size: 256 });

/** The server says who is in slot, "" for nobody */
function slotSays(slot: number, name: string): void {
  szClear(nameMessage);
  msgWriteByte(nameMessage, slot);
  msgWriteString(nameMessage, name);
  const saved = msgState.netMessage;
  msgState.netMessage = nameMessage;
  try {
    msgBeginReading();
    clParseSvcUpdatename(0);
  } finally {
    msgState.netMessage = saved;
  }
}

const press = (key: number) => {
  keys.keyEvent(key, true);
  keys.keyEvent(key, false);
};
const rowLabels = () => menuRows().map((row) => row.label);
const cursorLabel = () =>
  rowLabels()[menu_dispatch.mAgentState().cursor] ?? null;

/** The commands the last key queued */
function queued() {
  const lines: string[] = [];
  cmd.cbufExecute((line) => lines.push(line.trim()));
  return lines.join("; ");
}

/** fn in a room this page hosts, the players screen open on guests */
async function playersScreen(guests: string[], fn: () => void): Promise<void> {
  const { state } = cls;
  const { maxclients, playerentity, scores } = cl;
  try {
    hostReply = () => Promise.resolve({ id: "ABCD2345", public: true });
    await beginGame({
      link: LINK,
      then: () => {
        menu_dispatch.mKeydown(keyCodes.K_ESCAPE); // closes the invite
        setLocalServerLink(
          { ...localServer(), active: true, maxClients: 16 },
          LINK,
        );
        cls.state = 2; // ca_connected
        cl.maxclients = 16;
        cl.playerentity = 1; // the host, in slot 0
        cl.scores = Array.from({ length: 16 }, () => new Scoreboard());
        ["Host", ...guests].forEach((name, slot) => slotSays(slot, name));
        cmd.cmdExecuteString("menu_multiplayer");
        for (let i = 0; cursorLabel() !== "Remove a player" && i < 5; i++) {
          menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
        }
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        assertEqual(menuState.mState, menu_state_ns.m_players, "players");
        fn();
      },
    });
  } finally {
    cls.state = state;
    Object.assign(cl, { maxclients, playerentity, scores });
  }
}

Deno.test("the host removes the chosen guest by slot, after a yes", async () => {
  // the second name is in gold letters, the third tries to be a command
  await playersScreen(["Ann", "\xc1\xee\xee", 'x";quit', "Ann"], () => {
    assertEqual(
      rowLabels().join("|"),
      '#2 Ann|#3 Ann|#4 x";quit|#5 Ann',
      "the others by name, the host left out",
    );
    press(keyCodes.K_DOWNARROW);
    press(keyCodes.K_DOWNARROW);

    press(keyCodes.K_ENTER);
    press(keyCodes.K_ENTER); // NO is selected
    assertEqual(queued(), "", "not without a yes");

    press(keyCodes.K_ENTER);
    press(121); // 'y'
    assertEqual(queued(), "kick # 4", "the slot, never the name");
  });
});

Deno.test("the players screen pages through a full room", async () => {
  const names = Array.from({ length: 15 }, (_, i) => "P" + i);
  await playersScreen(names, () => {
    assertEqual(
      pagedRows().join(),
      names.map((_, i) => i).join(),
      "every guest",
    );
  });
});

Deno.test("the players screen's cursor stays on its player, or on none", async () => {
  await playersScreen(["Ann", "Bob"], () => {
    press(keyCodes.K_DOWNARROW);
    slotSays(1, "");
    assertEqual(cursorLabel(), "#3 Bob", "one above left");
    slotSays(1, "Cat");
    slotSays(2, "Robert");
    assertEqual(cursorLabel(), "#3 Robert", "one joined, and Bob renamed");

    // gone and replaced by a namesake between two reads
    slotSays(2, "");
    slotSays(2, "Robert");
    assertEqual(cursorLabel(), null, "another player: no cursor");
    press(keyCodes.K_ENTER);
    press(121); // 'y'
    assertEqual(queued(), "", "so nobody to remove");

    press(keyCodes.K_DOWNARROW);
    cl.scores = cl.scores.map((s) => Object.assign(new Scoreboard(), s));
    assertEqual(cursorLabel(), null, "a level change: choose again");
  });
});

Deno.test("a slot that changes hands before the yes is not kicked", async () => {
  await playersScreen(["Ann"], () => {
    press(keyCodes.K_ENTER);
    slotSays(1, "");
    slotSays(1, "Ann");
    press(121); // 'y'
    assertEqual(queued(), "", "the new Ann stays");
    assertEqual(rowLabels().at(-1), "That player has left", "and it says so");
  });
});

Deno.test("only the host of a room has the players screen", async () => {
  const { state } = cls;
  try {
    hostReply = () => Promise.resolve({ id: "ABCD2345", public: true });
    await beginGame({
      link: LINK,
      then: () => {
        menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
        cls.state = 2; // ca_connected
        setLocalServerLink( // a guest
          { ...localServer(), active: false, maxClients: 1 },
          LINK,
        );
        cmd.cmdExecuteString("menu_multiplayer");
        assertEqual(menuRows().length, 4, "invite, no more");
      },
    });
  } finally {
    cls.state = state;
  }
});
