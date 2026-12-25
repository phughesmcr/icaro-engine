// The base's 2D art as one function (web-only tooling): the glyph source and
// the palette in, the files of the pak that hold it out: gfx.wad (conchars,
// backtile, disc, net, turtle and the status bar's lumps) and the loose
// gfx/*.lmp files (conback, the menu, screen and intermission pictures, the
// help pages). Plain JavaScript with no Deno or Node API.

import { Conchars_Build } from "./conchars.js";
import {
  Backtile_Build,
  Conback_Build,
  Disc_Build,
  Net_Build,
  Turtle_Build,
} from "./gfx2d.js";
import { Glyphs_Parse } from "./glyphs.js";
import { Help_Build } from "./help.js";
import { Hud_Build } from "./hud.js";
import { Menus_Build } from "./menus.js";
import {
  WAD_TYP_MIPTEX,
  WAD_TYP_QPIC,
  Wad_Write,
} from "../../../tools/formats/wad.ts";

/**
 * glyphText: the contents of content/base/fonts/small.glyphs; palette: the 768-byte
 * palette. Returns { conchars, wad, lmps }: the conchars lump (128x128
 * indices), gfx.wad's bytes, and an array of { name, data } for the loose
 * files, each named by its path in the pak ("gfx/conback.lmp").
 */
export function Gfx_Build(glyphText, palette) {
  const glyphs = Glyphs_Parse(glyphText);
  const conchars = Conchars_Build(glyphs);

  // id's wad types: conchars is a raw 128x128 image, which qlumpy filed as
  // type 68; the pics are qpics (66). The engine looks at neither.
  const wadLumps = [
    { name: "conchars", type: WAD_TYP_MIPTEX, data: conchars },
    { name: "backtile", type: WAD_TYP_QPIC, data: Backtile_Build() },
    { name: "disc", type: WAD_TYP_QPIC, data: Disc_Build() },
    { name: "net", type: WAD_TYP_QPIC, data: Net_Build() },
    { name: "turtle", type: WAD_TYP_QPIC, data: Turtle_Build() },
    ...Hud_Build(glyphs, palette),
  ];
  const wad = Wad_Write(wadLumps);

  const lmps = [
    { name: "gfx/conback.lmp", data: Conback_Build(conchars) },
    ...Menus_Build(glyphs),
    ...Help_Build(glyphs, conchars),
  ];

  return { conchars, wad, wadLumps, lmps };
}
