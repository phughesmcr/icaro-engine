// Shared helpers for the browser smoke test (smoke.js) and the local
// performance harness (perf.js). Both run under Deno; Playwright and Vite
// are npm: packages (`deno task smoke`, `deno task perf`).
//
// The smoke test's first part plays Icaro's own base from the built client
// (startBuiltServer) and needs no game data. For everything else the page is the Vite dev server with LibreQuake from `deno task fetch-data`
// in the game data folder (src/platform/deno/data_dir.ts: $ICARO_DATA, else ~/.quake),
// which Vite serves as /static/librequake/. The run's Vite is given a data
// folder holding only LibreQuake (a temp folder linking <data>/librequake), so
// the intro page doesn't find a developer's own Quake data and the run is the
// same on every machine. Each run starts its own Vite from this checkout on a
// free 127.0.0.1 port (so it never tests another worktree's server); ICARO_URL=http://127.0.0.1:8137 uses a running
// `deno task serve` instead. On this local host the intro page counts the
// server's LibreQuake as installed (intro.ts introLocalLibreQuake), so the
// game reads it from the server by URL and nothing is downloaded into the
// browser: a ?map= page starts at once, and the first page without one shows
// the launcher, whose main button openGame presses. A page without ?map= or
// ?base= is offered Icaro's base there (which starts its start map), so name
// base=librequake.

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { chromium, firefox, webkit } from "playwright";

/** `deno run` of this checkout's Vite. The version is deno.json's `vite`
 * import. */
const VITE_RUN = [
  "run",
  "-A",
  "--config",
  fileURLToPath(new URL("../../deno.json", import.meta.url)),
  "vite",
];

/** `deno run` of the Vite installed in the cwd, another checkout (a session's
 * ref or checkout). It takes that checkout's own deno.json: under another,
 * Vite's package imports don't resolve. `manual` because a commit from before
 * the Deno toolchain says "nodeModulesDir": "none". */
const VITE_RUN_THERE = [
  "run",
  "-A",
  "--node-modules-dir=manual",
  "node_modules/vite/bin/vite.js",
];

import { DataDir_Get } from "../../src/platform/deno/data_dir.ts";
import { BASE_PAK_PATH } from "../../content/base/gen/build.ts";
import { Base_DevPak } from "../../content/base/gen/dev_pak.ts";
import {
  ENGINE_PAK_PATH,
  EnginePak_Build,
} from "../../content/base/gen/engine_pak.ts";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOST = "127.0.0.1";

/** The server's origin, set by startServer. */
export let ORIGIN = "";

/**
 * LibreQuake's first pak, which `deno task fetch-data` unpacks for the game,
 * in the data folder.
 */
const LQ_DIR = DataDir_Get() + "librequake";
const LQ_PAK = LQ_DIR + "/id1/pak0.pak";

/**
 * Requests that are allowed to fail with a 404, by exact path. Each is a probe
 * for optional data that LibreQuake or Icaro's base doesn't have; the browser
 * logs every 404 as a console error, and any other 404 fails the run.
 */
export const ALLOWED_404 = new Map([
  // apps/web/src/intro.ts introLocalPaks: on a local development
  // host the intro page HEADs id1's pak0.pak (userdata.ts udPakKey) to offer
  // a developer's own Quake data. LibreQuake tests have none.
  ["/static/pak0.pak", "Intro_LocalPaks: no id1 pak0.pak on this host"],
  // src/fs/game_files.ts comAddPakSequence: loads pak0.pak, pak1.pak, ... until
  // one is missing, then retries that name in upper case. LibreQuake ships
  // pak0 and pak1, so pak2 ends the sequence.
  [
    "/static/librequake/id1/pak2.pak",
    "COM_AddPakSequence: end of LibreQuake's pak sequence",
  ],
  [
    "/static/librequake/id1/PAK2.PAK",
    "COM_AddPakSequence: upper-case retry at the end of the sequence",
  ],
]);

/** Whether LibreQuake has been fetched into the data folder. */
export function haveLibreQuake() {
  return existsSync(LQ_PAK);
}

/** Fails with a message when LibreQuake hasn't been fetched. */
export function requireLibreQuake() {
  if (haveLibreQuake() === false) {
    throw new Error(
      `${LQ_PAK} is missing: run \`deno task fetch-data\` first`,
    );
  }
}

/**
 * What startServer started, for a report: { mode: "dev" | "prod" | "external",
 * outDir, buildMs, assets }. For "prod", outDir is the temp folder `vite
 * build` wrote and `assets` lists its scripts, styles and wasm with raw and
 * gzip sizes.
 */
export const SERVER = {
  mode: "dev",
  outDir: null,
  buildMs: null,
  assets: [],
};

/**
 * What `vite build` leaves out of outDir: apps/web/'s static/, manifest and sw.js
 * as links, and Icaro's two paks built from content/base/ (tools/client-build/build.js copies
 * and writes the same). static/ is a folder of links, so that the paks aren't
 * written into the checkout.
 */
async function linkPublicFiles(outDir) {
  for (const name of ["manifest.webmanifest", "sw.js"]) {
    symlinkSync(ROOT + "apps/web/" + name, join(outDir, name));
  }
  mkdirSync(join(outDir, "static"));
  for (const name of readdirSync(ROOT + "apps/web/static")) {
    symlinkSync(ROOT + "apps/web/static/" + name, join(outDir, "static", name));
  }
  const paks = [
    [BASE_PAK_PATH, Base_DevPak(ROOT + "content/base")],
    [ENGINE_PAK_PATH, Base_DevPak(ROOT + "content/base", EnginePak_Build)],
  ];
  for (const [path, pak] of paks) {
    const file = join(outDir, "static", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await pak.get());
  }
}

/**
 * Starts Vite from this checkout on a free port, or uses ICARO_URL. Sets
 * ORIGIN and returns a function that stops the server it started.
 *
 * `production: true` runs `vite build` into a new temp folder (build options
 * on the command line: vite.config.ts is not edited for this), then serves it
 * with `vite preview`. The build holds only what Vite bundles, so the files
 * the page loads by URL (static/, the manifest, sw.js, Icaro's paks) are added
 * by linkPublicFiles.
 * The temp folder is removed when the returned function is called.
 *
 * For the developer tools' browser backend (tools/dev/browser_backend.js):
 * `root` serves another checkout (a path ending in a separator, without
 * `production`), `data` gives Vite that game data folder instead of the
 * LibreQuake-only one, and `started` gets the stop function as soon as there
 * is a process to stop. The stop function resolves once Vite has exited.
 */
export async function startServer(
  { production = false, root = ROOT, data = null, started = null } = {},
) {
  if (process.env.ICARO_URL !== undefined) {
    ORIGIN = new URL(process.env.ICARO_URL).origin;
    if (await serverUp() === false) {
      throw new Error(`ICARO_URL: nothing answers at ${ORIGIN}`);
    }
    console.log(`using the server at ${ORIGIN}`);
    SERVER.mode = "external";
    return () => {};
  }
  DEV_SRC = devSrcUrl(root);
  let outDir = null;
  if (production) {
    outDir = mkdtempSync(join(tmpdir(), "icaro-perf-dist-"));
    const started = Date.now();
    console.log(`vite build -> ${outDir}`);
    await run(process.execPath, [
      ...VITE_RUN,
      "build",
      "--outDir",
      outDir,
      "--emptyOutDir",
      "--sourcemap",
      "false",
      "--logLevel",
      "warn",
    ]);
    await linkPublicFiles(outDir);
    SERVER.mode = "prod";
    SERVER.outDir = outDir;
    SERVER.buildMs = Date.now() - started;
    SERVER.assets = listAssets(join(outDir, "assets"));
  }
  // a data folder with LibreQuake alone (see the top of this file)
  let dataDir = data;
  if (data === null) {
    dataDir = mkdtempSync(join(tmpdir(), "icaro-data-"));
    symlinkSync(LQ_DIR, join(dataDir, "librequake"));
  }
  const port = await freePort();
  ORIGIN = `http://${HOST}:${port}`;
  const args = production ?
    [
      "preview",
      "--outDir",
      outDir,
      "--host",
      HOST,
      "--port",
      String(port),
      "--strictPort",
    ] :
    ["--host", HOST, "--port", String(port), "--strictPort"];
  // Vite allows one dev server per checkout. A developer tool's session runs
  // beside others of its script, and beside a `deno task serve`.
  if (data !== null && !production && hasBypassLock(root)) {
    args.push("--bypass-lock");
  }
  const child = spawnVite(args, dataDir, root);
  const exited = new Promise((resolve) => child.process.on("exit", resolve));
  const stop = () => {
    child.process.kill();
    if (data === null) {
      // the link first, so removing the folder can't reach the real data
      try {
        unlinkSync(join(dataDir, "librequake"));
        rmSync(dataDir, { recursive: true, force: true });
      } catch { /* already gone */ }
    }
    if (outDir !== null) {
      // the links first, so removing the folder can't reach the checkout
      for (const name of ["static", "manifest.webmanifest", "sw.js"]) {
        try {
          unlinkSync(join(outDir, name));
        } catch { /* already gone */ }
      }
      rmSync(outDir, { recursive: true, force: true });
    }
    return exited;
  };
  started?.(stop);
  await waitForServer(child, stop);
  return stop;
}

/** Icaro's base pak under the site's root (content/base/gen/build.ts). */
const BASE_PAK_URL = "/static/" + BASE_PAK_PATH;

/**
 * Builds the client as it is deployed (`deno task client-build`, into
 * apps/web/dist/: Vite's bundle, sw.js with its precache list, and
 * Icaro's base pak built from content/base/) and serves it with `vite preview` from an
 * empty data folder, so only what dist/ holds is served. Uncommitted changes
 * are built too (--allow-dirty), but a new file must be `git add`ed first: the
 * build fails on a bundled file git doesn't track. Sets ORIGIN
 * and returns an async function that stops the server and resolves once it is
 * gone, which is how the smoke test goes offline. ICARO_URL doesn't apply.
 * Throws if the client can't be built or the base pak isn't served.
 */
export async function startBuiltServer() {
  await run("deno", ["task", "client-build", "--allow-dirty"]);
  const dataDir = mkdtempSync(join(tmpdir(), "icaro-data-"));
  const port = await freePort();
  ORIGIN = `http://${HOST}:${port}`;
  const child = spawnVite([
    "preview",
    "--outDir",
    ROOT + "apps/web/dist",
    "--host",
    HOST,
    "--port",
    String(port),
    "--strictPort",
  ], dataDir);
  const stop = async () => {
    if (child.process.exitCode === null && child.process.signalCode === null) {
      const exited = new Promise((resolve) =>
        child.process.on("exit", resolve)
      );
      child.process.kill();
      await exited;
    }
    rmSync(dataDir, { recursive: true, force: true });
  };
  await waitForServer(child, stop);
  const response = await fetch(ORIGIN + BASE_PAK_URL);
  const magic = new TextDecoder().decode(
    (await response.arrayBuffer()).slice(0, 4),
  );
  if (response.ok === false || magic !== "PACK") {
    await stop();
    throw new Error(
      `the built client doesn't serve the base pak: ${BASE_PAK_URL} answered ` +
        `HTTP ${response.status}`,
    );
  }
  return stop;
}

/** Whether the checkout's Vite has --bypass-lock (an older one refuses it). */
function hasBypassLock(root) {
  return readFileSync(root + "node_modules/vite/dist/node/cli.js", "utf8")
    .includes("--bypass-lock");
}

/** Starts Vite with `dataDir` as its game data folder, keeping its output.
 * Its stdin is a pipe from this process, and it exits when that closes
 * (vite.config.ts), so it ends with this process even when this is killed.
 * Another checkout's Vite does so if its vite.config.ts does. */
function spawnVite(args, dataDir, cwd = ROOT) {
  const vite = cwd === ROOT ? VITE_RUN : VITE_RUN_THERE;
  const child = {
    process: spawn(process.execPath, [...vite, ...args], {
      cwd,
      env: {
        ...process.env,
        ICARO_DATA: dataDir,
        ICARO_VITE_EXIT_WITH_STDIN: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    }),
    output: "",
  };
  child.process.stdout.on("data", (d) => child.output += d);
  child.process.stderr.on("data", (d) => child.output += d);
  return child;
}

/** Waits until ORIGIN answers; calls stop and throws if it never does. */
async function waitForServer(child, stop) {
  const deadline = Date.now() + 30_000;
  while (await serverUp() === false) {
    if (child.process.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error("Vite didn't start:\n" + child.output);
    }
    await sleep(250);
  }
}

/** Runs a command to completion; rejects with its output on failure. */
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => output += d);
    child.stderr.on("data", (d) => output += d);
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve(output);
      else {
        reject(
          new Error(`${command} ${args.join(" ")} exited ${code}:\n${output}`),
        );
      }
    });
  });
}

/** The built scripts, styles and wasm under `dir`, with raw and gzip bytes. */
function listAssets(dir) {
  const assets = [];
  for (const name of readdirSync(dir).sort()) {
    if (/\.(js|css|wasm)$/.test(name) === false) continue;
    const file = join(dir, name);
    if (statSync(file).isFile() === false) continue;
    const bytes = readFileSync(file);
    assets.push({
      name,
      bytes: bytes.length,
      gzipBytes: gzipSync(bytes).length,
    });
  }
  return assets;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, HOST, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function serverUp() {
  try {
    const response = await fetch(ORIGIN + "/", {
      signal: AbortSignal.timeout(1000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The browsers the smoke test can drive: Playwright's own builds of each, which
 * are not the Firefox and Safari people install.
 */
export const BROWSERS = ["chromium", "firefox", "webkit"];

/**
 * Chromium flags. `channel: "chromium"` is Chromium's new headless mode (the
 * full browser), which gets a real GPU adapter for WebGPU on macOS; the
 * default headless shell has none. On Linux without a GPU, SWIFTSHADER=1 asks
 * for SwiftShader's software Vulkan for WebGPU and WebGL.
 *
 * `browser: "firefox"` or `"webkit"` launches that one instead, without flags.
 */
export async function launchBrowser(
  { headless = true, extraArgs = [], browser = "chromium" } = {},
) {
  if (browser === "firefox") return await launchFirefox(headless);
  if (browser === "webkit") return await webkit.launch({ headless });
  const args = [
    "--enable-unsafe-webgpu",
    "--ignore-gpu-blocklist",
    ...extraArgs,
  ];
  if (process.env.SWIFTSHADER === "1") {
    args.push(
      "--enable-features=Vulkan",
      "--use-vulkan=swiftshader",
      "--use-webgpu-adapter=swiftshader",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--disable-vulkan-surface",
    );
  }
  // CHANNEL=chrome tests the installed Google Chrome instead
  const channel = process.env.CHANNEL ?? "chromium";
  return await chromium.launch({ channel, headless, args });
}

/**
 * On macOS, Playwright's Firefox gets a home folder of its own. It exits with
 * "Could not find profile folder" when macOS refuses it
 * ~/Library/Application Support/Firefox ("Operation not permitted", seen on
 * macOS 27.3 from a shell that couldn't create that folder either), and
 * CFFIXED_USER_HOME moves that folder.
 */
async function launchFirefox(headless) {
  if (process.platform !== "darwin") return await firefox.launch({ headless });
  const home = mkdtempSync(join(tmpdir(), "icaro-firefox-"));
  const launched = await firefox.launch({
    headless,
    env: { ...process.env, CFFIXED_USER_HOME: home },
  });
  // after close() and not on "disconnected", which comes while a Firefox that
  // ran only briefly still writes there
  const close = launched.close.bind(launched);
  launched.close = async () => {
    await close();
    // macOS gives the folders it makes there an ACL that denies deleting them
    spawnSync("chmod", ["-RN", home]);
    rmSync(home, { recursive: true, force: true });
  };
  return launched;
}

/**
 * Why pages of `context` get no WebGPU device, or null when they get one. Asks
 * on a blank page of the server's origin (WebGPU needs a secure context).
 */
export async function webgpuMissing(context) {
  const page = await context.newPage();
  const url = ORIGIN + "/__webgpu_probe";
  await page.route(
    url,
    (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(url);
  const missing = await page.evaluate(async () => {
    if (navigator.gpu === undefined) return "no navigator.gpu";
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter === null) return "requestAdapter() gave no adapter";
      await adapter.requestDevice();
      return null;
    } catch (e) {
      return String(e);
    }
  });
  await page.close();
  return missing;
}

// Runs in the page before its scripts: records every uncaptured WebGPU error
// (validation, out-of-memory, internal) and device loss. Chrome also logs
// validation errors to the console, but stops after a few; this sees all of
// them. Three.js sets device.onuncapturederror itself, so this listens
// alongside it rather than replacing it.
// It also lists the render pipelines the page creates, which is how a test
// sees three.js rebuild the scene's pipelines, and counts the ones still being
// compiled in the background.
export function gpuErrorProbe() {
  globalThis.__smokeGpuErrors = [];
  globalThis.__smokePipelines = [];
  globalThis.__smokePipelinesPending = 0;
  if (typeof GPUAdapter === "undefined") return;
  for (const name of ["createRenderPipeline", "createRenderPipelineAsync"]) {
    const create = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (...args) {
      const d = args[0];
      // the colour and depth formats say which render target a pipeline is for
      globalThis.__smokePipelines.push(
        `${d?.label ?? "(no label)"} ` +
          `[${d?.fragment?.targets?.map((t) => t?.format).join(",")}] ` +
          `${d?.depthStencil?.format}`,
      );
      const made = create.apply(this, args);
      if (made instanceof Promise) {
        globalThis.__smokePipelinesPending++;
        const done = () => globalThis.__smokePipelinesPending--;
        made.then(done, done);
      }
      return made;
    };
  }
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args);
    device.addEventListener("uncapturederror", (event) => {
      const e = event.error;
      globalThis.__smokeGpuErrors.push(
        (e?.constructor?.name ?? "GPUError") + ": " + (e?.message ?? ""),
      );
    });
    device.lost.then((info) => {
      // destroy() on teardown is expected; any other reason isn't
      if (info.reason !== "destroyed") {
        globalThis.__smokeGpuErrors.push(
          "device lost: " + info.reason + " " + info.message,
        );
      }
    });
    return device;
  };
}

/**
 * The URL that `<root>src/` has on the Vite dev server serving that checkout.
 * Vite's root is apps/web/ (vite.config.ts), so the page loads modules outside it
 * as /@fs/ URLs, and an import by any other URL would be a second copy of the
 * module. A checkout from before web/ existed serves them at /src/.
 */
export function devSrcUrl(root = ROOT) {
  if (existsSync(join(root, "apps", "web", "index.html")) === false) {
    return "/src/";
  }
  const path = realpathSync(root).replaceAll(sep, "/");
  return "/@fs" + (path.startsWith("/") ? "" : "/") + path + "/src/";
}

/** Runs in the page before its scripts: where engine modules load from. */
export function devSrcProbe(src) {
  globalThis.__icaroDevSrc = src;
}

/** devSrcUrl for the checkout startServer serves. */
let DEV_SRC = devSrcUrl();

/**
 * Opens a page that records problems into `problems` (an array of strings):
 * console errors, uncaught page errors, failed requests and 404s outside
 * ALLOWED_404, and WebGPU warnings and errors from the console. Call
 * checkGpuErrors(page, problems) to collect the WebGPU errors the in-page
 * probe saw. `allowed(url)` says which 404s are expected, for content whose
 * probes ALLOWED_404 doesn't list.
 */
export async function openPage(
  context,
  problems,
  { allowed = allowed404 } = {},
) {
  const page = await context.newPage();
  await page.addInitScript(gpuErrorProbe);
  await page.addInitScript(devSrcProbe, DEV_SRC);
  page.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === "error") {
      // The browser's "Failed to load resource" line for a 404 carries the
      // URL only in its location; the response handler below judges it
      const url = msg.location()?.url ?? "";
      if (/^Failed to load resource/.test(text) && allowed(url)) return;
      problems.push(`console.error: ${text}${url !== "" ? ` (${url})` : ""}`);
    } else if (
      type === "warning" && isGpuWarning(text) &&
      FIREFOX_ADAPTER_NOTE.test(text) === false
    ) {
      problems.push(`console.warning: ${text}`);
    }
  });
  page.on("pageerror", (err) => {
    problems.push(`pageerror: ${err.stack ?? err.message}`);
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 400 && !(status === 404 && allowed(response.url()))) {
      problems.push(`HTTP ${status}: ${response.url()}`);
    }
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    // Two kinds of abort are expected: closing the page (closePage) aborts
    // its pending loads, and a media element (the CD-track <audio>,
    // cd_audio.ts) cancels and reissues its own loads as it buffers
    if (
      failure === "net::ERR_ABORTED" &&
      (closing.has(page) || request.resourceType() === "media")
    ) return;
    // Firefox reports the media element's case as this, while the track plays
    if (
      failure === "NS_ERROR_PARSED_DATA_CACHED" &&
      request.resourceType() === "media"
    ) return;
    problems.push(
      `request failed: ${request.url()} ${failure} ` +
        `(${request.resourceType()})`,
    );
  });
  return page;
}

/**
 * Firefox's answer to three.js asking for a "compatibility" adapter: it gives a
 * "core" one, which is what WebGPU says a browser without the other does.
 */
const FIREFOX_ADAPTER_NOTE =
  /User requested a WebGPU adapter with `featureLevel: "compatibility"`/;

/** Pages closePage is closing: their aborted loads are expected. */
const closing = new WeakSet();

/**
 * Collects the page's last WebGPU errors into problems, then closes it.
 */
export async function closePage(page, problems) {
  await checkGpuErrors(page, problems);
  closing.add(page);
  await page.close();
}

export function allowed404(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === ORIGIN && ALLOWED_404.has(parsed.pathname);
  } catch {
    return false;
  }
}

// Chrome logs WebGPU validation errors as console warnings, e.g.
// "[Buffer "x"] used in submit while destroyed." followed by the call that
// failed ("While calling [Queue].Submit(...)"), and three.js warns when
// WebGPU falls back. Other warnings (WebGL driver performance notes, the
// service worker) don't fail the run.
export function isGpuWarning(text) {
  return /WebGPU|\bGPU\w*(Validation|OutOfMemory|Internal)Error|While (calling|encoding|validating)|\[(Buffer|Texture|TextureView|BindGroup|BindGroupLayout|RenderPipeline|ComputePipeline|ShaderModule|Sampler|CommandBuffer|CommandEncoder|RenderPassEncoder|Queue|Device|QuerySet|PipelineLayout)\b|\[Invalid /
    .test(text);
}

/**
 * The labels of the WebGPU render pipelines the page has created, in order
 * (none on WebGL2). Three.js labels each with its material
 * (`renderPipeline_<material name or type>_<material id>`); the probe adds the
 * colour and depth formats.
 */
export function pipelineLabels(page) {
  return page.evaluate(() => globalThis.__smokePipelines);
}

/**
 * Waits until no WebGPU render pipeline is being compiled in the background,
 * as warmup.ts's are: it compiles in stages, and on a slow machine goes on
 * after the loading plaque has gone. WebGL has none to wait for.
 */
export async function waitForPipelines(page) {
  await page.waitForFunction(
    () => globalThis.__smokePipelinesPending === 0,
    undefined,
    { timeout: 60_000, polling: 50 },
  );
}

/** Moves the in-page probe's WebGPU errors into problems. */
export async function checkGpuErrors(page, problems) {
  const errors = await page.evaluate(() => {
    const list = globalThis.__smokeGpuErrors ?? [];
    globalThis.__smokeGpuErrors = [];
    return list;
  });
  for (const e of errors) problems.push(`WebGPU: ${e}`);
}

/**
 * Loads `/?<query>`, presses the launcher's main button if it shows, and waits
 * until `map` is in play and frames are being drawn. Returns { backend, ms }.
 */
export async function loadMap(page, query, map, { timeout = 120_000 } = {}) {
  const start = Date.now();
  await openGame(page, query, timeout);
  await waitForMap(page, map, timeout);
  return { backend: await backendOf(page), ms: Date.now() - start };
}

/**
 * Loads `/?<query>` with no map, as a player first sees LibreQuake or id's
 * data: quake.rc starts the attract demos. Waits until a demo is playing and frames are
 * being drawn. Returns { backend, ms, map }.
 */
export async function loadDemo(page, query, { timeout = 120_000 } = {}) {
  const start = Date.now();
  await openGame(page, query, timeout);
  await page.waitForFunction(
    () =>
      globalThis.cls !== undefined && globalThis.cls.demoplayback === true &&
      globalThis.cls.signon === 4 && globalThis.cl.worldmodel !== null,
    null,
    { timeout, polling: 100 },
  );
  await waitFrames(page, 120);
  const map = await page.evaluate(() => globalThis.cl.worldmodel.name);
  return { backend: await backendOf(page), ms: Date.now() - start, map };
}

/** Waits until the engine has started and is drawing frames. */
export async function waitForEngine(page, timeout = 60_000) {
  await page.waitForFunction(
    () =>
      globalThis.icaro !== undefined && globalThis.cls !== undefined &&
      globalThis.renderer !== undefined,
    null,
    { timeout, polling: 100 },
  );
  // quake.rc runs on the first frames
  await waitFrames(page, 30);
}

export function backendOf(page) {
  return page.evaluate(() =>
    globalThis.renderer.backend.isWebGPUBackend === true ? "webgpu" : "webgl"
  );
}

export async function openGame(page, query, timeout) {
  await page.goto(`${ORIGIN}/?${query}`);
  // Either the intro page or the game: the intro page shows only on the
  // context's first page without a ?map=, until its Play button is pressed
  const intro = page.locator("#intro button.intro-main");
  await page.waitForFunction(
    () =>
      document.querySelector("#intro button.intro-main") !== null ||
      globalThis.cls !== undefined,
    null,
    { timeout },
  );
  if (await intro.count() > 0) await intro.click();
}

/**
 * Waits until the client is fully signed on to `map` (what the agent API
 * calls ready: apps/headless/agent/clock.ts agentReady) and the renderer has
 * drawn frames since. apps/web/src/engine_start.ts (the engine half of apps/web/src/main.ts)
 * exposes cls, cl, localServer, scene and renderer on window for debugging;
 * renderer.info counts the frames three.js has rendered.
 */
export async function waitForMap(page, map, timeout = 120_000) {
  await page.waitForFunction(
    (name) =>
      globalThis.cls !== undefined && globalThis.cls.signon === 4 &&
      globalThis.cl.worldmodel !== null &&
      globalThis.cl.worldmodel.name === "maps/" + name + ".bsp",
    map,
    { timeout, polling: 100 },
  );
  await waitFrames(page, 30);
}

/** Waits until three.js has rendered `count` more frames with draw calls. */
export async function waitFrames(page, count, timeout = 60_000) {
  const first = await page.evaluate(() => globalThis.renderer.info.frame);
  await page.waitForFunction(
    ([first, count]) =>
      globalThis.renderer.info.frame >= first + count &&
      globalThis.renderer.info.render.drawCalls > 0,
    [first, count],
    { timeout, polling: 50 },
  );
}
