// Origin: Quakespasm-Spiked Quake/r_part_fte.c
/** The particle type of scripted particles, shared by its two parsers. */

/**
 * QSS's own contents bits, for what an effect may spawn in
 * @see Quakespasm-Spiked Quake/r_part_fte.c FTECONTENTS_FLUID
 */
export const FTECONTENTS_EMPTY = 0;
export const FTECONTENTS_SOLID = 1;
export const FTECONTENTS_WATER = 2;
export const FTECONTENTS_SLIME = 4;
export const FTECONTENTS_LAVA = 8;
export const FTECONTENTS_SKY = 16;
export const FTECONTENTS_PLAYERCLIP = 0;
export const FTECONTENTS_FLUID = FTECONTENTS_WATER | FTECONTENTS_SLIME |
  FTECONTENTS_LAVA | FTECONTENTS_SKY;

/**
 * QSS's blend modes, by the GL factors in the comments
 * @see Quakespasm-Spiked Quake/r_part_fte.c blendmode_t
 */
export type ParticleBlend =
  | "blend" // source alpha, one minus it
  | "blendcolour" // source colour, one minus it
  | "adda" // source alpha, one
  | "addc" // source colour, one
  | "subtract" // source alpha, one minus source colour
  | "invmoda" // zero, one minus source alpha
  | "invmodc" // zero, one minus source colour
  | "premul"; // one, one minus source alpha

/**
 * How a particle follows its type's ramp over `die`: not at all, taking the
 * nearest step, blending between steps, or adding the step's values a second.
 * @see Quakespasm-Spiked Quake/r_part_fte.c part_type_t.rampmode
 */
type RampMode = "none" | "nearest" | "lerp" | "delta";

/**
 * One of the sounds a type picks from when it spawns
 * @see Quakespasm-Spiked Quake/r_part_fte.c partsounds_t
 */
export interface ParticleSound {
  name: string;
  volume: number;
  attenuation: number;
  /** its share of the pick */
  weight: number;
}

/** Numbers a ramp step takes in `ParticleType.ramp`: r, g, b, alpha, scale */
export const RAMP_STRIDE = 5;

/**
 * Names older configs and engines use
 * @see Quakespasm-Spiked Quake/r_part_fte.c legacynames
 */
export const LEGACY_NAMES = new Map([
  ["t_rocket", "tr_rocket"],
  ["t_grenade", "tr_grenade"],
  ["t_gib", "tr_blood"],
  ["te_plasma", "te_tei_plasmahit"],
  ["te_smoke", "te_tei_smoke"],
]);

type ParticleShape =
  | "normal"
  | "spark"
  | "sparkfan"
  | "texturedspark"
  | "invisible";

/**
 * One particle type: an `r_part` block, or an effectinfo `effect` block.
 * @see Quakespasm-Spiked Quake/r_part_fte.c part_type_t
 */
export class ParticleType {
  /** the config that defines it, "" for none */
  readonly config: string;
  readonly name: string;
  /**
   * What a free particle draws as: a billboard, a line behind it, a triangle
   * from it, a streak along its velocity, or nothing
   * @see Quakespasm-Spiked Quake/r_part_fte.c plooks_t.type
   */
  shape: ParticleShape = "normal";
  /** a key named its type, so none is worked out */
  typeSet = false;
  /** a strip from each particle to the next of its spawn or trail */
  beam = false;
  /** lies flat in the world (FTE's "udecal"), else faces the view */
  flat = false;
  /** marks the surfaces where it spawns (FTE's "cdecal") */
  decal = false;
  /** how much a surface with this effect emits */
  rainFrequency = 1;
  /** leaves a decal where it hits, if its bounce clips (DP's blood) */
  splat = false;
  blend: ParticleBlend = "blend";
  /** 1 multiplies the colour by its alpha, 2 also zeroes the alpha: adds */
  premul: 0 | 1 | 2 = 0;
  /** the image it is drawn with, or "" */
  texture = "";
  /** drawn with unfiltered texels */
  nearest = false;
  /** the picture's rectangle: s1,t1 at the first corner */
  s1 = 0;
  t1 = 0;
  s2 = 1;
  t2 = 1;
  /**
   * `texCount` pictures, `texStride` apart in s, one picked per particle. Past
   * s=1 they go on from the next row, a stride further down.
   */
  texCount = 1;
  texStride = 0;
  readonly rgb = new Float32Array([0, 0, 0]);
  alpha = 1;
  alphaChange = 1;
  alphaDelta = false;
  alphaRand = 0;
  colorIndex = -1;
  colorRand = 0;
  scale = 0;
  scaleRand = 0;
  scaleFactor = 0;
  stretch = 0.05;
  minStretch = 0;
  die = 0;
  randDie = 0;
  count = 0;
  countRand = 0;
  countExtra = 0;
  /** `count` is per frame where the effect spawns at a point */
  perFrame = false;
  /** the odds that a spawn happens at all */
  spawnChance = 1;
  /** how long a trail or a model's effect waits before it spawns again */
  spawnTime = 0;
  /** nothing is carried from one spawn to the next, and `spawnTime` is off */
  noState = false;
  /** a trail's last particle is put on its end */
  averageOut = false;
  /** a trail's first, or last, particle takes no spread */
  noSpreadFirst = false;
  noSpreadLast = false;
  /** a trail's palette colour goes by turns, as id's tracers do */
  ciTracer = false;
  /** units a trail travels per particle; 0 spawns trails by time */
  countSpacing = 0;
  velAdd = 0;
  randomVelAdd = 0;
  orgAdd = 0;
  randomOrgAdd = 0;
  /** 0 box, 1 circle, 2 ball, 3 spaced evenly round a circle */
  spawnMode = 0;
  /** turns mode 3's circle by this many times, unless 0 */
  spawnParam1 = 0;
  spawnParam2 = 0;
  spawnVel = 0;
  spawnVelVert = 0;
  areaSpread = 0;
  areaSpreadVert = 0;
  readonly orgBias = new Float32Array(3);
  readonly velBias = new Float32Array(3);
  readonly orgWRand = new Float32Array(3);
  readonly velWRand = new Float32Array(3);
  readonly friction = new Float32Array(3);
  gravity = 0;
  flurry = 0;
  clipBounce = 0.8;
  clipCount = 1;
  /** the type this one turns into where it hits the world, or itself */
  clipType: string | null = null;
  /**
   * The `stains` key: scales the stain a particle leaves where it hits; a
   * negative one stains with the particle's own colour.
   * @see FTEQW engine/client/p_script.c part_type_t.stainonimpact
   */
  stainOnImpact = 0;
  /** `spawnstain`'s radius, and what it adds to the light's multiplier a unit */
  stainRadius = 0;
  readonly stainRgb = new Float32Array(3);
  notUnderwater = false;
  /** the contents the two flags look for, `FTECONTENTS_*` bits */
  fluidMask = FTECONTENTS_FLUID;
  /** the type each particle emits as it goes, by key */
  emit: string | null = null;
  /** seconds between its bursts; below 0, a trail along each move */
  emitTime = 0;
  emitRand = 0;
  /** seconds from the spawn to the first burst */
  emitStart = 0;
  /** spawns only in the contents of `fluidMask` */
  underwaterOnly = false;
  /** how far the colour may be from `rgb` at the spawn */
  readonly rgbRand = new Float32Array(3);
  /** per channel: 1 takes `rgbRand` by one random for all, 0 by its own */
  readonly rgbRandSync = new Float32Array(3);
  /** added to the colour each second, for the first `rgbChangeTime` */
  readonly rgbChange = new Float32Array(3);
  rgbChangeTime = 0;
  scaleDelta = 0;
  rampMode: RampMode = "none";
  /** the steps, `RAMP_STRIDE` numbers each */
  readonly ramp: number[] = [];
  /** radians: the angle at spawn, and the turn per second */
  spinStart = -Math.PI;
  spinStartRand = 2 * Math.PI;
  spin = 0;
  spinRand = 0;
  /** one of them plays at each spawn */
  readonly sounds: ParticleSound[] = [];
  /** a dynamic light at each spawn, none while the radius is 0 */
  lightRadius = 0;
  /** added to it, flickering */
  lightRadiusRand = 0;
  lightDecay = 0;
  lightTime = 0;
  readonly lightColor = new Float32Array([1, 1, 1]);
  /** the next type of the same effect, spawned along with this one */
  next: ParticleType | null = null;
  /** `assoc`: a type of this name takes the place of `next` */
  assoc: string | null = null;
  /** `inwater`: the type of this name an effect starts from in a liquid */
  inWater: string | null = null;

  /** "config.name", the key it is stored and referred to by */
  readonly key: string;
  /** a beam given `beamtexstep`; the others take 1/128 */
  beamTexStep = false;
  /** the renderer's index for its texture and blending, or -1 */
  look = -1;
  /** it is in `runList` */
  running = false;
  /** the renderer's: how many it draws this frame, then where its next goes */
  draws = 0;
  /** from a config loaded only because a name asked for it */
  weak = false;

  constructor(config: string, name: string) {
    this.config = config;
    this.name = name;
    this.key = config + "." + name;
  }
}

/**
 * Colour and alpha at `c` of `rgba`, and the size at `n` of `scale`, from the
 * type's ramp, a step for each part of its `die`. `left` is the time to live.
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_DrawParticleTypes
 */
export function applyRamp(
  t: ParticleType,
  left: number,
  frametime: number,
  rgba: Float32Array,
  c: number,
  scale: Float32Array,
  n: number,
): void {
  const ramp = t.ramp;
  const steps = ramp.length / RAMP_STRIDE;
  const at = steps * (t.die - left) / t.die;
  const step = Math.max(0, Math.min(Math.trunc(at), steps - 1));
  const r = step * RAMP_STRIDE;
  if (t.rampMode === "nearest") {
    for (let i = 0; i < 4; i++) rgba[c + i] = ramp[r + i];
    scale[n] = ramp[r + 4];
  } else if (t.rampMode === "lerp") {
    // as C, past the last step the fraction runs on, with both ends the last
    const next = Math.min(step + 1, steps - 1) * RAMP_STRIDE;
    const frac = at - step;
    for (let i = 0; i < 4; i++) {
      rgba[c + i] = ramp[r + i] + (ramp[next + i] - ramp[r + i]) * frac;
    }
    scale[n] = ramp[r + 4] + (ramp[next + 4] - ramp[r + 4]) * frac;
  } else {
    for (let i = 0; i < 3; i++) rgba[c + i] += frametime * ramp[r + i];
    rgba[c + 3] -= frametime * ramp[r + 3];
    scale[n] += frametime * ramp[r + 4];
  }
}

/**
 * Adds to the colour at `at` what one particle of `t` has of its own at the
 * spawn: its random part and `age` seconds of its change
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
export function addColourVariation(
  t: ParticleType,
  age: number,
  rgba: Float32Array,
  at: number,
): void {
  const shade = Math.random();
  for (let j = 0; j < 3; j++) {
    const range = t.rgbRand[j], sync = t.rgbRandSync[j];
    let own = shade;
    if (range !== 0 && sync !== 1) {
      own = shade * sync + Math.random() * (1 - sync);
    }
    rgba[at + j] += own * range + t.rgbChange[j] * age;
  }
}

/**
 * The types with something to draw, in the order they are drawn in
 * @see Quakespasm-Spiked Quake/r_part_fte.c part_run_list
 */
export const runList: ParticleType[] = [];

/**
 * Puts a type that isn't in the run list at its head, as for a trail or a
 * decal, or second, as for a spawn at a point
 * @see Quakespasm-Spiked Quake/r_part_fte.c PScript_RunParticleEffectState
 */
export function pscriptEnterRunList(t: ParticleType, atHead: boolean): void {
  if (t.running) return;
  t.running = true;
  runList.push(t);
  const at = atHead ? 0 : Math.min(1, runList.length - 1);
  for (let i = runList.length - 1; i > at; i--) runList[i] = runList[i - 1];
  runList[at] = t;
}

export function pscriptClearRunList(): void {
  for (let i = 0; i < runList.length; i++) runList[i].running = false;
  runList.length = 0;
}
