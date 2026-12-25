// The base's menu, screen and intermission pictures (web-only tooling): the
// loose gfx/*.lmp files menu.ts, screen/ and status_bar.ts draw, other than the
// help pages (help.ts). All drawn by code in palette indices of Quake's
// palette (see raster.ts); the text in them is the console font set large
// (bigfont.ts). Transparent pixels are index 255, so the pictures draw with
// Draw_TransPic as well as Draw_Pic.
//
// Sizes follow the engine's layout (menu.ts assumes a 320x200 screen):
//   titles       28 high, drawn centred at y = 4 (menu rows start at y = 32)
//   mainmenu     five rows of 20 at (72, 32); sp_menu and mp_menu three rows;
//                the cursor menudot1-6 (16x20) is drawn at x = 54
//   icaro_main   games/icaro/menu.ts's rows, 20 each, drawn one at a time
//   qplaque      32x144 at (16, 4)
//   bigbox       72x72 at (160, 48); menuplyr 48x56 inside it at (172, 56)
//   box_*        the text box's 8x8 corners and edges, 16x8 middles
//   complete     192 wide, drawn at x = 64; inter 160x144 at (0, 56): the
//                Time, Secrets and Monsters labels sit beside the digit rows
//                at y = 64, 104 and 144
//   pause, loading, ranking, finale: whatever the text needs

import type { Glyphs } from "./glyphs.ts";
import type { PakFile } from "./lump.ts";
import { Text_Pic, Text_Width } from "./bigfont.ts";
import { inSigilSun, inSigilWings } from "./gfx2d.ts";
import {
  Dither,
  Hash2,
  Image,
  inCircle,
  inPolygon,
  Qpic_Make,
  TRANSPARENT,
} from "./raster.ts";

const TITLE_RAMP = [192, 193, 194, 195, 196, 197, 198, 199];
const ROW_RAMP = [253, 252, 239, 238, 237, 236, 235, 234];
const OUTLINE = 206;

/** A title: 28 high, scale 3 text centred, in a picture as wide as it needs */
function title(glyphs: Glyphs, text: string, width?: number): Uint8Array {
  const w = width === undefined ? Text_Width(glyphs, text, 3) + 4 : width;
  return Qpic_Make(
    Text_Pic(glyphs, [text], w, 28, 28, {
      scale: 3,
      ramp: TITLE_RAMP,
      outline: OUTLINE,
      center: true,
      y0: 2,
    }),
  );
}

/** Menu rows: scale 2 text, 20 pixels apart, in one picture */
function rows(glyphs: Glyphs, lines: readonly string[]): Uint8Array {
  let widest = 0;
  for (const line of lines) {
    const w = Text_Width(glyphs, line, 2);
    if (w > widest) widest = w;
  }
  return Qpic_Make(
    Text_Pic(glyphs, lines, widest + 4, lines.length * 20, 20, {
      scale: 2,
      ramp: ROW_RAMP,
      outline: OUTLINE,
      center: false,
      x0: 2,
      y0: 2,
    }),
  );
}

/** The menu cursor: a gold coin turning, six frames, 16x20 */
function menudot(frame: number): Uint8Array {
  const image = new Image(16, 20, TRANSPARENT);
  const half = [6.5, 5.5, 3.5, 1.5, 3.5, 5.5][frame];
  const inside = (x: number, y: number) => {
    const ex = (x - 8) / half;
    const ey = (y - 10) / 6.6;
    return ex * ex + ey * ey <= 1;
  };
  image.shape(inside, (x, y) => {
    const ring = !inside(x - 1, y) || !inside(x + 1, y) ||
      !inside(x, y - 1) || !inside(x, y + 1);
    if (ring) return OUTLINE;
    const t = Math.floor((y - 4) * 8 / 13);
    return 192 + (t < 0 ? 0 : t > 7 ? 7 : t) + (x < 8 ? 0 : 1);
  });
  // the coin's edge shows as a darker core while it is thin
  if (frame === 3) image.fill(7, 5, 2, 10, 197);
  return Qpic_Make(image);
}

/** Outlines everything drawn, in one colour, around it */
function outlined(image: Image, colour: number): void {
  const marks = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.get(x, y) !== TRANSPARENT) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height) {
            continue;
          }
          if (image.get(nx, ny) !== TRANSPARENT) {
            marks.push(x, y);
            dx = 2;
            dy = 2;
          }
        }
      }
    }
  }
  for (let i = 0; i < marks.length; i += 2) {
    image.set(marks[i], marks[i + 1], colour);
  }
}

/** The Icaro mark (a sun above two raised wings) into an image, at x, y */
function mark(image: Image, x: number, y: number, s: number): void {
  image.shape(
    (px, py) => {
      const sx = (px - x) / s;
      const sy = (py - y) / s;
      return inSigilSun(sx, sy);
    },
    (_px, py) => {
      const t = Math.floor((py - y) / s - 1);
      return 193 + (t < 0 ? 0 : t > 9 ? 3 : t >> 2) * 2;
    },
  );
  image.shape(
    (px, py) => {
      const sx = (px - x) / s;
      const sy = (py - y) / s;
      return inSigilWings(sx, sy);
    },
    (_px, py) => {
      const t = Math.floor((py - y) / s - 5);
      return 15 - Math.floor((t < 0 ? 0 : t > 9 ? 9 : t) * 7 / 9);
    },
  );
}

/** qplaque: the banner at the menus' left, 32x144 */
function qplaque(glyphs: Glyphs): Uint8Array {
  const image = new Image(32, 144, TRANSPARENT);
  const inside = (x: number, y: number) => {
    // a rounded rectangle
    const cx = x < 3 ? 3 : x > 29 ? 29 : x;
    const cy = y < 3 ? 3 : y > 141 ? 141 : y;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= 9;
  };
  image.shape(inside, (x, y) => {
    const edge = !inside(x - 1, y) || !inside(x + 1, y) ||
      !inside(x, y - 1) || !inside(x, y + 1);
    if (edge) return 195;
    const e2 = !inside(x - 2, y) || !inside(x + 2, y) ||
      !inside(x, y - 2) || !inside(x, y + 2);
    if (e2) return 33;
    return Dither(x, y, 34, 35, 3 + (y >> 4));
  });
  mark(image, 0, 8, 1);
  image.fill(5, 28, 22, 1, 195);
  image.fill(5, 30, 22, 1, 38);
  image.fill(5, 124, 22, 1, 38);
  image.fill(5, 126, 22, 1, 195);
  // I C A R O, one letter a row of 16
  const letters = "ICARO";
  const text = Text_Pic(glyphs, letters.split(""), 32, 80, 16, {
    scale: 2,
    ramp: TITLE_RAMP,
    outline: OUTLINE,
    center: true,
    y0: 1,
  });
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 32; x++) {
      const c = text.get(x, y);
      if (c !== TRANSPARENT) image.set(x, 38 + y, c);
    }
  }
  return Qpic_Make(image);
}

/** A framed dark box as one picture (the text box and bigbox are tiles of it) */
function boxCanvas(w: number, h: number, variant: number): Image {
  const image = new Image(w, h, TRANSPARENT);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.min(x, w - 1 - x, y, h - 1 - y);
      let c;
      if (d === 0) c = 195;
      else if (d === 1) c = 38;
      else if (d === 2) c = 34;
      else c = Dither(x, y, 33, 34, variant === 0 ? 6 : 8);
      if (
        (x === 0 || x === w - 1) && (y === 0 || y === h - 1)
      ) c = TRANSPARENT;
      else if (
        d === 1 && (x === 1 || x === w - 2) && (y === 1 || y === h - 2)
      ) c = 42;
      if (variant === 1 && d > 2 && Hash2(x, y, 3) % 9 === 0) c = 35;
      image.set(x, y, c);
    }
  }
  return image;
}

function slice(
  image: Image,
  x: number,
  y: number,
  w: number,
  h: number,
): Uint8Array {
  const out = new Image(w, h, TRANSPARENT);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) out.set(i, j, image.get(x + i, y + j));
  }
  return Qpic_Make(out);
}

/** The ten tiles of M_DrawTextBox, from a 32x24 box */
function boxTiles(): PakFile[] {
  const a = boxCanvas(32, 24, 0);
  const b = boxCanvas(32, 24, 1);
  return [
    { name: "gfx/box_tl.lmp", data: slice(a, 0, 0, 8, 8) },
    { name: "gfx/box_tm.lmp", data: slice(a, 8, 0, 16, 8) },
    { name: "gfx/box_tr.lmp", data: slice(a, 24, 0, 8, 8) },
    { name: "gfx/box_ml.lmp", data: slice(a, 0, 8, 8, 8) },
    { name: "gfx/box_mm.lmp", data: slice(a, 8, 8, 16, 8) },
    { name: "gfx/box_mm2.lmp", data: slice(b, 8, 8, 16, 8) },
    { name: "gfx/box_mr.lmp", data: slice(a, 24, 8, 8, 8) },
    { name: "gfx/box_bl.lmp", data: slice(a, 0, 16, 8, 8) },
    { name: "gfx/box_bm.lmp", data: slice(a, 8, 16, 16, 8) },
    { name: "gfx/box_br.lmp", data: slice(a, 24, 16, 8, 8) },
  ];
}

/**
 * menuplyr, 48x56: the pilot from the front, to be recoloured by the player's
 * shirt and pants colours. M_DrawTransPicTranslate (menu.ts) maps index range
 * 16-31 to the shirt colour and 96-111 to the pants colour, so those two ramps
 * are used for the shirt and the pants and nowhere else in this picture.
 */
function menuplyr(): Uint8Array {
  const image = new Image(48, 56, TRANSPARENT);
  // wings behind the shoulders
  const wingL = [14, 17, 2, 7, 3.5, 13, 1, 17, 4, 21, 14, 24];
  const wingR: number[] = [];
  for (let i = 0; i < wingL.length; i += 2) {
    wingR.push(48 - wingL[i], wingL[i + 1]);
  }
  image.shape(
    (x, y) => inPolygon(x, y, wingL) || inPolygon(x, y, wingR),
    (_x, y) => 14 - Math.floor((y - 7) * 7 / 17),
  );
  // legs (the pants range, 96-111, dark to light), then boots
  const pants = (x: number, y: number) => {
    const s = Math.floor((x < 24 ? 24 - x : x - 24) * 6 / 10);
    return 111 - (s > 9 ? 9 : s) - (y > 46 ? 2 : 0);
  };
  image.shape((x, y) => y >= 38 && y < 52 && x >= 14 && x < 23, pants);
  image.shape((x, y) => y >= 38 && y < 52 && x >= 25 && x < 34, pants);
  image.fill(12, 51, 11, 4, 4); // boots
  image.fill(25, 51, 11, 4, 4);
  image.fill(12, 51, 11, 1, 9);
  image.fill(25, 51, 11, 1, 9);
  // the torso and arms (the shirt range, 16-31)
  const shirt = (x: number, y: number) => {
    const s = Math.floor((x - 9) * 11 / 30);
    return 30 - (s < 0 ? 0 : s > 11 ? 11 : s) - (y > 30 ? 1 : 0);
  };
  image.shape(
    (x, y) => inPolygon(x, y, [15, 17, 33, 17, 35, 37, 13, 37]),
    shirt,
  );
  image.shape((x, y) => inPolygon(x, y, [8, 19, 15, 17, 14, 33, 9, 34]), shirt);
  image.shape(
    (x, y) => inPolygon(x, y, [33, 17, 40, 19, 39, 34, 34, 33]),
    shirt,
  );
  image.fill(13, 36, 22, 3, 3); // belt
  image.fill(22, 36, 4, 3, 111);
  // hands
  image.shape((x, y) => inCircle(x, y, 9.5, 36, 2.6), () => 121);
  image.shape((x, y) => inCircle(x, y, 38.5, 36, 2.6), () => 121);
  // head: cap, then skin, goggles and a smile
  image.shape(
    (x, y) => inCircle(x, y, 24, 10, 7.4),
    (x, y) => {
      if (y < 8) return 88 - (x < 24 ? 0 : 1) - (y < 5 ? 0 : 1);
      return 125 - Math.floor((x - 17) * 5 / 14);
    },
  );
  image.fill(17, 8, 15, 1, 84);
  for (const lx of [20.6, 27.4]) {
    image.shape((x, y) => inCircle(x, y, lx, 11, 3), () => 4);
    image.shape(
      (x, y) => inCircle(x, y, lx, 11, 2.2),
      (_x, y) => y < 11 ? 211 : 214,
    );
  }
  image.set(19, 10, 245);
  image.set(26, 10, 245);
  image.fill(21, 15, 6, 1, 66);
  image.set(20, 14, 66);
  image.set(27, 14, 66);
  outlined(image, 1);
  return Qpic_Make(image);
}

/** The Time, Secrets and Monsters labels of the intermission, 160x144 */
function inter(glyphs: Glyphs): Uint8Array {
  const image = new Image(160, 144, TRANSPARENT);
  const labels = ["Time", "Secrets", "Monsters"];
  for (let i = 0; i < 3; i++) {
    const text = Text_Pic(glyphs, [labels[i]], 160, 28, 28, {
      scale: 3,
      ramp: TITLE_RAMP,
      outline: OUTLINE,
      center: false,
      x0: 4,
      y0: 1,
    });
    for (let y = 0; y < 28; y++) {
      for (let x = 0; x < 160; x++) {
        const c = text.get(x, y);
        if (c !== TRANSPARENT) image.set(x, 8 + i * 40 + y - 2, c);
      }
    }
  }
  return Qpic_Make(image);
}

/**
 * Every loose menu, screen and intermission lump: an array of
 * { name, data } named by path in the pak ("gfx/ttl_main.lmp").
 */
export function Menus_Build(glyphs: Glyphs): PakFile[] {
  const out: PakFile[] = [];
  const add = (name: string, data: Uint8Array) =>
    out.push({ name: "gfx/" + name + ".lmp", data });

  add("qplaque", qplaque(glyphs));
  add("ttl_main", title(glyphs, "Main Menu"));
  add("ttl_sgl", title(glyphs, "Single Player"));
  add("p_load", title(glyphs, "Load Game"));
  add("p_save", title(glyphs, "Save Game"));
  add("p_multi", title(glyphs, "Multiplayer"));
  add("ttl_rooms", title(glyphs, "Rooms"));
  add("p_option", title(glyphs, "Options"));
  add("ttl_cstm", title(glyphs, "Customize"));

  add(
    "mainmenu",
    rows(glyphs, ["Single Player", "Multiplayer", "Options", "Help", "Quit"]),
  );
  add("sp_menu", rows(glyphs, ["New Game", "Load", "Save"]));
  add("mp_menu", rows(glyphs, ["Join Game", "New Game", "Setup"]));
  // games/icaro's main menu: one row for each of menu.ts's mainRows
  add(
    "icaro_main",
    rows(glyphs, [
      "Continue",
      "New Game",
      "Load",
      "Save",
      "Rooms",
      "Options",
      "Quit",
      "Launcher",
    ]),
  );
  for (let f = 0; f < 6; f++) add("menudot" + (f + 1), menudot(f));

  add("bigbox", Qpic_Make(boxCanvas(72, 72, 0)));
  add("menuplyr", menuplyr());
  for (const tile of boxTiles()) out.push(tile);

  add("pause", title(glyphs, "Paused"));
  add("loading", title(glyphs, "Loading"));
  add("complete", title(glyphs, "Complete", 192));
  add("inter", inter(glyphs));
  add("ranking", title(glyphs, "Ranking"));
  add("finale", title(glyphs, "Congratulations!"));
  return out;
}
