// The base's HUD icons (web-only tooling): the weapons, keys, powerups, ammo
// and armour pictures of the status bar. Each is drawn by code, from
// rectangles, circles and polygons, in *tones* (outline, dark, mid, light,
// white, accent) rather than palette indices; the caller picks a colour key
// that maps the tones to the palette, so one drawing gives the plain, selected
// and flashing weapon icons, or the three armour colours. Outlines are added
// automatically around what is drawn. Integer and IEEE + - * / only (see
// raster.js), so the pak's pinned SHA-256 holds on every platform.

import {
  Image,
  inCircle,
  inPolygon,
  Qpic_Make,
  TRANSPARENT,
} from "./raster.js";

/** Tones: 0 is transparent */
export const T_NONE = 0;
export const T_OUTLINE = 1;
export const T_DARK = 2;
export const T_MID = 3;
export const T_LIGHT = 4;
export const T_WHITE = 5;
export const T_ACCENT = 6;

/** A width x height drawing of tones */
class Tones {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height);
  }

  set(x, y, tone) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.data[y * this.width + x] = tone;
  }

  get(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.data[y * this.width + x];
  }

  rect(x, y, w, h, tone) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) this.set(x + i, y + j, tone);
    }
  }

  /** A horizontal cylinder: light on top, mid, dark under */
  cyl(x, y, w, h) {
    for (let j = 0; j < h; j++) {
      let tone = T_MID;
      if (h === 1) tone = T_MID;
      else if (j === 0) tone = T_LIGHT;
      else if (j === h - 1) tone = T_DARK;
      this.rect(x, y + j, w, 1, tone);
    }
  }

  /** A vertical cylinder: light on the left, mid, dark on the right */
  vcyl(x, y, w, h) {
    for (let i = 0; i < w; i++) {
      let tone = T_MID;
      if (w === 1) tone = T_MID;
      else if (i === 0) tone = T_LIGHT;
      else if (i === w - 1) tone = T_DARK;
      this.rect(x + i, y, 1, h, tone);
    }
  }

  circle(cx, cy, r, tone) {
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (inCircle(x + 0.5, y + 0.5, cx, cy, r)) this.set(x, y, tone);
      }
    }
  }

  polygon(pts, tone) {
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (inPolygon(x + 0.5, y + 0.5, pts)) this.set(x, y, tone);
      }
    }
  }

  /** Outlines the drawing: every empty pixel next to a drawn one */
  outline() {
    const marks = [];
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.get(x, y) !== T_NONE) continue;
        if (
          this.get(x - 1, y) !== T_NONE || this.get(x + 1, y) !== T_NONE ||
          this.get(x, y - 1) !== T_NONE || this.get(x, y + 1) !== T_NONE
        ) marks.push(x, y);
      }
    }
    for (let i = 0; i < marks.length; i += 2) {
      this.set(marks[i], marks[i + 1], T_OUTLINE);
    }
    return this;
  }
}

/**
 * Colour keys: the palette index of each tone (outline, dark, mid, light,
 * white, accent), for LibreQuake's palette.
 */
export const KEYS = {
  grey: [1, 4, 8, 12, 15, 95],
  gold: [205, 199, 195, 193, 192, 111],
  silver: [2, 6, 10, 13, 15, 134],
  red: [225, 229, 231, 233, 238, 109],
  green: [189, 183, 179, 177, 176, 109],
  blue: [221, 214, 211, 209, 245, 109],
  steel: [221, 36, 41, 45, 245, 94],
};

/** A drawing as a qpic through a key (tone 0 stays transparent) */
export function Icon_Pic(tones, key) {
  const image = new Image(tones.width, tones.height, TRANSPARENT);
  for (let i = 0; i < tones.data.length; i++) {
    const t = tones.data[i];
    if (t !== T_NONE) image.data[i] = key[t - 1];
  }
  return Qpic_Make(image);
}

/**
 * The weapons, in the engine's order: shotgun, sshotgun, nailgun, snailgun,
 * rlaunch (grenades), srlaunch (rockets), lightng. 24x16, the lightning gun
 * 48x16, all pointing right with a pixel of room for the outline.
 */
export const WEAPON_NAMES = [
  "shotgun",
  "sshotgun",
  "nailgun",
  "snailgun",
  "rlaunch",
  "srlaunch",
  "lightng",
];

export function Weapon_Draw(name) {
  const wide = name === "lightng";
  const t = new Tones(wide ? 48 : 24, 16);
  switch (name) {
    case "shotgun":
      t.rect(1, 8, 7, 4, T_ACCENT); // stock
      t.rect(1, 8, 7, 1, T_LIGHT);
      t.cyl(7, 6, 6, 4); // receiver
      t.cyl(12, 5, 10, 3); // barrel
      t.cyl(12, 8, 8, 2); // magazine tube
      t.rect(14, 10, 5, 2, T_ACCENT); // pump
      t.rect(9, 10, 1, 3, T_DARK); // trigger
      t.rect(21, 5, 1, 1, T_WHITE);
      break;
    case "sshotgun":
      t.rect(0, 8, 7, 4, T_ACCENT);
      t.rect(0, 8, 7, 1, T_LIGHT);
      t.cyl(6, 5, 5, 5);
      t.cyl(10, 4, 12, 3); // upper barrel
      t.cyl(10, 7, 12, 3); // lower barrel
      t.rect(13, 10, 6, 2, T_ACCENT);
      t.rect(8, 10, 1, 3, T_DARK);
      t.rect(21, 4, 1, 1, T_WHITE);
      break;
    case "nailgun":
      t.cyl(4, 6, 13, 5); // body
      t.cyl(17, 7, 5, 2); // barrel
      t.rect(7, 3, 6, 3, T_MID); // magazine
      t.rect(8, 4, 1, 1, T_WHITE);
      t.rect(10, 4, 1, 1, T_WHITE);
      t.rect(8, 11, 3, 4, T_ACCENT); // grip
      t.rect(21, 7, 1, 1, T_WHITE);
      break;
    case "snailgun":
      t.cyl(2, 5, 15, 6);
      t.cyl(17, 5, 5, 2);
      t.cyl(17, 8, 5, 2);
      t.cyl(5, 2, 9, 3); // drum
      t.rect(7, 3, 1, 1, T_WHITE);
      t.rect(10, 3, 1, 1, T_WHITE);
      t.rect(6, 11, 3, 4, T_ACCENT);
      t.rect(12, 11, 3, 3, T_DARK);
      t.rect(21, 5, 1, 1, T_WHITE);
      break;
    case "rlaunch":
      t.rect(1, 8, 5, 3, T_ACCENT);
      t.circle(10, 8, 4.4, T_MID); // drum
      t.circle(9, 7, 2.4, T_LIGHT);
      t.rect(10, 7, 1, 1, T_ACCENT);
      t.rect(8, 9, 1, 1, T_ACCENT);
      t.cyl(14, 6, 8, 3);
      t.rect(9, 12, 3, 3, T_ACCENT);
      t.rect(21, 6, 1, 1, T_WHITE);
      break;
    case "srlaunch":
      t.cyl(3, 4, 18, 5); // tube
      t.rect(20, 3, 2, 7, T_DARK); // flared muzzle
      t.rect(20, 3, 2, 1, T_LIGHT);
      t.rect(1, 5, 2, 3, T_DARK);
      t.rect(8, 2, 3, 2, T_DARK); // sight
      t.rect(9, 9, 3, 5, T_ACCENT);
      t.rect(14, 9, 2, 3, T_DARK);
      t.rect(5, 5, 1, 1, T_WHITE);
      t.rect(17, 5, 2, 3, T_ACCENT); // the rocket's fins at the muzzle
      break;
    case "lightng":
      t.rect(0, 7, 5, 3, T_ACCENT);
      t.cyl(4, 6, 16, 5);
      t.rect(8, 11, 3, 4, T_ACCENT);
      t.cyl(19, 7, 24, 3); // barrel
      for (let x = 22; x <= 38; x += 4) {
        t.rect(x, 5, 2, 7, T_ACCENT); // coils
        t.rect(x, 5, 2, 1, T_LIGHT);
      }
      t.rect(42, 4, 2, 2, T_WHITE); // the prongs
      t.rect(42, 11, 2, 2, T_WHITE);
      t.rect(44, 3, 2, 2, T_LIGHT);
      t.rect(44, 12, 2, 2, T_LIGHT);
      t.rect(45, 7, 2, 2, T_WHITE); // the arc
      break;
    default:
      throw new Error("Weapon_Draw: no weapon " + name);
  }
  return t.outline();
}

/** A silver or gold key, 16x16: a ring, a shaft and two teeth */
export function Key_Draw() {
  const t = new Tones(16, 16);
  t.circle(8, 4.5, 3.6, T_MID);
  t.circle(8, 4.5, 1.6, T_NONE);
  t.rect(5, 2, 2, 1, T_LIGHT);
  t.rect(7, 8, 2, 7, T_MID);
  t.rect(7, 8, 1, 7, T_LIGHT);
  t.rect(9, 11, 3, 2, T_MID);
  t.rect(9, 14, 2, 1, T_MID);
  return t.outline();
}

/** The invisibility pick-up, 16x16: an eye */
export function Invis_Draw() {
  const t = new Tones(16, 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (x + 0.5 - 8) / 7;
      const dy = (y + 0.5 - 8) / 4.2;
      if (dx * dx + dy * dy <= 1) t.set(x, y, T_LIGHT);
    }
  }
  t.circle(8, 8, 3.2, T_MID);
  t.circle(8, 8, 1.6, T_DARK);
  t.set(7, 7, T_WHITE);
  return t.outline();
}

/** The invulnerability pick-up, 16x16: a shield with a star */
export function Invuln_Draw() {
  const t = new Tones(16, 16);
  t.polygon([2, 1, 14, 1, 14, 8, 8, 15, 2, 8], T_MID);
  t.polygon([3, 2, 8, 2, 8, 13, 3, 8], T_LIGHT);
  t.polygon([
    8,
    4,
    9,
    7,
    12,
    7,
    9.6,
    9,
    10.5,
    12,
    8,
    10,
    5.5,
    12,
    6.4,
    9,
    4,
    7,
    7,
    7,
  ], T_ACCENT);
  return t.outline();
}

/** The biosuit pick-up, 16x16: a helmet and shoulders */
export function Suit_Draw() {
  const t = new Tones(16, 16);
  t.rect(2, 11, 12, 4, T_DARK);
  t.rect(2, 11, 12, 1, T_MID);
  t.circle(8, 6.5, 5.2, T_MID);
  t.circle(7, 5.5, 2.5, T_LIGHT);
  t.rect(4, 5, 8, 4, T_ACCENT); // the visor
  t.rect(5, 5, 2, 1, T_WHITE);
  return t.outline();
}

/** The quad damage pick-up, 16x16: four squares in a frame */
export function Quad_Draw() {
  const t = new Tones(16, 16);
  t.rect(1, 1, 14, 14, T_DARK);
  t.rect(2, 2, 5, 5, T_ACCENT);
  t.rect(9, 2, 5, 5, T_ACCENT);
  t.rect(2, 9, 5, 5, T_ACCENT);
  t.rect(9, 9, 5, 5, T_ACCENT);
  t.rect(2, 2, 5, 1, T_WHITE);
  t.rect(9, 2, 5, 1, T_WHITE);
  t.rect(2, 9, 5, 1, T_WHITE);
  t.rect(9, 9, 5, 1, T_WHITE);
  return t.outline();
}

/** Two shotgun shells standing up, 24x24 */
export function Shells_Draw() {
  const t = new Tones(24, 24);
  for (const x of [4, 13]) {
    t.vcyl(x, 5, 7, 11); // the plastic
    t.rect(x, 16, 7, 4, T_ACCENT); // the brass
    t.rect(x, 16, 7, 1, T_WHITE);
    t.rect(x + 1, 3, 5, 2, T_DARK); // the crimp
  }
  return t.outline();
}

/** A bundle of nails, 24x24 */
export function Nails_Draw() {
  const t = new Tones(24, 24);
  for (let i = 0; i < 4; i++) {
    const x = 3 + i * 5;
    t.rect(x, 4, 4, 2, T_LIGHT); // the heads
    t.rect(x + 1, 6, 2, 14, T_MID); // the shafts
    t.rect(x + 1, 6, 1, 14, T_LIGHT);
    t.rect(x + 1, 20, 1, 1, T_DARK); // the points
  }
  t.rect(2, 12, 20, 3, T_ACCENT); // the band
  t.rect(2, 12, 20, 1, T_WHITE);
  return t.outline();
}

/** A rocket pointing up, 24x24 */
export function Rocket_Draw() {
  const t = new Tones(24, 24);
  t.polygon([12, 1, 16, 8, 8, 8], T_ACCENT); // the head
  t.vcyl(8, 8, 8, 10);
  t.polygon([8, 14, 3, 22, 8, 20], T_DARK); // fins
  t.polygon([16, 14, 21, 22, 16, 20], T_DARK);
  t.rect(8, 18, 8, 3, T_DARK);
  t.rect(10, 21, 4, 2, T_ACCENT); // the flame
  t.rect(9, 11, 6, 2, T_ACCENT); // the band
  return t.outline();
}

/** A power cell, 24x24: a battery with a terminal and a bolt */
export function Cells_Draw() {
  const t = new Tones(24, 24);
  t.rect(9, 2, 6, 3, T_LIGHT); // the terminal
  t.vcyl(5, 5, 14, 17);
  t.rect(5, 5, 14, 2, T_DARK);
  t.polygon(
    [13, 8, 8, 15, 11.5, 15, 10.5, 21, 16, 13, 12.5, 13, 14, 8],
    T_ACCENT,
  );
  return t.outline();
}

/**
 * The armour, 24x24: a breastplate (the key makes it green, yellow or red).
 */
export function Armor_Draw() {
  const t = new Tones(24, 24);
  t.polygon(
    [2, 3, 8, 1, 16, 1, 22, 3, 21, 12, 17, 20, 12, 23, 7, 20, 3, 12],
    T_MID,
  );
  t.polygon([3, 4, 8, 2, 12, 2, 12, 22, 7, 19, 4, 12], T_LIGHT);
  t.polygon([12, 2, 16, 2, 21, 4, 20, 12, 16, 19, 12, 22], T_DARK);
  t.rect(11, 3, 2, 19, T_ACCENT); // the ridge
  t.rect(6, 8, 12, 2, T_ACCENT); // the bar
  t.rect(7, 8, 2, 1, T_WHITE);
  return t.outline();
}
