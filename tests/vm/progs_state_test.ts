// EdictFieldAccessor (src/vm/progs_state.ts): typed access to the words of
// an edict or the globals.

import {
  assertEquals,
  assertNotStrictEquals,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import { EdictFieldAccessor } from "../../src/vm/progs_state.ts";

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
