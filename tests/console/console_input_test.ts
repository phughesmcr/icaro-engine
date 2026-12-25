// Console input, scrolling and the console scale.

import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { createKeyState, keyState } from "../../src/console/keys/key_state.ts";
import {
  type ConState,
  conState,
  createConState,
} from "../../src/console/console_state.ts";
import type { CmdFunction } from "../../src/console/cmd_state.ts";
import { gameClientState } from "../../src/host/game_client.ts";
import { handPack } from "../support/hand_pack.ts";
import { fakeGameClient } from "../support/host_fakes.ts";
import { stubGlobal } from "../support/stub_global.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const { Cvar } = await import("../../src/console/cvar_registry.ts");
const keys = await import("../../src/console/keys/keys.ts");
const keyCodes = await import("../../src/platform/key_codes.ts");
const { K_CTRL, K_INS, K_SHIFT, K_SPACE } = await import(
  "../../src/platform/key_codes.ts"
);
const {
  CMDLINES,
  keyKeynumToString,
  keyLineString,
  keyStringToKeynum,
  MAXCMDLINE,
} = await import("../../src/console/keys/tables.ts");
const { keyLayerLookup, keyLayerSet } = await import(
  "../../src/console/keys/layer.ts"
);
const { csqcBindClear } = await import("../../src/client/csqc/bind.ts");
const con = await import("../../src/console/console.ts");
const { ConsoleBuffer } = await import(
  "../../src/console/buffer.ts"
);
const { sprintf } = await import("../../src/console/sprintf.ts");
const { TabCompleter } = await import("../../src/console/tab_complete.ts");
const { comAddPack } = await import(
  "../../src/fs/game_files.ts"
);
stubGlobal("window", { devicePixelRatio: 1 });
const { scr_conscale } = await import("../../src/ui/screen/cvars.ts");
const { drawGetVirtualHeight, drawGetVirtualWidth, drawSetCanvasScale } =
  await import("../../src/ui/canvas.ts");
cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
con.conInit();
keys.keySetExternals({
  scr_conscale: scr_conscale,
  drawSetCanvasScale: drawSetCanvasScale,
});
con.conSetExternals({
  drawGetVirtualWidth: drawGetVirtualWidth,
  drawGetVirtualHeight: drawGetVirtualHeight,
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
} = await import("../../src/platform/key_codes.ts");

cmd.cbufInit();

cmd.cmdInit();

keys.keySetHistoryStorage(null);

keys.keyInit();

keys.keySetExternals({ cls: { state: 2, demoplayback: false, signon: 0 } });

// no scrUpdateScreen on Enter
stubGlobal("window", { devicePixelRatio: 1 });

// canvas.ts sizes the console from it
con.conInit();

// Console output, read back by drawing the console
const drawn = new Map<number, number[]>();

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
    String.fromCharCode(...Array.from(drawn.get(y) ?? [], (c) => c ?? 32))
      .trimEnd()
  ).join("\n");
}

function press(key: number): void {
  keys.keyEvent(key, true);
  keys.keyEvent(key, false);
}

function withKey(mod: number, key: number): void {
  keys.keyEvent(mod, true);
  press(key);
  keys.keyEvent(mod, false);
}

function type(text: string): void {
  for (let i = 0; i < text.length; i++) {
    press(text.charCodeAt(i));
  }
}

// the edit line without the prompt
function line() {
  return keyLineString(keyState.keyLines[keyState.editLine], 1);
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
  keyState.keyDest = keyCodes.key_console;
  cmd.cbufInit();
  if (keyState.keyInsert === 0) press(K_INS);
}

function submit(text: string): void {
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
  keyState.keyDest = keyCodes.key_game;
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
  keyState.keyDest = keyCodes.key_game;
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
  const ran: string[] = [];
  cmd.cmdAddCommand("enter_probe", () => ran.push(cmd.cmdArgv(1)));
  type("enter_probe ok");
  press(K_LEFTARROW); // the whole line runs, wherever the cursor is
  press(K_ENTER);
  cmd.cbufExecute();
  assertEqual(ran.join(), "ok", "ran");
  assertEqual(lineWithCursor(), "|", "new empty line");

  // QuakeSpasm Key_Console: KP_ENTER is Enter, and the keypad's arrows are arrows
  type("enter_probe kp");
  press(keyCodes.K_KP_LEFTARROW);
  assertEqual(lineWithCursor(), "enter_probe k|p", "keypad left");
  press(keyCodes.K_KP_ENTER);
  cmd.cbufExecute();
  assertEqual(ran.join(), "ok,kp", "keypad Enter ran");
});

Deno.test("console: history is saved to storage and loaded back", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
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
    keys.keySetHistoryStorage(keys.defaultHistoryStorage); // the default: localStorage, but not under Deno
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

async function withNavigator(
  clipboard: Pick<Clipboard, "readText"> | undefined,
  fn: () => Promise<void>,
): Promise<void> {
  using _navigator = stubGlobal("navigator", { clipboard });
  await fn();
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
  const listeners: Record<string, (event: object) => void> = {};
  using _document = stubGlobal("document", {
    addEventListener: (type: string, fn: (event: object) => void) => {
      listeners[type] = fn;
    },
  });

  function pasteEvent(text: string, target: { tagName: string }): boolean {
    let prevented = false;
    listeners.paste({
      target: target,
      clipboardData: {
        getData: (kind: string) => kind === "text/plain" ? text : "",
      },
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  }

  keys.keyInit(); // installs the listener on this document
  reset();
  if (typeof listeners.paste !== "function") {
    throw new Error("no paste listener");
  }

  // Cmd+V: web_input.ts doesn't pass it on, only the paste event arrives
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
  keyState.keyDest = keyCodes.key_menu;
  assertEqual(pasteEvent("c", { tagName: "BODY" }), false, "menu");
  keyState.keyDest = keyCodes.key_console;
  assertEqual(line(), "connect ab", "unchanged");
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
  comAddPack(handPack({ files: files, data: new ArrayBuffer(0) }));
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
  type("zzcmd_gamma ");
  press(K_TAB);
  assertEqual(lineWithCursor(), "zzcmd_gamma |", "cvar without completion");
});

Deno.test("console: drawing the input line leaves the line intact", () => {
  reset();
  type("abcdef");
  press(K_LEFTARROW);
  press(K_LEFTARROW);
  const copy = keyState.keyLines[keyState.editLine].slice();
  drawn.clear();
  con.conDrawConsole(8 * 10, true);
  const inputRow = drawn.get(8 * 10 - 16);
  assertExists(inputRow);
  assertEqual(String.fromCharCode(...inputRow.slice(0, 7)), "]abcdef", "drawn");
  for (let i = 0; i < copy.length; i++) {
    if (keyState.keyLines[keyState.editLine][i] !== copy[i]) {
      throw new Error("line changed at " + i);
    }
  }
  assertEqual(lineWithCursor(), "abcd|ef", "cursor kept");
});

// gl_draw's default video is 640x480: the automatic UI scale is 2 (a
// 240-line screen, 30 text rows); scr_conscale 1 gives 480 lines, 60 rows.
function withConsole(conscale: number, fn: () => void): void {
  const oldScale = scr_conscale.value;
  const oldDest = keyState.keyDest;
  try {
    scr_conscale.value = conscale;
    keyState.keyDest = keyCodes.key_console;
    conState.conBackscroll = 0;
    fn();
  } finally {
    scr_conscale.value = oldScale;
    keyState.keyDest = oldDest;
    conState.conBackscroll = 0;
    keys.keyEvent(K_CTRL, false);
  }
}

function ctrlHome() {
  keys.keyEvent(K_CTRL, true);
  keys.keyEvent(keyCodes.K_HOME, true);
  keys.keyEvent(keyCodes.K_HOME, false);
  keys.keyEvent(K_CTRL, false);
}

// Text in every line of the scrollback
function fillScrollback() {
  for (let i = 0; i <= conState.conTotalLines; i++) con.conPrintf("x\n");
}

Deno.test("Ctrl+Home stops at the top on the automatic scale", () => {
  withConsole(0, () => {
    fillScrollback();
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
    fillScrollback();
    ctrlHome();
    assertEqual(
      conState.conBackscroll,
      conState.conTotalLines - 60 - 1,
      "Ctrl+Home: 60 rows fit",
    );

    keys.keyEvent(keyCodes.K_PGUP, true);
    keys.keyEvent(keyCodes.K_PGUP, false);
    assertEqual(
      conState.conBackscroll,
      conState.conTotalLines - 60 - 1,
      "PgUp clamps to the same top",
    );
  });
});

Deno.test("Ctrl+Home skips the empty lines above the oldest text, under a row of arrows (Ironwail)", () => {
  withConsole(0, () => {
    con.conClearF();
    for (let i = 0; i < 10; i++) con.conPrintf(`line${i}\n`);
    ctrlHome();
    const rows = consoleText().split("\n");
    assertEqual(rows.at(-2), "line0", "the oldest line at the bottom");
    assert(rows.at(-1)?.startsWith("^   ^   ^"), "then arrows: " + rows.at(-1));

    keys.keyEvent(K_CTRL, true);
    press(K_END);
    keys.keyEvent(K_CTRL, false);
    assertEqual(conState.conBackscroll, 0, "Ctrl+End returns to the bottom");
    assertEqual(consoleText().split("\n").at(-1), "line9", "no arrows");
  });
});

Deno.test("a print keeps a scrolled-back reader's place; toggleconsole and clear return to the bottom (QuakeSpasm)", () => {
  withConsole(0, () => {
    con.conClearF();
    for (let i = 0; i < 100; i++) con.conPrintf(`old${i}\n`);
    con.conScroll(20);
    const before = consoleText();
    con.conPrintf("new0\nnew1\nnew2\n");
    assertEqual(conState.conBackscroll, 23, "moved with the text");
    assertEqual(consoleText(), before, "the same text on screen");

    con.conScroll(-23);
    con.conPrintf("new3\n");
    assertEqual(conState.conBackscroll, 0, "at the bottom, it stays there");

    // at the top of the buffer the place stops moving
    con.conScroll(conState.conTotalLines);
    const top = conState.conBackscroll;
    con.conPrintf("new4\n");
    assertEqual(conState.conBackscroll, top, "held at the top");

    con.conToggleConsoleF(); // closes the console
    assertEqual(conState.conBackscroll, 0, "toggleconsole");

    keyState.keyDest = keyCodes.key_console;
    con.conScroll(5);
    con.conClearF();
    assertEqual(conState.conBackscroll, 0, "clear");
  });
});

Deno.test("Shift+Escape opens and closes the console before the menu sees Escape (QuakeSpasm)", () => {
  const prevClient = gameClientState.client;
  const prevDest = keyState.keyDest;
  let menuToggles = 0;
  gameClientState.client = fakeGameClient({
    toggleMenu: () => menuToggles++,
    keydown: () => {},
    keyRepeats: () => false,
    menuMain: () => {},
    endLoadingPlaque: () => {},
    updateScreen: () => {},
  });
  con.conSetExternals({ cls: { state: 2, signon: 0, demoplayback: false } });
  const shiftEscape = () => {
    keys.keyEvent(K_SHIFT, true);
    press(keyCodes.K_ESCAPE);
    keys.keyEvent(K_SHIFT, false);
  };
  try {
    for (const from of [keyCodes.key_game, keyCodes.key_menu]) {
      keyState.keyDest = from;
      shiftEscape();
      assertEqual(
        keyState.keyDest,
        keyCodes.key_console,
        `opened from ${from}`,
      );
    }
    shiftEscape();
    assertEqual(keyState.keyDest, keyCodes.key_game, "closed");
    assertEqual(menuToggles, 0, "the menu never saw it");

    press(keyCodes.K_ESCAPE);
    assertEqual(menuToggles, 1, "Escape alone toggles the menu");
  } finally {
    gameClientState.client = prevClient;
    keyState.keyDest = prevDest;
    con.conSetExternals({ cls: { state: 0, signon: 0, demoplayback: false } });
  }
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
    con.conSetExternals({ drawGetVirtualWidth: drawGetVirtualWidth });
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
  gameClientState.client = fakeGameClient({
    updateScreen: () => updates++,
    menuMain: () => {},
    endLoadingPlaque: () => {},
  });
  con.conSetExternals({ cls: { state: 2, signon: 0, demoplayback: false } });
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
    con.conSetExternals({ cls: { state: 0, signon: 0, demoplayback: false } });
  }
});

/** The state of a console that hasn't been sized yet */
function unsizedConsole(conBackscroll = 0): ConState {
  return {
    ...createConState(),
    conLineWidth: -1,
    conBackscroll,
    conInitialized: true,
  };
}

Deno.test("a chat line plays the talk sound, and condump's text has no colour mask", () => {
  const buf = new ConsoleBuffer();
  const state = unsizedConsole();
  const sounds: string[] = [];

  buf.resize(state, 320);

  buf.print(state, "\x01hi\n", () => 1.5, (s) => sounds.push(s));
  assertEqual(sounds.join(), "misc/talk.wav", "talk sound played once");
  assertEqual(buf.dumpText(state), "hi\n", "plain text");
});

Deno.test("ConsoleBuffer.print matches WinQuake character-by-character word-wrap across edge cases", () => {
  // Reference WinQuake O(N*W) character-by-character print algorithm
  function refPrint(
    state: ConState,
    buf: InstanceType<typeof ConsoleBuffer>,
    txt: string,
  ): void {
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
    const actualState = unsizedConsole();
    actualBuf.resize(actualState, vidWidth);

    const refBuf = new ConsoleBuffer();
    const refState = unsizedConsole();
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
  const state = unsizedConsole(3);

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

/** A command as the Tab completer lists it */
const command = (name: string): CmdFunction => ({
  name,
  fn: null,
  flags: 0,
  qcInterceptable: false,
});

Deno.test("Tab completion sorts cvars, commands and aliases together, lists a name once and ignores case in what was typed", () => {
  const completer = new TabCompleter({
    cvars: () => [new Cvar("sv_gravity", "800"), new Cvar("sv_aim", "0.93")],
    commands: () => [
      command("sv_cmd"),
      command("sv_aim"), // duplicate name
      command("__sv_reserved"),
    ],
    aliases: () => [
      { name: "sv_beta", value: "" },
      { name: "sv_alpha", value: "" },
    ],
  });

  reset();
  type("sv_");
  completer.buildList("SV_");
  assertEqual(
    completer.tablist.map((t) => `${t.name}:${t.type}`).join(","),
    "sv_aim:cvar,sv_alpha:alias,sv_beta:alias,sv_cmd:command,sv_gravity:cvar",
    "sorted, and the cvar of two same names",
  );
  assertEqual(completer.bashPartial, "sv_", "common prefix");

  // Ironwail: a reserved __ command is never offered
  completer.buildList("__");
  assertEqual(completer.tablist.length, 0, "no reserved commands");
});

Deno.test("Tab lists matches in Ironwail's columns, limited by con_maxcols", () => {
  let output = "";
  let maxCols = 0;
  const state = createKeyState();
  const completer = new TabCompleter({
    commands: () => ["ab", "ac", "ad", "ae", "af", "ag"].map(command),
    safePrintf: (fmt, ...args) => output += sprintf(fmt, ...args),
    lineWidth: () => 78,
    maxCols: () => maxCols,
    keyState: state,
  });
  const listing = () => {
    state.keyLines[0].set([93, 97, 0]); // "]a"
    completer.reset();
    state.keyLinePos = 2;
    output = "";
    completer.complete();
    return output;
  };

  // "ab (command)" is 12 long: 15 with the indent, columns of 16, four in 78
  const cell = (name: string) => `   ${name} (command)`;
  const padded = (name: string) => `${cell(name)} `;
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

Deno.test("a long chat line draws its end and the cursor on the screen", () => {
  const glyphs: { x: number; y: number; c: number }[] = [];
  con.conSetExternals({
    drawCharacter: (x, y, c) => glyphs.push({ x, y, c }),
    drawSetAlpha: () => {},
    getRealtime: () => 0,
  });
  const oldDest = keyState.keyDest;
  const oldChat = keyState.chatBuffer;
  try {
    con.conClearNotify();
    keyState.keyDest = keyCodes.key_message;
    keyState.chatBuffer = "x".repeat(255);
    con.conDrawNotify();
    const screenCols = conState.conLineWidth + 2;
    assertEqual(
      glyphs.length,
      screenCols - 5,
      "the end of the line and a cursor",
    );
    assertEqual(
      Math.max(...glyphs.map((g) => g.x >> 3)),
      screenCols - 1,
      "none past the last column",
    );
  } finally {
    keyState.keyDest = oldDest;
    keyState.chatBuffer = oldChat;
    con.conSetExternals({
      drawCharacter: () => {},
      drawSetAlpha: () => {},
      getRealtime: () => 0,
    });
  }
});

Deno.test("notify lines fade and centre with Ironwail's cvars", () => {
  const glyphs: { x: number; y: number; c: number }[] = [];
  const alphas: number[] = [];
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

Deno.test("history wraparound and chat prompt (K_BACKSPACE=127)", () => {
  const said: string[] = [];
  const dest = keyState.keyDest;
  cmd.cbufInit();
  cmd.cmdAddCommand("say_team", () => said.push(cmd.cmdArgv(1)));
  cmd.cmdAddCommand("say", () => said.push(cmd.cmdArgv(1)));
  keyState.keyDest = keyCodes.key_console;

  const pressKey = (k: number) => {
    keys.keyEvent(k, true);
    keys.keyEvent(k, false);
  };
  const typeText = (s: string) => {
    for (let i = 0; i < s.length; i++) pressKey(s.charCodeAt(i));
  };
  const currentLine = () =>
    keyLineString(keyState.keyLines[keyState.editLine], 1);

  try {
    // Wrap past CMDLINES (64) history slots
    for (let i = 0; i < CMDLINES + 5; i++) {
      typeText(`cmd_${i}`);
      pressKey(K_ENTER);
    }
    cmd.cbufInit(); // the lines are history here, not to run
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

    // Chat message prompt: printable ASCII, K_BACKSPACE (127), 255-char cap, Enter & Escape
    keyState.keyDest = keyCodes.key_message;
    keyState.teamMessage = true;
    typeText("hi!");
    pressKey(K_BACKSPACE); // 127 must pass the <= 127 check
    assertEqual(
      keyState.chatBuffer,
      "hi",
      "K_BACKSPACE (127) edits chat_buffer",
    );
    pressKey(K_ENTER);
    cmd.cbufExecute();
    assertEqual(said.join(), "hi", "team chat submitted");
    assertEqual(
      keyState.keyDest,
      keyCodes.key_game,
      "key_dest returned to key_game",
    );
    assertEqual(keyState.chatBuffer, "", "chat_buffer cleared after Enter");

    keyState.keyDest = keyCodes.key_message;
    keyState.teamMessage = false;
    typeText("a".repeat(300));
    assertEqual(
      keyState.chatBuffer.length,
      255,
      "chat_buffer capped at 255 chars",
    );
    pressKey(keyCodes.K_ESCAPE);
    assertEqual(keyState.keyDest, keyCodes.key_game, "Escape exits chat mode");
    assertEqual(keyState.chatBuffer, "", "Escape clears chat_buffer");
  } finally {
    keyState.keyDest = dest;
    keyState.chatBuffer = "";
    cmd.cbufInit();
    cmd.cmdRemoveCommand("say_team");
    cmd.cmdRemoveCommand("say");
  }
});

// The default key bindings, emptied, and the console's output in `printed`
function bindingsTest(name: string, fn: (printed: string[]) => void): void {
  Deno.test(name, () => {
    const printed: string[] = [];
    con.conSetAgentHook((text) => printed.push(text));
    cmd.cmdExecuteString("unbindall");
    csqcBindClear();
    try {
      fn(printed);
    } finally {
      con.conSetAgentHook(null);
      cmd.cmdExecuteString("unbindall");
      csqcBindClear();
    }
  });
}

// What is written to the config, without its leading `unbindall` line
const writtenBindings = () =>
  keys.keyWriteBindings().replace(/^unbindall\n/, "");

bindingsTest("bindings: set, unbind, unbindall and write", (printed) => {
  keys.keySetBinding(-1, "ignored");
  keys.keySetBinding(119, "+forward");
  keys.keySetBinding(keyCodes.K_UPARROW, "+forward");
  keys.keySetBinding(59, "toggleconsole");

  assertEqual(
    writtenBindings(),
    'bind ";" "toggleconsole"\nbind "w" "+forward"\nbind "UPARROW" "+forward"\n',
    "the saved bindings format printable ASCII (including ';') and K_* names",
  );

  cmd.cmdExecuteString("unbind NOT_A_KEY");
  assertEqual(
    printed.join(""),
    '"NOT_A_KEY" isn\'t a valid key\n',
    "unknown key rejected",
  );
  cmd.cmdExecuteString("unbind semicolon");
  assertEqual(keyState.keybindings[59], "", "SEMICOLON unbound by name");

  cmd.cmdExecuteString("unbindall");
  assertEqual(writtenBindings(), "", "unbindall clears active bindings");
});

bindingsTest(
  "bindings: the program's layer comes first, is kept apart, and cannot cover the console, menu or Escape",
  (printed) => {
    const setLayer = (keynum: number, binding: string, map: number) =>
      keyLayerSet(keynum, binding, map);
    const getBinding = (keynum: number) => keyLayerLookup(keynum);
    keys.keySetBinding(119, "+forward");
    keys.keySetBinding(59, "toggleconsole");
    keys.keySetBinding(keyCodes.K_F1, "  TogglEmenu");
    keys.keySetBinding(keyCodes.K_ESCAPE, "togglemenu");

    assertEqual(setLayer(119, "+back", 0), true);
    assertEqual(getBinding(119), "+back", "the layer wins");
    assertEqual(keyState.keybindings[119], "+forward", "the player's stays");
    assertEqual(
      writtenBindings().includes("+back"),
      false,
      "the layer is never written to the config",
    );

    assertEqual(setLayer(59, "x", 0), false, "console key");
    assertEqual(setLayer(keyCodes.K_F1, "x", 0), false, "menu");
    assertEqual(setLayer(keyCodes.K_ESCAPE, "x", 0), false);
    assertEqual(setLayer(-1, "x", 0), false, "no key");
    assertEqual(setLayer(300, "x", 0), false, "no such key");
    assertEqual(setLayer(65, "x", 8), false, "no such map");
    assertEqual(setLayer(65, "x", -1), false, "no such map");
    assertEqual(setLayer(65, "x", 0.5), false, "no such map");
    assertEqual(getBinding(59), "toggleconsole");

    // a player who binds the console on a key the program already has wins
    setLayer(65, "+attack", 0);
    keys.keySetBinding(65, "toggleconsole");
    assertEqual(getBinding(65), "toggleconsole");
    keys.keySetBinding(65, "");

    // the maps looked up, in order
    setLayer(119, "", 0);
    setLayer(119, "+left", 3);
    assertEqual(getBinding(119), "+forward", "map 3 is not looked up");
    keyState.keyLayerMaps[1] = 3;
    assertEqual(getBinding(119), "+left");
    setLayer(119, "+right", 0);
    assertEqual(getBinding(119), "+right", "the first map wins");

    printed.length = 0;
    cmd.cmdExecuteString("bindlist");
    assert(
      printed.some((l) => l.includes("(program, map")),
      "bindlist shows the program's binds apart",
    );

    csqcBindClear();
    assertEqual(getBinding(119), "+forward", "cleared at unload");
    assertEqual(keyState.keyLayerMaps.join(), "0,1");
  },
);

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
    keyKeynumToString(keyCodes.K_BACKSPACE),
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

Deno.test("console and chat type the character the browser reports, binds go by the key", () => {
  reset();
  // AZERTY: the key in the 'q' place types 'a'; Shift+Digit2 types '2', not '@'
  keys.keyEvent(113, true, 97);
  keys.keyEvent(113, false, 97);
  keys.keyEvent(K_SHIFT, true);
  keys.keyEvent(50, true, 50);
  keys.keyEvent(50, false, 50);
  keys.keyEvent(K_SHIFT, false);
  // AltGr+Q on a German layout types '@'; a non-ASCII character types nothing
  keys.keyEvent(113, true, 64);
  keys.keyEvent(113, false, 64);
  keys.keyEvent(101, true, 0);
  keys.keyEvent(101, false, 0);
  assertEqual(line(), "a2@", "typed characters");

  // Left out, the US table makes it: the on-screen keyboard
  keys.keyEvent(K_SHIFT, true);
  press(49);
  keys.keyEvent(K_SHIFT, false);
  assertEqual(line(), "a2@!", "US shift table without a character");

  // Chat takes it too
  keyState.keyDest = keyCodes.key_message;
  keyState.chatBuffer = "";
  keys.keyEvent(113, true, 97);
  keys.keyEvent(113, false, 97);
  assertEqual(keyState.chatBuffer, "a", "chat");
  keyState.keyDest = keyCodes.key_console;
  keyState.chatBuffer = "";

  // The binding goes by the key, whatever it typed
  keyState.keyDest = keyCodes.key_game;
  let runs = 0;
  cmd.cmdAddCommand("place_probe", () => runs++);
  keys.keySetBinding(113, "place_probe");
  keys.keyEvent(113, true, 97);
  keys.keyEvent(113, false, 97);
  cmd.cbufExecute();
  assertEqual(runs, 1, "bound key runs");
  keys.keySetBinding(113, "");
});

Deno.test("a yes/no prompt is answered by the character typed, else by the key's place", () => {
  const ask = (key: number, text: number | undefined) => {
    let answer: boolean | null = null;
    keys.keyBeginModal((yes) => answer = yes);
    keys.keyEvent(key, true, text);
    keys.keyEvent(key, false);
    return answer;
  };
  assertEqual(ask(121, 121), true, "y");
  assertEqual(
    ask(122, 121),
    true,
    "QWERTZ: the key marked Y sits at the z place",
  );
  assertEqual(ask(121, 122), null, "QWERTZ: the key marked Z is not an answer");
  assertEqual(ask(110, 0), false, "no Latin letters: place n");
  assertEqual(ask(110, undefined), false, "on-screen keyboard: place n");
});
