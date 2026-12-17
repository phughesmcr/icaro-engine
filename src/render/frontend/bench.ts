// Origin: Icaro
// r_bench: what each graphics setting costs where the player stands. The idea,
// the run order and the arguments are QuakeShack's r_bench
// (docs/frame-profiling.md there); none of its code is here.
//
// The settings as they are, each cvar at 0, then all of them at 0, measured in
// turn for several rounds, so that a device heating up affects all alike. A
// variant warms up first. A GPU time arrives a few frames late, but only one
// read-back is ever out (gpu_time.ts): once one has arrived after a change,
// every later one is of the new settings.

import { conPrintf } from "../../console/print.ts";
import {
  cvarFindVar,
  cvarHoldsTemporary,
  cvarRestoreTemporary,
  cvarSetTemporary,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { sysFloatTime } from "../../platform/sys.ts";
import { vidState, vidViewScale } from "../../platform/vid_state.ts";

/** 0 means off for each, and it applies from the next frame. */
const DEFAULT_CVARS = [
  "r_dynamic",
  "r_particles",
  "r_shadows",
  "r_waterwarp",
  "gl_fullbrights",
  "r_softemu",
];
// what the run itself holds still
const RESERVED = ["r_gputime", "vid_dynres"];
export const BENCH_WARMUP = 30;
const WARMUP_LIMIT = 300; // frames to wait for a GPU time
const MAX_GAP = 1; // seconds; a longer frame is a hidden tab: measure again

/** What benchFrame reads of the GPU timer (Scene). */
interface BenchGpu {
  readonly gpuStatus: number;
  readonly gpuSamples: number;
  readonly gpuTotalMs: number;
}

interface BenchRun {
  /** the cvars each variant sets to 0; the first sets none */
  variants: string[][];
  rounds: number;
  frames: number;
  /** ms of each slot (round * variants + variant); NaN without GPU times */
  frameMs: Float64Array;
  gpuMs: Float64Array;
  slot: number;
  /** frames drawn in this slot, and those of them measured (-1: warming up) */
  drawn: number;
  measured: number;
  last: number;
  start: number;
  samples: number;
  total: number;
}

let run: BenchRun | null = null;

function parseCount(args: string[], i: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Number(args[i])));
}

/** `r_bench [frames] [rounds] [cvar ...]`, `r_bench stop`. */
export function benchCommand(args: string[], inGame: boolean): void {
  if (args[0]?.toLowerCase() === "stop") {
    benchStop("stopped");
    return;
  }
  if (run !== null) {
    conPrintf("r_bench is running: r_bench stop ends it\n");
    return;
  }
  if (!inGame) {
    conPrintf("r_bench needs a running map\n");
    return;
  }

  let counts = 0;
  while (counts < 2 && /^\d+$/.test(args[counts] ?? "")) counts++;
  const frames = counts > 0 ? parseCount(args, 0, 30, 600) : 120;
  const rounds = counts > 1 ? parseCount(args, 1, 1, 8) : 2;
  const names = args.length > counts ? args.slice(counts) : DEFAULT_CVARS;

  const off: string[] = [];
  for (const name of new Set(names.map((n) => n.toLowerCase()))) {
    const cvar = cvarFindVar(name);
    if (cvar === null || cvar.rom || RESERVED.includes(name)) {
      conPrintf("r_bench: can't measure %s\n", name);
      return;
    }
    if (cvar.value === 0) conPrintf("r_bench: %s is 0, left out\n", name);
    else off.push(name);
  }
  const variants = [[], ...off.map((name) => [name])];
  if (off.length > 1) variants.push(off);

  const slots = variants.length * rounds;
  run = {
    variants,
    rounds,
    frames,
    frameMs: new Float64Array(slots),
    gpuMs: new Float64Array(slots),
    slot: 0,
    drawn: 0,
    measured: -1,
    last: 0,
    start: 0,
    samples: 0,
    total: 0,
  };
  vidState.holdAdaptive = true;
  conPrintf(
    "r_bench: %i frames, keep still\n",
    slots * (BENCH_WARMUP + frames),
  );
  cvarSetTemporary("r_gputime", "1");
  enter(run, 0);
}

function enter(r: BenchRun, slot: number): void {
  const before = r.variants[r.slot % r.variants.length];
  for (let i = 0; i < before.length; i++) cvarRestoreTemporary(before[i]);
  r.slot = slot;
  r.drawn = 0;
  r.measured = -1;
  for (const name of r.variants[slot % r.variants.length]) {
    cvarSetTemporary(name, "0");
  }
}

/** Ends a run and puts every cvar back; reports what was measured. */
export function benchStop(reason: string): void {
  const r = run;
  if (r === null) return;
  run = null;
  r.variants.flat().forEach(cvarRestoreTemporary); // no-op if not held
  cvarRestoreTemporary("r_gputime");
  vidState.holdAdaptive = false;
  conPrintf("r_bench: %s, settings restored\n", reason);
  report(r);
}

/** Once a frame, before it is drawn; `now` (seconds) is the tests'. */
export function benchFrame(gpu: BenchGpu, now?: number): void {
  if (run === null) return;
  try {
    step(run, gpu, now ?? sysFloatTime());
  } catch (error) {
    benchStop("error");
    throw error;
  }
}

function step(r: BenchRun, gpu: BenchGpu, now: number): void {
  const changes = r.variants[r.slot % r.variants.length];
  let held = cvarHoldsTemporary("r_gputime");
  for (let i = 0; i < changes.length; i++) {
    held &&= cvarHoldsTemporary(changes[i]);
  }
  if (!held) {
    benchStop("a setting was changed");
    return;
  }

  const gap = now - r.last;
  r.last = now;
  if (r.drawn++ === 0) r.samples = gpu.gpuSamples;

  if (r.measured < 0) {
    const fresh = gpu.gpuStatus === 2 || gpu.gpuSamples > r.samples ||
      r.drawn > WARMUP_LIMIT;
    if (r.drawn <= BENCH_WARMUP || !fresh) return;
    r.measured = 0;
    r.start = now;
    r.samples = gpu.gpuSamples;
    r.total = gpu.gpuTotalMs;
    return;
  }

  if (gap > MAX_GAP) {
    enter(r, r.slot);
    return;
  }
  if (++r.measured < r.frames) return;

  const samples = gpu.gpuSamples - r.samples;
  r.frameMs[r.slot] = (now - r.start) * 1000 / r.frames;
  r.gpuMs[r.slot] = samples > 0 ? (gpu.gpuTotalMs - r.total) / samples : NaN;
  if (r.slot + 1 < r.frameMs.length) {
    enter(r, r.slot + 1);
  } else {
    r.slot++;
    benchStop("done");
  }
}

/** The mean and the max - min of a variant's measured rounds. */
function stats(r: BenchRun, ms: Float64Array, variant: number) {
  let sum = 0;
  let count = 0;
  let low = Infinity;
  let high = -Infinity;
  for (let i = variant; i < r.slot; i += r.variants.length) {
    const value = ms[i];
    if (Number.isNaN(value)) continue;
    sum += value;
    count++;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return count === 0 ?
    null :
    { mean: sum / count, spread: count > 1 ? high - low : null };
}

// 38 columns at the most: a phone's console
function report(r: BenchRun): void {
  if (r.slot === 0) return;
  const renderer = vidState.renderer;
  const api = renderer?.backend.isWebGPUBackend === true ? "WebGPU" : "WebGL2";
  const { width = 0, height = 0 } = renderer?.domElement ?? {};
  conPrintf("r_bench: %s %ix%i\n", api, width, height);
  // r_scale and vid_viewlimit shrink the 3D view, not the canvas
  conPrintf(
    "3D scale %s, dynres step %s\n",
    vidViewScale(width * height).toFixed(2),
    vidState.vidDynScale.toFixed(2),
  );
  conPrintf(
    "host_maxfps %i, vid_vsync %i\n",
    cvarVariableValue("host_maxfps"),
    cvarVariableValue("vid_vsync"),
  );
  conPrintf("A cap or vsync hides differences\nin frame time.\n");
  conPrintf("ms               mean   diff spread\n");

  const column = (value: number | null, sign = false) =>
    (value === null ? "-" : (sign && value >= 0 ? "+" : "") + value.toFixed(2))
      .padStart(7);
  const bases = [stats(r, r.frameMs, 0), stats(r, r.gpuMs, 0)];
  for (let v = 0; v < r.variants.length && v < r.slot; v++) {
    const changes = r.variants[v];
    conPrintf(
      "%s\n",
      changes.length === 0 ?
        "as set" :
        changes.length > 1 ?
        "all of them 0" :
        `${changes[0]} 0`,
    );
    [r.frameMs, r.gpuMs].forEach((ms, metric) => {
      const result = stats(r, ms, v);
      if (result === null) return;
      const base = bases[metric];
      conPrintf(
        "%s%s%s%s\n",
        metric === 0 ? " frame       " : " gpu         ",
        column(result.mean),
        v === 0 || base === null ?
          "       " :
          column(result.mean - base.mean, true),
        column(result.spread),
      );
    });
  }
  if (bases[1] === null) conPrintf("No GPU times on this device.\n");
  conPrintf(
    r.slot < 2 * r.variants.length ?
      "One round: noise can't be judged.\n" :
      "A diff under the spread is noise.\n",
  );
}
