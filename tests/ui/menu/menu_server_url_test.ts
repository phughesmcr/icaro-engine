// @ts-nocheck: converted from JavaScript, not typed yet

import { scrState } from "../../../src/ui/screen_state.ts";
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
const executed = { connect: [], bind: [] };
let commandsReady = false;

function initCommands() {
  cmd.cbufInit();
  if (commandsReady === true) return;
  cmd.cmdInit();
  cmd.cmdAddCommand("connect", () => {
    const args = [];
    for (let i = 1; i < cmd.cmdArgc(); i++) args.push(cmd.cmdArgv(i));
    executed.connect.push(args);
  });
  cmd.cmdAddCommand("bind", () => executed.bind.push(cmd.cmdArgs()));
  commandsReady = true;
}

function resetExecuted() {
  executed.connect.length = 0;
  executed.bind.length = 0;
}

// MENU-2: the lobby address can't inject commands

Deno.test("Sys_ParseLobbyURL accepts wts://, https:// and wt:// hosts with an optional port", () => {
  assertEqual(
    sys.sysParseLobbyURL("wts://lobby.example:4433"),
    "https://lobby.example:4433",
    "wts",
  );
  assertEqual(
    sys.sysParseLobbyURL("https://lobby.example:4433/"),
    "https://lobby.example:4433",
    "https, trailing slash",
  );
  assertEqual(
    sys.sysParseLobbyURL("wt://Lobby.Example"),
    "https://lobby.example",
    "wt, no port",
  );
  assertEqual(
    sys.sysParseLobbyURL("lobby.example:4433"),
    "https://lobby.example:4433",
    "bare host",
  );
  assertEqual(
    sys.sysParseLobbyURL("https://[::1]:4433"),
    "https://[::1]:4433",
    "IPv6",
  );
  assertEqual(
    sys.sysParseLobbyURL("https://127.0.0.1:4433"),
    "https://127.0.0.1:4433",
    "IPv4",
  );
  assertEqual(
    sys.sysParseLobbyURL("wts://my_lobby.example"),
    "https://my_lobby.example",
    "underscore",
  );
});

Deno.test("Sys_ParseLobbyURL refuses anything that is not a plain lobby host", () => {
  const bad = [
    '"',
    '";bind w quit;"',
    'https://a";bind w quit;"',
    "https://a%22;bind",
    "wts://lobby.example:4433\nbind w quit",
    "wts://lobby.example\rquit",
    "wts://lobby.example;quit",
    "wts://lobby .example",
    "http://lobby.example",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://lobby.example",
    "https://user:pw@lobby.example",
    "https://lobby.example/path",
    "https://lobby.example?room=x",
    "https://lobby.example#x",
    "https://lobby.example:99999",
    "https://",
    "",
  ];
  for (const raw of bad) {
    assertEqual(sys.sysParseLobbyURL(raw), null, JSON.stringify(raw));
  }
});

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
  assertEqual(
    sys.sysParseLobbyURL("WS://127.0.0.1:4433"),
    "ws://127.0.0.1:4433",
    "ws, no path",
  );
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
  ];
  for (const raw of bad) {
    assertEqual(sys.sysParseLobbyURL(raw), null, JSON.stringify(raw));
  }
});

Deno.test("Sys_LobbyURL falls back to localhost only when ?server= is absent", async () => {
  await withGlobals({ location: fakeLocation("?room=AB12") }, () => {
    assertEqual(sys.sysLobbyURL(), sys.SYS_DEFAULT_LOBBY, "no server");
  });
  await withGlobals({
    location: fakeLocation("?room=x&server=%22;bind%20w%20quit;%22"),
  }, () => {
    assertEqual(sys.sysLobbyURL(), null, "crafted server");
  });
  await withGlobals({
    location: fakeLocation("?server=wts%3A%2F%2Flobby.example%3A4433"),
  }, () => {
    assertEqual(
      sys.sysLobbyURL(),
      "https://lobby.example:4433",
      "encoded wts server",
    );
  });
});

Deno.test("Sys_ConnectURL output stays one connect argument through the command buffer", () => {
  initCommands();
  resetExecuted();

  const lobby = "https://lobby.example:4433";
  const room = 'x";bind w quit;"\nbind a quit';
  const connectUrl = sys.sysConnectURL(lobby, room, null);
  cmd.cbufAddText('connect "' + connectUrl + '"\n');
  cmd.cbufExecute();

  assertEqual(executed.bind.length, 0, "no bind ran");
  assertEqual(executed.connect.length, 1, "one connect");
  assertEqual(executed.connect[0].length, 1, "connect has one argument");
  const parsed = new URL(executed.connect[0][0].replace(/^wts:/, "https:"));
  assertEqual(parsed.host, "lobby.example:4433", "host");
  assertEqual(
    parsed.searchParams.get("room"),
    room,
    "room id survives encoding",
  );

  assertEqual(
    sys.sysConnectURL(lobby, "AB12CD", null),
    "wts://lobby.example:4433?room=AB12CD",
    "lobby join",
  );
  assertEqual(
    sys.sysConnectURL(lobby, null, 4434),
    "wts://lobby.example:4434",
    "room server port",
  );
  assertEqual(sys.sysConnectURL(lobby, null, 0), null, "port 0");
  assertEqual(sys.sysConnectURL(lobby, null, NaN), null, "port NaN");
  assertEqual(
    sys.sysConnectURL('https://a";bind w quit;"', "AB12CD", null),
    null,
    "crafted lobby",
  );
});

Deno.test("Sys_PageURL keeps game=, a valid server= and transport=, adds room= and drops the rest", async () => {
  await withGlobals({
    location: fakeLocation(
      "?server=wts%3A%2F%2Flobby.example%3A4433&game=rogue&room=OLD1&foo=1",
    ),
  }, () => {
    assertEqual(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12&game=rogue&server=wts%3A%2F%2Flobby.example%3A4433",
      "room, game and server",
    );
    assertEqual(
      sys.sysPageURL(null),
      "https://example.test/play/?game=rogue&server=wts%3A%2F%2Flobby.example%3A4433",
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
  // the transport choice travels with a share link too
  await withGlobals({
    location: fakeLocation(
      "?room=OLD1&server=wss%3A%2F%2Fexample.test%2Fmp&transport=ws&foo=1",
    ),
  }, () => {
    assertEqual(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12&server=wss%3A%2F%2Fexample.test%2Fmp&transport=ws",
      "server and transport",
    );
  });
});

// MENU-3: Start Game sends one room request at a time

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Wait for the menu's .then/.catch handlers to run.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const createCalls = [];
const pageUrls = [];

function fakeCreateRoom(serverUrl, config) {
  const d = deferred();
  createCalls.push({ serverUrl, config, d });
  return d.promise;
}

let menuReady = false;

function initMenu() {
  initCommands();
  if (menuReady === false) {
    common.comInit(); // registered cvar, read by the episode list
    keys.keyInit();
    menu.mInit();
    // The lobby helpers net/rooms.ts injects, as they behave over WebTransport
    TC_BindClient({
      netCreateRoom: fakeCreateRoom,
      netMultiplayerAvailable: () => true,
      netLobbyServer: () => sys.sysLobbyURL(),
      netRoomURL: (lobby, room) =>
        room.port != null ?
          sys.sysConnectURL(lobby, null, Number(room.port)) :
          sys.sysConnectURL(lobby, room.id, null),
    });
    menuReady = true;
  }

  createCalls.length = 0;
  pageUrls.length = 0;
  resetExecuted();
  cmd.cmdExecuteString("menu_gameoptions");
}

const startGameGlobals = () => ({
  location: fakeLocation("?server=wts%3A%2F%2Flobby.example%3A4433"),
  history: { replaceState: (_state, _title, url) => pageUrls.push(url) },
  WebTransport: class {},
});

Deno.test("Start Game ignores a second Enter while the room request is in flight", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(createCalls.length, 1, "one create request");
      assertEqual(
        createCalls[0].serverUrl,
        "https://lobby.example:4433",
        "lobby from ?server=",
      );

      createCalls[0].d.resolve({ id: "AB12CD", port: 4434 });
      await settle();
      cmd.cbufExecute();

      assertEqual(executed.connect.length, 1, "one connect");
      assertEqual(
        executed.connect[0][0],
        "wts://lobby.example:4434",
        "connect to the room server",
      );
      assertEqual(menuState.mState, menu_state_ns.m_none, "menu closed");
      assertEqual(keyState.keyDest, keyCodes.key_game, "in game");
      assertEqual(
        pageUrls[0],
        "https://example.test/play/?room=AB12CD&server=wts%3A%2F%2Flobby.example%3A4433",
        "share link keeps server",
      );
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

Deno.test("Start Game drops a room reply that arrives after Escape", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
      assertEqual(
        menuState.mState,
        menu_state_ns.m_multiplayer,
        "back on the multiplayer menu",
      );

      createCalls[0].d.resolve({ id: "AB12CD", port: 4434 });
      await settle();
      cmd.cbufExecute();

      assertEqual(executed.connect.length, 0, "no connect");
      assertEqual(pageUrls.length, 0, "page URL untouched");
      assertEqual(
        menuState.mState,
        menu_state_ns.m_multiplayer,
        "still on the multiplayer menu",
      );
      assertEqual(keyState.keyDest, keyCodes.key_menu, "still in the menu");

      // Back on Start Game, Enter sends a new request.
      cmd.cmdExecuteString("menu_gameoptions");
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(createCalls.length, 2, "new request after returning");
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

Deno.test("a failed Start Game stays on the menu and lets Enter try again", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      createCalls[0].d.reject(new Error("Room creation timed out"));
      await settle();
      cmd.cbufExecute();

      assertEqual(executed.connect.length, 0, "no connect");
      assertEqual(
        menuState.mState,
        menu_state_ns.m_gameoptions,
        "still on Start Game",
      );
      assertEqual(keyState.keyDest, keyCodes.key_menu, "still in the menu");

      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(createCalls.length, 2, "Enter works again");
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

Deno.test("Start Game sends the Game Options rows in the room request", async () => {
  const cvar = await import("../../../src/console/cvar.ts");
  const server = await import("../../../src/sim/rules_cvars.ts");
  const names = ["coop", "teamplay", "skill", "fraglimit", "timelimit"];
  // The client registers these in hostInitLocal, which this test doesn't run
  for (const n of names) {
    if (cvar.cvarFindVar(n) === null) cvar.cvarRegisterVariable(server[n]);
  }
  const saved = names.map((n) => [n, cvar.cvarVariableString(n)]);

  await withGlobals(startGameGlobals(), () => {
    try {
      initMenu();
      cvar.cvarSet("coop", "1");
      cvar.cvarSet("teamplay", "2");
      cvar.cvarSet("skill", "3");
      cvar.cvarSet("fraglimit", "40");
      cvar.cvarSet("timelimit", "15");
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      assertEqual(createCalls.length, 1, "one create request");
      assertEqual(
        JSON.stringify(createCalls[0].config.options),
        JSON.stringify({
          coop: 1,
          teamplay: 2,
          skill: 3,
          fraglimit: 40,
          timelimit: 15,
        }),
        "options",
      );
    } finally {
      for (const [n, v] of saved) cvar.cvarSet(n, v);
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

Deno.test("Start Game refuses an invalid ?server= without sending a request", async () => {
  const globals = startGameGlobals();
  globals.location = fakeLocation("?server=%22;bind%20w%20quit;%22");
  await withGlobals(globals, async () => {
    try {
      initMenu();
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      await settle();
      cmd.cbufExecute();

      assertEqual(createCalls.length, 0, "no request");
      assertEqual(
        executed.connect.length + executed.bind.length,
        0,
        "no commands",
      );
      assertEqual(
        menuState.mState,
        menu_state_ns.m_gameoptions,
        "still on Start Game",
      );
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

Deno.test("a refused Start Game takes the loading plaque down", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      // scrBeginLoadingPlaque sets this only in a running game
      scrState.scrDisabledForLoading = true;
      createCalls[0].d.reject(new Error("This lobby can't start rooms."));
      await settle();
      assertEqual(scrState.scrDisabledForLoading, false, "plaque down");
    } finally {
      scrState.scrDisabledForLoading = false;
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

// last: it leaves the menu on "This browser"
Deno.test("hosting in this browser needs the page's local server", async () => {
  await withGlobals(startGameGlobals(), async () => {
    let registered = 0;
    try {
      initMenu();
      TC_BindClient({
        netCreateRoom: fakeCreateRoom,
        netMultiplayerAvailable: () => true,
        netLobbyServer: () => sys.sysLobbyURL(),
        netCanHostInBrowser: () => true,
        netHostRoom: () => {
          registered++;
          return new Promise(() => {});
        },
      });
      // a lobby that only lists browser rooms moves the menu to them
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      createCalls[0].d.reject(new Error("This lobby can't start rooms."));
      await settle();

      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      await settle();
      assertEqual(
        menu_state_ns.menuState.mReturnReason,
        "No local server to host with",
      );
      assertEqual(registered, 0, "no room without a server");
    } finally {
      keyState.keyDest = keyCodes.key_game;
      menuReady = false; // the next initMenu binds its own services
    }
  });
});
