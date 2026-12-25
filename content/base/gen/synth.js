// A small synthesiser for the base's sounds (web-only tooling): tones, noise,
// envelopes and one-pole filters, summed into 11,025 Hz mono 8-bit clips. A
// clip is a plain object (content/base/sound/*.json), so the sounds are small text
// descriptions and every number in them is readable.
//
// Like raster.js it uses only + - * / and comparisons (and floor, round, abs,
// min, max, which are exact): no sin, cos, pow, exp or sqrt, whose results may
// differ between platforms and V8 versions, so the pak's SHA-256 holds
// everywhere. The sine is a polynomial and the noise is an integer hash.
//
// A clip:
//   duration  seconds
//   loop      true for a looping sound: every layer then spans the clip, a
//             layer's frequencies, tremolo and vibrato are snapped to whole
//             cycles per clip, noise and filters run round twice, so the
//             end joins the start with no click (loopstart is 0)
//   peak      the loudest sample, 0 to 1 (default 0.9)
//   echo      { delay, gain, count }: repeats of the mix, each gain times
//             quieter than the last (not with loop)
//   layers    an array of
//     wave      "sine" | "triangle" | "square" | "saw" | "noise"
//     freq      Hz, or [from, to] for a sweep (not with loop); ignored by noise
//     sweep     "fast": a sweep that moves most at the start
//     duty      the high part of a square, 0 to 1 (default 0.5)
//     start, length   seconds into the clip (default 0 and the rest)
//     gain      default 1
//     env       [[t, v], ...]: levels 0 to 1 at t, 0 to 1 over the layer
//               (default flat 1); curve 2 or 3 squares or cubes the level
//     lowpass, highpass   cutoff Hz, or [from, to] (not with loop)
//     tremolo   { rate, depth, phase }: the level swings by depth, 0 to 1
//     vibrato   { rate, depth }: the frequency swings by depth Hz
//     seed      the noise's seed (default: the layer's number)

import { Hash2 } from "./raster.js";
import { WAV_RATE } from "../../../tools/formats/wav.ts";

const TWO_PI = 6.283185307179586;

/**
 * The sine of a phase measured in cycles (1 is a full turn), for any real
 * phase: a parabola, corrected so that it is within 0.1% of the sine.
 */
export function Synth_Sine(cycles) {
  const t = cycles - Math.floor(cycles);
  let y;
  if (t < 0.5) {
    y = 16 * t * (0.5 - t);
  } else {
    const u = t - 0.5;
    y = -16 * u * (0.5 - u);
  }
  const a = y < 0 ? -y : y;
  return 0.775 * y + 0.225 * y * a;
}

/** One sample of a waveform at phase ph (cycles, 0 to 1 within a turn) */
function wave(kind, ph, duty) {
  switch (kind) {
    case "sine":
      return Synth_Sine(ph);
    case "triangle":
      return ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph;
    case "square":
      return ph < duty ? 1 : -1;
    default: // "saw"
      return 2 * ph - 1;
  }
}

const WAVES = ["sine", "triangle", "square", "saw", "noise"];

function fail(name, message) {
  throw new Error("Synth: " + name + ": " + message);
}

function number(name, what, v, fallback) {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || Number.isFinite(v) === false) {
    fail(name, what + " must be a number");
  }
  return v;
}

/** A number, or a [from, to] pair, as { from, to } (to is from for a number) */
function range(name, what, v, loop) {
  if (typeof v === "number") return { from: v, to: v };
  if (
    Array.isArray(v) && v.length === 2 && typeof v[0] === "number" &&
    typeof v[1] === "number"
  ) {
    if (loop) fail(name, what + " can't sweep in a loop");
    return { from: v[0], to: v[1] };
  }
  return fail(name, what + " must be a number or [from, to]");
}

/** Whole cycles per clip nearest to rate Hz (at least one), as Hz */
function snap(rate, duration) {
  const cycles = Math.max(1, Math.round(rate * duration));
  return cycles / duration;
}

/** The level of an envelope's points at u (0 to 1) */
function envelope(points, u) {
  const last = points.length - 1;
  if (u <= points[0][0]) return points[0][1];
  if (u >= points[last][0]) return points[last][1];
  for (let i = 1; i <= last; i++) {
    const t1 = points[i][0];
    if (u <= t1) {
      const t0 = points[i - 1][0];
      const f = t1 > t0 ? (u - t0) / (t1 - t0) : 1;
      return points[i - 1][1] + (points[i][1] - points[i - 1][1]) * f;
    }
  }
  return points[last][1];
}

/** Renders one layer into mix (Float64Array), adding to it */
function Layer_Render(name, layer, mix, clip) {
  const rate = WAV_RATE;
  const loop = clip.loop === true;
  const duration = clip.duration;

  const kind = layer.wave;
  if (WAVES.includes(kind) === false) fail(name, "unknown wave " + kind);
  const start = number(name, "start", layer.start, 0);
  const length = number(name, "length", layer.length, duration - start);
  if (loop && (start !== 0 || length !== duration)) {
    fail(name, "a layer of a loop spans the whole clip");
  }
  if (start < 0 || length <= 0 || start + length > duration + 1e-9) {
    fail(name, "a layer must lie within the clip");
  }
  const first = Math.round(start * rate);
  const count = Math.min(Math.round(length * rate), mix.length - first);
  const gain = number(name, "gain", layer.gain, 1);
  const duty = number(name, "duty", layer.duty, 0.5);
  const seed = number(name, "seed", layer.seed, 0);

  let freq = { from: 0, to: 0 };
  if (kind !== "noise") {
    freq = range(name, "freq", layer.freq, loop);
    if (loop) {
      const f = snap(freq.from, duration);
      freq = { from: f, to: f };
    }
  }
  const fast = layer.sweep === "fast";

  const points = layer.env === undefined ? [[0, 1], [1, 1]] : layer.env;
  if (
    Array.isArray(points) === false || points.length < 2 ||
    points.some((p) =>
      Array.isArray(p) === false || p.length !== 2 ||
      typeof p[0] !== "number" || typeof p[1] !== "number"
    )
  ) {
    fail(name, "env must be a list of [t, level] pairs");
  }
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] < points[i - 1][0]) fail(name, "env times must rise");
  }
  const curve = number(name, "curve", layer.curve, 1);
  if (curve !== 1 && curve !== 2 && curve !== 3) {
    fail(name, "curve must be 1, 2 or 3");
  }

  const lp = layer.lowpass === undefined ?
    null :
    range(name, "lowpass", layer.lowpass, loop);
  const hp = layer.highpass === undefined ?
    null :
    range(name, "highpass", layer.highpass, loop);

  let tremRate = 0, tremDepth = 0, tremPhase = 0;
  if (layer.tremolo !== undefined) {
    tremRate = number(name, "tremolo.rate", layer.tremolo.rate, 0);
    tremDepth = number(name, "tremolo.depth", layer.tremolo.depth, 0);
    tremPhase = number(name, "tremolo.phase", layer.tremolo.phase, 0);
    if (loop) tremRate = snap(tremRate, duration);
  }
  let vibRate = 0, vibDepth = 0;
  if (layer.vibrato !== undefined) {
    vibRate = number(name, "vibrato.rate", layer.vibrato.rate, 0);
    vibDepth = number(name, "vibrato.depth", layer.vibrato.depth, 0);
    if (loop) vibRate = snap(vibRate, duration);
  }

  // A loop is run round twice and the second pass kept, so the filters and
  // the phase arrive at the start with the state the end leaves them in
  const passes = loop ? 2 : 1;
  let phase = 0;
  let lpState = 0;
  let hpState = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const u = count > 1 ? i / (count - 1) : 0;
      const t = i / rate;

      let v;
      if (kind === "noise") {
        v = Hash2(i, 0, seed + 977 * (clip.layerIndex + 1)) / 2147483648 - 1;
      } else {
        const s = fast ? 1 - (1 - u) * (1 - u) : u;
        let f = freq.from + (freq.to - freq.from) * s;
        if (vibDepth !== 0) f += vibDepth * Synth_Sine(vibRate * t);
        phase += f / rate;
        phase -= Math.floor(phase);
        v = wave(kind, phase, duty);
      }

      if (lp !== null) {
        const k = TWO_PI * (lp.from + (lp.to - lp.from) * u) / rate;
        lpState += (k / (1 + k)) * (v - lpState);
        v = lpState;
      }
      if (hp !== null) {
        const k = TWO_PI * (hp.from + (hp.to - hp.from) * u) / rate;
        hpState += (k / (1 + k)) * (v - hpState);
        v -= hpState;
      }

      if (pass < passes - 1) continue;

      let level = envelope(points, u);
      if (curve === 2) level *= level;
      else if (curve === 3) level *= level * level;
      if (tremDepth !== 0) {
        level *= 1 -
          tremDepth * (0.5 - 0.5 * Synth_Sine(tremRate * t + tremPhase));
      }
      mix[first + i] += gain * level * v;
    }
  }
}

/**
 * clip: a description as above. Returns { samples, loopstart }: a Uint8Array
 * of unsigned 8-bit samples at WAV_RATE and the sample the sound loops back to
 * (0 for a loop, -1 for a sound that plays once).
 */
export function Synth_Render(name, clip) {
  const duration = number(name, "duration", clip.duration, undefined);
  if (duration === undefined || duration <= 0 || duration > 10) {
    fail(name, "duration must be 0 to 10 seconds");
  }
  if (Array.isArray(clip.layers) === false || clip.layers.length === 0) {
    fail(name, "a clip needs layers");
  }
  const loop = clip.loop === true;
  const n = Math.round(duration * WAV_RATE);
  const mix = new Float64Array(n);
  for (let i = 0; i < clip.layers.length; i++) {
    Layer_Render(
      name,
      clip.layers[i],
      mix,
      { loop: loop, duration: duration, layerIndex: i },
    );
  }

  if (clip.echo !== undefined) {
    if (loop) fail(name, "a loop has no echo");
    const delay = Math.round(
      number(name, "echo.delay", clip.echo.delay, 0.05) *
        WAV_RATE,
    );
    const gain = number(name, "echo.gain", clip.echo.gain, 0.4);
    const times = number(name, "echo.count", clip.echo.count, 2);
    if (delay < 1) fail(name, "echo.delay is too short");
    // Each repeat is a copy of the dry mix, gain times quieter than the last
    const dry = Float64Array.from(mix);
    for (let r = 1; r <= times; r++) {
      let g = 1;
      for (let k = 0; k < r; k++) g *= gain;
      for (let i = r * delay; i < n; i++) mix[i] += g * dry[i - r * delay];
    }
  }

  // A sound that plays once ends in a few ms of fade, so that it can't click
  if (loop === false) {
    const fade = Math.min(n, Math.round(0.004 * WAV_RATE));
    for (let i = 0; i < fade; i++) mix[n - 1 - i] *= i / fade;
  }

  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = mix[i] < 0 ? -mix[i] : mix[i];
    if (a > max) max = a;
  }
  const peak = number(name, "peak", clip.peak, 0.9);
  if (peak <= 0 || peak > 1) fail(name, "peak must be above 0 and at most 1");
  const scale = max > 0 ? peak / max : 0;

  const samples = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    samples[i] = Math.max(
      0,
      Math.min(255, Math.round(128 + 127 * mix[i] * scale)),
    );
  }
  return { samples: samples, loopstart: loop ? 0 : -1 };
}
