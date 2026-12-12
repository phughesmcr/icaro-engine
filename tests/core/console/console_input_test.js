// Console input, scrolling and the console scale.
import { assert, assertEqual } from "../../support/assert.js";
import { createKeyState, keyState } from "../../../src/core/keys/key_state.ts";
import { conState } from "../../../src/core/console/con_state.ts";
import { gameClientState } from "../../../src/core/game/game_client.ts";
import { defaultViewportHeightCss } from "../../../src/core/console/con_draw.ts";
import { ConsoleSystem } from "../../../src/core/console/console_system.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const keys = await import("../../../src/core/keys/keys.ts");
const inputPort = await import("../../../src/platform/ports/input_port.ts");
const { K_CTRL, K_INS, K_SHIFT, K_SPACE } = await import(
  "../../../src/platform/ports/input_port.ts"
);
const {
  CMDLINES,
  keyKeynumToString,
  keyLines,
  keyLineString,
  keyStringToKeynum,
  keybindings,
  MAXCMDLINE,
} = await import("../../../src/core/keys/key_tables.ts");
const { KeyBindings } = await import("../../../src/core/keys/key_bindings.ts");
const { KeySystem } = await import("../../../src/core/keys/key_system.ts");
const con = await import("../../../src/core/console/console.ts");
const { ConsoleBuffer } = await import(
  "../../../src/core/console/con_buffer.ts"
);
const { sprintf } = await import("../../../src/core/console/sprintf.ts");
const { TabCompleter } = await import("../../../src/core/console/con_tab.ts");
const { comAddPack, comListFiles } = await import(
  "../../../src/core/pak/pak.ts"
);
globalThis.window = { devicePixelRatio: 1 };
const scr = await import("../../../src/core/draw/gl_screen.ts");
const draw = await import("../../../src/core/draw/gl_draw.ts");
cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
con.conInit();
keys.keySetExternals({
  scr_conscale: scr.scr_conscale,
  drawGetVirtualHeight: draw.drawGetVirtualHeight,
  drawSetCanvasScale: draw.drawSetCanvasScale,
});
con.conSetExternals({
  drawGetVirtualWidth: draw.drawGetVirtualWidth,
  drawGetVirtualHeight: draw.drawGetVirtualHeight,
});

const {
  K_ENTER,
  K_TAB,
  K_BACKSPACE,
  K_DEL,
  K_HOME,
  K_END,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  K_DOWNARROW,
} = await import(
  "../../../src/platform/ports/input_port.ts"
);

cmd.cbufInit();

cmd.cmdInit();

keys.keySetHistoryStorage(null);

keys.keyInit();

keys.keySetExternals({ cls: { state: 2, demoplayback: false, signon: 0 } });

// no scrUpdateScreen on Enter
globalThis.window = { devicePixelRatio: 1 };

// gl_draw.ts sizes the console from it
con.conInit();

// Console output, read back by drawing the console
const drawn = new Map();

con.conSetExternals({
  drawCharacter: (x, y, c) => {
    const row = drawn.get(y) ?? [];
    row[(x >> 3) - 1] = c;
    drawn.set(y, row);
  },
  getRealtime: () => 0,
});

function consoleText() {
  drawn.clear();
  con.conDrawConsole(8 * 200, false);
  const rows = [...drawn.keys()].sort((a, b) => a - b);
  return rows.map((y) =>
    String.fromCharCode(...drawn.get(y).map((c) => c ?? 32)).trimEnd()
  ).join("\n");
}

function press(key) {
  keys.keyEvent(key, true);
  keys.keyEvent(key, false);
}

function withKey(mod, key) {
  keys.keyEvent(mod, true);
  press(key);
  keys.keyEvent(mod, false);
}

function type(text) {
  for (let i = 0; i < text.length; i++) {
    press(text.charCodeAt(i));
  }
}

// the edit line without the prompt
function line() {
  return keyLineString(keyLines[keyState.editLine], 1);
}

// the edit line with '|' at the cursor
function lineWithCursor() {
  const s = line();
  const pos = keyState.keyLinePos - 1;
  return s.substring(0, pos) + "|" + s.substring(pos);
}

function reset() {
  keys.keySetHistoryStorage(null);
  keys.historyInit();
  keyState.keyDest = inputPort.key_console;
  cmd.cbufInit();
  if (keyState.keyInsert === 0) press(K_INS);
}

function submit(text) {
  type(text);
  press(K_ENTER);
}

Deno.test("console: typing in the middle of the line inserts at the cursor", () => {
  reset();
  type("conect");
  assertEqual(lineWithCursor(), "conect|", "typed");
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  assertEqual(lineWithCursor(), "con|ect", "left");
  type("n");
  assertEqual(lineWithCursor(), "conn|ect", "inserted");
  press(K_RIGHTARROW);
  assertEqual(lineWithCursor(), "conne|ct", "right");
  press(K_HOME);
  assertEqual(lineWithCursor(), "|connect", "home");
  press(K_END);
  assertEqual(lineWithCursor(), "connect|", "end");
});

Deno.test("console: Backspace and Delete edit at the cursor", () => {
  reset();
  type("mapp e1m1");
  press(K_HOME);
  press(K_RIGHTARROW);
  press(K_RIGHTARROW);
  press(K_RIGHTARROW);
  press(K_DEL);
  assertEqual(lineWithCursor(), "map| e1m1", "delete");
  press(K_BACKSPACE);
  assertEqual(lineWithCursor(), "ma| e1m1", "backspace");
  press(K_HOME);
  press(K_BACKSPACE);
  assertEqual(
    lineWithCursor(),
    "|ma e1m1",
    "backspace at the start does nothing",
  );
  press(K_END);
  press(K_DEL);
  assertEqual(lineWithCursor(), "ma e1m1|", "delete at the end does nothing");
});

Deno.test("console: Ctrl+arrows jump words, Ctrl+Backspace and Ctrl+Delete delete them", () => {
  reset();
  type('bind x "say hi"');
  withKey(K_CTRL, K_LEFTARROW);
  assertEqual(lineWithCursor(), 'bind x "say |hi"', "ctrl+left");
  withKey(K_CTRL, K_LEFTARROW);
  assertEqual(lineWithCursor(), 'bind x |"say hi"', "ctrl+left again");
  withKey(K_CTRL, K_RIGHTARROW);
  assertEqual(lineWithCursor(), 'bind x "say |hi"', "ctrl+right");
  withKey(K_CTRL, K_BACKSPACE);
  assertEqual(lineWithCursor(), 'bind x |hi"', "ctrl+backspace");
  press(K_HOME);
  withKey(K_CTRL, K_DEL);
  assertEqual(lineWithCursor(), '|x hi"', "ctrl+delete");
});

Deno.test("console: Insert toggles overwrite mode", () => {
  reset();
  type("fov 90");
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  press(K_INS);
  assertEqual(keyState.keyInsert, 0, "overwrite mode");
  type("11");
  assertEqual(lineWithCursor(), "fov 11|", "overwritten");
  type("0");
  assertEqual(lineWithCursor(), "fov 110|", "appends at the end");
  press(K_INS);
  assertEqual(keyState.keyInsert, 1, "insert mode");
});

Deno.test("console: Ctrl chords type nothing, Ctrl+C clears the line", () => {
  reset();
  type("say hi");
  withKey(K_CTRL, 97); // Ctrl+A
  assertEqual(line(), "say hi", "ctrl+a typed nothing");
  withKey(K_CTRL, 99); // Ctrl+C
  assertEqual(lineWithCursor(), "|", "ctrl+c cleared the line");
});

Deno.test("console: held editing keys autorepeat, other keys do not", () => {
  reset();
  type("abcd");
  keys.keyEvent(K_LEFTARROW, true);
  keys.keyEvent(K_LEFTARROW, true); // browser autorepeat
  keys.keyEvent(K_LEFTARROW, true);
  keys.keyEvent(K_LEFTARROW, false);
  assertEqual(lineWithCursor(), "a|bcd", "left repeated");

  // in the game, repeats are still dropped
  keyState.keyDest = inputPort.key_game;
  let runs = 0;
  cmd.cmdAddCommand("repeat_probe", () => runs++);
  keys.keySetBinding(113, "repeat_probe"); // 'q'
  keys.keyEvent(113, true);
  keys.keyEvent(113, true);
  keys.keyEvent(113, false);
  cmd.cbufExecute();
  assertEqual(runs, 1, "game key ran once");
  keys.keySetBinding(113, "");

  // a forced-up console (no map loaded) still edits with key_game
  reset();
  type("abcd");
  keyState.keyDest = inputPort.key_game;
  conState.conForcedUp = true;
  try {
    keys.keyEvent(K_LEFTARROW, true);
    keys.keyEvent(K_LEFTARROW, true);
    keys.keyEvent(K_LEFTARROW, false);
    assertEqual(lineWithCursor(), "ab|cd", "left repeated with con_forcedup");
  } finally {
    conState.conForcedUp = false;
  }
});

Deno.test("console: Up/Down walk the history of entered lines", () => {
  reset();
  submit("first");
  submit("second");
  submit("second"); // repeated: stored once
  type("draft");

  press(K_UPARROW);
  assertEqual(lineWithCursor(), "second|", "up 1");
  press(K_UPARROW);
  assertEqual(lineWithCursor(), "first|", "up 2");
  press(K_UPARROW);
  assertEqual(lineWithCursor(), "first|", "up stops at the oldest");
  press(K_DOWNARROW);
  assertEqual(lineWithCursor(), "second|", "down 1");
  // vanilla left the recalled command in the buffer here
  press(K_DOWNARROW);
  assertEqual(lineWithCursor(), "draft|", "down back to the line being typed");
  press(K_DOWNARROW);
  assertEqual(lineWithCursor(), "draft|", "down at the bottom does nothing");

  // Right at the end of the line copies from the previous command
  press(K_ENTER);
  type("dr");
  press(K_RIGHTARROW);
  assertEqual(lineWithCursor(), "dra|", "right copies a character");
});

Deno.test("console: Enter adds the line to the command buffer", () => {
  reset();
  const ran = [];
  cmd.cmdAddCommand("enter_probe", () => ran.push(cmd.cmdArgv(1)));
  type("enter_probe ok");
  press(K_LEFTARROW); // the whole line runs, wherever the cursor is
  press(K_ENTER);
  cmd.cbufExecute();
  assertEqual(ran.join(), "ok", "ran");
  assertEqual(lineWithCursor(), "|", "new empty line");
});

Deno.test("console: history is saved to storage and loaded back", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, v),
  };

  reset();
  keys.keySetHistoryStorage(storage);
  submit("connect https://example.com:4433");
  press(K_ENTER); // empty lines aren't saved, nor do they hide later ones
  submit("map e1m1");
  assertEqual(
    store.get("quake_history"),
    "connect https://example.com:4433\nmap e1m1\n",
    "saved",
  );

  keys.historyInit();
  assertEqual(lineWithCursor(), "|", "fresh line after load");
  press(K_UPARROW);
  assertEqual(line(), "map e1m1", "newest");
  press(K_UPARROW);
  assertEqual(line(), "connect https://example.com:4433", "oldest");

  // a broken store is ignored
  keys.keySetHistoryStorage({
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  });
  keys.historyInit();
  submit("echo still works");
  assertEqual(lineWithCursor(), "|", "enter with a failing store");
});

Deno.test("console: history storage is off under Deno unless a store is set", () => {
  const original = globalThis.localStorage;
  let touched = false;
  const fake = {
    getItem() {
      touched = true;
      return null;
    },
    setItem() {
      touched = true;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: fake,
    configurable: true,
    writable: true,
  });

  try {
    reset();
    keys.keySetHistoryStorage(undefined); // the default: localStorage, but not under Deno
    keys.historyInit();
    submit("echo not saved");
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: original,
      configurable: true,
      writable: true,
    });
    keys.keySetHistoryStorage(null);
  }

  assertEqual(touched, false, "localStorage untouched");
});

Deno.test("console: pasted text goes in at the cursor, up to the first line break", () => {
  reset();
  type("connect ");
  keys.pasteToConsole("https://example.com:4433/room\nquit\n");
  assertEqual(
    lineWithCursor(),
    "connect https://example.com:4433/room|",
    "pasted first line",
  );

  press(K_HOME);
  keys.pasteToConsole("\tsayé ");
  assertEqual(
    lineWithCursor(),
    " say |connect https://example.com:4433/room",
    "tab to space, non-ASCII dropped",
  );

  // cut to the line length
  reset();
  keys.pasteToConsole("x".repeat(400));
  assertEqual(line().length, MAXCMDLINE - 2, "filled to the limit");
  keys.pasteToConsole("y");
  assertEqual(line().length, MAXCMDLINE - 2, "full line takes no more");

  reset();
  type("ab");
  press(K_LEFTARROW);
  keys.pasteToConsole("z".repeat(300));
  assertEqual(
    line().length,
    MAXCMDLINE - 2,
    "mid-line paste cut to the limit",
  );
  assertEqual(line().substring(0, 2), "az", "inserted after the cursor");
});

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

async function withNavigator(clipboard, fn) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard: clipboard },
    configurable: true,
    writable: true,
  });
  try {
    await fn();
  } finally {
    if (desc) Object.defineProperty(globalThis, "navigator", desc);
    else delete globalThis.navigator;
  }
}

Deno.test("console: Ctrl+V reads the clipboard when no paste event comes", async () => {
  reset();
  let reads = 0;
  await withNavigator({
    readText: () => {
      reads++;
      return Promise.resolve("connect wt://host\r\n");
    },
  }, async () => {
    type("x");
    press(K_LEFTARROW);
    withKey(K_CTRL, 118); // Ctrl+V
    assertEqual(line(), "x", "no v typed");
    await tick();
    assertEqual(reads, 1, "readText called");
    assertEqual(
      lineWithCursor(),
      "connect wt://host|x",
      "pasted at the cursor",
    );

    // Shift+Ins too
    keys.keyEvent(K_SHIFT, true);
    press(K_INS);
    keys.keyEvent(K_SHIFT, false);
    await tick();
    assertEqual(reads, 2, "shift+ins read the clipboard");
    assertEqual(keyState.keyInsert, 1, "shift+ins did not toggle insert");
  });
});

Deno.test("console: a refused clipboard read pastes nothing and throws nothing", async () => {
  reset();
  await withNavigator({
    readText: () =>
      Promise.reject(new DOMException("denied", "NotAllowedError")),
  }, async () => {
    withKey(K_CTRL, 118);
    await tick();
    assertEqual(lineWithCursor(), "|", "nothing pasted");
  });

  await withNavigator({
    readText: () => {
      throw new Error("no");
    },
  }, async () => {
    withKey(K_CTRL, 118);
    await tick();
    assertEqual(lineWithCursor(), "|", "nothing pasted on a throw");
  });

  await withNavigator(undefined, async () => {
    withKey(K_CTRL, 118);
    await tick();
    assertEqual(lineWithCursor(), "|", "no clipboard API");
  });
});

Deno.test("console: the browser paste event pastes, and Ctrl+V then skips readText", async () => {
  const listeners = {};
  const fakeDocument = {
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
  };
  const hadDocument = "document" in globalThis;
  const oldDocument = globalThis.document;
  globalThis.document = fakeDocument;

  function pasteEvent(text, target) {
    let prevented = false;
    listeners.paste({
      target: target,
      clipboardData: { getData: (kind) => kind === "text/plain" ? text : "" },
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  }

  try {
    keys.keyInit(); // installs the listener on this document
    reset();
    if (typeof listeners.paste !== "function") {
      throw new Error("no paste listener");
    }

    // Cmd+V: in_web.ts doesn't pass it on, only the paste event arrives
    assertEqual(
      pasteEvent("connect a", { tagName: "CANVAS" }),
      true,
      "default prevented",
    );
    assertEqual(line(), "connect a", "pasted from the event");

    // Ctrl+V: the key and then the event; readText isn't needed
    let reads = 0;
    await withNavigator({
      readText: () => {
        reads++;
        return Promise.resolve("WRONG");
      },
    }, async () => {
      withKey(K_CTRL, 118);
      pasteEvent("b", { tagName: "BODY" });
      await tick();
    });
    assertEqual(reads, 0, "readText skipped");
    assertEqual(line(), "connect ab", "pasted once");

    // text fields and other key destinations are left alone
    assertEqual(pasteEvent("c", { tagName: "INPUT" }), false, "input field");
    keyState.keyDest = inputPort.key_menu;
    assertEqual(pasteEvent("c", { tagName: "BODY" }), false, "menu");
    keyState.keyDest = inputPort.key_console;
    assertEqual(line(), "connect ab", "unchanged");
  } finally {
    if (hadDocument) globalThis.document = oldDocument;
    else delete globalThis.document;
  }
});

// Tab completion

let completionSetup = false;

function setupCompletion() {
  if (completionSetup) return;
  completionSetup = true;

  for (
    const name of [
      "map",
      "changelevel",
      "playdemo",
      "zzcmd_alpha",
      "zzcmd_beta",
    ]
  ) {
    cmd.cmdAddCommand(name, () => {});
  }
  cvar.cvarRegisterVariable({ name: "zzcmd_gamma", string: "1", value: 1 });
  const mode = { name: "zzmode", string: "a", value: 0 };
  cvar.cvarRegisterVariable(mode);
  cvar.cvarSetCompletion(mode, (_var, partial) => {
    for (const v of ["linear", "nearest", "next"]) {
      con.conAddToTabList(v, partial, null);
    }
  });
  cmd.cbufAddText('alias zzcmd_delta "echo hi"\n');
  cmd.cbufExecute();

  // a pack with two maps, an item model and a demo
  const files = [
    { name: "maps/zze1m1.bsp", filepos: 0, filelen: 40000 },
    { name: "maps/zze1m2.bsp", filepos: 0, filelen: 40000 },
    { name: "maps/zzb_bh10.bsp", filepos: 0, filelen: 2000 },
    { name: "maps/sub/zze1m9.bsp", filepos: 0, filelen: 40000 },
    { name: "zzdemo1.dem", filepos: 0, filelen: 100 },
  ];
  comAddPack({ files: files, data: new ArrayBuffer(0) });
}

Deno.test("console: Tab lists commands, cvars and aliases and extends to the common prefix", () => {
  setupCompletion();
  reset();
  type("zzc");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_|", "extended to the common prefix");
  const listed = consoleText();
  for (
    const expected of [
      "zzcmd_alpha (command)",
      "zzcmd_beta (command)",
      "zzcmd_gamma (cvar)",
      "zzcmd_delta (alias)",
    ]
  ) {
    if (!listed.includes("   " + expected)) {
      throw new Error("missing from the list: " + expected + "\n" + listed);
    }
  }
  if (listed.indexOf("zzcmd_alpha") > listed.indexOf("zzcmd_beta")) {
    throw new Error("list not sorted");
  }

  // further Tabs cycle, Shift+Tab goes back
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_alpha|", "cycle 1");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_beta|", "cycle 2");
  withKey(K_SHIFT, K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_alpha|", "shift+tab");

  // a single match is completed with a space
  reset();
  type("zzcmd_g");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_gamma |", "single match");

  // matching ignores case
  reset();
  type("ZZCMD_B");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_beta |", "case-insensitive");

  // completes the word at the cursor, keeping the rest of the line
  reset();
  type("echo; zzcmd_g x");
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  press(K_TAB);
  assertEqual(lineWithCursor(), "echo; zzcmd_gamma| x", "mid-line");
});

Deno.test("console: Tab completes map, demo and key names, and cvar values", () => {
  setupCompletion();

  reset();
  type("map zze");
  press(K_TAB);
  assertEqual(
    lineWithCursor(),
    "map zze1m|",
    "maps: common prefix, no item models or subdirectories",
  );
  press(K_TAB);
  assertEqual(lineWithCursor(), "map zze1m1|", "cycled");

  reset();
  type("changelevel zze1m2");
  press(K_TAB);
  assertEqual(lineWithCursor(), "changelevel zze1m2 |", "single map");
  press(K_TAB);
  assertEqual(lineWithCursor(), "changelevel zze1m2 |", "no second argument");

  reset();
  type("playdemo zzd");
  press(K_TAB);
  assertEqual(lineWithCursor(), "playdemo zzdemo1 |", "demo");

  reset();
  type("bind uparr");
  press(K_TAB);
  assertEqual(lineWithCursor(), "bind UPARROW |", "key name");

  reset();
  type("zzmode ne");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzmode ne|", "cvar values: common prefix");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzmode nearest|", "cvar values: cycled");

  reset();
  type("zzcmd_gamma ");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_gamma |", "cvar without completion");
});

Deno.test("console: drawing the input line leaves the line intact", () => {
  reset();
  type("abcdef");
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  const copy = keyLines[keyState.editLine].slice();
  drawn.clear();
  con.conDrawConsole(8 * 10, true);
  const inputRow = drawn.get(8 * 10 - 16);
  assertEqual(String.fromCharCode(...inputRow.slice(0, 7)), "]abcdef", "drawn");
  for (let i = 0; i < copy.length; i++) {
    if (keyLines[keyState.editLine][i] !== copy[i]) {
      throw new Error("line changed at " + i);
    }
  }
  assertEqual(lineWithCursor(), "abcd|ef", "cursor kept");
});

// gl_draw's default video is 640x480: the automatic UI scale is 2 (a
// 240-line screen, 30 text rows); scr_conscale 1 gives 480 lines, 60 rows.
function withConsole(conscale, fn) {
  const oldScale = scr.scr_conscale.value;
  const oldDest = keyState.keyDest;
  try {
    scr.scr_conscale.value = conscale;
    keyState.keyDest = inputPort.key_console;
    conState.conBackscroll = 0;
    fn();
  } finally {
    scr.scr_conscale.value = oldScale;
    keyState.keyDest = oldDest;
    conState.conBackscroll = 0;
    keys.keyEvent(K_CTRL, false);
  }
}

function ctrlHome() {
  keys.keyEvent(K_CTRL, true);
  keys.keyEvent(inputPort.K_HOME, true);
  keys.keyEvent(inputPort.K_HOME, false);
  keys.keyEvent(K_CTRL, false);
}

Deno.test("Ctrl+Home stops at the top on the automatic scale", () => {
  withConsole(0, () => {
    ctrlHome();
    assertEqual(
      conState.conBackscroll,
      conState.conTotalLines - 30 - 1,
      "top",
    );
  });
});

Deno.test("Ctrl+Home and PgUp stop at the top on the console canvas", () => {
  withConsole(1, () => {
    ctrlHome();
    assertEqual(
      conState.conBackscroll,
      conState.conTotalLines - 60 - 1,
      "Ctrl+Home: 60 rows fit",
    );

    keys.keyEvent(inputPort.K_PGUP, true);
    keys.keyEvent(inputPort.K_PGUP, false);
    assertEqual(
      conState.conBackscroll,
      conState.conTotalLines - 60 - 1,
      "PgUp clamps to the same top",
    );
  });
});

Deno.test("Con_CheckResize preserves lines across width shrinks and grows", () => {
  let virtualWidth = 320; // (320 >> 3) - 2 = 38 cols
  con.conSetExternals({ drawGetVirtualWidth: () => virtualWidth });
  try {
    con.conCheckResize();
    assertEqual(conState.conLineWidth, 38, "initial width");
    con.conClearF();
    con.conPrintf("alpha 0123456789abcdefghij\n");
    con.conPrintf("beta line\n");

    // Shrink to 18 columns: (160 >> 3) - 2 = 18
    virtualWidth = 160;
    con.conCheckResize();
    assertEqual(conState.conLineWidth, 18, "shrunk width");
    const shrunk = consoleText();
    assertEqual(
      shrunk.includes("alpha 0123456789ab"),
      true,
      "prefix preserved on shrink: " + shrunk,
    );
    assertEqual(
      shrunk.includes("beta line"),
      true,
      "second line preserved on shrink",
    );

    // Grow to 78 columns: (640 >> 3) - 2 = 78
    virtualWidth = 640;
    con.conCheckResize();
    assertEqual(conState.conLineWidth, 78, "grown width");
    const grown = consoleText();
    assertEqual(
      grown.includes("alpha 0123456789ab"),
      true,
      "line preserved on grow",
    );
    assertEqual(
      grown.includes("beta line"),
      true,
      "second line preserved on grow",
    );
  } finally {
    con.conSetExternals({ drawGetVirtualWidth: draw.drawGetVirtualWidth });
    con.conCheckResize();
  }
});

Deno.test("Con_Clear_f resets the buffer to spaces", () => {
  con.conPrintf("marker before clear\n");
  assertEqual(
    consoleText().includes("marker before clear"),
    true,
    "printed before clear",
  );
  con.conClearF();
  assertEqual(
    consoleText().trim(),
    "",
    "buffer cleared to spaces",
  );
});

Deno.test("Con_SafePrintf suppresses updateScreen and restores its guard on throw", () => {
  const prevClient = gameClientState.client;
  let updates = 0;
  gameClientState.client = {
    updateScreen: () => updates++,
    menuMain: () => {},
    endLoadingPlaque: () => {},
  };
  con.conSetExternals({ cls: { state: 2, signon: 0 } });
  try {
    con.conPrintf("normal print\n");
    assertEqual(updates, 1, "Con_Printf triggers updateScreen before signon");

    con.conSafePrintf("safe print\n");
    assertEqual(updates, 1, "Con_SafePrintf suppresses updateScreen");

    con.conSetAgentHook(() => {
      throw new Error("boom");
    });
    let threw = false;
    try {
      con.conSafePrintf("throwing safe print\n");
    } catch {
      threw = true;
    } finally {
      con.conSetAgentHook(null);
    }
    assertEqual(threw, true, "hook error propagated");

    con.conPrintf("after throw\n");
    assertEqual(
      updates,
      2,
      "guard restored after throw so Con_Printf updates again",
    );
  } finally {
    gameClientState.client = prevClient;
    con.conSetExternals({ cls: { state: 0, signon: 0 } });
  }
});

Deno.test("ConsoleBuffer works as an isolated instance without touching con_state", () => {
  const buf = new ConsoleBuffer();
  const state = {
    conLineWidth: -1,
    conForcedUp: false,
    conTotalLines: 0,
    conBackscroll: 5,
    conVisLines: 0,
    conInitialized: true,
    conNotifyLines: 0,
  };
  let now = 1.5;
  const sounds = [];

  buf.resize(state, 320); // 38 cols
  assertEqual(state.conLineWidth, 38, "width");
  assertEqual(state.conBackscroll, 0, "resize resets backscroll");

  buf.print(state, "\x01hi\n", () => now, (s) => sounds.push(s));
  assertEqual(sounds.length, 1, "talk sound played");
  assertEqual(sounds[0], "misc/talk.wav", "talk wav");

  now = 2.5;
  buf.print(state, "first\rover\n", () => now, null);
  assertEqual(
    buf.dumpText(state),
    "hi\nover\n",
    "dumpText strips color mask and CR replaces the line",
  );

  buf.clear();
  assertEqual(buf.dumpText(state), "", "clear resets buffer");
});

Deno.test("TabCompleter works as an isolated instance for sorting, dedupe and bash prefix", () => {
  const completer = new TabCompleter();
  completer.add("map_zeta", "map", "command");
  completer.add("map_alpha", "MAP", "command");
  completer.add("map_alpha", "map", "command"); // duplicate ignored
  completer.add("other", "map", "command"); // non-match ignored

  assertEqual(completer.tablist.length, 2, "two unique matches");
  assertEqual(completer.tablist[0].name, "map_alpha", "sorted first");
  assertEqual(completer.tablist[1].name, "map_zeta", "sorted second");
  assertEqual(completer.bashSingleMatch, false, "multiple matches");
  assertEqual(completer.bashPartial, "map_", "longest common prefix");

  completer.clearList();
  assertEqual(completer.tablist.length, 0, "cleared");
  assertEqual(completer.bashSingleMatch, true, "singlematch reset");
});

Deno.test("ConsoleBuffer.print matches WinQuake character-by-character word-wrap across edge cases", () => {
  // Reference WinQuake O(N*W) character-by-character print algorithm
  function refPrint(state, buf, txt) {
    state.conBackscroll = 0;
    const lw = state.conLineWidth;
    const total = state.conTotalLines;
    let pos = 0;
    let mask = 0;
    if (txt.charCodeAt(0) === 1 || txt.charCodeAt(0) === 2) {
      mask = 128;
      pos++;
    }
    while (pos < txt.length) {
      const c = txt.charCodeAt(pos);
      let l = 0;
      for (; l < lw; l++) {
        if (pos + l >= txt.length || txt.charCodeAt(pos + l) <= 32) break;
      }
      if (l !== lw && buf.x + l > lw) buf.x = 0;
      pos++;
      if (buf.cr) {
        buf.current--;
        buf.cr = false;
      }
      if (buf.x === 0) {
        buf.x = 0;
        buf.current++;
        const start = (buf.current % total) * lw;
        buf.text.fill(32, start, start + lw);
      }
      if (c === 10) {
        buf.x = 0;
      } else if (c === 13) {
        buf.x = 0;
        buf.cr = true;
      } else {
        buf.text[(buf.current % total) * lw + buf.x] = c | mask;
        buf.x++;
        if (buf.x >= lw) buf.x = 0;
      }
    }
  }

  const samples = [
    "",
    "hello world\n",
    "123456 abcdefghijkl done\n", // word > linewidth starting at x > 0
    "abcdefghij\n", // word === linewidth
    "abcdefghijklmno\n", // word > linewidth at x === 0
    "   leading   spaces   wrap   here   end\n",
    "\x01chat message with a superlongwordthatwraps!\n",
    "\x02colored\roverwritten\n",
    "no trailing newline",
    " continued on same line then superlongword123456\n",
  ];

  for (const vidWidth of [96, 160, 320]) { // linewidths: 10, 18, 38
    const actualBuf = new ConsoleBuffer();
    const actualState = {
      conLineWidth: -1,
      conForcedUp: false,
      conTotalLines: 0,
      conBackscroll: 0,
      conVisLines: 0,
      conInitialized: true,
      conNotifyLines: 0,
    };
    actualBuf.resize(actualState, vidWidth);

    const refBuf = new ConsoleBuffer();
    const refState = {
      conLineWidth: -1,
      conForcedUp: false,
      conTotalLines: 0,
      conBackscroll: 0,
      conVisLines: 0,
      conInitialized: true,
      conNotifyLines: 0,
    };
    refBuf.resize(refState, vidWidth);

    for (const s of samples) {
      actualBuf.print(actualState, s, () => 1, null);
      refPrint(refState, refBuf, s);
      assertEqual(actualBuf.current, refBuf.current, `current w=${vidWidth}`);
      assertEqual(actualBuf.x, refBuf.x, `x w=${vidWidth}`);
      assertEqual(actualBuf.cr, refBuf.cr, `cr w=${vidWidth}`);
      assertEqual(
        actualBuf.dumpText(actualState),
        refBuf.dumpText(refState),
        `dumpText w=${vidWidth} after ${JSON.stringify(s)}`,
      );
      for (let i = 0; i < actualBuf.text.length; i++) {
        if (actualBuf.text[i] !== refBuf.text[i]) {
          throw new Error(
            `byte mismatch at ${i} for w=${vidWidth}: ${
              actualBuf.text[i]
            } !== ${refBuf.text[i]}`,
          );
        }
      }
    }
  }
});

Deno.test("ConsoleBuffer.resize preserves wrapped ring-buffer rows on shrink and grow", () => {
  const buf = new ConsoleBuffer();
  const state = {
    conLineWidth: -1,
    conForcedUp: false,
    conTotalLines: 0,
    conBackscroll: 3,
    conVisLines: 0,
    conInitialized: true,
    conNotifyLines: 0,
  };

  // Uninitialized width (< 1 col) defaults to 38 cols
  buf.resize(state, 0);
  assertEqual(state.conLineWidth, 38, "default width 38");

  // Wrap around the ring buffer past conTotalLines
  for (let i = 0; i < state.conTotalLines + 5; i++) {
    buf.print(
      state,
      `line_${String(i).padStart(4, "0")}_tail\n`,
      () => 1,
      null,
    );
  }
  const lastIdx = state.conTotalLines + 4;
  const lastMarker = `line_${String(lastIdx).padStart(4, "0")}`;

  // Shrink to 12 cols: (112 >> 3) - 2 = 12
  buf.resize(state, 112);
  assertEqual(state.conLineWidth, 12, "shrunk to 12 cols");
  assertEqual(state.conBackscroll, 0, "backscroll reset");
  assertEqual(
    buf.dumpText(state).includes(lastMarker),
    true,
    "wrapped ring row kept on shrink",
  );

  // Grow to 60 cols: (496 >> 3) - 2 = 60
  buf.resize(state, 496);
  assertEqual(state.conLineWidth, 60, "grown to 60 cols");
  assertEqual(
    buf.dumpText(state).includes(lastMarker),
    true,
    "row kept on grow",
  );
});

Deno.test("TabCompleter binary-search maintains sorted unique matches and supports custom sources", () => {
  const printed = [];
  const completer = new TabCompleter({
    findVar: () => null,
    cvars: () => [{ name: "sv_gravity" }, { name: "sv_aim" }],
    commands: () => [{ name: "sv_cmd" }, { name: "sv_aim" }], // duplicate name
    aliases: () => [{ name: "sv_beta" }, { name: "sv_alpha" }],
    listFiles: () => [],
    safePrintf: (fmt) => printed.push(fmt),
  });

  // Direct add ordering, dedupe, and case-insensitive prefix
  for (const name of ["m_d", "m_a", "m_c", "m_b", "m_a", "other"]) {
    completer.add(name, "M_", "command");
  }
  assertEqual(
    completer.tablist.map((t) => t.name).join(","),
    "m_a,m_b,m_c,m_d",
    "sorted and deduped",
  );
  assertEqual(completer.bashPartial, "m_", "common prefix");

  // Injected sources via buildList
  reset();
  type("sv_");
  completer.buildList("SV_");
  assertEqual(
    completer.tablist.map((t) => `${t.name}:${t.type}`).join(","),
    "sv_aim:cvar,sv_alpha:alias,sv_beta:alias,sv_cmd:command,sv_gravity:cvar",
    "custom sources sorted and first-wins deduped",
  );
  assertEqual(completer.bashPartial, "sv_", "custom common prefix");
});

Deno.test("Tab lists matches in Ironwail's columns, limited by con_maxcols", () => {
  let output = "";
  let maxCols = 0;
  const keyLines = [new Uint8Array(256)];
  const state = createKeyState();
  const completer = new TabCompleter({
    commands: () =>
      ["ab", "ac", "ad", "ae", "af", "ag"].map((name) => ({
        name,
      })),
    safePrintf: (fmt, ...args) => output += sprintf(fmt, ...args),
    lineWidth: () => 78,
    maxCols: () => maxCols,
    keyState: state,
    keyLines,
  });
  const listing = () => {
    keyLines[0].set([93, 97, 0]); // "]a"
    completer.reset();
    state.keyLinePos = 2;
    output = "";
    completer.complete();
    return output;
  };

  // "ab (command)" is 12 long: 15 with the indent, columns of 16, four in 78
  const cell = (name) => `   ${name} (command)`;
  const padded = (name) => `${cell(name)} `;
  assertEqual(
    listing(),
    `\n${padded("ab")}${padded("ac")}${padded("ad")}${cell("ae")}\n` +
      `${padded("af")}${cell("ag")}\n\n`,
    "as many as fit",
  );
  maxCols = 2;
  assertEqual(
    listing(),
    `\n${padded("ab")}${cell("ac")}\n${padded("ad")}${cell("ae")}\n` +
      `${padded("af")}${cell("ag")}\n\n`,
    "con_maxcols 2",
  );
});

Deno.test("TabCompleter does not clobber global Cmd_Argc, Cmd_Argv, or Cmd_Args", () => {
  setupCompletion();
  cmd.cmdTokenizeString("outer_cmd first_arg second_arg");
  assertEqual(cmd.cmdArgc(), 3, "initial argc");
  assertEqual(cmd.cmdArgv(0), "outer_cmd", "initial argv(0)");
  assertEqual(cmd.cmdArgv(1), "first_arg", "initial argv(1)");
  assertEqual(cmd.cmdArgs(), "first_arg second_arg", "initial args");

  reset();
  type("map zze");
  const completer = new TabCompleter({
    keyState,
    keyLines,
    keyBindings: keybindings,
    listFiles: comListFiles,
  });
  completer.buildList("zze");
  assertEqual(completer.tablist.length, 2, "buildList found maps");
  assertEqual(cmd.cmdArgc(), 3, "argc preserved after buildList");
  assertEqual(
    cmd.cmdArgv(0),
    "outer_cmd",
    "argv(0) preserved after buildList",
  );
  assertEqual(
    cmd.cmdArgv(2),
    "second_arg",
    "argv(2) preserved after buildList",
  );
  assertEqual(
    cmd.cmdArgs(),
    "first_arg second_arg",
    "args preserved after buildList",
  );

  press(K_TAB);
  assertEqual(lineWithCursor(), "map zze1m|", "complete ran");
  assertEqual(cmd.cmdArgc(), 3, "argc preserved after complete");
  assertEqual(cmd.cmdArgv(0), "outer_cmd", "argv(0) preserved after complete");
  assertEqual(
    cmd.cmdArgs(),
    "first_arg second_arg",
    "args preserved after complete",
  );
});

Deno.test("Con_SetNotifyTop uses injected getViewportHeightCss without touching window", () => {
  let top = -1;
  con.conSetExternals({
    drawCharacter: (_x, y) => {
      if (top < 0 || y < top) top = y;
    },
    drawGetVirtualHeight: () => 240,
    getViewportHeightCss: () => 600,
    getRealtime: () => 1,
  });
  try {
    con.conClearNotify();
    con.conPrintf("pickup shells\n");
    con.conSetNotifyTop(50);
    con.conDrawNotify();
    assertEqual(top, Math.ceil(50 * 240 / 600), "custom viewport height");
  } finally {
    con.conSetNotifyTop(0);
    con.conSetExternals({
      drawCharacter: (x, y, c) => {
        const row = drawn.get(y) ?? [];
        row[(x >> 3) - 1] = c;
        drawn.set(y, row);
      },
      drawGetVirtualHeight: draw.drawGetVirtualHeight,
      getRealtime: () => 0,
    });
  }
});

Deno.test("notify lines fade and centre with Ironwail's cvars", () => {
  const glyphs = [];
  const alphas = [];
  let now = 0;
  con.conSetExternals({
    drawCharacter: (x, y, c) => glyphs.push({ x, y, c }),
    drawSetAlpha: (alpha) => alphas.push(alpha),
    getRealtime: () => now,
  });
  const names = ["con_notifycenter", "con_notifyfade", "con_notifyfadetime"];
  const saved = names.map((name) => cvar.cvarVariableString(name));
  try {
    for (const name of names) cvar.cvarSet(name, "1");
    now = 10;
    con.conClearNotify();
    con.conPrintf("ab\n");

    // 3 seconds of con_notifytime, then half way through a 1 second fade
    now = 13.5;
    con.conDrawNotify();
    const width = conState.conLineWidth;
    assertEqual(alphas.join(), "0.5,1", "half faded, then reset");
    assertEqual(
      glyphs.map((g) => g.x + "," + g.y).join(" "),
      `${(width - 2) * 4},16 ${(width - 2) * 4 + 8},16`,
      "centred, 16 lower",
    );

    glyphs.length = 0;
    now = 14.5;
    con.conDrawNotify();
    assertEqual(glyphs.length, 0, "gone after the fade");
  } finally {
    names.forEach((name, i) => cvar.cvarSet(name, saved[i]));
    con.conSetExternals({
      drawCharacter: (x, y, c) => {
        const row = drawn.get(y) ?? [];
        row[(x >> 3) - 1] = c;
        drawn.set(y, row);
      },
      drawSetAlpha: () => {},
      getRealtime: () => 0,
    });
  }
});

Deno.test("Con_Init accepts optional externals", () => {
  try {
    con.conInit({ drawGetVirtualWidth: () => 480 });
    assertEqual(conState.conLineWidth, (480 >> 3) - 2, "width from Con_Init");
  } finally {
    con.conSetExternals({ drawGetVirtualWidth: draw.drawGetVirtualWidth });
    con.conCheckResize();
  }
});

Deno.test("KeySystem: two isolated instances operate with zero cross-talk with defaultKeySystem", () => {
  const globalDest = keyState.keyDest;
  const globalEditLine = keyState.editLine;
  const globalLineBefore = keyLineString(
    keyLines[keyState.editLine],
    1,
  );
  const globalBindingBefore = keybindings[119]; // 'w'

  const cbufA = [];
  const cbufB = [];
  const printedA = [];
  const menuKeysA = [];
  let menuTogglesB = 0;

  const sysA = new KeySystem({
    cbufAddText: (t) => cbufA.push(t),
    printf: (fmt) => printedA.push(fmt),
    menuHooks: {
      keydown: (k) => menuKeysA.push(k),
      keyRepeats: () => false,
      toggleMenu: () => {},
      updateScreen: () => {},
    },
  });
  const sysB = new KeySystem({
    cbufAddText: (t) => cbufB.push(t),
    menuHooks: {
      keydown: () => {},
      keyRepeats: () => false,
      toggleMenu: () => menuTogglesB++,
      updateScreen: () => {},
    },
  });

  sysA.init();
  sysB.init();

  sysA.state.keyDest = inputPort.key_console;
  sysB.state.keyDest = inputPort.key_game;

  // Bind 'w' differently in A vs B
  sysA.bindings.setBinding(119, "+forward");
  sysB.bindings.setBinding(119, "+back");

  // Type into A's console
  for (const ch of "echo A") {
    sysA.keyEvent(ch.charCodeAt(0), true);
    sysA.keyEvent(ch.charCodeAt(0), false);
  }
  sysA.keyEvent(K_ENTER, true);
  sysA.keyEvent(K_ENTER, false);

  // Press 'w' in B's game mode and Escape to toggle B's menu
  sysB.keyEvent(119, true);
  sysB.keyEvent(119, false);
  sysB.keyEvent(inputPort.K_ESCAPE, true);
  sysB.keyEvent(inputPort.K_ESCAPE, false);

  assertEqual(cbufA.join(""), "echo A\n", "sysA submitted console command");
  assertEqual(printedA.join(""), "]echo A\n", "sysA printed echoed line");
  assertEqual(
    cbufB.join(""),
    "+back 119\n-back 119\n",
    "sysB ran its own +back binding",
  );
  assertEqual(menuTogglesB, 1, "sysB toggled its own menu");
  assertEqual(menuKeysA.length, 0, "sysA menu hooks unaffected by sysB");

  // Verify global state and defaultKeySystem remain untouched
  assertEqual(keyState.keyDest, globalDest, "global key_dest untouched");
  assertEqual(
    keyState.editLine,
    globalEditLine,
    "global edit_line untouched",
  );
  assertEqual(
    keyLineString(keyLines[keyState.editLine], 1),
    globalLineBefore,
    "global key_lines untouched",
  );
  assertEqual(
    keybindings[119],
    globalBindingBefore,
    "global keybindings untouched",
  );
});

Deno.test("KeySystem: line editing, cursor movement, history wraparound, and chat prompt (K_BACKSPACE=127)", () => {
  const cbuf = [];
  const sys = new KeySystem({
    cbufAddText: (t) => cbuf.push(t),
  });
  sys.init();
  sys.state.keyDest = inputPort.key_console;

  const pressKey = (k) => {
    sys.keyEvent(k, true);
    sys.keyEvent(k, false);
  };
  const typeText = (s) => {
    for (let i = 0; i < s.length; i++) pressKey(s.charCodeAt(i));
  };
  const currentLine = () =>
    keyLineString(sys.tables.keyLines[sys.state.editLine], 1);

  // Edit line and cursor movement on Uint8Array key_lines
  assertEqual(
    sys.tables.keyLines[0] instanceof Uint8Array,
    true,
    "key_lines rows are Uint8Array",
  );
  typeText("helo");
  pressKey(K_LEFTARROW);
  typeText("l");
  assertEqual(currentLine(), "hello", "mid-line insert");
  pressKey(K_HOME);
  pressKey(K_DEL);
  assertEqual(currentLine(), "ello", "home + del");
  pressKey(K_END);
  pressKey(K_BACKSPACE);
  assertEqual(currentLine(), "ell", "end + backspace");
  pressKey(K_ENTER);

  // Wrap past CMDLINES (32) history slots
  for (let i = 0; i < CMDLINES + 5; i++) {
    typeText(`cmd_${i}`);
    pressKey(K_ENTER);
  }
  pressKey(K_UPARROW);
  assertEqual(
    currentLine(),
    `cmd_${CMDLINES + 4}`,
    "newest command recalled after ring wraparound",
  );
  // Walk all the way back to oldest surviving slot (CMDLINES - 1 entries kept)
  for (let i = 0; i < CMDLINES; i++) {
    pressKey(K_UPARROW);
  }
  assertEqual(
    currentLine(),
    "cmd_6",
    "oldest surviving command matches 31-entry ring capacity",
  );

  // Chat message prompt: printable ASCII, K_BACKSPACE (127), 31-char cap, Enter & Escape
  cbuf.length = 0;
  sys.state.keyDest = inputPort.key_message;
  sys.state.teamMessage = true;
  typeText("hi!");
  pressKey(K_BACKSPACE); // 127 must pass the <= 127 check
  assertEqual(
    sys.state.chatBuffer,
    "hi",
    "K_BACKSPACE (127) edits chat_buffer",
  );
  pressKey(K_ENTER);
  assertEqual(cbuf.join(""), 'say_team "hi"\n', "team chat submitted");
  assertEqual(
    sys.state.keyDest,
    inputPort.key_game,
    "key_dest returned to key_game",
  );
  assertEqual(sys.state.chatBuffer, "", "chat_buffer cleared after Enter");

  sys.state.keyDest = inputPort.key_message;
  sys.state.teamMessage = false;
  typeText("a".repeat(40));
  assertEqual(
    sys.state.chatBuffer.length,
    31,
    "chat_buffer capped at 31 chars",
  );
  pressKey(inputPort.K_ESCAPE);
  assertEqual(sys.state.keyDest, inputPort.key_game, "Escape exits chat mode");
  assertEqual(sys.state.chatBuffer, "", "Escape clears chat_buffer");
});

Deno.test("KeyBindings: setBinding, unbind, unbindAll, writeBindings, and findKeysForCommand", () => {
  const printed = [];
  const bindings = new KeyBindings({
    printf: (fmt, ...args) => printed.push({ fmt, args }),
  });

  bindings.setBinding(-1, "ignored");
  bindings.setBinding(119, "+forward");
  bindings.setBinding(inputPort.K_UPARROW, "+forward");
  bindings.setBinding(59, "toggleconsole");

  assertEqual(
    bindings.findKeysForCommand("+forward").join(","),
    `119,${inputPort.K_UPARROW}`,
    "findKeysForCommand finds all bound keys in order",
  );
  assertEqual(
    bindings.writeBindings(),
    'bind ";" "toggleconsole"\nbind "w" "+forward"\nbind "UPARROW" "+forward"\n',
    "writeBindings formats printable ASCII (including ';') and K_* names",
  );

  assertEqual(bindings.unbind("NOT_A_KEY"), false, "unknown key rejected");
  assertEqual(bindings.unbind("semicolon"), true, "SEMICOLON unbound by name");
  assertEqual(bindings.getBinding(59), "", "key 59 cleared to empty string");

  bindings.unbindAll();
  assertEqual(bindings.writeBindings(), "", "unbindAll clears active bindings");
  assertEqual(bindings.getBinding(65), null, "never-bound slot stays null");
});

Deno.test("KeyBindings: the program's layer comes first, is kept apart, and cannot cover the console, menu or Escape", () => {
  const printed = [];
  const bindings = new KeyBindings({
    printf: (fmt) => printed.push(fmt),
  });
  bindings.setBinding(119, "+forward");
  bindings.setBinding(59, "toggleconsole");
  bindings.setBinding(inputPort.K_F1, "  TogglEmenu");
  bindings.setBinding(inputPort.K_ESCAPE, "togglemenu");

  assertEqual(bindings.setLayerBinding(119, "+back", 0), true);
  assertEqual(bindings.getBinding(119), "+back", "the layer wins");
  assertEqual(bindings.getPlayerBinding(119), "+forward", "the player's stays");
  assertEqual(
    bindings.writeBindings().includes("+back"),
    false,
    "the layer is never written to the config",
  );

  assertEqual(bindings.setLayerBinding(59, "x", 0), false, "console key");
  assertEqual(bindings.setLayerBinding(inputPort.K_F1, "x", 0), false, "menu");
  assertEqual(bindings.setLayerBinding(inputPort.K_ESCAPE, "x", 0), false);
  assertEqual(bindings.setLayerBinding(-1, "x", 0), false, "no key");
  assertEqual(bindings.setLayerBinding(300, "x", 0), false, "no such key");
  assertEqual(bindings.setLayerBinding(65, "x", 8), false, "no such map");
  assertEqual(bindings.setLayerBinding(65, "x", -1), false, "no such map");
  assertEqual(bindings.setLayerBinding(65, "x", 0.5), false, "no such map");
  assertEqual(bindings.getBinding(59), "toggleconsole");

  // a player who binds the console on a key the program already has wins
  bindings.setLayerBinding(65, "+attack", 0);
  bindings.setBinding(65, "toggleconsole");
  assertEqual(bindings.getBinding(65), "toggleconsole");
  bindings.setBinding(65, "");

  // the maps looked up, in order
  bindings.setLayerBinding(119, "", 0);
  bindings.setLayerBinding(119, "+left", 3);
  assertEqual(bindings.getBinding(119), "+forward", "map 3 is not looked up");
  bindings.layerMaps[1] = 3;
  assertEqual(bindings.getBinding(119), "+left");
  bindings.setLayerBinding(119, "+right", 0);
  assertEqual(bindings.getBinding(119), "+right", "the first map wins");

  printed.length = 0;
  bindings.bindListCommand();
  assert(
    printed.some((l) => l.includes("(program, map")),
    "bindlist shows the program's binds apart",
  );

  bindings.clearLayers();
  assertEqual(bindings.getBinding(119), "+forward", "cleared at unload");
  assertEqual(bindings.layerMaps.join(), "0,1");
});

Deno.test("keyStringToKeynum and keyKeynumToString preserve printable ASCII precedence and SEMICOLON", () => {
  assertEqual(keyStringToKeynum("SEMICOLON"), 59, "SEMICOLON -> 59");
  assertEqual(
    keyStringToKeynum("semicolon"),
    59,
    "case-insensitive lookup",
  );
  assertEqual(keyStringToKeynum(";"), 59, "single ';' -> 59");
  assertEqual(
    keyKeynumToString(59),
    ";",
    "59 formats as ';' before SEMICOLON map entry",
  );
  assertEqual(keyStringToKeynum("SPACE"), K_SPACE, "SPACE -> 32");
  assertEqual(keyKeynumToString(K_SPACE), "SPACE", "32 -> SPACE");
  assertEqual(keyStringToKeynum("a"), 97, "single char 'a'");
  assertEqual(keyKeynumToString(97), "a", "97 -> 'a'");
  assertEqual(keyKeynumToString(126), "~", "126 -> '~'");
  assertEqual(
    keyKeynumToString(inputPort.K_BACKSPACE),
    "BACKSPACE",
    "127 -> BACKSPACE",
  );
  assertEqual(keyKeynumToString(-1), "<KEY NOT FOUND>", "-1 sentinel");
  assertEqual(
    keyKeynumToString(999),
    "<UNKNOWN KEYNUM>",
    "unknown keynum sentinel",
  );
  assertEqual(keyStringToKeynum(""), -1, "empty string -> -1");
  assertEqual(keyStringToKeynum("NOPE"), -1, "unknown name -> -1");
});

Deno.test("KeySystem: paste sanitization and structural KeyClipboardHost", async () => {
  let pasteListener = null;
  const fallbackQueue = [];
  let clipboardReads = 0;

  const fakeDoc = {
    addEventListener(type, listener) {
      if (type === "paste") pasteListener = listener;
    },
  };
  const fakeClipboard = {
    readText() {
      clipboardReads++;
      return Promise.resolve("map\te1m1é\nquit");
    },
  };

  const sys = new KeySystem({
    clipboardHost: {
      getDocument: () => fakeDoc,
      getClipboard: () => fakeClipboard,
      scheduleFallback: (fn) => fallbackQueue.push(fn),
    },
  });
  sys.init();
  sys.state.keyDest = inputPort.key_console;

  const lineText = () =>
    keyLineString(sys.tables.keyLines[sys.state.editLine], 1);

  assertEqual(typeof pasteListener, "function", "paste listener registered");

  // Ctrl+V without paste event triggers fallback clipboard read
  sys.keyEvent(K_CTRL, true);
  sys.keyEvent(118, true);
  sys.keyEvent(118, false);
  sys.keyEvent(K_CTRL, false);

  assertEqual(fallbackQueue.length, 1, "fallback scheduled");
  fallbackQueue.shift()();
  await Promise.resolve();
  await Promise.resolve();
  assertEqual(clipboardReads, 1, "clipboard readText invoked");
  assertEqual(
    lineText(),
    "map e1m1",
    "tab -> space, non-ASCII dropped, truncated at newline",
  );

  // Paste event suppresses fallback readText
  sys.keyEvent(K_CTRL, true);
  sys.keyEvent(118, true);
  sys.keyEvent(118, false);
  sys.keyEvent(K_CTRL, false);

  let prevented = false;
  pasteListener({
    target: { tagName: "CANVAS" },
    clipboardData: { getData: () => " +mlook\r\nignored" },
    preventDefault: () => {
      prevented = true;
    },
  });
  assertEqual(prevented, true, "paste event prevented default");
  fallbackQueue.shift()();
  await Promise.resolve();
  assertEqual(clipboardReads, 1, "fallback skipped after paste event");
  assertEqual(lineText(), "map e1m1 +mlook", "pasted from event");

  // Editable input target is ignored
  let inputPrevented = false;
  pasteListener({
    target: { tagName: "INPUT" },
    clipboardData: { getData: () => "NOPE" },
    preventDefault: () => {
      inputPrevented = true;
    },
  });
  assertEqual(inputPrevented, false, "INPUT target left alone");
  assertEqual(lineText(), "map e1m1 +mlook", "line unchanged for INPUT paste");
});

Deno.test("console DOM fallbacks handle null globalThis.window and globalThis.document", () => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: null,
    });
    assertEqual(
      defaultViewportHeightCss(),
      0,
      "window=null returns 0 without throwing",
    );

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { innerHeight: 720 },
    });
    assertEqual(
      defaultViewportHeightCss(),
      720,
      "numeric window.innerHeight returned",
    );

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: null,
    });
    const sys = new ConsoleSystem();
    sys.con.ext.downloadTextFile("condump.txt", "hello");

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {},
    });
    sys.con.ext.downloadTextFile("condump.txt", "hello");
  } finally {
    if (savedWindow !== undefined) {
      Object.defineProperty(globalThis, "window", savedWindow);
    } else {
      delete globalThis.window;
    }
    if (savedDocument !== undefined) {
      Object.defineProperty(globalThis, "document", savedDocument);
    } else {
      delete globalThis.document;
    }
  }
});
