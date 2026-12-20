// src/vm/progs.ts: EdictFieldAccessor, typed access to the words of an edict
// or the globals; and string comparison, which agrees with prGetString on every
// kind of offset (the table, a memalloc'd heap pointer, a bad one).

import {
  assertEquals,
  assertNotStrictEquals,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import { assert } from "../support/assert.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import { EdictFieldAccessor, qcvm } from "../../src/vm/progs.ts";
import {
  prGetString,
  prSetStringsData,
  prStrcmpOfs,
} from "../../src/vm/progs_strings.ts";
import { OP_DONE, OP_EQ_S, OP_NE_S, OP_NOT_S } from "../../src/vm/opcodes.ts";
import { statementCode } from "../support/synthetic_progs.ts";
import { PTR_HEAP } from "../../src/vm/pointer.ts";

await import("../support/server_calls.ts");

Deno.test("getVector aliases the accessor's own words", () => {
  const buffer = new ArrayBuffer(16 * 4);
  const fields = new EdictFieldAccessor(buffer, 4 * 4, 8);
  const v = fields.getVector(5);
  v[1] = 2.5;
  assertEquals(fields.getFloat(6), 2.5);
  assertEquals(new Float32Array(buffer)[4 + 6], 2.5);
  assertStrictEquals(fields.getVector(5), v);
});

Deno.test("getVector throws past its own end in a larger buffer", () => {
  // 8 words at word 4 of 16: the buffer has room after the accessor, so only
  // the accessor's own bounds can refuse a vector there.
  const fields = new EdictFieldAccessor(new ArrayBuffer(16 * 4), 4 * 4, 8);
  assertEquals(fields.getVector(5).length, 3);
  assertThrows(() => fields.getVector(6), RangeError);
  assertThrows(() => fields.getVector(7), RangeError);
  assertThrows(() => fields.getVector(-1), RangeError);
});

Deno.test("getVector keeps two field layouts apart", () => {
  // two programs loaded together: edicts of 16 and of 8 words, two rows each
  const server = new ArrayBuffer(32 * 4);
  const client = new ArrayBuffer(16 * 4);
  const rows = [
    new EdictFieldAccessor(server, 0, 16),
    new EdictFieldAccessor(server, 16 * 4, 16),
    new EdictFieldAccessor(client, 0, 8),
    new EdictFieldAccessor(client, 8 * 4, 8),
  ];
  // each row first reads the offsets in a different order
  const orders = [[1, 4, 10], [10, 4, 1], [4, 1], [1, 4]];
  const views = rows.map((row, i) =>
    new Map(orders[i].map((ofs) => [ofs, row.getVector(ofs)]))
  );

  rows.forEach((row, i) => {
    for (const [ofs, v] of views[i]) {
      assertStrictEquals(row.getVector(ofs), v);
      v[0] = i * 100 + ofs;
      assertEquals(row.getFloat(ofs), i * 100 + ofs);
    }
  });
  assertNotStrictEquals(views[0].get(4), views[1].get(4));
  assertThrows(() => rows[2].getVector(10), RangeError);
});

Deno.test("getVector shares a buffer between lengths", () => {
  // the two accessors a program's globals can have
  const buffer = new ArrayBuffer(16 * 4);
  const short = new EdictFieldAccessor(buffer, 0, 8);
  const long = new EdictFieldAccessor(buffer, 0, 16);
  const v = short.getVector(2);
  const w = long.getVector(12);
  assertStrictEquals(long.getVector(12), w);
  assertStrictEquals(short.getVector(2), v);
  assertThrows(() => short.getVector(12), RangeError);
});

const sign = (n: number) => n < 0 ? -1 : (n > 0 ? 1 : 0);

/** strcmp over the strings prGetString reads */
function reference(a: number, b: number): number {
  const x = prGetString(a);
  const y = prGetString(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x.charCodeAt(i) - y.charCodeAt(i);
    if (d !== 0) return sign(d);
  }
  return sign(x.length - y.length);
}

function bytesOf(strings: string[], into: number[], offsets: number[]) {
  for (const s of strings) {
    offsets.push(into.length);
    for (let i = 0; i < s.length; i++) into.push(s.charCodeAt(i));
    into.push(0);
  }
}

/** Runs body with a string table, a heap, and OP_EQ_S / OP_NE_S / OP_NOT_S */
function withStrings(
  body: (
    run: (a: number, b: number) => { eq: number; ne: number; not: number },
    table: number[],
    heap: number[],
  ) => void,
): void {
  const saved = {
    prFunctions: qcvm.prFunctions,
    prStringsData: qcvm.prStringsData,
    prHeap: qcvm.prHeap,
    prCode: qcvm.prCode,
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prTrace: qcvm.prTrace,
    prXfunction: qcvm.prXfunction,
    prXstatement: qcvm.prXstatement,
  };

  // the table's string at offset 0 is "", as in a compiled progs
  const tableText = ["", "", "abc", "abd", "a\xe9", "abc"];
  const tableBytes: number[] = [];
  const tableOffsets: number[] = [];
  bytesOf(tableText, tableBytes, tableOffsets);

  // an unterminated string at the end of the table reads as "" in the
  // heap's own range too, so keep it out of this table
  const heapText = ["abc", "", "abd", "abc", "a\xe9", "ab"];
  const heapBytes: number[] = [];
  const heapOffsets: number[] = [];
  bytesOf(heapText, heapBytes, heapOffsets);
  // the heap's last string has no NUL before the end of the heap
  heapOffsets.push(heapBytes.length);
  heapBytes.push(0x61, 0x62, 0x63);

  const globalsBuffer = new ArrayBuffer(64 * 4);
  const gf = new Float32Array(globalsBuffer);
  const gi = new Int32Array(globalsBuffer);
  const fn = {
    firstStatement: 0,
    parmStart: 0,
    locals: 0,
    profile: 0,
    sName: 0,
    sFile: 0,
    numparms: 0,
    parmSize: new Uint8Array(8),
  };

  try {
    qcvm.prFunctions = [fn, fn];
    prSetStringsData(new Uint8Array(tableBytes));
    qcvm.prHeap = new Uint8Array(heapBytes);
    qcvm.prGlobalsFloat = gf;
    qcvm.prGlobalsInt = gi;
    qcvm.prTrace = false;
    qcvm.prCode = statementCode([
      { op: OP_EQ_S, a: 30, b: 31, c: 32 },
      { op: OP_NE_S, a: 30, b: 31, c: 33 },
      { op: OP_NOT_S, a: 30, b: 0, c: 34 },
      { op: OP_DONE, a: 0, b: 0, c: 0 },
    ]);
    const run = (a: number, b: number) => {
      gi[30] = a;
      gi[31] = b;
      prExecuteProgram(1);
      return { eq: gf[32], ne: gf[33], not: gf[34] };
    };
    body(
      run,
      tableOffsets,
      heapOffsets.map((o) => PTR_HEAP + o),
    );
  } finally {
    qcvm.prFunctions = saved.prFunctions;
    prSetStringsData(saved.prStringsData);
    qcvm.prHeap = saved.prHeap;
    qcvm.prCode = saved.prCode;
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    qcvm.prTrace = saved.prTrace;
    qcvm.prXfunction = saved.prXfunction;
    qcvm.prXstatement = saved.prXstatement;
  }
}

Deno.test('a heap string compares by its bytes, not as ""', () => {
  withStrings((run, table, heap) => {
    const [abc, empty, abd, abc2] = heap;

    // heap vs "": a non-empty heap string is not empty
    assert(run(abc, 0).eq === 0, "heap abc == null");
    assert(run(abc, table[0]).eq === 0, 'heap abc == table ""');
    assert(prStrcmpOfs(abc, 0) > 0, 'heap abc > ""');
    assert(run(empty, 0).eq === 1, "empty heap string == null");
    assert(run(empty, table[1]).eq === 1, 'empty heap string == table ""');

    // heap vs heap: two different strings differ, equal ones are equal
    assert(run(abc, abd).eq === 0, "heap abc == heap abd");
    assert(run(abc, abd).ne === -1, "heap abc < heap abd");
    assert(run(abd, abc).ne === 1, "heap abd > heap abc");
    assert(run(abc, abc2).eq === 1, "two heap abc");
    assert(run(abc, abc2).ne === 0, "two heap abc, NE_S");

    // heap vs table
    assert(run(abc, table[2]).eq === 1, "heap abc == table abc");
    assert(run(abd, table[2]).eq === 0, "heap abd == table abc");
  });
});

Deno.test("OP_NOT_S reads an offset as prGetString does", () => {
  withStrings((run, table, heap) => {
    const [abc, empty] = heap;
    assert(run(0, 0).not === 1, "null");
    assert(run(table[0], 0).not === 1, 'table ""');
    assert(run(table[2], 0).not === 0, "table abc");
    assert(run(abc, 0).not === 0, "non-empty heap string");
    assert(run(empty, 0).not === 1, "empty heap string");
    // offsets that name nothing read as ""
    assert(run(-4, 0).not === 1, "a negative offset");
    assert(run(qcvm.prStringsSize + 50, 0).not === 1, "past the table");
    assert(run(PTR_HEAP + 5000, 0).not === 1, "past the heap");
    assert(run(PTR_HEAP - 1, 0).not === 1, "between table and heap");
  });
});

Deno.test('a bad offset compares as ""', () => {
  withStrings((run, table, heap) => {
    const bad = [
      -4,
      qcvm.prStringsSize,
      qcvm.prStringsSize + 50,
      PTR_HEAP - 1,
      PTR_HEAP + 5000,
      0x10000004, // a globals address is not a string
    ];
    for (const b of bad) {
      assert(run(b, 0).eq === 1, `${b} == null`);
      assert(run(b, table[0]).eq === 1, `${b} == table ""`);
      assert(
        run(b, bad[(bad.indexOf(b) + 1) % bad.length]).eq === 1,
        `${b} == another bad offset`,
      );
      assert(run(table[2], b).eq === 0, `table abc == ${b}`);
      assert(run(heap[0], b).eq === 0, `heap abc == ${b}`);
      assert(run(b, heap[1]).eq === 1, `${b} == empty heap string`);
    }
  });
});

Deno.test("string comparison matches strcmp over prGetString for every pair of offsets", () => {
  withStrings((run, table, heap) => {
    const all = [
      ...table,
      ...heap,
      PTR_HEAP + 1, // inside "abc"
      PTR_HEAP + 2,
      -4,
      qcvm.prStringsSize,
      qcvm.prStringsSize + 50,
      PTR_HEAP + 5000,
      0x10000004,
    ];
    for (const a of all) {
      assert(
        run(a, 0).not === (prGetString(a) === "" ? 1 : 0),
        `NOT_S ${a}`,
      );
      for (const b of all) {
        const want = reference(a, b);
        const got = run(a, b);
        assert(got.eq === (want === 0 ? 1 : 0), `EQ_S ${a} ${b}`);
        assert(got.ne === want, `NE_S ${a} ${b}: ${got.ne}, want ${want}`);
        assert(prStrcmpOfs(a, b) === want, `prStrcmpOfs ${a} ${b}`);
      }
    }
  });
});
