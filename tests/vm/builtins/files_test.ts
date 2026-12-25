// FRIK_FILE's file builtins: where QuakeC may read and write, and the lines
// fgets gives back.

import { assertEqual, assertExists } from "../../support/assert.ts";
import {
  pfBufLoadfile,
  pfBufWritefile,
  pfFclose,
  pfFcopy,
  pfFexists,
  pfFgets,
  pfFopen,
  pfFputs,
  pfFread,
  pfFremove,
  pfFrename,
  pfFseek,
  pfFsize,
  pfFsize64,
  pfFwrite,
  pfRmtree,
  PR_FILE_NAME_MAX,
  PR_FILES_QUOTA,
  PR_FOLDER_FILES_MAX,
  prFilesSetFolder,
  prFixFileName,
} from "../../../src/vm/builtins/files.ts";
import {
  pfGetgamedirinfo,
  pfSearchBegin,
  pfSearchEnd,
  pfSearchFopen,
  pfSearchGetfilemtime,
  pfSearchGetfilename,
  pfSearchGetfilesize,
  pfSearchGetsize,
  pfWhichpack,
} from "../../../src/vm/builtins/search.ts";
import {
  comAddVirtualFile,
  comEnsureFile,
  comUnfetchedSize,
} from "../../../src/fs/game_files.ts";
import { addStoredPak } from "../../support/stored_pak.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import {
  pfBufCreate,
  pfBufGetsize,
  pfBufstrAdd,
  pfHashAdd,
  pfHashCreatetab,
  pfHashGet,
} from "../../../src/vm/string_buffer.ts";
import { pfJsonGetLength, pfJsonParse } from "../../../src/vm/json.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../../src/vm/opcodes.ts";
import {
  type Builtin,
  clQcvm,
  prClearProgs,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../../../src/vm/progs.ts";
import {
  prAppendString,
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/vm/progs_strings.ts";
import { USER_FILE_PREFIX } from "../../../src/console/console_state.ts";
import {
  prHeapAlloc,
  prHeapClear,
  PRPointerError,
  prPtrGetU8,
  prPtrGlobal,
  prPtrSetU8,
} from "../../../src/vm/pointer.ts";

const READ = 0, APPEND = 1, WRITE = 2;

// Gives the active VM globals and a string table, as a loaded progs would
function prepare() {
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
}

function setup() {
  const saved = {
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStringsData: qcvm.prStringsData,
    prStringTempOfs: qcvm.prStringTempOfs,
    prArgc: qcvm.prArgc,
  };
  prepare();
  localStorage.clear();
  return () => {
    prClearProgs(qcvm);
    prHeapClear();
    localStorage.clear();
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    prSetStringsData(saved.prStringsData);
    qcvm.prStringTempOfs = saved.prStringTempOfs;
    qcvm.prArgc = saved.prArgc;
  };
}

function open(name: string, mode: number): number {
  qcvm.prArgc = 2;
  qcvm.prGlobalsInt[OFS_PARM0] = prAppendString(name);
  qcvm.prGlobalsFloat[OFS_PARM1] = mode;
  pfFopen();
  return qcvm.prGlobalsFloat[OFS_RETURN];
}

function puts(handle: number, text: string): void {
  qcvm.prArgc = 2;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
  qcvm.prGlobalsInt[OFS_PARM1] = prAppendString(text);
  pfFputs();
}

// the next line, or null at the end
function gets(handle: number): string | null {
  qcvm.prArgc = 1;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
  pfFgets();
  const ofs = qcvm.prGlobalsInt[OFS_RETURN];
  return ofs === 0 ? null : prGetString(ofs);
}

function close(handle: number): void {
  qcvm.prArgc = 1;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
  pfFclose();
}

function lines(name: string): string[] | null {
  const handle = open(name, READ);
  if (handle < 0) return null;
  const out: string[] = [];
  for (let line = gets(handle); line !== null; line = gets(handle)) {
    out.push(line);
  }
  close(handle);
  return out;
}

Deno.test("a QuakeC path stays under data/, and a config has no fallback", () => {
  for (const name of ["", "/etc/passwd", "../a", "a/../b", "c:x", "a\\b"]) {
    assertEqual(prFixFileName(name), null, "refused: " + name);
  }
  assertEqual(prFixFileName("save.txt")?.path, "data/save.txt", "under data/");
  assertEqual(prFixFileName("save.txt")?.fallback, "save.txt", "may be read");
  assertEqual(prFixFileName("config.cfg")?.fallback, null, "a user's config");
  assertEqual(
    prFixFileName("models/x.cfg")?.fallback,
    "models/x.cfg",
    "a model's cfg",
  );
});

Deno.test("fputs writes a file that fgets reads line by line after fclose", () => {
  const restore = setup();

  try {
    assertEqual(open("log.txt", READ), -1, "no such file");

    const out = open("log.txt", WRITE);
    assertEqual(out > 0, true, "opened");
    puts(out, "one\r\n");
    puts(out, "\n");
    puts(out, "three");
    close(out);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/log.txt"),
      "one\r\n\nthree",
      "stored",
    );
    assertEqual(lines("log.txt")?.join("|"), "one||three", "lines");

    const more = open("LOG.txt", APPEND);
    puts(more, "!\nfour\n");
    close(more);
    assertEqual(
      lines("log.txt")?.join("|"),
      "one||three!|four",
      "appended, names without case",
    );

    close(open("log.txt", WRITE));
    assertEqual(lines("log.txt")?.length, 0, "truncated");
  } finally {
    restore();
  }
});

Deno.test("a file left open is saved when the progs' files are closed", () => {
  const restore = setup();

  try {
    const first = open("a.txt", WRITE);
    const second = open("b.txt", WRITE);
    assertEqual(second !== first, true, "two handles");
    puts(first, "kept");
    prClearProgs(qcvm);
    prepare();
    assertEqual(lines("a.txt")?.join("|"), "kept", "saved");
    assertEqual(gets(second), null, "its handle is gone");
    assertEqual(open("x", 7), -1, "unsupported mode");
  } finally {
    restore();
  }
});

// n bytes at a pointer, as text
function heapText(p: number, n: number): string {
  let text = "";
  for (let i = 0; i < n; i++) text += String.fromCharCode(prPtrGetU8(p + i));
  return text;
}

/** A builtin's argument: { i } is an int */
type QcArg = string | number | { readonly i: number };

// Calls a builtin: a string is a string offset, a number a float, { i } an int
function call(fn: Builtin, ...args: QcArg[]): number {
  qcvm.prArgc = args.length;
  args.forEach((arg, i) => {
    const ofs = OFS_PARM0 + i * 3;
    if (typeof arg === "string") qcvm.prGlobalsInt[ofs] = prAppendString(arg);
    else if (typeof arg === "number") qcvm.prGlobalsFloat[ofs] = arg;
    else qcvm.prGlobalsInt[ofs] = arg.i;
  });
  fn();
  return qcvm.prGlobalsFloat[OFS_RETURN];
}

const callInt = (fn: Builtin, ...args: QcArg[]): number => {
  call(fn, ...args);
  return qcvm.prGlobalsInt[OFS_RETURN];
};

function storedKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/** The characters stored under a key */
function storedLength(key: string): number {
  const value = localStorage.getItem(key);
  assertExists(value, key);
  return value.length;
}

function written(name: string, text: string): void {
  const handle = open(name, WRITE);
  puts(handle, text);
  close(handle);
}

Deno.test("a path with a control character, a dot segment or an empty one is refused", () => {
  for (
    const name of [
      "a\0b",
      "a\nb",
      "./a",
      "a/./b",
      "a//b",
      "..",
      "a/..",
      "../x",
    ]
  ) {
    assertEqual(prFixFileName(name), null, "refused: " + JSON.stringify(name));
  }
  // percent signs and dots are only characters: the store never decodes them
  assertEqual(prFixFileName("%2e%2e/x")?.path, "data/%2e%2e/x");
  assertEqual(prFixFileName("a.b/c.d")?.path, "data/a.b/c.d");
});

Deno.test("fseek, fsize, fread and fwrite move through a file's bytes", () => {
  const restore = setup();

  try {
    const out = open("bin.dat", WRITE);
    const pointer = prAppendString("abcdefgh");
    assertEqual(callInt(pfFwrite, out, { i: pointer }, { i: 8 }), 8);
    assertEqual(callInt(pfFseek, out), 8, "the position after the write");
    assertEqual(callInt(pfFseek, out, { i: 2 }), 8, "was at 8, now at 2");
    puts(out, "XY");
    assertEqual(callInt(pfFsize, out), 8, "overwritten, not grown");
    assertEqual(callInt(pfFsize, out, { i: 4 }), 8, "was 8, cut to 4");
    assertEqual(callInt(pfFsize, out), 4);
    assertEqual(callInt(pfFsize, out, { i: 6 }), 4, "was 4, padded to 6");
    close(out);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/bin.dat"),
      "abXY\0\0",
    );

    const input = open("bin.dat", READ);
    const into = prHeapAlloc(8);
    for (let i = 0; i < 8; i++) prPtrSetU8(into + i, 0x2e);
    assertEqual(callInt(pfFread, input, { i: into }, { i: 3 }), 3);
    assertEqual(heapText(into, 8), "abX.....", "read into the heap");
    assertEqual(callInt(pfFread, input, { i: into }, { i: 8 }), 3, "the rest");
    assertEqual(callInt(pfFseek, input, { i: 1 }), 6, "at the end");
    assertEqual(callInt(pfFread, input, { i: into }, { i: 2 }), 2);
    assertEqual(
      heapText(into, 3),
      "bX\0",
      "an offset of 0 writes at the pointer",
    );
    assertEqual(
      callInt(pfFwrite, input, { i: into }, { i: 1 }),
      0,
      "read-only",
    );
    close(input);

    // 64-bit forms: low word, then high
    const again = open("bin.dat", READ);
    call(pfFsize64, again);
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 6);
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN + 1], 0);
    close(again);
  } finally {
    restore();
  }
});

Deno.test("fread and fwrite take a memalloc pointer, and a pointer into the globals", () => {
  const restore = setup();

  try {
    const out = open("heap.dat", WRITE);
    const p = prHeapAlloc(16);
    for (let i = 0; i < 6; i++) prPtrSetU8(p + 4 + i, 0x41 + i);
    assertEqual(callInt(pfFwrite, out, { i: p }, { i: 6 }, { i: 4 }), 6);
    close(out);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/heap.dat"),
      "ABCDEF",
    );

    const input = open("heap.dat", READ);
    const q = prHeapAlloc(16);
    assertEqual(callInt(pfFread, input, { i: q }, { i: 4 }, { i: 2 }), 4);
    assertEqual(heapText(q, 8), "\0\0ABCD\0\0", "dstoffset moves the start");
    close(input);

    // an &global: the bytes of the globals
    qcvm.prGlobalsInt[40] = 0x44434241;
    const again = open("heap.dat", WRITE);
    assertEqual(
      callInt(pfFwrite, again, { i: prPtrGlobal(40 * 4) }, { i: 4 }),
      4,
    );
    close(again);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/heap.dat"),
      "ABCD",
    );

    const back = open("heap.dat", READ);
    assertEqual(
      callInt(pfFread, back, { i: prPtrGlobal(41 * 4) }, { i: 4 }),
      4,
    );
    assertEqual(qcvm.prGlobalsInt[41], 0x44434241);
    close(back);
  } finally {
    restore();
  }
});

Deno.test("fread writes only into a temporary string, never the rest of the string table", () => {
  const restore = setup();

  try {
    const w = open("src.dat", WRITE);
    puts(w, "abcdefgh");
    close(w);
    const input = open("src.dat", READ);

    // a string the program holds: refused, and the bytes are untouched
    const held = prAppendString("........");
    assertEqual(held >= 1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH, true);
    let thrown = null;
    try {
      call(pfFread, input, { i: held }, { i: 3 });
    } catch (e) {
      thrown = e;
    }
    assertEqual(thrown instanceof PRPointerError, true, "refused");
    assertEqual(prGetString(held), "........", "not written");

    // the first byte of the string table too
    thrown = null;
    try {
      call(pfFread, input, { i: 1 + 0 }, { i: 1 << 20 });
    } catch (e) {
      thrown = e;
    }
    assertEqual(thrown instanceof PRPointerError, true, "past the buffers");

    // a temporary string's buffer is allowed
    assertEqual(callInt(pfFread, input, { i: 1 }, { i: 3 }), 3);
    assertEqual(heapText(1, 3), "abc", "written into a temp string");
    close(input);
  } finally {
    restore();
  }
});

Deno.test("fread and fwrite refuse a pointer that names no memory", () => {
  const restore = setup();

  try {
    const w = open("src.dat", WRITE);
    puts(w, "abcdefgh");
    close(w);
    const input = open("src.dat", READ);
    const out = open("bad.dat", WRITE);
    const heap = prHeapAlloc(8);
    const bad = [
      [0x20000000 + (1 << 24), 1], // past the heap
      [heap, 1 << 24], // a block that runs off it
      [0x30000000, 1], // a region with nothing in it
      [0x10000000 + 64 * 4, 1], // past the globals
      [heap, -1],
    ];
    for (const [ptr, n] of bad) {
      for (const fn of [pfFread, pfFwrite]) {
        const handle = fn === pfFread ? input : out;
        let thrown = null;
        try {
          call(fn, handle, { i: ptr }, { i: n });
        } catch (e) {
          thrown = e;
        }
        assertEqual(
          thrown !== null,
          true,
          "refused " + ptr.toString(16) + "," + n,
        );
      }
    }
    assertEqual(
      callInt(pfFread, input, { i: heap }, { i: 8 }),
      8,
      "still reads",
    );
  } finally {
    restore();
  }
});

Deno.test("a pointer or size outside the program's memory is a program error", () => {
  const restore = setup();

  try {
    const out = open("bin.dat", WRITE);
    const size = qcvm.prStringsSize;
    for (const [ptr, n] of [[0, 1], [size, 1], [1, size + 1], [1, -1]]) {
      let thrown = false;
      try {
        call(pfFwrite, out, { i: ptr }, { i: n });
      } catch {
        thrown = true;
      }
      assertEqual(thrown, true, "refused " + ptr + "," + n);
    }
    assertEqual(call(pfFwrite, out, { i: 1 }, { i: 0 }), 0, "nothing to write");
  } finally {
    restore();
  }
});

Deno.test("fopen and search_fopen read a file's bytes as Latin-1, past one decoding chunk", () => {
  const restore = setup();

  try {
    // Every byte but NUL, CR and LF in turn, 0x80-0x9F included, in lines of
    // 99 and 20000 bytes in all (search_fopen drops the line ends): more than the 8192 one decoding chunk
    const data = new Uint8Array(20000);
    let b = 1;
    for (let i = 0; i < data.length; i++) {
      if (i % 100 === 99) {
        data[i] = 10;
        continue;
      }
      while (b === 10 || b === 13 || b === 0) b = (b + 1) & 0xff;
      data[i] = b;
      b = (b + 1) & 0xff;
    }
    const expected = [];
    for (let at = 0; at < data.length; at += 100) {
      expected.push(String.fromCharCode(...data.subarray(at, at + 99)) + "\n");
    }
    comAddVirtualFile("data/latin1test.txt", data);
    comAddVirtualFile("srchlatin1/hi.txt", data);

    const direct = open("latin1test.txt", 3);
    assertEqual(direct >= 0, true, "fopen");
    const got = [];
    for (let line = gets(direct); line !== null; line = gets(direct)) {
      got.push(line);
    }
    assertEqual(got.join("") === expected.join(""), true, "fopen's text");

    const search = call(pfSearchBegin, "srchlatin1/*.txt", 0, 1);
    const handle = call(pfSearchFopen, search, 0);
    assertEqual(handle >= 0, true, "search_fopen");
    const found = [];
    for (let line = gets(handle); line !== null; line = gets(handle)) {
      found.push(line);
    }
    assertEqual(
      found.join("\n") + "\n" === expected.join(""),
      true,
      "search_fopen's text",
    );
    call(pfSearchEnd, search);
  } finally {
    restore();
  }
});

Deno.test("a file the page has yet to fetch opens with its size, and reads once it is here", async () => {
  const restore = setup();
  const printed: string[] = [];
  conSetPrintFunctions((_fmt, ...args) => printed.push(args.join(" ")), null);
  const told = () => printed.filter((m) => m.includes("latefile/")).length;
  const text = (s: string) => new TextEncoder().encode(s);

  try {
    await addStoredPak([
      ["sound/latefile/a.wav", text("one\ntwo")],
      ["sound/latefile/b.wav", text("three")],
      ["sound/latefile/c.wav", text("four\nfive")],
      ["sound/latefile/d.wav", text("six")],
    ]);
    const a = "sound/latefile/a.wav";
    const b = "sound/latefile/b.wav";
    const c = "sound/latefile/c.wav";
    const d = "sound/latefile/d.wav";

    assertEqual(open("sound/latefile/none.wav", READ), -1, "no such file");
    const handle = open(a, READ);
    assertEqual(handle >= 0, true, "fopen");
    qcvm.prArgc = 1;
    qcvm.prGlobalsFloat[OFS_PARM0] = handle;
    pfFsize();
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 7, "its size is known");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assertEqual(comUnfetchedSize(a), 7, "opening it fetched nothing");
    assertEqual(told(), 0, "nor said anything");

    assertEqual(gets(handle), null, "nothing to read yet");
    assertEqual(gets(handle), null, "nor now");
    assertEqual(told(), 1, "said once");
    await comEnsureFile(a); // the fetch the read started
    assertEqual(gets(handle), "one", "read from the start");
    assertEqual(gets(handle), "two", "to the end");
    assertEqual(gets(handle), null, "the end");
    close(handle);

    const search = call(pfSearchBegin, "sound/latefile/b.*", 0, 1);
    const found = call(pfSearchFopen, search, 0);
    assertEqual(found >= 0, true, "search_fopen");
    call(pfSearchEnd, search);
    assertEqual(gets(found), null, "nothing to read yet");
    await comEnsureFile(b);
    assertEqual(gets(found), "three", "search_fopen's text");
    close(found);

    const buf = call(pfBufCreate);
    assertEqual(call(pfBufLoadfile, c, buf), 0, "buf_loadfile");
    await comEnsureFile(c);
    assertEqual(call(pfBufLoadfile, c, buf), 1, "buf_loadfile, once here");
    assertEqual(call(pfBufGetsize, buf), 2, "its lines");

    assertEqual(call(pfFcopy, d, "copy.txt"), -1, "fcopy");
    await comEnsureFile(d);
    assertEqual(call(pfFcopy, d, "copy.txt"), 0, "fcopy, once here");
    assertEqual(lines("copy.txt")?.join(), "six", "the copy");
    assertEqual(told(), 4, "each said so");
  } finally {
    conSetPrintFunctions(null, null);
    restore();
  }
});

Deno.test("fopen mode 3 keeps the line ends fgets gives", () => {
  const restore = setup();

  try {
    written("lines.txt", "a\r\nb\nc");
    const handle = open("lines.txt", 3);
    assertEqual(gets(handle), "a\r\n");
    assertEqual(gets(handle), "b\n");
    assertEqual(gets(handle), "c");
    assertEqual(gets(handle), null);
  } finally {
    restore();
  }
});

Deno.test("fexists, fremove, frename, fcopy and rmtree work on written files only", () => {
  const restore = setup();

  try {
    written("save/a.txt", "one");
    written("save/sub/b.txt", "two");
    written("keep.txt", "three");
    assertEqual(call(pfFexists, "save/a.txt"), 1);
    assertEqual(call(pfFexists, "save"), 0, "a folder is not a file");
    assertEqual(call(pfFexists, "../x"), 0, "a refused path");

    assertEqual(call(pfFcopy, "save/a.txt", "copy.txt"), 0);
    assertEqual(lines("copy.txt")?.join("|"), "one");
    assertEqual(call(pfFcopy, "nothing.txt", "copy2.txt"), -1, "no source");
    assertEqual(call(pfFcopy, "a.txt", "../copy.txt"), -1, "refused target");

    assertEqual(call(pfFrename, "copy.txt", "moved.txt"), 0);
    assertEqual(call(pfFexists, "copy.txt"), 0);
    assertEqual(lines("moved.txt")?.join("|"), "one");
    assertEqual(call(pfFrename, "copy.txt", "moved2.txt"), -5, "gone");
    assertEqual(call(pfFrename, "moved.txt", "/abs"), -1, "refused target");

    assertEqual(call(pfFremove, "moved.txt"), 0);
    assertEqual(call(pfFremove, "moved.txt"), -5, "already gone");
    assertEqual(call(pfFremove, "..\\x"), -1);

    assertEqual(call(pfRmtree, ""), -1, "never everything");
    assertEqual(call(pfRmtree, "../"), -1);
    assertEqual(call(pfRmtree, "save/"), 0);
    assertEqual(call(pfFexists, "save/a.txt"), 0);
    assertEqual(call(pfFexists, "save/sub/b.txt"), 0);
    assertEqual(call(pfFexists, "keep.txt"), 1, "outside the folder");
    assertEqual(call(pfRmtree, "save"), -5, "nothing left");
    assertEqual(call(pfRmtree, "kee"), -5, "a prefix is not a folder");
  } finally {
    restore();
  }
});

Deno.test("a program with a folder writes only under it, and reads what it wrote", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/abc123");
  const before = new Set(storedKeys());

  try {
    written("save.txt", "mine");
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/csqc/abc123/save.txt"),
      "mine",
    );
    assertEqual(localStorage.getItem(USER_FILE_PREFIX + "data/save.txt"), null);
    assertEqual(lines("save.txt")?.join("|"), "mine");
    assertEqual(call(pfFexists, "save.txt"), 1);

    // a file the player or the game wrote is read, never changed
    localStorage.setItem(USER_FILE_PREFIX + "data/player.txt", "theirs");
    assertEqual(lines("player.txt")?.join("|"), "theirs");
    written("player.txt", "mine too");
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/player.txt"),
      "theirs",
    );
    assertEqual(lines("player.txt")?.join("|"), "mine too", "its own first");
    assertEqual(call(pfFremove, "player.txt"), 0);
    assertEqual(lines("player.txt")?.join("|"), "theirs", "the player's again");

    // every way to leave the folder is refused
    for (
      const name of [
        "../x.txt",
        "..",
        "a/../../x",
        "/abs.txt",
        "c:/x",
        "..\\x",
        "x\\y",
        "csqc/../x",
        "./x",
      ]
    ) {
      assertEqual(open(name, WRITE), -1, "fopen: " + JSON.stringify(name));
      assertEqual(
        call(pfFremove, name),
        -1,
        "fremove: " + JSON.stringify(name),
      );
      assertEqual(call(pfRmtree, name), -1, "rmtree: " + JSON.stringify(name));
      assertEqual(call(pfFcopy, "save.txt", name), -1, "fcopy to " + name);
      assertEqual(call(pfFrename, "save.txt", name), -1, "frename to " + name);
    }
    assertEqual(
      storedKeys().filter((key) =>
        !before.has(key) && key !== USER_FILE_PREFIX + "data/player.txt" &&
        !key.startsWith(USER_FILE_PREFIX + "data/csqc/abc123/")
      ).length,
      0,
      "nothing was written outside the folder",
    );

    // another program's folder is only a path to this one: it can't write there
    written("csqc/other/x.txt", "x");
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/csqc/other/x.txt"),
      null,
    );
    assertEqual(
      localStorage.getItem(
        USER_FILE_PREFIX + "data/csqc/abc123/csqc/other/x.txt",
      ),
      "x",
    );
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("a program's folder is capped at 4 MB, and a rename or copy can't get past it", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/quota");

  try {
    // a little under 1 MiB: with the key counted, a fourth whole MiB is over
    const chunk = prAppendString("x".repeat(1024 * 1024 - 1024));
    const out = open("big.bin", WRITE);
    let wrote = 0;
    for (let i = 0; i < 6; i++) {
      qcvm.prArgc = 2;
      qcvm.prGlobalsFloat[OFS_PARM0] = out;
      qcvm.prGlobalsInt[OFS_PARM1] = chunk;
      pfFputs();
      wrote = i + 1;
    }
    assertEqual(wrote, 6);
    close(out);
    const stored = localStorage.getItem(
      USER_FILE_PREFIX + "data/csqc/quota/big.bin",
    );
    assertExists(stored, "saved");
    assertEqual(stored.length <= PR_FILES_QUOTA, true, "capped");
    assertEqual(stored.length >= PR_FILES_QUOTA - 1024 * 1024, true, "filled");

    // the folder is full: another file gets what room is left, which is none
    // for a copy of this one
    assertEqual(call(pfFcopy, "big.bin", "copy.bin"), -2, "no room to copy");
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/csqc/quota/copy.bin"),
      null,
    );
    const second = open("more.txt", WRITE);
    puts(second, "x".repeat(2 * 1024 * 1024));
    close(second);
    assertEqual(
      (localStorage.getItem(USER_FILE_PREFIX + "data/csqc/quota/more.txt") ??
        "")
        .length < 2 * 1024 * 1024,
      true,
      "refused when over",
    );

    // another VM's folder doesn't count against this one
    prFilesSetFolder(qcvm, "csqc/fresh");
    written("a.txt", "fits");
    assertEqual(lines("a.txt")?.join("|"), "fits");
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("a VM's files are its own: another's handles are refused, and unloading one VM leaves the other's", () => {
  const restore = setup();

  try {
    const handle = open("mine.txt", WRITE);
    puts(handle, "kept");

    // the client's VM has handle 1 too, and unloading it leaves this one's
    prSwitchQCVM(clQcvm);
    const restoreClient = setup();
    try {
      assertEqual(open("theirs.txt", WRITE), handle, "the same number");
      puts(handle, "other");
      prClearProgs(clQcvm);
      prepare();
      assertEqual(
        localStorage.getItem(USER_FILE_PREFIX + "data/theirs.txt"),
        "other",
        "written back",
      );
      assertEqual(open("again.txt", WRITE), handle, "its handle is free");
    } finally {
      restoreClient();
      prSwitchQCVM(null);
    }

    puts(handle, "!");
    close(handle);
    assertEqual(lines("mine.txt")?.join("|"), "kept!");

    const again = open("mine.txt", APPEND);
    prClearProgs(qcvm);
    prepare();
    assertEqual(gets(again), null, "this VM's files are closed");
    assertEqual(open("full.txt", WRITE) > 0, true, "and the handle is free");
  } finally {
    restore();
  }
});

Deno.test("each VM has its own 256 files and 16 searches", () => {
  const restore = setup();

  try {
    const enc = new TextEncoder();
    comAddVirtualFile("capvm/a.txt", enc.encode("a"));
    for (let i = 0; i < 256; i++) {
      assertEqual(open("cap" + i, WRITE) > 0, true, "file " + i);
    }
    assertEqual(open("cap256", WRITE), -1, "the 257th");
    const sv = [];
    for (let i = 0; i < 16; i++) {
      sv.push(call(pfSearchBegin, "capvm/*", 0, 1));
    }
    assertEqual(call(pfSearchBegin, "capvm/*", 0, 1), -1, "the 17th search");

    prSwitchQCVM(clQcvm);
    const restoreClient = setup();
    try {
      assertEqual(open("clcap", WRITE) > 0, true, "the client's first file");
      assertEqual(
        call(pfSearchBegin, "capvm/*", 0, 1) >= 0,
        true,
        "the client's first search",
      );
    } finally {
      restoreClient();
      prSwitchQCVM(null);
    }
    assertEqual(call(pfSearchGetsize, sv[0]), 1, "the server's are kept");
  } finally {
    restore();
  }
});

Deno.test("prClearProgs saves written files, and ends searches, buffers, tables, JSON and the folder rule", () => {
  const restore = setup();
  prSwitchQCVM(clQcvm);
  const restoreClient = setup();

  try {
    comAddVirtualFile("unload/a.txt", new TextEncoder().encode("a"));
    prFilesSetFolder(clQcvm, "csqc/unload");
    const file = open("out.txt", WRITE);
    puts(file, "left open");
    const search = call(pfSearchBegin, "unload/*", 0, 1);
    assertEqual(search >= 0, true, "a search");
    const buf = call(pfBufCreate);
    call(pfBufstrAdd, buf, "text");
    assertEqual(call(pfBufGetsize, buf), 1);
    const table = call(pfHashCreatetab, 4);
    call(pfHashAdd, table, "k", 1);
    call(pfHashAdd, 0, "persistent", 1);
    assertEqual(call(pfHashGet, table, "k", 5), 1);
    const json = callInt(pfJsonParse, '{"a":1}');
    assertEqual(json !== 0, true, "a JSON tree");
    assertEqual(callInt(pfJsonGetLength, { i: json }), 1);

    prClearProgs(clQcvm);
    prepare();

    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/csqc/unload/out.txt"),
      "left open",
      "the file is written as fclose would",
    );
    assertEqual(gets(file), null, "the handle is not open");
    assertEqual(call(pfSearchGetsize, search), 0, "the search is gone");
    assertEqual(call(pfBufGetsize, buf), 0, "the buffer is gone");
    assertEqual(call(pfHashGet, table, "k", 5), 5, "the table is gone");
    assertEqual(call(pfHashGet, 0, "persistent", 5), 5, "and table 0");
    assertEqual(
      callInt(pfJsonGetLength, { i: json }),
      0,
      "the JSON tree is gone",
    );

    // a fresh program starts from nothing: first handles, no folder
    assertEqual(open("next.txt", WRITE), file, "the handle is free");
    close(file);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/next.txt"),
      "",
      "outside any folder",
    );
    assertEqual(call(pfBufCreate), buf, "the buffer handle is free");
  } finally {
    restoreClient();
    prSwitchQCVM(null);
    restore();
  }
});

Deno.test("the server's VM unloads the same way and keeps its builtin table", () => {
  const restore = setup();

  try {
    const builtins = qcvm.prBuiltins;
    const count = qcvm.prNumbuiltins;
    const extfields = qcvm.extfields;
    const table = qcvm.edictTable;
    extfields.alpha = 12;
    const file = open("sv.txt", WRITE);
    puts(file, "server");
    qcvm.prThreads.push({ resumeTime: 0, frames: [], self: 0, other: 0 });
    prHeapAlloc(16);
    qcvm.prDepth = 3;

    prClearProgs(svQcvm);
    prepare();

    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/sv.txt"),
      "server",
      "written back",
    );
    assertEqual(qcvm.progs, null);
    assertEqual(qcvm.edictTable, table, "still the live server's edicts");
    assertEqual(qcvm.prBuiltins, builtins, "the builtins stay bound");
    assertEqual(qcvm.prNumbuiltins, count);
    assertEqual(qcvm.extfields, extfields, "the object others hold");
    assertEqual(extfields.alpha, -1, "reset in place");
    assertEqual(qcvm.prThreads.length, 0, "threads freed");
    assertEqual(qcvm.prHeap.length, 0, "heap freed");
    assertEqual(qcvm.prHeapBlocks.size, 0);
    assertEqual(qcvm.prDepth, 0);
    assertEqual(open("sv2.txt", WRITE), file, "its handle is free");
  } finally {
    restore();
  }
});

Deno.test("buf_loadfile appends a file's lines and buf_writefile writes a buffer's", () => {
  const restore = setup();

  try {
    written("buf.txt", "one\ntwo\n");
    const bufno = call(pfBufCreate);
    assertEqual(bufno >= 1, true);
    assertEqual(call(pfBufLoadfile, "buf.txt", bufno), 1);
    qcvm.prArgc = 1;
    qcvm.prGlobalsFloat[OFS_PARM0] = bufno;
    pfBufGetsize();
    assertEqual(
      qcvm.prGlobalsFloat[OFS_RETURN],
      3,
      "the line after the last end",
    );
    assertEqual(call(pfBufLoadfile, "missing.txt", bufno), 0);
    assertEqual(call(pfBufLoadfile, "../x", bufno), 0, "refused");
    assertEqual(call(pfBufLoadfile, "buf.txt", 99), 0, "no such buffer");

    const out = open("out.txt", WRITE);
    assertEqual(call(pfBufWritefile, out, bufno), 1);
    assertEqual(call(pfBufWritefile, out, bufno, 1, 1), 1, "just one string");
    close(out);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/out.txt"),
      "one\ntwo\n\ntwo\n",
    );
    assertEqual(call(pfBufWritefile, 99, bufno), 0, "no such file");
  } finally {
    restore();
  }
});

Deno.test("search_begin lists matching files without case, and refuses patterns that leave the search path", () => {
  const restore = setup();

  try {
    const enc = new TextEncoder();
    comAddVirtualFile("srchtest/a.txt", enc.encode("alpha"));
    comAddVirtualFile("srchtest/B.TXT", enc.encode("be"));
    comAddVirtualFile("srchtest/c.dat", enc.encode("c"));
    comAddVirtualFile("srchtest/d./e.dat", enc.encode("e"));

    const handle = call(pfSearchBegin, "SrchTest/*.txt", 0, 1);
    assertEqual(handle >= 0, true);
    assertEqual(call(pfSearchGetsize, handle), 2);
    const names = [0, 1].map((i) => {
      call(pfSearchGetfilename, handle, i);
      return prGetString(qcvm.prGlobalsInt[OFS_RETURN]);
    }).sort();
    assertEqual(names.join("|").toLowerCase(), "srchtest/a.txt|srchtest/b.txt");
    call(pfSearchGetfilename, handle, 2);
    assertEqual(
      qcvm.prGlobalsInt[OFS_RETURN],
      0,
      "past the end is the null string",
    );
    assertEqual(call(pfSearchGetfilesize, handle, 0) > 0, true);
    call(pfSearchGetfilemtime, handle, 0);
    assertEqual(
      prGetString(qcvm.prGlobalsInt[OFS_RETURN]),
      "1970-01-01 00:00:00",
    );

    // search_fopen reads a found file
    const found = call(pfSearchFopen, handle, 0);
    assertEqual(found > 0, true);
    assertEqual(gets(found) !== null, true);

    call(pfSearchEnd, handle);
    assertEqual(call(pfSearchGetsize, handle), 0, "ended");

    assertEqual(call(pfSearchBegin, "nothing/*", 0, 1), -1, "no match is -1");
    for (
      const pattern of ["/etc/*", "c:/*", "..\\*", "./*", "a/./b*"]
    ) {
      assertEqual(call(pfSearchBegin, pattern, 0, 1), -1, pattern);
    }
    // a relative pattern is refused even when it names a listed file
    assertEqual(
      call(pfSearchBegin, "srchtest/d./e.dat", 0, 1),
      -1,
      "a pattern with ./",
    );

    // sixteen at a time
    const open16 = [];
    for (let i = 0; i < 16; i++) {
      open16.push(call(pfSearchBegin, "srchtest/*", 0, 1));
    }
    assertEqual(open16.every((h) => h >= 0), true);
    assertEqual(call(pfSearchBegin, "srchtest/*", 0, 1), -1, "the 17th");
    open16.forEach((h) => call(pfSearchEnd, h));
  } finally {
    restore();
  }
});

Deno.test("whichpack names where a file is, and getgamedirinfo lists game directories", () => {
  const restore = setup();

  try {
    comAddVirtualFile("whichtest.txt", new TextEncoder().encode("x"));
    call(pfWhichpack, "whichtest.txt");
    assertEqual(
      prGetString(qcvm.prGlobalsInt[OFS_RETURN]),
      "",
      "a loose file outside a directory",
    );
    call(pfWhichpack, "no/such/file.txt");
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 0);
    call(pfGetgamedirinfo, 9999, 0);
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 0, "no such directory");
  } finally {
    restore();
  }
});

Deno.test("files open together share a program's quota, however many there are", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/shared");

  try {
    const handles = ["a.bin", "b.bin", "c.bin"].map((name) =>
      open(name, WRITE)
    );
    const chunk = "x".repeat(512 * 1024);
    for (let round = 0; round < 3; round++) {
      for (const handle of handles) puts(handle, chunk);
    }
    for (const handle of handles) close(handle);
    let total = 0;
    for (const key of storedKeys()) {
      if (key.includes("data/csqc/shared/")) {
        total += storedLength(key);
      }
    }
    assertEqual(total <= PR_FILES_QUOTA, true, "stored " + total);
    assertEqual(total > PR_FILES_QUOTA - 1024 * 1024, true, "and it filled");

    // one file opened twice counts once, not twice
    const first = open("d.bin", WRITE);
    const second = open("d.bin", WRITE);
    for (let i = 0; i < 6; i++) {
      puts(first, chunk);
      puts(second, chunk);
    }
    close(first);
    close(second);
    total = 0;
    for (const key of storedKeys()) {
      if (key.includes("data/csqc/shared/")) {
        total += storedLength(key);
      }
    }
    assertEqual(total <= PR_FILES_QUOTA, true, "still within: " + total);
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("fcopy refuses a file past the size cap, with or without a folder", () => {
  const restore = setup();
  comAddVirtualFile("data/huge.bin", new Uint8Array(PR_FILES_QUOTA + 1));

  try {
    assertEqual(call(pfFcopy, "huge.bin", "copy.bin"), -2);
    assertEqual(localStorage.getItem(USER_FILE_PREFIX + "data/copy.bin"), null);
  } finally {
    restore();
  }
});

Deno.test("a program can't pad a file past the size cap, with or without a folder", () => {
  const restore = setup();

  try {
    const out = open("big.dat", WRITE);
    puts(out, "abc");
    for (const size of [0x7fffffff, 0x20000000, PR_FILES_QUOTA + 1]) {
      assertEqual(callInt(pfFsize, out, { i: size }), 3, "refused " + size);
    }
    // a high word above 0 is far past the cap
    qcvm.prArgc = 2;
    qcvm.prGlobalsFloat[OFS_PARM0] = out;
    qcvm.prGlobalsInt[OFS_PARM1] = 5;
    qcvm.prGlobalsInt[OFS_PARM1 + 1] = 1;
    pfFsize64();
    assertEqual(qcvm.prGlobalsInt[OFS_RETURN], 3, "fsize64 refused");
    assertEqual(callInt(pfFsize, out), 3, "unchanged");

    // a write far past the end is refused, not padded
    assertEqual(callInt(pfFseek, out, { i: 0x7fffffff }), 3);
    puts(out, "x");
    assertEqual(callInt(pfFsize, out), 3, "fputs past the cap wrote nothing");
    callInt(pfFseek, out, { i: PR_FILES_QUOTA });
    assertEqual(
      callInt(pfFwrite, out, { i: prAppendString("y") }, { i: 1 }),
      0,
      "fwrite past the cap",
    );
    close(out);
    assertEqual(localStorage.getItem(USER_FILE_PREFIX + "data/big.dat"), "abc");

    // up to the cap is allowed
    const ok = open("ok.dat", WRITE);
    assertEqual(callInt(pfFsize, ok, { i: PR_FILES_QUOTA }), 0);
    assertEqual(callInt(pfFsize, ok), PR_FILES_QUOTA);
    close(ok);
  } finally {
    restore();
  }
});

Deno.test("fopen with every handle taken leaves a stored file as it was", () => {
  const restore = setup();

  try {
    written("keep.txt", "precious");
    const handles = [];
    for (let i = 0; i < 256; i++) {
      const handle = open("h" + i + ".txt", WRITE);
      assertEqual(handle > 0, true, "handle " + i);
      handles.push(handle);
    }
    assertEqual(open("keep.txt", WRITE), -1, "no handle left");
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/keep.txt"),
      "precious",
      "not truncated",
    );
    assertEqual(open("keep2.txt", WRITE), -1);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/keep2.txt"),
      null,
      "not created",
    );
    for (const handle of handles) close(handle);
  } finally {
    restore();
  }
});

// The bytes a program's folder takes in the settings store: each key and value
function folderCost(part: string): { cost: number; count: number } {
  let cost = 0, count = 0;
  for (const key of storedKeys()) {
    if (key.includes(part)) {
      cost += key.length + storedLength(key);
      count++;
    }
  }
  return { cost, count };
}

Deno.test("a program can't fill the store with empty files under long names", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/names");

  try {
    const pad = "n".repeat(PR_FILE_NAME_MAX - 8);
    let refused = 0;
    for (let i = 0; i < PR_FOLDER_FILES_MAX * 3; i++) {
      const handle = open(pad + String(i).padStart(8, "0"), WRITE);
      if (handle > 0) close(handle);
      else refused++;
    }
    const { cost, count } = folderCost("data/csqc/names/");
    assertEqual(count <= PR_FOLDER_FILES_MAX, true, "files kept: " + count);
    assertEqual(refused > 0, true, "the rest were refused");
    assertEqual(cost <= PR_FILES_QUOTA, true, "keys and values: " + cost);

    // a file that is already there is still opened
    assertEqual(open(pad + "00000000", APPEND) > 0, true, "an old file opens");
    // and a refused fopen left nothing behind
    assertEqual(open(pad + "99999999", WRITE), -1);
    assertEqual(
      localStorage.getItem(
        USER_FILE_PREFIX + "data/csqc/names/" + pad + "99999999",
      ),
      null,
    );
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("key names count against a program's quota", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/keys");

  try {
    // the content is under the quota by less than the keys take
    const pad = "k".repeat(PR_FILE_NAME_MAX - 4);
    const body = "x".repeat(Math.floor(PR_FILES_QUOTA / 8) - 64);
    let made = 0;
    for (let i = 0; i < 16; i++) {
      const handle = open(pad + String(i).padStart(4, "0"), WRITE);
      if (handle < 0) break;
      puts(handle, body);
      close(handle);
      if (
        localStorage.getItem(
          USER_FILE_PREFIX + "data/csqc/keys/" + pad +
            String(i).padStart(4, "0"),
        ) !== ""
      ) made++;
    }
    const { cost } = folderCost("data/csqc/keys/");
    assertEqual(cost <= PR_FILES_QUOTA, true, "within: " + cost);
    assertEqual(made, 7, "an eighth does not fit once keys count");
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("a file name over the cap is refused", () => {
  const restore = setup();

  try {
    const name = "a".repeat(PR_FILE_NAME_MAX);
    assertEqual(prFixFileName(name) !== null, true, "at the cap");
    assertEqual(prFixFileName(name + "a"), null, "over it");
    assertEqual(open(name, WRITE) > 0, true, "opens");
    assertEqual(open(name + "a", WRITE), -1, "refused");
    assertEqual(call(pfFexists, name + "a"), 0);
  } finally {
    restore();
  }
});

Deno.test("buf_writefile reports a write the quota refused", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/bufw");

  try {
    const bufno = call(pfBufCreate);
    const line = "y".repeat(99);
    for (let i = 0; i < 20; i++) call(pfBufstrAdd, bufno, line, 1);

    // room for a few lines, not the twenty
    const fill = open("fill.bin", WRITE);
    const chunk = "x".repeat(1024 * 1024);
    for (let i = 0; i < 3; i++) puts(fill, chunk);
    puts(fill, "x".repeat(1024 * 1024 - 1024));
    close(fill);

    const out = open("out.txt", WRITE);
    assertEqual(call(pfBufWritefile, out, bufno), 0, "refused");
    close(out);
    const stored = localStorage.getItem(
      USER_FILE_PREFIX + "data/csqc/bufw/out.txt",
    );
    assertExists(stored, "saved");
    assertEqual(stored.length < 20 * 100, true, "not all written");
    assertEqual(folderCost("data/csqc/bufw/").cost <= PR_FILES_QUOTA, true);

    // with room, it reports success
    prFilesSetFolder(qcvm, "csqc/bufw2");
    const ok = open("out.txt", WRITE);
    assertEqual(call(pfBufWritefile, ok, bufno), 1, "written");
    close(ok);
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("removing, renaming and closing give a program's folder its room back", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/room");

  try {
    const fill = (name: string) => {
      const handle = open(name, WRITE);
      for (let i = 0; i < 5; i++) puts(handle, "x".repeat(1024 * 1024));
      close(handle);
      return folderCost("data/csqc/room/").cost;
    };
    const full = fill("a.bin");
    assertEqual(full > PR_FILES_QUOTA - 1024 * 1024, true, "filled: " + full);
    assertEqual(open("b.bin", WRITE) > 0, true, "an empty file still fits");
    assertEqual(call(pfFrename, "a.bin", "c.bin"), 0, "renamed in place");
    assertEqual(call(pfFexists, "a.bin"), 0, "moved");

    assertEqual(call(pfFremove, "c.bin"), 0);
    assertEqual(
      fill("d.bin") > PR_FILES_QUOTA - 1024 * 1024,
      true,
      "room again",
    );
    assertEqual(call(pfRmtree, "d.bin"), 0);
    assertEqual(
      fill("e.bin") > PR_FILES_QUOTA - 1024 * 1024,
      true,
      "and again",
    );

    // a file cut shorter and closed gives back what it was
    const cut = open("e.bin", APPEND);
    callInt(pfFsize, cut, { i: 10 });
    close(cut);
    assertEqual(folderCost("data/csqc/room/").cost < 1024, true, "cut");
    assertEqual(fill("f.bin") > PR_FILES_QUOTA - 1024 * 1024, true, "room");
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});

Deno.test("renaming a file that is still open doesn't get past the folder quota", () => {
  const restore = setup();
  prFilesSetFolder(qcvm, "csqc/rn");

  try {
    const first = open("a.bin", WRITE);
    for (let i = 0; i < 3; i++) puts(first, "x".repeat(1024 * 1024));
    close(first);

    const again = open("a.bin", APPEND);
    assertEqual(call(pfFrename, "a.bin", "b.bin"), -5, "no room for both");
    close(again);
    assertEqual(
      folderCost("data/csqc/rn/").cost <= PR_FILES_QUOTA,
      true,
      "within the quota",
    );

    // closed, a rename frees what it moves
    assertEqual(call(pfFrename, "a.bin", "b.bin"), 0, "renamed");
    const more = open("c.bin", WRITE);
    puts(more, "x".repeat(512 * 1024));
    close(more);
    assertEqual(folderCost("data/csqc/rn/").cost <= PR_FILES_QUOTA, true);
    assertEqual(call(pfFrename, "c.bin", "d.bin"), 0, "moves within the room");
  } finally {
    prFilesSetFolder(qcvm, null);
    restore();
  }
});
