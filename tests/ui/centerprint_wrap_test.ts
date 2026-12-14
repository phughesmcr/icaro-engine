// Tests for the 2021 rerelease centerprint word wrap (Ironwail COM_WordWrap,
// comAdvanceLineWrapped, scrGetCenterPrintWrapLimit and scrCenterPrint
// with scr_usekfont). The expected strings were worked out by hand from
// Ironwail's C, not taken from the port's output.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { comWordWrap } from "../../src/ui/wordwrap.ts";
const { drawSetExternals, scrGetConHeight, scrSetConHeight } = await import(
  "../../src/ui/canvas.ts"
);
const { scr_usekfont } = await import("../../src/ui/screen/cvars.ts");
const { scrCenterPrint, scrGetCenterPrintWrapLimit, scrGetCenterString } =
  await import("../../src/ui/screen/center_print.ts");
import { TC_StateTest } from "../support/client_bind.ts";

globalThis.window ??= { devicePixelRatio: 1 }; // canvas.ts sizes the UI from it

const FILE_STATE = {
  cl: { intermission: 0, paused: false, worldmodel: null, time: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name, fn) => TC_StateTest(name, FILE_STATE, fn);

// Sets the physical size with a UI scale of 1, so the centerprint canvas is
// width units wide; returns a restore function
function useScreen(width, height) {
  const savedConHeight = scrGetConHeight();
  drawSetExternals({ vid: { width, height } });
  scrSetConHeight(height);
  return () => {
    drawSetExternals({ vid: { width: 640, height: 480 } });
    scrSetConHeight(savedConHeight);
  };
}

stateTest("COM_WordWrap wraps at word boundaries as Ironwail does", () => {
  const wrap = (s, cols) => comWordWrap(s, 1024, cols);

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

stateTest(
  "SCR_GetCenterPrintWrapLimit is 40 to 50 columns, a quarter of the way to the screen width",
  () => {
    for (
      const [width, height, cols] of [
        [320, 200, 40],
        [400, 300, 42], // LERP( 320, 400, 0.25 ) = 340
        [640, 480, 50],
        [4000, 480, 50], // clamped at 400
      ]
    ) {
      const restore = useScreen(width, height);
      try {
        assertEqual(scrGetCenterPrintWrapLimit(), cols, `${width} wide`);
      } finally {
        restore();
      }
    }
  },
);

stateTest("SCR_CenterPrint wraps only when scr_usekfont is set", () => {
  const restore = useScreen(320, 200); // 40 columns
  const saved = scr_usekfont.value;
  const text = "You need the gold key to open this door, " +
    "and the silver key to open the other one";

  try {
    scr_usekfont.value = 0;
    scrCenterPrint(text);
    let center = scrGetCenterString();
    assertEqual(center.text, text, "id behaviour: unchanged");
    assertEqual(center.lines, 1, "one line");

    scr_usekfont.value = 1;
    scrCenterPrint(text + "\nSecond line");
    center = scrGetCenterString();
    assertEqual(
      center.text,
      "You need the gold key to open this door,\n" +
        "and the silver key to open the other one\n" +
        "Second line",
      "wrapped at 40",
    );
    assertEqual(center.lines, 3, "lines counted on the wrapped string");
  } finally {
    scr_usekfont.value = saved;
    restore();
  }
});
