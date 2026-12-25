import type { ClientServices } from "../../src/game-api/game_module.ts";
import type { GLPic } from "../../src/platform/ports/draw2d_port.ts";
import { assertEqual } from "../support/assert.ts";
import { keyState } from "../../src/console/keys/key_state.ts"; // Tests for the sound, console, menu and status-bar fixes
// (port review SP-7, MP-3, C-8 .. C-14, C-20 .. C-22).

const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const keys = await import("../../src/console/keys/keys.ts");
const keyCodes = await import("../../src/platform/key_codes.ts");
const sound = await import("../../src/audio/channels.ts");
const console_ = await import("../../src/console/console.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const sbar = await import("../../src/games/quake/status_bar.ts");
const { scrInit } = await import("../../src/ui/screen/screen.ts");
const clCvars = await import("../../src/client/cvars.ts");
import { menuState } from "../../src/ui/menu/menu_state.ts";
const menu = await import("../../src/games/quake/menu.ts");
const menu_dispatch = await import("../../src/ui/menu/dispatch.ts");
const menu_state_ns = await import("../../src/ui/menu/menu_state.ts");
const { drawGetVirtualHeight, drawGetVirtualWidth } = await import(
  "../../src/ui/canvas.ts"
);
const { cl, cls } = await import("../../src/client/session.ts");
const { sv } = await import("../../src/server/state.ts");
const { hostTiming } = await import("../../src/sim/frame_clock.ts");
import { TC_BindClient, TC_Set } from "../support/client_bind.ts";
import { stubGlobal } from "../support/stub_global.ts";

await import("../support/server_calls.ts");

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
// keys.ts reaches the menus through the GameClient
TC_BindClient();

// stand-ins for the host commands a new game issues
const issued: string[] = [];
for (const name of ["disconnect", "maxplayers", "map"]) {
  cmd.cmdAddCommand(name, () => issued.push(name));
}

Deno.test("sprintf truncates %i/%d and supports %x", () => {
  assertEqual(sprintf_ns.sprintf("%i", -2.7), "-2", "%i negative");
  assertEqual(sprintf_ns.sprintf("%d", 2.7), "2", "%d positive");
  assertEqual(sprintf_ns.sprintf("%i", -0.5), "0", "%i toward zero");
  assertEqual(sprintf_ns.sprintf("%x", 255), "ff", "%x");
  assertEqual(sprintf_ns.sprintf("%X", 48879), "BEEF", "%X");
  assertEqual(sprintf_ns.sprintf("%04x", 10), "000a", "%04x");
  assertEqual(sprintf_ns.sprintf("%x", -1), "ffffffff", "%x negative");
});

Deno.test("sprintf handles literals, flags, width, precision, and all specifiers", () => {
  assertEqual(sprintf_ns.sprintf("plain text"), "plain text", "no specifiers");
  assertEqual(sprintf_ns.sprintf("trailing %"), "trailing %", "trailing %");
  assertEqual(
    sprintf_ns.sprintf("a=%s b=%d c=%.2f%%", "hi", 7, 3.14159),
    "a=hi b=7 c=3.14%",
    "multi-span literals and %%",
  );
  assertEqual(sprintf_ns.sprintf("%-5s|", "ab"), "ab   |", "left align string");
  assertEqual(sprintf_ns.sprintf("%5s|", "ab"), "   ab|", "right align string");
  assertEqual(sprintf_ns.sprintf("%.3s", "abcdef"), "abc", "string precision");
  assertEqual(sprintf_ns.sprintf("%s", null), "", "null string arg");
  assertEqual(
    sprintf_ns.sprintf("%+d % d", 5, 5),
    "+5  5",
    "plus and space flags",
  );
  assertEqual(sprintf_ns.sprintf("%05d", -42), "-0042", "zero-pad negative");
  assertEqual(sprintf_ns.sprintf("%#x", 15), "f", "# flag ignored");
  assertEqual(sprintf_ns.sprintf("%u", -1), "4294967295", "%u unsigned");
  assertEqual(sprintf_ns.sprintf("%c", 65), "A", "%c char");
  assertEqual(
    sprintf_ns.sprintf("%+06.1f", 2.5),
    "00+2.5",
    "float flags/width",
  );
  assertEqual(sprintf_ns.sprintf("%f", Number.NaN), "0.000000", "NaN float");
  assertEqual(sprintf_ns.sprintf("%d", Number.NaN), "0", "NaN int");
  assertEqual(sprintf_ns.sprintf("%q", 1), "q", "unknown specifier");
});

Deno.test("messagemode2 sets team_message, messagemode clears it", () => {
  // QuakeSpasm: not while disconnected, nor during a demo
  keyState.keyDest = keyCodes.key_game;
  for (const cls of [{ state: 0 }, { state: 2, demoplayback: true }]) {
    console_.conSetExternals({
      cls: { signon: 0, demoplayback: false, ...cls },
    });
    console_.conMessageModeF();
    console_.conMessageMode2F();
    assertEqual(keyState.keyDest, keyCodes.key_game, "no chat");
  }

  console_.conSetExternals({
    cls: { state: 2, signon: 0, demoplayback: false },
  }); // ca_connected
  console_.conMessageMode2F();
  assertEqual(
    keyState.keyDest,
    keyCodes.key_message,
    "messagemode2 key_dest",
  );
  assertEqual(keyState.teamMessage, true, "messagemode2 team_message");

  console_.conMessageModeF();
  assertEqual(keyState.teamMessage, false, "messagemode team_message");

  keyState.keyDest = keyCodes.key_game;
  console_.conSetExternals({
    cls: { state: 0, signon: 0, demoplayback: false },
  });
});

Deno.test("Con_ToggleConsole_f resets key_linepos", () => {
  console_.conSetExternals({
    cls: { state: 2, signon: 0, demoplayback: false },
  }); // ca_connected
  keyState.keyDest = keyCodes.key_console;
  keyState.keyLines[keyState.editLine][1] = 104;
  keyState.keyLines[keyState.editLine][2] = 105;
  keyState.keyLinePos = 3;

  console_.conToggleConsoleF();

  assertEqual(keyState.keyDest, keyCodes.key_game, "key_dest");
  assertEqual(keyState.keyLines[keyState.editLine][1], 0, "line cleared");
  assertEqual(keyState.keyLinePos, 1, "key_linepos");
});

Deno.test("chat input draws a blinking cursor", () => {
  let drawn: [x: number, num: number][] = [];
  let now = 0;
  console_.conSetExternals({
    getRealtime: () => now,
    drawCharacter: (x, _y, num) => drawn.push([x, num]),
    drawString: () => {},
  });
  keyState.keyDest = keyCodes.key_message;
  // empty chat buffer: cursor right after "say:" at column 5
  const cursorAt = (time: number) => {
    now = time;
    drawn = [];
    console_.conDrawNotify();
    const cursor = drawn.find(([x]) => x === 5 << 3);
    if (cursor === undefined) throw new Error("no cursor drawn at " + time);
    return cursor[1];
  };
  try {
    // conCursorSpeed 4: a quarter second on, a quarter off
    assertEqual(cursorAt(0), 10, "cursor glyph");
    assertEqual(cursorAt(0.25), 11, "blinked");
    assertEqual(cursorAt(0.5), 10, "back");
  } finally {
    keyState.keyDest = keyCodes.key_game;
    // the module's own defaults: time 0, nothing drawn
    console_.conSetExternals({
      getRealtime: () => 0,
      drawCharacter: () => {},
      drawString: () => {},
    });
  }
});

/** The frames of the digits sbarDrawNum draws, and their x: 10 is the minus */
function sbarDraws(num: number, digits: number) {
  const pics = Array.from(
    { length: 11 },
    (): GLPic => ({ width: 24, height: 24 }),
  );

  const drawn: [x: number, frame: number][] = [];
  TC_BindClient(
    {
      drawPicFromWad: (name) => {
        const m = /^num_(\d|minus)$/.exec(name);
        if (!m) return { width: 0, height: 0 };
        return m[1] === "minus" ? pics[10] : pics[Number(m[1])];
      },
      drawPic: (x, _y, pic) => {
        drawn.push([x, pics.findIndex((p) => p === pic)]);
      },
    } satisfies Partial<ClientServices>,
  );
  const restoreCl = TC_Set(cl, { gametype: 1 }); // GAME_DEATHMATCH: no centring offset
  sbar.sbarInit();

  // sbarDrawPic reads the virtual screen size, which reads devicePixelRatio
  using _window = stubGlobal("window", { devicePixelRatio: 1 });

  try {
    sbar.sbarDrawNum(24, 0, num, digits, 0);
  } finally {
    restoreCl();
    TC_BindClient();
  }

  return drawn;
}

Deno.test("Sbar_DrawNum caps high values at 999, as QuakeSpasm does", () => {
  assertEqual(
    JSON.stringify(sbarDraws(1234, 3)),
    JSON.stringify([[24, 9], [48, 9], [72, 9]]),
    "1234 in 3 digits",
  );
  assertEqual(
    JSON.stringify(sbarDraws(1250, 3)),
    JSON.stringify([[24, 9], [48, 9], [72, 9]]),
    "1250 in 3 digits",
  );
});

Deno.test("Sbar_DrawNum keeps the rightmost digits of a large negative", () => {
  // QuakeSpasm caps only the top (q_min(999, num)): -1234 is "-1234"
  assertEqual(
    JSON.stringify(sbarDraws(-1234, 3)),
    JSON.stringify([[24, 2], [48, 3], [72, 4]]),
    "-1234 in 3 digits",
  );
});

Deno.test("Sbar_DrawNum draws the minus sign inside the digit cells", () => {
  const drawn = sbarDraws(-5, 3);
  assertEqual(
    JSON.stringify(drawn),
    JSON.stringify([[48, 10], [72, 5]]),
    "-5 in 3 digits",
  );
});

Deno.test("sizeup/sizedown go through Cvar_SetValue", () => {
  scrInit();
  cvar.cvarSet("viewsize", "100");

  cmd.cmdExecuteString("sizeup");
  assertEqual(clCvars.scr_viewsize.value, 110, "sizeup value");
  assertEqual(Number(clCvars.scr_viewsize.string), 110, "sizeup string");

  cmd.cmdExecuteString("sizedown");
  cmd.cmdExecuteString("sizedown");
  assertEqual(Number(clCvars.scr_viewsize.string), 90, "sizedown string");

  cvar.cvarSet("viewsize", "100");
});

// A connected client of an active local server (ca_connected, sv.active):
// returns a function that puts cls and sv back
function serverActive() {
  const restoreCls = TC_Set(cls, {
    state: 2,
    signon: 0,
    demoplayback: false,
  });
  const restoreSv = TC_Set(sv, { active: true });
  return () => {
    restoreSv();
    restoreCls();
  };
}

Deno.test("New Game asks for confirmation while a server is active", () => {
  issued.length = 0;
  menu.mInit();
  const restore = serverActive();
  try {
    // answer no: nothing happens, menu stays up
    cmd.cmdExecuteString("menu_singleplayer");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(keys.keyModalActive(), true, "dialog shown");
    keys.keyEvent(97, true); // 'a' is ignored
    keys.keyEvent(97, false);
    assertEqual(keys.keyModalActive(), true, "still waiting");
    keys.keyEvent(110, true); // 'n'
    keys.keyEvent(110, false);
    assertEqual(keys.keyModalActive(), false, "dialog closed");
    cmd.cbufExecute();
    assertEqual(issued.length, 0, "no new game on n");
    assertEqual(keyState.keyDest, keyCodes.key_menu, "menu still up");

    // answer yes: the new game starts
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    keys.keyEvent(121, true); // 'y'
    keys.keyEvent(121, false);
    cmd.cbufExecute();
    assertEqual(issued.join(","), "disconnect,maxplayers,map", "new game on y");
    assertEqual(keyState.keyDest, keyCodes.key_game, "back in game");
  } finally {
    restore();
  }
});

Deno.test("Escape cancels the New Game confirmation", () => {
  issued.length = 0;

  menu.mInit();
  const restore = serverActive();
  try {
    cmd.cmdExecuteString("menu_singleplayer");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    keys.keyEvent(keyCodes.K_ESCAPE, true);
    keys.keyEvent(keyCodes.K_ESCAPE, false);
    cmd.cbufExecute();
    assertEqual(keys.keyModalActive(), false, "dialog closed");
    assertEqual(issued.length, 0, "no new game on escape");
    assertEqual(keyState.keyDest, keyCodes.key_menu, "menu still up");
  } finally {
    restore();
  }
});

// Taps at the YES / NO choices, on an element the size of _vid. The New Game
// text is two lines, so its choice row starts a blank line under them.
function modalChoiceY() {
  return Math.floor(drawGetVirtualHeight() * 0.35) + 2 * 8 + 8 + 4;
}

function tapModal(dx: number): void {
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  menu_dispatch.mTouchInput((w >> 1) + dx, modalChoiceY(), w, h);
}

function tapQuit(vx: number, vy: number): void {
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  menu_dispatch.mTouchInput(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
}

function withNewGameMenu(fn: (clock: { now: number }) => void): void {
  issued.length = 0;

  // menu.ts reads the time from hostTiming.realtime
  const clock = {
    get now() {
      return hostTiming.realtime;
    },
    set now(v) {
      hostTiming.realtime = v;
    },
  };
  menu.mInit();
  const restore = serverActive();
  const restoreTime = TC_Set(hostTiming, { realtime: 10 });

  using _window = stubGlobal("window", { devicePixelRatio: 1 });

  try {
    fn(clock);
  } finally {
    if (keys.keyModalActive()) {
      keys.keyEvent(keyCodes.K_ESCAPE, true);
      keys.keyEvent(keyCodes.K_ESCAPE, false);
    }

    restoreTime();
    restore();
  }
}

Deno.test("touch answers the dialog on YES or NO, but not straight after it opens", () => {
  withNewGameMenu((clock) => {
    cmd.cmdExecuteString("menu_singleplayer");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);

    clock.now += 0.1; // second click of a double click
    tapModal(-30);
    assertEqual(keys.keyModalActive(), true, "early tap ignored");

    clock.now += 1;
    const w = drawGetVirtualWidth();
    const h = drawGetVirtualHeight();
    menu_dispatch.mTouchInput(w >> 1, 2, w, h); // top of the screen
    menu_dispatch.mTouchInput(w >> 1, h - 2, w, h); // bottom
    tapModal(-100); // left of YES
    assertEqual(
      keys.keyModalActive(),
      true,
      "taps away from the choices ignored",
    );

    tapModal(20); // NO
    cmd.cbufExecute();
    assertEqual(keys.keyModalActive(), false, "NO tap answers");
    assertEqual(issued.length, 0, "no new game on NO");

    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    clock.now += 1;
    tapModal(-30); // YES
    cmd.cbufExecute();
    assertEqual(keys.keyModalActive(), false, "YES tap answers");
    assertEqual(
      issued.join(","),
      "disconnect,maxplayers,map",
      "new game on YES",
    );
  });
});

Deno.test("arrows and Enter (gamepad d-pad and A) answer the dialog", () => {
  withNewGameMenu(() => {
    cmd.cmdExecuteString("menu_singleplayer");

    // The Enter that opens it, its autorepeat and its key-up don't answer;
    // a fresh Enter takes the choice, which starts on NO
    keys.keyEvent(keyCodes.K_ENTER, true);
    assertEqual(keys.keyModalActive(), true, "dialog shown");
    assertEqual(keys.keyModalYes(), false, "starts on NO");
    keys.keyEvent(keyCodes.K_ENTER, true); // autorepeat
    keys.keyEvent(keyCodes.K_ENTER, false);
    assertEqual(keys.keyModalActive(), true, "opening Enter did not answer");
    keys.keyEvent(keyCodes.K_ENTER, true);
    keys.keyEvent(keyCodes.K_ENTER, false);
    cmd.cbufExecute();
    assertEqual(keys.keyModalActive(), false, "Enter answers");
    assertEqual(issued.length, 0, "NO by default");
    assertEqual(keyState.keyDest, keyCodes.key_menu, "menu still up");

    // An arrow moves the choice to YES, Enter takes it
    keys.keyEvent(keyCodes.K_ENTER, true);
    keys.keyEvent(keyCodes.K_ENTER, false);
    assertEqual(keys.keyModalYes(), false, "NO again on reopening");
    keys.keyEvent(keyCodes.K_RIGHTARROW, true);
    keys.keyEvent(keyCodes.K_RIGHTARROW, true); // autorepeat: no second move
    keys.keyEvent(keyCodes.K_RIGHTARROW, false);
    assertEqual(keys.keyModalYes(), true, "arrow selects YES");
    assertEqual(keys.keyModalActive(), true, "arrows do not answer");
    keys.keyEvent(keyCodes.K_ENTER, true);
    keys.keyEvent(keyCodes.K_ENTER, false);
    cmd.cbufExecute();
    assertEqual(keys.keyModalActive(), false, "Enter answers YES");
    assertEqual(
      issued.join(","),
      "disconnect,maxplayers,map",
      "new game on YES",
    );
  });
});

Deno.test("quit menu: NO by default, arrows and Enter, y disconnects, touch on YES/NO", () => {
  withNewGameMenu((clock) => {
    // Enter on the default NO: back to the main menu, nothing issued
    cmd.cmdExecuteString("menu_quit");
    assertEqual(menuState.mState, menu_state_ns.m_quit, "quit menu up");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(menuState.mState, menu_state_ns.m_main, "NO: main menu");
    assertEqual(issued.length, 0, "NO: no disconnect");

    // An arrow selects YES: Enter disconnects and shows the main menu
    cmd.cmdExecuteString("menu_quit");
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(issued.join(","), "disconnect", "YES disconnects");
    assertEqual(menuState.mState, menu_state_ns.m_main, "YES: main menu");
    assertEqual(keyState.keyDest, keyCodes.key_menu, "menu still up");

    // 'y' answers yes and 'n' no, as in C
    issued.length = 0;
    cmd.cmdExecuteString("menu_quit");
    menu_dispatch.mKeydown(110);
    cmd.cbufExecute();
    assertEqual(issued.length, 0, "n: no disconnect");
    cmd.cmdExecuteString("menu_quit");
    menu_dispatch.mKeydown(89); // 'Y'
    cmd.cbufExecute();
    assertEqual(issued.join(","), "disconnect", "Y disconnects");

    // Touch: early taps and taps away from the choices do nothing
    issued.length = 0;
    cmd.cmdExecuteString("menu_quit");
    clock.now += 0.1;
    tapQuit(130, 112); // YES, too soon
    assertEqual(menuState.mState, menu_state_ns.m_quit, "early tap ignored");
    clock.now += 1;
    tapQuit(160, 20); // top half
    tapQuit(160, 180); // bottom half
    assertEqual(
      menuState.mState,
      menu_state_ns.m_quit,
      "taps away from the choices ignored",
    );
    tapQuit(180, 112); // NO
    cmd.cbufExecute();
    assertEqual(menuState.mState, menu_state_ns.m_main, "NO tap: main menu");
    assertEqual(issued.length, 0, "NO tap: no disconnect");

    cmd.cmdExecuteString("menu_quit");
    clock.now += 1;
    tapQuit(130, 112); // YES
    cmd.cbufExecute();
    assertEqual(issued.join(","), "disconnect", "YES tap disconnects");
  });
});

Deno.test("yes/no prompts: the mouse selects YES or NO, the wheel does not", () => {
  const oldMouse = menu_dispatch.ui_mouse.value;
  menu_dispatch.ui_mouse.value = 1;

  try {
    withNewGameMenu((clock) => {
      const w = drawGetVirtualWidth();
      const h = drawGetVirtualHeight();
      const moveQuit = (vx: number, vy: number) =>
        menu_dispatch.mMousemove(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);

      // Quit menu: hovering YES selects it, the wheel doesn't toggle it
      cmd.cmdExecuteString("menu_quit");
      menu_dispatch.mKeydown(keyCodes.K_MWHEELDOWN);
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      cmd.cbufExecute();
      assertEqual(issued.length, 0, "wheel left NO selected");

      cmd.cmdExecuteString("menu_quit");
      moveQuit(130, 112); // YES
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      cmd.cbufExecute();
      assertEqual(issued.join(","), "disconnect", "hovered YES taken");

      // scrModalMessage: hovering moves the choice both ways
      issued.length = 0;
      cmd.cmdExecuteString("menu_singleplayer");
      menu_dispatch.mKeydown(keyCodes.K_ENTER);
      clock.now += 1;
      menu_dispatch.mMousemove((w >> 1) - 30, modalChoiceY(), w, h);
      assertEqual(keys.keyModalYes(), true, "hover YES");
      menu_dispatch.mMousemove((w >> 1) + 20, modalChoiceY(), w, h);
      assertEqual(keys.keyModalYes(), false, "hover NO");
      menu_dispatch.mMousemove((w >> 1) - 30, 2, w, h);
      assertEqual(
        keys.keyModalYes(),
        false,
        "hover elsewhere keeps the choice",
      );
    });
  } finally {
    menu_dispatch.ui_mouse.value = oldMouse;
  }
});

Deno.test("quit YES on the title screen leaves the demo loop alone", () => {
  withNewGameMenu(() => {
    const restore = TC_Set(cls, { demonum: -1, demoplayback: true });
    const restoreSv = TC_Set(sv, { active: false });
    try {
      cmd.cmdExecuteString("menu_quit");
      menu_dispatch.mKeydown(121); // 'y'
      cmd.cbufExecute();
      assertEqual(issued.length, 0, "no disconnect during the demo");
      assertEqual(menuState.mState, menu_state_ns.m_main, "main menu");

      cls.demoplayback = false; // a client in a remote game
      cmd.cmdExecuteString("menu_quit");
      menu_dispatch.mKeydown(121);
      cmd.cbufExecute();
      assertEqual(issued.join(","), "disconnect", "remote game: disconnect");
    } finally {
      restoreSv();
      restore();
    }
  });
});

Deno.test("the Options menu has a CD Music Volume slider", () => {
  menu.mInit();
  if (cvar.cvarFindVar("bgmvolume") === null) {
    cvar.cvarRegisterVariable(sound.bgmvolume);
  }
  const old = sound.bgmvolume.string;
  try {
    cvar.cvarSet("bgmvolume", "0.5");

    cmd.cmdExecuteString("menu_options");
    for (let i = 0; i < 7; i++) {
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    menu_dispatch.mKeydown(keyCodes.K_RIGHTARROW);
    assertEqual(Math.round(sound.bgmvolume.value * 10), 6, "bgmvolume up");
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(Math.round(sound.bgmvolume.value * 10), 4, "bgmvolume down");
  } finally {
    menu_dispatch.mKeydown(keyCodes.K_ESCAPE);
    cvar.cvarSet("bgmvolume", old);
  }
});

Deno.test("the Keys menu refuses to bind backtick", () => {
  const oldBindings = keyState.keybindings.slice();

  try {
    menu.mInit();
    keyState.keybindings.fill(null);

    cmd.cmdExecuteString("menu_keys");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(96); // '`'
    cmd.cbufExecute();
    assertEqual(keyState.keybindings[96], null, "backtick unbound");
  } finally {
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
  }
});
