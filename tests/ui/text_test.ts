// text.ts: the CSQC strings (drawCharacterEx through drawGetStringWidth, after
// Ironwail's gl_draw.c and pr_cmds.c) against the 2D command list they append to.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertJson } from "../support/assert.ts";
import { drawn, glyphOf, red, white } from "../support/csqc_draw.ts";

const {
  drawCharacterEx,
  drawColorCodedLength,
  drawColorCodedRuns,
  drawColorCodedStringEx,
  drawGetStringWidth,
  drawMarkupStringEx,
  drawRawStringEx,
} = await import("../../src/ui/text.ts");

Deno.test("Draw_CharacterEx draws a glyph at any size and skips spaces", () => {
  const [a] = drawn(() => drawCharacterEx(5, 6, 16, 24, 0x41, white, 1));
  assertJson(a.box, [5, 6, 16, 24], "A's box");
  assertJson(glyphOf(a), [8, 32], "A");
  assertJson(a.texels.slice(2), [8, 8], "an 8 x 8 glyph");
  assertJson(a.rgba, [255, 255, 255, 255], "white");

  assertJson(
    drawn(() => {
      drawCharacterEx(0, 0, 8, 8, 32, white, 1);
      drawCharacterEx(0, 0, 8, 8, 160, white, 1); // the alternate space
      drawCharacterEx(0, -16, 16, 16, 65, white, 1); // off the top
      drawCharacterEx(0, 0, 8, 8, 65, white, 0);
    }),
    [],
    "nothing drawn",
  );
  const high = drawn(() => drawCharacterEx(0, -8, 16, 16, 256 + 65, red, 1));
  assertJson(high.length, 1, "partly on screen");
  assertJson(glyphOf(high[0]), [8, 32], "the code's low byte");
  assertJson(high[0].rgba, [255, 0, 0, 255], "red");
});

Deno.test("strings: raw bytes, drawstring's gold prefix, and stringwidth", () => {
  const glyphs = (quads) => quads.map((q) => [...glyphOf(q), q.box[0]]);

  assertJson(
    glyphs(drawn(() => drawRawStringEx(10, 0, 12, 12, "A B", white, 1))),
    [[8, 32, 10], [16, 32, 34]],
    "raw: a space only advances",
  );
  assertJson(
    glyphs(
      drawn(() => drawMarkupStringEx(0, 0, 8, 8, "\u0002A", white, 1)),
    ),
    [[8, 96, 0]], // 'A' | 128
    "drawstring: the prefix is not drawn",
  );
  assertJson(
    drawn(() => drawRawStringEx(0, 0, 8, 8, "\u0002A", white, 1)).length,
    2,
    "drawrawstring draws it",
  );
  assertJson(
    drawn(() => drawMarkupStringEx(0, 0, 8, 8, "^1", white, 1)).length,
    2,
    "^ codes are text",
  );

  assertJson(drawGetStringWidth("\u0001ab", false, 8), 24, "raw width");
  assertJson(drawGetStringWidth("\u0001ab", true, 8), 16, "marked up");
  assertJson(drawGetStringWidth("", true, 8), 0, "empty");
});

Deno.test("drawcolorcodedstring: ^ codes change the colour and are not drawn", () => {
  const quads = drawn(() =>
    drawColorCodedStringEx(0, 0, 8, 8, "A^1B^^C^x0f0D", white, 1)
  );
  // A B ^ C D, the codes and the second ^ of ^^ leave no glyph
  assertJson(quads.map((q) => glyphOf(q)[0]), [8, 16, 112, 24, 32]);
  assertJson(quads.map((q) => q.box[0]), [0, 8, 16, 24, 32]);
  assertJson(drawColorCodedLength("A^1B^^C^x0f0D"), 5);
  assertJson(drawColorCodedLength("^7^9"), 0);
  assertJson(drawColorCodedLength("^"), 1, "a lone ^ is a character");
  assertJson(drawColorCodedLength("^xzz1"), 5, "not a code: drawn");
});

Deno.test("drawcolorcodedstring's runs: one colour each, codes left out", () => {
  const runs: [string, number[], number][] = [];
  drawColorCodedRuns("A^1B^^C^x0f0D", white, 1, (run, rgb, alpha) => {
    runs.push([run, Array.from(rgb), alpha]);
  });
  assertJson(runs.map((r) => r[0]), ["A", "B^C", "D"]);
  assertJson(runs[0][1], [1, 1, 1]);
  assertJson(runs[2][1], [0, 1, 0]);
  const plain: string[] = [];
  drawColorCodedRuns("^7^9", white, 1, (run) => plain.push(run));
  assertJson(plain, []);
});
