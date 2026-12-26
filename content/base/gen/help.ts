// The base's six help pages, gfx/help0.lmp-help5.lmp (web-only tooling): what
// F1 shows with Quake's game module (src/games/quake/menu.ts mHelpDraw draws
// them at (0, 0), full screen); Icaro's has no help screen. Each is
// 320x200, opaque: a slate panel, a title set large (bigfont.ts) and lines of
// the console font (the conchars lump, 8x8 cells, 36 columns at most). The
// text states the default key bindings of src/games/quake/default_cfg.ts.

import type { Glyphs } from "./glyphs.ts";
import type { PakFile } from "./lump.ts";
import { Text_Pic, Text_Width } from "./bigfont.ts";
import { Dither, Hash2, Image, Qpic_Make, TRANSPARENT } from "./raster.ts";

const TITLE_RAMP = [192, 193, 194, 195, 196, 197, 198, 199];

/** A line may be "key|what it does" */
type HelpPage = readonly [title: string, lines: readonly string[]];

const PAGES: readonly HelpPage[] = [
  [
    "Icaro",
    [
      "A web-native game engine based on",
      "modern Quake engines.",
      "",
      "This is Icaro's own base content:",
      "the engine starts and runs on it",
      "with no Quake data installed.",
      "",
      "Up/Down or Left/Right turn the",
      "pages of this help. Esc leaves it.",
    ],
  ],
  [
    "Moving",
    [
      "W, Up|walk forward",
      "S, Down|walk back",
      "A, D|strafe left/right",
      "Left, Right|turn",
      "Space|jump",
      "E, C|swim up, swim down",
      "Shift|hold to run",
      "Mouse|look around",
      "Mouse 2|jump",
    ],
  ],
  [
    "Fighting",
    [
      "Mouse 1, Ctrl|fire",
      "1 to 8|choose a weapon",
      "/|next weapon",
      "Wheel down|next weapon",
      "Wheel up|previous weapon",
      "Tab|hold for the scores",
    ],
  ],
  [
    "Keys",
    [
      "Esc|menu",
      "~ or `|console",
      "F1|this help",
      "F2, F3|save, load",
      "F4|options",
      "F5|multiplayer",
      "F6, F9|quick save/load",
      "F10|quit",
      "F12|screenshot",
      "Pause|pause the game",
    ],
  ],
  [
    "Multiplayer",
    [
      "F5 opens the multiplayer menu:",
      "",
      "Join Game|find a room",
      "New Game|host a game",
      "Setup|name and colours",
      "",
      "T|talk to everyone",
      "Tab|hold for the scores",
    ],
  ],
  [
    "Console",
    [
      "Open it with ~ or `. Some commands:",
      "",
      "map name|start a map",
      "bind key cmd|bind a key",
      "exec file|run a config file",
      "echo text|print a line",
      "cmdlist|list the commands",
      "cvarlist|list the settings",
      "quit|leave",
    ],
  ],
];

/** Draws text with the conchars lump's own pixels (ink and shadow) */
function drawChars(
  image: Image,
  conchars: Uint8Array,
  text: string,
  x: number,
  y: number,
  colourHalf: boolean,
): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) + (colourHalf ? 128 : 0);
    const ox = (code & 15) * 8;
    const oy = (code >> 4) * 8;
    for (let cy = 0; cy < 8; cy++) {
      for (let cx = 0; cx < 8; cx++) {
        const c = conchars[(oy + cy) * 128 + ox + cx];
        if (c !== 0) image.set(x + i * 8 + cx, y + cy, c);
      }
    }
  }
}

/** The page's slate background and its frame */
function background(image: Image): void {
  const w = image.width;
  const h = image.height;
  for (let y = 0; y < h; y++) {
    const v = Math.floor((h - 1 - y) * 32 / (h - 1));
    const base = 33 + (v >> 4);
    for (let x = 0; x < w; x++) {
      let c = Dither(x, y, base, base + 1, v & 15);
      if (Hash2(x, y, 11) % 13 === 0) c = base;
      image.set(x, y, c);
    }
  }
  image.fill(6, 6, w - 12, 1, 195);
  image.fill(6, h - 7, w - 12, 1, 195);
  image.fill(6, 6, 1, h - 12, 195);
  image.fill(w - 7, 6, 1, h - 12, 195);
  image.fill(8, 8, w - 16, 1, 38);
  image.fill(8, h - 9, w - 16, 1, 33);
  image.fill(8, 8, 1, h - 16, 38);
  image.fill(w - 9, 8, 1, h - 16, 33);
}

/** The six pages: an array of { name, data } ("gfx/help0.lmp"...) */
export function Help_Build(glyphs: Glyphs, conchars: Uint8Array): PakFile[] {
  const out: PakFile[] = [];
  for (let n = 0; n < PAGES.length; n++) {
    const [heading, lines] = PAGES[n];
    const image = new Image(320, 200, 34);
    background(image);

    const head = Text_Pic(
      glyphs,
      [heading],
      320,
      28,
      28,
      {
        scale: 3,
        ramp: TITLE_RAMP,
        outline: 206,
        center: true,
        y0: 2,
      },
    );
    for (let y = 0; y < 28; y++) {
      for (let x = 0; x < 320; x++) {
        const c = head.get(x, y);
        if (c !== TRANSPARENT) image.set(x, 18 + y, c);
      }
    }
    const rule = Text_Width(glyphs, heading, 3) + 24;
    image.fill(160 - (rule >> 1), 50, rule, 1, 195);

    let y = 64;
    for (const line of lines) {
      const bar = line.indexOf("|");
      if (bar < 0) {
        drawChars(image, conchars, line, 24, y, false);
      } else {
        drawChars(image, conchars, line.substring(0, bar), 24, y, true);
        drawChars(image, conchars, line.substring(bar + 1), 136, y, false);
      }
      y += 12;
    }

    out.push({ name: "gfx/help" + n + ".lmp", data: Qpic_Make(image) });
  }
  return out;
}

/**
 * The pages' text, [title, lines], for the test that holds them to what
 * fits: plain lines to 36 characters, a key to 13, its description to 21.
 */
export const HELP_PAGES = PAGES;
