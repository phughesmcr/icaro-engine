// MD4 and QSS's 32-bit fold of it (src/util/mdfour.ts), checked against
// RFC 1320's test suite.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import {
  comBlockChecksum,
  comBlockFullChecksum,
} from "../../src/util/mdfour.ts";

const text = (s) => new TextEncoder().encode(s);
const hex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

Deno.test("mdfour: RFC 1320 test suite", () => {
  const suite = [
    ["", "31d6cfe0d16ae931b73c59d7e0c089c0"],
    ["a", "bde52cb31de33e46245e05fbdbd6fb24"],
    ["abc", "a448017aaf21d8525fc10ae87aa6729d"],
    ["message digest", "d9130a8164549fe818874806e1c7014b"],
    ["abcdefghijklmnopqrstuvwxyz", "d79e1c308aa5bbcdeea8ed63df412da9"],
    [
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
      "043f8582f241db351ce627e153e7f0e4",
    ],
    [
      "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
      "e33b4ddc9c38f2199c3e7b164fcc0536",
    ],
  ];
  for (const [input, expected] of suite) {
    assertEqual(hex(comBlockFullChecksum(text(input))), expected, input);
  }
});

Deno.test("mdfour: a digest does not depend on the previous call", () => {
  // the digest of a length must not depend on how the last call left the
  // scratch buffers
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000]) {
    const data = new Uint8Array(n).map((_, i) => (i * 7 + 3) & 0xff);
    const first = hex(comBlockFullChecksum(data));
    comBlockFullChecksum(text("something else entirely, longer than before"));
    assertEqual(hex(comBlockFullChecksum(data)), first, "length " + n);
  }
});

Deno.test("mdfour: the checksum folds the four digest words", () => {
  // "abc" is a448017a af21d852 5fc10ae8 7aa6729d, as little-endian words
  const w = [0x7a0148a4, 0x52d821af, 0xe80ac15f, 0x9d72a67a];
  assertEqual(
    comBlockChecksum(text("abc")),
    (w[0] ^ w[1] ^ w[2] ^ w[3]) >>> 0,
    "abc",
  );
  assertEqual(comBlockChecksum(new Uint8Array(0)) >= 0, true, "unsigned");
});
