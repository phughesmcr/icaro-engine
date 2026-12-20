// player_args.ts: what `name` and `color` ask for.

import { assertEquals } from "@std/assert";
import { cmdTokenizeString } from "../../src/console/cmd.ts";
import { colorArg, nameArg } from "../../src/console/player_args.ts";

function color(line: string): number {
  cmdTokenizeString(line);
  return colorArg();
}

Deno.test("color reads decimal like C atoi (Host_Color_f), not hex", () => {
  assertEquals(color("color 3"), 3 * 16 + 3, "one argument sets both");
  assertEquals(color("color 4 7"), 4 * 16 + 7);
  assertEquals(color("color 0x0d"), 0, "0x is not hex to atoi: 0");
  assertEquals(color("color 0x1F 5"), 5, "top is 0, bottom 5");
});

Deno.test("color treats text with no digits as 0 and clamps to 13", () => {
  assertEquals(color("color abc"), 0);
  assertEquals(color("color 14 15"), 13 * 16 + 13);
  assertEquals(color("color 17 2"), 1 * 16 + 2, "& 15 comes before the clamp");
  assertEquals(
    color("color -1 2"),
    13 * 16 + 2,
    "-1 & 15 is 15, clamped to 13",
  );
});

Deno.test("name joins three or more tokens and caps it at 15 characters", () => {
  cmdTokenizeString("name Ranger");
  assertEquals(nameArg(), "Ranger");
  cmdTokenizeString("name big bad ranger of the north");
  assertEquals(nameArg(), "big bad ranger ");
  cmdTokenizeString("name \x01");
  assertEquals(nameArg(), "player", "control characters leave nothing");
});
