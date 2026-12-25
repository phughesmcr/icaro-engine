// shared_builtins.ts, string_buffer.ts and json.ts: the builtins both of
// Quakespasm-Spiked's and FTEQW's VMs have and the server's table has not. Each
// call sets the parm slots and prArgc as the VM would, on a VM of its own.

import {
  assert,
  assertEqual,
  assertJson,
  assertNear,
} from "../support/assert.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../src/vm/opcodes.ts";
import {
  type Builtin,
  EdictFieldAccessor,
  prClearProgs,
  qcvm,
} from "../../src/vm/progs.ts";
import { GlobalVars, GLOBALVARS_COUNT } from "../../src/vm/progdefs.ts";
import {
  prGetString,
  prSetStringsData,
  prZoneString,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../src/vm/progs_strings.ts";
import { ComParser } from "../../src/util/tokenize.ts";
import {
  pfArgescape,
  pfArgvEndIndex,
  pfArgvStartIndex,
  pfBitshift,
  pfCrc16,
  pfDigestHex,
  pfFtou,
  pfInstr,
  pfLogarithm,
  pfRotatevectorsbyangle,
  pfRotatevectorsbyvectors,
  pfStrtrim,
  pfUriEscape,
  pfUriUnescape,
  pfUtof,
} from "../../src/vm/shared_builtins.ts";
import {
  prStrbufClear,
  prStrbufLoad,
  prStrbufSave,
} from "../../src/vm/string_buffer.ts";
import { SAVE_BLOCK } from "../../src/server/precache.ts";
import {
  pfBufCopy,
  pfBufCreate,
  pfBufCvarlist,
  pfBufDel,
  pfBufGetsize,
  pfBufImplode,
  pfBufSort,
  pfBufstrAdd,
  pfBufstrFind,
  pfBufstrFree,
  pfBufstrGet,
  pfBufstrSet,
  pfHashAdd,
  pfHashCreatetab,
  pfHashDelete,
  pfHashDestroytab,
  pfHashGet,
  pfHashGetkey,
  prWildcmp,
} from "../../src/vm/string_buffer.ts";
import {
  pfJsonFindObjectChild,
  pfJsonFree,
  pfJsonGetChildAtIndex,
  pfJsonGetFloat,
  pfJsonGetInteger,
  pfJsonGetLength,
  pfJsonGetName,
  pfJsonGetString,
  pfJsonGetValueType,
  pfJsonParse,
} from "../../src/vm/json.ts";
import { pfTokenize } from "../../src/vm/builtins/tokenize.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { cvarRegisterVariable } from "../../src/console/cvar.ts";

// Gives the active VM globals and a string table, as a loaded progs would
function prepare() {
  const buffer = new ArrayBuffer(128 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
}

// Fresh globals, strings and tables for fn; the VM is put back after it
function withVM(fn: () => void): void {
  const saved = {
    float: qcvm.prGlobalsFloat,
    int: qcvm.prGlobalsInt,
    strings: qcvm.prStringsData,
    size: qcvm.prStringsSize,
    tempOfs: qcvm.prStringTempOfs,
    argc: qcvm.prArgc,
    struct: qcvm.prGlobalStruct,
  };
  prClearProgs(qcvm);
  prepare();
  try {
    return fn();
  } finally {
    prClearProgs(qcvm);
    qcvm.prGlobalsFloat = saved.float;
    qcvm.prGlobalsInt = saved.int;
    qcvm.prStringsData = saved.strings;
    qcvm.prStringsSize = saved.size;
    qcvm.prStringTempOfs = saved.tempOfs;
    qcvm.prArgc = saved.argc;
    qcvm.prGlobalStruct = saved.struct;
  }
}

/** A string, a float, an int or a vector */
type Arg = string | number | { i: number } | number[];

// Calls fn with args
function call(fn: Builtin, ...args: Arg[]): void {
  args.forEach((arg, i) => {
    const ofs = OFS_PARM0 + i * 3;
    if (typeof arg === "string") {
      qcvm.prGlobalsInt[ofs] = prZoneString(arg);
    } else if (typeof arg === "object" && "i" in arg) {
      qcvm.prGlobalsInt[ofs] = arg.i;
    } else if (Array.isArray(arg)) {
      arg.forEach((x, k) => qcvm.prGlobalsFloat[ofs + k] = x);
    } else {
      qcvm.prGlobalsFloat[ofs] = arg;
    }
  });
  qcvm.prArgc = args.length;
  qcvm.prGlobalsInt[OFS_RETURN] = 0;
  fn();
}

// the JSON builtins take handles and indexes as ints
const ints = (args: Arg[]) =>
  args.map((a) => typeof a === "number" ? { i: a } : a);

const jcall = (fn: Builtin, ...a: Arg[]) => call(fn, ...ints(a));

const num = () => qcvm.prGlobalsFloat[OFS_RETURN];
const int = () => qcvm.prGlobalsInt[OFS_RETURN];
const str = () => {
  const ofs = qcvm.prGlobalsInt[OFS_RETURN];
  return ofs === 0 ? null : prGetString(ofs);
};

function run(fn: Builtin, ...args: Arg[]): number {
  call(fn, ...args);
  return num();
}

Deno.test("common builtins: bitshift is C's shift, defined past 31 places", () =>
  withVM(() => {
    assertEqual(run(pfBitshift, 1, 4), 16, "left");
    assertEqual(run(pfBitshift, 256, -4), 16, "right");
    assertEqual(run(pfBitshift, -16, -2), -4, "arithmetic right");
    assertEqual(run(pfBitshift, 1, 40), 0, "left past 32");
    assertEqual(run(pfBitshift, -1, -40), -1, "right past 32 of a negative");
    assertEqual(run(pfBitshift, 5, -40), 0, "right past 32");
  }));

Deno.test("common builtins: log is natural, or to a base", () =>
  withVM(() => {
    assertNear(run(pfLogarithm, Math.E), 1, 1e-6, "ln e");
    assertNear(run(pfLogarithm, 8, 2), 3, 1e-6, "log2 8");
    assert(run(pfLogarithm, 0) === -Infinity, "log 0");
  }));

Deno.test("common builtins: ftou and utof keep the bits", () =>
  withVM(() => {
    call(pfFtou, 3000000000);
    assertEqual(int() >>> 0, 3000000000, "ftou");
    qcvm.prGlobalsInt[OFS_PARM0] = 0xabcdef | 0;
    qcvm.prArgc = 1;
    pfUtof();
    assertEqual(num(), 0xabcdef, "utof");
    qcvm.prGlobalsInt[OFS_PARM0] = 0xabcd;
    qcvm.prGlobalsFloat[OFS_PARM1] = 4;
    qcvm.prGlobalsFloat[OFS_PARM2] = 8;
    qcvm.prArgc = 3;
    pfUtof();
    assertEqual(num(), 0xbc, "utof with a shift and count");
  }));

Deno.test("common builtins: strtrim, instr and argescape", () =>
  withVM(() => {
    call(pfStrtrim, " \t hello world \r\n");
    assertEqual(str(), "hello world", "strtrim");
    call(pfStrtrim, "  \t ");
    assertEqual(str(), "", "all white space is empty, not null");
    call(pfInstr, "hello world", "o w");
    assertEqual(str(), "o world", "instr is what is left");
    call(pfInstr, "hello", "x");
    assertEqual(str(), null, "instr, not found");
    call(pfArgescape, "plain");
    assertEqual(str(), '"plain"', "a plain string");
    call(pfArgescape, 'say "hi"\n');
    assertEqual(str(), '\\"say \\"hi\\"\\n"', "quotes and line ends");
    for (const t of ['say "hi" now', "a\\\"b $x\n\t'q'", "\\", '"']) {
      call(pfArgescape, t);
      const p = new ComParser(str() + " tail", true);
      assert(p.next() && p.token === t, "round trip of " + JSON.stringify(t));
      assert(p.next() && p.token === "tail" && !p.next(), "one token only");
    }
  }));

Deno.test("common builtins: crc16 is Quake's CRC, and digest_hex FTEQW's", () =>
  withVM(() => {
    assertEqual(run(pfCrc16, 0, "123456789"), 0x29b1, "crc16");
    assertEqual(run(pfCrc16, 1, "ABC"), run(pfCrc16, 0, "abc"), "case");
    assertEqual(run(pfCrc16, 0, "1234", "56789"), 0x29b1, "joined");
    const hex = (name: string, data: string) => {
      call(pfDigestHex, name, data);
      return str();
    };
    assertEqual(hex("MD4", "abc"), "a448017aaf21d8525fc10ae87aa6729d", "MD4");
    assertEqual(hex("MD5", "abc"), "900150983cd24fb0d6963f7d28e17f72", "MD5");
    assertEqual(
      hex("SHA1", "abc"),
      "a9993e364706816aba3e25717850c26c9cd0d89d",
      "SHA1",
    );
    assertEqual(
      hex("SHA256", "abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "SHA256",
    );
    assertEqual(hex("SHA2-256", "abc"), hex("SHA256", "abc"), "SHA2-256");
    assertEqual(hex("nonsense", "abc"), null, "an unknown digest");
  }));

Deno.test("common builtins: uri_escape works on bytes, uri_unescape is lenient", () =>
  withVM(() => {
    call(pfUriEscape, "a b/c\xe9~.-_");
    assertEqual(str(), "a%20b%2Fc%E9%7E.-_", "escape");
    call(pfUriUnescape, "a%20b%2fc%E9+%zz%4");
    assertEqual(str(), "a b/c\xe9+%zz%4", "unescape keeps what isn't hex");
    call(pfUriUnescape, "%2520");
    assertEqual(str(), "%20", "one pass");
  }));

Deno.test("common builtins: argv_start_index and argv_end_index are offsets into the tokenized string", () =>
  withVM(() => {
    const text = '  foo "bar baz"  qux';
    call(pfTokenize, text);
    assertEqual(num(), 3, "tokens");
    assertEqual(run(pfArgvStartIndex, 0), 2, "start 0");
    assertEqual(run(pfArgvEndIndex, 0), 5, "end 0");
    assertEqual(run(pfArgvStartIndex, 1), 6, "start 1 is the quote");
    assertEqual(run(pfArgvEndIndex, 1), 15, "end 1 is past the quote");
    assertEqual(run(pfArgvStartIndex, -1), 17, "from the end");
    assertEqual(run(pfArgvStartIndex, 3), -1, "past the last");
  }));

Deno.test("common builtins: rotatevectors turn v_forward, v_right and v_up", () =>
  withVM(() => {
    const g = new GlobalVars(
      new EdictFieldAccessor(
        new ArrayBuffer(GLOBALVARS_COUNT * 4),
        0,
        GLOBALVARS_COUNT,
      ),
    );
    g.v_forward = [1, 0, 0];
    g.v_right = [0, -1, 0];
    g.v_up = [0, 0, 1];
    qcvm.prGlobalStruct = g;
    call(pfRotatevectorsbyangle, [0, 90, 0]);
    assertNear(g.v_forward[0], 0, 1e-5, "forward x");
    assertNear(g.v_forward[1], 1, 1e-5, "forward y");
    assertNear(g.v_right[0], 1, 1e-5, "right x");
    assertNear(g.v_up[2], 1, 1e-5, "up z");

    // the same turn, as the axes it makes (yaw 90: forward y, right x)
    g.v_forward.set([1, 0, 0]);
    g.v_right.set([0, -1, 0]);
    g.v_up.set([0, 0, 1]);
    call(pfRotatevectorsbyvectors, [0, 1, 0], [1, 0, 0], [0, 0, 1]);
    assertNear(g.v_forward[1], 1, 1e-5, "by vectors: forward y");
    assertNear(g.v_right[0], 1, 1e-5, "by vectors: right x");
  }));

// buffers

Deno.test("string buffers: add, get, set, free and size", () =>
  withVM(() => {
    const buf = run(pfBufCreate);
    assertEqual(buf, 1, "the first handle");
    assertEqual(run(pfBufstrAdd, buf, "b", 1), 0, "appended");
    assertEqual(run(pfBufstrAdd, buf, "a", 1), 1, "appended again");
    assertEqual(run(pfBufGetsize, buf), 2, "size");
    call(pfBufstrGet, buf, 1);
    assertEqual(str(), "a", "get");
    call(pfBufstrGet, buf, 2);
    assertEqual(str(), null, "past the end is null");
    call(pfBufstrGet, buf, -1);
    assertEqual(str(), null, "negative is null");
    call(pfBufstrSet, buf, 4, "e");
    assertEqual(run(pfBufGetsize, buf), 5, "set grows with holes");
    call(pfBufstrGet, buf, 3);
    assertEqual(str(), null, "a hole is null");
    assertEqual(run(pfBufstrAdd, buf, "c", 0), 2, "order 0 fills a hole");
    call(pfBufstrFree, buf, 0);
    call(pfBufstrGet, buf, 0);
    assertEqual(str(), null, "freed");
    assertEqual(run(pfBufGetsize, buf), 5, "free keeps the size");
    // an invalid handle does nothing, whatever the call
    assertEqual(run(pfBufGetsize, 9), 0, "size of nothing");
    call(pfBufstrSet, 9, 0, "x");
    assertEqual(run(pfBufstrAdd, 9, "x", 1), -1, "add to nothing");
  }));

Deno.test("string buffers: sort compacts and orders, implode joins, copy and del", () =>
  withVM(() => {
    const buf = run(pfBufCreate, "string");
    for (const s of ["pear", "apple", "fig"]) run(pfBufstrAdd, buf, s, 1);
    call(pfBufstrFree, buf, 1);
    call(pfBufstrSet, buf, 3, "cherry");
    call(pfBufSort, buf, 0, 0);
    assertEqual(run(pfBufGetsize, buf), 3, "the hole is gone");
    call(pfBufImplode, buf, ",");
    assertEqual(str(), "cherry,fig,pear", "ascending");
    call(pfBufSort, buf, 0, 1);
    call(pfBufImplode, buf, "+");
    assertEqual(str(), "pear+fig+cherry", "backward");
    call(pfBufSort, buf, 1, 0);
    call(pfBufstrGet, buf, 0);
    assertEqual(str(), "cherry", "by the first letter");

    const other = run(pfBufCreate);
    call(pfBufstrAdd, other, "old", 1);
    call(pfBufCopy, buf, other);
    assertEqual(run(pfBufGetsize, other), 3, "copied over");
    call(pfBufstrGet, other, 0);
    assertEqual(str(), "cherry", "copied");
    call(pfBufDel, other);
    assertEqual(run(pfBufGetsize, other), 0, "deleted");
    assertEqual(run(pfBufCreate), other, "the slot is reused");
  }));

Deno.test("string buffers: bufstr_find matches, buf_create refuses other types", () =>
  withVM(() => {
    assertEqual(run(pfBufCreate, "float"), -1, "an unknown type");
    const buf = run(pfBufCreate);
    for (const s of ["alpha", "beta", "gamma", "alphabet"]) {
      run(pfBufstrAdd, buf, s, 1);
    }
    assertEqual(run(pfBufstrFind, buf, "beta", 1), 1, "exact");
    assertEqual(run(pfBufstrFind, buf, "alp", 2), 0, "start");
    assertEqual(run(pfBufstrFind, buf, "bet", 3), 3, "end");
    assertEqual(run(pfBufstrFind, buf, "mm", 4), 2, "inside");
    assertEqual(run(pfBufstrFind, buf, "al*t", 0), 3, "a pattern");
    assertEqual(run(pfBufstrFind, buf, "alp", 2, 1), 3, "from an index");
    assertEqual(run(pfBufstrFind, buf, "alp", 2, 0, 0), -1, "no step");
    assertEqual(run(pfBufstrFind, buf, "zzz", 4), -1, "not found");
    assert(prWildcmp("a?c*", "abcdef"), "? and *");
    assert(!prWildcmp("a?c", "abcd"), "no trailing match");
  }));

Deno.test("string buffers: buf_cvarlist lists matching cvars sorted", () =>
  withVM(() => {
    for (const name of ["zz_pr15_b", "zz_pr15_a", "zz_other"]) {
      cvarRegisterVariable(new Cvar(name, "0"));
    }
    const buf = run(pfBufCreate);
    call(pfBufCvarlist, buf, "zz_pr15", "");
    call(pfBufImplode, buf, " ");
    assertEqual(str(), "zz_pr15_a zz_pr15_b", "prefix");
    call(pfBufCvarlist, buf, "zz_*", "*other");
    call(pfBufImplode, buf, " ");
    assertEqual(str(), "zz_pr15_a zz_pr15_b", "pattern and antipattern");
  }));

Deno.test("string buffers: a program holds only so many, and they go with it", () =>
  withVM(() => {
    let last = 0;
    for (let i = 0; i < 70; i++) last = run(pfBufCreate);
    assertEqual(last, -1, "no 65th buffer");
    const buf = 1;
    call(pfBufstrSet, buf, 70000, "x");
    assertEqual(run(pfBufGetsize, buf), 0, "an index past the cap is dropped");
    prClearProgs(qcvm);
    prepare();
    assertEqual(run(pfBufGetsize, buf), 0, "freed with the VM");
    assertEqual(run(pfBufCreate), 1, "a clean table");
  }));

// hash tables

Deno.test("hash tables: add replaces, HASH_ADD keeps duplicates, types filter", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 64, 2);
    assertEqual(tab, 1, "the first table is 1: 0 is the game's");
    call(pfHashAdd, tab, "k", [5, 0, 0]);
    call(pfHashAdd, tab, "k", [6, 0, 0]);
    call(pfHashGet, tab, "k");
    assertEqual(num(), 6, "the second add replaced");
    call(pfHashAdd, tab, "d", [1, 0, 0], 512);
    call(pfHashAdd, tab, "d", [2, 0, 0], 512);
    call(pfHashGet, tab, "d", [0, 0, 0], 0, 1);
    assertEqual(num(), 2, "HASH_ADD: the second duplicate");
    call(pfHashAdd, tab, "d", [9, 0, 0], 512 + 256);
    call(pfHashGet, tab, "d", [0, 0, 0], 0, 0);
    assertEqual(num(), 2, "HASH_ADD | HASH_REPLACE took the first one out");
    call(pfHashGet, tab, "d", [0, 0, 0], 0, 1);
    assertEqual(num(), 9, "and added the new one");
    call(pfHashGet, tab, "none", [7, 8, 9]);
    assertJson(
      [...qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3)],
      [7, 8, 9],
      "the default",
    );
    call(pfHashGet, tab, "none");
    assertEqual(num(), 0, "no default is '0 0 0'");
    call(pfHashGet, tab, "k", [0, 0, 0], 3);
    assertEqual(num(), 0, "required type 3 is not the float");
  }));

Deno.test("hash tables: strings and vectors, delete, getkey and handle 0", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 4);
    call(pfHashAdd, tab, "name", "ogre", 1);
    call(pfHashAdd, tab, "pos", [1, 2, 3]);
    call(pfHashGet, tab, "name", "", 1);
    assertEqual(str(), "ogre", "a string");
    call(pfHashGet, tab, "pos");
    assertJson(
      [...qcvm.prGlobalsFloat.subarray(OFS_RETURN, OFS_RETURN + 3)],
      [1, 2, 3],
      "a vector",
    );
    call(pfHashGetkey, tab, 0);
    assertEqual(str(), "name", "the first key");
    call(pfHashGetkey, tab, 2);
    assertEqual(str(), null, "past the end");
    call(pfHashDelete, tab, "name");
    assertEqual(str(), "ogre", "delete returns the value");
    call(pfHashGet, tab, "name", "gone", 1);
    assertEqual(str(), "gone", "deleted");

    // table 0 is the game's, there without being made
    call(pfHashAdd, 0, "x", "y");
    call(pfHashGet, 0, "x", "");
    assertEqual(str(), "y", "table 0");

    call(pfHashDestroytab, tab);
    call(pfHashAdd, tab, "a", [1, 0, 0]);
    call(pfHashGet, tab, "a", [4, 0, 0]);
    assertEqual(num(), 4, "a destroyed table holds nothing");
    assertEqual(run(pfHashCreatetab, 4), tab, "its handle is reused");
  }));

Deno.test("hash tables: ints that are signalling NaNs come back bit for bit", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 4, 2);
    // -5000000 is 0xFF... a float NaN with the quiet bit clear; so is 0x7F800001
    const words = [-5000000, 0x7f800001, 0x7fbfffff];
    for (const w of words) {
      qcvm.prGlobalsInt[OFS_PARM2 + 1] = w;
      qcvm.prGlobalsInt[OFS_PARM2 + 2] = ~w;
      call(pfHashAdd, tab, "k", { i: w }, 2);
      call(pfHashGet, tab, "k");
      assertEqual(int(), w, `word 0 of ${w}`);
      assertEqual(qcvm.prGlobalsInt[OFS_RETURN + 1], w, `word 1 of ${w}`);
      assertEqual(qcvm.prGlobalsInt[OFS_RETURN + 2], ~w, `word 2 of ${w}`);
    }
    call(pfHashAdd, tab, "k", { i: -5000000 }, 2);
    call(pfHashDelete, tab, "k");
    assertEqual(int(), -5000000, "hash_delete returns the raw int too");
  }));

Deno.test("hash tables: a replace the caps refuse keeps the old value", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 4);
    const big = "x".repeat(1_000_000);
    for (let i = 0; i < 8; i++) call(pfHashAdd, tab, `big${i}`, big, 1);
    call(pfHashAdd, tab, "a", "old", 1);
    call(pfHashAdd, tab, "a", "x".repeat(500_000), 1);
    call(pfHashGet, tab, "a", "gone", 1);
    assertEqual(str(), "old", "refused for size: the old value stays");
    call(pfHashGetkey, tab, 8);
    assertEqual(str(), "a", "and its place in the table");
  }));

Deno.test("hash tables: a replace at the entry cap still fits", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 4, 2);
    for (let i = 0; i < 65536; i++) call(pfHashAdd, tab, `k${i}`, [i, 0, 0]);
    call(pfHashAdd, tab, "extra", [1, 0, 0]);
    call(pfHashGet, tab, "extra", [7, 0, 0]);
    assertEqual(num(), 7, "a new key past the cap is refused");
    call(pfHashAdd, tab, "k5", [-1, 0, 0]);
    call(pfHashGet, tab, "k5");
    assertEqual(num(), -1, "replacing an existing key is not");
  }));

Deno.test("hash tables: delete keeps every other key listed once", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 4, 2);
    const n = 5000;
    for (let i = 0; i < n; i++) call(pfHashAdd, tab, `k${i}`, [i, 0, 0]);
    for (let i = 0; i < n; i += 2) call(pfHashDelete, tab, `k${i}`);
    const seen = new Set();
    for (let i = 0; i < n / 2; i++) {
      call(pfHashGetkey, tab, i);
      seen.add(str());
    }
    call(pfHashGetkey, tab, n / 2);
    assertEqual(str(), null, "half are left");
    assertEqual(seen.size, n / 2, "each once");
    for (let i = 1; i < n; i += 2) {
      call(pfHashGet, tab, `k${i}`, [-1, 0, 0]);
      assertEqual(num(), i, `k${i} kept its value`);
    }
  }));

Deno.test("hash tables: out of tables is not handle 0, the game's table", () =>
  withVM(() => {
    for (let i = 1; i <= 64; i++) assertEqual(run(pfHashCreatetab, 4), i);
    const none = run(pfHashCreatetab, 4);
    assert(none !== 0, "0 would be the persistent table");
    call(pfHashAdd, none, "k", "v", 1);
    call(pfHashGet, 0, "k", "absent", 1);
    assertEqual(str(), "absent", "the add did not land in table 0");
  }));

// JSON

Deno.test("json: parse, read, and free", () =>
  withVM(() => {
    const text =
      '﻿{"name":"ogre","hp":80.5,"tags":["a","b"],"ok":true,"no":null,"s":"\\u00e9\\n","nest":{"x":-2e1}}'
        .replace("﻿", "\xef\xbb\xbf");
    jcall(pfJsonParse, text);
    const root = int();
    assert(root !== 0, "parsed");
    const read = (fn: Builtin, ...args: Arg[]) => {
      jcall(fn, ...args);
      return fn === pfJsonGetString || fn === pfJsonGetName ? str() : int();
    };
    assertEqual(read(pfJsonGetValueType, root), 2, "an object");
    assertEqual(read(pfJsonGetLength, root), 7, "children");
    assertEqual(read(pfJsonGetName, root), null, "the root has no name");

    jcall(pfJsonFindObjectChild, root, "name");
    const name = int();
    assertEqual(read(pfJsonGetString, name), "ogre", "a string");
    assertEqual(read(pfJsonGetName, name), "name", "its key");
    jcall(pfJsonFindObjectChild, root, "hp");
    const hp = int();
    assertEqual(read(pfJsonGetInteger, hp), 80, "int of a number");
    jcall(pfJsonGetFloat, hp);
    assertEqual(num(), 80.5, "float of a number");
    assertEqual(read(pfJsonGetString, hp), null, "a number is no string");

    jcall(pfJsonFindObjectChild, root, "tags");
    const tags = int();
    assertEqual(read(pfJsonGetValueType, tags), 3, "an array");
    jcall(pfJsonGetChildAtIndex, tags, 1);
    const b = int();
    assertEqual(read(pfJsonGetString, b), "b", "an element");
    assertEqual(read(pfJsonGetName, b), "1", "named by index");
    jcall(pfJsonFindObjectChild, tags, "0");
    assert(int() !== 0, "an array child is found by its index");
    jcall(pfJsonGetChildAtIndex, tags, 2);
    assertEqual(int(), 0, "past the end");

    jcall(pfJsonFindObjectChild, root, "ok");
    const ok = int();
    assertEqual(read(pfJsonGetValueType, ok), 4, "true");
    assertEqual(read(pfJsonGetInteger, ok), 1, "true is 1");
    jcall(pfJsonFindObjectChild, root, "no");
    assertEqual(read(pfJsonGetValueType, int()), 6, "null");
    jcall(pfJsonFindObjectChild, root, "s");
    assertEqual(
      read(pfJsonGetString, int()),
      "\xc3\xa9\n",
      "\\u escapes are UTF-8 bytes",
    );
    jcall(pfJsonFindObjectChild, root, "nest");
    jcall(pfJsonFindObjectChild, int(), "x");
    jcall(pfJsonGetFloat, int());
    assertEqual(num(), -20, "an exponent");

    jcall(pfJsonFree, root);
    assertEqual(read(pfJsonGetLength, root), 0, "freed");
    assertEqual(read(pfJsonGetString, name), null, "its children too");
  }));

Deno.test("json: text that isn't JSON gives 0, and a program can't overrun the parser", () =>
  withVM(() => {
    const bad = [
      "",
      "{",
      '{"a":}',
      "[1,]",
      "[1 2]",
      "tru",
      '{"a":1} x',
      '"\\x"',
      "01",
      "{'a':1}",
      '"abc',
    ];
    for (const text of bad) {
      jcall(pfJsonParse, text);
      assertEqual(int(), 0, JSON.stringify(text));
    }
    jcall(pfJsonParse, "[".repeat(100) + "]".repeat(100));
    assertEqual(int(), 0, "nested too deep");
    jcall(pfJsonParse, "[" + "1,".repeat(70000) + "1]");
    assertEqual(int(), 0, "too many nodes");
    jcall(pfJsonParse, " [ 1 , 2 ] \n");
    assert(int() !== 0, "white space is fine");
    // a handle nobody made
    qcvm.prGlobalsInt[OFS_PARM0] = 12345;
    pfJsonGetLength();
    assertEqual(int(), 0, "a stale handle");
  }));

// savegames

const NASTY = [
  'a "quoted" word',
  "back\\slash \\n not a newline",
  "line one\nline two\r\nthree\ttab\x01ctl",
  "ends the block */ and /* opens one *",
  SAVE_BLOCK,
  "*/",
  'qc.bufstr 1 0 "x"',
  String.fromCharCode(0xe9, 0xff, 0x80, 0x7f, 0x01),
  "",
];

function savedLines() {
  const lines: string[] = [];
  prStrbufSave(lines);
  return lines;
}

Deno.test("save: no line of buffers or tables can end or fake the block", () =>
  withVM(() => {
    const buf = run(pfBufCreate);
    for (const s of NASTY) run(pfBufstrAdd, buf, s, 1);
    const tab = run(pfHashCreatetab, 8, 1);
    NASTY.forEach((s, i) => call(pfHashAdd, tab, "k" + i + s, s));
    const lines = savedLines();
    assert(lines.length > 10, "something was written");
    for (const line of lines) {
      assert(!/[\r\n]/.test(line), "one line: " + JSON.stringify(line));
      assert(!line.includes("*/"), "no end of comment: " + line);
      assert(line !== SAVE_BLOCK && line.startsWith("qc."), "a qc line");
    }
  }));

Deno.test("save: buffers and tables come back with the same handles and every string", () =>
  withVM(() => {
    const a = run(pfBufCreate);
    const b = run(pfBufCreate);
    run(pfBufCreate); // 3, deleted below
    call(pfBufDel, 3);
    for (const s of NASTY) run(pfBufstrAdd, a, s, 1);
    call(pfBufstrSet, b, 5, "after holes");
    const tab1 = run(pfHashCreatetab, 8, 1);
    const tab2 = run(pfHashCreatetab, 8); // vectors
    call(pfHashAdd, 0, "persist", "in table 0", 1);
    call(pfHashAdd, tab1, "s*/", NASTY[3]);
    call(pfHashAdd, tab2, "v", [1.5, -2.25, 1e10]);
    call(pfHashAdd, tab2, "dup", [1, 0, 0], 512);
    call(pfHashAdd, tab2, "other", [7, 0, 0]);
    call(pfHashAdd, tab2, "dup", [2, 0, 0], 512);
    call(pfHashDelete, tab2, "other"); // moves the last entry into the hole
    call(pfHashGetkey, tab2, 1);
    const keyBefore = str();
    const lines = savedLines();

    prStrbufClear();
    assertEqual(run(pfBufGetsize, a), 0, "cleared");
    prStrbufLoad(lines, 10);

    assertEqual(run(pfBufGetsize, a), NASTY.length, "buffer 1");
    NASTY.forEach((s, i) => {
      call(pfBufstrGet, a, i);
      assertEqual(str(), s, "string " + i);
    });
    assertEqual(run(pfBufGetsize, b), 6, "buffer 2 with its holes");
    call(pfBufstrGet, b, 5);
    assertEqual(str(), "after holes", "its string");
    call(pfBufstrGet, b, 2);
    assertEqual(str(), null, "a hole");
    assertEqual(run(pfBufGetsize, 3), 0, "the deleted one is not there");
    assertEqual(run(pfBufCreate), 3, "and its slot is free");

    call(pfHashGet, 0, "persist");
    assertEqual(str(), "in table 0", "table 0");
    call(pfHashGet, tab1, "s*/");
    assertEqual(str(), NASTY[3], "table 1 string");
    call(pfHashGet, tab2, "v");
    assertEqual(
      [...qcvm.prGlobalsFloat.slice(OFS_RETURN, OFS_RETURN + 3)].join(),
      [1.5, -2.25, 1e10].join(),
      "the vector, bit for bit",
    );
    call(pfHashGet, tab2, "dup", [0, 0, 0], 0, 1);
    assertEqual(num(), 2, "the second duplicate is still second");
    call(pfHashGetkey, tab2, 1);
    assertEqual(str(), keyBefore, "key order");
  }));

Deno.test("save: a hash value comes back bit for bit, a signalling NaN too", () =>
  withVM(() => {
    const tab = run(pfHashCreatetab, 8, 2);
    const words = [0x7fa00001, 0xffc00001 | 0, 0x00000001];
    words.forEach((w, i) => qcvm.prGlobalsInt[OFS_PARM2 + i] = w);
    qcvm.prGlobalsFloat[OFS_PARM0] = tab;
    qcvm.prGlobalsInt[OFS_PARM1] = prZoneString("nan");
    qcvm.prArgc = 3;
    pfHashAdd();
    const lines = savedLines();
    prStrbufClear();
    prStrbufLoad(lines, 10);
    call(pfHashGet, tab, "nan");
    assertEqual(
      [...qcvm.prGlobalsInt.slice(OFS_RETURN, OFS_RETURN + 3)].join(),
      words.join(),
      "the words",
    );
  }));

Deno.test("load: damaged lines leave out the buffer or table, not the game", () =>
  withVM(() => {
    const good = [
      "qc.buffer 1 2",
      'qc.bufstr 1 0 "kept"',
      "qc.buffer 2 2",
      'qc.bufstr 2 9 "past the end"',
      "qc.buffer 3 1",
      'qc.bufstr 3 0 "unclosed',
      "qc.buffer 65 1", // more than a program may hold
      "qc.buffer 4 9999999",
      "qc.buffer x 1",
      "qc.hashtable 1 1",
      'qc.hash 1 0 1 "k" "v"',
      "qc.hashtable 2 1",
      'qc.hash 2 0 2 "k" 1 2', // too few words
      "qc.hashtable 3 2",
      'qc.hash 3 0 4 "e" 0000ffff 00000000 00000000', // no such entity
      "qc.hashtable 99 1",
      'qc.hash 7 0 1 "k" "orphan"',
      'qc.bufstr 8 0 "orphan"',
      "qc.hash",
      "qc.bufstr",
    ];
    prStrbufClear();
    prStrbufLoad(good, 10);
    assertEqual(run(pfBufGetsize, 1), 2, "the good buffer");
    call(pfBufstrGet, 1, 0);
    assertEqual(str(), "kept", "its string");
    for (const h of [2, 3, 4, 8, 65]) {
      assertEqual(run(pfBufGetsize, h), 0, "buffer " + h + " is not there");
    }
    call(pfHashGet, 1, "k");
    assertEqual(str(), "v", "the good table");
    call(pfHashGet, 2, "k", [9, 0, 0]);
    assertEqual(num(), 9, "a table with a bad line is not there");
    call(pfHashGet, 3, "e", [9, 0, 0]);
    assertEqual(num(), 9, "nor one with an entity the game lacks");
  }));

Deno.test("load: the buffers must fit the cap a program's own do", () =>
  withVM(() => {
    const big = "x".repeat(1 << 20);
    const lines = [];
    for (let i = 1; i <= 10; i++) {
      lines.push(
        "qc.buffer " + i + " 1",
        "qc.bufstr " + i + ' 0 "' + big + '"',
      );
    }
    prStrbufClear();
    prStrbufLoad(lines, 10);
    assertEqual(run(pfBufGetsize, 7), 1, "up to the cap");
    assertEqual(run(pfBufGetsize, 8), 0, "the buffer past it is left out");
    assertEqual(run(pfBufGetsize, 10), 0, "and those after");
  }));
