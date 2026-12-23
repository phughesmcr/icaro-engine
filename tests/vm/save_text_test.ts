// save_text.ts: the quoted strings a savegame keeps program state in.

import { assert, assertEqual } from "../support/assert.ts";
import {
  saveIsString,
  saveParseCount,
  saveParseWord,
  saveQuote,
  saveString,
  saveTokens,
  saveWord,
} from "../../src/vm/save_text.ts";

const SAMPLES = [
  "",
  "plain",
  'a "q" b',
  "back\\slash",
  "tail\\",
  "x*/y",
  "*/",
  "**//",
  "/*",
  "line\nbreak\r\n",
  String.fromCharCode(
    0,
    1,
    0x1f,
    0x7f,
    0x80,
    0xff,
    0x100,
    0x20ac,
    0xd800,
    0xffff,
  ),
  "two words and  spaces ",
];

Deno.test('saveQuote: a string comes back whole, on one line, with no "*" + "/"', () => {
  for (const s of SAMPLES) {
    const q = saveQuote(s);
    assert(!/[\r\n]/.test(q), "one line");
    assert(!q.includes("*/"), "no end of comment: " + q);
    const tok = saveTokens("word " + q + " tail");
    assert(tok !== null && tok.length === 3, "three tokens: " + q);
    assert(
      saveIsString(tok![1]) && !saveIsString(tok![0]),
      "which is a string",
    );
    assertEqual(saveString(tok![1]), s, "the string");
  }
});

Deno.test("saveTokens: a damaged line is null", () => {
  for (
    const line of [
      '"open',
      '"a\\qb"', // an escape that is none of ours
      '"a\\x4"', // a short one
      '"a\\xzz"',
      '"a"b', // text stuck to the string
      'a"b',
      '"a\\',
    ]
  ) assertEqual(saveTokens(line), null, line);
  assertEqual(saveTokens("")!.length, 0, "nothing");
});

Deno.test("save numbers: words are 8 hex digits and counts are bounded decimals", () => {
  for (const w of [0, 1, -1, 0x7fa00001, -0x80000000, 0x7fffffff]) {
    assertEqual(saveParseWord(saveWord(w)), w, "word " + w);
  }
  assertEqual(saveParseWord("1"), null, "short");
  assertEqual(saveParseWord("0000000g"), null, "not hex");
  assertEqual(saveParseWord("000000000"), null, "long");
  assertEqual(saveParseCount("12", 12), 12, "at the limit");
  assertEqual(saveParseCount("13", 12), -1, "past it");
  assertEqual(saveParseCount("-1", 12), -1, "negative");
  assertEqual(saveParseCount("1e3", 12000), -1, "no exponent");
  assertEqual(saveParseCount("99999999999", 12), -1, "too long");
  assertEqual(saveParseCount("", 12), -1, "empty");
});
