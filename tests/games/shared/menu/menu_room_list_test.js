import { assertEqual } from "../../../support/assert.js";
import { keyState } from "../../../../src/core/keys/key_state.ts"; // MENU-4 (docs/archive/port-review.md section 14): the Join Game room list keeps
// only the latest reply, survives bad entries, and the Setup menu sends
// `name` only when it changed (menu.c M_Setup_Key).

const cmd = await import("../../../../src/core/console/cmd.ts");
const common = await import("../../../../src/core/common/common.ts");
const keys = await import("../../../../src/core/keys/keys.ts");
const input_port = await import("../../../../src/platform/ports/input_port.ts");
import { menu_state } from "../../../../src/games/shared/menu/menu_state.ts";
const menu = await import("../../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const menu_join = await import(
  "../../../../src/games/shared/menu/menu_join.ts"
);
const menu_state_ns = await import(
  "../../../../src/games/shared/menu/menu_state.ts"
);
const { cl_name } = await import("../../../../src/core/client/cl_main.ts");
import { TC_BindClient, TC_StateTest } from "../../../support/client_bind.js";
const sys = await import("../../../../src/platform/sys.ts");
const draw = await import("../../../../src/core/draw/gl_draw.ts");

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

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Wait for the menu's await to resume.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Commands the menu sends, recorded instead of run.
const executed = { connect: [], name: [], color: [] };

// Text the menu draws this frame: M_Print adds 128 to each character.
let drawn = "";

const queryCalls = [];

function fakeQueryRooms(serverUrl) {
  const d = deferred();
  queryCalls.push({ serverUrl, d });
  return d.promise;
}

cmd.cbufInit();
cmd.cmdInit();
for (const name of Object.keys(executed)) {
  cmd.cmdAddCommand(name, () => {
    const args = [];
    for (let i = 1; i < cmd.cmdArgc(); i++) args.push(cmd.cmdArgv(i));
    executed[name].push(args);
  });
}

common.comInit();
keys.keyInit();
menu.M_Init();
// The lobby helpers net_main.ts injects, as they behave over WebTransport
TC_BindClient({
  NET_QueryRooms: fakeQueryRooms,
  NET_MultiplayerAvailable: () => true,
  NET_LobbyServer: () => sys.Sys_LobbyURL(),
  NET_LobbyJoinURL: (lobby, roomId) => sys.Sys_ConnectURL(lobby, roomId, null),
  Draw_CachePic: () => ({ width: 0, height: 0 }),
  Draw_Character: (_x, _y, num) => {
    drawn += String.fromCharCode(num & 127);
  },
});
const FILE_STATE = { host_timing: { realtime: 0, host_time: 0 } };

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name, fn) => TC_StateTest(name, FILE_STATE, fn);

function reset() {
  cmd.cbufInit();
  for (const name of Object.keys(executed)) executed[name].length = 0;
  queryCalls.length = 0;
  drawn = "";
}

function drawMenu() {
  drawn = "";
  menu_dispatch.M_Draw();
  return drawn;
}

function rooms(...ids) {
  return ids.map((id) => ({
    id: id,
    name: id,
    map: "e1m1",
    playerCount: 0,
    maxPlayers: 4,
  }));
}

const joinGlobals = () => ({
  location: {
    origin: "https://example.test",
    pathname: "/play/",
    search: "?server=wts%3A%2F%2Flobby.example%3A4433",
  },
  history: { replaceState: () => {} },
  WebTransport: class {},
  window: { devicePixelRatio: 1 }, // read by Draw_SetCanvasScale in M_Draw
});

// Press Enter on the room list and return the room id that reached `connect`.
function joinSelected() {
  menu_dispatch.M_Keydown(input_port.K_ENTER);
  cmd.cbufExecute();
  if (executed.connect.length === 0) return null;
  const url = executed.connect[executed.connect.length - 1][0];
  return new URL(url).searchParams.get("room");
}

// Room list: stale replies

stateTest(
  "an older room list reply that finishes last is dropped",
  async () => {
    await withGlobals(joinGlobals(), async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        menu_dispatch.M_Keydown(32); // Space: refresh while the first fetch runs
        assertEqual(queryCalls.length, 2, "two fetches");

        // The newer reply arrives first.
        queryCalls[1].d.resolve(rooms("NEW1"));
        await settle();
        assertEqual(
          drawMenu().includes("Searching"),
          false,
          "newest reply shown",
        );

        // The older one arrives later and must not replace it.
        queryCalls[0].d.resolve(rooms("OLD1", "OLD2"));
        await settle();
        assertEqual(joinSelected(), "NEW1", "joined the newest list");
      } finally {
        keyState.keyDest = input_port.key_game;
      }
    });
  },
);

stateTest(
  "Searching stays up until the latest reply, and an older error is dropped",
  async () => {
    await withGlobals(joinGlobals(), async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        menu_dispatch.M_Keydown(32);

        queryCalls[0].d.reject(new Error("old failure"));
        await settle();
        const text = drawMenu();
        assertEqual(
          text.includes("Searching"),
          true,
          "still searching after the older reply",
        );
        assertEqual(
          text.includes("old failure"),
          false,
          "older error not shown",
        );

        queryCalls[1].d.resolve(rooms("ROOM1"));
        await settle();
        assertEqual(
          drawMenu().includes("Searching"),
          false,
          "searching ends with the latest reply",
        );
        assertEqual(joinSelected(), "ROOM1", "latest list live");
      } finally {
        keyState.keyDest = input_port.key_game;
      }
    });
  },
);

// Room list: cursor and bad entries

// Tap row i of the room list (rows start at menu y 52, 12 apart).
function tapRoom(i) {
  const w = draw.Draw_GetVirtualWidth();
  const h = draw.Draw_GetVirtualHeight();
  const x = 160 + (w - 320) / 2;
  const y = 58 + i * 12 + (h - 200) / 2;
  menu_dispatch.M_TouchInput(x, y, w, h, true);
  cmd.cbufExecute();
}

stateTest(
  "a tap selects a room first, but joins at once in a list that scrolls",
  async () => {
    await withGlobals(joinGlobals(), async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("A", "B"));
        await settle();
        tapRoom(1);
        assertEqual(executed.connect.length, 0, "first tap only selects");
        tapRoom(1);
        assertEqual(executed.connect.length, 1, "second tap joins");

        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms(..."ABCDEFGHI"));
        await settle();
        tapRoom(1);
        assertEqual(executed.connect.length, 1, "nine rooms: one tap joins");
      } finally {
        keyState.keyDest = input_port.key_game;
      }
    });
  },
);

stateTest(
  "a refresh that returns a shorter list clamps the cursor",
  async () => {
    await withGlobals(joinGlobals(), async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("A1", "A2", "A3"));
        await settle();
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
        menu_dispatch.M_Keydown(input_port.K_DOWNARROW); // cursor on A3

        menu_dispatch.M_Keydown(32);
        queryCalls[1].d.resolve(rooms("B1"));
        await settle();
        drawMenu();
        assertEqual(joinSelected(), "B1", "Enter joins the one room left");
      } finally {
        keyState.keyDest = input_port.key_game;
      }
    });
  },
);

stateTest("null and malformed room entries are skipped", async () => {
  await withGlobals(joinGlobals(), async () => {
    try {
      reset();
      cmd.cmdExecuteString("menu_lanconfig");
      queryCalls[0].d.resolve([
        null,
        "ROOM",
        { id: "NOMAP", playerCount: 0, maxPlayers: 4 },
        { id: 7, map: "e1m1", playerCount: 0, maxPlayers: 4 },
        { id: "NAN", map: "e1m1", playerCount: "x", maxPlayers: 4 },
        { id: "GOOD", map: "e1m2", playerCount: 1, maxPlayers: 4 },
      ]);
      await settle();

      const text = drawMenu();
      assertEqual(text.includes("e1m2 (1/4)"), true, "valid room drawn");
      assertEqual(text.includes("NOMAP"), false, "room with no map skipped");
      assertEqual(joinSelected(), "GOOD", "cursor on the valid room");
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

stateTest("a reply that is not an array is an empty list", async () => {
  await withGlobals(joinGlobals(), async () => {
    try {
      reset();
      cmd.cmdExecuteString("menu_lanconfig");
      queryCalls[0].d.resolve(null);
      await settle();
      assertEqual(drawMenu().includes("No games found"), true, "no games");
      assertEqual(joinSelected(), null, "nothing to join");
    } finally {
      keyState.keyDest = input_port.key_game;
    }
  });
});

// Return state

stateTest(
  "Join sets the error return, and M_ClearReturnOnError clears it as a connect does",
  async () => {
    await withGlobals(joinGlobals(), async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("R1"));
        await settle();
        assertEqual(joinSelected(), "R1", "joined");
        assertEqual(menu_join.mShouldReturnOnError(), true, "set on Join");

        menu_join.M_ClearReturnOnError();
        assertEqual(
          menu_join.mShouldReturnOnError(),
          false,
          "cleared once connected",
        );

        // A later failed console connect falls back to Multiplayer, not the room list.
        menu_join.mConnectionError("Connection refused");
        assertEqual(
          menu_state.m_state,
          menu_state_ns.m_multiplayer,
          "multiplayer menu",
        );
      } finally {
        keyState.keyDest = input_port.key_game;
      }
    });
  },
);

// Setup: Accept sends name only when it changed (menu.c:797-798)

stateTest("Setup Accept sends name only when it changed", () => {
  const saved = cl_name.string;
  try {
    reset();
    cl_name.string = "ranger";
    cmd.cmdExecuteString("menu_setup"); // cursor starts on Accept
    menu_dispatch.M_Keydown(input_port.K_ENTER);
    cmd.cbufExecute();
    assertEqual(executed.name.length, 0, "unchanged name not sent");
    assertEqual(executed.color.length, 0, "unchanged colours not sent");
    assertEqual(
      menu_state.m_state,
      menu_state_ns.m_multiplayer,
      "back to multiplayer",
    );

    cmd.cmdExecuteString("menu_setup");
    menu_dispatch.M_Keydown(input_port.K_UPARROW);
    menu_dispatch.M_Keydown(input_port.K_UPARROW);
    menu_dispatch.M_Keydown(input_port.K_UPARROW); // name field
    menu_dispatch.M_Keydown("s".charCodeAt(0));
    menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
    menu_dispatch.M_Keydown(input_port.K_DOWNARROW);
    menu_dispatch.M_Keydown(input_port.K_DOWNARROW); // Accept
    menu_dispatch.M_Keydown(input_port.K_ENTER);
    cmd.cbufExecute();
    assertEqual(executed.name.length, 1, "changed name sent");
    assertEqual(executed.name[0][0], "rangers", "new name");
  } finally {
    cl_name.string = saved;
    keyState.keyDest = input_port.key_game;
  }
});
