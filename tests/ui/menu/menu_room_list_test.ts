import type { ClientServices } from "../../../src/game-api/game_module.ts";
import type { OfficialServer } from "../../../src/net/official_servers.ts";
import type { LobbyRooms } from "../../../src/net/transports.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { keyState } from "../../../src/console/keys/key_state.ts"; // MENU-4: the Join Game room list keeps
// only the latest reply, survives bad entries, and the Setup menu sends
// `name` only when it changed (menu.c M_Setup_Key).

const cmd = await import("../../../src/console/cmd.ts");
const common = await import("../../../src/host/content_check.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { menuState } from "../../../src/ui/menu/menu_state.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_join = await import(
  "../../../src/ui/menu/join.ts"
);
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
const { cl_name } = await import("../../../src/client/connection.ts");
import { cls } from "../../../src/client/session.ts";
import {
  inputDriverInstall,
  inputDriverRecord,
} from "../../../src/platform/ports/input_port.ts";
const { hostTiming } = await import("../../../src/sim/frame_clock.ts");
import { mMenuCanvasScale } from "../../../src/ui/menu/draw.ts";
import { menuRows, pagedRows } from "../../support/menu_pages.ts";
import { stubGlobal } from "../../support/stub_global.ts";
import { TC_BindClient, TC_StateTest } from "../../support/client_bind.ts";
const { drawGetVirtualHeight, drawGetVirtualWidth, drawSetExternals } =
  await import(
    "../../../src/ui/canvas.ts"
  );

// Wait for the menu's await to resume.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Commands the menu sends, recorded instead of run.
const executed: Record<"connect" | "name" | "color", string[][]> = {
  connect: [],
  name: [],
  color: [],
};

// Text the menu draws this frame: mPrint adds 128 to each character.
let drawn = "";

const queryCalls: {
  serverUrl: string;
  d: PromiseWithResolvers<LobbyRooms>;
}[] = [];

function fakeQueryRooms(serverUrl: string): Promise<LobbyRooms> {
  const d = Promise.withResolvers<LobbyRooms>();
  queryCalls.push({ serverUrl, d });
  return d.promise;
}

let officialServers: OfficialServer[] = [];
const officialServer = (name: string, address: string): OfficialServer => ({
  name,
  address,
  base: "id1",
  games: [],
});

cmd.cbufInit();
cmd.cmdInit();
for (const [name, calls] of Object.entries(executed)) {
  cmd.cmdAddCommand(name, () => {
    const args: string[] = [];
    for (let i = 1; i < cmd.cmdArgc(); i++) args.push(cmd.cmdArgv(i));
    calls.push(args);
  });
}

common.comInit();
keys.keyInit();
menu.mInit();
// The lobby helpers net/rooms.ts injects, as they behave
TC_BindClient(
  {
    netQueryRooms: fakeQueryRooms,
    netMultiplayerAvailable: () => true,
    netLobbyServer: () => "wss://lobby.example/mp",
    netLobbyJoinURL: (_lobby, roomId) => "rtc:" + roomId,
    netOfficialServers: () => officialServers,
    netJoinOfficialServer: (server) => server.address,
    drawCachePic: () => ({ width: 0, height: 0 }),
    drawCharacter: (_x, _y, num) => {
      drawn += String.fromCharCode(num & 127);
    },
  } satisfies Partial<ClientServices>,
);
const FILE_STATE = { hostTiming: { realtime: 0, hostTime: 0 } };

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void | Promise<void>) =>
  TC_StateTest(name, FILE_STATE, fn);

function reset() {
  cmd.cbufInit();
  for (const calls of Object.values(executed)) calls.length = 0;
  queryCalls.length = 0;
  drawn = "";
}

function drawMenu() {
  drawn = "";
  menu_dispatch.mDraw();
  return drawn;
}

// The reply of a lobby that lists player rooms, or of one that doesn't
const listed = (entries: unknown[]): LobbyRooms => ({
  publicRooms: true,
  rooms: entries,
});
const unlisted = (): LobbyRooms => ({ publicRooms: false, rooms: [] });

function rooms(...ids: string[]): LobbyRooms {
  return listed(ids.map((id) => ({
    id: id,
    name: id,
    map: "e1m1",
    playerCount: 0,
    maxPlayers: 4,
  })));
}

// Leaves the menus knowing that the lobby lists rooms
async function knowList() {
  cmd.cmdExecuteString("menu_lanconfig");
  queryCalls[queryCalls.length - 1].d.resolve(listed([]));
  await settle();
  reset();
}

/** Runs fn on a page whose address names the lobby */
async function withJoinPage(fn: () => void | Promise<void>): Promise<void> {
  using _location = stubGlobal("location", {
    origin: "https://example.test",
    pathname: "/play/",
    search: "?server=wss%3A%2F%2Flobby.example%2Fmp",
  });
  using _history = stubGlobal("history", { replaceState: () => {} });
  // read by drawSetCanvasScale in mDraw
  using _window = stubGlobal("window", { devicePixelRatio: 1 });
  await fn();
}

// Press Enter on the room list and return the room id that reached `connect`.
function joinSelected() {
  menu_dispatch.mKeydown(keyCodes.K_ENTER);
  cmd.cbufExecute();
  if (executed.connect.length === 0) return null;
  const url = executed.connect[executed.connect.length - 1][0];
  return url.slice("rtc:".length);
}

// Room list: stale replies

stateTest(
  "an older room list reply that finishes last is dropped",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        menu_dispatch.mKeydown(32); // Space: refresh while the first fetch runs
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
        keyState.keyDest = keyCodes.key_game;
      }
    });
  },
);

stateTest(
  "Searching stays up until the latest reply, and an older error is dropped",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        await knowList();
        cmd.cmdExecuteString("menu_lanconfig");
        menu_dispatch.mKeydown(32);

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
        keyState.keyDest = keyCodes.key_game;
      }
    });
  },
);

// Room list: cursor and bad entries

// Tap row i of the list, which the touch overlay makes finger-sized
function tapRow(i: number): void {
  menu_dispatch.mDraw();
  let y = 0;
  while (menu_dispatch.mMenuRowAt(160, y) !== i) {
    if (++y > 200) throw new Error("no row " + i);
  }
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  const x = 160 + (w - 320) / 2;
  menu_dispatch.mTouchInput(x, y + 12 + (h - 200) / 2, w, h);
  cmd.cbufExecute();
}

stateTest(
  "by touch: a failed join's choices are finger-sized and act on one tap",
  async () => {
    const driver = { ...inputDriverRecord() };
    inputDriverInstall({ ...driver, touchMenuShown: () => true });
    drawSetExternals({ vid: { width: 375, height: 812 } });
    try {
      await withJoinPage(() => {
        reset();
        menu_join.mConnectionError("Could not connect to the room", {
          host: "rtc:ABCDEFGH",
          kind: "failed",
          step: "direct",
        });
        menu_dispatch.mDraw();
        let units = 0;
        for (let y = 0; y < 300; y++) {
          if (menu_dispatch.mMenuRowAt(160, y) === 0) units++;
        }
        const px = units * mMenuCanvasScale();
        assertEqual(px > 42, true, px + " pixels");
        tapRow(0); // Try again
        assertEqual(executed.connect.length, 1, "joins again");
        tapRow(1);
        assertEqual(menuState.mState, menu_state_ns.m_gameoptions, "hosting");
      });
    } finally {
      drawSetExternals({ vid: { width: 640, height: 480 } });
      inputDriverInstall(driver);
      keyState.keyDest = keyCodes.key_game;
    }
  },
);

stateTest(
  "by touch: one tap joins a room, types a code or asks for the list again",
  async () => {
    const driver = { ...inputDriverRecord() };
    let keyboards = 0;
    let keyboardShown = false;
    inputDriverInstall({
      ...driver,
      touchKeyboardShown: () => keyboardShown,
      touchMenuShown: () => true,
      touchShowKeyboard: () => keyboards++,
    });
    const state = cls.state;
    const open = async (...ids: string[]) => {
      reset();
      cmd.cmdExecuteString("menu_lanconfig");
      queryCalls[0].d.resolve(rooms(...ids));
      await settle();
      hostTiming.realtime += 1;
    };
    try {
      await withJoinPage(async () => {
        // the rooms push the code's row down: a tap meant for it joins nothing
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("A", "B"));
        await settle();
        tapRow(0);
        assertEqual(executed.connect.length, 0, "not as the list arrives");
        hostTiming.realtime += 1;
        tapRow(1);
        assertEqual(executed.connect.length, 1, "joined");

        // under the rooms: the code, then Refresh
        await open("A", "B");
        tapRow(2);
        assertEqual(keyboards, 1, "the keyboard opens");
        tapRow(3);
        assertEqual(queryCalls.length, 2, "asked again");
        queryCalls[1].d.resolve(rooms("A", "B"));
        await settle();
        hostTiming.realtime += 1;
        for (const c of "ABCDEFGH") menu_dispatch.mKeydown(c.charCodeAt(0));
        tapRow(2);
        assertEqual(executed.connect.length, 1, "joined by its code");
        assertEqual(keyboards, 1, "with nothing left to type");

        // More reaches the code and Refresh where two rows or fewer fit
        drawSetExternals({ vid: { width: 568, height: 232 } });
        for (const count of [4, 6, 20]) {
          await open(...Array.from({ length: count }, (_, i) => "R" + i));
          const pages = new Set();
          for (let i = 0; i < count + 2; i++) {
            for (const row of pagedRows()) pages.add(row);
          }
          assertEqual(pages.size, count + 2, "every row of " + count);
        }
        drawSetExternals({ vid: { width: 640, height: 480 } });

        // joining would end a game, so it asks
        cls.state = 2;
        const asks = (what: string) => {
          assertEqual(keys.keyModalActive(), true, what + " asks first");
          assertEqual(executed.connect.length, 0, "not yet");
          keys.keyEvent("n".charCodeAt(0), true);
          keys.keyEvent("n".charCodeAt(0), false);
          cmd.cbufExecute();
          assertEqual(executed.connect.length, 0, "stayed");
        };
        await open("A", "B");
        tapRow(0);
        asks("a room");

        // Enter too, on the on-screen keyboard but not on a real one
        for (const c of "ABCDEFGH") menu_dispatch.mKeydown(c.charCodeAt(0));
        keyboardShown = true;
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        asks("Enter");
        keyboardShown = false;
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        cmd.cbufExecute();
        assertEqual(executed.connect.length, 1, "joined at once");
      });
    } finally {
      drawSetExternals({ vid: { width: 640, height: 480 } });
      Object.assign(cls, { state });
      inputDriverInstall(driver);
      keyState.keyDest = keyCodes.key_game;
    }
  },
);

stateTest(
  "a refresh that returns a shorter list clamps the cursor",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("A1", "A2", "A3"));
        await settle();
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW); // cursor on A3

        menu_dispatch.mKeydown(32);
        queryCalls[1].d.resolve(rooms("B1"));
        await settle();
        drawMenu();
        assertEqual(joinSelected(), "B1", "Enter joins the one room left");
      } finally {
        keyState.keyDest = keyCodes.key_game;
      }
    });
  },
);

stateTest(
  "official servers come before the rooms, with or without a lobby",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        officialServers = [
          officialServer("Arena", "wss://a.example"),
          officialServer("Duel", "wss://d.example"),
        ];
        const focused = () => {
          const { rowCursor } = menu_join.lanConfigScreen;
          assertExists(rowCursor);
          return menuRows()[rowCursor()].label;
        };
        const join = () => {
          menu_dispatch.mKeydown(keyCodes.K_ENTER);
          cmd.cbufExecute();
          return executed.connect.pop()?.[0];
        };

        cmd.cmdExecuteString("menu_lanconfig");
        assertEqual(focused(), "Arena", "listed while the lobby is asked");
        queryCalls[0].d.reject(new Error("no lobby"));
        await settle();
        const text = drawMenu();
        assertEqual(text.includes("Duel"), true, "listed without a lobby");
        assertEqual(text.includes("no lobby"), true, "with the error below");
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
        assertEqual(join(), "wss://d.example", "joined the second server");

        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[1].d.resolve(rooms("ROOM1"));
        await settle();
        menu_dispatch.mKeydown(keyCodes.K_UPARROW);
        assertEqual(focused(), "e1m1 (0/4)", "the room is last");
        assertEqual(join(), "rtc:ROOM1", "joined the room");

        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[2].d.resolve(rooms("ROOM1", "ROOM2"));
        await settle();
        menu_dispatch.mKeydown(keyCodes.K_UPARROW);
        menu_dispatch.mKeydown(32);
        assertEqual(focused(), "Duel", "a refresh from a room");
        assertEqual(join(), "wss://d.example", "joined while searching");
      } finally {
        officialServers = [];
        keyState.keyDest = keyCodes.key_game;
      }
    });
  },
);

stateTest("null and malformed room entries are skipped", async () => {
  await withJoinPage(async () => {
    try {
      reset();
      cmd.cmdExecuteString("menu_lanconfig");
      queryCalls[0].d.resolve(listed([
        null,
        "ROOM",
        { id: "NOMAP", playerCount: 0, maxPlayers: 4 },
        { id: 7, map: "e1m1", playerCount: 0, maxPlayers: 4 },
        { id: "NAN", map: "e1m1", playerCount: "x", maxPlayers: 4 },
        { id: "GOOD", map: "e1m2", playerCount: 1, maxPlayers: 4 },
      ]));
      await settle();

      const text = drawMenu();
      assertEqual(text.includes("e1m2 (1/4)"), true, "valid room drawn");
      assertEqual(text.includes("NOMAP"), false, "room with no map skipped");
      assertEqual(joinSelected(), "GOOD", "cursor on the valid room");
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});

stateTest(
  "with no room list Join asks for a code and Start Game has no Listed row",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        officialServers = [officialServer("Arena", "wss://a.example")];
        const ids = () => menuRows().map((r) => r.id).join(" ");

        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(unlisted());
        await settle();
        assertEqual(
          ids(),
          "lanconfig.server_arena lanconfig.status lanconfig.code",
          "the official server stays",
        );
        const text = drawMenu();
        assertEqual(text.includes("No games found"), false, "no empty list");
        assertEqual(text.includes("Type a friend's"), true, "asks for a code");

        cmd.cmdExecuteString("menu_gameoptions");
        assertEqual(ids().includes("gameoptions.listed"), false, "no Listed");
        menu_dispatch.mKeydown(keyCodes.K_UPARROW); // wraps from begin game
        const { cursor } = menu_dispatch.mAgentState();
        assertEqual(menuRows()[cursor].id, "gameoptions.level", "last");

        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[1].d.resolve(rooms("R1"));
        await settle();
        cmd.cmdExecuteString("menu_gameoptions");
        assertEqual(ids().includes("gameoptions.listed"), true, "Listed back");
      } finally {
        officialServers = [];
        keyState.keyDest = keyCodes.key_game;
        menuState.mState = menu_state_ns.m_none;
      }
    });
  },
);

// Return state

stateTest(
  "Join sets the error return, and M_ClearReturnOnError clears it as a connect does",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(rooms("R1"));
        await settle();
        assertEqual(joinSelected(), "R1", "joined");
        assertEqual(menu_join.mShouldReturnOnError(), true, "set on Join");

        menu_join.mClearReturnOnError();
        assertEqual(
          menu_join.mShouldReturnOnError(),
          false,
          "cleared once connected",
        );

        // A later failed console connect falls back to Multiplayer, not the room list.
        menu_join.mConnectionError("Connection refused");
        assertEqual(
          menuState.mState,
          menu_state_ns.m_multiplayer,
          "multiplayer menu",
        );
      } finally {
        keyState.keyDest = keyCodes.key_game;
      }
    });
  },
);

stateTest(
  "a join of a room that isn't there offers hosting, and waits for a host",
  async () => {
    reset();
    await withJoinPage(() => {
      try {
        const host = "rtc:ABCDEFGH";
        menu_join.mConnectionError("Room not found.", { host, kind: "ended" });
        assertEqual(
          menuState.mState,
          menu_state_ns.m_joinfailed,
          "its own screen",
        );
        assertEqual(drawMenu().includes("Host a new room"), true, drawn);
        hostTiming.realtime += 60;
        drawMenu();
        cmd.cbufExecute();
        assertEqual(executed.connect.length, 0, "an ended room isn't retried");
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        assertEqual(menuState.mState, menu_state_ns.m_gameoptions, "hosting");

        menu_join.mConnectionError("Host reconnecting.", {
          host,
          kind: "away",
        });
        drawMenu();
        cmd.cbufExecute();
        assertEqual(executed.connect.length, 0, "not at once");
        hostTiming.realtime += 6;
        drawMenu();
        drawMenu();
        cmd.cbufExecute();
        assertEqual(executed.connect.length, 1, "one join at a time");
        assertEqual(executed.connect[0].join(""), host, "the same room");
        menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
        assertEqual(menuState.mState, menu_state_ns.m_multiplayer, "back");

        reset();
        menu_join.mConnectionError("Could not connect to the room", {
          host,
          kind: "failed",
          step: "direct",
        });
        assertEqual(
          drawMenu().includes("Try another network"),
          true,
          "the step's one thing to try: " + drawn,
        );
        menu_dispatch.mKeydown(keyCodes.K_ENTER); // Try again
        menu_dispatch.mKeydown(keyCodes.K_ENTER);
        cmd.cbufExecute();
        assertEqual(executed.connect.length, 1, "joins once");
      } finally {
        keyState.keyDest = keyCodes.key_game;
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
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(executed.name.length, 0, "unchanged name not sent");
    assertEqual(executed.color.length, 0, "unchanged colours not sent");
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "back to multiplayer",
    );

    cmd.cmdExecuteString("menu_setup");
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_UPARROW); // name field
    menu_dispatch.mKeydown("s".charCodeAt(0));
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW); // Accept
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(executed.name.length, 1, "changed name sent");
    assertEqual(executed.name[0][0], "rangers", "new name");
  } finally {
    cl_name.string = saved;
    keyState.keyDest = keyCodes.key_game;
  }
});

// Menu rows (the menu port)

stateTest(
  "Join Game's rows: the status, then the rooms in cursor order, the code",
  async () => {
    await withJoinPage(async () => {
      try {
        reset();
        await knowList();
        cmd.cmdExecuteString("menu_lanconfig");
        let state = menu_dispatch.mAgentState();
        assertExists(state.rows);
        assertEqual(
          state.rows.map((r) => r.id).join(" "),
          "lanconfig.status lanconfig.code",
          "searching",
        );
        assertEqual(state.rows[0].label, "Searching for games...", "status");
        assertEqual(state.cursor, 1, "no rooms: the code, which takes typing");

        queryCalls[0].d.resolve(rooms("ABC123", "DEF456"));
        await settle();
        menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
        state = menu_dispatch.mAgentState();
        assertExists(state.rows);
        assertEqual(
          state.rows.map((r) => r.id).join(" "),
          "lanconfig.room_abc123 lanconfig.room_def456 lanconfig.code",
          "rooms",
        );
        assertEqual(state.cursor, 1, "the cursor indexes the rooms");
        assertEqual(state.rows[1].label, "e1m1 (0/4)", "room label");
        assertEqual(state.rows[1].value, "DEF456", "room code as value");

        // The code field always takes typing; the caret follows it
        menu_dispatch.mKeydown("x".charCodeAt(0));
        menu_dispatch.mKeydown("7".charCodeAt(0));
        const code = menuRows().at(-1);
        assertExists(code);
        assertEqual(code.kind, "text", "code kind");
        assertEqual(code.value, "X7", "code text");
        assertEqual(code.caret, 2, "caret at the end");
        assertEqual(
          menu_dispatch.mAgentState().cursor,
          2,
          "a typed code has focus: Enter joins it",
        );
        assertEqual(code.min === null && code.max === null, true, "no range");

        // A failed search's message keeps one period before the hint
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.reject(new Error("Opening handshake failed."));
        await settle();
        assertEqual(
          menuRows()[0].label,
          "Error: Opening handshake failed. Press SPACE to retry",
          "error status",
        );
      } finally {
        keyState.keyDest = keyCodes.key_game;
        menuState.mState = menu_state_ns.m_none;
      }
    });
  },
);

stateTest("Join Game says what is wrong with a typed room code", async () => {
  await withJoinPage(async () => {
    try {
      for (
        const [typed, reason] of [
          ["abcd", "A room code has 8 characters"],
          ["abcd0123", "A room code has no 0, 1, I or O"],
        ]
      ) {
        reset();
        cmd.cmdExecuteString("menu_lanconfig");
        queryCalls[0].d.resolve(listed([]));
        await settle();
        for (const c of typed) menu_dispatch.mKeydown(c.charCodeAt(0));
        assertEqual(joinSelected(), null, typed + " joins nothing");
        assertEqual(menuState.mReturnReason, reason, typed);
      }
    } finally {
      keyState.keyDest = keyCodes.key_game;
    }
  });
});
