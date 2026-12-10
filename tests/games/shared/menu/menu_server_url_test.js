import { scr_state } from "../../../../src/core/draw/scr_state.ts";
import { assertEqual } from "../../../support/assert.js";
import { keyState } from "../../../../src/core/keys/key_state.ts"; // The web multiplayer menus and the page's ?server= link: the lobby address
// is checked before it reaches the command buffer, it is kept in the page
// URL, and Start Game sends one room request at a time.

const cmd = await import("../../../../src/core/console/cmd.ts");
const common = await import("../../../../src/core/common/common.ts");
const keys = await import("../../../../src/core/keys/keys.ts");
const input_port = await import("../../../../src/platform/ports/input_port.ts");
import { menu_state } from "../../../../src/games/shared/menu/menu_state.ts";
const menu = await import("../../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const menu_state_ns = await import(
  "../../../../src/games/shared/menu/menu_state.ts"
);
import { TC_BindClient } from "../../../support/client_bind.js";
const sys = await import("../../../../src/platform/sys.ts");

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
    sys.Sys_ParseLobbyURL("wts://lobby.example:4433"),
    "https://lobby.example:4433",
    "wts",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("https://lobby.example:4433/"),
    "https://lobby.example:4433",
    "https, trailing slash",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("wt://Lobby.Example"),
    "https://lobby.example",
    "wt, no port",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("lobby.example:4433"),
    "https://lobby.example:4433",
    "bare host",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("https://[::1]:4433"),
    "https://[::1]:4433",
    "IPv6",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("https://127.0.0.1:4433"),
    "https://127.0.0.1:4433",
    "IPv4",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("wts://my_lobby.example"),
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
    assertEqual(sys.Sys_ParseLobbyURL(raw), null, JSON.stringify(raw));
  }
});

Deno.test("Sys_ParseLobbyURL accepts a WebSocket lobby with a plain path, and nothing unsafe", () => {
  assertEqual(
    sys.Sys_ParseLobbyURL("wss://quake.example/mp"),
    "wss://quake.example/mp",
    "tunnel prefix",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("wss://quake.example/mp/"),
    "wss://quake.example/mp",
    "trailing slash",
  );
  assertEqual(
    sys.Sys_ParseLobbyURL("WS://127.0.0.1:4433"),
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
    assertEqual(sys.Sys_ParseLobbyURL(raw), null, JSON.stringify(raw));
  }
});

Deno.test("Sys_LobbyURL falls back to localhost only when ?server= is absent", async () => {
  await withGlobals({ location: fakeLocation("?room=AB12") }, () => {
    assertEqual(sys.Sys_LobbyURL(), sys.SYS_DEFAULT_LOBBY, "no server");
  });
  await withGlobals({
    location: fakeLocation("?room=x&server=%22;bind%20w%20quit;%22"),
  }, () => {
    assertEqual(sys.Sys_LobbyURL(), null, "crafted server");
  });
  await withGlobals({
    location: fakeLocation("?server=wts%3A%2F%2Flobby.example%3A4433"),
  }, () => {
    assertEqual(
      sys.Sys_LobbyURL(),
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
  const connectUrl = sys.Sys_ConnectURL(lobby, room, null);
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
    sys.Sys_ConnectURL(lobby, "AB12CD", null),
    "wts://lobby.example:4433?room=AB12CD",
    "lobby join",
  );
  assertEqual(
    sys.Sys_ConnectURL(lobby, null, 4434),
    "wts://lobby.example:4434",
    "room server port",
  );
  assertEqual(sys.Sys_ConnectURL(lobby, null, 0), null, "port 0");
  assertEqual(sys.Sys_ConnectURL(lobby, null, NaN), null, "port NaN");
  assertEqual(
    sys.Sys_ConnectURL('https://a";bind w quit;"', "AB12CD", null),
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
      sys.Sys_PageURL("AB12"),
      "https://example.test/play/?room=AB12&game=rogue&server=wts%3A%2F%2Flobby.example%3A4433",
      "room, game and server",
    );
    assertEqual(
      sys.Sys_PageURL(null),
      "https://example.test/play/?game=rogue&server=wts%3A%2F%2Flobby.example%3A4433",
      "cleared room keeps server",
    );
  });
  await withGlobals({
    location: fakeLocation("?server=%22;bind%20w%20quit;%22&room=OLD1"),
  }, () => {
    assertEqual(
      sys.Sys_PageURL("AB12"),
      "https://example.test/play/?room=AB12",
      "invalid server dropped",
    );
  });
  await withGlobals({ location: fakeLocation("?room=OLD1") }, () => {
    assertEqual(
      sys.Sys_PageURL(null),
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
      sys.Sys_PageURL("AB12"),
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
    menu.M_Init();
    // The lobby helpers net_main.ts injects, as they behave over WebTransport
    TC_BindClient({
      NET_CreateRoom: fakeCreateRoom,
      NET_MultiplayerAvailable: () => true,
      NET_LobbyServer: () => sys.Sys_LobbyURL(),
      NET_RoomURL: (lobby, room) =>
        room.port != null ?
          sys.Sys_ConnectURL(lobby, null, Number(room.port)) :
          sys.Sys_ConnectURL(lobby, room.id, null),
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
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      menu_dispatch.M_Keydown(input_port.K_ENTER);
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
      assertEqual(menu_state.m_state, menu_state_ns.m_none, "menu closed");
      assertEqual(keyState.keyDest, input_port.key_game, "in game");
      assertEqual(
        pageUrls[0],
        "https://example.test/play/?room=AB12CD&server=wts%3A%2F%2Flobby.example%3A4433",
        "share link keeps server",
      );
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

Deno.test("Start Game drops a room reply that arrives after Escape", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      menu_dispatch.M_Keydown(input_port.K_ESCAPE);
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_multiplayer,
        "back on the multiplayer menu",
      );

      createCalls[0].d.resolve({ id: "AB12CD", port: 4434 });
      await settle();
      cmd.cbufExecute();

      assertEqual(executed.connect.length, 0, "no connect");
      assertEqual(pageUrls.length, 0, "page URL untouched");
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_multiplayer,
        "still on the multiplayer menu",
      );
      assertEqual(keyState.keyDest, input_port.key_menu, "still in the menu");

      // Back on Start Game, Enter sends a new request.
      cmd.cmdExecuteString("menu_gameoptions");
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      assertEqual(createCalls.length, 2, "new request after returning");
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

Deno.test("a failed Start Game stays on the menu and lets Enter try again", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      createCalls[0].d.reject(new Error("Room creation timed out"));
      await settle();
      cmd.cbufExecute();

      assertEqual(executed.connect.length, 0, "no connect");
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_gameoptions,
        "still on Start Game",
      );
      assertEqual(keyState.keyDest, input_port.key_menu, "still in the menu");

      menu_dispatch.M_Keydown(input_port.K_ENTER);
      assertEqual(createCalls.length, 2, "Enter works again");
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

Deno.test("Start Game sends the Game Options rows in the room request", async () => {
  const cvar = await import("../../../../src/core/console/cvar.ts");
  const server = await import("../../../../src/core/server/server.ts");
  const names = ["coop", "teamplay", "skill", "fraglimit", "timelimit"];
  // The client registers these in Host_InitLocal, which this test doesn't run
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
      menu_dispatch.M_Keydown(input_port.K_ENTER);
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
      keyState.keyDest = input_port.key_game;
    }
  });
});

Deno.test("Start Game refuses an invalid ?server= without sending a request", async () => {
  const globals = startGameGlobals();
  globals.location = fakeLocation("?server=%22;bind%20w%20quit;%22");
  await withGlobals(globals, async () => {
    try {
      initMenu();
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      await settle();
      cmd.cbufExecute();

      assertEqual(createCalls.length, 0, "no request");
      assertEqual(
        executed.connect.length + executed.bind.length,
        0,
        "no commands",
      );
      assertEqual(
        menu_state.m_state,
        menu_state_ns.m_gameoptions,
        "still on Start Game",
      );
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

Deno.test("a refused Start Game takes the loading plaque down", async () => {
  await withGlobals(startGameGlobals(), async () => {
    try {
      initMenu();
      menu_dispatch.M_Keydown(input_port.K_ENTER);
      // SCR_BeginLoadingPlaque sets this only in a running game
      scr_state.scr_disabled_for_loading = true;
      createCalls[0].d.reject(new Error("This lobby can't start rooms."));
      await settle();
      assertEqual(scr_state.scr_disabled_for_loading, false, "plaque down");
    } finally {
      scr_state.scr_disabled_for_loading = false;
      keyState.keyDest = input_port.key_game;
    }
  });
});
