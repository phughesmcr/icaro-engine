// Origin: Quakespasm-Spiked Quake/r_part_fte.c; FTEQW engine/client/p_script.c
/**
 * Scripted particles: FTE's `r_part` types and DarkPlaces's effectinfo ones,
 * loaded from the configs named by `r_particledesc`, and the DarkPlaces rain
 * and snow that spawn them. No renderer code: the renderer draws the pool
 * (src/render/particles/script_draw.ts).
 *
 * A part of QSS's r_part_fte.c: the keys that falling and splashing particles
 * use, ramps, beams, clipped decals (decal.ts), and the
 * `r_effect`/`r_trail` lines that give models effects, and the rain surfaces
 * emit (surface.ts), the trails and bursts particles emit, sounds, and
 * `assoc` and `+name` chains, and the `inwater` switch.
 * Unknown keys are ignored.
 */

import { hostTiming } from "../sim/frame_clock.ts";
import { sPrecacheSound, sStartSound } from "../audio/output.ts";
import {
  comEnsureFile,
  comFileExists,
  comLoadFileAsString,
} from "../fs/game_files.ts";
import { comParse, createParseState } from "../util/tokenize.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../console/cmd.ts";
import {
  addColourVariation,
  applyRamp,
  FTECONTENTS_EMPTY,
  FTECONTENTS_FLUID,
  FTECONTENTS_LAVA,
  FTECONTENTS_PLAYERCLIP,
  FTECONTENTS_SKY,
  FTECONTENTS_SLIME,
  FTECONTENTS_SOLID,
  FTECONTENTS_WATER,
  LEGACY_NAMES,
  type ParticleSound,
  ParticleType,
  pscriptClearRunList,
  pscriptEnterRunList,
} from "./particle_type.ts";
import { rAvertexNormals } from "../sim/model/normals.ts";
import {
  pscriptImportEffectInfo,
  pscriptParseParticleFont,
} from "./effect_info.ts";
import { clAllocDlight } from "../client/slots.ts";
import { cl, clVisedicts } from "../client/session.ts";
import { clState } from "../client/client_state.ts";
import {
  crossProduct,
  rotatePointAroundVector,
  vec3Origin,
  vectorNormalize,
} from "../sim/mathlib.ts";
import {
  decals,
  pscriptClearDecals,
  pscriptClipDecal,
  pscriptUpdateDecals,
  r_part_maxdecals,
} from "./decal.ts";
import {
  addStain,
  lessenStains,
  r_bloodstains,
  r_stains,
  stainRegisterCvars,
} from "./stain.ts";
import type { Entity } from "../sim/entity_types.ts";
import { d8to24table } from "../platform/vid_state.ts";
import { modPointContents } from "../sim/model/load.ts";
import { mod_brush, type Model } from "../sim/model/types.ts";
import { hullLogHooks, hullRecursiveCheck } from "../sim/hull.ts";
import { Trace } from "../sim/trace.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_LAVA,
  CONTENTS_SKY,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
} from "../sim/model/bspfile.ts";

/**
 * One ramp step. `index` is a palette colour; above 255 it is half transparent
 * (Hexen II's).
 */
function addRampColour(
  t: ParticleType,
  index: number,
  alpha: number,
  scale: number,
): void {
  const rgb = d8to24table[index & 255];
  t.ramp.push(
    (rgb & 255) / 255,
    ((rgb >>> 8) & 255) / 255,
    ((rgb >>> 16) & 255) / 255,
    index > 255 ? alpha / 2 : alpha,
    scale,
  );
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c r_particledesc */
export const r_particledesc = new Cvar("r_particledesc", "classic");
/**
 * 0 ignores `inwater`, `underwater` and `notunderwater` at the spawn
 * @see Quakespasm-Spiked Quake/r_part_fte.c r_part_contentswitch
 */
export const r_part_contentswitch = new Cvar("r_part_contentswitch", "1");

/** 0 or less draws no line sparks. @see Quakespasm-Spiked Quake/r_part_fte.c r_part_sparks */
export const r_part_sparks = new Cvar("r_part_sparks", "1");
/** 0 draws sparkfans as lines. @see Quakespasm-Spiked Quake/r_part_fte.c r_part_sparks_trifan */
export const r_part_sparks_trifan = new Cvar("r_part_sparks_trifan", "1");
/** 0 draws textured sparks as lines. @see Quakespasm-Spiked Quake/r_part_fte.c r_part_sparks_textured */
export const r_part_sparks_textured = new Cvar("r_part_sparks_textured", "1");
/** 0 draws no beams. @see Quakespasm-Spiked Quake/r_part_fte.c r_part_beams */
export const r_part_beams = new Cvar("r_part_beams", "1");

/**
 * Live scripted particles at most (their own pool, apart from id's), from 1 to
 * 262144. A change drops the live ones.
 * @see Quakespasm-Spiked Quake/r_part_fte.c r_part_maxparticles
 */
export const r_part_maxparticles = new Cvar("r_part_maxparticles", "65536");
const MAX_POOL = 1 << 18;

/** Scales each effect's count. @see Quakespasm-Spiked Quake/r_part_fte.c r_part_density */
export const r_part_density = new Cvar("r_part_density", "1");

/** 0 lets particles pass through walls. @see Quakespasm-Spiked Quake/r_part_fte.c r_bouncysparks */
export const r_bouncysparks = new Cvar("r_bouncysparks", "1");

/** Clip traces a frame at most. @see Quakespasm-Spiked Quake/r_part_fte.c r_particle_tracelimit */
export const r_particle_tracelimit = new Cvar(
  "r_particle_tracelimit",
  "0x7fffffff",
);

/** 0 holds lights at their mean radius. @see Quakespasm-Spiked Quake/r_part_fte.c r_lightflicker */
const r_lightflicker = new Cvar("r_lightflicker", "1");

function density(): number {
  return Math.max(r_part_density.value, 0);
}

/** Loaded types by "config.name" in lower case, in load order */
const types = new Map<string, ParticleType>();

/**
 * The effects `r_effect` and `r_trail` give every entity with a model.
 * @see Quakespasm-Spiked Quake/r_part_fte.c associatedeffect_t
 */
interface ModelEffects {
  /** drawn in place of the model's id trail and rocket light */
  trail: string | null;
  /** emitted every frame */
  emit: string | null;
  /** the model itself isn't drawn */
  replace: boolean;
  /** emitted the way the entity faces, else downwards */
  forwards: boolean;
}

/** By model name. As in QSS they outlast the configs that gave them. */
const modelEffects = new Map<string, ModelEffects>();

/** Models that take none, as a large effect would show them through walls */
const NO_MODEL_EFFECTS = ["player", "eyes", "flag", "tf_stan", ".bsp", "turr"];

export function pscriptModelEffects(
  model: string,
): ModelEffects | undefined {
  return modelEffects.size === 0 ? undefined : modelEffects.get(model);
}

/**
 * `r_trail model effect` or `r_effect model effect [replace] [forwards]`
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_AssociateEffect_f
 */
function associateEffect(command: string, args: string[]): void {
  const model = args[0] ?? "";
  const effect = (args[1] ?? "").toLowerCase();
  if (NO_MODEL_EFFECTS.some((part) => model.includes(part))) {
    conPrintf(
      'Sorry: Not allowed to attach effects to model "' + model + '"\n',
    );
    return;
  }
  let effects = modelEffects.get(model);
  if (effects === undefined) {
    effects = { trail: null, emit: null, replace: false, forwards: false };
    modelEffects.set(model, effects);
  }
  if (command === "r_trail") {
    effects.trail = effect;
  } else {
    effects.emit = effect;
    effects.replace = effects.forwards = false;
    for (const flag of args.slice(2)) {
      if (flag === "replace" || flag === "1") effects.replace = true;
      else if (flag === "forwards" || flag === "forward") {
        effects.forwards = true;
      } else if (flag !== "0") {
        conDPrintf(command + " " + model + ": unknown flag " + flag + "\n");
      }
    }
  }
  pscriptPrecacheEffect(effect);
}

/** What each name without a config resolved to, looked up once */
const named = new Map<string, ParticleType | null>();

/** The weather type for each effect and colour, looked up once */
const weatherTypes = new Map<
  number,
  { type: ParticleType | null; palette: boolean }
>();

/** "config.name", where a dotted name carries its own config */
function typeKey(config: string, name: string): string {
  let n = name.toLowerCase();
  let space = config.toLowerCase();
  const dot = n.indexOf(".");
  if (dot >= 0) {
    space = n.slice(0, dot);
    n = n.slice(dot + 1);
  }
  return space + "." + (LEGACY_NAMES.get(n) ?? n);
}

/** `r_partredirect`'s: a name looked up, and the one to take for it */
const redirects = new Map<string, string>();

/**
 * `r_partredirect [from [to]]`, typed or in a config: lists them all, says
 * where `from` goes, or sets that (`""`, or `from` itself, drops it)
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_PartRedirect_f
 */
function partRedirect(args: string[]): void {
  const from = (args[0] ?? "").toLowerCase();
  if (from === "") {
    for (const [a, b] of redirects) conPrintf(a + " -> " + b + "\n");
    return;
  }
  const old = redirects.get(from);
  if (args.length === 1 && old !== undefined) {
    conPrintf("particle " + from + " is currently remapped to " + old + "\n");
    return;
  }
  const to = (args[1] ?? "").toLowerCase();
  if (to !== "" && to !== from) redirects.set(from, to);
  else redirects.delete(from);
  forgetLookups();
}

function partRedirectF(): void {
  const args: string[] = [];
  for (let i = 1; i < cmdArgc(); i++) args.push(cmdArgv(i));
  partRedirect(args);
}

/**
 * What is live, by type
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_PartInfo_f
 */
function partInfoF(): void {
  const live = new Map<ParticleType, { particles: number; decals: number }>();
  const entry = (t: ParticleType) => {
    let e = live.get(t);
    if (e === undefined) live.set(t, e = { particles: 0, decals: 0 });
    return e;
  };
  for (let i = 0; i < particles.count; i++) {
    entry(particles.type[i]!).particles++;
  }
  for (let i = 0; i < decals.count; i++) entry(decals.type[i]!).decals++;
  let traces = 0;
  conPrintf("Running effects:\n");
  for (const [t, e] of live) {
    if (t.clipType !== null || t.stainOnImpact !== 0) traces += e.particles;
    conPrintf(
      "Type " + t.key + "\n\t" + e.particles + " particles" +
        (t.clipType === null && t.stainOnImpact === 0 ? "" : "(+traceline)") +
        ", " + e.decals +
        " decals\n",
    );
  }
  conPrintf("End of list\n");
  conPrintf(
    particles.count + " particles, " + (room() - particles.count) +
      " free, " + traces + " traces.\n",
  );
  conPrintf(
    decals.count + " decals, " + (decals.capacity - decals.count) +
      " free.\n",
  );
}

/**
 * Each type's beam segments. A segment here is a particle linked to the next,
 * so the free ones are the pool's free particles, and none is ever without a
 * particle or dead, as C's can be.
 * @see Quakespasm-Spiked Quake/r_part_fte.c P_BeamInfo_f
 */
function beamInfoF(): void {
  const live = new Map<ParticleType, { last: number; total: number }>();
  for (let i = 0; i < particles.count; i++) {
    const t = particles.type[i]!;
    if (!t.beam) continue;
    let e = live.get(t);
    if (e === undefined) live.set(t, e = { last: 0, total: 0 });
    e.total++;
    if (particles.beamNext[i] < 0) e.last++;
  }
  conPrintf((room() - particles.count) + " free beams\n");
  for (const [t, e] of live) {
    conPrintf(
      "Type " + t.key + " = 0 NULL p, 0 DEAD, " + e.last + " LASTSEG, " +
        e.total + " total\n",
    );
  }
}

export function pscriptInit(): void {
  cvarRegisterVariable(r_part_density);
  cvarRegisterVariable(r_bouncysparks);
  stainRegisterCvars();
  cvarRegisterVariable(r_particle_tracelimit);
  cvarRegisterVariable(r_part_maxdecals);
  cvarRegisterVariable(r_part_sparks);
  cvarRegisterVariable(r_part_sparks_trifan);
  cvarRegisterVariable(r_part_sparks_textured);
  cvarRegisterVariable(r_lightflicker);
  cmdAddCommand("r_partinfo", partInfoF);
  cmdAddCommand("r_beaminfo", beamInfoF);
  cmdAddCommand("r_partredirect", partRedirectF);
}

/** How many chain links `types` holds no key for: effectinfo's later blocks */
let unkeyedLinks = 0;

/**
 * No chain without a loop is longer, so a walk that stops here ends even on
 * one. Deliberate deviation: QSS follows a chain to its end
 */
function maxLinks(): number {
  return types.size + unkeyedLinks;
}

/**
 * What spawns along with `t`: the next of its `+` chain, or the type its
 * `assoc` names
 */
function nextType(t: ParticleType): ParticleType | null {
  return t.assoc === null ? t.next : types.get(t.assoc) ?? null;
}

/**
 * The key `assoc name` or `inwater name` gives `t`: null, with a warning, if
 * `name`'s own chain leads back to `t`
 * @see Quakespasm-Spiked Quake/r_part_fte.c CheckAssosiation
 */
function assocKey(t: ParticleType, name: string): string | null {
  const key = typeKey(t.config, name);
  let u = types.get(key) ?? null;
  while (u !== null && u !== t) u = nextType(u);
  if (u === null) return key;
  warnLoop(name);
  return null;
}

function warnLoop(name: string): void {
  conPrintf("Association of " + name + " would cause an infinite loop\n");
}

/**
 * assocKey's rule for a type made after parsing, under a key that `assoc`s and
 * `inwater`s checked before it existed may already name: drops whichever now
 * leads back to `t`. The `assoc` may be a later link's, of a shared `+` chain.
 * Deliberate deviation: QSS doesn't check what PScript_RetintEffect makes.
 */
function breakLoops(t: ParticleType): void {
  let u = t;
  let v = nextType(u);
  while (v !== null && v !== t) {
    u = v;
    v = nextType(u);
  }
  if (v === t) {
    warnLoop(t.name);
    u.assoc = null;
  }
  if (t.inWater === null) return;
  let w = types.get(t.inWater) ?? null;
  while (w !== null && w !== t) w = nextType(w);
  if (w === t) {
    warnLoop(t.name);
    t.inWater = null;
  }
}

/**
 * The type of this name: from the config before its dot, else the first loaded
 * of any
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_FindParticleType
 */
export function pscriptFindParticleType(name: string): ParticleType | null {
  const asked = name.toLowerCase();
  let found = named.get(asked);
  if (found === undefined) {
    found = resolveName(asked);
    named.set(asked, found);
  }
  return found;
}

function resolveName(asked: string): ParticleType | null {
  let n = asked;
  for (let hops = 0; redirects.has(n); hops++) {
    if (hops >= 5) return null;
    n = redirects.get(n)!;
  }
  const dot = n.indexOf(".");
  const config = dot < 0 ? "" : n.slice(0, dot);
  const rest = dot < 0 ? n : n.slice(dot + 1);
  const base = LEGACY_NAMES.get(rest) ?? rest;
  if (config !== "") {
    const t = types.get(config + "." + base);
    if (t !== undefined) return t;
  } else {
    for (const t of types.values()) {
      if (t.name === base) return t;
    }
  }
  if (base.startsWith("te_explosion2_")) return recolour(config, base);
  // the config before the dot may not be loaded yet
  if (config !== "") pscriptPrecacheEffect(n);
  return null;
}

/**
 * `te_explosion2_<start>_<length>`: `te_explosion2` in those palette colours,
 * made when first asked for
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RetintEffect
 */
function recolour(config: string, name: string): ParticleType | null {
  const codes = name.match(/^te_explosion2_(\d*)_?(\d*)/)!;
  const from = pscriptFindParticleType(
    config === "" ? "te_explosion2" : config + ".te_explosion2",
  );
  if (from === null) return null;
  const key = config + "." + name;
  // the rest of what it holds is not written after parsing, so is shared
  const t: ParticleType = Object.assign(new ParticleType(config, name), from, {
    config,
    name,
    key,
    colorIndex: Number(codes[1]),
    colorRand: Number(codes[2]),
    running: false,
  });
  types.set(key, t);
  breakLoops(t);
  return t;
}

let typesVersion = 0;

/** Changes whenever the types do, so what holds some can take them again */
export function pscriptTypesVersion(): number {
  return typesVersion;
}

function forgetLookups(): void {
  typesVersion++;
  named.clear();
  weatherTypes.clear();
}

function setVec3(out: Float32Array, args: string[]): void {
  for (let i = 0; i < 3; i++) out[i] = Number(args[i] ?? 0) || 0;
}

/** by `spawnMode`, from 1; 0 is the box */
const SPAWN_MODES = [
  "circle",
  "ball",
  "uniformcircle",
  "spiral",
  "tracer",
  "telebox",
  "lavasplash",
  "distball",
  "syncfield",
];
const BOX = 0,
  CIRCLE = 1,
  BALL = 2,
  UNICIRCLE = 3,
  SPIRAL = 4,
  TRACER = 5,
  TELEBOX = 6,
  LAVASPLASH = 7,
  DISTBALL = 8,
  FIELD = 9;

/**
 * `sound name [volume attenuation pitch delay weight]`, or `name=value` for
 * any of them; pitch and delay are read and unused, as in QSS
 * @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile
 */
function addSound(t: ParticleType, args: string[]): void {
  const sound = {
    name: args[0] ?? "",
    volume: 1,
    attenuation: 1,
    weight: 0,
  };
  // C: positional when the second argument is a whole number or missing
  if (/^\s*(?:[-+]?(?:0x[\da-f]+|\d+))?\s*$/i.test(args[1] ?? "")) {
    sound.volume = Number(args[1]) || 1;
    sound.attenuation = Number(args[2]) || 1;
    sound.weight = Number(args[5]) || 0;
  } else {
    for (const arg of args.slice(1)) {
      const at = arg.indexOf("=");
      const key = arg.slice(0, at).toLowerCase();
      const value = arg.slice(at + 1);
      if (key === "vol" || key === "volume") {
        sound.volume = Number(value) || 0;
      } else if (
        key === "attn" || key === "atten" || key === "attenuation"
      ) {
        sound.attenuation = value === "none" ?
          0 :
          value === "normal" ?
          1 :
          Number(value) || 0;
      } else if (key === "weight") {
        sound.weight = Number(value) || 0;
      } else if (key !== "pitch" && key !== "delay") {
        conPrintf("Bad named argument: " + arg + "\n");
      }
    }
  }
  sound.weight ||= 1;
  if (sound.name !== "") sPrecacheSound(sound.name);
  t.sounds.push(sound);
}

const FLUID_NAMES = new Map([
  ["water", FTECONTENTS_WATER],
  ["slime", FTECONTENTS_SLIME],
  ["lava", FTECONTENTS_LAVA],
  ["sky", FTECONTENTS_SKY],
  ["fluid", FTECONTENTS_FLUID],
  ["solid", FTECONTENTS_SOLID],
  ["playerclip", FTECONTENTS_PLAYERCLIP],
  ["none", FTECONTENTS_EMPTY],
]);

/**
 * `underwater` and `notunderwater`: where the type spawns, in any liquid or the
 * sky unless names follow. A type with both keeps `notunderwater`.
 * @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile
 */
function parseFluids(t: ParticleType, under: boolean, args: string[]): void {
  if (under) t.underwaterOnly = true;
  else t.notUnderwater = true;
  if (t.underwaterOnly && t.notUnderwater) {
    t.underwaterOnly = false;
    conPrintf(t.key + ": both over and under water\n");
  }
  if (args.length === 0) {
    t.fluidMask = FTECONTENTS_FLUID;
    return;
  }
  t.fluidMask = 0;
  for (const name of args) {
    const bits = FLUID_NAMES.get(name);
    if (bits === undefined) {
      conPrintf(t.key + ": unknown contents: " + name + "\n");
    } else t.fluidMask |= bits;
  }
}

const DEG = Math.PI / 180;
const CHANNEL: Record<string, number> = { r: 0, g: 1, b: 2 };

/** One value for all three channels, or one each, over `scale` */
function setChannels(
  out: Float32Array,
  args: string[],
  scale: number,
): void {
  for (let j = 0; j < 3; j++) {
    out[j] = (Number(args[args.length > 2 ? j : 0]) || 0) / scale;
  }
}

function parseKey(t: ParticleType, key: string, args: string[]): void {
  const n = args.length;
  const a = Number(args[0] ?? 0) || 0;
  const b = Number(args[1] ?? 0) || 0;
  switch (key) {
    case "type":
      t.shape = SHAPES.get(args[0] ?? "") ?? "normal";
      t.typeSet = true;
      t.beam = args[0] === "beam";
      t.decal = args[0] === "decal" || args[0] === "cdecal";
      t.flat = args[0] === "udecal";
      break;
    case "texture":
    case "linear_texture":
    case "nearest_texture":
    case "nearesttexture":
      t.texture = args[0] ?? "";
      t.nearest = key.startsWith("nearest");
      break;
    case "shader": // QSS skips the block, and takes the type's name
      t.texture = t.name;
      break;
    case "tcoords": {
      // s1 t1 s2 t2 tscale count stride
      const scale = Number(args[4]) > 0 ? Number(args[4]) : 1;
      t.s1 = a / scale;
      t.t1 = b / scale;
      t.s2 = (Number(args[2]) || 0) / scale;
      t.t2 = (Number(args[3]) || 0) / scale;
      t.texCount = parseInt(args[5] ?? "") || 0;
      // C: a stride given is not divided by the scale
      t.texStride = n > 6 ? Number(args[6]) || 0 : 1 / scale;
      if (t.texCount < 1 || t.texStride === 0) t.texCount = 1;
      break;
    }
    case "atlas": {
      // pictures a side, the first, the last
      const side = Math.max(1, Math.trunc(a));
      const first = Math.trunc(b);
      const last = Math.max(first, Math.trunc(Number(args[2]) || 0));
      t.s1 = (first % side) / side;
      t.s2 = (first % side + 1) / side;
      t.t1 = Math.trunc(first / side) / side;
      t.t2 = (Math.trunc(first / side) + 1) / side;
      t.texCount = last - first + 1;
      t.texStride = 1 / side;
      break;
    }
    case "blend":
      setBlend(t, args[0] ?? "");
      break;
    case "beamtexstep":
      t.spinStart = 1 / a;
      t.spinStartRand = 0;
      t.beamTexStep = true;
      break;
    case "beamtexspeed":
      t.spin = a;
      break;
    case "clippeddecal": // QSS compiles out its mask and match test
      t.decal = true;
      t.typeSet = true;
      break;
    case "isbeam": // deprecated by QSS for "type beam"
      t.beam = true;
      t.typeSet = true;
      break;
    case "rgb":
      setChannels(t.rgb, args, 255);
      break;
    case "red":
      t.rgb[0] = a / 255;
      break;
    case "green":
      t.rgb[1] = a / 255;
      break;
    case "blue":
      t.rgb[2] = a / 255;
      break;
    case "rgbf":
      setChannels(t.rgb, args, 1);
      break;
    // C: a change set before `die` lasts no time
    case "reddelta":
    case "greendelta":
    case "bluedelta":
      t.rgbChange[CHANNEL[key[0]]] = a / 255;
      t.rgbChangeTime ||= t.die;
      break;
    case "rgbdelta":
    case "rgbdeltaf":
      setChannels(t.rgbChange, args, key === "rgbdelta" ? 255 : 1);
      t.rgbChangeTime ||= t.die;
      break;
    case "rgbdeltatime":
      t.rgbChangeTime = a;
      break;
    case "redrand":
    case "greenrand":
    case "bluerand":
      t.rgbRand[CHANNEL[key[0]]] = a / 255;
      break;
    case "rgbrand":
    case "rgbrandf":
      setChannels(t.rgbRand, args, key === "rgbrand" ? 255 : 1);
      break;
    case "rgbrandsync":
      setChannels(t.rgbRandSync, args, 1);
      break;
    case "redrandsync":
    case "greenrandsync":
    case "bluerandsync":
      t.rgbRandSync[CHANNEL[key[0]]] = a;
      break;
    case "alpha":
      t.alpha = a;
      break;
    case "alpharand":
      t.alphaRand = a;
      break;
    case "alphachange": // deprecated by QSS: faded over `die`, see finishType
      t.alphaChange = a;
      break;
    case "colorrand": // obsolete in QSS
      t.colorRand = a | 0;
      break;
    case "alphadelta":
      t.alphaChange = a;
      t.alphaDelta = true;
      break;
    case "colorindex":
      t.colorIndex = a | 0;
      if (n > 1) t.colorRand = b | 0;
      break;
    case "scale":
      t.scale = a;
      if (n > 1) t.scaleRand = b - a;
      break;
    case "scalerand":
      t.scaleRand = a;
      break;
    case "rainfrequency":
      t.rainFrequency = a;
      break;
    case "scalefactor":
      t.scaleFactor = a;
      break;
    case "scaledelta":
      t.scaleDelta = a;
      break;
    case "rampmode":
      switch (args[0]) {
        case "none":
        case "nearest":
        case "lerp":
          t.rampMode = args[0];
          break;
        case "absolute": // FTE's old name
          t.rampMode = "nearest";
          break;
        default:
          t.rampMode = "delta";
      }
      break;
    case "rampindexlist":
      for (const arg of args) addRampColour(t, Number(arg) | 0, 1, t.scale);
      break;
    case "rampindex":
      addRampColour(
        t,
        a | 0,
        n > 1 ? b : 1,
        n > 2 ? Number(args[2]) || 0 : t.scale,
      );
      break;
    case "ramp": {
      // C: a step with no scale of its own takes scaledelta
      const green = n > 2 ? b : a;
      const blue = n > 2 ? Number(args[2]) || 0 : a;
      t.ramp.push(
        a / 255,
        green / 255,
        blue / 255,
        n > 3 ? Number(args[3]) || 0 : t.alpha,
        n > 4 ? Number(args[4]) || 0 : t.scaleDelta,
      );
      break;
    }
    case "stretchfactor":
      t.stretch = a;
      t.minStretch = n > 1 ? b : 0;
      break;
    case "die":
      t.die = a;
      t.randDie = 0;
      if (n > 1) {
        t.die = Math.max(a, b);
        t.randDie = t.die - Math.min(a, b);
      }
      break;
    case "step":
      t.countSpacing = a;
      t.count = a !== 0 ? 1 / a : 0;
      if (n > 1 && b !== 0) t.countRand = 1 / b;
      if (n > 2) t.countExtra = Number(args[2]) || 0;
      break;
    case "count":
      t.countSpacing = 0;
      t.count = a;
      if (n > 1) t.countRand = b;
      if (n > 2) t.countExtra = Number(args[2]) || 0;
      break;
    case "veladd":
      t.velAdd = a;
      t.randomVelAdd = n > 1 ? b - a : 0;
      break;
    case "orgadd":
      t.orgAdd = a;
      t.randomOrgAdd = n > 1 ? b - a : 0;
      break;
    case "spawnmode":
      t.spawnMode = SPAWN_MODES.indexOf(args[0] ?? "") + 1;
      if (t.spawnMode === FIELD) {
        t.spawnParam1 = 16;
        t.spawnParam2 = 0;
      }
      if (n > 1) t.spawnParam1 = b;
      if (n > 2) t.spawnParam2 = Number(args[2]) || 0;
      break;
    case "spawnchance":
      t.spawnChance = a;
      break;
    case "spawntime":
      t.spawnTime = a;
      break;
    case "perframe":
      t.perFrame = true;
      break;
    // degrees, each a least and a most
    case "rotationstart":
      t.spinStart = a * DEG;
      t.spinStartRand = n > 1 ? b * DEG - t.spinStart : 0;
      break;
    case "rotationspeed":
      t.spin = a * DEG;
      t.spinRand = n > 1 ? b * DEG - t.spin : 0;
      break;
    case "rotation":
      t.spinStart = a * DEG;
      t.spinStartRand = n > 1 ? b * DEG - t.spinStart : 0;
      t.spin = (Number(args[2]) || 0) * DEG;
      t.spinRand = n > 3 ? (Number(args[3]) || 0) * DEG - t.spin : 0;
      break;
    case "bounce":
      t.clipType = t.key;
      t.clipBounce = a;
      break;
    case "sound":
      addSound(t, args);
      break;
    case "spawnparam1":
      t.spawnParam1 = a;
      break;
    case "spawnparam2":
      t.spawnParam2 = a;
      break;
    case "nostate":
      t.noState = true;
      break;
    case "averageout":
      t.averageOut = true;
      break;
    case "nospreadfirst":
      t.noSpreadFirst = true;
      break;
    case "nospreadlast":
      t.noSpreadLast = true;
      break;
    case "citracer":
      t.ciTracer = true;
      break;
    case "emit":
      t.emit = typeKey(t.config, args[0] ?? "");
      break;
    case "emitinterval":
      t.emitTime = a;
      break;
    case "emitintervalrand":
      t.emitRand = a;
      break;
    case "emitstart":
      t.emitStart = a;
      break;
    case "spawnorg":
      t.areaSpread = a;
      t.areaSpreadVert = n > 1 ? b : a;
      break;
    case "areaspread":
      t.areaSpread = a;
      break;
    case "areaspreadvert":
      t.areaSpreadVert = a;
      break;
    case "spawnvel":
      t.spawnVel = a;
      t.spawnVelVert = n > 1 ? b : a;
      break;
    case "orgbias":
      setVec3(t.orgBias, args);
      break;
    case "velbias":
      setVec3(t.velBias, args);
      break;
    case "orgwrand":
      setVec3(t.orgWRand, args);
      break;
    case "velwrand":
      setVec3(t.velWRand, args);
      break;
    case "randomvel":
      t.velBias[0] = t.velBias[1] = 0;
      t.velWRand[0] = t.velWRand[1] = a;
      if (n > 2) {
        const c = Number(args[2]) || 0;
        t.velWRand[2] = (c - b) / 2;
        t.velBias[2] = b + t.velWRand[2];
      } else {
        // one value spreads z by it too
        t.velWRand[2] = n > 1 ? b : a;
        t.velBias[2] = 0;
      }
      break;
    case "friction":
      t.friction.fill(a);
      if (n > 2) {
        t.friction[1] = b;
        t.friction[2] = Number(args[2]) || 0;
      } else if (n > 1) {
        t.friction[2] = b;
      }
      break;
    case "gravity":
      t.gravity = a;
      break;
    case "flurry":
      t.flurry = a;
      break;
    case "lightradius":
      t.lightRadius = a;
      t.lightRadiusRand = n > 1 ? b - a : 0;
      break;
    case "lightradiusfade":
      t.lightDecay = a;
      break;
    case "lightrgb":
      setVec3(t.lightColor, args);
      break;
    case "lighttime":
      t.lightTime = a;
      break;
    // C: deprecated spellings
    case "diesubrand":
      t.randDie = a;
      break;
    case "offsetspread":
      t.spawnVel = a;
      break;
    case "offsetspreadvert":
      t.spawnVelVert = a;
      break;
    case "up":
      t.orgBias[2] = a;
      break;
    case "clipbounce":
      t.clipBounce = a;
      if (a < 0 && t.clipType === null) t.clipType = t.key;
      break;
    case "clipcount":
      t.clipCount = a;
      break;
    case "assoc":
      t.assoc = assocKey(t, args[0] ?? "");
      break;
    case "inwater":
      t.inWater = assocKey(t, args[0] ?? "");
      break;
    case "cliptype":
      t.clipType = typeKey(t.config, args[0] ?? "");
      break;
    // FTE's: QSS reads `stains` and compiles its use out
    case "stains":
      t.stainOnImpact = Number(args[0]) || 0;
      break;
    case "spawnstain":
      t.stainRadius = Number(args[0]) || 0;
      for (let i = 0; i < 3; i++) t.stainRgb[i] = Number(args[i + 1]) || 0;
      break;
    case "underwater":
    case "notunderwater":
      parseFluids(t, key === "underwater", args);
      break;
  }
}

/** `type`'s names for a free particle's shape; the others are "normal" */
const SHAPES = new Map<string, ParticleType["shape"]>([
  ["spark", "spark"],
  ["linespark", "spark"],
  ["sparkfan", "sparkfan"],
  ["trianglefan", "sparkfan"],
  ["texturedspark", "texturedspark"],
]);

/** `blend`'s names, as [mode, premul] */
const BLENDS = new Map<string, [ParticleType["blend"], ParticleType["premul"]]>(
  [
    ["adda", ["adda", 0]],
    ["add", ["adda", 0]],
    ["addc", ["addc", 0]],
    ["subtract", ["subtract", 0]],
    ["invmoda", ["invmoda", 0]],
    ["invmod", ["invmoda", 0]],
    ["invmodc", ["invmodc", 0]],
    ["blendcolour", ["blendcolour", 0]],
    ["blendcolor", ["blendcolour", 0]],
    ["blendalpha", ["blend", 0]],
    ["blend", ["blend", 0]],
    ["premul_subtract", ["invmodc", 1]],
    ["premul_add", ["premul", 2]],
    ["premul_blend", ["premul", 1]],
  ],
);

/** @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile */
function setBlend(t: ParticleType, name: string): void {
  let blend = BLENDS.get(name);
  if (blend === undefined) {
    conDPrintf(t.key + ": unknown blend type '" + name + "'\n");
    blend = ["blend", 0];
  }
  [t.blend, t.premul] = blend;
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile */
function finishType(t: ParticleType): void {
  if (t.clipCount < 1) t.clipCount = 1;
  // without alphadelta, alphadelta's default 1 means: fade out over `die`
  if (!t.alphaDelta) {
    t.alphaChange = t.die > 0 ? (-t.alphaChange / t.die) * t.alpha : 0;
  }
  if (t.scaleFactor > 1) {
    t.scale *= t.scaleFactor;
    t.scaleRand *= t.scaleFactor;
    t.scaleFactor = 1;
  }
  // without a type or a picture, a spark of a kind
  if (!t.typeSet && t.texture === "") {
    t.shape = t.scale !== 0 ? "sparkfan" : "spark";
  }
  if (t.shape === "texturedspark" && t.stretch === 0) t.stretch = 0.05;
  // as QSS, the cvars take effect when a config is read
  if (t.shape === "texturedspark" && r_part_sparks_textured.value === 0) {
    t.shape = "spark";
  }
  if (t.shape === "sparkfan" && r_part_sparks_trifan.value === 0) {
    t.shape = "spark";
  }
  if (t.shape === "spark" && r_part_sparks.value <= 0) t.shape = "invisible";
  // C: the random part of the angle stays
  if (t.beam && !t.beamTexStep) t.spinStart = 1 / 128;
  // -2 leaves its mark where it hits
  if (t.clipBounce === -2) t.splat = true;
  if (t.lightDecay !== 0 && t.lightTime === 0) {
    t.lightTime = t.lightRadius / t.lightDecay;
  }
  // the ramps' scales stay as parsed: C doesn't scale them by scalefactor
  if (t.rampMode !== "none" && t.ramp.length === 0) {
    conDPrintf(t.key + ": Particle has a ramp mode but no ramp\n");
    t.rampMode = "none";
  }
}

/**
 * The type a block defines, replacing any of its name and chain. `+name` adds
 * to the end of `name`'s chain, so that the effect spawns both.
 * @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile
 */
function defineType(config: string, name: string): ParticleType {
  const chained = name.startsWith("+");
  const key = typeKey(config, chained ? name.slice(1) : name);
  const dot = key.indexOf(".");
  const space = key.slice(0, dot), base = key.slice(dot + 1);
  let tail = chained ? types.get(key) : undefined;
  let links = 0;
  while (tail !== undefined && tail.next !== null) {
    tail = tail.next;
    links++;
  }
  const t = new ParticleType(
    space,
    tail === undefined ? base : `+${links}${base}`,
  );
  types.set(t.key, t);
  if (tail !== undefined) {
    // C: the chain and assoc are one link
    if (tail.assoc !== null) {
      conPrintf("warning: assoc on particle chain " + base + " overridden\n");
      tail.assoc = null;
    }
    tail.next = t;
  }
  return t;
}

/**
 * Adds the `r_part` blocks of one config file.
 * @see Quakespasm-Spiked Quake/r_part_fte.c pscriptParseParticleEffectFile
 */
export function pscriptParseParticleEffectFile(
  config: string,
  text: string,
  weak = false,
): void {
  const state = createParseState();
  let pending: string | null = null; // the name of a block awaiting "{"
  let type: ParticleType | null = null;
  let depth = 0;
  // `r_part namespace` names the config the blocks that follow are in
  let space = config;

  for (const line of text.split("\n")) {
    const tokens: string[] = [];
    let data: string | null = line;
    while ((data = comParse(data, state)) !== null) {
      tokens.push(state.comToken);
    }
    if (tokens.length === 0) continue;

    const first = tokens[0];
    if (first === "{") {
      depth++;
      if (depth === 1 && pending !== null) {
        // a weak config's block leaves a strong one's type alone
        const old = types.get(
          typeKey(space, pending.startsWith("+") ? pending.slice(1) : pending),
        );
        if (!weak || old === undefined || old.weak) {
          type = defineType(space, pending);
          type.weak = weak;
        }
      }
      pending = null;
    } else if (first === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && type !== null) {
        finishType(type);
        type = null;
      }
    } else if (depth === 1 && type !== null) {
      parseKey(type, first.toLowerCase(), tokens.slice(1));
    } else if (depth === 0) {
      const block = first === "r_part" && tokens.length === 2;
      pending = block ? tokens[1] : null;
      if (first === "r_effect" || first === "r_trail") {
        associateEffect(first, tokens.slice(1));
      } else if (first === "r_partredirect") {
        partRedirect(tokens.slice(1));
      } else if (
        first === "r_part" && tokens[1] === "namespace" && tokens.length > 2
      ) {
        space = tokens[2];
        if (tokens.length > 3) weak = (parseInt(tokens[3]) || 0) !== 0;
      }
    }
  }
  forgetLookups();
}

/**
 * Configs that "config.effect" precaches name, loaded beside the others. As in
 * QSS they last until r_particledesc changes, across maps and servers.
 */
const implicit = new Set<string>();

/**
 * Readies the effect a server precached. A dotted name carries its config,
 * which is loaded if it isn't.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_FindParticleType
 */
export function pscriptPrecacheEffect(name: string): void {
  const dot = name.indexOf(".");
  if (dot <= 0) return;
  const config = name.slice(0, dot);
  if (implicit.has(config)) return;
  implicit.add(config);
  // else pscriptEnsureConfigs takes it with the rest
  if (loadedDesc === null || loadedDesc.split(/\s+/).includes(config)) return;
  loadConfigs([config], loadGeneration, () => true).catch((e) =>
    conDPrintf("particle configs: %s\n", String(e))
  );
}

/** What the types were loaded for: r_particledesc's value and the map */
let loadedDesc: string | null = null;
let loadedWorld: Model | null = null;
let loadGeneration = 0;

/**
 * A game file's text, fetched if need be, or null. Only what the search path
 * knows of is asked for, as with imageFindExternal: most maps have no
 * `map_<name>.cfg`, and QSS's looking for one would be a failed request.
 */
async function readFile(path: string): Promise<string | null> {
  if (comFileExists(path) < 0) return null;
  return await comEnsureFile(path) ? comLoadFileAsString(path) : null;
}

/** The types of an effectinfo file, with the pictures of its atlas */
export function pscriptAddEffectInfo(
  config: string,
  text: string,
  fontText: string | null,
): void {
  const font = pscriptParseParticleFont(fontText);
  for (const t of pscriptImportEffectInfo(config, text, font)) {
    types.set(t.key, t);
    for (let u = t.next; u !== null; u = u.next) unkeyedLinks++;
  }
  forgetLookups();
}

/** @see Quakespasm-Spiked Quake/r_part_fte.c P_LoadParticleSet */
async function loadConfigs(
  names: string[],
  generation: number,
  weak: (name: string) => boolean,
): Promise<void> {
  for (const name of names) {
    // "classic" is id's particles, which points.ts draws
    if (name === "classic" || /\.\.|:|\\|^\//.test(name)) continue;
    let text = await readFile(`particles/${name}.cfg`) ??
      await readFile(`${name}.cfg`);
    if (generation !== loadGeneration) return;
    if (text !== null) {
      pscriptParseParticleEffectFile(name, text, weak(name));
    } else if (name === "effectinfo" || name.startsWith("effectinfo_")) {
      text = await readFile(`${name}.txt`);
      const font = await readFile("particles/particlefont.txt");
      if (generation !== loadGeneration) return;
      if (text !== null) pscriptAddEffectInfo(name, text, font);
    }
  }
}

/**
 * Loads `r_particledesc`'s configs and `map_<name>.cfg`, once per change of
 * either. The files may arrive later (loose files are fetched on demand).
 * @see Quakespasm-Spiked Quake/r_part_fte.c R_ParticleDesc_Callback
 */
export function pscriptEnsureConfigs(world: Model | null): void {
  const desc = r_particledesc.string;
  if (desc === loadedDesc && world === loadedWorld) return;
  if (loadedDesc !== null && desc !== loadedDesc) {
    // QSS's R_Particles_KillAllEffects, then this level's precaches again
    implicit.clear();
    cl.particlePrecache.forEach((name) => {
      const dot = name.indexOf(".");
      if (dot > 0) implicit.add(name.slice(0, dot));
    });
  }
  pscriptClearParticles();
  loadedDesc = desc;
  loadedWorld = world;
  const map = world === null ?
    "" :
    world.name.slice(world.name.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
  const names = r_particledesc.string.split(/\s+/).filter((n) => n !== "");
  if (map !== "") names.push("map_" + map);
  const chosen = names.length;
  for (const config of implicit) {
    if (!names.includes(config)) names.push(config);
  }
  const weak = (name: string) => names.indexOf(name) >= chosen;
  loadConfigs(names, loadGeneration, weak).catch((e) =>
    conDPrintf("particle configs: %s\n", String(e))
  );
}

/** Changes whenever the types are dropped, so what they use can be reloaded */
export function pscriptGeneration(): number {
  return loadGeneration;
}

/** The live particles, indices 0 to count-1; the renderer reads them */
export const particles = {
  count: 0,
  /** the pool's size, 0 until the first particle */
  capacity: 0,
  /** the particle a beam runs to from this one, or -1 */
  beamNext: new Int32Array(0),
  /** the particle whose beam runs to this one, or -1 */
  beamPrev: new Int32Array(0),
  /** a beam's direction on arriving here, which its width is across */
  beamDir: new Float32Array(0),
  /** how far along its chain, which `angle` turns into a texture's s */
  beamS: new Float32Array(0),
  /** when its type's `emit` is next due */
  nextEmit: new Float64Array(0),
  /** the state of the trail it emits, kept by the slot for the next one */
  emitTrail: [] as (TrailState | null)[],
  org: new Float32Array(0),
  vel: new Float32Array(0),
  /** where the last clip trace ended */
  oldOrg: new Float32Array(0),
  /** sRGB colour and alpha, 0 to 1 */
  rgba: new Float32Array(0),
  scale: new Float32Array(0),
  die: new Float64Array(0),
  angle: new Float32Array(0),
  /** radians a second */
  spin: new Float32Array(0),
  /** how far along s the particle's own picture is */
  tex: new Float32Array(0),
  type: [] as (ParticleType | null)[],
};

/** r_part_adaptive's limit (particle_cap.ts), below the pool's size */
let particleLimit = Infinity;

/** Web-only: no particle spawns while this many are live */
export function pscriptSetParticleLimit(limit: number): void {
  particleLimit = limit;
}

/** Web-only: the live particles */
export function pscriptParticleCount(): number {
  return particles.count;
}

/** Web-only: drops the particles past `count`, from the end of the pool */
export function pscriptTrimParticles(count: number): void {
  while (particles.count > count) remove(particles.count - 1);
}

/** How many particles may be live */
function room(): number {
  return Math.min(particles.capacity, particleLimit);
}

/**
 * Allocates the pool if r_part_maxparticles isn't what it was made for, so
 * only the first particle and a change of the cvar pay for it
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_Startup
 */
function sizePool(): void {
  const wanted = Math.trunc(r_part_maxparticles.value);
  const size = Math.max(1, Math.min(wanted, MAX_POOL));
  const p = particles;
  if (size === p.capacity) return;
  p.capacity = size;
  p.count = 0;
  p.beamNext = new Int32Array(size);
  p.beamPrev = new Int32Array(size);
  p.beamDir = new Float32Array(size * 3);
  p.beamS = new Float32Array(size);
  p.nextEmit = new Float64Array(size);
  p.emitTrail = new Array<TrailState | null>(size).fill(null);
  p.org = new Float32Array(size * 3);
  p.vel = new Float32Array(size * 3);
  p.oldOrg = new Float32Array(size * 3);
  p.rgba = new Float32Array(size * 4);
  p.scale = new Float32Array(size);
  p.die = new Float64Array(size);
  p.angle = new Float32Array(size);
  p.spin = new Float32Array(size);
  p.tex = new Float32Array(size);
  p.type = new Array<ParticleType | null>(size).fill(null);
  tailOf = new Array<TrailState | null>(size).fill(null);
  tailSlot = new Uint8Array(size);
  trails.clear();
}

/**
 * Drops the particles and the types, as for a new map
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_ClearParticles
 */
export function pscriptClearParticles(): void {
  particles.count = 0;
  particles.type.fill(null);
  particles.emitTrail.fill(null);
  trails.clear();
  emitters.clear();
  emitterWait.clear();
  pscriptClearDecals();
  pscriptClearRunList();
  brushCount = -1;
  brushes.length = 0; // they would keep the last map's models in memory
  hitEntity = null;
  types.clear();
  unkeyedLinks = 0;
  forgetLookups();
  loadedDesc = null;
  loadedWorld = null;
  loadGeneration++;
}

const crandom = () => Math.random() * 2 - 1;

const _dir = new Float32Array(3);

/**
 * The `FTECONTENTS_*` bit at a point. Contents QSS has no name for, a current's
 * or a clip's, are water.
 * @see Quakespasm-Spiked Quake/r_part_fte.c CL_PointContentsMask
 */
function contentsMask(world: Model, point: Float32Array): number {
  switch (modPointContents(point, world)) {
    case CONTENTS_EMPTY:
      return FTECONTENTS_EMPTY;
    case CONTENTS_SOLID:
      return FTECONTENTS_SOLID;
    case CONTENTS_SLIME:
      return FTECONTENTS_SLIME;
    case CONTENTS_LAVA:
      return FTECONTENTS_LAVA;
    case CONTENTS_SKY:
      return FTECONTENTS_SKY;
    default:
      return FTECONTENTS_WATER;
  }
}

/** Whether the type's `underwater` or `notunderwater` keeps it from `mask` */
function wrongContents(t: ParticleType, mask: number): boolean {
  const found = (mask & t.fluidMask) !== 0;
  return found ? t.notUnderwater : t.underwaterOnly;
}

/**
 * The type to spawn at `org`: `t`, or in a liquid or the sky its `inwater`
 * one, switched only once. A point effect asks for its first type, a trail for
 * every link. null spawns nothing, as the empty type QSS makes for a name no
 * config defines.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_ParticleTrail
 */
function switchInWater(
  t: ParticleType | null,
  org: Float32Array,
): ParticleType | null {
  const world = loadedWorld;
  if (t === null || t.inWater === null || world === null) return t;
  if (r_part_contentswitch.value === 0) return t;
  if ((contentsMask(world, org) & FTECONTENTS_FLUID) === 0) return t;
  return types.get(t.inWater) ?? null;
}

/** Whether a type's `underwater` and `notunderwater` are to be checked */
function checksContents(t: ParticleType): boolean {
  return (t.underwaterOnly || t.notUnderwater) &&
    r_part_contentswitch.value !== 0;
}

/**
 * Spawns the type and the rest of its chain at `org`, each `count` times its
 * own count, moving along `dir`. `palette` colours them all, unless -1.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
const _splash = new Float32Array(3);
const _decalOrg = new Float32Array(3);
const _decalDir = new Float32Array(3);
const _into = new Float32Array(3);
const _tangent1 = new Float32Array(3);
const _tangent2 = new Float32Array(3);
/** Any direction a surface isn't likely to face, to make tangents from */
const _skew = new Float32Array(3).fill(1 / Math.sqrt(3));

/**
 * Cuts a mark about `_decalOrg` into the surface that `_decalDir` points out
 * of, with the texture turned any way
 */
function cutMark(
  t: ParticleType,
  world: Model,
  entity: Entity | null,
  size: number,
  time: number,
  anyCell = true,
): void {
  if (entity !== null) {
    for (let j = 0; j < 3; j++) _decalOrg[j] -= entity.origin[j];
  }
  const len = Math.hypot(_decalDir[0], _decalDir[1], _decalDir[2]) || 1;
  for (let j = 0; j < 3; j++) _into[j] = -_decalDir[j] / len;
  crossProduct(_into, _skew, _tangent1);
  rotatePointAroundVector(_tangent2, _into, _tangent1, Math.random() * 360);
  crossProduct(_into, _tangent2, _tangent1);
  vectorNormalize(_tangent1);
  vectorNormalize(_tangent2);

  pscriptClipDecal(
    t,
    entity?.model ?? world,
    entity,
    _decalOrg,
    _into,
    _tangent1,
    _tangent2,
    size,
    time,
    anyCell,
  );
}

/**
 * Marks the surface along `dir` from the point, else the nearest one within 16
 * units of it, once whatever the count
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
function spawnDecal(
  org: Float32Array,
  dir: Float32Array | null,
  t: ParticleType,
  time: number,
): void {
  const world = loadedWorld;
  if (world === null) return;
  brushCount = -1;
  let entity: Entity | null = null;
  _decalOrg.set(org);
  if (dir === null || dir[0] === 0 && dir[1] === 0 && dir[2] === 0) {
    _decalDir[0] = 0;
    _decalDir[1] = _decalDir[2] = Math.SQRT1_2;
    let best = 1;
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        const reach = i % 3 === j ? (i < 3 ? 16 : -16) : 0;
        _start[j] = org[j] + reach;
        _end[j] = org[j] - reach;
      }
      if (!traceBrushes(world)) continue;
      let frac = 0;
      for (let j = 0; j < 3; j++) {
        frac += (_hit[j] - _start[j]) * (_end[j] - _start[j]);
      }
      frac /= 32 * 32;
      if (frac >= best) continue;
      best = frac;
      _decalDir.set(_normal);
      _decalOrg.set(_hit);
      entity = hitEntity;
    }
  } else {
    // onto the plane: the point may be further off it than the mark reaches
    for (let j = 0; j < 3; j++) {
      _start[j] = org[j] - dir[j];
      _end[j] = org[j] + dir[j];
    }
    if (traceBrushes(world)) {
      _decalOrg.set(_hit);
      entity = hitEntity;
    } else _decalOrg.set(_end);
    _decalDir.set(dir);
  }
  cutMark(t, world, entity, t.scale + Math.random() * t.scaleRand, time);
}

/** Spawns a type's whole chain, for what holds the type itself */
export function pscriptRunType(
  org: Float32Array,
  dir: Float32Array,
  count: number,
  type: ParticleType,
  time: number,
): void {
  runEffect(org, dir, count, type, -1, time);
}

function runEffect(
  org: Float32Array,
  dir: Float32Array | null,
  count: number,
  type: ParticleType,
  palette: number,
  time: number,
): void {
  sizePool();
  const first = switchInWater(type, org);
  let i = 0;
  for (
    let t: ParticleType | null = first;
    t !== null && i < maxLinks();
    t = nextType(t), i++
  ) {
    const world = loadedWorld;
    if (world !== null && checksContents(t)) {
      if (wrongContents(t, contentsMask(world, org))) continue;
    }
    effectSpawned(org, t, time, 0);
    if (t.decal) spawnDecal(org, dir, t, time);
    else if (!(t.beam && r_part_beams.value <= 0)) {
      // a failed roll ends the whole chain, as in QSS
      if (t.spawnChance < 1 && t.spawnChance < Math.random()) break;
      spawn(org, dir, count, t, palette < 0 ? t.colorIndex : palette, time);
    }
  }
}

/**
 * What a type does at each spawn besides its particles: a light and a sound
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_EffectSpawned
 */
function effectSpawned(
  org: Float32Array,
  t: ParticleType,
  time: number,
  key: number,
): void {
  if (t.lightRadius !== 0 || t.lightRadiusRand !== 0) {
    spawnLight(org, t, time, key);
  }
  if (t.sounds.length > 0) playSound(org, t.sounds);
  if (t.stainRadius !== 0 && loadedWorld !== null) {
    const rgb = t.stainRgb;
    stain(loadedWorld, org, rgb[0], rgb[1], rgb[2], t.stainRadius);
  }
}

/** A stain on the world and the brush entities of this frame */
function stain(
  world: Model,
  org: ArrayLike<number>,
  red: number,
  green: number,
  blue: number,
  radius: number,
): void {
  if (brushCount < 0) gatherBrushes(world);
  addStain(world, org, red, green, blue, radius, brushes, brushCount);
}

/**
 * The stain particle `n` leaves at `_hit`: a blood colour is what it takes
 * from the other two channels
 * @see FTEQW engine/client/p_script.c P_DrawParticleTypes
 */
function stainHit(world: Model, n: number, size: number): void {
  const c = n * 4;
  const r = particles.rgba[c];
  const g = particles.rgba[c + 1];
  const b = particles.rgba[c + 2];
  stain(
    world,
    _hit,
    (g + b) * -10,
    (r + b) * -10,
    (r + g) * -10,
    30 * particles.rgba[c + 3] * size * r_bloodstains.value,
  );
}

/**
 * A `stains` type that does not bounce traces as it goes, and its particle
 * ends in the stain it makes. Past the frame's trace limit it moves on.
 * @see FTEQW engine/client/p_script.c P_DrawParticleTypes
 */
function stainsAway(
  world: Model,
  n: number,
  t: ParticleType,
  mayTrace: boolean,
): void {
  const p = particles;
  const o = n * 3;
  for (let j = 0; j < 3; j++) {
    _start[j] = p.oldOrg[o + j];
    _end[j] = p.org[o + j];
    p.oldOrg[o + j] = p.org[o + j];
  }
  if (!mayTrace || !traceBrushes(world)) return;
  if (t.stainOnImpact > 0) {
    stainHit(world, n, t.stainOnImpact);
  } else {
    // a negative one takes the particle's own colour out of the light
    const c = n * 4;
    stain(
      world,
      _hit,
      -p.rgba[c],
      -p.rgba[c + 1],
      -p.rgba[c + 2],
      p.scale[n] * -t.stainOnImpact * r_bloodstains.value,
    );
  }
  remove(n);
}

/** Whether particle `n` is far enough from its last trace to trace again */
function movedToTrace(n: number): boolean {
  const o = n * 3;
  const dx = particles.org[o] - particles.oldOrg[o];
  const dy = particles.org[o + 1] - particles.oldOrg[o + 1];
  const dz = particles.org[o + 2] - particles.oldOrg[o + 2];
  return dx * dx + dy * dy + dz * dz > 100;
}

/** One of `sounds`, picked by weight */
function playSound(org: Float32Array, sounds: ParticleSound[]): void {
  let total = 0;
  for (let i = 0; i < sounds.length; i++) total += sounds[i].weight;
  let pick = Math.random() * total;
  for (let i = 0; i < sounds.length; i++) {
    const s = sounds[i];
    pick -= s.weight;
    if (pick > 0) continue;
    if (s.name !== "" && s.volume > 0) {
      sStartSound(
        0,
        0,
        sPrecacheSound(s.name),
        org,
        s.volume,
        s.attenuation,
      );
    }
    return;
  }
}

/** C's rand() of the flicker, new twenty times a second */
let flicker = 0;
let flickerTime = -1;

/** `key` is the entity's, so that its trail keeps to one light; else 0 */
function spawnLight(
  org: Float32Array,
  t: ParticleType,
  time: number,
  key: number,
): void {
  const light = clAllocDlight(key);
  light.origin.set(org);
  const tick = Math.floor(hostTiming.realtime * 20);
  if (tick !== flickerTime) {
    flickerTime = tick;
    flicker = (Math.random() * 0x10000) | 0;
  }
  const share = r_lightflicker.value !== 0 ?
    ((flicker + key * 2000) & 0xffff) / 0xffff :
    0.5;
  light.radius = t.lightRadius + share * t.lightRadiusRand;
  light.minlight = 0;
  light.die = time + t.lightTime;
  light.decay = t.lightDecay;
  light.color.set(t.lightColor);
}

/** The angle between `count` particles of mode 3, or null for other modes */
function circleStep(t: ParticleType, count: number): number | null {
  if (t.spawnMode !== UNICIRCLE) return null;
  const gaps = t.beam ? count - 1 : count;
  const step = gaps < 1 ? 0 : 2 * Math.PI / gaps;
  return t.spawnParam1 !== 0 ? step * t.spawnParam1 : step;
}

/** One type's particles */
// the frame particles spawn in: axis 2 is dir, 0 and 1 are across it, and
// orgadd and veladd go along f
let fx = 0, fy = 0, fz = -1;
let rx = 1, ry = 0, rz = 0;
let ux = 0, uy = 1, uz = 0;
let ax = 0, ay = 0, az = -1;

function setFrame(dir: Float32Array | null, dirLength: number): void {
  // axis 2 is dir, or straight down without one
  ax = 0, ay = 0, az = -1;
  if (dir !== null && dirLength > 0) {
    ax = dir[0] / dirLength;
    ay = dir[1] / dirLength;
    az = dir[2] / dirLength;
  }
  // axis 0 is perpendicular to it, axis 1 completes the frame
  rx = 1, ry = 0, rz = 0, ux = 0, uy = 1, uz = 0;
  if (dirLength > 0) {
    if (Math.abs(ax) < 0.9) {
      rx = 1 - ax * ax;
      ry = -ax * ay;
      rz = -ax * az;
    } else {
      rx = -ay * ax;
      ry = 1 - ay * ay;
      rz = -ay * az;
    }
    const len = Math.hypot(rx, ry, rz);
    rx /= len;
    ry /= len;
    rz /= len;
    ux = ay * rz - az * ry;
    uy = az * rx - ax * rz;
    uz = ax * ry - ay * rx;
  }
  fx = ax;
  fy = ay;
  fz = az;
}

/**
 * Where the next particle is from its spawn point in the frame, and how it
 * moves there: x y z, vx vy vz, then what goes along f, orgadd and veladd
 */
const _shape = new Float64Array(8);

/** `t`'s spreads and speeds out along a direction of the frame's */
function setShape(t: ParticleType, x: number, y: number, z: number): void {
  _shape[0] = x * t.areaSpread;
  _shape[1] = y * t.areaSpread;
  _shape[2] = z * t.areaSpreadVert;
  _shape[3] = x * t.spawnVel;
  _shape[4] = y * t.spawnVel;
  _shape[5] = z * t.spawnVelVert;
}

/** Anywhere in a ball, or on it for a circle */
function sphereShape(t: ParticleType, flat: boolean): void {
  const x = Math.random() - 0.5;
  const y = Math.random() - 0.5;
  const z = flat ? 0 : Math.random() - 0.5;
  // sqrt, not hypot, for each particle's length: hypot allocates
  const len = Math.sqrt(x * x + y * y + z * z) || 1;
  const r = t.spawnMode === CIRCLE ? 1 / len : Math.random() / len;
  setShape(t, x * r, y * r, z * r);
}

/** About `spawnparam2` out, scattered inwards by `spawnparam1` */
function distBallShape(t: ParticleType, flat: boolean): void {
  const out = t.spawnParam2 - crandom() * (1 - crandom() * t.spawnParam1);
  const x = crandom(), y = crandom(), z = flat ? 0 : crandom();
  const r = out / (Math.sqrt(x * x + y * y + z * z) || 1);
  setShape(t, x * r, y * r, z * r);
}

/**
 * `telebox` and `lavasplash`: particle `i` of a grid, thrown away from the
 * point as id's teleport and lava splashes are
 */
function gridShape(t: ParticleType, i: number): void {
  const tele = t.spawnMode === TELEBOX;
  const space = t.spawnParam2 !== 0 ?
    Math.max(Math.trunc(t.spawnParam2), 1) :
    tele ?
    4 :
    8;
  // C walks j, k and l from -areaspread in steps of spawnspc
  const start = Math.trunc(-t.areaSpread);
  const across = Math.max(Math.ceil((t.areaSpread - start) / space), 1);
  const j = (i % across) * space + start;
  const k = (Math.trunc(i / across) % across) * space + start;
  let vx = k, vy = j, vz = 256;
  if (tele) {
    const low = Math.trunc(-t.areaSpreadVert);
    const high = Math.max(Math.ceil((t.areaSpreadVert - low) / space), 1);
    const l = (Math.trunc(i / (across * across)) % high) * space + low;
    vz = l + 4;
    _shape[0] = j + Math.floor(Math.random() * space);
    _shape[1] = k + Math.floor(Math.random() * space);
    _shape[2] = l + Math.floor(Math.random() * space);
  } else {
    vx = k + Math.floor(Math.random() * space);
    vy = j + Math.floor(Math.random() * space);
    _shape[0] = vx;
    _shape[1] = vy;
    _shape[2] = Math.random() * t.areaSpreadVert;
  }
  // 0.55752: "default weird number for tele/lavasplash used in vanilla Q1"
  const slow = t.spawnParam1 !== 0 ? t.spawnParam1 : 0.55752;
  const speed = (1 - Math.random() * slow) /
    (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
  _shape[3] = vx * speed * t.spawnVel;
  _shape[4] = vy * speed * t.spawnVel;
  _shape[5] = vz * speed * t.spawnVelVert;
}

/** each normal's two turning speeds, made for the first `syncfield` */
const _avelocities = new Float32Array(rAvertexNormals.length * 2);

/**
 * `syncfield`: a ball of the 162 model normals, each with an arm turning at
 * its own speeds
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_ApplyOrgVel
 */
function fieldShape(t: ParticleType, i: number, time: number): void {
  if (_avelocities[0] === 0 && _avelocities[1] === 0) {
    for (let n = 0; n < _avelocities.length; n++) {
      _avelocities[n] = Math.floor(Math.random() * 256) * 0.01;
    }
  }
  const j = i % rAvertexNormals.length;
  const m = Math.floor(i / rAvertexNormals.length);
  const yaw = time * _avelocities[j * 2] + m;
  const pitch = time * _avelocities[j * 2 + 1] + m;
  const x = Math.cos(pitch) * Math.cos(yaw);
  const y = Math.cos(pitch) * Math.sin(yaw);
  const z = -Math.sin(pitch);
  const pulse = t.spawnParam2 * Math.sin(time + j + m);
  const out = t.areaSpread + pulse;
  const normal = rAvertexNormals[j];
  _shape[0] = normal[0] * out + x * t.spawnParam1;
  _shape[1] = normal[1] * out + y * t.spawnParam1;
  _shape[2] = normal[2] * (t.areaSpreadVert + pulse) + z * t.spawnParam1;
  _shape[3] = x * t.spawnVel;
  _shape[4] = y * t.spawnVel;
  _shape[5] = z * t.spawnVelVert;
}

/**
 * `_shape` for particle `i` of a spawn at a point; `angle` is its place on a
 * `uniformcircle`
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
function pointShape(
  t: ParticleType,
  i: number,
  angle: number | null,
  velScale: number,
  time: number,
): void {
  _shape[6] = t.orgAdd + Math.random() * t.randomOrgAdd;
  _shape[7] = (t.velAdd + Math.random() * t.randomVelAdd) * velScale;
  const mode = t.spawnMode;
  if (mode === TELEBOX || mode === LAVASPLASH) {
    gridShape(t, i);
  } else if (mode === DISTBALL) {
    distBallShape(t, t.areaSpreadVert === 0);
  } else if (mode === FIELD) {
    fieldShape(t, i, time);
  } else if (angle !== null) {
    setShape(t, Math.cos(angle), Math.sin(angle), 0);
  } else if (mode === BOX || mode === UNICIRCLE) {
    setShape(t, crandom(), crandom(), crandom());
  } else {
    sphereShape(t, t.areaSpreadVert === 0);
  }
}

// across a trail's direction, for `spiral` and `circle`
const _right = new Float32Array(3);
const _up = new Float32Array(3);

/** @see Quakespasm-Spiked Quake/r_part_fte.c VectorVectors */
function acrossTrail(): void {
  const x = _trailDir[0], y = _trailDir[1], z = _trailDir[2];
  let a = 0, b = z !== 0 ? -1 : 0;
  if (x !== 0 || y !== 0) {
    const len = Math.hypot(x, y);
    a = y / len;
    b = -x / len;
  }
  _right[0] = a;
  _right[1] = b;
  _right[2] = 0;
  _up[0] = b * z;
  _up[1] = -a * z;
  _up[2] = a * y - b * x;
}

/**
 * `_shape` for a trail's particle `len` units along, in the world's axes;
 * `step` is the spacing the trail started with
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_ParticleTrailSpawn
 */
function trailShape(
  t: ParticleType,
  len: number,
  step: number,
  odd: boolean,
  spread: boolean,
): void {
  // C: no random orgadd or veladd on a trail, and its veladd points back
  _shape[6] = t.orgAdd;
  _shape[7] = -t.velAdd;
  const mode = t.spawnMode;
  if (!spread) {
    _shape.fill(0, 0, 7);
  } else if (mode === TRACER) {
    const x = odd ? _trailDir[1] : -_trailDir[1];
    const y = odd ? -_trailDir[0] : _trailDir[0];
    setShape(t, x, y, 0);
  } else if (mode === SPIRAL || mode === CIRCLE) {
    const spiral = mode === SPIRAL;
    // units of trail to a turn, and the first turn's angle in degrees
    const turn = spiral && t.spawnParam1 !== 0 ?
      2 * Math.PI / t.spawnParam1 :
      2 * Math.PI / 256;
    const angle = len * turn + (spiral ? t.spawnParam2 * DEG : 0);
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let j = 0; j < 3; j++) {
      const out = _right[j] * c + _up[j] * s;
      _shape[j] = out * t.areaSpread;
      _shape[3 + j] = out * t.spawnVel;
    }
    if (!spiral) {
      // as QSS: the ring runs ahead of the trail the further it has come, and
      // fifty times as fast upwards
      for (let j = 0; j < 3; j++) {
        _shape[j] += _trailDir[j] * step * len * turn * (j === 2 ? 50 : 1);
      }
    }
  } else if (mode === DISTBALL) {
    distBallShape(t, false);
  } else if (mode === BALL) {
    sphereShape(t, false);
  } else {
    setShape(t, crandom(), crandom(), crandom());
  }
}

/** One particle of `t` at `org`, in the frame `setFrame` left, as `_shape` */
function spawnOne(
  org: Float32Array,
  t: ParticleType,
  colorIndex: number,
  time: number,
): void {
  const p = particles;
  const n = p.count++;
  const o = n * 3;
  p.beamNext[n] = -1;
  p.beamPrev[n] = -1;
  p.beamDir[o] = p.beamDir[o + 1] = p.beamDir[o + 2] = 0;
  p.beamS[n] = 0;
  tailOf[n] = null;

  const x = _shape[0], y = _shape[1], z = _shape[2];
  const vx = _shape[3], vy = _shape[4], vz = _shape[5];
  const orgAdd = _shape[6], velAdd = _shape[7];

  // up the effect's axis, which for a trail is the world's z, not its path
  p.org[o] = org[0] + rx * x + ux * y + ax * z + fx * orgAdd;
  p.org[o + 1] = org[1] + ry * x + uy * y + ay * z + fy * orgAdd;
  p.org[o + 2] = org[2] + rz * x + uz * y + az * z + fz * orgAdd;
  p.vel[o] = rx * vx + ux * vy + ax * vz + fx * velAdd;
  p.vel[o + 1] = ry * vx + uy * vy + ay * vz + fy * velAdd;
  p.vel[o + 2] = rz * vx + uz * vy + az * vz + fz * velAdd;

  // a random point in the unit sphere, for the world-axis randomness
  let wx = 0, wy = 0, wz = 0;
  do {
    wx = crandom();
    wy = crandom();
    wz = crandom();
  } while (wx * wx + wy * wy + wz * wz > 1);
  p.org[o] += wx * t.orgWRand[0] + t.orgBias[0];
  p.org[o + 1] += wy * t.orgWRand[1] + t.orgBias[1];
  p.org[o + 2] += wz * t.orgWRand[2] + t.orgBias[2];
  p.vel[o] += wx * t.velWRand[0] + t.velBias[0];
  p.vel[o + 1] += wy * t.velWRand[1] + t.velBias[1];
  p.vel[o + 2] += wz * t.velWRand[2] + t.velBias[2];
  p.oldOrg[o] = p.org[o];
  p.oldOrg[o + 1] = p.org[o + 1];
  p.oldOrg[o + 2] = p.org[o + 2];

  const age = t.randDie * Math.random();
  p.die[n] = time + t.die - age;
  p.nextEmit[n] = time + t.emitStart - age;
  p.scale[n] = t.scale + t.scaleRand * Math.random();
  p.angle[n] = t.spinStart + t.spinStartRand * Math.random();
  p.spin[n] = t.spin + t.spinRand * Math.random();
  p.tex[n] = t.texCount === 1 ?
    0 :
    t.texStride * Math.floor(Math.random() * t.texCount);
  p.type[n] = t;

  const c = n * 4;
  p.rgba[c + 3] = (t.die !== 0 ? t.alpha + age * t.alphaChange : t.alpha) +
    t.alphaRand * Math.random();
  if (colorIndex >= 0) {
    const rand = t.colorRand > 0 ? Math.floor(Math.random() * t.colorRand) : 0;
    const index = colorIndex + rand;
    // Hexen II's transparency
    if (index > 255) p.rgba[c + 3] /= 2;
    const rgb = d8to24table[index & 255];
    p.rgba[c] = (rgb & 255) / 255;
    p.rgba[c + 1] = ((rgb >>> 8) & 255) / 255;
    p.rgba[c + 2] = ((rgb >>> 16) & 255) / 255;
  } else {
    p.rgba.set(t.rgb, c);
  }
  addColourVariation(t, age, p.rgba, c);
}

function spawn(
  org: Float32Array,
  dir: Float32Array | null,
  count: number,
  t: ParticleType,
  colorIndex: number,
  time: number,
): void {
  let pcount = t.countExtra +
    density() * count * (t.count + t.countRand * Math.random());
  // C: host_frametime is never 0; the guard is for a call before any frame
  const frametime = hostTiming.hostFrametime;
  if (t.perFrame && frametime > 0) pcount /= frametime;
  const dirLength = dir === null ? 0 : Math.hypot(dir[0], dir[1], dir[2]);
  // veladd goes by dir's length; without a dir it is taken as it is
  const velScale = dir === null ? 1 : dirLength;

  setFrame(dir, dirLength);
  const p = particles;
  const step = circleStep(t, pcount);
  for (let i = 0; i < pcount && p.count < room(); i++) {
    const angle = step === null ? null : step * i;
    pointShape(t, i, angle, velScale, time);
    spawnOne(org, t, colorIndex, time);
    pscriptEnterRunList(t, false);
    if (t.beam) {
      p.beamS[p.count - 1] = i;
      if (i > 0) linkBeam(p.count - 2, p.count - 1);
    }
  }
}

const _org = new Float32Array(3);

const PE_COLOUR = Array.from({ length: 256 }, (_, i) => "pe_" + i);

/**
 * svc_particle through the loaded configs: `pe_<colour>`, else by count
 * pe_size3, pe_size2 or pe_default in the colour's row of 8. False when none
 * takes it, and the caller draws id's.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffect
 */
export function pscriptRunParticle(
  world: Model | null,
  org: Float32Array,
  dir: Float32Array,
  color: number,
  count: number,
  time: number,
): boolean {
  pscriptEnsureConfigs(world);
  let t = pscriptFindParticleType(PE_COLOUR[color & 255]);
  if (t === null) {
    if (count > 130) t = pscriptFindParticleType("pe_size3");
    if (t === null && count > 20) t = pscriptFindParticleType("pe_size2");
    t ??= pscriptFindParticleType("pe_default");
    if (t === null) return false;
    t.colorIndex = color & ~7;
    t.colorRand = 8;
  }
  runEffect(org, dir, count, t, -1, time);
  return true;
}

/**
 * Spawns the loaded effect of this name, if there is one; else the caller
 * draws id's. `dir` null stands still.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectTypeString
 */
export function pscriptRunEffect(
  world: Model | null,
  name: string,
  org: Float32Array,
  dir: Float32Array | null,
  count: number,
  time: number,
): boolean {
  pscriptEnsureConfigs(world);
  const t = pscriptFindParticleType(name);
  if (t === null) return false;
  runEffect(org, dir, count, t, -1, time);
  return true;
}

const _impactAt = new Float32Array(3);
const _impactNormal = new Float32Array(3);

/**
 * Runs the loaded effect of this name where a beam from `start` to `end`, and
 * 4 units past it, first hits the map
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_UpdateBeam
 */
export function pscriptBeamImpact(
  world: Model | null,
  name: string,
  start: Float32Array,
  end: Float32Array,
  time: number,
): void {
  pscriptEnsureConfigs(world);
  if (world === null || pscriptFindParticleType(name) === null) return;
  const length = Math.hypot(
    end[0] - start[0],
    end[1] - start[1],
    end[2] - start[2],
  ) || 1;
  for (let j = 0; j < 3; j++) {
    _start[j] = start[j];
    _end[j] = end[j] + (end[j] - start[j]) / length * 4;
  }
  brushCount = -1;
  if (!traceBrushes(world)) return;
  // the effect's own traces would overwrite them
  _impactAt.set(_hit);
  _impactNormal.set(_normal);
  pscriptRunEffect(world, name, _impactAt, _impactNormal, 1, time);
}

/**
 * What a trail carries from one call to the next, each array per type of the
 * chain
 * @see Quakespasm-Spiked Quake/r_part_fte.c trailstate_t
 */
interface TrailState {
  /** what the next particle is still owed */
  readonly owed: number[];
  /** the particle its beam goes on from, or -1 */
  readonly tail: number[];
  /** how far along its beam has come */
  readonly dist: number[];
  /** when each link's `spawnTime` is up */
  readonly wait: number[];
  /** when it was last drawn */
  at: number;
}

const trails = new Map<number, TrailState>();

/** Per particle: the trail whose beam goes on from it, and its type there */
let tailOf: (TrailState | null)[] = [];
let tailSlot = new Uint8Array(0);

function setTail(state: TrailState, i: number, n: number): void {
  const old = state.tail[i] ?? -1;
  if (old >= 0) tailOf[old] = null;
  state.tail[i] = n;
  if (n >= 0) {
    tailOf[n] = state;
    tailSlot[n] = i;
  }
}

/** Runs a beam from particle `from` to `to` */
function linkBeam(from: number, to: number): void {
  particles.beamNext[from] = to;
  particles.beamPrev[to] = from;
}

/** Per emitter, per type of the chain: the fraction of a particle owed */
const emitters = new Map<number, number[]>();
/** when each link's `spawnTime` is up, for each emitter */
const emitterWait = new Map<number, number[]>();

/**
 * Emits this frame's share of the loaded effect of this name from a point, if
 * there is one: a type's count is per second. `key` names the emitter and its
 * light, `name` is lower case.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
export function pscriptEmit(
  world: Model | null,
  name: string,
  key: number,
  org: Float32Array,
  dir: Float32Array,
  frametime: number,
  time: number,
): boolean {
  sizePool();
  pscriptEnsureConfigs(world);
  const head = pscriptFindParticleType(name);
  if (head === null) return false;
  // Deliberate deviation: paused, QSS's emitters still spawn a type's
  // countextra and its die 0 particles
  if (frametime <= 0) return true;
  let owed = emitters.get(key);
  if (owed === undefined) {
    owed = [];
    emitters.set(key, owed);
  }
  const dirLength = Math.hypot(dir[0], dir[1], dir[2]);
  let mask: number | null = null;
  let i = 0;
  const first = switchInWater(head, org);
  // `nostate` on the first link is the whole chain's, as its state is
  const stateless = first?.noState === true;
  for (
    let t: ParticleType | null = first;
    t !== null && i < maxLinks();
    t = nextType(t), i++
  ) {
    if (loadedWorld !== null && checksContents(t)) {
      mask ??= contentsMask(loadedWorld, org);
      if (wrongContents(t, mask)) continue;
    }
    effectSpawned(org, t, time, key);
    if (t.decal) {
      spawnDecal(org, dir, t, time);
      continue;
    }
    if (t.beam && r_part_beams.value <= 0) continue;
    // each link has its own clock; one still waiting ends the chain
    if (t.spawnTime !== 0 && !stateless) {
      let wait = emitterWait.get(key);
      if (wait === undefined) emitterWait.set(key, wait = []);
      if ((wait[i] ?? 0) > time) break;
      wait[i] = time + t.spawnTime;
    }
    if (t.spawnChance < 1 && t.spawnChance < Math.random()) break;
    let count = t.countExtra +
      density() * frametime * (t.count + t.countRand * Math.random());
    if (t.perFrame) count /= frametime;
    if (!stateless) count += owed[i] ?? 0;
    setFrame(dir, dirLength);
    const p = particles;
    const step = circleStep(t, count);
    let n = 0;
    for (; n < count && p.count < room(); n++) {
      const angle = step === null ? null : step * n;
      pointShape(t, n, angle, dirLength, time);
      spawnOne(org, t, t.colorIndex, time);
      pscriptEnterRunList(t, false);
      if (t.beam) {
        p.beamS[p.count - 1] = n;
        if (n > 0) linkBeam(p.count - 2, p.count - 1);
      }
    }
    owed[i] = Math.min(0, count - n);
  }
  return true;
}

const _trailDir = new Float32Array(3);
const _trailOrg = new Float32Array(3);

/**
 * Draws the loaded effect of this name along an entity's last move, if there
 * is one; else the caller draws id's. `key` names the trail, `lightKey` its
 * dynamic light (0 any free one), `name` is lower case.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_ParticleTrail
 */
export function pscriptTrail(
  world: Model | null,
  name: string,
  key: number,
  start: Float32Array,
  end: Float32Array,
  frametime: number,
  time: number,
  lightKey = key,
): boolean {
  sizePool();
  pscriptEnsureConfigs(world);
  const head = pscriptFindParticleType(name);
  if (head === null) return false;
  // paused: no trail at all. Deliberate deviation: QSS's cl_tent.c passes
  // beams host_frametime, so a paused game keeps adding to a lightning beam
  if (frametime <= 0) return true;
  let state = trails.get(key);
  if (state === undefined) {
    state = { owed: [], tail: [], dist: [], wait: [], at: time };
    trails.set(key, state);
  }
  // a key not drawn last frame may be another entity's by now: its beam starts
  // afresh. QSS joins it to the old one's end, across the map.
  if (time - state.at > frametime + 0.001) {
    for (let i = 0; i < state.tail.length; i++) setTail(state, i, -1);
    state.dist.fill(0);
  }
  state.at = time;
  drawTrail(head, state, start, end, frametime, time, lightKey);
  return true;
}

/** `head`'s chain from `start` to `end`, going on from where `state` left off */
function drawTrail(
  head: ParticleType,
  state: TrailState,
  start: Float32Array,
  end: Float32Array,
  frametime: number,
  time: number,
  lightKey: number,
): void {
  const owed = state.owed;
  const p = particles;
  for (let j = 0; j < 3; j++) _trailDir[j] = end[j] - start[j];
  const length = Math.hypot(_trailDir[0], _trailDir[1], _trailDir[2]);
  if (length > 0) {
    for (let j = 0; j < 3; j++) _trailDir[j] /= length;
  }
  // a trail's spread is along the world's axes, its orgadd and veladd along it
  setFrame(null, 0);
  az = 1;
  fx = _trailDir[0];
  fy = _trailDir[1];
  fz = _trailDir[2];

  let mask: number | null = null;
  let i = 0;
  // QSS hands a `nostate` link's lack of state to all that follow it
  let stateless = false;
  // an `inwater` that leads back up the chain would never end (QSS overflows
  // its stack), so the trail is bounded too
  for (
    let t = switchInWater(head, start);
    t !== null && i < maxLinks();
    t = switchInWater(nextType(t), start), i++
  ) {
    stateless ||= t.noState;
    if (loadedWorld !== null && checksContents(t)) {
      mask ??= contentsMask(loadedWorld, start);
      if (wrongContents(t, mask)) continue;
    }
    effectSpawned(start, t, time, lightKey);
    if (t.decal || (t.beam && r_part_beams.value <= 0)) continue;
    // a type that waits, keeps no state or lives one frame goes on from
    // nothing each time: no distance come, no spacing owed, no beam to join
    const fresh = stateless || t.spawnTime !== 0 || t.die === 0;
    if (t.spawnTime !== 0 && !stateless) {
      if ((state.wait[i] ?? 0) > time) continue;
      state.wait[i] = time + t.spawnTime;
    }
    if (t.spawnChance < 1 && t.spawnChance < Math.random()) continue;

    let count = 0;
    let step = 0;
    if (t.countSpacing > 0) {
      step = t.countSpacing / density();
      if (t.countExtra !== 0) step = length / (t.countExtra + length / step);
      const pending = (fresh ? 0 : owed[i] ?? 0) + length;
      if (pending > 0 && step > 0) count = Math.ceil(pending / step);
      // at density 0 the step is infinite, and nothing is owed
      owed[i] = count > 0 ? pending - count * step : 0;
      if (count === 0 && Number.isFinite(step)) owed[i] = pending;
    } else {
      const due = t.count * density() * frametime + t.countExtra +
        (owed[i] ?? 0);
      count = Math.max(Math.floor(due), 0);
      owed[i] = due - count;
      if (count > 0) step = length / count;
    }
    if (t.averageOut && count > 0 && length > 0 && step > 0) {
      // even steps, with one particle more to reach the end
      const gaps = Math.max(Math.ceil(length / step - 1e-6), 1);
      step = length / gaps;
      count = gaps + 1;
    }
    let tail = fresh ? -1 : state.tail[i] ?? -1;
    let len = fresh ? 0 : state.dist[i] ?? 0;
    // what `countrand` has added to the places and to the spacing
    let ahead = 0;
    let longer = 0;
    if (t.spawnMode === SPIRAL || t.spawnMode === CIRCLE) acrossTrail();
    for (let k = 0; k < count; k++) {
      if (particles.count >= room()) break;
      len += step + longer;
      for (let j = 0; j < 3; j++) {
        _trailOrg[j] = start[j] + _trailDir[j] * (step * k + ahead);
      }
      const turns = Math.trunc(
        len * t.count / (t.spawnParam1 !== 0 ? t.spawnParam1 : 1),
      );
      const spread = !(t.noSpreadFirst && k === 0) &&
        !(t.noSpreadLast && k === count - 1);
      trailShape(t, len, step, (turns & 1) !== 0, spread);
      const colour = t.ciTracer && t.colorIndex >= 0 ?
        t.colorIndex + ((turns & 4) << 1) :
        t.colorIndex;
      spawnOne(_trailOrg, t, colour, time);
      pscriptEnterRunList(t, true);
      if (t.countRand !== 0) {
        const jitter = Math.random() / t.countRand;
        ahead += jitter;
        longer += jitter;
      }
      if (!t.beam) continue;
      const n = p.count - 1;
      p.beamDir.set(_trailDir, n * 3);
      p.beamS[n] = len;
      if (tail >= 0) linkBeam(tail, n);
      tail = n;
    }
    if (!fresh) state.dist[i] = len;
    if (t.beam) setTail(state, i, fresh ? -1 : tail);
  }
}

/** Forgets a trail's beam and what it owes, for the next to use its state */
function resetTrail(state: TrailState): void {
  for (let i = 0; i < state.tail.length; i++) setTail(state, i, -1);
  state.owed.fill(0);
  state.dist.fill(0);
  state.wait.fill(0);
}

/** `palette`: the type is not this colour's own, so the caller's colours it */
function findWeatherType(
  effect: "rain" | "snow",
  colour: number,
): { type: ParticleType | null; palette: boolean } {
  const id = colour * 2 + (effect === "snow" ? 1 : 0);
  let found = weatherTypes.get(id);
  if (found === undefined) {
    const own = pscriptFindParticleType(`te_${effect}_${colour}`);
    const type = own ?? pscriptFindParticleType(`te_${effect}`) ??
      pscriptFindParticleType("pe_default");
    found = { type, palette: own === null };
    weatherTypes.set(id, found);
  }
  return found;
}

/**
 * DarkPlaces rain or snow: `count` particles at random in the box. The type is
 * `te_<effect>_<colour>`, else `te_<effect>`, else `pe_default`, the latter
 * two coloured from the palette. With none loaded, nothing is spawned.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleWeather
 */
export function pscriptRunParticleWeather(
  world: Model | null,
  mins: Float32Array,
  maxs: Float32Array,
  dir: Float32Array,
  count: number,
  colour: number,
  effect: "rain" | "snow",
  time: number,
): void {
  sizePool();
  pscriptEnsureConfigs(world);
  const found = findWeatherType(effect, colour);
  const t = found.type;
  if (t === null) return;
  const palette = found.palette ? colour : -1;

  // QSS calls the effect once per particle: count * type.count of them
  const calls = count * t.count;
  _dir.set(dir);
  for (let i = 0; i < calls; i++) {
    if (particles.count >= room()) return;
    for (let j = 0; j < 3; j++) {
      _org[j] = mins[j] + Math.random() * (maxs[j] - mins[j]);
    }
    runEffect(_org, _dir, 1 / t.count, t, palette, time);
  }
}

function remove(n: number): void {
  const p = particles;
  const last = --p.count;
  // a beam breaks where a particle dies
  const before = p.beamPrev[n], after = p.beamNext[n];
  if (before >= 0) p.beamNext[before] = -1;
  if (after >= 0) p.beamPrev[after] = -1;
  const ended = tailOf[n];
  if (ended !== null) ended.tail[tailSlot[n]] = -1;
  const emitted = p.emitTrail[n];
  if (emitted !== null) resetTrail(emitted);
  if (n !== last) {
    const o = n * 3, lo = last * 3;
    for (let j = 0; j < 3; j++) {
      p.org[o + j] = p.org[lo + j];
      p.vel[o + j] = p.vel[lo + j];
      p.oldOrg[o + j] = p.oldOrg[lo + j];
    }
    for (let j = 0; j < 4; j++) p.rgba[n * 4 + j] = p.rgba[last * 4 + j];
    p.scale[n] = p.scale[last];
    p.die[n] = p.die[last];
    p.angle[n] = p.angle[last];
    p.spin[n] = p.spin[last];
    p.tex[n] = p.tex[last];
    p.type[n] = p.type[last];
    p.beamNext[n] = p.beamPrev[n] = -1;
    if (p.beamNext[last] >= 0) linkBeam(n, p.beamNext[last]);
    if (p.beamPrev[last] >= 0) linkBeam(p.beamPrev[last], n);
    for (let j = 0; j < 3; j++) p.beamDir[o + j] = p.beamDir[lo + j];
    p.beamS[n] = p.beamS[last];
    p.nextEmit[n] = p.nextEmit[last];
    p.emitTrail[n] = p.emitTrail[last];
    p.emitTrail[last] = emitted;
    tailOf[n] = tailOf[last];
    tailSlot[n] = tailSlot[last];
    const moved = tailOf[n];
    if (moved !== null) moved.tail[tailSlot[n]] = n;
  }
  tailOf[last] = null;
  p.type[last] = null;
}

const _trace = new Trace();
const _start = new Float32Array(3);
const _end = new Float32Array(3);
const _normal = new Float32Array(3);
let flurryTime = 0;

/** The brush entities of this frame, gathered by the first trace that asks */
const brushes: Entity[] = [];
let brushCount = -1;

function gatherBrushes(world: Model): void {
  brushCount = 0;
  for (let i = 0; i < clState.clNumvisedicts; i++) {
    const ent = clVisedicts[i];
    const model = ent?.model;
    if (model == null || model === world || model.type !== mod_brush) continue;
    brushes[brushCount++] = ent!;
  }
}

const _relStart = new Float32Array(3);
const _relEnd = new Float32Array(3);
/** The brush entity of the nearest hit, or null for the world */
let hitEntity: Entity | null = null;
/** Where the nearest hit of the last traceBrushes was */
const _hit = new Float32Array(3);

/** Traces `_start` to `_end` against `model` at `at`; the nearer fraction */
function traceModel(
  model: Model,
  at: ArrayLike<number>,
  best: number,
): number {
  for (let j = 0; j < 3; j++) {
    _relStart[j] = _start[j] - at[j];
    _relEnd[j] = _end[j] - at[j];
  }
  _trace.allsolid = true;
  _trace.startsolid = false;
  _trace.inopen = false;
  _trace.inwater = false;
  _trace.fraction = 1;
  _trace.endpos.set(_relEnd);
  const hull = model.hulls[0];
  hullRecursiveCheck(
    hull,
    hull.firstclipnode,
    0,
    1,
    _relStart,
    _relEnd,
    _trace,
    hullLogHooks,
  );
  if (_trace.fraction >= best) return best;
  for (let j = 0; j < 3; j++) _hit[j] = _trace.endpos[j] + at[j];
  _normal.set(_trace.plane.normal);
  return _trace.fraction;
}

/** Whether the segment's box meets the entity's */
function nearBrush(ent: Entity): boolean {
  const model = ent.model!;
  for (let j = 0; j < 3; j++) {
    const lo = Math.min(_start[j], _end[j]) - ent.origin[j];
    const hi = Math.max(_start[j], _end[j]) - ent.origin[j];
    if (lo > model.maxs[j] || hi < model.mins[j]) return false;
  }
  return true;
}

/**
 * Traces `_start` to `_end` against the world and the brush entities (which
 * don't turn, as in QSS), leaving the nearest hit in `_hit` and `_normal`.
 * @see Quakespasm-Spiked Quake/r_part_fte.c CL_TraceLine
 */
function traceBrushes(world: Model): boolean {
  if (brushCount < 0) gatherBrushes(world);
  let frac = traceModel(world, vec3Origin, 1);
  hitEntity = null;
  for (let i = 0; i < brushCount; i++) {
    const ent = brushes[i];
    if (!nearBrush(ent)) continue;
    const nearer = traceModel(ent.model!, ent.origin, frac);
    if (nearer < frac) {
      frac = nearer;
      hitEntity = ent;
    }
  }
  return frac < 1;
}

const _emitFrom = new Float32Array(3);
const _emitAt = new Float32Array(3);
const _emitVel = new Float32Array(3);

/** One of `head` where particle `n` is, going its way */
function emitBurst(
  n: number,
  head: ParticleType | undefined,
  time: number,
): void {
  if (head === undefined) return;
  for (let j = 0; j < 3; j++) {
    _emitAt[j] = particles.org[n * 3 + j];
    _emitVel[j] = particles.vel[n * 3 + j];
  }
  runEffect(_emitAt, _emitVel, 1, head, -1, time);
}

/**
 * What particle `n` emits as it moves from `_emitFrom`: a trail over the
 * move, or a burst every so often
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticleTypes
 */
function emitFrom(
  n: number,
  t: ParticleType,
  frametime: number,
  time: number,
): void {
  const head = types.get(t.emit!);
  if (head === undefined) return;
  const p = particles;
  if (t.emitTime < 0) {
    for (let j = 0; j < 3; j++) _emitAt[j] = p.org[n * 3 + j];
    const state = p.emitTrail[n] ??= {
      owed: [],
      tail: [],
      dist: [],
      wait: [],
      at: time,
    };
    drawTrail(head, state, _emitFrom, _emitAt, frametime, time, 0);
  } else if (p.nextEmit[n] < time) {
    p.nextEmit[n] = time + t.emitTime + Math.random() * t.emitRand;
    emitBurst(n, head, time);
  }
}

/** the next particle a full pool gives up */
let recycle = 0;

/**
 * Moves the particles on by `frametime`, and bounces or splashes those whose
 * type clips against the world and its brush entities.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticleTypes
 */
export function pscriptUpdateParticles(
  world: Model | null,
  frametime: number,
  time: number,
): void {
  // lowered or raised with particles live
  if (particles.capacity !== 0) sizePool();
  const p = particles;
  if (frametime <= 0) return;
  pscriptUpdateDecals(frametime, time);
  lessenStains(frametime);
  let traces = r_particle_tracelimit.value;
  const bounces = r_bouncysparks.value !== 0;
  // a full pool gives some up, so that new effects show
  if (p.count > 0 && p.count >= room()) {
    for (let i = 0; i < 256; i++) {
      if (recycle >= p.count) recycle = 0;
      p.die[recycle++] = -1;
    }
  }

  brushCount = -1;
  flurryTime -= frametime;
  const doFlurry = flurryTime < 0;
  if (doFlurry) flurryTime = 0.1 + Math.random() * 0.3;

  // backwards: remove() moves the last particle, already updated, down, and
  // splashes spawn past the end, to move from the next frame
  for (let n = p.count - 1; n >= 0; n--) {
    const t = p.type[n]!;
    const o = n * 3;
    if (p.die[n] < time) {
      // a type that lives one frame gets no update to emit in
      if (t.die === 0 && t.emit !== null && t.emitStart <= 0) {
        emitBurst(n, types.get(t.emit), time);
      }
      remove(n);
      continue;
    }

    const emits = t.emit !== null && t.die !== 0;
    if (emits) {
      for (let j = 0; j < 3; j++) _emitFrom[j] = p.org[o + j];
    }
    p.org[o] += p.vel[o] * frametime;
    p.org[o + 1] += p.vel[o + 1] * frametime;
    p.org[o + 2] += p.vel[o + 2] * frametime;
    p.vel[o + 2] -= t.gravity * frametime;
    for (let j = 0; j < 3; j++) {
      p.vel[o + j] *= 1 - t.friction[j] * frametime;
    }
    if (doFlurry && t.flurry !== 0) {
      p.vel[o] += crandom() * t.flurry;
      p.vel[o + 1] += crandom() * t.flurry;
    }
    // C divides by die; a type that lives one frame keeps its spawn colour
    if (t.rampMode !== "none" && t.die > 0) {
      applyRamp(t, p.die[n] - time, frametime, p.rgba, n * 4, p.scale, n);
    } else {
      // `time` is short of the particle's birth plus `rgbChangeTime`
      if (time < p.die[n] - t.die + t.rgbChangeTime) {
        p.rgba[n * 4] += t.rgbChange[0] * frametime;
        p.rgba[n * 4 + 1] += t.rgbChange[1] * frametime;
        p.rgba[n * 4 + 2] += t.rgbChange[2] * frametime;
      }
      p.rgba[n * 4 + 3] += t.alphaChange * frametime;
      p.scale[n] += t.scaleDelta * frametime;
    }
    p.angle[n] += p.spin[n] * frametime;
    if (emits) emitFrom(n, t, frametime, time);

    if (world === null) continue;
    // with r_stains 0, the default, particles fly as in QSS, which compiles
    // this out; FTE would still trace and remove them
    const stains = t.stainOnImpact !== 0 && r_stains.value > 0 &&
      r_bloodstains.value > 0;
    if (t.clipType === null || !bounces) {
      if (stains && movedToTrace(n)) stainsAway(world, n, t, traces-- > 0);
      continue;
    }

    // trace once the particle has moved far enough to be worth it
    if (t.clipBounce !== 0 && !movedToTrace(n)) continue;
    for (let j = 0; j < 3; j++) {
      _start[j] = p.oldOrg[o + j];
      _end[j] = p.org[o + j];
      p.oldOrg[o + j] = p.org[o + j];
    }
    // past the limit it moves on untraced, as in C
    if (traces-- <= 0 || !traceBrushes(world)) continue;
    if (stains) stainHit(world, n, 1);

    if (t.splat) {
      // as QSS, about where the particle got to, which may be past the surface
      // by more than the mark reaches; and a little bigger, "for some reason"
      const size = p.scale[n] * (1.5 + Math.random() * 0.5) * 0.5;
      for (let j = 0; j < 3; j++) _decalOrg[j] = p.org[o + j];
      _decalDir.set(_normal);
      cutMark(t, world, hitEntity, size, time, false);
      remove(n);
    } else if (t.clipBounce < 0) {
      remove(n);
    } else if (t.clipType === t.key) {
      const into = (p.vel[o] * _normal[0] + p.vel[o + 1] * _normal[1] +
        p.vel[o + 2] * _normal[2]) * -t.clipBounce;
      for (let j = 0; j < 3; j++) {
        p.vel[o + j] += into * _normal[j];
        p.org[o + j] = p.oldOrg[o + j] = _hit[j];
      }
    } else {
      const splash = types.get(t.clipType);
      if (t.clipBounce !== 0) {
        for (let j = 0; j < 3; j++) _dir[j] = _normal[j] * t.clipBounce;
      } else {
        const vx = p.vel[o], vy = p.vel[o + 1], vz = p.vel[o + 2];
        const len = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        for (let j = 0; j < 3; j++) _dir[j] = p.vel[o + j] / len;
      }
      remove(n);
      if (splash !== undefined && splash.count > 0) {
        // the effect's own traces would overwrite _hit
        _splash.set(_hit);
        runEffect(
          _splash,
          _dir,
          t.clipCount / splash.count,
          splash,
          -1,
          time,
        );
      }
    }
  }
}
