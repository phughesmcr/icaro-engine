// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/**
 * DarkPlaces `effectinfo.txt`, read into scripted particle types as QSS reads
 * it. Not ported, so those keys do nothing: stains (FTE skips them here too),
 * liquidfriction, lightshadow, lightcubemapnum, lightcorona.
 */

import { comParse } from "../common/common.ts";
import { createParseState } from "../common/parse_state.ts";
import { conDPrintf } from "../common/con_print.ts";
import { LEGACY_NAMES, ParticleType } from "./part_type.ts";

/** s1, s2, t1 (bottom), t2 (top) of each of the atlas's 256 pictures */
export type ParticleFont = Float32Array;

/**
 * `particles/particlefont.txt`'s "index s1 t1 s2 t2" lines over the default 8
 * by 8 grid.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_ImportEffectInfo teximages
 */
export function pscriptParseParticleFont(text: string | null): ParticleFont {
  const font = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    font[i * 4] = (i & 7) / 8;
    font[i * 4 + 1] = (1 + (i & 7)) / 8;
    font[i * 4 + 2] = (1 + (i >> 3)) / 8;
    font[i * 4 + 3] = (i >> 3) / 8;
  }
  for (const line of text?.split("\n") ?? []) {
    // what follows the five numbers, such as a comment, is not read
    const v = line.trim().split(/\s+/).slice(0, 5).map(Number);
    if (v.length < 5 || v.some(Number.isNaN)) continue;
    const [i, s1, t1, s2, t2] = v;
    if (i < 0 || i > 255) continue;
    font.set([s1, s2, t2, t1], i * 4);
  }
  return font;
}

function setPicture(
  t: ParticleType,
  font: ParticleFont,
  index: number,
): void {
  const i = (index & 255) * 4;
  t.s1 = font[i];
  t.s2 = font[i + 1];
  t.t1 = font[i + 2];
  t.t2 = font[i + 3];
}

/** What effectinfo's block says before the finishing rules rescale it */
interface Block {
  type: ParticleType;
  /** "stretchfactor", which means something else for each shape */
  stretch: number;
  /** "time", else worked out from the fade */
  die: number | null;
  /** the fade per second, negative */
  alphaChange: number;
}

function newBlock(
  config: string,
  name: string,
  font: ParticleFont,
): Block {
  const type = new ParticleType(config, name);
  type.texture = "particles/particlefont";
  type.blend = "premul";
  type.premul = 1;
  type.rgb.fill(1);
  type.scale = 1;
  type.alpha = 0;
  type.alphaRand = 1;
  type.clipBounce = 0.8;
  setPicture(type, font, 63);
  return { type, stretch: 1, die: null, alphaChange: -1 };
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c FinishEffectinfoParticleType */
function finishBlock(b: Block): void {
  const t = b.type;
  t.alphaChange = b.alphaChange;
  t.alphaDelta = true;
  // sizes below are as drawn: no growing with distance
  t.scaleFactor = 1;
  if (t.decal) {
    t.die = b.die ?? 20;
    t.alphaChange = t.die > 0 ? -t.alpha / t.die : 0;
  } else {
    t.die = b.die ??
      (t.alphaChange !== 0 ? (t.alpha + t.alphaRand) / -t.alphaChange : 15);
  }
  // a block that draws nothing may still light
  if (t.lightDecay !== 0 && t.lightTime === 0) {
    t.lightTime = t.lightRadius / t.lightDecay;
  }
  let size = 1;
  if (t.flat) {
    // DarkPlaces's size is a radius
    size = b.stretch / Math.SQRT2;
    t.scaleDelta *= size;
  } else if (t.shape === "normal" && !t.beam && !t.decal) {
    size = 2 * b.stretch;
    t.scaleDelta *= 4 * b.stretch;
  } else {
    // 0 is the old default, below it next to nothing
    const stretch = b.stretch * 0.04;
    t.stretch = stretch < 0 ? 0.000001 : stretch || 0.05;
    t.minStretch = 0.5;
  }
  // and QSS's scalefactor of 2, taken into the size
  t.scale *= size * 2;
  t.scaleRand *= size * 2;
}

function setVec(out: Float32Array, a: number, b: number, c: number): void {
  out[0] = a;
  out[1] = b;
  out[2] = c;
}

/** `type`: the shape and blend DarkPlaces gives each particle type */
function setKind(t: ParticleType, kind: string): void {
  // C: an unknown type changes nothing, so stays alpha blended
  if (!KINDS.has(kind)) {
    conDPrintf("effectinfo type %s not supported\n", kind);
    return;
  }
  t.shape = "normal";
  t.flat = false;
  t.decal = false;
  t.beam = false;
  t.blend = "premul";
  t.premul = 2;
  switch (kind) {
    case "static":
    case "smoke":
    case "bubble":
      break;
    case "alphastatic":
      t.premul = 1;
      break;
    case "spark":
      t.shape = "texturedspark";
      break;
    case "snow":
      t.flurry = 32;
      break;
    case "blood":
      t.splat = true;
      t.blend = "invmodc";
      t.gravity = 800;
      break;
    case "udecal":
      t.flat = true;
      t.blend = "invmodc";
      break;
    case "decal":
    case "cdecal":
      t.decal = true;
      t.blend = "invmodc";
      break;
    case "beam":
      t.beam = true;
      break;
  }
}

const KINDS = new Set([
  "static",
  "smoke",
  "bubble",
  "alphastatic",
  "spark",
  "snow",
  "blood",
  "udecal",
  "decal",
  "cdecal",
  "beam",
]);

/** The values each key takes: with any other number of them C ignores it */
const VALUES = new Map([
  ["countabsolute", 1],
  ["count", 1],
  ["type", 1],
  ["tex", 2],
  ["size", 2],
  ["sizeincrease", 1],
  ["color", 2],
  ["alpha", 3],
  ["velocityoffset", 3],
  ["velocityjitter", 3],
  ["originoffset", 3],
  ["originjitter", 3],
  ["gravity", 1],
  ["bounce", 1],
  ["airfriction", 1],
  ["underwater", 0],
  ["notunderwater", 0],
  ["velocitymultiplier", 1],
  ["trailspacing", 1],
  ["time", 2],
  ["stretchfactor", 1],
  ["blend", 1],
  ["orientation", 1],
  ["lightradius", 1],
  ["lightradiusfade", 1],
  ["lightcolor", 3],
  ["lighttime", 1],
  ["rotate", 4],
]);

function parseKey(
  b: Block,
  key: string,
  args: string[],
  font: ParticleFont,
): void {
  const t = b.type;
  const n = args.length;
  const a = Number(args[0] ?? 0) || 0;
  const c = Number(args[1] ?? 0) || 0;
  const d = Number(args[2] ?? 0) || 0;
  if (VALUES.get(key) !== n) return;
  switch (key) {
    case "countabsolute":
      t.countExtra = a;
      break;
    case "count":
      t.count = a;
      break;
    case "trailspacing":
      t.countSpacing = a;
      t.count = a !== 0 ? 1 / a : 0;
      break;
    case "type":
      setKind(t, args[0] ?? "");
      break;
    case "tex":
      if (n === 2) {
        const first = a | 0;
        setPicture(t, font, first);
        t.texStride = font[((first + 1) & 255) * 4] - font[(first & 255) * 4];
        t.texCount = Math.max(1, (c | 0) - first);
      }
      break;
    case "size":
      t.scale = a;
      t.scaleRand = c - a;
      break;
    case "sizeincrease":
      t.scaleDelta = a;
      break;
    case "color": {
      const from = Number(args[0] ?? 0) >>> 0;
      const to = Number(args[1] ?? 0) >>> 0;
      for (let i = 0; i < 3; i++) {
        const shift = 16 - i * 8;
        const lo = (from >>> shift) & 255;
        t.rgb[i] = lo / 255;
        t.rgbRand[i] = (((to >>> shift) & 255) - lo) / 255;
      }
      t.rgbRandSync.fill(1);
      break;
    }
    case "alpha":
      t.alpha = Math.min(a, c) / 256;
      t.alphaRand = Math.abs(c - a) / 256;
      b.alphaChange = -d / 256;
      break;
    case "velocityoffset":
      setVec(t.velBias, a, c, d);
      break;
    case "velocityjitter":
      setVec(t.velWRand, a, c, d);
      break;
    case "originoffset":
      setVec(t.orgBias, a, c, d);
      break;
    case "originjitter":
      setVec(t.orgWRand, a, c, d);
      break;
    case "gravity":
      t.gravity = 800 * a;
      break;
    case "bounce":
      t.clipBounce = a;
      // only a negative bounce clips: the particle dies where it hits
      t.clipType = a < 0 ? t.key : null;
      break;
    case "airfriction":
      t.friction.fill(a);
      break;
    case "underwater":
      t.underwaterOnly = true;
      break;
    case "notunderwater":
      t.notUnderwater = true;
      break;
    case "velocitymultiplier":
      t.velAdd = a;
      break;
    case "time":
      b.die = Math.min(a, c);
      t.randDie = Math.abs(c - a);
      break;
    case "stretchfactor":
      b.stretch = a;
      break;
    case "blend":
      if (args[0] === "invmod") [t.blend, t.premul] = ["invmodc", 2];
      else if (args[0] === "alpha") [t.blend, t.premul] = ["premul", 1];
      else if (args[0] === "add") [t.blend, t.premul] = ["premul", 2];
      break;
    case "orientation":
      // C has one shape, and a cdecal stays one if "oriented"
      if (args[0] === "oriented") {
        if (!t.decal) {
          t.flat = true;
          t.shape = "normal";
          t.beam = false;
        }
      } else if (
        args[0] === "billboard" || args[0] === "spark" || args[0] === "beam"
      ) {
        t.shape = args[0] === "spark" ? "texturedspark" : "normal";
        t.beam = args[0] === "beam";
        t.flat = t.decal = false;
      } else {
        conDPrintf("effectinfo orientation %s not supported\n", args[0]);
      }
      break;
    case "lightradius":
      t.lightRadius = a;
      break;
    case "lightradiusfade":
      t.lightDecay = a;
      break;
    case "lightcolor":
      setVec(t.lightColor, a, c, d);
      break;
    case "lighttime":
      t.lightTime = a;
      break;
    case "rotate":
      if (n === 4) {
        const rad = Math.PI / 180;
        t.spinStart = a * rad + Math.PI / 4;
        t.spinStartRand = (c - a) * rad;
        t.spin = d * rad;
        t.spinRand = ((Number(args[3]) || 0) - d) * rad;
      }
      break;
  }
}

/**
 * The effects of an effectinfo file: the first type of each name, with the
 * later blocks of the same name chained to it.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_ImportEffectInfo
 */
export function pscriptImportEffectInfo(
  config: string,
  text: string,
  font: ParticleFont,
): ParticleType[] {
  const heads = new Map<string, ParticleType>();
  const tails = new Map<string, ParticleType>();
  const state = createParseState();
  let block: Block | null = null;

  // block comments; COM_Parse takes the line ones
  for (const line of text.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n")) {
    const tokens: string[] = [];
    let data: string | null = line;
    while ((data = comParse(data, state)) !== null) {
      tokens.push(state.comToken);
    }
    if (tokens.length === 0) continue;

    const key = tokens[0];
    if (key === "effect") {
      if (block !== null) finishBlock(block);
      const asked = (tokens[1] ?? "").toLowerCase();
      const name = LEGACY_NAMES.get(asked) ?? asked;
      block = newBlock(config.toLowerCase(), name, font);
      const tail = tails.get(name);
      if (tail === undefined) heads.set(name, block.type);
      else tail.next = block.type;
      tails.set(name, block.type);
    } else if (block !== null) {
      parseKey(block, key, tokens.slice(1), font);
    }
  }
  if (block !== null) finishBlock(block);
  return [...heads.values()];
}
