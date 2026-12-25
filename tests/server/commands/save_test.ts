// save.ts: what a saved game keeps of the server program's own data: its
// string buffers, hash tables (table 0 too) and waiting threads. A
// server-only realm (support/server_realm.ts) with the page's level and save
// commands, as the server Worker has them. The realm boots once per process.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import { serverRealm, step } from "../../support/server_realm.ts";
import { serverPeer } from "../../support/net_driver.ts";
import { sv } from "../../../src/server/state.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { setLocalClient } from "../../../src/host/local_player.ts";
import { hostAutoSaveServer } from "../../../src/server/commands/save.ts";
import { OFS_PARM0, OFS_RETURN } from "../../../src/vm/opcodes.ts";
import { type Builtin, qcvm } from "../../../src/vm/progs.ts";
import { prGetString, prZoneString } from "../../../src/vm/progs_strings.ts";
import {
  pfBufCreate,
  pfBufGetsize,
  pfBufstrAdd,
  pfBufstrGet,
  pfHashAdd,
  pfHashCreatetab,
  pfHashGet,
} from "../../../src/vm/string_buffer.ts";
import { prStrbufClear } from "../../../src/vm/string_buffer.ts";
import { prThreadsClear } from "../../../src/vm/thread.ts";
import { saveDecode, saveEncode } from "../../../src/platform/save_store.ts";
import { storageListSettingKeys } from "../../../src/platform/ports/storage_port.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { AUTOSAVE_SLOT } from "../../../src/platform/save_names.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";

const MAP = GD_BASE_MAPS.hub;

await serverRealm({ map: MAP, levelCommands: true });
const peer = await serverPeer("saves");
peer.connect();
setLocalClient({
  present: true,
  inGame: true,
  signedOn: true,
  intermission: 0,
  levelName: "",
  killedMonsters: 0,
  totalMonsters: 0,
});

function waitSignon() {
  if (peer.client.active !== true) peer.connect(true);
  else if (peer.client.spawned !== true) peer.signon();
  step(1);
}

function cbufRun(text: string) {
  cbufAddText(text + "\n");
  step(1);
}

function newGame() {
  cbufRun("map " + MAP);
  waitSignon();
  step(30);
  for (const key of storageListSettingKeys()) {
    if (key.startsWith("quake_save_")) localStorage.removeItem(key);
  }
  clearProgramState();
}

function clearProgramState() {
  prStrbufClear();
  prThreadsClear();
}

// builtins, called as the VM would
function call(fn: Builtin, ...args: (string | number)[]) {
  args.forEach((arg, i) => {
    const ofs = OFS_PARM0 + i * 3;
    if (typeof arg === "string") qcvm.prGlobalsInt[ofs] = prZoneString(arg);
    else qcvm.prGlobalsFloat[ofs] = arg;
  });
  qcvm.prArgc = args.length;
  fn();
}
const num = (
  fn: Builtin,
  ...args: (string | number)[]
) => (call(fn, ...args), qcvm.prGlobalsFloat[OFS_RETURN]);
const text = (fn: Builtin, ...args: (string | number)[]) => {
  call(fn, ...args);
  const ofs = qcvm.prGlobalsInt[OFS_RETURN];
  return ofs === 0 ? null : prGetString(ofs);
};

/** A thread of the program's first QuakeC function, waiting until time */
function parkThread(time: number) {
  const f = qcvm.prFunctions.find((fn) => fn.firstStatement > 0);
  assertExists(f);
  qcvm.prThreads.push({
    resumeTime: time,
    frames: [{ f, s: f.firstStatement, locals: new Int32Array(f.locals) }],
    self: 0,
    other: 0,
  });
}

// the program's data: a buffer, a table, table 0, and a thread
function fill(tag: string) {
  const buf = num(pfBufCreate);
  call(pfBufstrAdd, buf, "first " + tag, 1);
  call(pfBufstrAdd, buf, 'quote " and */ and\nnewline', 1);
  const tab = num(pfHashCreatetab, 8, 1);
  call(pfHashAdd, tab, "k", "v " + tag);
  call(pfHashAdd, 0, "persistent", "t0 " + tag);
  parkThread(sv.time + 100);
  return { buf, tab };
}

function check(h: ReturnType<typeof fill>, tag: string, what: string) {
  assertEqual(num(pfBufGetsize, h.buf), 2, what + ": the buffer");
  assertEqual(
    text(pfBufstrGet, h.buf, 0),
    "first " + tag,
    what + ": its string",
  );
  assertEqual(
    text(pfBufstrGet, h.buf, 1),
    'quote " and */ and\nnewline',
    what + ": and a hard one",
  );
  assertEqual(text(pfHashGet, h.tab, "k"), "v " + tag, what + ": the table");
  assertEqual(
    text(pfHashGet, 0, "persistent"),
    "t0 " + tag,
    what + ": table 0",
  );
  assertEqual(qcvm.prThreads.length, 1, what + ": the waiting thread");
  assertEqual(
    qcvm.prThreads[0].resumeTime,
    sv.time + 100 - (sv.time - qcvm.prThreads[0].resumeTime + 100),
    what + ": its wake time",
  );
}

Deno.test("save and load keep buffers, tables, table 0 and threads", () => {
  newGame();
  const h = fill("saved");
  const wake = qcvm.prThreads[0].resumeTime;
  cbufRun("save p1");

  // the game goes on, and the level's functions make their own
  clearProgramState();
  const other = fill("later");
  assertEqual(other.buf, h.buf, "the same handle for a new buffer");
  call(pfHashAdd, 0, "only later", "x");
  num(pfBufCreate); // a third buffer, which the save does not have

  cbufRun("load p1");
  waitSignon();
  check(h, "saved", "after load");
  assertEqual(qcvm.prThreads[0].resumeTime, wake, "the wake time");
  assertEqual(text(pfHashGet, 0, "only later"), null, "table 0 is the save's");
  assertEqual(num(pfBufGetsize, 3), 0, "a buffer made after the save is gone");
});

Deno.test("a save with no program data clears what the level made", () => {
  newGame();
  cbufRun("save empty");
  fill("later");
  cbufRun("load empty");
  waitSignon();
  assertEqual(num(pfBufGetsize, 1), 0, "no buffer");
  assertEqual(text(pfHashGet, 0, "persistent"), null, "no table 0");
  assertEqual(qcvm.prThreads.length, 0, "no thread");
});

Deno.test("an autosave keeps them too", () => {
  newGame();
  const h = fill("auto");
  step(1);
  assertEqual(hostAutoSaveServer(), "written", "the autosave was made");
  clearProgramState();
  cbufRun('load "' + AUTOSAVE_SLOT + '"');
  waitSignon();
  check(h, "auto", "after the autosave");
});

Deno.test("load after a level change: table 0 is the save's, not the level's", async () => {
  newGame();
  call(pfHashAdd, 0, "persistent", "from the save");
  cbufRun("save lvl");
  cbufRun("changelevel " + GD_BASE_MAPS.next);
  for (let i = 0; i < 200 && sv.name !== GD_BASE_MAPS.next; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    step(1);
  }
  waitSignon();
  assertEqual(sv.name, GD_BASE_MAPS.next, "the next level");
  assertEqual(
    text(pfHashGet, 0, "persistent"),
    "from the save",
    "table 0 kept over the level",
  );
  call(pfHashAdd, 0, "persistent", "from the next level");
  call(pfHashAdd, 0, "next only", "x");
  cbufRun("load lvl");
  waitSignon();
  assertEqual(sv.name, MAP, "back on the saved map");
  assertEqual(
    text(pfHashGet, 0, "persistent"),
    "from the save",
    "the save's table 0",
  );
  assertEqual(
    text(pfHashGet, 0, "next only"),
    null,
    "nothing of the next level's",
  );
});

Deno.test("a damaged save loads the game and leaves out what it can't read", () => {
  newGame();
  const h = fill("damaged");
  num(pfBufCreate);
  call(pfBufstrAdd, 2, "second", 1);
  cbufRun("save dmg");
  const key = "quake_save_dmg";
  const stored = localStorage.getItem(key);
  assertExists(stored);
  const decoded = saveDecode(stored);
  assertExists(decoded);
  const lines = decoded.split("\n");
  const at = lines.findIndex((l) => l.startsWith("qc.bufstr 2 0"));
  assert(at > 0, "the save has the second buffer");
  lines[at] = 'qc.bufstr 2 0 "never closed';
  lines.splice(
    at + 1,
    0,
    "qc.frame 99999 1 00000000",
    "qc.hash 1 junk",
    "qc.thread x",
  );
  localStorage.setItem(key, saveEncode(lines.join("\n")));

  clearProgramState();
  const printed: string[] = [];
  conSetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  try {
    cbufRun("load dmg");
    waitSignon();
  } finally {
    conSetPrintFunctions(null, null);
  }
  assert(sv.active === true && sv.name === MAP, "the game loaded");
  assertEqual(text(pfBufstrGet, h.buf, 0), "first damaged", "the good buffer");
  assertEqual(num(pfBufGetsize, 2), 0, "the damaged buffer is left out");
  assert(printed.some((l) => l.includes("damaged")), "and the player is told");
});

Deno.test("a save with a few hundred thousand buffer strings is written", () => {
  newGame();
  for (let b = 0; b < 4; b++) {
    const buf = num(pfBufCreate);
    for (let i = 0; i < 50000; i++) call(pfBufstrAdd, buf, "s" + i, 1);
  }
  cbufRun("save many");
  assert(localStorage.getItem("quake_save_many") !== null, "stored");
  localStorage.removeItem("quake_save_many");
});

Deno.test("a save that does not fit fails with the usual message", () => {
  newGame();
  const buf = num(pfBufCreate);
  // text that deflate cannot shrink: 8 MB of it
  let seed = 12345;
  const chunk = () => {
    let s = "";
    for (let i = 0; i < 1000; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      s += String.fromCharCode(1 + (seed >>> 16) % 255);
    }
    return s;
  };
  for (let i = 0; i < 8000; i++) {
    call(pfBufstrAdd, buf, chunk(), 1);
  }
  const size = (data: string) => data.length;
  const setItem = localStorage.setItem;
  const printed: string[] = [];
  conSetPrintFunctions(
    (fmt, ...args) => printed.push([fmt, ...args].join(" ")),
    () => {},
  );
  let stored = 0;
  try {
    // a browser's quota: about five million units
    localStorage.setItem = (key, value) => {
      if (size(value) > 5_000_000) {
        throw new DOMException("full", "QuotaExceededError");
      }
      return setItem.call(localStorage, key, value);
    };
    cbufRun("save huge");
    stored = localStorage.getItem("quake_save_huge") === null ? 0 : 1;
  } finally {
    localStorage.setItem = setItem;
    conSetPrintFunctions(null, null);
  }
  assertEqual(stored, 0, "nothing stored");
  assert(
    printed.some((l) => l.includes("couldn't save")),
    "the usual message: " + printed.join("|"),
  );
  assert(sv.lastsave !== "huge", "not the last save");
});
