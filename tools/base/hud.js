// The base's status bar art (web-only tooling): every gfx.wad lump that
// Sbar_Init (src/games/quake/sbar.ts) loads for standard Quake. All of it is
// drawn by code in palette indices of LibreQuake's palette (see raster.js).
//
// Sizes follow sbar.ts: the three bars are 320x24; the digits, faces, ammo and
// armour pictures 24x24 (the digits are drawn 24 apart, right to left); the
// weapons 24x16, the lightning gun 48x16 (the inventory bar draws them 24
// apart, the lightning gun over the last two slots); the keys and powerups
// 16x16; the sigil pieces 8x16.
//
// The status-bar faces are Icaro's own: a round-faced pilot in a leather cap
// with small white wings and goggles. There are five health levels (face1 is
// the healthiest), each with a pain variant (face_p*, the head turned to the
// side with the lenses flashing) and four powerup faces.

import { Text_Draw } from "./bigfont.js";
import {
  Armor_Draw,
  Cells_Draw,
  Icon_Pic,
  Invis_Draw,
  Invuln_Draw,
  Key_Draw,
  KEYS,
  Nails_Draw,
  Quad_Draw,
  Rocket_Draw,
  Shells_Draw,
  Suit_Draw,
  Weapon_Draw,
  WEAPON_NAMES,
} from "./icons.js";
import {
  Dither,
  Hash2,
  Image,
  inCircle,
  inPolygon,
  Qpic_Make,
  TRANSPARENT,
} from "./raster.js";
import { WAD_TYP_QPIC } from "./wad.js";

const DIGIT_RAMP = [192, 193, 194, 195, 196, 197, 198, 199];
const DIGIT_OUTLINE = 206;
const ALERT_RAMP = [251, 251, 250, 250, 249, 249, 248, 248];
const ALERT_OUTLINE = 65;

/**
 * Fills the shape (inside(x, y) at pixel centres) with a ramp from y0 to y1
 * and outlines it in 8 directions.
 */
function shapeFill(image, inside, ramp, y0, y1, outline) {
  const mask = new Uint8Array(image.width * image.height);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (inside(x + 0.5, y + 0.5)) mask[y * image.width + x] = 1;
    }
  }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (mask[y * image.width + x] === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= image.width || ny >= image.height) {
            continue;
          }
          if (mask[ny * image.width + nx] === 0) image.set(nx, ny, outline);
        }
      }
    }
  }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (mask[y * image.width + x] === 0) continue;
      let r = Math.floor((y - y0) * ramp.length / (y1 - y0));
      if (r < 0) r = 0;
      if (r >= ramp.length) r = ramp.length - 1;
      image.set(x, y, ramp[r]);
    }
  }
}

/**
 * The 16 numbers and signs of one set: num_0-9, minus, colon, slash. The
 * digits are the console font's, three times as big and a pixel bolder,
 * centred in 24x24; the colon and slash sit at the left of theirs, because
 * the engine draws them 2 and 12 pixels from the digits beside them
 * (Sbar_IntermissionPicture's layout).
 */
function numberLumps(glyphs, prefix, ramp, outline) {
  const out = [];
  for (let d = 0; d < 10; d++) {
    const image = new Image(24, 24, TRANSPARENT);
    Text_Draw(image, glyphs, String(d), 4, 2, 3, ramp, outline, true);
    out.push({ name: prefix + d, data: Qpic_Make(image) });
  }
  const minus = new Image(24, 24, TRANSPARENT);
  shapeFill(
    minus,
    (x, y) => x >= 5 && x <= 19 && y >= 10 && y <= 14,
    ramp,
    10,
    14,
    outline,
  );
  out.push({ name: prefix + "minus", data: Qpic_Make(minus) });

  const colon = new Image(24, 24, TRANSPARENT);
  shapeFill(
    colon,
    (x, y) => inCircle(x, y, 5.5, 8.5, 2.6) || inCircle(x, y, 5.5, 16.5, 2.6),
    ramp,
    5,
    19,
    outline,
  );
  out.push({ name: prefix + "colon", data: Qpic_Make(colon) });

  const slash = new Image(24, 24, TRANSPARENT);
  shapeFill(
    slash,
    (x, y) => inPolygon(x, y, [6.5, 2, 10.5, 2, 4.5, 22, 0.5, 22]),
    ramp,
    2,
    22,
    outline,
  );
  out.push({ name: prefix + "slash", data: Qpic_Make(slash) });
  return out;
}

// the bars

/** The bar's own background: a slate gradient lit from above */
function barBackground(image) {
  for (let y = 0; y < image.height; y++) {
    const v = Math.floor((image.height - 1 - y) * 48 / (image.height - 1));
    const base = 33 + (v >> 4);
    for (let x = 0; x < image.width; x++) {
      let c = Dither(x, y, base, base + 1, v & 15);
      if (Hash2(x, y, 7) % 11 === 0) c = base;
      image.set(x, y, c);
    }
  }
  image.fill(0, 0, image.width, 1, 45); // the lit top edge
  image.fill(0, 1, image.width, 1, 41);
  image.fill(0, image.height - 1, image.width, 1, 32);
}

/** A sunk panel: dark inside, dark top and left edges, a lit bottom and right */
function sunk(image, x, y, w, h) {
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      image.set(x + i, y + j, Dither(i + x, j + y, 32, 33, 6));
    }
  }
  image.fill(x, y, w, 1, 32);
  image.fill(x, y, 1, h, 32);
  image.fill(x, y + h - 1, w, 1, 39);
  image.fill(x + w - 1, y, 1, h, 39);
}

/** A small gold diamond */
function diamond(image, cx, cy) {
  image.shape(
    (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      return (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy) <= 3;
    },
    (x, y) => (x + y) % 2 === 0 ? 195 : 193,
  );
}

/** sbar: armour, face, health and ammo, in sunk panels (320x24) */
function sbarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  sunk(image, 0, 1, 98, 23); // armour: icon at 0, number at 24
  sunk(image, 137, 1, 73, 23); // health: number at 136
  sunk(image, 223, 1, 97, 23); // ammo: icon at 224, number at 248
  // the face's frame (the face is drawn over 112-136)
  image.fill(110, 2, 1, 22, 32);
  image.fill(111, 2, 1, 22, 39);
  image.fill(136, 2, 1, 22, 32);
  diamond(image, 104, 12);
  diamond(image, 216, 12);
  return Qpic_Make(image);
}

/** ammo cell i of the inventory bar: a small picture beside the count */
function miniAmmo(image, i, x) {
  switch (i) {
    case 0: // shells
      image.fill(x, 2, 3, 4, 231);
      image.fill(x, 5, 3, 2, 109);
      image.fill(x + 4, 2, 3, 4, 231);
      image.fill(x + 4, 5, 3, 2, 109);
      break;
    case 1: // nails
      for (let k = 0; k < 3; k++) {
        image.fill(x + k * 3, 2, 1, 5, 12);
        image.fill(x + k * 3 - 1, 2, 3, 1, 15);
      }
      break;
    case 2: // rockets
      image.fill(x + 2, 3, 3, 4, 9);
      image.fill(x + 3, 1, 1, 2, 233);
      image.fill(x + 1, 6, 5, 1, 233);
      break;
    default: // cells
      image.fill(x + 1, 2, 5, 5, 211);
      image.fill(x + 2, 1, 3, 1, 193);
      image.fill(x + 3, 3, 1, 3, 111);
  }
}

/**
 * ibar: the inventory bar (320x24). The top eight rows hold the four ammo
 * counts (cell i is 48 wide, its digits at 48i+6), the lower sixteen the seven
 * weapon slots (24 wide, the lightning gun's two slots one 48-wide slot), the
 * six items (16 wide from 192) and the four sigil pieces (8 wide from 288).
 */
function ibarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  for (let i = 0; i < 4; i++) {
    sunk(image, i * 48 + 2, 1, 44, 8);
    miniAmmo(image, i, i * 48 + 33);
  }
  sunk(image, 194, 1, 124, 8);
  for (let i = 0; i < 6; i++) sunk(image, i * 24 + 1, 8, 22, 15);
  sunk(image, 145, 8, 46, 15);
  for (let i = 0; i < 6; i++) sunk(image, 192 + i * 16, 8, 16, 15);
  sunk(image, 288, 8, 32, 15);
  return Qpic_Make(image);
}

/** scorebar: the deathmatch and co-op scores bar (320x24), text goes on it */
function scorebarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  sunk(image, 3, 3, 314, 19);
  diamond(image, 8, 12);
  diamond(image, 311, 12);
  return Qpic_Make(image);
}

// the faces

/** Brightness 0-15 of every palette entry */
function brightness(palette) {
  const out = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const lum = (palette[i * 3] * 3 + palette[i * 3 + 1] * 6 +
      palette[i * 3 + 2]) / 10;
    out[i] = Math.floor(lum / 16);
  }
  return out;
}

const SKIN = [
  [126, 125, 124, 123, 122, 121, 120],
  [160, 161, 162, 163, 164, 165, 166],
  [176, 177, 178, 179, 180, 181, 182],
];

/**
 * Draws one face into a 24x24 image. level 0-4 (0 healthy, 4 nearly dead),
 * pain turns the head and flashes the lenses.
 */
function faceImage(level, pain) {
  const image = new Image(24, 24, 34);
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      image.set(x, y, Dither(x, y, 33, 34, 5 + (y >> 2)));
    }
  }
  const dx = pain ? -2 : 0;
  const skin = SKIN[level < 2 ? 0 : level < 4 ? 1 : 2];
  const cx = 12 + dx;
  const inHead = (px, py) => {
    const ex = (px - cx) / 7.6;
    const ey = (py - 13) / 8.6;
    return ex * ex + ey * ey <= 1;
  };

  // the wings: two fans of feathers at the cap's sides
  const wing = (mirror) => {
    const mx = (v) => mirror ? 24 - v + dx : v + dx;
    const pts = [4.6, 8.5, 0.3, 4.2, 1.2, 8, 0, 10.2, 1.6, 12, 4.6, 12.6];
    const out = [];
    for (let i = 0; i < pts.length; i += 2) out.push(mx(pts[i]), pts[i + 1]);
    image.shape(
      (x, y) => inPolygon(x, y, out),
      (_x, y) => y < 8 ? 15 : y < 10 ? 13 : y < 12 ? 11 : 8,
    );
    image.shape(
      (x, y) => inPolygon(x, y, out) && ((x + y) & 3) === 0,
      () => 6,
    );
  };
  wing(false);
  wing(true);

  // the head, lit from the left, with an outline
  image.shape(
    (x, y) => inHead(x, y),
    (x, y) => {
      let s = Math.floor((x - (cx - 7)) * skin.length / 14);
      if (s < 0) s = 0;
      if (s >= skin.length) s = skin.length - 1;
      if (y >= 9) return skin[s];
      // the leather cap
      return 29 - s * 2 > 17 ? 29 - s * 2 : 18;
    },
  );
  image.shape(
    (x, y) =>
      !inHead(x, y) && (inHead(x - 1, y) || inHead(x + 1, y) ||
        inHead(x, y - 1) || inHead(x, y + 1)) &&
      y > 4,
    () => 17,
  );
  image.fill(cx - 7, 9, 15, 1, 19); // the cap's band
  image.fill(cx - 7, 10, 15, 1, 20);
  image.set(cx - 1, 6, 111); // Icaro's sun on the cap
  image.set(cx, 6, 111);
  image.set(cx - 1, 7, 109);
  image.set(cx, 7, 109);

  // the goggles: two lenses with dark rims
  const lens = (lx) => {
    image.shape(
      (x, y) => inCircle(x, y, lx + dx, 12.6, 3.3),
      () => 4,
    );
    image.shape(
      (x, y) => inCircle(x, y, lx + dx, 12.6, 2.5),
      (_x, y) => pain ? 254 : y < 12 ? 211 : 214,
    );
    if (pain === false) image.set(Math.floor(lx - 1.5) + dx, 11, 245);
  };
  lens(8.6);
  lens(15.4);
  image.set(cx, 13, 4); // the strap between the lenses
  image.set(cx - 1, 13, 4);
  image.set(cx, 16, skin[5]); // the nose
  image.set(cx, 17, skin[6]);

  // the mouth, by health level (and open when hurt)
  const mouth = 66;
  if (pain) {
    const m = level === 0 ? 2 : 1;
    image.fill(cx - m, 18, 2 * m + 1, 3, 1);
    image.fill(cx - m + 1, 20, 2 * m - 1, 1, 249);
  } else if (level === 0) {
    image.set(cx - 3, 18, mouth);
    image.fill(cx - 2, 19, 5, 1, mouth);
    image.set(cx + 3, 18, mouth);
  } else if (level === 1) {
    image.fill(cx - 3, 19, 7, 1, mouth);
  } else if (level === 2) {
    image.fill(cx - 2, 19, 5, 1, mouth);
    image.set(cx - 3, 20, mouth);
    image.set(cx + 3, 20, mouth);
  } else if (level === 3) {
    image.fill(cx - 3, 19, 7, 2, 1);
    image.fill(cx - 2, 19, 5, 1, 12);
  } else {
    image.fill(cx - 3, 18, 7, 3, 1);
    image.fill(cx - 2, 18, 1, 1, 12);
    image.fill(cx, 18, 1, 1, 12);
    image.fill(cx + 2, 18, 1, 1, 12);
  }

  // damage: a scratch, a bruise, blood, cracked lenses
  if (level >= 2) {
    for (let k = 0; k < 4; k++) image.set(cx + 4 + k, 15 + k, 250);
  }
  if (level >= 3) {
    image.shape((x, y) => inCircle(x, y, cx - 4.5, 17, 2.2), () => 137);
    for (let k = 0; k < 4; k++) image.set(cx + 1, 8 + k, 249);
  }
  if (level >= 4) {
    for (let k = 0; k < 5; k++) {
      image.set(cx + 5 - k, 10 + k, 254); // a cracked right lens
      image.set(cx - 7 + k, 14 - k, 254); // and the left
    }
    image.fill(cx + 2, 19, 1, 3, 249);
    image.fill(cx + 5, 17, 2, 2, 248);
  }
  return image;
}

/** The face, as a hologram: scanlines of the figure with bright edges */
function ghost(image) {
  const out = new Image(24, 24, 0);
  const inFace = (x, y) => {
    if (x < 0 || y < 0 || x >= 24 || y >= 24) return false;
    return image.get(x, y) !== Dither(x, y, 33, 34, 5 + (y >> 2));
  };
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      let c = Dither(x, y, 33, 34, 5 + (y >> 2));
      if (inFace(x, y)) {
        const edge = !inFace(x - 1, y) || !inFace(x + 1, y) ||
          !inFace(x, y - 1) || !inFace(x, y + 1);
        c = edge ? 15 : (y & 1) === 0 ? 11 : 5;
      }
      out.set(x, y, c);
    }
  }
  return out;
}

/** Recolours an image by brightness through a 16-entry ramp (dark first) */
function tint(image, bright, ramp) {
  for (let i = 0; i < image.data.length; i++) {
    image.data[i] = ramp[bright[image.data[i]]];
  }
  return image;
}

function faceLumps(palette) {
  const bright = brightness(palette);
  const gold = [];
  const violet = [];
  for (let l = 0; l < 16; l++) {
    gold.push(207 - l);
    violet.push(223 - l);
  }
  const out = [];
  for (let n = 1; n <= 5; n++) {
    out.push({ name: "face" + n, data: Qpic_Make(faceImage(n - 1, false)) });
    out.push({ name: "face_p" + n, data: Qpic_Make(faceImage(n - 1, true)) });
  }
  const healthy = faceImage(0, false);
  out.push({ name: "face_invis", data: Qpic_Make(ghost(healthy)) });
  out.push({
    name: "face_invul2",
    data: Qpic_Make(tint(faceImage(0, false), bright, gold)),
  });
  out.push({
    name: "face_inv2",
    data: Qpic_Make(tint(ghost(healthy), bright, gold)),
  });
  out.push({
    name: "face_quad",
    data: Qpic_Make(tint(faceImage(0, true), bright, violet)),
  });
  return out;
}

// the weapons, items, ammo and armour

/**
 * Tone-to-index keys of the weapon sets: inv (plain), inv2 (selected, gold)
 * and inva1-5 (the pick-up flash: bright, then back to plain).
 */
const WEAPON_KEYS = {
  inv: [3, 5, 8, 11, 13, 94],
  inv2: KEYS.gold,
  inva1: [8, 12, 14, 254, 254, 254],
  inva2: [112, 237, 238, 252, 254, 253],
  inva3: [205, 196, 193, 252, 253, 111],
  inva4: [225, 232, 235, 239, 252, 237],
  inva5: [4, 9, 12, 14, 15, 109],
};

function weaponLumps() {
  const out = [];
  for (const weapon of WEAPON_NAMES) {
    const tones = Weapon_Draw(weapon);
    for (const [prefix, key] of Object.entries(WEAPON_KEYS)) {
      out.push({ name: prefix + "_" + weapon, data: Icon_Pic(tones, key) });
    }
  }
  return out;
}

function itemLumps() {
  const out = [];
  const add = (name, tones, key) =>
    out.push({ name: name, data: Icon_Pic(tones, key) });
  add("sb_key1", Key_Draw(), KEYS.silver);
  add("sb_key2", Key_Draw(), KEYS.gold);
  add("sb_invis", Invis_Draw(), KEYS.grey);
  add("sb_invuln", Invuln_Draw(), KEYS.gold);
  add("sb_suit", Suit_Draw(), KEYS.green);
  add("sb_quad", Quad_Draw(), KEYS.blue);
  add("sb_shells", Shells_Draw(), KEYS.red);
  add("sb_nails", Nails_Draw(), KEYS.steel);
  add("sb_rocket", Rocket_Draw(), KEYS.grey);
  add("sb_cells", Cells_Draw(), KEYS.blue);
  const armor = Armor_Draw();
  add("sb_armor1", armor, KEYS.green);
  add("sb_armor2", armor, KEYS.gold);
  add("sb_armor3", armor, KEYS.red);
  return out;
}

/**
 * The four sigil pieces, 8x16: slices of one 32x16 emblem, the Icaro mark
 * (a sun above two raised wings), so the four collected runes make the picture.
 */
function sigilLumps() {
  const emblem = new Image(32, 16, TRANSPARENT);
  shapeFill(
    emblem,
    (x, y) => inCircle(x, y, 16, 6, 5.2),
    [193, 195, 197, 199],
    1,
    11,
    206,
  );
  const wingL = [14.5, 15, 1.5, 7, 4, 5.5, 5, 9, 9, 7, 10, 11, 13, 13];
  const wingR = [];
  for (let i = 0; i < wingL.length; i += 2) {
    wingR.push(32 - wingL[i], wingL[i + 1]);
  }
  const wings = new Image(32, 16, TRANSPARENT);
  shapeFill(
    wings,
    (x, y) => inPolygon(x, y, wingL) || inPolygon(x, y, wingR),
    [15, 13, 11, 9, 7],
    5,
    15,
    4,
  );
  for (let i = 0; i < emblem.data.length; i++) {
    if (wings.data[i] !== TRANSPARENT) emblem.data[i] = wings.data[i];
  }
  const out = [];
  for (let n = 0; n < 4; n++) {
    const slice = new Image(8, 16, TRANSPARENT);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 8; x++) slice.set(x, y, emblem.get(n * 8 + x, y));
    }
    out.push({ name: "sb_sigil" + (n + 1), data: Qpic_Make(slice) });
  }
  return out;
}

/**
 * Every HUD lump, as { name, type, data } for the WAD writer. glyphs: the
 * parsed console font; palette: the 768-byte palette (for the powerup faces'
 * tints).
 */
export function Hud_Build(glyphs, palette) {
  const lumps = [
    ...numberLumps(glyphs, "num_", DIGIT_RAMP, DIGIT_OUTLINE),
    ...numberLumps(glyphs, "anum_", ALERT_RAMP, ALERT_OUTLINE),
    { name: "sbar", data: sbarLump() },
    { name: "ibar", data: ibarLump() },
    { name: "scorebar", data: scorebarLump() },
    ...faceLumps(palette),
    ...weaponLumps(),
    ...itemLumps(),
    ...sigilLumps(),
  ];
  for (const lump of lumps) lump.type = WAD_TYP_QPIC;
  return lumps;
}
