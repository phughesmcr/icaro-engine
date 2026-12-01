// Local performance harness: frame times on reference LibreQuake maps, on the
// WebGPU and WebGL2 backends, for a high-end and an approximate low-end
// profile. Writes JSON to tools/browser/out/ (gitignored) so a PR can quote
// before and after numbers. Not run in CI: it needs a real GPU. See
// README.md.
//
// Usage (Node, from the repository root): deno task perf
//   PERF_MAPS=lq_e1m1,lqdm2     maps (default: lq_e1m1, lqdm2, lqdm4)
//   PERF_RENDERERS=webgpu       backends (default: webgpu, webgl)
//   PERF_PROFILES=high-end      profiles (default: high-end, low-end)
//   PERF_DPR=2                  the high-end profile's device pixel ratio
//   PERF_FRAMES=480             frames per revolution (one warm-up, one timed)
//   PERF_OUT=path.json          output file (default: out/perf-<time>.json)

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";

import {
  checkGpuErrors,
  launchBrowser,
  loadMap,
  openPage,
  requireLibreQuake,
  ROOT,
  startServer,
} from "./lib.js";

const list = (value, fallback) =>
  (value ?? fallback).split(",").map((s) => s.trim()).filter((s) => s !== "");

// lqdm4 is the heavy map: README.md says how it was picked
const MAPS = list(process.env.PERF_MAPS, "lq_e1m1,lqdm2,lqdm4");
const RENDERERS = list(process.env.PERF_RENDERERS, "webgpu,webgl");
const FRAMES = Number(process.env.PERF_FRAMES ?? 480);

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
const PROFILE_NAMES = list(process.env.PERF_PROFILES, "high-end,low-end");
for (const name of PROFILE_NAMES) {
  if (!Object.hasOwn(PROFILES, name)) {
    throw new Error(`PERF_PROFILES: unknown profile "${name}"`);
  }
}

// Runs in the page. A requestAnimationFrame loop alongside the engine's: the
// engine's callback (registered first) draws the frame, this one then reads
// renderer.info for it, records the frame's timestamp and sets the view
// angles for the next frame. The camera turns one revolution every `frames`
// frames at the spawn point, so the path depends on the frame count, not on
// time, and is the same under the CPU throttle. The first revolution warms
// up (shader and pipeline compiles); the second is timed.
function measure(frames) {
  const cl = globalThis.cl;
  const renderer = globalThis.renderer;
  const yaw0 = cl.viewangles[1];
  const total = frames * 2;
  const stamps = new Float64Array(frames + 1);
  let drawCalls = 0;
  let triangles = 0;
  let firstEngineFrame = 0;
  let i = 0;
  return new Promise((resolve) => {
    const tick = (timestamp) => {
      if (i >= frames) {
        stamps[i - frames] = timestamp;
        if (i > frames) {
          drawCalls += renderer.info.render.drawCalls;
          triangles += renderer.info.render.triangles;
        } else firstEngineFrame = renderer.info.frame;
      }
      if (i === total) {
        resolve({
          stamps: Array.from(stamps),
          engineFrames: renderer.info.frame - firstEngineFrame,
          drawCalls: drawCalls / frames,
          triangles: triangles / frames,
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

function stats(stamps) {
  const ms = [];
  for (let i = 1; i < stamps.length; i++) ms.push(stamps[i] - stamps[i - 1]);
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (q) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const round = (x) => Math.round(x * 100) / 100;
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  return {
    frames: ms.length,
    medianMs: round(at(0.5)),
    p95Ms: round(at(0.95)),
    worstMs: round(sorted[sorted.length - 1]),
    meanMs: round(mean),
    fps: round(1000 / mean),
  };
}

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

async function runProfile(browser, name) {
  const profile = PROFILES[name];
  const context = await browser.newContext({
    ...profile.context,
    serviceWorkers: "block",
  });
  const results = [];
  for (const renderer of RENDERERS) {
    for (const map of MAPS) {
      const problems = [];
      const page = await openPage(context, problems);
      const query = `map=${map}&renderer=${renderer}&dpr=${profile.dpr}`;
      await loadMap(page, query, map);
      // Invulnerable and unseen, so the spin at the spawn point is the same
      // every run; frames uncapped (requestAnimationFrame is unthrottled by
      // the browser flags; host_maxfps 0 is QuakeSpasm's no cap)
      for (const cmd of ["god", "notarget", "host_maxfps 0"]) {
        await page.evaluate((c) => globalThis.icaro.cmd(c), cmd);
      }
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", {
        rate: profile.cpuThrottle,
      });
      const run = await page.evaluate(measure, FRAMES);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      const info = await page.evaluate(describe);
      await checkGpuErrors(page, problems);
      await page.close();
      const result = {
        profile: name,
        map,
        renderer,
        ...stats(run.stamps),
        engineFrames: run.engineFrames,
        drawCalls: Math.round(run.drawCalls),
        triangles: Math.round(run.triangles),
        ...info,
        problems,
      };
      results.push(result);
      console.log(
        `${name.padEnd(8)} ${renderer.padEnd(6)} ${map.padEnd(8)} ` +
          `median ${result.medianMs} ms  p95 ${result.p95Ms} ms  ` +
          `worst ${result.worstMs} ms  (${result.drawingBuffer.join("x")}, ` +
          `${result.drawCalls} draws)` +
          (problems.length > 0 ? `  PROBLEMS: ${problems.length}` : ""),
      );
    }
  }
  await context.close();
  return results;
}

requireLibreQuake();
const stopServer = await startServer();
// Uncapped requestAnimationFrame: without these, headless Chromium paces
// frames to 60 Hz and a fast frame reads as 16.7 ms
const browser = await launchBrowser({
  headless: process.env.HEADED !== "1",
  extraArgs: ["--disable-gpu-vsync", "--disable-frame-rate-limit"],
});
const startedAt = new Date().toISOString();
const results = [];
try {
  for (const name of PROFILE_NAMES) {
    results.push(...await runProfile(browser, name));
  }
} finally {
  await browser.close().catch(() => {});
  stopServer();
}

const report = {
  startedAt,
  commit: git("rev-parse", "HEAD"),
  dirty: (git("status", "--porcelain", "--", "src", "main.js") ?? "") !== "",
  browser: `${browser.browserType().name()} ${browser.version()}`,
  machine: {
    platform: `${platform()} ${release()}`,
    cpu: cpus()[0]?.model ?? null,
    cores: cpus().length,
  },
  method: {
    path: `one yaw revolution per ${FRAMES} frames at the spawn point ` +
      "(god, notarget); the first revolution warms up, the second is timed",
    frameTime: "interval between consecutive requestAnimationFrame " +
      "timestamps with vsync and the frame-rate limit off and host_maxfps 0: " +
      "wall-clock time per frame, CPU and GPU (a GPU-bound frame holds the " +
      "next one back)",
    lowEnd: "approximation only: CDP CPU throttle 4x on the page's main " +
      "thread, DPR 1, 915x412 mobile viewport with touch; the GPU is this " +
      "machine's and is not throttled",
  },
  profiles: Object.fromEntries(
    PROFILE_NAMES.map((name) => [name, PROFILES[name]]),
  ),
  results,
};
const out = process.env.PERF_OUT ??
  `${ROOT}tools/browser/out/perf-${startedAt.replace(/[:.]/g, "-")}.json`;
mkdirSync(new URL(".", `file://${out}`).pathname, { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
console.log(`wrote ${out}`);
if (results.some((r) => r.problems.length > 0)) {
  console.error("some runs logged problems (see the JSON)");
  process.exit(1);
}
