// EdictFieldAccessor (src/vm/progs_state.ts): typed access to the words of
// an edict or the globals.

import { assertEquals, assertThrows } from "@std/assert";
import { EdictFieldAccessor } from "../../src/vm/progs_state.ts";

Deno.test("getVector aliases the accessor's own words", () => {
  const buffer = new ArrayBuffer(16 * 4);
  const fields = new EdictFieldAccessor(buffer, 4 * 4, 8);
  const v = fields.getVector(5);
  v[1] = 2.5;
  assertEquals(fields.getFloat(6), 2.5);
  assertEquals(new Float32Array(buffer)[4 + 6], 2.5);
  assertEquals(fields.getVector(5), v);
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
