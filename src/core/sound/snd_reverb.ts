// Origin: FTEQW engine/client/snd_dma.c; FTEQW engine/client/snd_al.c
/**
 * The reverbs a client program sets up (`setup_reverb`) and picks per frame
 * (the fifth argument of `SetListener`), as ConvolverNodes beside the master
 * gain.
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

import { type SoundNodes, sOutputNodes } from "./snd_dma.ts";

/** The most slots a program can set up (FTEQW's S_UpdateReverb) */
export const REVERB_MAX_SLOTS = 1024;
/** The longest impulse response made, in seconds */
export const REVERB_MAX_SECONDS = 3;
/** The slots whose convolvers are kept at once, the picked one included */
const REVERB_MAX_LIVE = 4;
/** Seconds a switch between slots takes */
const REVERB_FADE = 0.15;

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

/** What one slot has in the graph */
interface Tap {
  convolver: ConvolverNode;
  wet: GainNode;
  /** the slot's modification count when the response was made */
  version: number;
  /** the context time it stopped being the pick, or -1 while it is */
  leftAt: number;
}

/** The slots a program set up: their properties and how often they changed */
const slots = new Map<number, { props: Float32Array; version: number }>();
/** The taps in the graph, by slot, with the one picked last */
const taps = new Map<number, Tap>();
let tapsFor: SoundNodes | null = null;
let picked = 0;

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

/** Takes a tap out of the graph */
function sReverbDrop(slot: number): void {
  const tap = taps.get(slot);
  if (tap === undefined) return;
  taps.delete(slot);
  tap.wet.disconnect();
  tap.convolver.disconnect();
}

/** Makes a slot's tap, and connects it beside the master gain */
function sReverbTap(
  nodes: SoundNodes,
  slot: number,
  version: number,
  props: Float32Array,
): Tap {
  const { context, masterGain } = nodes;
  const [left, right] = sReverbImpulse(props, context.sampleRate);
  const buffer = context.createBuffer(2, left.length, context.sampleRate);
  buffer.copyToChannel(left, 0);
  buffer.copyToChannel(right, 1);
  const convolver = context.createConvolver();
  convolver.normalize = false;
  convolver.buffer = buffer;
  const wet = context.createGain();
  wet.gain.value = 0;
  masterGain.connect(convolver);
  convolver.connect(wet);
  wet.connect(context.destination);
  const tap = { convolver, wet, version, leftAt: -1 };
  taps.set(slot, tap);
  return tap;
}

/**
 * Picks the slot that is heard, 0 for none (the SetListener's reverb type),
 * and fades to it. Called every frame, so it does nothing when the pick is
 * the same and its graph is up.
 * @see FTEQW engine/client/snd_al.c OpenAL_SetEnvironmentReverb
 */
export function sReverbSelect(slot: number): void {
  const nodes = sOutputNodes();
  if (nodes === null) {
    picked = 0;
    return;
  }
  if (tapsFor !== nodes) {
    // sound restarted: the old graph went with its context
    taps.clear();
    tapsFor = nodes;
  }

  const now = nodes.context.currentTime;
  // the ones faded out are taken out of the graph, as a convolver costs
  // while it runs
  for (const [slotNumber, tap] of taps) {
    if (tap.leftAt >= 0 && now - tap.leftAt > REVERB_FADE * 4) {
      sReverbDrop(slotNumber);
    }
  }

  const entry = slot > 0 && slot < REVERB_MAX_SLOTS ?
    slots.get(Math.floor(slot)) :
    undefined;
  const want = entry !== undefined && sReverbAudible(entry.props) ?
    Math.floor(slot) :
    0;
  if (want === picked) {
    if (want === 0 || entry === undefined) return;
  } else if (picked !== 0) {
    const old = taps.get(picked);
    if (old !== undefined) {
      old.wet.gain.setTargetAtTime(0, now, REVERB_FADE / 3);
      old.leftAt = now;
    }
  }
  picked = want;
  if (want === 0 || entry === undefined) return;

  let tap = taps.get(want);
  if (tap !== undefined && tap.version !== entry.version) {
    // its properties changed: a new response, as a convolver's can't be swapped
    sReverbDrop(want);
    tap = undefined;
  }
  if (tap === undefined) {
    // keep few: drop the others
    for (const slotNumber of [...taps.keys()]) {
      if (taps.size < REVERB_MAX_LIVE) break;
      if (slotNumber !== want) sReverbDrop(slotNumber);
    }
    tap = sReverbTap(nodes, want, entry.version, entry.props);
  } else {
    // a gain-node reset (the underwater filter's) drops the input; this
    // joins it again, and does nothing if it is joined
    nodes.masterGain.connect(tap.convolver);
  }
  tap.leftAt = -1;
  tap.wet.gain.setTargetAtTime(1, now, REVERB_FADE / 3);
}

/** The slot that is picked, 0 for none */
export function sReverbPicked(): number {
  return picked;
}

/** Forgets a program's slots and drops its taps (a program unloading) */
export function sReverbClear(): void {
  for (const slot of [...taps.keys()]) sReverbDrop(slot);
  picked = 0;
  sReverbDefaults();
}
