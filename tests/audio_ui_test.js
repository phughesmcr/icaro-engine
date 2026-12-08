import { assertEqual } from "./support/assert.js";
import { key_state } from "../src/core/keys/key_state.ts"; // Tests for the sound, console, menu and status-bar fixes
// (port review SP-7, MP-3, C-8 .. C-14, C-20 .. C-22).

const cmd = await import("../src/core/console/cmd.ts");
const cvar = await import("../src/core/console/cvar.ts");
const keys = await import("../src/core/keys/keys.ts");
const { key_lines, keybindings } = await import(
  "../src/core/keys/key_tables.ts"
);
import { sound_state } from "../src/core/client/sound_state.ts";
const sound = await import("../src/core/client/sound.ts");
const { NUM_AMBIENTS } = await import("../src/core/bspfile.ts");
const snd_dma = await import("../src/core/client/snd_dma.ts");
const console_ = await import("../src/core/console/console.ts");
const sbar = await import("../src/games/quake/sbar.ts");
const gl_screen = await import("../src/core/client/gl_screen.ts");
import { menu_state } from "../src/games/shared/menu_state.ts";
const menu = await import("../src/games/quake/menu.ts");
const draw = await import("../src/core/client/gl_draw.ts");
const { cl, cls } = await import("../src/core/client/client.ts");
const { sv } = await import("../src/core/server/server.ts");
const { host_timing } = await import("../src/core/host_state.ts");
import { TC_BindClient, TC_Set } from "./support/client_bind.js";
// CL_Host_Register binds the sound listener (cl.viewentity, cl.worldmodel)
const { cl_listener } = await import("../src/core/client/cl_frame.ts");
snd_dma.S_SetListener(cl_listener);

cmd.Cbuf_Init();
cmd.Cmd_Init();
keys.Key_Init();
// keys.ts reaches the menus through the GameClient
TC_BindClient();

// stand-ins for the host commands a new game issues
const issued = [];
for (const name of ["disconnect", "maxplayers", "map"]) {
  cmd.Cmd_AddCommand(name, () => issued.push(name));
}

const { channels, MAX_DYNAMIC_CHANNELS } = sound;
const FIRST = NUM_AMBIENTS;
const LAST = NUM_AMBIENTS + MAX_DYNAMIC_CHANNELS;
const fakeSfx = { name: "test.wav", cache: null };
const fakeSource = { stop() {} };

function resetChannels() {
  for (let i = 0; i < sound.MAX_CHANNELS; i++) {
    const ch = channels[i];
    ch.sfx = null;
    ch.end = 0;
    ch.entnum = 0;
    ch.entchannel = 0;
    ch._audioSource = null;
  }
}

// every dynamic channel busy with a playing sound on its own entity
function fillChannels(paintedtime) {
  resetChannels();
  sound_state.paintedtime = paintedtime;
  for (let i = FIRST; i < LAST; i++) {
    channels[i].sfx = fakeSfx;
    channels[i]._audioSource = fakeSource;
    channels[i].entnum = 100 + i;
    channels[i].entchannel = 1;
    channels[i].end = paintedtime + 10000 + i;
  }
}

// every dynamic channel busy, the player entity 1; all reset afterwards
function withFilledChannels(fn) {
  const { viewentity } = cl;
  const { paintedtime } = sound_state;
  cl.viewentity = 1;
  fillChannels(50000);
  try {
    fn();
  } finally {
    resetChannels();
    cl.viewentity = viewentity;
    sound_state.paintedtime = paintedtime;
  }
}

Deno.test("SND_PickChannel picks the channel nearest completion", () => {
  withFilledChannels(() => {
    channels[FIRST + 5].end = 50000 + 5; // about to finish
    channels[FIRST + 3].end = 50000 + 400000; // long sound, still playing
    assertEqual(
      snd_dma.SND_PickChannel(2, 1),
      channels[FIRST + 5],
      "least time remaining",
    );
  });
});

Deno.test("SND_PickChannel takes an empty channel even when it is the only one", () => {
  withFilledChannels(() => {
    channels[FIRST + 7].sfx = null;
    channels[FIRST + 7]._audioSource = null;
    channels[FIRST + 7].end = 0;
    assertEqual(
      snd_dma.SND_PickChannel(2, 1),
      channels[FIRST + 7],
      "single free channel",
    );
  });
});

Deno.test("SND_PickChannel treats a channel with no live source as finished", () => {
  withFilledChannels(() => {
    // player sound whose playback never started: not protected, end counts as 0
    channels[FIRST + 2].entnum = cl.viewentity;
    channels[FIRST + 2]._audioSource = null;
    assertEqual(
      snd_dma.SND_PickChannel(2, 1),
      channels[FIRST + 2],
      "finished channel",
    );
  });
});

Deno.test("SND_PickChannel keeps player sounds from monsters", () => {
  withFilledChannels(() => {
    channels[FIRST + 4].entnum = cl.viewentity;
    channels[FIRST + 4].end = 50000 + 1; // would win if not protected
    channels[FIRST + 6].end = 50000 + 2;
    assertEqual(
      snd_dma.SND_PickChannel(2, 1),
      channels[FIRST + 6],
      "monster sound",
    );
  });
});

Deno.test("SND_PickChannel overrides the same entity and channel", () => {
  withFilledChannels(() => {
    channels[FIRST + 6].entnum = 7;
    channels[FIRST + 6].entchannel = 3;
    assertEqual(
      snd_dma.SND_PickChannel(7, 3),
      channels[FIRST + 6],
      "same entity override",
    );
  });
});

Deno.test("per-side channel gain clamps at 255", () => {
  assertEqual(snd_dma.SND_ChannelGain(510), 1, "hard-panned side");
  assertEqual(snd_dma.SND_ChannelGain(255), 1, "full volume");
  assertEqual(snd_dma.SND_ChannelGain(0), 0, "silent side");
  assertEqual(snd_dma.SND_ChannelGain(-3), 0, "negative");
});

Deno.test("volume defaults to id's 0.7 (snd_dma.c)", () => {
  assertEqual(sound.volume.string, "0.7", "volume string");
  assertEqual(sound.volume.value, 0.7, "volume value");
});

Deno.test("sprintf truncates %i/%d and supports %x", () => {
  assertEqual(console_.sprintf("%i", -2.7), "-2", "%i negative");
  assertEqual(console_.sprintf("%d", 2.7), "2", "%d positive");
  assertEqual(console_.sprintf("%i", -0.5), "0", "%i toward zero");
  assertEqual(console_.sprintf("%x", 255), "ff", "%x");
  assertEqual(console_.sprintf("%X", 48879), "BEEF", "%X");
  assertEqual(console_.sprintf("%04x", 10), "000a", "%04x");
  assertEqual(console_.sprintf("%x", -1), "ffffffff", "%x negative");
});

Deno.test("sprintf handles literals, flags, width, precision, and all specifiers", () => {
  assertEqual(console_.sprintf("plain text"), "plain text", "no specifiers");
  assertEqual(console_.sprintf("trailing %"), "trailing %", "trailing %");
  assertEqual(
    console_.sprintf("a=%s b=%d c=%.2f%%", "hi", 7, 3.14159),
    "a=hi b=7 c=3.14%",
    "multi-span literals and %%",
  );
  assertEqual(console_.sprintf("%-5s|", "ab"), "ab   |", "left align string");
  assertEqual(console_.sprintf("%5s|", "ab"), "   ab|", "right align string");
  assertEqual(console_.sprintf("%.3s", "abcdef"), "abc", "string precision");
  assertEqual(console_.sprintf("%s", null), "", "null string arg");
  assertEqual(
    console_.sprintf("%+d % d", 5, 5),
    "+5  5",
    "plus and space flags",
  );
  assertEqual(console_.sprintf("%05d", -42), "-0042", "zero-pad negative");
  assertEqual(console_.sprintf("%#x", 15), "f", "# flag ignored");
  assertEqual(console_.sprintf("%u", -1), "4294967295", "%u unsigned");
  assertEqual(console_.sprintf("%c", 65), "A", "%c char");
  assertEqual(console_.sprintf("%+06.1f", 2.5), "00+2.5", "float flags/width");
  assertEqual(console_.sprintf("%f", Number.NaN), "0.000000", "NaN float");
  assertEqual(console_.sprintf("%d", Number.NaN), "0", "NaN int");
  assertEqual(console_.sprintf("%q", 1), "q", "unknown specifier");
});

Deno.test("messagemode2 sets team_message, messagemode clears it", () => {
  console_.Con_MessageMode2_f();
  assertEqual(key_state.key_dest, keys.key_message, "messagemode2 key_dest");
  assertEqual(key_state.team_message, true, "messagemode2 team_message");

  console_.Con_MessageMode_f();
  assertEqual(key_state.team_message, false, "messagemode team_message");

  key_state.key_dest = keys.key_game;
});

Deno.test("Con_ToggleConsole_f resets key_linepos", () => {
  console_.Con_SetExternals({ cls: { state: 2, signon: 0 } }); // ca_connected
  key_state.key_dest = keys.key_console;
  key_lines[key_state.edit_line][1] = 104;
  key_lines[key_state.edit_line][2] = 105;
  key_state.key_linepos = 3;

  console_.Con_ToggleConsole_f();

  assertEqual(key_state.key_dest, keys.key_game, "key_dest");
  assertEqual(key_lines[key_state.edit_line][1], 0, "line cleared");
  assertEqual(key_state.key_linepos, 1, "key_linepos");
});

Deno.test("chat input draws a blinking cursor", () => {
  let drawn = [];
  let now = 0;
  console_.Con_SetExternals({
    getRealtime: () => now,
    Draw_Character: (x, _y, num) => drawn.push([x, num]),
    Draw_String: () => {},
  });
  key_state.key_dest = keys.key_message;
  // empty chat buffer: cursor right after "say:" at column 5
  const cursorAt = (time) => {
    now = time;
    drawn = [];
    console_.Con_DrawNotify();
    const cursor = drawn.find(([x]) => x === 5 << 3);
    if (cursor === undefined) throw new Error("no cursor drawn at " + time);
    return cursor[1];
  };
  try {
    // con_cursorspeed 4: a quarter second on, a quarter off
    assertEqual(cursorAt(0), 10, "cursor glyph");
    assertEqual(cursorAt(0.25), 11, "blinked");
    assertEqual(cursorAt(0.5), 10, "back");
  } finally {
    key_state.key_dest = keys.key_game;
    // the module's own defaults: time 0, nothing drawn
    console_.Con_SetExternals({
      getRealtime: () => 0,
      Draw_Character: () => {},
      Draw_String: () => {},
    });
  }
});

function sbarDraws(num, digits) {
  const pics = [];
  for (let i = 0; i < 11; i++) pics.push({ frame: i });

  const drawn = [];
  TC_BindClient({
    Draw_PicFromWad: (name) => {
      const m = /^num_(\d|minus)$/.exec(name);
      if (!m) return { name };
      return m[1] === "minus" ? pics[10] : pics[Number(m[1])];
    },
    Draw_Pic: (x, _y, pic) => drawn.push([x, pic.frame]),
  });
  const restoreCl = TC_Set(cl, { gametype: 1 }); // GAME_DEATHMATCH: no centring offset
  sbar.Sbar_Init();

  // Sbar_DrawPic reads the virtual screen size, which reads devicePixelRatio
  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };

  try {
    sbar.Sbar_DrawNum(24, 0, num, digits, 0);
  } finally {
    if (!hadWindow) delete globalThis.window;
    restoreCl();
    TC_BindClient();
  }

  return drawn;
}

Deno.test("Sbar_DrawNum keeps the rightmost digits", () => {
  const drawn = sbarDraws(1234, 3);
  assertEqual(
    JSON.stringify(drawn),
    JSON.stringify([[24, 2], [48, 3], [72, 4]]),
    "1234 in 3 digits",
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
  gl_screen.SCR_Init();
  cvar.Cvar_Set("viewsize", "100");

  cmd.Cmd_ExecuteString("sizeup");
  assertEqual(gl_screen.scr_viewsize.value, 110, "sizeup value");
  assertEqual(Number(gl_screen.scr_viewsize.string), 110, "sizeup string");

  cmd.Cmd_ExecuteString("sizedown");
  cmd.Cmd_ExecuteString("sizedown");
  assertEqual(Number(gl_screen.scr_viewsize.string), 90, "sizedown string");

  cvar.Cvar_Set("viewsize", "100");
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
  menu.M_Init();
  const restore = serverActive();
  try {
    // answer no: nothing happens, menu stays up
    cmd.Cmd_ExecuteString("menu_singleplayer");
    menu.M_Keydown(keys.K_ENTER);
    assertEqual(keys.Key_ModalActive(), true, "dialog shown");
    keys.Key_Event(97, true); // 'a' is ignored
    keys.Key_Event(97, false);
    assertEqual(keys.Key_ModalActive(), true, "still waiting");
    keys.Key_Event(110, true); // 'n'
    keys.Key_Event(110, false);
    assertEqual(keys.Key_ModalActive(), false, "dialog closed");
    cmd.Cbuf_Execute();
    assertEqual(issued.length, 0, "no new game on n");
    assertEqual(key_state.key_dest, keys.key_menu, "menu still up");

    // answer yes: the new game starts
    menu.M_Keydown(keys.K_ENTER);
    keys.Key_Event(121, true); // 'y'
    keys.Key_Event(121, false);
    cmd.Cbuf_Execute();
    assertEqual(issued.join(","), "disconnect,maxplayers,map", "new game on y");
    assertEqual(key_state.key_dest, keys.key_game, "back in game");
  } finally {
    restore();
  }
});

Deno.test("Escape cancels the New Game confirmation", () => {
  issued.length = 0;

  menu.M_Init();
  const restore = serverActive();
  try {
    cmd.Cmd_ExecuteString("menu_singleplayer");
    menu.M_Keydown(keys.K_ENTER);
    keys.Key_Event(keys.K_ESCAPE, true);
    keys.Key_Event(keys.K_ESCAPE, false);
    cmd.Cbuf_Execute();
    assertEqual(keys.Key_ModalActive(), false, "dialog closed");
    assertEqual(issued.length, 0, "no new game on escape");
    assertEqual(key_state.key_dest, keys.key_menu, "menu still up");
  } finally {
    restore();
  }
});

// Taps at the YES / NO choices, on an element the size of _vid. The New Game
// text is two lines, so its choice row starts a blank line under them.
function modalChoiceY() {
  return Math.floor(draw.Draw_GetVirtualHeight() * 0.35) + 2 * 8 + 8 + 4;
}

function tapModal(dx) {
  const w = draw.Draw_GetVirtualWidth();
  const h = draw.Draw_GetVirtualHeight();
  menu.M_TouchInput((w >> 1) + dx, modalChoiceY(), w, h);
}

function tapQuit(vx, vy) {
  const w = draw.Draw_GetVirtualWidth();
  const h = draw.Draw_GetVirtualHeight();
  menu.M_TouchInput(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
}

function withNewGameMenu(fn) {
  issued.length = 0;

  // menu.ts reads the time from host_timing.realtime
  const clock = {
    get now() {
      return host_timing.realtime;
    },
    set now(v) {
      host_timing.realtime = v;
    },
  };
  menu.M_Init();
  const restore = serverActive();
  const restoreTime = TC_Set(host_timing, { realtime: 10 });

  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };

  try {
    fn(clock);
  } finally {
    if (keys.Key_ModalActive()) {
      keys.Key_Event(keys.K_ESCAPE, true);
      keys.Key_Event(keys.K_ESCAPE, false);
    }

    if (!hadWindow) delete globalThis.window;
    restoreTime();
    restore();
  }
}

Deno.test("touch answers the dialog on YES or NO, but not straight after it opens", () => {
  withNewGameMenu((clock) => {
    cmd.Cmd_ExecuteString("menu_singleplayer");
    menu.M_Keydown(keys.K_ENTER);

    clock.now += 0.1; // second click of a double click
    tapModal(-30);
    assertEqual(keys.Key_ModalActive(), true, "early tap ignored");

    clock.now += 1;
    const w = draw.Draw_GetVirtualWidth();
    const h = draw.Draw_GetVirtualHeight();
    menu.M_TouchInput(w >> 1, 2, w, h); // top of the screen
    menu.M_TouchInput(w >> 1, h - 2, w, h); // bottom
    tapModal(-100); // left of YES
    assertEqual(
      keys.Key_ModalActive(),
      true,
      "taps away from the choices ignored",
    );

    tapModal(20); // NO
    cmd.Cbuf_Execute();
    assertEqual(keys.Key_ModalActive(), false, "NO tap answers");
    assertEqual(issued.length, 0, "no new game on NO");

    menu.M_Keydown(keys.K_ENTER);
    clock.now += 1;
    tapModal(-30); // YES
    cmd.Cbuf_Execute();
    assertEqual(keys.Key_ModalActive(), false, "YES tap answers");
    assertEqual(
      issued.join(","),
      "disconnect,maxplayers,map",
      "new game on YES",
    );
  });
});

Deno.test("arrows and Enter (gamepad d-pad and A) answer the dialog", () => {
  withNewGameMenu(() => {
    cmd.Cmd_ExecuteString("menu_singleplayer");

    // The Enter that opens it, its autorepeat and its key-up don't answer;
    // a fresh Enter takes the choice, which starts on NO
    keys.Key_Event(keys.K_ENTER, true);
    assertEqual(keys.Key_ModalActive(), true, "dialog shown");
    assertEqual(keys.Key_ModalYes(), false, "starts on NO");
    keys.Key_Event(keys.K_ENTER, true); // autorepeat
    keys.Key_Event(keys.K_ENTER, false);
    assertEqual(keys.Key_ModalActive(), true, "opening Enter did not answer");
    keys.Key_Event(keys.K_ENTER, true);
    keys.Key_Event(keys.K_ENTER, false);
    cmd.Cbuf_Execute();
    assertEqual(keys.Key_ModalActive(), false, "Enter answers");
    assertEqual(issued.length, 0, "NO by default");
    assertEqual(key_state.key_dest, keys.key_menu, "menu still up");

    // An arrow moves the choice to YES, Enter takes it
    keys.Key_Event(keys.K_ENTER, true);
    keys.Key_Event(keys.K_ENTER, false);
    assertEqual(keys.Key_ModalYes(), false, "NO again on reopening");
    keys.Key_Event(keys.K_RIGHTARROW, true);
    keys.Key_Event(keys.K_RIGHTARROW, true); // autorepeat: no second move
    keys.Key_Event(keys.K_RIGHTARROW, false);
    assertEqual(keys.Key_ModalYes(), true, "arrow selects YES");
    assertEqual(keys.Key_ModalActive(), true, "arrows do not answer");
    keys.Key_Event(keys.K_ENTER, true);
    keys.Key_Event(keys.K_ENTER, false);
    cmd.Cbuf_Execute();
    assertEqual(keys.Key_ModalActive(), false, "Enter answers YES");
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
    cmd.Cmd_ExecuteString("menu_quit");
    assertEqual(menu_state.m_state, menu.m_quit, "quit menu up");
    menu.M_Keydown(keys.K_ENTER);
    cmd.Cbuf_Execute();
    assertEqual(menu_state.m_state, menu.m_main, "NO: main menu");
    assertEqual(issued.length, 0, "NO: no disconnect");

    // An arrow selects YES: Enter disconnects and shows the main menu
    cmd.Cmd_ExecuteString("menu_quit");
    menu.M_Keydown(keys.K_DOWNARROW);
    menu.M_Keydown(keys.K_ENTER);
    cmd.Cbuf_Execute();
    assertEqual(issued.join(","), "disconnect", "YES disconnects");
    assertEqual(menu_state.m_state, menu.m_main, "YES: main menu");
    assertEqual(key_state.key_dest, keys.key_menu, "menu still up");

    // 'y' answers yes and 'n' no, as in C
    issued.length = 0;
    cmd.Cmd_ExecuteString("menu_quit");
    menu.M_Keydown(110);
    cmd.Cbuf_Execute();
    assertEqual(issued.length, 0, "n: no disconnect");
    cmd.Cmd_ExecuteString("menu_quit");
    menu.M_Keydown(89); // 'Y'
    cmd.Cbuf_Execute();
    assertEqual(issued.join(","), "disconnect", "Y disconnects");

    // Touch: early taps and taps away from the choices do nothing
    issued.length = 0;
    cmd.Cmd_ExecuteString("menu_quit");
    clock.now += 0.1;
    tapQuit(130, 112); // YES, too soon
    assertEqual(menu_state.m_state, menu.m_quit, "early tap ignored");
    clock.now += 1;
    tapQuit(160, 20); // top half
    tapQuit(160, 180); // bottom half
    assertEqual(
      menu_state.m_state,
      menu.m_quit,
      "taps away from the choices ignored",
    );
    tapQuit(180, 112); // NO
    cmd.Cbuf_Execute();
    assertEqual(menu_state.m_state, menu.m_main, "NO tap: main menu");
    assertEqual(issued.length, 0, "NO tap: no disconnect");

    cmd.Cmd_ExecuteString("menu_quit");
    clock.now += 1;
    tapQuit(130, 112); // YES
    cmd.Cbuf_Execute();
    assertEqual(issued.join(","), "disconnect", "YES tap disconnects");
  });
});

Deno.test("yes/no prompts: the mouse selects YES or NO, the wheel does not", () => {
  const oldMouse = menu.ui_mouse.value;
  menu.ui_mouse.value = 1;

  try {
    withNewGameMenu((clock) => {
      const w = draw.Draw_GetVirtualWidth();
      const h = draw.Draw_GetVirtualHeight();
      const moveQuit = (vx, vy) =>
        menu.M_Mousemove(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);

      // Quit menu: hovering YES selects it, the wheel doesn't toggle it
      cmd.Cmd_ExecuteString("menu_quit");
      menu.M_Keydown(keys.K_MWHEELDOWN);
      menu.M_Keydown(keys.K_ENTER);
      cmd.Cbuf_Execute();
      assertEqual(issued.length, 0, "wheel left NO selected");

      cmd.Cmd_ExecuteString("menu_quit");
      moveQuit(130, 112); // YES
      menu.M_Keydown(keys.K_ENTER);
      cmd.Cbuf_Execute();
      assertEqual(issued.join(","), "disconnect", "hovered YES taken");

      // SCR_ModalMessage: hovering moves the choice both ways
      issued.length = 0;
      cmd.Cmd_ExecuteString("menu_singleplayer");
      menu.M_Keydown(keys.K_ENTER);
      clock.now += 1;
      menu.M_Mousemove((w >> 1) - 30, modalChoiceY(), w, h);
      assertEqual(keys.Key_ModalYes(), true, "hover YES");
      menu.M_Mousemove((w >> 1) + 20, modalChoiceY(), w, h);
      assertEqual(keys.Key_ModalYes(), false, "hover NO");
      menu.M_Mousemove((w >> 1) - 30, 2, w, h);
      assertEqual(
        keys.Key_ModalYes(),
        false,
        "hover elsewhere keeps the choice",
      );
    });
  } finally {
    menu.ui_mouse.value = oldMouse;
  }
});

Deno.test("quit YES on the title screen leaves the demo loop alone", () => {
  withNewGameMenu(() => {
    const restore = TC_Set(cls, { demonum: -1, demoplayback: true });
    const restoreSv = TC_Set(sv, { active: false });
    try {
      cmd.Cmd_ExecuteString("menu_quit");
      menu.M_Keydown(121); // 'y'
      cmd.Cbuf_Execute();
      assertEqual(issued.length, 0, "no disconnect during the demo");
      assertEqual(menu_state.m_state, menu.m_main, "main menu");

      cls.demoplayback = false; // a client in a remote game
      cmd.Cmd_ExecuteString("menu_quit");
      menu.M_Keydown(121);
      cmd.Cbuf_Execute();
      assertEqual(issued.join(","), "disconnect", "remote game: disconnect");
    } finally {
      restoreSv();
      restore();
    }
  });
});

Deno.test("the Options menu has a CD Music Volume slider", () => {
  menu.M_Init();
  if (cvar.Cvar_FindVar("bgmvolume") === null) {
    cvar.Cvar_RegisterVariable(sound.bgmvolume);
  }
  const old = sound.bgmvolume.string;
  try {
    cvar.Cvar_Set("bgmvolume", "0.5");

    cmd.Cmd_ExecuteString("menu_options");
    for (let i = 0; i < 7; i++) {
      menu.M_Keydown(keys.K_DOWNARROW);
    }
    menu.M_Keydown(keys.K_RIGHTARROW);
    assertEqual(Math.round(sound.bgmvolume.value * 10), 6, "bgmvolume up");
    menu.M_Keydown(keys.K_LEFTARROW);
    menu.M_Keydown(keys.K_LEFTARROW);
    assertEqual(Math.round(sound.bgmvolume.value * 10), 4, "bgmvolume down");
  } finally {
    menu.M_Keydown(keys.K_ESCAPE);
    cvar.Cvar_Set("bgmvolume", old);
  }
});

Deno.test("the Keys menu refuses to bind backtick", () => {
  const oldBindings = keybindings.slice();

  try {
    menu.M_Init();
    keybindings.fill(null);

    cmd.Cmd_ExecuteString("menu_keys");
    menu.M_Keydown(keys.K_ENTER);
    menu.M_Keydown(96); // '`'
    cmd.Cbuf_Execute();
    assertEqual(keybindings[96], null, "backtick unbound");
  } finally {
    keybindings.splice(0, keybindings.length, ...oldBindings);
  }
});
