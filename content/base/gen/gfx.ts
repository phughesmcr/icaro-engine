// The base's 2D art as one function (web-only tooling): the glyph source and
// the palette in, the files of the pak that hold it out: gfx.wad (conchars,
// backtile, disc, net, turtle and the status bar's lumps) and the loose
// gfx/*.lmp files (conback, the menu, screen and intermission pictures, the
// help pages). Plain TypeScript with no Deno or Node API.

import type { PakFile, WadLump } from "./lump.ts";
import { Conchars_Build } from "./conchars.ts";
import {
  Backtile_Build,
  Conback_Build,
  Disc_Build,
  Net_Build,
  Turtle_Build,
} from "./gfx2d.ts";
import { Glyphs_Parse } from "./glyphs.ts";
import { Help_Build } from "./help.ts";
import { Hud_Build } from "./hud.ts";
import { Menus_Build } from "./menus.ts";
import {
  WAD_TYP_MIPTEX,
  WAD_TYP_QPIC,
  Wad_Write,
} from "../../../tools/formats/wad.js";

/** What Gfx_Build makes */
interface Gfx {
  /** The conchars lump: 128x128 indices */
  conchars: Uint8Array;
  /** gfx.wad's bytes */
  wad: Uint8Array;
  /** The lumps in it */
  wadLumps: WadLump[];
  /** The loose files, each named by its path in the pak ("gfx/conback.lmp") */
  lmps: PakFile[];
}

/**
 * glyphText: the contents of content/base/fonts/small.glyphs; palette: the 768-byte
 * palette.
 */
export function Gfx_Build(glyphText: string, palette: Uint8Array): Gfx {
  const glyphs = Glyphs_Parse(glyphText);
  const conchars = Conchars_Build(glyphs);

  // id's wad types: conchars is a raw 128x128 image, which qlumpy filed as
  // type 68; the pics are qpics (66). The engine looks at neither.
  const wadLumps: WadLump[] = [
    { name: "conchars", type: WAD_TYP_MIPTEX, data: conchars },
    { name: "backtile", type: WAD_TYP_QPIC, data: Backtile_Build() },
    { name: "disc", type: WAD_TYP_QPIC, data: Disc_Build() },
    { name: "net", type: WAD_TYP_QPIC, data: Net_Build() },
    { name: "turtle", type: WAD_TYP_QPIC, data: Turtle_Build() },
    ...Hud_Build(glyphs, palette),
  ];
  const wad = Wad_Write(wadLumps);

  const lmps: PakFile[] = [
    { name: "gfx/conback.lmp", data: Conback_Build(conchars) },
    ...Menus_Build(glyphs),
    ...Help_Build(glyphs, conchars),
  ];

  return { conchars, wad, wadLumps, lmps };
}
