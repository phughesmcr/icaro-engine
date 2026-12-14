// Origin: FTEQW engine/client/snd_dma.c; FTEQW engine/client/snd_al.c
/**
 * The reverbs a client program sets up (`setup_reverb`) and picks per frame
 * (the fifth argument of `SetListener`): their properties and impulse
 * responses here, and the device's ConvolverNodes beside the master gain
 * (AudioReverbOut; platform/browser/audio/web_audio_reverb.ts).
 *
 * FTEQW takes the program's reverb as OpenAL's EAX reverb properties and
 * hands them to OpenAL's effects. Web Audio has no such effect, so each slot
 * becomes an impulse response that is made from the properties and plays
 * through a ConvolverNode. Deviations, all of them approximations:
 * - Used: `flGain`, `flDecayTime`, `flDecayHFRatio`, `flDensity`,
 *   `flReflectionsGain`, `flReflectionsDelay`, `flLateReverbGain` and
 *   `flLateReverbDelay`. The rest (diffusion, the low-frequency and air
 *   absorption terms, pans, echo, modulation, `iDecayHFLimit`) is read and
 *   kept, but no impulse response is shaped by it.
 * - The response is cut at `REVERB_MAX_SECONDS`, as a long one costs a
 *   ConvolverNode much on a slow device.
 * - The wet level is capped, so a preset made for OpenAL's gain model cannot
 *   drown the dry sound.
 * - Slot 1 starts as FTEQW's underwater preset, but nothing selects it here:
 *   the engine's underwater filter does that job. A program can pick it.
 *
 * @module
 */

import { sOutputDevice } from "./output.ts";

/** The most slots a program can set up (FTEQW's S_UpdateReverb) */
export const REVERB_MAX_SLOTS = 1024;
/** The longest impulse response made, in seconds */
export const REVERB_MAX_SECONDS = 3;

/**
 * Floats in the properties struct, and so its size in bytes over four
 * @see FTEQW engine/client/sound.h struct reverbproperties_s
 */
export const REVERB_FLOATS = 27;

/** The fields of the properties that are used, by index in the struct */
const FL_DENSITY = 0;
const FL_GAIN = 2;
const FL_DECAY_TIME = 5;
const FL_DECAY_HF_RATIO = 6;
const FL_REFLECTIONS_GAIN = 8;
const FL_REFLECTIONS_DELAY = 9;
const FL_LATE_GAIN = 13;
const FL_LATE_DELAY = 14;

/**
 * FTEQW's REVERB_PRESET_UNDERWATER, the properties of slot 1
 * @see FTEQW engine/client/sound.h REVERB_PRESET_UNDERWATER
 */
const UNDERWATER = [
  0.3645,
  1,
  0.3162,
  0.01,
  1,
  1.49,
  0.1,
  1,
  0.5963,
  0.007,
  0,
  0,
  0,
  7.0795,
  0.011,
  0,
  0,
  0,
  0.25,
  0,
  1.18,
  0.348,
  0.9943,
  5000,
  250,
  0,
  1,
];

/**
 * Reads the properties a program wrote: up to `size` bytes, taken as the
 * struct's floats, with zeros after them (so a short struct is what FTEQW
 * gets, as it zeroes the rest).
 * @see FTEQW engine/client/snd_dma.c S_UpdateReverb
 */
export function sReverbParse(bytes: Uint8Array, size: number): Float32Array {
  const props = new Float32Array(REVERB_FLOATS);
  const n = Math.min(size, REVERB_FLOATS * 4, bytes.length);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n);
  for (let i = 0; i < n >> 2; i++) {
    // the last is an int in the struct
    props[i] = i === 26 ?
      view.getInt32(i * 4, true) :
      view.getFloat32(i * 4, true);
    if (!Number.isFinite(props[i])) props[i] = 0;
  }
  return props;
}

/** True if the properties would make any sound: no decay or gain is none */
export function sReverbAudible(props: Float32Array): boolean {
  return props[FL_DECAY_TIME] > 0 && props[FL_GAIN] > 0 &&
    (props[FL_LATE_GAIN] > 0 || props[FL_REFLECTIONS_GAIN] > 0);
}

/** A xorshift32 generator: the same impulse response on every platform */
function sReverbRandom(seed: number): () => number {
  let x = seed | 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function sClamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Makes the left and right impulse responses of properties at a rate: a few
 * early reflections, then noise that dies away over the decay time, with the
 * high frequencies dying sooner when the decay's high-frequency ratio is
 * under 1. Made from `+ - * /`, comparisons and integer hashing only.
 */
export function sReverbImpulse(
  props: Float32Array,
  rate: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const decay = sClamp(props[FL_DECAY_TIME], 0.05, 20);
  const reflDelay = sClamp(props[FL_REFLECTIONS_DELAY], 0, 0.3);
  const lateDelay = sClamp(props[FL_LATE_DELAY], 0, 0.1);
  const lateStart = reflDelay + lateDelay;
  const seconds = Math.min(REVERB_MAX_SECONDS, lateStart + decay);
  const frames = Math.max(1, Math.floor(seconds * rate));
  const density = sClamp(props[FL_DENSITY], 0.05, 1);
  const hf = sClamp(props[FL_DECAY_HF_RATIO], 0.1, 2);
  const gain = sClamp(props[FL_GAIN], 0, 10);
  const lateScale = Math.min(gain * sClamp(props[FL_LATE_GAIN], 0, 10), 1) *
    0.5;
  const earlyScale =
    Math.min(gain * sClamp(props[FL_REFLECTIONS_GAIN], 0, 10), 1) * 0.5;

  const out: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [
    new Float32Array(frames),
    new Float32Array(frames),
  ];

  for (let side = 0; side < 2; side++) {
    const ir = out[side];
    const random = sReverbRandom(0x9e3779b1 * (side + 1));

    // the late tail: noise under an envelope, to unit energy
    const first = Math.min(frames, Math.floor(lateStart * rate));
    let energy = 0;
    let lp = 0;
    for (let i = first; i < frames; i++) {
      const t = (i - first) / rate;
      const env = Math.exp(-6.908 * t / decay);
      // a lower ratio closes the filter as the tail goes on
      const alpha = hf >= 1 ?
        1 :
        Math.max(0.05, 1 - (1 - hf) * Math.min(1, 2 * t / decay));
      // a sparse tail for a low density
      const noise = random() < density ? (random() * 2 - 1) / density : 0;
      lp += alpha * (noise - lp);
      const v = lp * env;
      ir[i] = v;
      energy += v * v;
    }
    if (energy > 0) {
      const norm = lateScale / Math.sqrt(energy);
      for (let i = first; i < frames; i++) ir[i] *= norm;
    }

    // the early reflections, a little apart on each side
    const spread = side === 0 ? 1 : 1.13;
    for (let k = 0; k < 4; k++) {
      const at = Math.floor(
        (reflDelay + k * 0.0057 * spread) * rate,
      );
      if (at < frames) ir[at] += earlyScale * (k & 1 ? -1 : 1) * (1 - k * 0.2);
    }

    // the cut must not click
    const fade = Math.min(frames, Math.floor(0.05 * rate));
    for (let i = 0; i < fade; i++) ir[frames - 1 - i] *= i / fade;
  }
  return out;
}

/** The slots a program set up: their properties and how often they changed */
const slots = new Map<number, { props: Float32Array; version: number }>();
/** The slot that is heard, 0 for none */
let picked = 0;
/** What slot 0 passes the device */
const noProps = new Float32Array(REVERB_FLOATS);

function sReverbDefaults(): void {
  slots.clear();
  slots.set(1, { props: new Float32Array(UNDERWATER), version: 0 });
}
sReverbDefaults();

/**
 * Sets a slot's properties from bytes a program wrote, or clears it (null).
 * Returns false for a slot out of range.
 * @see FTEQW engine/client/snd_dma.c S_UpdateReverb
 */
export function sReverbSetup(
  slot: number,
  bytes: Uint8Array | null,
  size: number,
): boolean {
  if (!(slot >= 0 && slot < REVERB_MAX_SLOTS) || slot !== Math.floor(slot)) {
    return false;
  }
  const props = bytes === null ?
    new Float32Array(REVERB_FLOATS) :
    sReverbParse(bytes, size);
  const old = slots.get(slot);
  if (old !== undefined) {
    let same = true;
    for (let i = 0; i < REVERB_FLOATS; i++) {
      if (old.props[i] !== props[i]) same = false;
    }
    if (same) return true;
    old.props = props;
    old.version++;
  } else {
    slots.set(slot, { props, version: 1 });
  }
  return true;
}

/**
 * Picks the slot that is heard, 0 for none (the SetListener's reverb type),
 * and has the device fade to it (AudioReverbOut). Called every frame, so the
 * device does nothing when the pick is the same and its graph is up.
 * @see FTEQW engine/client/snd_al.c OpenAL_SetEnvironmentReverb
 */
export function sReverbSelect(slot: number): void {
  const device = sOutputDevice();
  if (device === null) {
    picked = 0;
    return;
  }

  const entry = slot > 0 && slot < REVERB_MAX_SLOTS ?
    slots.get(Math.floor(slot)) :
    undefined;
  if (entry !== undefined && sReverbAudible(entry.props)) {
    picked = Math.floor(slot);
    device.reverb.select(picked, entry.version, entry.props, sReverbImpulse);
  } else {
    picked = 0;
    device.reverb.select(0, 0, noProps, sReverbImpulse);
  }
}

/** The slot that is picked, 0 for none */
export function sReverbPicked(): number {
  return picked;
}

/** Forgets a program's slots and drops its reverbs (a program unloading) */
export function sReverbClear(): void {
  const device = sOutputDevice();
  if (device !== null) device.reverb.clear();
  picked = 0;
  sReverbDefaults();
}
