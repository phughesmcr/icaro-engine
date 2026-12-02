// The base's 2D art as one function (web-only tooling): the glyph source and
// the palette in, the files of the pak that hold it out: gfx.wad (conchars,
// backtile, disc, net, turtle) and the loose gfx/*.lmp files (conback).
// Later steps add their lumps here. Plain JavaScript with no Deno or Node API.

import { Conchars_Build } from "./conchars.js";
import {
  Backtile_Build,
  Conback_Build,
  Disc_Build,
  Net_Build,
  Turtle_Build,
} from "./gfx2d.js";
import { Glyphs_Parse } from "./glyphs.js";
import { WAD_TYP_MIPTEX, WAD_TYP_QPIC, Wad_Write } from "./wad.js";

/**
 * glyphText: the contents of base/fonts/small.glyphs. Returns
 * { conchars, wad, lmps }: the conchars lump (128x128 indices), gfx.wad's
 * bytes, and an array of { name, data } for the loose files, each named by its
 * path in the pak ("gfx/conback.lmp").
 */
export function Gfx_Build(glyphText) {
  const conchars = Conchars_Build(Glyphs_Parse(glyphText));

  // id's wad types: conchars is a raw 128x128 image, which qlumpy filed as
  // type 68; the pics are qpics (66). The engine looks at neither.
  const wad = Wad_Write([
    { name: "conchars", type: WAD_TYP_MIPTEX, data: conchars },
    { name: "backtile", type: WAD_TYP_QPIC, data: Backtile_Build() },
    { name: "disc", type: WAD_TYP_QPIC, data: Disc_Build() },
    { name: "net", type: WAD_TYP_QPIC, data: Net_Build() },
    { name: "turtle", type: WAD_TYP_QPIC, data: Turtle_Build() },
  ]);

  const lmps = [
    { name: "gfx/conback.lmp", data: Conback_Build(conchars) },
  ];

  return { conchars, wad, lmps };
}
