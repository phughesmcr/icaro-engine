// Local performance harness: frame times, main-thread time, GC, heap, load
// time and a scene census on reference LibreQuake maps and a LibreQuake demo
// (or another base's or game's maps), on the WebGPU and WebGL2 backends, for a high-end and an approximate
// low-end profile, against the Vite dev server or the production bundle.
// Writes JSON to tools/browser/out/ (gitignored) so a PR can quote before and
// after numbers. Not run in CI: it needs a real GPU. See README.md.
//
// Usage (Node, from the repository root):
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
//   PERF_DEVICE=android         Chrome on a phone over USB (android.js): one
//                               profile, "device", with no throttle or
//                               emulation; PERF_PROFILES is ignored, PERF_DPR
//                               sets ?dpr= (default: the page's own)
//   PERF_UNCAPPED=0             device mode: skip the vid_vsync 0 pass
//   PERF_SUSTAIN=300            instead of the paths: that many seconds of
//                               combat on PERF_SUSTAIN_MAP (default lqdm4) in
//                               10 s buckets, with the phone's thermals; on a
//                               phone with vid_vsync 0, as hard as it can
//                               (PERF_UNCAPPED=0: paced by the display)
//   PERF_SERVERS=thread,worker  compare the single-player server on the page's
//                               thread (?serverworker=0) and in a Worker
//                               (?serverworker=1), each run once per round in
//                               turn (realms.js): adds the tick round trip,
//                               the Worker's heap and the autosave on hiding
//                               and closing. worker,worker is an A/A run
//   PERF_ROUNDS=3               rounds of PERF_SERVERS (default 1); the order
//                               alternates (A B, B A, ...)
//   PERF_RTT_SAMPLES=30         jumps timed per run (default 30)
//   PERF_RTT_SETTLE=frames      start each jump 10 still frames after the
//                               landing, as before (default spread: then a
//                               further fraction of a tick, so the moves fall
//                               evenly between ticks; realms.js roundTrip)
//   PERF_PACED=1                desktop: keep Chromium's vsync and frame-rate
//                               limit (frames paced at 60 Hz, as a player's)

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { Dev_ContentOptions, Dev_RequirePaks } from "../dev/browser_backend.js";
import { androidInfo, androidThermals, connectAndroid } from "./android.js";
import {
  AUTOSAVE_KEYS,
  autosaveProbeInit,
  closeAutosave,
  hideAutosave,
  pageHeapUsage,
  roundTrip,
  roundTripStats,
  serverWorkerHeap,
  tickProbeInit,
  workerHeaps,
} from "./realms.js";
import {
  allowed404,
  closePage,
  launchBrowser,
  loadDemo,
  loadMap,
  openPage,
  ORIGIN,
  requireLibreQuake,
  ROOT,
  SERVER,
  sleep,
  startServer,
} from "./lib.js";

const list = (value, fallback) =>
  (value ?? fallback).split(",").map((s) => s.trim()).filter((s) => s !== "");

/** Each value of `names` must be a key of `known`. */
function check(what, names, known) {
  for (const name of names) {
    if (!known.includes(name)) {
      throw new Error(
        `${what}: unknown "${name}" (one of ${known.join(", ")})`,
      );
    }
  }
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
// the content whose expected 404s lib.js ALLOWED_404 lists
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
const RENDERERS = list(process.env.PERF_RENDERERS, "webgpu,webgl");
const PATHS = list(
  process.env.PERF_PATHS,
  REFERENCE || process.env.PERF_DEMOS !== undefined ?
    "spin,demo,combat" :
    "spin,combat",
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
const MODE = ARGS.prod === true ? "prod" : (process.env.PERF_MODE ?? "dev");
check("PERF_MODE", [MODE], ["dev", "prod"]);
check("PERF_PATHS", PATHS, ["spin", "demo", "combat"]);
check("PERF_RENDERERS", RENDERERS, ["webgpu", "webgl"]);

/** Frames between scene censuses in the census pass. */
const CENSUS_EVERY = 30;

/**
 * The profiles. low-end is an approximation, not a measured device: CDP's
 * CPU throttle slows the page's main thread only (not the GPU, the GPU
 * process or the compositor), and the GPU is still this machine's.
 */
const PROFILES = {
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
const DEVICE = process.env.PERF_DEVICE ?? null;
if (DEVICE !== null) check("PERF_DEVICE", [DEVICE], ["android"]);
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
// The server comparison (realms.js): null runs the page's own choice
const SERVERS = process.env.PERF_SERVERS === undefined ?
  [null] :
  list(process.env.PERF_SERVERS, "");
if (SERVERS[0] !== null) check("PERF_SERVERS", SERVERS, ["thread", "worker"]);
const ROUNDS = Number(process.env.PERF_ROUNDS ?? 1);
const RTT_SAMPLES = Number(process.env.PERF_RTT_SAMPLES ?? 30);
const RTT_SETTLE = process.env.PERF_RTT_SETTLE ?? "spread";
check("PERF_RTT_SETTLE", [RTT_SETTLE], ["spread", "frames"]);
// Desktop: keep Chromium's vsync and frame-rate limit, so frames are paced as
// a player's are (60 Hz headless) instead of uncapped
const PACED = DEVICE === null && process.env.PERF_PACED === "1";

// Runs in the page: what is in the scene and what the last frame drew. The
// census counts the whole scene graph and, separately, what three.js visits
// as visible (traverseVisible respects hidden parents), as the baseline did:
// rSetWorldBatchVisibility hides the world batches the PVS doesn't need, so
// a BatchedMesh is "visible" when it is drawn.
function census() {
  const renderer = globalThis.renderer;
  const c = {
    objects: 0,
    visibleObjects: 0,
    batchedMeshes: 0,
    visibleBatchedMeshes: 0,
    meshes: 0,
    visibleMeshes: 0,
    sprites: 0,
    lights: 0,
    particles: 0,
    entities: globalThis.cl.numEntities,
    drawCalls: renderer.info.render.drawCalls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
  };
  globalThis.scene.traverse((o) => {
    c.objects++;
    if (o.isBatchedMesh === true) c.batchedMeshes++;
    else if (o.isMesh === true) c.meshes++;
    else if (o.isSprite === true) {
      c.sprites++;
      // points.ts: the particle system is one Sprite, count = live particles
      if (o.userData.positionAttribute !== undefined) c.particles = o.count;
    } else if (o.isLight === true) c.lights++;
  });
  globalThis.scene.traverseVisible((o) => {
    c.visibleObjects++;
    if (o.isBatchedMesh === true) c.visibleBatchedMeshes++;
    else if (o.isMesh === true) c.visibleMeshes++;
  });
  return c;
}

// Runs in the page. A requestAnimationFrame loop alongside the engine's: the
// engine's callback (registered first) draws the frame, this one then reads
// renderer.info for it, records the frame's timestamp and sets the view
// angles for the next frame. The camera turns one revolution every `frames`
// frames at the spawn point, so the path depends on the frame count, not on
// time, and is the same under the CPU throttle. `yaw0` is the spawn yaw, so
// every pass starts and ends at the same angle. With `sampleEvery` > 0 it
// also takes a scene census every that many frames.
function spin({ frames, yaw0, sampleEvery, gpu }) {
  const cl = globalThis.cl;
  const renderer = globalThis.renderer;
  const stamps = new Float64Array(frames + 1);
  const samples = [];
  const gpuMs = [];
  let gpuSamples = gpu ? globalThis.gpu_time.samples : 0;
  let drawCalls = 0;
  let triangles = 0;
  let firstEngineFrame = 0;
  let i = 0;
  return new Promise((resolve) => {
    const tick = (timestamp) => {
      stamps[i] = timestamp;
      if (gpu && globalThis.gpu_time.samples !== gpuSamples) {
        gpuSamples = globalThis.gpu_time.samples;
        gpuMs.push(globalThis.gpu_time.last_ms);
      }
      if (i > 0) {
        drawCalls += renderer.info.render.drawCalls;
        triangles += renderer.info.render.triangles;
      } else firstEngineFrame = renderer.info.frame;
      if (sampleEvery > 0 && i % sampleEvery === 0) {
        samples.push(globalThis.__perfCensus());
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
          gpuStatus: globalThis.gpu_time?.status ?? 0,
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
async function demo({ name, sampleEvery, gpu }) {
  const cls = globalThis.cls;
  const renderer = globalThis.renderer;
  const gpuMs = [];
  let gpuSamples = gpu ? globalThis.gpu_time.samples : 0;
  await globalThis.icaro.cmd("timedemo " + name);
  const stamps = [];
  const samples = [];
  let drawCalls = 0;
  let triangles = 0;
  let firstEngineFrame = 0;
  let startPos = -1;
  let map = null;
  let ticks = 0;
  const MAX_TICKS = 100_000;
  return await new Promise((resolve, reject) => {
    const tick = (timestamp) => {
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
            gpuStatus: globalThis.gpu_time?.status ?? 0,
          });
          return;
        }
      } else if (stamps.length > 0 || cls.demopos > startPos) {
        if (startPos >= 0) {
          // the demo has moved on from where it was when it was first seen
          if (stamps.length === 0) {
            firstEngineFrame = renderer.info.frame;
            map = globalThis.cl.worldmodel.name;
          } else {
            drawCalls += renderer.info.render.drawCalls;
            triangles += renderer.info.render.triangles;
          }
          if (sampleEvery > 0 && stamps.length % sampleEvery === 0) {
            samples.push(globalThis.__perfCensus());
          }
          stamps.push(timestamp);
          if (gpu && globalThis.gpu_time.samples !== gpuSamples) {
            gpuSamples = globalThis.gpu_time.samples;
            gpuMs.push(globalThis.gpu_time.last_ms);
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
function describe() {
  const renderer = globalThis.renderer;
  const backend = renderer.backend;
  let adapter = null;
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
    devicePixelRatio: globalThis.devicePixelRatio,
    pixelRatio: renderer.getPixelRatio(),
    drawingBuffer: [canvas.width, canvas.height],
  };
}

// Runs in the page: the engine's rendered frame count. renderer.info.frame
// counts requestAnimationFrame callbacks, so it can't count the frames of the
// vid_vsync 0 loop; the dev server's module can (not the production bundle).
async function engineFrameCount() {
  const m = await import(globalThis.__icaroDevSrc + "render/render_state.ts");
  return m.rState.rFrameCount;
}

/**
 * The path with vid_vsync 0, whose frames don't wait for the display: what a
 * frame costs on a device whose requestAnimationFrame can't be uncapped. Null
 * on the production bundle. `run` runs one pass and returns spin's result.
 */
async function uncappedPass(page, cdp, run) {
  if (SERVER.mode === "prod") return null;
  const count = () => page.evaluate(engineFrameCount);
  await page.evaluate(() => globalThis.icaro.cmd("vid_vsync 0"));
  try {
    const f0 = await count();
    const m0 = await metrics(cdp);
    const result = await run();
    const m1 = await metrics(cdp);
    const frames = await count() - f0;
    const ms = (m1.Timestamp - m0.Timestamp) * 1000;
    const per = (name) => round((m1[name] - m0[name]) * 1000 / frames, 3);
    return {
      frames,
      meanMs: round(ms / frames, 3),
      taskMs: per("TaskDuration"),
      scriptMs: per("ScriptDuration"),
      refreshes: result.stamps.length - 1,
    };
  } finally {
    await page.evaluate(() => globalThis.icaro.cmd("vid_vsync 1"));
  }
}

const round = (x, places = 2) => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};

function stats(stamps) {
  const ms = [];
  for (let i = 1; i < stamps.length; i++) ms.push(stamps[i] - stamps[i - 1]);
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (q) =>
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

// The GPU pass: per-frame GPU ms from the engine's r_gputime (a value arrives
// a few frames after its frame, and frames drawn while a read-back is out
// have none), and the last pass's own frame times, which show what timing
// costs.
// null when the device can't time the GPU (r_gputime's status 2) or no value
// arrived.
function gpuStats(run) {
  if (run === null || run.gpuStatus === 2 || run.gpuMs.length === 0) {
    return null;
  }
  const sorted = [...run.gpuMs].sort((a, b) => a - b);
  const at = (q) =>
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

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

/** CDP Performance.getMetrics as { name: value }. */
async function metrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

/** JS heap in use after a forced full GC, MB. */
async function heapAfterGc(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  return round((await metrics(cdp)).JSHeapUsedSize / 1048576, 1);
}

/**
 * Runs `pass()` with a V8 GC trace on and returns { result, gc }. GC counts
 * come from the trace's MinorGC (scavenge) and MajorGC events; `freedBytes`
 * is what they freed, a rough lower bound for what the pass allocated.
 */
async function tracedGc(cdp, pass) {
  const events = [];
  const onData = (e) => events.push(...e.value);
  cdp.on("Tracing.dataCollected", onData);
  const complete = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Tracing.start", {
    categories: "-*,devtools.timeline,v8",
    transferMode: "ReportEvents",
  });
  let result;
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
function peak(samples) {
  const out = {};
  for (const s of samples) {
    for (const [k, v] of Object.entries(s)) out[k] = Math.max(out[k] ?? 0, v);
  }
  return out;
}

/** Field-wise mean of census samples. */
function mean(samples) {
  const out = {};
  for (const s of samples) {
    for (const [k, v] of Object.entries(s)) out[k] = (out[k] ?? 0) + v;
  }
  for (const k of Object.keys(out)) out[k] = round(out[k] / samples.length, 1);
  return out;
}

/** The page's query: the phone keeps its pixel ratio unless told. */
function queryFor(profile, renderer, server = null) {
  let query = `${CONTENT_QUERY}&renderer=${renderer}`;
  if (server !== null) {
    query += `&serverworker=${server === "worker" ? 1 : 0}`;
  }
  if (profile.dpr !== null) query += `&dpr=${profile.dpr}`;
  // the default context can't block service workers, and sw.js would fill the
  // phone's storage and answer later loads from its cache
  if (DEVICE !== null) query += "&sw=off";
  return query;
}

/** The game is played in landscape; a portrait run would measure less. */
async function requireLandscape(page) {
  const landscape = await page.evaluate(() => innerWidth > innerHeight);
  if (DEVICE !== null && !landscape) {
    throw new Error("turn the phone to landscape (auto-rotate on)");
  }
}

/** A page that records problems; other content's 404s aren't among them. */
function newPage(context, problems) {
  return openPage(context, problems, {
    allowed: LISTED_404 ?
      allowed404 :
      (url) => new URL(url, ORIGIN).origin === ORIGIN,
  });
}

/** Closes a run's page; on the phone, clears what its origin stored first. */
async function endPage(page, cdp, problems) {
  if (DEVICE !== null) await clearOrigin(cdp);
  await closePage(page, problems);
}

function clearOrigin(cdp) {
  return cdp.send("Storage.clearDataForOrigin", {
    origin: ORIGIN,
    storageTypes: "all",
  }).catch((e) => console.warn(`storage not cleared: ${e.message}`));
}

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
 *
 * `path` is { kind: "spin", map } or { kind: "demo", demo }.
 *
 * With `server` ("thread" or "worker", PERF_SERVERS) the page runs that
 * server, and the run adds (realms.js) the Worker's heap next to the page's,
 * a round-trip pass after the timed one (spin and combat), and the autosave on
 * hiding and then on closing the page.
 */
async function runOne(context, profile, renderer, path, server = null) {
  const problems = [];
  const page = await newPage(context, problems);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const workers = server !== null ? await workerHeaps(cdp) : null;
  if (server !== null) {
    await page.addInitScript(autosaveProbeInit, AUTOSAVE_KEYS);
    await page.addInitScript(tickProbeInit);
  }
  // Before the navigation, so the load is measured under the throttle too
  if (profile.cpuThrottle !== 1) {
    await cdp.send("Emulation.setCPUThrottlingRate", {
      rate: profile.cpuThrottle,
    });
  }
  const load = { requests: 0, bytes: 0 };
  const sizes = [];
  const onFinished = (request) => {
    load.requests++;
    sizes.push(
      request.sizes().then((s) => {
        load.bytes += s.responseBodySize + s.responseHeadersSize;
      }, () => {}),
    );
  };
  page.on("requestfinished", onFinished);
  const query = queryFor(profile, renderer, server);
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
    await page.evaluate((c) => globalThis.icaro.cmd(c), cmd);
  }
  // The engine's User Timing marks (src/platform/perf_marks.ts): `startMs`
  // is the milestone's time since navigation, `ms` a phase's duration. The
  // page's last value of each name (a map change would add more).
  const phases = await page.evaluate(() => {
    const out = {};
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
  const workersAfterLoad = workers !== null ? await workers.heaps() : null;
  const pageAfterLoad = workers !== null ? await pageHeapUsage(cdp) : null;
  // the passes run in the page and can't see this file's functions
  await page.evaluate(`globalThis.__perfCensus = ${census}`);

  let pass;
  let rttPass = null;
  let sceneAtStart = null;
  if (path.kind === "demo") {
    pass = (sampleEvery, gpu = false) =>
      page.evaluate(demo, { name: path.demo, sampleEvery, gpu });
  } else {
    const yaw0 = await page.evaluate(() => globalThis.cl.viewangles[1]);
    sceneAtStart = await page.evaluate(() => globalThis.__perfCensus());
    const spinPass = (sampleEvery, gpu = false) =>
      page.evaluate(spin, { frames: FRAMES, yaw0, sampleEvery, gpu });
    // All weapons and 100 rockets, the rocket launcher in hand, fire held:
    // rockets, explosions (dynamic lights, particles), smoke trails and
    // whatever they hit, while the view turns
    // host_framerate fixes the game time of a frame (one tic, 1/72 s), so
    // the same number of rockets are fired whatever the frame rate
    const withCombat = async (run) => {
      if (path.kind !== "combat") return await run();
      const cmds = [
        "host_framerate 0.013889",
        "impulse 9",
        "impulse 7",
        "+attack",
      ];
      for (const c of cmds) {
        await page.evaluate((c) => globalThis.icaro.cmd(c), c);
      }
      try {
        return await run();
      } finally {
        for (const c of ["-attack", "host_framerate 0"]) {
          await page.evaluate((c) => globalThis.icaro.cmd(c), c);
        }
      }
    };
    pass = (sampleEvery, gpu) => withCombat(() => spinPass(sampleEvery, gpu));
    if (server !== null) {
      rttPass = () =>
        withCombat(() =>
          page.evaluate(roundTrip, {
            samples: RTT_SAMPLES,
            yaw0,
            rev: FRAMES,
            settle: RTT_SETTLE,
          })
        );
    }
  }

  await pass(0);
  const m0 = await metrics(cdp);
  const run = await pass(0);
  const m1 = await metrics(cdp);
  const rtt = rttPass !== null ? roundTripStats(await rttPass()) : null;
  // GPU time: its own pass, after the timed one (which runs with r_gputime 0,
  // so its frame times stay comparable with runs from before the cvar) and
  // before the traced one (after a CDP trace the read-backs come far less
  // often)
  // The engine reads a value back a few frames after its frame (WebGL2 polls
  // with 1 ms timers, which an uncapped frame loop starves), so one pass can
  // yield few: repeat it until there are enough
  let gpuRun = null;
  if (GPU_PASS) {
    await page.evaluate(() => globalThis.icaro.cmd("r_gputime 1"));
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
    await page.evaluate(() => globalThis.icaro.cmd("r_gputime 0"));
  }
  const traced = await tracedGc(cdp, () => pass(CENSUS_EVERY));
  const heapAfterRun = await heapAfterGc(cdp);
  const workersAfterRun = workers !== null ? await workers.heaps() : null;
  const pageAfterRun = workers !== null ? await pageHeapUsage(cdp) : null;
  const info = await page.evaluate(describe);
  const uncapped = UNCAPPED && path.kind !== "demo" ?
    await uncappedPass(page, cdp, () => pass(0)) :
    null;
  let autosave = null;
  if (server !== null) {
    const hide = await hideAutosave(page);
    const close = await closeAutosave(
      page,
      context,
      ORIGIN,
      () => closePage(page, problems),
      async (view) => {
        // every run, as a thread run's close autosave stays and the next
        // Worker run would take it to its Worker in init
        await clearOrigin(await context.newCDPSession(view));
        await view.close();
      },
    );
    autosave = { hide, close };
  } else await endPage(page, cdp, problems);

  const frames = run.stamps.length - 1;
  const perFrame = (name) => round((m1[name] - m0[name]) * 1000 / frames, 3);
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
    ...(server !== null ?
      {
        server,
        rtt,
        workerHeap: {
          afterLoadGcMB: serverWorkerHeap(workersAfterLoad)?.usedMB ?? null,
          afterRunGcMB: serverWorkerHeap(workersAfterRun)?.usedMB ?? null,
          afterLoad: serverWorkerHeap(workersAfterLoad),
          afterRun: serverWorkerHeap(workersAfterRun),
          workers: workersAfterRun,
        },
        pageHeap: { afterLoad: pageAfterLoad, afterRun: pageAfterRun },
        autosave,
      } :
      {}),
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

/**
 * SUSTAIN seconds of combat on SUSTAIN_MAP in BUCKET_S buckets, to see thermal
 * throttling: frame times, GPU time and (on a phone) thermals, read again a
 * minute after it. A phone paced by its display has headroom that hides a
 * slower CPU or GPU, so there it runs with vid_vsync 0 (unless PERF_UNCAPPED=0
 * or the production bundle) and engineFrameMs is the time per engine frame.
 */
async function runSustain(context, profile, renderer) {
  const problems = [];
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
  const cmd = (c) => page.evaluate((c) => globalThis.icaro.cmd(c), c);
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
  const yaw0 = await page.evaluate(() => globalThis.cl.viewangles[1]);
  for (const c of ["impulse 9", "impulse 7", "+attack"]) await cmd(c);
  if (uncapped) await cmd("vid_vsync 0");
  const count = () => uncapped ? page.evaluate(engineFrameCount) : null;
  const buckets = [];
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
    const bucket = {
      atSeconds: Math.round(at),
      ...stats(run.stamps),
      engineFrameMs: uncapped ? round(elapsed / (await count() - f0), 3) : null,
      gpuMs: gpuStats({ ...run, passes: 1 })?.medianMs ?? null,
      thermals: thermals(),
    };
    buckets.push(bucket);
    console.log(
      `${String(bucket.atSeconds).padStart(4)} s  median ${bucket.medianMs} ` +
        `ms  p95 ${bucket.p95Ms} ms  slow ${bucket.slowFrames}  engine ` +
        `${bucket.engineFrameMs} ms  gpu ${bucket.gpuMs} ms  thermal ` +
        `${bucket.thermals?.status}  skin ${bucket.thermals?.celsius.SKIN}  ` +
        `battery ${bucket.thermals?.batteryC}`,
    );
  }
  for (const c of ["-attack", "vid_vsync 1"]) await cmd(c);
  const info = await page.evaluate(describe);
  await endPage(page, cdp, problems);
  let cooled = null;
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

async function runProfile(browser, name, deviceContext) {
  const profile = PROFILES[name];
  const context = deviceContext ?? await browser.newContext({
    ...profile.context,
    serviceWorkers: "block",
  });
  if (SUSTAIN > 0) {
    const results = [];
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
  const results = [];
  const paths = [];
  for (const kind of PATHS) {
    if (kind === "spin") {
      for (const map of MAPS) paths.push({ kind, map });
    } else if (kind === "combat") {
      for (const map of COMBAT_MAPS) paths.push({ kind, map });
    } else {
      for (const d of DEMOS) paths.push({ kind, demo: d });
    }
  }
  // PERF_SERVERS: each configuration runs once per server per round, the
  // servers' order alternating between rounds, so drift (heat, other work)
  // falls on both
  for (let r = 0; r < ROUNDS; r++) {
    for (const renderer of RENDERERS) {
      for (const path of paths) {
        const servers = r % 2 === 0 ? SERVERS : [...SERVERS].reverse();
        for (let s = 0; s < servers.length; s++) {
          const server = servers[s];
          const result = {
            profile: name,
            renderer,
            ...(server !== null ?
              { round: r, slot: r % 2 === 0 ? s : SERVERS.length - 1 - s } :
              {}),
            ...await runOne(context, profile, renderer, path, server),
          };
          results.push(result);
          const what = path.kind === "demo" ? path.demo : path.map;
          console.log(
            (server !== null ? `r${r} ${server.padEnd(6)} ` : "") +
              `${name.padEnd(8)} ${renderer.padEnd(6)} ${what.padEnd(8)} ` +
              `median ${result.medianMs} ms  p95 ${result.p95Ms} ms  ` +
              `worst ${result.worstMs} ms  task ${result.main.taskMs} ms  ` +
              `script ${result.main.scriptMs} ms  gc ${result.gc.minor}+` +
              `${result.gc.major}  heap ${result.heap.afterLoadGcMB} MB  ` +
              `load ${result.load.ms} ms  ` +
              `(${
                result.drawingBuffer.join("x")
              }, ${result.drawCalls} draws, ` +
              `${result.census.visibleBatchedMeshes}/${result.census.batchedMeshes}` +
              ` batches)` +
              (DEVICE === null ?
                "" :
                `  gpu ${result.gpu?.medianMs ?? "-"} ms  ` +
                `slow ${result.slowFrames}  uncapped ` +
                `${result.uncapped?.meanMs ?? "-"} ms`) +
              (server !== null ?
                `  rtt p95 ${result.rtt?.p95Ms ?? "-"} ms (${
                  result.rtt?.samples ?? 0
                }, from tick ${result.rtt?.tickToReply?.p95Ms ?? "-"})` +
                `  worker heap ${result.workerHeap.afterLoadGcMB ?? "-"} MB` +
                `  autosave hide ${
                  result.autosave.hide.landed ?
                    result.autosave.hide.metaMs + " ms" :
                    "none"
                }` +
                ` close ${result.autosave.close.landed ? "landed" : "none"}` :
                "") +
              (result.problems.length > 0 ?
                `  PROBLEMS: ${result.problems.length}` :
                ""),
          );
        }
      }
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
    stopServer();
    throw error;
  }
}
// Uncapped requestAnimationFrame: without these, headless Chromium paces
// frames to 60 Hz and a fast frame reads as 16.7 ms
// A phone's Chrome takes no flags: its frames stay paced by the display
let device = null;
let browser;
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
  stopServer();
  throw e;
}
const startedAt = new Date().toISOString();
const results = [];
const phone = device !== null ?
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
  stopServer();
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
      "passes: the GPU's time inside the frame's render passes " +
      "(WebGPU timestamp queries, WebGL2 EXT_disjoint_timer_query_webgl2), " +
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
      "dynamic lights are not exposed to the page",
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
