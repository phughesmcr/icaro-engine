// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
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
  setLocalServerLink,
} from "../../../src/host/local_server.ts";
import * as cvar from "../../../src/console/cvar.ts";
import * as rules from "../../../src/sim/rules_cvars.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
const sys = await import("../../../src/platform/sys.ts");

// Replace a global for the length of fn, then put it back.
async function withGlobals(globals, fn) {
  const saved = {};
  for (const name of Object.keys(globals)) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      value: globals[name],
      configurable: true,
      writable: true,
    });
  }

  try {
    await fn();
  } finally {
    for (const name of Object.keys(globals)) {
      if (saved[name] !== undefined) {
        Object.defineProperty(globalThis, name, saved[name]);
      } else delete globalThis[name];
    }
  }
}

function fakeLocation(search) {
  return { origin: "https://example.test", pathname: "/play/", search: search };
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

Deno.test("Sys_PageURL keeps game=, a valid server=, adds room= and drops the rest", async () => {
  await withGlobals({
    location: fakeLocation(
      "?server=wss%3A%2F%2Flobby.example%2Fmp&game=rogue&room=OLD1&foo=1",
    ),
  }, () => {
    assertEqual(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12&game=rogue&server=wss%3A%2F%2Flobby.example%2Fmp",
      "room, game and server",
    );
    assertEqual(
      sys.sysPageURL(null),
      "https://example.test/play/?game=rogue&server=wss%3A%2F%2Flobby.example%2Fmp",
      "cleared room keeps server",
    );
  });
  await withGlobals({
    location: fakeLocation("?server=%22;bind%20w%20quit;%22&room=OLD1"),
  }, () => {
    assertEqual(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12",
      "invalid server dropped",
    );
  });
  await withGlobals({ location: fakeLocation("?room=OLD1") }, () => {
    assertEqual(
      sys.sysPageURL(null),
      "https://example.test/play/",
      "nothing kept",
    );
  });
});

// Start Game

const OPTIONS = {
  coop: 1,
  teamplay: 2,
  skill: 3,
  fraglimit: 40,
  timelimit: 15,
};
const hosted = [];
const pageUrls = [];
let canHost = true;
let hostReply = () => Promise.resolve({ id: "ABCD2345", public: true });

function initMenu() {
  common.comInit(); // registered cvar, read by the episode list
  keys.keyInit();
  menu.mInit();
  TC_BindClient({
    netMultiplayerAvailable: () => true,
    netLobbyServer: () =>
      sys.sysParseLobbyURL(
        new URLSearchParams(globalThis.location.search).get("server"),
      ),
    netCanHostInBrowser: () => canHost,
    netHostRoom: (config) => {
      hosted.push(config);
      return hostReply();
    },
  });
}

/** Opens Start Game, sets the options and presses begin game */
async function beginGame({ search = "?server=wss://lobby.example/mp", link }) {
  initCommands();
  // The client registers these in hostInitLocal, which this test doesn't run
  for (const [name, value] of Object.entries(OPTIONS)) {
    if (cvar.cvarFindVar(name) === null) {
      cvar.cvarRegisterVariable(rules[name]);
    }
    cvar.cvarSet(name, String(value));
  }
  initMenu();
  hosted.length = 0;
  pageUrls.length = 0;
  const commands = [];
  await withGlobals({
    location: fakeLocation(search),
    history: { replaceState: (_state, _title, url) => pageUrls.push(url) },
  }, async () => {
    try {
      setLocalServerLink(localServer(), link);
      cmd.cmdExecuteString("menu_gameoptions");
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
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      setLocalServerLink(null, null);
      cmd.cbufInit();
      keyState.keyDest = keyCodes.key_game;
    }
  });
  return commands;
}

Deno.test("Start Game starts a listen server and registers the room with the lobby", async () => {
  hostReply = () => Promise.resolve({ id: "ABCD2345", public: true });
  const commands = await beginGame({ link: {} });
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
  assertEqual(menuState.mState, menu_state_ns.m_none, "menu closed");
  assertEqual(
    pageUrls.join(),
    "https://example.test/play/?room=ABCD2345&server=wss%3A%2F%2Flobby.example%2Fmp",
    "the address to share",
  );
});

Deno.test("Start Game that can't host stays on the menu and says why", async () => {
  const reasons = [];
  for (
    const game of [
      { link: {}, search: "?server=%22;bind%20w%20quit;%22" },
      { link: null },
      { link: {}, host: false },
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
