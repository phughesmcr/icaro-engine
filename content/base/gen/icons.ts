// The base's HUD icons (web-only tooling): the weapons, keys, powerups, ammo
// and armour pictures of the status bar. Each is drawn by code, from
// rectangles, circles and polygons, in *tones* (outline, dark, mid, light,
// white, accent) rather than palette indices; the caller picks a colour key
// that maps the tones to the palette, so one drawing gives the plain, selected
// and flashing weapon icons, or the three armour colours. Outlines are added
// automatically around what is drawn. Integer and IEEE + - * / only (see
// raster.ts), so the pak's SHA-256 holds on every platform.

import {
  Image,
  inCircle,
  inPolygon,
  Qpic_Make,
  TRANSPARENT,
} from "./raster.ts";

/** Tones: 0 is transparent */
export const T_NONE = 0;
export const T_OUTLINE = 1;
export const T_DARK = 2;
export const T_MID = 3;
export const T_LIGHT = 4;
export const T_WHITE = 5;
export const T_ACCENT = 6;

/** A width x height drawing of tones, all transparent */
const Tones = (width: number, height: number) =>
  new Image(width, height, T_NONE);

function circle(
  t: Image,
  cx: number,
  cy: number,
  r: number,
  tone: number,
): void {
  t.shape((x, y) => inCircle(x, y, cx, cy, r), () => tone);
}

function polygon(t: Image, pts: readonly number[], tone: number): void {
  t.shape((x, y) => inPolygon(x, y, pts), () => tone);
}

/** A horizontal cylinder: light on top, mid, dark under */
function cyl(t: Image, x: number, y: number, w: number, h: number): void {
  for (let j = 0; j < h; j++) {
    let tone = T_MID;
    if (h === 1) tone = T_MID;
    else if (j === 0) tone = T_LIGHT;
    else if (j === h - 1) tone = T_DARK;
    t.fill(x, y + j, w, 1, tone);
  }
}

/** A vertical cylinder: light on the left, mid, dark on the right */
function vcyl(t: Image, x: number, y: number, w: number, h: number): void {
  for (let i = 0; i < w; i++) {
    let tone = T_MID;
    if (w === 1) tone = T_MID;
    else if (i === 0) tone = T_LIGHT;
    else if (i === w - 1) tone = T_DARK;
    t.fill(x + i, y, 1, h, tone);
  }
}

/** Outlines the drawing: every empty pixel next to a drawn one */
function outline(t: Image): Image {
  const drawn = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < t.width && y < t.height && t.get(x, y) !== T_NONE;
  const marks = [];
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      if (drawn(x, y)) continue;
      if (
        drawn(x - 1, y) || drawn(x + 1, y) || drawn(x, y - 1) ||
        drawn(x, y + 1)
      ) marks.push(x, y);
    }
  }
  for (let i = 0; i < marks.length; i += 2) {
    t.set(marks[i], marks[i + 1], T_OUTLINE);
  }
  return t;
}

/** The palette index of each tone, from T_OUTLINE to T_ACCENT */
export type ToneKey = readonly [
  outline: number,
  dark: number,
  mid: number,
  light: number,
  white: number,
  accent: number,
];

/** Colour keys, for Quake's palette */
export const KEYS = {
  grey: [1, 4, 8, 12, 15, 95],
  gold: [205, 199, 195, 193, 192, 111],
  silver: [2, 6, 10, 13, 15, 134],
  red: [225, 229, 231, 233, 238, 109],
  green: [189, 183, 179, 177, 176, 109],
  blue: [221, 214, 211, 209, 245, 109],
  steel: [221, 36, 41, 45, 245, 94],
} as const satisfies Record<string, ToneKey>;

/** A drawing as a qpic through a key (tone 0 stays transparent) */
export function Icon_Pic(tones: Image, key: ToneKey): Uint8Array {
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
] as const;

type WeaponName = typeof WEAPON_NAMES[number];

export function Weapon_Draw(name: WeaponName): Image {
  const wide = name === "lightng";
  const t = Tones(wide ? 48 : 24, 16);
  switch (name) {
    case "shotgun":
      t.fill(1, 8, 7, 4, T_ACCENT); // stock
      t.fill(1, 8, 7, 1, T_LIGHT);
      cyl(t, 7, 6, 6, 4); // receiver
      cyl(t, 12, 5, 10, 3); // barrel
      cyl(t, 12, 8, 8, 2); // magazine tube
      t.fill(14, 10, 5, 2, T_ACCENT); // pump
      t.fill(9, 10, 1, 3, T_DARK); // trigger
      t.fill(21, 5, 1, 1, T_WHITE);
      break;
    case "sshotgun":
      t.fill(0, 8, 7, 4, T_ACCENT);
      t.fill(0, 8, 7, 1, T_LIGHT);
      cyl(t, 6, 5, 5, 5);
      cyl(t, 10, 4, 12, 3); // upper barrel
      cyl(t, 10, 7, 12, 3); // lower barrel
      t.fill(13, 10, 6, 2, T_ACCENT);
      t.fill(8, 10, 1, 3, T_DARK);
      t.fill(21, 4, 1, 1, T_WHITE);
      break;
    case "nailgun":
      cyl(t, 4, 6, 13, 5); // body
      cyl(t, 17, 7, 5, 2); // barrel
      t.fill(7, 3, 6, 3, T_MID); // magazine
      t.fill(8, 4, 1, 1, T_WHITE);
      t.fill(10, 4, 1, 1, T_WHITE);
      t.fill(8, 11, 3, 4, T_ACCENT); // grip
      t.fill(21, 7, 1, 1, T_WHITE);
      break;
    case "snailgun":
      cyl(t, 2, 5, 15, 6);
      cyl(t, 17, 5, 5, 2);
      cyl(t, 17, 8, 5, 2);
      cyl(t, 5, 2, 9, 3); // drum
      t.fill(7, 3, 1, 1, T_WHITE);
      t.fill(10, 3, 1, 1, T_WHITE);
      t.fill(6, 11, 3, 4, T_ACCENT);
      t.fill(12, 11, 3, 3, T_DARK);
      t.fill(21, 5, 1, 1, T_WHITE);
      break;
    case "rlaunch":
      t.fill(1, 8, 5, 3, T_ACCENT);
      circle(t, 10, 8, 4.4, T_MID); // drum
      circle(t, 9, 7, 2.4, T_LIGHT);
      t.fill(10, 7, 1, 1, T_ACCENT);
      t.fill(8, 9, 1, 1, T_ACCENT);
      cyl(t, 14, 6, 8, 3);
      t.fill(9, 12, 3, 3, T_ACCENT);
      t.fill(21, 6, 1, 1, T_WHITE);
      break;
    case "srlaunch":
      cyl(t, 3, 4, 18, 5); // tube
      t.fill(20, 3, 2, 7, T_DARK); // flared muzzle
      t.fill(20, 3, 2, 1, T_LIGHT);
      t.fill(1, 5, 2, 3, T_DARK);
      t.fill(8, 2, 3, 2, T_DARK); // sight
      t.fill(9, 9, 3, 5, T_ACCENT);
      t.fill(14, 9, 2, 3, T_DARK);
      t.fill(5, 5, 1, 1, T_WHITE);
      t.fill(17, 5, 2, 3, T_ACCENT); // the rocket's fins at the muzzle
      break;
    case "lightng":
      t.fill(0, 7, 5, 3, T_ACCENT);
      cyl(t, 4, 6, 16, 5);
      t.fill(8, 11, 3, 4, T_ACCENT);
      cyl(t, 19, 7, 24, 3); // barrel
      for (let x = 22; x <= 38; x += 4) {
        t.fill(x, 5, 2, 7, T_ACCENT); // coils
        t.fill(x, 5, 2, 1, T_LIGHT);
      }
      t.fill(42, 4, 2, 2, T_WHITE); // the prongs
      t.fill(42, 11, 2, 2, T_WHITE);
      t.fill(44, 3, 2, 2, T_LIGHT);
      t.fill(44, 12, 2, 2, T_LIGHT);
      t.fill(45, 7, 2, 2, T_WHITE); // the arc
      break;
    default: {
      const missing: never = name;
      throw new Error("no drawing for the weapon " + missing);
    }
  }
  return outline(t);
}

/** A silver or gold key, 16x16: a ring, a shaft and two teeth */
export function Key_Draw(): Image {
  const t = Tones(16, 16);
  circle(t, 8, 4.5, 3.6, T_MID);
  circle(t, 8, 4.5, 1.6, T_NONE);
  t.fill(5, 2, 2, 1, T_LIGHT);
  t.fill(7, 8, 2, 7, T_MID);
  t.fill(7, 8, 1, 7, T_LIGHT);
  t.fill(9, 11, 3, 2, T_MID);
  t.fill(9, 14, 2, 1, T_MID);
  return outline(t);
}

/** The invisibility pick-up, 16x16: an eye */
export function Invis_Draw(): Image {
  const t = Tones(16, 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (x + 0.5 - 8) / 7;
      const dy = (y + 0.5 - 8) / 4.2;
      if (dx * dx + dy * dy <= 1) t.set(x, y, T_LIGHT);
    }
  }
  circle(t, 8, 8, 3.2, T_MID);
  circle(t, 8, 8, 1.6, T_DARK);
  t.set(7, 7, T_WHITE);
  return outline(t);
}

/** The invulnerability pick-up, 16x16: a shield with a star */
export function Invuln_Draw(): Image {
  const t = Tones(16, 16);
  polygon(t, [2, 1, 14, 1, 14, 8, 8, 15, 2, 8], T_MID);
  polygon(t, [3, 2, 8, 2, 8, 13, 3, 8], T_LIGHT);
  polygon(t, [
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
  return outline(t);
}

/** The biosuit pick-up, 16x16: a helmet and shoulders */
export function Suit_Draw(): Image {
  const t = Tones(16, 16);
  t.fill(2, 11, 12, 4, T_DARK);
  t.fill(2, 11, 12, 1, T_MID);
  circle(t, 8, 6.5, 5.2, T_MID);
  circle(t, 7, 5.5, 2.5, T_LIGHT);
  t.fill(4, 5, 8, 4, T_ACCENT); // the visor
  t.fill(5, 5, 2, 1, T_WHITE);
  return outline(t);
}

/** The quad damage pick-up, 16x16: four squares in a frame */
export function Quad_Draw(): Image {
  const t = Tones(16, 16);
  t.fill(1, 1, 14, 14, T_DARK);
  t.fill(2, 2, 5, 5, T_ACCENT);
  t.fill(9, 2, 5, 5, T_ACCENT);
  t.fill(2, 9, 5, 5, T_ACCENT);
  t.fill(9, 9, 5, 5, T_ACCENT);
  t.fill(2, 2, 5, 1, T_WHITE);
  t.fill(9, 2, 5, 1, T_WHITE);
  t.fill(2, 9, 5, 1, T_WHITE);
  t.fill(9, 9, 5, 1, T_WHITE);
  return outline(t);
}

/** Two shotgun shells standing up, 24x24 */
export function Shells_Draw(): Image {
  const t = Tones(24, 24);
  for (const x of [4, 13]) {
    vcyl(t, x, 5, 7, 11); // the plastic
    t.fill(x, 16, 7, 4, T_ACCENT); // the brass
    t.fill(x, 16, 7, 1, T_WHITE);
    t.fill(x + 1, 3, 5, 2, T_DARK); // the crimp
  }
  return outline(t);
}

/** A bundle of nails, 24x24 */
export function Nails_Draw(): Image {
  const t = Tones(24, 24);
  for (let i = 0; i < 4; i++) {
    const x = 3 + i * 5;
    t.fill(x, 4, 4, 2, T_LIGHT); // the heads
    t.fill(x + 1, 6, 2, 14, T_MID); // the shafts
    t.fill(x + 1, 6, 1, 14, T_LIGHT);
    t.fill(x + 1, 20, 1, 1, T_DARK); // the points
  }
  t.fill(2, 12, 20, 3, T_ACCENT); // the band
  t.fill(2, 12, 20, 1, T_WHITE);
  return outline(t);
}

/** A rocket pointing up, 24x24 */
export function Rocket_Draw(): Image {
  const t = Tones(24, 24);
  polygon(t, [12, 1, 16, 8, 8, 8], T_ACCENT); // the head
  vcyl(t, 8, 8, 8, 10);
  polygon(t, [8, 14, 3, 22, 8, 20], T_DARK); // fins
  polygon(t, [16, 14, 21, 22, 16, 20], T_DARK);
  t.fill(8, 18, 8, 3, T_DARK);
  t.fill(10, 21, 4, 2, T_ACCENT); // the flame
  t.fill(9, 11, 6, 2, T_ACCENT); // the band
  return outline(t);
}

/** A power cell, 24x24: a battery with a terminal and a bolt */
export function Cells_Draw(): Image {
  const t = Tones(24, 24);
  t.fill(9, 2, 6, 3, T_LIGHT); // the terminal
  vcyl(t, 5, 5, 14, 17);
  t.fill(5, 5, 14, 2, T_DARK);
  polygon(
    t,
    [13, 8, 8, 15, 11.5, 15, 10.5, 21, 16, 13, 12.5, 13, 14, 8],
    T_ACCENT,
  );
  return outline(t);
}

/**
 * The armour, 24x24: a breastplate (the key makes it green, yellow or red).
 */
export function Armor_Draw(): Image {
  const t = Tones(24, 24);
  polygon(
    t,
    [2, 3, 8, 1, 16, 1, 22, 3, 21, 12, 17, 20, 12, 23, 7, 20, 3, 12],
    T_MID,
  );
  polygon(t, [3, 4, 8, 2, 12, 2, 12, 22, 7, 19, 4, 12], T_LIGHT);
  polygon(t, [12, 2, 16, 2, 21, 4, 20, 12, 16, 19, 12, 22], T_DARK);
  t.fill(11, 3, 2, 19, T_ACCENT); // the ridge
  t.fill(6, 8, 12, 2, T_ACCENT); // the bar
  t.fill(7, 8, 2, 1, T_WHITE);
  return outline(t);
}
