// The base's generated 2D art for the console and screen (web-only tooling):
// gfx/conback.lmp, and the gfx.wad lumps backtile, disc, net and turtle. All
// of it is drawn by code (raster.ts) in palette indices of Quake's
// palette, the one the base ships: the blue-grey ramp is 32-47, the brown
// ramp 16-31, the grey ramp 0-15, the orange ramp 80-111.
//
// Sizes follow what the engine draws: conback is 320x200 (Draw_ConbackVersion
// stamps the version into that size only), backtile is 64x64 (it is tiled),
// disc is 24x24 (primitives.ts draws it at the top right corner), net and turtle
// are 32x32 (screen/screen.ts). Transparent pixels of a qpic are index 255.

import { INK } from "./conchars.ts";
import {
  Dither,
  Hash2,
  Image,
  inCircle,
  inPolygon,
  Qpic_Make,
  TRANSPARENT,
} from "./raster.ts";

export const CONBACK_WIDTH = 320;
export const CONBACK_HEIGHT = 200;

/**
 * Draws text with the conchars lump's plain ink, scaled by an integer, in one
 * colour. Only the ink pixels are drawn (no shadow).
 */
function drawText(
  image: Image,
  conchars: Uint8Array,
  text: string,
  x: number,
  y: number,
  scale: number,
  colour: number,
): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const ox = (code & 15) * 8;
    const oy = (code >> 4) * 8;
    for (let cy = 0; cy < 8; cy++) {
      for (let cx = 0; cx < 8; cx++) {
        if (conchars[(oy + cy) * 128 + ox + cx] !== INK) continue;
        image.rect(
          x + (i * 8 + cx) * scale,
          y + cy * scale,
          x + (i * 8 + cx + 1) * scale,
          y + (cy + 1) * scale,
          colour,
        );
      }
    }
  }
}

/**
 * The mark on the 32-unit grid of the status bar's sigils and the menus'
 * plaque, a sun above two raised wings: whether a point is in its sun, or in a
 * wing. Their shading is their own.
 */
const SIGIL_WING = [14.5, 15, 1.5, 7, 4, 5.5, 5, 9, 9, 7, 10, 11, 13, 13];
const SIGIL_WING_R = SIGIL_WING.map((v, i) => i % 2 === 0 ? 32 - v : v);
export const inSigilSun = (x: number, y: number) => inCircle(x, y, 16, 6, 5.2);
export const inSigilWings = (x: number, y: number) =>
  inPolygon(x, y, SIGIL_WING) || inPolygon(x, y, SIGIL_WING_R);

/**
 * The Icaro mark's shapes, as apps/web/static/icon.svg draws them (512x512, its group
 * moved down 36): the sun's [ x, y, radius ] and each wing's polygon.
 */
export const MARK_SUN: readonly [x: number, y: number, radius: number] = [
  256,
  176,
  72,
];
export const MARK_WING = [
  ...[236, 304, 60, 212, 84, 286, 112, 280],
  ...[132, 336, 162, 330, 186, 382, 236, 408],
];
export const MARK_WING_R = MARK_WING.map((v, i) => i % 2 === 0 ? 512 - v : v);

/**
 * The console background: a dark blue-grey vertical gradient (dithered
 * between neighbouring palette indices), the Icaro mark of apps/web/static/icon.svg (a
 * sun above two raised wings) dimmed so the console's text stays readable, and
 * the name under it. Returns the lump (a qpic). conchars is the built conchars
 * lump, for the name.
 */
export function Conback_Build(conchars: Uint8Array): Uint8Array {
  const image = new Image(CONBACK_WIDTH, CONBACK_HEIGHT, 32);
  for (let y = 0; y < CONBACK_HEIGHT; y++) {
    const v = Math.floor(y * 64 / CONBACK_HEIGHT);
    const base = 32 + (v >> 4);
    for (let x = 0; x < CONBACK_WIDTH; x++) {
      image.set(x, y, Dither(x, y, base, base + 1, v & 15));
    }
  }

  // the icon's shapes, scaled by 0.36 and centred on (160, 92)
  const s = 0.36;
  const ox = 160 - 256 * s;
  const oy = 92 - 256 * s;
  const [sun, wing, wingR] = [MARK_SUN, MARK_WING, MARK_WING_R];

  const to = (px: number, py: number) => [(px - ox) / s, (py - oy) / s];
  image.shape(
    (px, py) => {
      const [sx, sy] = to(px, py);
      return inCircle(sx, sy, sun[0], sun[1], sun[2]);
    },
    (x, y) =>
      Dither(
        x,
        y,
        20,
        21,
        Math.min(15, Math.max(0, Math.floor((y - 37) * 16 / 55))),
      ),
  );
  image.shape(
    (px, py) => {
      const [sx, sy] = to(px, py);
      return inPolygon(sx, sy, wing) || inPolygon(sx, sy, wingR);
    },
    (x, y) =>
      Dither(
        x,
        y,
        38,
        39,
        Math.min(15, Math.max(0, Math.floor((y - 60) * 16 / 90))),
      ),
  );

  const name = "ICARO";
  drawText(image, conchars, name, 160 - name.length * 8, 150, 2, 40);

  return Qpic_Make(image);
}

/**
 * backtile: 64x64 and seamless (the drawing wraps at its own size): a dark
 * lattice of diagonals every 16 pixels over faint noise.
 */
export function Backtile_Build(): Uint8Array {
  const image = new Image(64, 64, 33);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      let c = 33 + (Hash2(x, y, 1) % 4 === 0 ? 1 : 0);
      if (((x + y) & 15) === 0 || ((x - y) & 15) === 0) c = 36;
      image.set(x, y, c);
    }
  }
  return Qpic_Make(image);
}

/** disc: 24x24, a disc with a hole and a label, drawn at the top right */
export function Disc_Build(): Uint8Array {
  const image = new Image(24, 24, TRANSPARENT);
  const c = 12;
  image.shape(
    (x, y) => inCircle(x, y, c, c, 11.5),
    (x, y) => {
      const dx = x + 0.5 - c, dy = y + 0.5 - c;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 6) return TRANSPARENT;
      if (d2 <= 20) return 95;
      if (d2 > 100) return 5;
      return dx + dy < 0 ? 13 : 8;
    },
  );
  return Qpic_Make(image);
}

/** net: 32x32, two unplugged ends with a lightning bolt between them */
export function Net_Build(): Uint8Array {
  const image = new Image(32, 32, TRANSPARENT);
  const plug = (mirror: boolean) => {
    const mx = (x0: number, x1: number) =>
      mirror ? [31 - x1 + 1, 31 - x0 + 1] : [x0, x1];
    const box = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      col: number,
    ) => {
      const [a, b] = mx(x0, x1);
      image.rect(a, y0, b, y1, col);
    };
    box(0, 15, 4, 17, 6); // cable
    box(3, 10, 13, 22, 4); // body shadow
    box(3, 10, 12, 21, 10); // body
    box(3, 10, 12, 11, 15); // highlight
    box(13, 12, 15, 14, 15); // prongs
    box(13, 18, 15, 20, 15);
  };
  plug(false);
  plug(true);
  const bolt = [17, 5, 11, 16, 15, 16, 13, 27, 21, 14, 17, 14, 20, 5];
  image.shape((x, y) => inPolygon(x, y, bolt), () => 111);
  return Qpic_Make(image);
}

/** turtle: 32x32, the slow-frame indicator: a turtle in profile */
export function Turtle_Build(): Uint8Array {
  const image = new Image(32, 32, TRANSPARENT);
  const body = 63, shell = 58, plate = 60;
  image.rect(5, 23, 26, 26, body); // belly
  image.rect(7, 26, 12, 30, body); // legs
  image.rect(19, 26, 24, 30, body);
  image.shape(
    (x, y) => inPolygon(x, y, [5, 24, 0, 22, 1, 27, 5, 26]),
    () => body,
  ); // tail
  image.shape((x, y) => inCircle(x, y, 28, 20, 3.6), () => body); // head
  image.set(29, 19, 0); // eye
  image.shape(
    (x, y) => {
      const dx = (x - 15) / 11, dy = (y - 23) / 11;
      return y <= 23 && dx * dx + dy * dy <= 1;
    },
    (x, y) => (((x >> 2) + (y >> 2)) & 1) === 0 ? shell : plate,
  );
  return Qpic_Make(image);
}
