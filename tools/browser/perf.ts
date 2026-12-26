/// <reference lib="dom" />
// Local performance harness: frame times, main-thread time, GC, heap, load
// time and a scene census on reference LibreQuake maps and a LibreQuake demo
// (or another base's or game's maps), on the WebGPU and WebGL2 backends, for a high-end and an approximate
// low-end profile, against the Vite dev server or the production bundle.
// Writes JSON to tools/browser/out/ (gitignored) so a PR can quote before and
// after numbers. Not run in CI: it needs a real GPU. See README.md.
//
// Usage (from the repository root):
//   deno task perf [--prod] [--base name] [--game dir]
//   --base id1 --game <dir>     other content, from the data folder (also
//                               PERF_BASE, PERF_GAME): the base is id1,
//                               rerelease, librequake (default) or icaro. It
//                               needs PERF_MAPS; combat and the sustained run
//                               default to the first of them, and the demo
//                               path runs only with PERF_DEMOS
//   PERF_MAPS=lq_e1m1,lqdm2     maps for the spin path (default: lq_e1m1,
//                               lqdm2, lqdm4)
//   PERF_RENDERERS=webgpu       backends (default: webgpu, webgl)
//   PERF_PROFILES=high-end      profiles (default: high-end, low-end)
//   PERF_PATHS=spin             paths (default: spin, demo, combat)
//   PERF_COMBAT_MAPS=lq_e1m1    maps for the combat path (default: lq_e1m1)
//   PERF_DEMOS=demo3            demos for the demo path (default: demo3)
//   PERF_MODE=prod             dev server (default) or the production bundle
//                               (same as --prod)
//   PERF_DPR=2                  the high-end profile's device pixel ratio
//   PERF_FRAMES=480             frames per revolution (spin path)
//   PERF_STAMPS=1               also write every frame's time (frameMs)
//   PERF_GPU=0                  skip the GPU time pass (gpu is null)
//   PERF_GPU_SAMPLES=50         GPU values the GPU pass stops at (default 50,
//                               after at most 8 passes over the path)
//   PERF_OUT=path.json          output file (default: out/perf-<time>.json)
//   PERF_DEVICE=android         Chrome on a phone over USB (android.ts): one
//                               profile, "device", with no throttle or
//                               emulation; PERF_PROFILES is ignored, PERF_DPR
//                               sets ?dpr= (default: the page's own)
//   PERF_UNCAPPED=0             device mode: skip the vid_vsync 0 pass
//   PERF_SUSTAIN=300            instead of the paths: that many seconds of
//                               combat on PERF_SUSTAIN_MAP (default lqdm4) in
//                               10 s buckets, with the phone's thermals; on a
//                               phone with vid_vsync 0, as hard as it can
//                               (PERF_UNCAPPED=0: paced by the display)
//   PERF_PACED=1                desktop: keep Chromium's vsync and frame-rate
//                               limit (frames paced at 60 Hz, as a player's)

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  CDPSession,
  Page,
  Request,
} from "playwright";

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { Dev_ContentOptions, Dev_RequirePaks } from "../dev/browser_backend.ts";
import {
  type AndroidChrome,
  type AndroidInfo,
  androidInfo,
  type AndroidThermals,
  androidThermals,
  connectAndroid,
} from "./android.ts";
import {
  allowed404,
  closePage,
  launchBrowser,
  loadDemo,
  loadMap,
  openPage,
  ORIGIN,
  type RendererName,
  requireLibreQuake,
  ROOT,
  SERVER,
  sleep,
  startServer,
} from "./lib.ts";

const list = (value: string | undefined, fallback: string): string[] =>
  (value ?? fallback).split(",").map((s) => s.trim()).filter((s) => s !== "");

/** Returns `names`, each of which must be one of `known`. */
function check<T extends string>(
  what: string,
  names: string[],
  known: readonly T[],
): T[] {
  return names.map((name) => {
    const found = known.find((k) => k === name);
    if (found === undefined) {
      throw new Error(
        `${what}: unknown "${name}" (one of ${known.join(", ")})`,
      );
    }
    return found;
  });
}

const { values: ARGS } = parseArgs({
  options: {
    prod: { type: "boolean" },
    base: { type: "string" },
    game: { type: "string" },
  },
});
// checked as a developer-tool session checks them
const { base: BASE, game: GAME } = Dev_ContentOptions(
  ARGS.base ?? process.env.PERF_BASE,
  ARGS.game ?? process.env.PERF_GAME,
  "perf",
);
/** LibreQuake itself: the reference content, with the default maps and demo */
const REFERENCE = BASE === "librequake" && GAME === null;
// the content whose expected 404s lib.ts ALLOWED_404 lists
const LISTED_404 = REFERENCE || BASE === "icaro";
const CONTENT_QUERY = `base=${BASE}` + (GAME === null ? "" : `&game=${GAME}`);

// lqdm4 is the heavy map: README.md says how it was picked
const MAPS = list(
  process.env.PERF_MAPS,
  REFERENCE ? "lq_e1m1,lqdm2,lqdm4" : "",
);
if (MAPS.length === 0) {
  throw new Error("PERF_MAPS: name the maps to measure on this content");
}
const RENDERERS: RendererName[] = check(
  "PERF_RENDERERS",
  list(process.env.PERF_RENDERERS, "webgpu,webgl"),
  ["webgpu", "webgl"],
);
const PATHS = check(
  "PERF_PATHS",
  list(
    process.env.PERF_PATHS,
    REFERENCE || process.env.PERF_DEMOS !== undefined ?
      "spin,demo,combat" :
      "spin,combat",
  ),
  ["spin", "demo", "combat"],
);
const COMBAT_MAPS = list(
  process.env.PERF_COMBAT_MAPS,
  REFERENCE ? "lq_e1m1" : MAPS[0],
);
const DEMOS = list(process.env.PERF_DEMOS, REFERENCE ? "demo3" : "");
if (PATHS.includes("demo") && DEMOS.length === 0) {
  throw new Error("PERF_DEMOS: name the demos to play on this content");
}
const FRAMES = Number(process.env.PERF_FRAMES ?? 480);
const GPU_PASS = process.env.PERF_GPU !== "0";
const GPU_SAMPLES = Number(process.env.PERF_GPU_SAMPLES ?? 50);
const GPU_MAX_PASSES = 8;
const [MODE] = check(
  "PERF_MODE",
  [ARGS.prod === true ? "prod" : (process.env.PERF_MODE ?? "dev")],
  ["dev", "prod"],
);

/** Frames between scene censuses in the census pass. */
const CENSUS_EVERY = 30;

interface Profile {
  /** null: the phone's own */
  context: BrowserContextOptions | null;
  /** ?dpr=, or null for the page's default */
  dpr: string | null;
  cpuThrottle: number;
}

const DEVICE = process.env.PERF_DEVICE ?? null;
if (DEVICE !== null) check("PERF_DEVICE", [DEVICE], ["android"]);

/**
 * The profiles. low-end is an approximation, not a measured device: CDP's
 * CPU throttle slows the page's main thread only (not the GPU, the GPU
 * process or the compositor), and the GPU is still this machine's.
 */
const PROFILES: Record<string, Profile> = {
  "high-end": {
    context: {
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: Number(process.env.PERF_DPR ?? 2),
    },
    dpr: "native",
    cpuThrottle: 1,
  },
  "low-end": {
    context: {
      viewport: { width: 915, height: 412 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
    },
    dpr: "1",
    cpuThrottle: 4,
  },
};
// A real phone: its own viewport, pixel ratio and CPU
if (DEVICE !== null) {
  PROFILES.device = {
    context: null,
    dpr: process.env.PERF_DPR ?? null,
    cpuThrottle: 1,
  };
}
const PROFILE_NAMES = DEVICE !== null ?
  ["device"] :
  list(process.env.PERF_PROFILES, "high-end,low-end");
check("PERF_PROFILES", PROFILE_NAMES, Object.keys(PROFILES));
const UNCAPPED = DEVICE !== null && process.env.PERF_UNCAPPED !== "0";
const SUSTAIN = Number(process.env.PERF_SUSTAIN ?? 0);
const SUSTAIN_MAP = process.env.PERF_SUSTAIN_MAP ??
  (REFERENCE ? "lqdm4" : MAPS[0]);
const BUCKET_S = 10;
// Desktop: keep Chromium's vsync and frame-rate limit, so frames are paced as
// a player's are (60 Hz headless) instead of uncapped
const PACED = DEVICE === null && process.env.PERF_PACED === "1";

/** What the scene held and the last frame drew. */
interface Census {
  objects: number;
  visibleObjects: number;
  batchedMeshes: number;
  visibleBatchedMeshes: number;
  meshes: number;
  visibleMeshes: number;
  sprites: number;
  lights: number;
  particles: number;
  entities: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  renderTargets: number;
  /** three.js's estimates of what it holds on the GPU */
  [estimate: `gpu${string}Bytes`]: number;
}

/** What the census reads of an object in the page's scene. */
interface SceneObject {
  isBatchedMesh?: boolean;
  isWorldBatch?: boolean;
  isMesh?: boolean;
  isSprite?: boolean;
  isLight?: boolean;
  count?: number;
  userData: { positionAttribute?: unknown };
  traverse(visit: (o: SceneObject) => void): void;
  traverseVisible(visit: (o: SceneObject) => void): void;
}

declare global {
  interface Window {
    /** census, once runOne has put it in the page */
    __perfCensus: typeof census;
  }
}

// Runs in the page: what is in the scene and what the last frame drew. The
// census counts the whole scene graph and, separately, what three.js visits
// as visible (traverseVisible respects hidden parents), as the baseline did:
// rSetWorldBatchVisibility hides the world batches the PVS doesn't need, so
// a batch (a BatchedMesh or a WorldBatch) is "visible" when it is drawn.
function census(): Census {
  const renderer = window.renderer;
  if (renderer === undefined) throw new Error("no window.renderer");
  const scene = window.scene as SceneObject;
  const c: Census = {
    objects: 0,
    visibleObjects: 0,
    batchedMeshes: 0,
    visibleBatchedMeshes: 0,
    meshes: 0,
    visibleMeshes: 0,
    sprites: 0,
    lights: 0,
    particles: 0,
    entities: window.cl.numEntities,
    drawCalls: renderer.info.render.drawCalls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    renderTargets: renderer.info.memory.renderTargets,
  };
  // three.js's estimates of what it holds on the GPU: total and texturesSize
  // become gpuTotalBytes and gpuTexturesBytes, and so on
  for (const [key, value] of Object.entries(renderer.info.memory)) {
    if (key !== "total" && !key.endsWith("Size")) continue;
    const name = key.replace(/Size$/, "");
    c[`gpu${name[0].toUpperCase()}${name.slice(1)}Bytes`] = value;
  }
  scene.traverse((o) => {
    c.objects++;
    if (o.isBatchedMesh === true || o.isWorldBatch === true) c.batchedMeshes++;
    else if (o.isMesh === true) c.meshes++;
    else if (o.isSprite === true) {
      c.sprites++;
      // points.ts: the particle system is one Sprite, count = live particles
      if (o.userData.positionAttribute !== undefined) {
        c.particles = o.count ?? 0;
      }
    } else if (o.isLight === true) c.lights++;
  });
  scene.traverseVisible((o) => {
    c.visibleObjects++;
    if (o.isBatchedMesh === true || o.isWorldBatch === true) {
      c.visibleBatchedMeshes++;
    } else if (o.isMesh === true) c.visibleMeshes++;
  });
  return c;
}

/** What one pass over a path recorded. */
interface PassResult {
  /** each frame's requestAnimationFrame timestamp */
  stamps: number[];
  engineFrames: number;
  /** a frame, on average */
  drawCalls: number;
  triangles: number;
  samples: Census[];
  gpuMs: number[];
  /** gpu_time's status (gpu_time.ts) */
  gpuStatus: number;
  /** a demo's map file */
  map?: string | null;
}

interface PassOptions {
  /** take a census every this many frames, or 0 for none */
  sampleEvery: number;
  /** collect GPU times (r_gputime is on) */
  gpu: boolean;
}

// Runs in the page. A requestAnimationFrame loop alongside the engine's: the
// engine's callback (registered first) draws the frame, this one then reads
// renderer.info for it, records the frame's timestamp and sets the view
// angles for the next frame. The camera turns one revolution every `frames`
// frames at the spawn point, so the path depends on the frame count, not on
// time, and is the same under the CPU throttle. `yaw0` is the spawn yaw, so
// every pass starts and ends at the same angle. With `sampleEvery` > 0 it
// also takes a scene census every that many frames.
function spin(
  { frames, yaw0, sampleEvery, gpu }: PassOptions & {
    frames: number;
    yaw0: number;
  },
): Promise<PassResult> {
  const cl = window.cl;
  const renderer = window.renderer;
  if (renderer === undefined) throw new Error("no window.renderer");
  const stamps = new Float64Array(frames + 1);
  const samples: Census[] = [];
  const gpuMs: number[] = [];
  let gpuSamples = gpu ? window.gpu_time?.samples ?? 0 : 0;
  let drawCalls = 0;
  let triangles = 0;
  let firstEngineFrame = 0;
  let i = 0;
  return new Promise((resolve) => {
    const tick = (timestamp: number) => {
      stamps[i] = timestamp;
      const time = gpu ? window.gpu_time : undefined;
      if (time !== undefined && time.samples !== gpuSamples) {
        gpuSamples = time.samples;
        gpuMs.push(time.last_ms);
      }
      if (i > 0) {
        drawCalls += renderer.info.render.drawCalls;
        triangles += renderer.info.render.triangles;
      } else firstEngineFrame = renderer.info.frame;
      if (sampleEvery > 0 && i % sampleEvery === 0) {
        samples.push(window.__perfCensus());
      }
      if (i === frames) {
        cl.viewangles[1] = yaw0;
        resolve({
          stamps: Array.from(stamps),
          engineFrames: renderer.info.frame - firstEngineFrame,
          drawCalls: drawCalls / frames,
          triangles: triangles / frames,
          samples,
          gpuMs,
          gpuStatus: window.gpu_time?.status ?? 0,
        });
        return;
      }
      i++;
      cl.viewangles[0] = 0;
      cl.viewangles[1] = yaw0 + 360 * (i % frames) / frames;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// Runs in the page: plays a demo as `timedemo` (one demo message per drawn
// frame, so the path is the same whatever the frame rate or the throttle) and
// records from the first frame the demo advances to the last frame before it
// ends (cls.timedemo goes false).
async function demo(
  { name, sampleEvery, gpu }: PassOptions & { name: string },
): Promise<PassResult> {
  const cls = window.cls;
  const renderer = window.renderer;
  if (renderer === undefined) throw new Error("no window.renderer");
  const gpuMs: number[] = [];
  let gpuSamples = gpu ? window.gpu_time?.samples ?? 0 : 0;
  await window.icaro.cmd("timedemo " + name);
  const stamps: number[] = [];
  const samples: Census[] = [];
  let drawCalls = 0;
  let triangles = 0;
  let firstEngineFrame = 0;
  let startPos = -1;
  let map: string | null = null;
  let ticks = 0;
  const MAX_TICKS = 100_000;
  return await new Promise((resolve, reject) => {
    const tick = (timestamp: number) => {
      if (++ticks > MAX_TICKS) {
        reject(new Error(`timedemo ${name} didn't end`));
        return;
      }
      if (cls.timedemo !== true) {
        // before it starts, or after it ends
        if (stamps.length > 0) {
          const n = stamps.length - 1;
          resolve({
            stamps,
            map,
            engineFrames: renderer.info.frame - firstEngineFrame,
            drawCalls: drawCalls / n,
            triangles: triangles / n,
            samples,
            gpuMs,
            gpuStatus: window.gpu_time?.status ?? 0,
          });
          return;
        }
      } else if (stamps.length > 0 || cls.demopos > startPos) {
        if (startPos >= 0) {
          // the demo has moved on from where it was when it was first seen
          if (stamps.length === 0) {
            firstEngineFrame = renderer.info.frame;
            map = window.cl.worldmodel?.name ?? null;
          } else {
            drawCalls += renderer.info.render.drawCalls;
            triangles += renderer.info.render.triangles;
          }
          if (sampleEvery > 0 && stamps.length % sampleEvery === 0) {
            samples.push(window.__perfCensus());
          }
          stamps.push(timestamp);
          const time = gpu ? window.gpu_time : undefined;
          if (time !== undefined && time.samples !== gpuSamples) {
            gpuSamples = time.samples;
            gpuMs.push(time.last_ms);
          }
        }
      }
      if (startPos < 0 && cls.timedemo === true) startPos = cls.demopos;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// Runs in the page: what the frames were drawn with
function describe(): {
  backend: RendererName;
  adapter: string | null;
  devicePixelRatio: number;
  pixelRatio: number;
  drawingBuffer: [width: number, height: number];
} {
  const renderer = window.renderer;
  if (renderer === undefined) throw new Error("no window.renderer");
  const backend = renderer.backend;
  let adapter: string | null = null;
  if (backend.isWebGPUBackend === true) {
    const info = backend.device?.adapterInfo ?? backend.adapter?.info ?? null;
    if (info !== null) {
      adapter = [info.vendor, info.architecture, info.description]
        .filter((s) => s !== undefined && s !== "").join(" ");
    }
  } else {
    const gl = backend.gl;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    adapter = ext !== null ?
      gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) :
      gl.getParameter(gl.RENDERER);
  }
  const canvas = renderer.domElement;
  return {
    backend: backend.isWebGPUBackend === true ? "webgpu" : "webgl",
    adapter,
    devicePixelRatio: window.devicePixelRatio,
    pixelRatio: renderer.getPixelRatio(),
    drawingBuffer: [canvas.width, canvas.height],
  };
}

// Runs in the page: the engine's rendered frame count. renderer.info.frame
// counts requestAnimationFrame callbacks, so it can't count the frames of the
// vid_vsync 0 loop; the dev server's module can (not the production bundle).
async function engineFrameCount(): Promise<number> {
  const m: typeof import("../../src/render/frontend/state.ts") = await import(
    window.__icaroDevSrc + "render/frontend/state.ts"
  );
  return m.frontState.rFrameCount;
}

/**
 * The path with vid_vsync 0, whose frames don't wait for the display: what a
 * frame costs on a device whose requestAnimationFrame can't be uncapped. Null
 * on the production bundle. `run` runs one pass and returns spin's result.
 */
async function uncappedPass(
  page: Page,
  cdp: CDPSession,
  run: () => Promise<PassResult>,
) {
  if (SERVER.mode === "prod") return null;
  const count = () => page.evaluate(engineFrameCount);
  await page.evaluate(() => window.icaro.cmd("vid_vsync 0"));
  try {
    const f0 = await count();
    const m0 = await metrics(cdp);
    const result = await run();
    const m1 = await metrics(cdp);
    const frames = await count() - f0;
    const ms = (m1.Timestamp - m0.Timestamp) * 1000;
    const per = (name: string) =>
      round((m1[name] - m0[name]) * 1000 / frames, 3);
    return {
      frames,
      meanMs: round(ms / frames, 3),
      taskMs: per("TaskDuration"),
      scriptMs: per("ScriptDuration"),
      refreshes: result.stamps.length - 1,
    };
  } finally {
    await page.evaluate(() => window.icaro.cmd("vid_vsync 1"));
  }
}

const round = (x: number, places = 2): number => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};

function stats(stamps: number[]) {
  const ms: number[] = [];
  for (let i = 1; i < stamps.length; i++) ms.push(stamps[i] - stamps[i - 1]);
  const sorted = ms.toSorted((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  return {
    frames: ms.length,
    medianMs: round(at(0.5)),
    p95Ms: round(at(0.95)),
    p99Ms: round(at(0.99)),
    worstMs: round(sorted[sorted.length - 1]),
    // frames that took over 1.5 medians: with vsync, missed refreshes
    slowFrames: ms.filter((t) => t > 1.5 * at(0.5)).length,
    meanMs: round(mean),
    fps: round(1000 / mean),
  };
}

type GpuRun = Pick<PassResult, "gpuMs" | "gpuStatus" | "stamps"> & {
  passes: number;
};

// The GPU pass: per-frame GPU ms from the engine's r_gputime (a value arrives
// a few frames after its frame, and frames drawn while a read-back is out
// have none), and the last pass's own frame times, which show what timing
// costs.
// null when the device can't time the GPU (r_gputime's status 2) or no value
// arrived.
function gpuStats(run: GpuRun | null) {
  if (run === null || run.gpuStatus === 2 || run.gpuMs.length === 0) {
    return null;
  }
  const sorted = run.gpuMs.toSorted((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  return {
    samples: sorted.length,
    medianMs: round(at(0.5), 3),
    p95Ms: round(at(0.95), 3),
    meanMs: round(sorted.reduce((a, b) => a + b, 0) / sorted.length, 3),
    passes: run.passes,
    frameMedianMs: stats(run.stamps).medianMs,
  };
}

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const megabytes = (bytes: number) => round(bytes / 1048576, 1);

/** CDP Performance.getMetrics as { name: value }. */
async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

/** JS heap in use after a forced full GC, MB. */
async function heapAfterGc(cdp: CDPSession): Promise<number> {
  await cdp.send("HeapProfiler.collectGarbage");
  return megabytes((await metrics(cdp)).JSHeapUsedSize);
}

/** What tracedGc reads of a Chromium trace event. */
interface TraceEvent {
  name: string;
  /** µs */
  dur?: number;
  args?: { usedHeapSizeBefore?: number; usedHeapSizeAfter?: number };
}

/**
 * Runs `pass()` with a V8 GC trace on and returns { result, gc }. GC counts
 * come from the trace's MinorGC (scavenge) and MajorGC events; `freedBytes`
 * is what they freed, a rough lower bound for what the pass allocated.
 */
async function tracedGc<T>(cdp: CDPSession, pass: () => Promise<T>) {
  const events: TraceEvent[] = [];
  // the protocol's own type says every field is a string
  const onData = (e: { value: unknown[] }) =>
    events.push(...e.value as TraceEvent[]);
  cdp.on("Tracing.dataCollected", onData);
  const complete = new Promise<void>((done) => {
    cdp.once("Tracing.tracingComplete", () => done());
  });
  await cdp.send("Tracing.start", {
    categories: "-*,devtools.timeline,v8",
    transferMode: "ReportEvents",
  });
  let result: T;
  try {
    result = await pass();
  } finally {
    await cdp.send("Tracing.end");
    await complete;
    cdp.off("Tracing.dataCollected", onData);
  }
  const gc = { minor: 0, major: 0, ms: 0, freedBytes: 0 };
  for (const e of events) {
    if (e.name !== "MinorGC" && e.name !== "MajorGC") continue;
    if (e.name === "MinorGC") gc.minor++;
    else gc.major++;
    gc.ms += (e.dur ?? 0) / 1000;
    gc.freedBytes += Math.max(
      0,
      (e.args?.usedHeapSizeBefore ?? 0) - (e.args?.usedHeapSizeAfter ?? 0),
    );
  }
  return { result, gc };
}

/** Field-wise maximum of census samples. */
function peak(samples: Census[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of samples) {
    for (const [k, v] of Object.entries(s)) out[k] = Math.max(out[k] ?? 0, v);
  }
  return out;
}

/** Field-wise mean of census samples. */
function mean(samples: Census[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of samples) {
    for (const [k, v] of Object.entries(s)) out[k] = (out[k] ?? 0) + v;
  }
  for (const k of Object.keys(out)) out[k] = round(out[k] / samples.length, 1);
  return out;
}

/** The page's query: the phone keeps its pixel ratio unless told. */
function queryFor(profile: Profile, renderer: RendererName): string {
  let query = `${CONTENT_QUERY}&renderer=${renderer}`;
  if (profile.dpr !== null) query += `&dpr=${profile.dpr}`;
  // the default context can't block service workers, and sw.js would fill the
  // phone's storage and answer later loads from its cache
  if (DEVICE !== null) query += "&sw=off";
  return query;
}

/** The game is played in landscape; a portrait run would measure less. */
async function requireLandscape(page: Page): Promise<void> {
  const landscape = await page.evaluate(() => innerWidth > innerHeight);
  if (DEVICE !== null && !landscape) {
    throw new Error("turn the phone to landscape (auto-rotate on)");
  }
}

/** A page that records problems; other content's 404s aren't among them. */
function newPage(context: BrowserContext, problems: string[]): Promise<Page> {
  return openPage(context, problems, {
    allowed: LISTED_404 ?
      allowed404 :
      (url) => new URL(url, ORIGIN).origin === ORIGIN,
  });
}

/** Closes a run's page; on the phone, clears what its origin stored first. */
async function endPage(
  page: Page,
  cdp: CDPSession,
  problems: string[],
): Promise<void> {
  if (DEVICE !== null) {
    await cdp.send("Storage.clearDataForOrigin", {
      origin: ORIGIN,
      storageTypes: "all",
    }).catch((e) => console.warn(`storage not cleared: ${e.message}`));
  }
  await closePage(page, problems);
}

/** What a run plays: the camera turning on a map, or a demo. */
type Path =
  | { kind: "spin" | "combat"; map: string }
  | { kind: "demo"; demo: string };

/**
 * One run: a fresh page (and so a fresh renderer) on `renderer`, loaded under
 * the profile's CPU throttle, then these passes over the same path:
 *
 * 1. warm-up: shader and pipeline compiles; not recorded;
 * 2. timed: frame times and main-thread time from CDP Performance, nothing
 *    else running on the page;
 * 3. gpu: r_gputime 1 and the path again, repeated until PERF_GPU_SAMPLES
 *    GPU frame times have come in (the timed pass runs with r_gputime 0);
 * 4. census: a V8 GC trace and a scene census every CENSUS_EVERY frames
 *    (tracing and walking the scene cost time, so this pass isn't timed).
 */
async function runOne(
  context: BrowserContext,
  profile: Profile,
  renderer: RendererName,
  path: Path,
) {
  const problems: string[] = [];
  const page = await newPage(context, problems);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  // Before the navigation, so the load is measured under the throttle too
  if (profile.cpuThrottle !== 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", {
      rate: profile.cpuThrottle,
    });
  }
  const load = { requests: 0, bytes: 0 };
  const sizes: Promise<void>[] = [];
  const onFinished = (request: Request) => {
    load.requests++;
    sizes.push(
      request.sizes().then((s) => {
        load.bytes += s.responseBodySize + s.responseHeadersSize;
      }, () => {}),
    );
  };
  page.on("requestfinished", onFinished);
  const query = queryFor(profile, renderer);
  const loaded = path.kind === "demo" ?
    await loadDemo(page, query) :
    await loadMap(page, `map=${path.map}&${query}`, path.map);
  page.off("requestfinished", onFinished);
  await Promise.all(sizes);
  await requireLandscape(page);
  const thermals = DEVICE !== null ? androidThermals() : null;
  // Invulnerable and unseen, so the spin at the spawn point is the same
  // every run; frames uncapped (requestAnimationFrame is unthrottled by the
  // browser flags; host_maxfps 0 is QuakeSpasm's no cap), and the particle
  // limit fixed (r_part_adaptive follows the frame time)
  for (
    const cmd of ["god", "notarget", "host_maxfps 0", "r_part_adaptive 0"]
  ) {
    await page.evaluate((c) => window.icaro.cmd(c), cmd);
  }
  // The engine's User Timing marks (src/platform/perf_marks.ts): `startMs`
  // is the milestone's time since navigation, `ms` a phase's duration. The
  // page's last value of each name (a map change would add more).
  const phases = await page.evaluate(() => {
    const out: Record<string, { startMs: number; ms?: number }> = {};
    for (const e of performance.getEntriesByType("mark")) {
      if (e.name.startsWith("icaro:")) {
        out[e.name.slice(6)] = { startMs: Math.round(e.startTime) };
      }
    }
    for (const e of performance.getEntriesByType("measure")) {
      if (e.name.startsWith("icaro:")) {
        out[e.name.slice(6)] = {
          startMs: Math.round(e.startTime),
          ms: Math.round(e.duration),
        };
      }
    }
    return out;
  });
  const heapAfterLoad = await heapAfterGc(cdp);
  // the passes run in the page and can't see this file's functions
  await page.evaluate(`window.__perfCensus = ${census}`);

  let pass: (sampleEvery: number, gpu?: boolean) => Promise<PassResult>;
  let sceneAtStart: Census | null = null;
  if (path.kind === "demo") {
    pass = (sampleEvery, gpu = false) =>
      page.evaluate(demo, { name: path.demo, sampleEvery, gpu });
  } else {
    const yaw0 = await page.evaluate(() => window.cl.viewangles[1]);
    sceneAtStart = await page.evaluate(() => window.__perfCensus());
    const spinPass = (sampleEvery: number, gpu = false) =>
      page.evaluate(spin, { frames: FRAMES, yaw0, sampleEvery, gpu });
    // All weapons and 100 rockets, the rocket launcher in hand, fire held:
    // rockets, explosions (dynamic lights, particles), smoke trails and
    // whatever they hit, while the view turns
    // host_framerate fixes the game time of a frame (one tic, 1/72 s), so
    // the same number of rockets are fired whatever the frame rate
    const withCombat = async (run: () => Promise<PassResult>) => {
      if (path.kind !== "combat") return await run();
      const cmds = [
        "host_framerate 0.013889",
        "impulse 9",
        "impulse 7",
        "+attack",
      ];
      for (const c of cmds) {
        await page.evaluate((c) => window.icaro.cmd(c), c);
      }
      try {
        return await run();
      } finally {
        for (const c of ["-attack", "host_framerate 0"]) {
          await page.evaluate((c) => window.icaro.cmd(c), c);
        }
      }
    };
    pass = (sampleEvery, gpu) => withCombat(() => spinPass(sampleEvery, gpu));
  }

  await pass(0);
  const m0 = await metrics(cdp);
  const run = await pass(0);
  const m1 = await metrics(cdp);
  // GPU time: its own pass, after the timed one (which runs with r_gputime 0,
  // so its frame times stay comparable with runs from before the cvar) and
  // before the traced one (after a CDP trace the read-backs come far less
  // often)
  // The engine reads a value back a few frames after its frame (WebGL2 polls
  // with 1 ms timers, which an uncapped frame loop starves), so one pass can
  // yield few: repeat it until there are enough
  let gpuRun: GpuRun | null = null;
  if (GPU_PASS) {
    await page.evaluate(() => window.icaro.cmd("r_gputime 1"));
    gpuRun = { gpuMs: [], gpuStatus: 0, stamps: [], passes: 0 };
    while (
      gpuRun.passes < GPU_MAX_PASSES && gpuRun.gpuMs.length < GPU_SAMPLES
    ) {
      const p = await pass(0, true);
      gpuRun.gpuMs.push(...p.gpuMs);
      gpuRun.gpuStatus = p.gpuStatus;
      gpuRun.stamps = p.stamps; // the last pass's frame times
      gpuRun.passes++;
      if (p.gpuStatus === 2) break;
    }
    await page.evaluate(() => window.icaro.cmd("r_gputime 0"));
  }
  const traced = await tracedGc(cdp, () => pass(CENSUS_EVERY));
  const heapAfterRun = await heapAfterGc(cdp);
  const info = await page.evaluate(describe);
  const uncapped = UNCAPPED && path.kind !== "demo" ?
    await uncappedPass(page, cdp, () => pass(0)) :
    null;
  await endPage(page, cdp, problems);

  const frames = run.stamps.length - 1;
  const perFrame = (name: string) =>
    round((m1[name] - m0[name]) * 1000 / frames, 3);
  const samples = traced.result.samples;
  const censusStart = sceneAtStart ?? samples[0];
  return {
    path: path.kind,
    map: path.kind !== "demo" ?
      path.map :
      (run.map ?? "").replace(/^maps\/|\.bsp$/g, ""),
    demo: path.kind === "demo" ? path.demo : null,
    ...stats(run.stamps),
    engineFrames: run.engineFrames,
    drawCalls: Math.round(run.drawCalls),
    triangles: Math.round(run.triangles),
    main: {
      taskMs: perFrame("TaskDuration"),
      scriptMs: perFrame("ScriptDuration"),
      layoutMs: perFrame("LayoutDuration"),
      styleMs: perFrame("RecalcStyleDuration"),
    },
    gc: {
      frames: traced.result.stamps.length - 1,
      minor: traced.gc.minor,
      major: traced.gc.major,
      ms: round(traced.gc.ms),
      freedKBPerFrame: round(
        traced.gc.freedBytes / 1024 / (traced.result.stamps.length - 1),
        1,
      ),
    },
    gpu: gpuStats(gpuRun),
    heap: { afterLoadGcMB: heapAfterLoad, afterRunGcMB: heapAfterRun },
    load: {
      ms: loaded.ms,
      requests: load.requests,
      transferMB: round(load.bytes / 1048576, 1),
      phases,
    },
    ...(process.env.PERF_STAMPS === "1" ?
      { frameMs: run.stamps.slice(1).map((t, i) => round(t - run.stamps[i])) } :
      {}),
    ...(DEVICE !== null ? { uncapped, thermals } : {}),
    census: censusStart,
    censusMean: mean(samples),
    censusPeak: peak(samples),
    ...info,
    problems,
  };
}

/** One stretch of a sustained run. */
interface Bucket extends ReturnType<typeof stats> {
  atSeconds: number;
  engineFrameMs: number | null;
  gpuMs: number | null;
  gpuTotalBytes: number;
  thermals: AndroidThermals | null;
}

/**
 * SUSTAIN seconds of combat on SUSTAIN_MAP in BUCKET_S buckets, to see thermal
 * throttling: frame times, GPU time and (on a phone) thermals, read again a
 * minute after it. A phone paced by its display has headroom that hides a
 * slower CPU or GPU, so there it runs with vid_vsync 0 (unless PERF_UNCAPPED=0
 * or the production bundle) and engineFrameMs is the time per engine frame.
 */
async function runSustain(
  context: BrowserContext,
  profile: Profile,
  renderer: RendererName,
) {
  const problems: string[] = [];
  const page = await newPage(context, problems);
  const cdp = await context.newCDPSession(page);
  const thermals = () => DEVICE !== null ? androidThermals() : null;
  const before = thermals();
  await loadMap(
    page,
    `map=${SUSTAIN_MAP}&${queryFor(profile, renderer)}`,
    SUSTAIN_MAP,
  );
  await requireLandscape(page);
  // UNCAPPED is false off a phone
  const uncapped = UNCAPPED && SERVER.mode !== "prod";
  const cmd = (c: string) => page.evaluate((c) => window.icaro.cmd(c), c);
  for (
    const c of [
      "god",
      "notarget",
      "host_maxfps 0",
      "r_part_adaptive 0",
      "r_gputime 1",
    ]
  ) {
    await cmd(c);
  }
  const yaw0 = await page.evaluate(() => window.cl.viewangles[1]);
  for (const c of ["impulse 9", "impulse 7", "+attack"]) await cmd(c);
  if (uncapped) await cmd("vid_vsync 0");
  // vid_vsync 0's frames, which only the dev server's modules can count
  const count = async () =>
    uncapped ? await page.evaluate(engineFrameCount) : 0;
  const buckets: Bucket[] = [];
  const start = Date.now();
  while (Date.now() - start < SUSTAIN * 1000) {
    await cmd("impulse 9"); // more rockets
    const at = (Date.now() - start) / 1000;
    const f0 = await count();
    // one revolution per bucket at 60 Hz
    const run = await page.evaluate(spin, {
      frames: BUCKET_S * 60,
      yaw0,
      sampleEvery: 0,
      gpu: true,
    });
    const elapsed = run.stamps[run.stamps.length - 1] - run.stamps[0];
    const bucket: Bucket = {
      atSeconds: Math.round(at),
      ...stats(run.stamps),
      engineFrameMs: uncapped ? round(elapsed / (await count() - f0), 3) : null,
      gpuMs: gpuStats({ ...run, passes: 1 })?.medianMs ?? null,
      gpuTotalBytes: await page.evaluate(() => {
        const renderer = window.renderer;
        if (renderer === undefined) throw new Error("no window.renderer");
        return renderer.info.memory.total;
      }),
      thermals: thermals(),
    };
    buckets.push(bucket);
    console.log(
      `${String(bucket.atSeconds).padStart(4)} s  median ${bucket.medianMs} ` +
        `ms  p95 ${bucket.p95Ms} ms  slow ${bucket.slowFrames}  engine ` +
        `${bucket.engineFrameMs} ms  gpu ${bucket.gpuMs} ms  gpu mem ` +
        `${megabytes(bucket.gpuTotalBytes)} MB  thermal ` +
        `${bucket.thermals?.status}  skin ${bucket.thermals?.celsius.SKIN}  ` +
        `battery ${bucket.thermals?.batteryC}`,
    );
  }
  for (const c of ["-attack", "vid_vsync 1"]) await cmd(c);
  const info = await page.evaluate(describe);
  await endPage(page, cdp, problems);
  let cooled: AndroidThermals | null = null;
  if (DEVICE !== null) {
    await sleep(60_000);
    cooled = androidThermals();
  }
  return {
    map: SUSTAIN_MAP,
    uncapped,
    before,
    buckets,
    cooled,
    ...info,
    problems,
  };
}

type SustainResult =
  & { profile: string; renderer: RendererName; path: "sustain" }
  & Awaited<ReturnType<typeof runSustain>>;

type PathResult =
  & { profile: string; renderer: RendererName }
  & Awaited<ReturnType<typeof runOne>>;

async function runProfile(
  browser: Browser,
  name: string,
  deviceContext: BrowserContext | null,
): Promise<SustainResult[] | PathResult[]> {
  const profile = PROFILES[name];
  const context = deviceContext ?? await browser.newContext({
    ...profile.context,
    serviceWorkers: "block",
  });
  if (SUSTAIN > 0) {
    const results: SustainResult[] = [];
    for (const renderer of RENDERERS) {
      results.push({
        profile: name,
        renderer,
        path: "sustain",
        ...await runSustain(context, profile, renderer),
      });
    }
    if (deviceContext === null) await context.close();
    return results;
  }
  const results: PathResult[] = [];
  const paths: Path[] = [];
  for (const kind of PATHS) {
    if (kind === "spin") {
      for (const map of MAPS) paths.push({ kind, map });
    } else if (kind === "combat") {
      for (const map of COMBAT_MAPS) paths.push({ kind, map });
    } else {
      for (const d of DEMOS) paths.push({ kind, demo: d });
    }
  }
  for (const renderer of RENDERERS) {
    for (const path of paths) {
      const result = {
        profile: name,
        renderer,
        ...await runOne(context, profile, renderer, path),
      };
      results.push(result);
      const what = path.kind === "demo" ? path.demo : path.map;
      console.log(
        `${name.padEnd(8)} ${renderer.padEnd(6)} ${what.padEnd(8)} ` +
          `median ${result.medianMs} ms  p95 ${result.p95Ms} ms  ` +
          `worst ${result.worstMs} ms  task ${result.main.taskMs} ms  ` +
          `script ${result.main.scriptMs} ms  gc ${result.gc.minor}+` +
          `${result.gc.major}  heap ${result.heap.afterLoadGcMB} MB  ` +
          `gpu mem ${megabytes(result.censusPeak.gpuTotalBytes)} MB  ` +
          `load ${result.load.ms} ms  ` +
          `(${result.drawingBuffer.join("x")}, ${result.drawCalls} draws, ` +
          `${result.census.visibleBatchedMeshes}/${result.census.batchedMeshes}` +
          ` batches)` +
          (DEVICE === null ? "" : `  gpu ${result.gpu?.medianMs ?? "-"} ms  ` +
            `slow ${result.slowFrames}  uncapped ` +
            `${result.uncapped?.meanMs ?? "-"} ms`) +
          (result.problems.length > 0 ?
            `  PROBLEMS: ${result.problems.length}` :
            ""),
      );
    }
  }
  if (deviceContext === null) await context.close();
  return results;
}

if (REFERENCE) requireLibreQuake();
// other content is served from the data folder
const stopServer = await startServer({
  production: MODE === "prod",
  data: REFERENCE ? null : DataDir_Get(),
});
if (!REFERENCE) {
  try {
    await Dev_RequirePaks(ORIGIN, BASE, GAME, "perf");
  } catch (error) {
    await stopServer();
    throw error;
  }
}
// Uncapped requestAnimationFrame: without these, headless Chromium paces
// frames to 60 Hz and a fast frame reads as 16.7 ms
// A phone's Chrome takes no flags: its frames stay paced by the display
let device: AndroidChrome | null = null;
let browser: Browser;
try {
  if (DEVICE !== null) {
    device = await connectAndroid(ORIGIN);
    browser = device.browser;
  } else {
    browser = await launchBrowser({
      headless: process.env.HEADED !== "1",
      extraArgs: PACED ?
        [] :
        ["--disable-gpu-vsync", "--disable-frame-rate-limit"],
    });
  }
} catch (e) {
  await stopServer();
  throw e;
}
interface PhoneReport extends AndroidInfo {
  thermalsBefore: AndroidThermals;
  thermalsAfter?: AndroidThermals;
}

const startedAt = new Date().toISOString();
const results: (SustainResult | PathResult)[] = [];
const phone: PhoneReport | null = device !== null ?
  { ...androidInfo(), thermalsBefore: androidThermals() } :
  null;
try {
  for (const name of PROFILE_NAMES) {
    results.push(
      ...await runProfile(browser, name, device?.context ?? null),
    );
  }
  if (phone !== null) phone.thermalsAfter = androidThermals();
} finally {
  if (device !== null) await device.close();
  else await browser.close().catch(() => {});
  await stopServer();
}

const report = {
  startedAt,
  commit: git("rev-parse", "HEAD"),
  dirty:
    (git("status", "--porcelain", "--", "src", "apps", "vendor") ?? "") !== "",
  browser: `${browser.browserType().name()} ${browser.version()}`,
  machine: {
    platform: `${platform()} ${release()}`,
    cpu: cpus()[0]?.model ?? null,
    cores: cpus().length,
  },
  ...(phone !== null ? { device: phone } : {}),
  content: { base: BASE, game: GAME },
  paced: DEVICE !== null || PACED,
  server: {
    mode: SERVER.mode,
    buildMs: SERVER.buildMs,
    assets: SERVER.assets,
  },
  method: {
    path: {
      spin: `one yaw revolution per ${FRAMES} frames at the spawn point ` +
        "(god, notarget); the first revolution warms up, the second is timed",
      combat: "the spin path with all weapons, the rocket launcher in hand " +
        "and fire held (impulse 9, impulse 7, +attack): rockets, explosions " +
        "(dynamic lights, particles) and smoke trails, at host_framerate " +
        "1/72 (one tic a frame) so the same number are fired at any " +
        "frame rate",
      demo:
        "a demo of the content's played as timedemo (one demo message per " +
        "drawn frame), from the first frame it advances to its end; played " +
        "once to warm up, once timed",
    },
    frameTime: "interval between consecutive requestAnimationFrame " +
      "timestamps with host_maxfps 0 and, except on a device or with " +
      "PERF_PACED=1, vsync and the frame-rate limit off: " +
      "wall-clock time per frame, CPU and GPU (a GPU-bound frame holds the " +
      "next one back); GPU time on its own is in gpu",
    gpu: "a pass of the same path with r_gputime 1, after the timed one " +
      "(which runs with it off), repeated until PERF_GPU_SAMPLES values or 8 " +
      "passes: the GPU's time for the frame's render passes, from the " +
      "first's start to the last's end on WebGPU (timestamp queries), their " +
      "sum on WebGL2 (EXT_disjoint_timer_query_webgl2; three r188's GPUTimer), " +
      "one value per frame the engine could read back (a few frames pass " +
      "before a value arrives, and frames drawn meanwhile have none), as " +
      "median, p95 and mean of those values; frameMedianMs is the median " +
      "frame time of that pass, so it shows what timing costs. Excludes the " +
      "copies outside passes and the compositor. null " +
      "when the device can't time the GPU",
    main: "CDP Performance.getMetrics deltas over the timed pass, per " +
      "frame: TaskDuration (all main-thread tasks), ScriptDuration, " +
      "LayoutDuration, RecalcStyleDuration; under the CPU throttle, so " +
      "scaled by it",
    gc: "the census pass, a V8 trace (devtools.timeline,v8): MinorGC and " +
      "MajorGC events; freedKBPerFrame is what they freed, a rough lower " +
      "bound for what the engine allocated",
    heap: "JSHeapUsedSize after HeapProfiler.collectGarbage, after the " +
      "load and after the passes; excludes pak ArrayBuffers and GPU " +
      "memory",
    load: "navigation to 'map signed on and 30 frames drawn' (demo: an " +
      "attract demo playing and 120 frames drawn), under the profile's " +
      "throttle; requests and bytes are the page's requestfinished events; " +
      "phases are the engine's User Timing entries (icaro:*) for the load, " +
      "with startMs since navigation and ms the duration of a measure",
    census: "scene graph at the spawn point (spin) or the first frame " +
      "(demo); censusMean and censusPeak over the census pass, every " +
      `${CENSUS_EVERY} frames. visible* counts objects whose ancestors are ` +
      "visible too. particles is the live count of r_part.ts's Sprite; " +
      "dynamic lights are not exposed to the page. gpu*Bytes are " +
      "renderer.info.memory: three.js's estimates of what it holds on the " +
      "GPU, not the driver's figures",
    lowEnd: "approximation only: CDP CPU throttle 4x on the page's main " +
      "thread, DPR 1, 915x412 mobile viewport with touch; the GPU is this " +
      "machine's and is not throttled",
    device: DEVICE === null ? null : 'the profile "device" is a real ' +
      "phone's Chrome over USB: no CPU throttle or viewport emulation, and " +
      "frames stay paced by the display, so frame times show missed " +
      "refreshes (slowFrames) and main.* and gpu show cost. uncapped is the " +
      "path again with vid_vsync 0: time per engine frame (r_framecount), " +
      "dev server only. thermals are read after each load",
  },
  profiles: Object.fromEntries(
    PROFILE_NAMES.map((name) => [name, PROFILES[name]]),
  ),
  results,
};
const out = resolve(
  process.env.PERF_OUT ??
    `${ROOT}tools/browser/out/perf-${startedAt.replace(/[:.]/g, "-")}.json`,
);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
console.log(`wrote ${out}`);
if (results.some((r) => r.problems.length > 0)) {
  console.error("some runs logged problems (see the JSON)");
  process.exit(1);
}
