// wordwrap.ts: the 2021 rerelease centerprint word wrap (Ironwail
// COM_WordWrap). The expected strings were worked out by hand from Ironwail's
// C, not taken from the port's output.

import { assertEqual } from "../support/assert.ts";
import { comWordWrap } from "../../src/ui/wordwrap.ts";

import { TC_StateTest } from "../support/client_bind.ts";
import { stubGlobal } from "../support/stub_global.ts";

stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the UI from it

const FILE_STATE = {
  cl: { intermission: 0, paused: 0, worldmodel: null, time: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void) =>
  TC_StateTest(name, FILE_STATE, fn);

stateTest("COM_WordWrap wraps at word boundaries as Ironwail does", () => {
  const wrap = (s: string, cols: number) => comWordWrap(s, 1024, cols);

  // a word pushed to the next line keeps the space before it
  assertEqual(wrap("hello world foo", 10), "hello \nworld foo", "push word");
  // a line that ends exactly at the limit eats the one space after it
  assertEqual(wrap("abcde fghij klm", 11), "abcde fghij\nklm", "exact fit");
  assertEqual(wrap("abcd  efgh", 5), "abcd \nefgh", "only one space eaten");
  assertEqual(
    wrap("abcdefghijklmno", 10),
    "abcdefghij\nklmno",
    "overlong word split at the limit",
  );
  assertEqual(
    wrap("ab cdefghijklmnop", 10),
    "ab cdefghi\njklmnop",
    "overlong word after another fills the line",
  );
  assertEqual(wrap("a\n\nb", 10), "a\n\nb", "blank lines preserved");
  assertEqual(wrap("\nx", 10), "\nx", "leading newline preserved");
  assertEqual(wrap("hi\n", 10), "hi", "a trailing newline is dropped");
  assertEqual(wrap("", 10), "", "empty string");
});

stateTest(
  "COM_WordWrap copies unwrapped when maxcols <= 0, and caps at dstsize - 1",
  () => {
    const long = "x".repeat(2000);
    assertEqual(comWordWrap("a\n", 1024, 0), "a\n", "plain copy");
    assertEqual(
      comWordWrap(long, 1024, 0),
      long.substring(0, 1023),
      "plain copy cut to 1023",
    );

    // 20 lines of 50 plus their newlines make 1020; 3 more chars fill 1023
    const wrapped = comWordWrap(long, 1024, 50);
    assertEqual(wrapped.length, 1023, "wrapped copy cut to 1023");
    assertEqual(wrapped.split("\n").length, 21, "21 lines");
    assertEqual(wrapped.endsWith("\nxxx"), true, "last line cut short");
  },
);
