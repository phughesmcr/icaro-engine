/**
 * The browser backend's child (session.ts): the game in a Playwright Chromium
 * with a fresh profile, served by a Vite dev server on 127.0.0.1, in lockstep,
 * answering the session protocol on its pipes. Engine modules are imported
 * from that server (/src/...), which gives the running game's own instances.
 * Runs under Node, as Playwright needs it. Web-only: no C counterpart.
 *
 *   browser_backend.js <the session's temporary folder>
 *
 * Importing it runs nothing and needs no Playwright: tools/browser/lib.js is
 * loaded only by open.
 */

import { Console } from "node:console";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { DataDir_Get } from "../../server/data_dir.ts";
import { Dev_Checkout } from "./checkout.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SHOT_DIR = join(ROOT, "tools", "dev", "out");

// Highest step in one call: Agent_Step clamps to it, this refuses instead
const MAX_TICS = 72 * 60;
const OPEN_TIMEOUT = 90_000;
const CLOSE_TIMEOUT = 3_000;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const BASES = ["id1", "rerelease", "librequake", "icaro"];
const RENDERERS = ["webgpu", "webgl"];
// marks a console.debug line as one of the engine console's
const CONSOLE_MARK = "\u0001icaro-console ";

// OPTIONS

/**
 * The origin of an ICARO_URL, which must name this machine: the dev tools
 * write engine state, and only ever on the developer's own server.
 */
export function Dev_LoopbackOrigin(url) {
  const parsed = new URL(url);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    LOOPBACK_HOSTS.includes(parsed.hostname) === false
  ) {
    throw new Error(
      "ICARO_URL: the browser backend only opens a server on this machine (" +
        LOOPBACK_HOSTS.join(", ") + "), not " + parsed.origin,
    );
  }
  return parsed.origin;
}

/**
 * session.ts DevOpenOptions checked for the browser: { base, game, renderer,
 * size, ref, checkout }, null where not asked for.
 */
export function Dev_BrowserOptions(options) {
  const {
    backend: _backend,
    base = "librequake",
    game,
    args = [],
    renderer = null,
    size = [1280, 720],
    ref = null,
    checkout = null,
    ...unknown
  } = options;
  if (Object.keys(unknown).length > 0) {
    throw new Error(
      "open: the browser backend has no option " +
        Object.keys(unknown).join(", "),
    );
  }
  if (BASES.includes(base) === false) {
    throw new Error(
      "open: base is one of " + BASES.join(", ") + ", not " +
        JSON.stringify(base),
    );
  }
  // the page takes its command line from the URL, which has no room for any
  // more (and gets none for these tools)
  if (Array.isArray(args) === false || args.length > 0) {
    throw new Error("open: the browser backend takes no engine args");
  }
  const games = game === undefined ? [] : Array.isArray(game) ? game : [game];
  if (games.length > 1) {
    throw new Error("open: the browser takes one game directory (?game=)");
  }
  if (
    games.length === 1 &&
    (typeof games[0] !== "string" ||
      /^[A-Za-z0-9_-]{1,32}$/.test(games[0]) === false)
  ) {
    throw new Error("open: bad game directory " + JSON.stringify(games[0]));
  }
  if (games.length === 1 && base === "icaro") {
    throw new Error('open: game can\'t be used with base "icaro"');
  }
  if (renderer !== null && RENDERERS.includes(renderer) === false) {
    throw new Error(
      "open: renderer is one of " + RENDERERS.join(", ") + ", not " +
        JSON.stringify(renderer),
    );
  }
  if (
    Array.isArray(size) === false || size.length !== 2 ||
    size.every((n) => Number.isInteger(n) && n > 0 && n <= 8192) === false
  ) {
    throw new Error("open: size is [width, height] in pixels");
  }
  if (ref !== null && checkout !== null) {
    throw new Error("open: give ref or checkout, not both");
  }
  if (checkout !== null && isAbsolute(String(checkout)) === false) {
    throw new Error("open: checkout is an absolute path");
  }
  return {
    base,
    game: games.length === 0 ? null : games[0],
    renderer,
    size,
    ref,
    checkout,
  };
}

/** The paks the page must find and mount for a base and game directory */
export function Dev_ContentPaks(base, game) {
  // url_config.ts URLCfg_BaseDirs: id's data is static/ itself
  const basedir = base === "id1" ? "static" : "static/" + base;
  const id1dir = base === "id1" ? "static" : basedir + "/id1";
  const paks = [id1dir + "/pak0.pak"];
  if (game !== null) paks.push(basedir + "/" + game + "/pak0.pak");
  return paks;
}

/**
 * Where shot writes: a relative name goes under tools/dev/out/, which git
 * ignores (a picture of registered content must never be committed), and may
 * not leave it. An absolute path is the script's own choice.
 */
export function Dev_ShotPath(file) {
  if (typeof file !== "string" || /\.png$/i.test(file) === false) {
    throw new Error("shot: a .png file name, not " + JSON.stringify(file));
  }
  if (isAbsolute(file) === true) return resolve(file);
  const path = resolve(SHOT_DIR, file);
  if (path.startsWith(SHOT_DIR + sep) === false) {
    throw new Error("shot: " + file + " leaves tools/dev/out/");
  }
  return path;
}

// THE SESSION

const log = [];
let lib = null; // tools/browser/lib.js
let browser = null;
let page = null;
let stop_server = null;
// whether the tree being served has src/app/dev/view.ts: a ref from before it
// still gets shot, with no freeze
let has_view = false;
let closing = false;

function record(kind, text) {
  for (const line of String(text).split("\n")) {
    const trimmed = line.trimEnd();
    if (trimmed !== "") log.push({ seq: log.length, kind, text: trimmed });
  }
}

function watch(target) {
  target.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (text.startsWith(CONSOLE_MARK) === true) {
      record("console", text.slice(CONSOLE_MARK.length));
    } else if (type === "error" || type === "assert" || type === "trace") {
      // the response listener below judges a failed load, by its status
      if (/^Failed to load resource/.test(text) === false) {
        record("error", text);
      }
    } else if (type === "warning") {
      record(lib.isGpuWarning(text) === true ? "gpu" : "warn", text);
    } else {
      record("console", text);
    }
  });
  target.on("pageerror", (err) => {
    record("error", "uncaught: " + (err.stack ?? err.message));
  });
  target.on("crash", () => record("error", "the page crashed"));
  target.on("response", (response) => {
    const status = response.status();
    if (
      status >= 400 &&
      (status === 404 && lib.allowed404(response.url())) === false
    ) {
      record("http", "HTTP " + status + ": " + response.url());
    }
  });
  target.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    // a media element cancels and reissues its own loads as it buffers
    if (
      closing === true ||
      (failure === "net::ERR_ABORTED" && request.resourceType() === "media")
    ) return;
    record("http", "request failed: " + request.url() + " " + failure);
  });
}

// Brings the log up to date: a round trip, so that the console events sent
// before it have arrived, and the WebGPU errors the in-page probe holds
async function flush() {
  const errors = await page.evaluate(() => {
    const list = globalThis.__smokeGpuErrors ?? [];
    globalThis.__smokeGpuErrors = [];
    return list;
  });
  for (const error of errors) record("gpu", error);
}

// Runs in the page, once the game is up: lockstep, the console tap and eval's
// load
async function setup(mark) {
  const con = await import(globalThis.__icaroDevSrc + "core/console.ts");
  const agent = await import(globalThis.__icaroDevSrc + "games/quake/agent.ts");
  let partial = "";
  let lines = [];
  // The console has one hook. Every line goes to the log (as a console.debug
  // the backend knows) and on to the agent's events.
  const tap = (text) => {
    agent.Agent_ConsoleHook(text);
    partial += agent.Agent_CleanText(text);
    const end = partial.lastIndexOf("\n");
    if (end < 0) return;
    for (const line of partial.slice(0, end).split("\n")) {
      if (line.trim() === "") continue;
      lines.push(line.trimEnd());
      console.debug(mark + line);
    }
    partial = partial.slice(end + 1);
  };
  globalThis.__icaroDev = {
    // again before each op: Agent_Detach and Agent_Attach take the hook
    hook: () => con.Con_SetAgentHook(tap),
    take: () => {
      const taken = lines;
      lines = [];
      return taken.join("\n");
    },
    load: (path) => {
      if (/^[a-z][a-z0-9+.-]*:/i.test(path) === true) {
        throw new Error(
          "load takes a path in the repository, not a URL: " + path,
        );
      }
      // "//host/x" and "\\host\x" would be another origin. The checkout's
      // files are where the page loads its own modules from (lib.devSrcUrl).
      const repo = globalThis.__icaroDevSrc.slice(0, -"src/".length);
      const url = new URL(
        repo + path.replace(/^[\\/]+/, ""),
        globalThis.location.origin + "/",
      );
      if (url.origin !== globalThis.location.origin) {
        throw new Error("load: " + path + " is outside the repository");
      }
      return import(url.href);
    },
  };
  agent.Agent_Attach("lockstep");
  globalThis.__icaroDev.hook();
}

async function open(options, dir) {
  if (browser !== null) throw new Error("open: the engine is already running");
  const opts = Dev_BrowserOptions(options);
  const external = process.env.ICARO_URL;
  if (external !== undefined) {
    Dev_LoopbackOrigin(external); // before anything is fetched
    if (opts.ref !== null || opts.checkout !== null) {
      throw new Error("open: ref and checkout can't be used with ICARO_URL");
    }
  }

  let root = ROOT;
  if (opts.ref !== null) {
    root = join(dir, "checkout");
    await Dev_Checkout(opts.ref, root);
  } else if (opts.checkout !== null) {
    root = opts.checkout;
  }
  // Vite compares real paths (macOS's temporary folder is behind a link)
  root = realpathSync(root) + sep;
  has_view = existsSync(join(root, "src/app/dev/view.ts"));

  lib = await import("../browser/lib.js");
  await lib.startServer({
    root,
    data: DataDir_Get(),
    started: (stop) => stop_server = stop,
  });

  // looked for first, so that the launcher never offers to download one
  const paks = Dev_ContentPaks(opts.base, opts.game);
  for (const pak of paks) {
    const response = await fetch(lib.ORIGIN + "/" + pak, { method: "HEAD" });
    if (response.ok === false) {
      throw new Error(
        "open: the server has no " + pak + " (data folder " + DataDir_Get() +
          ")",
      );
    }
  }

  browser = await lib.launchBrowser({
    headless: process.env.HEADED !== "1",
    extraArgs: ["--mute-audio"],
  });
  const [width, height] = opts.size;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  await context.addInitScript(lib.gpuErrorProbe);
  await context.addInitScript(lib.devSrcProbe, lib.devSrcUrl(root));
  page = await context.newPage();
  watch(page);

  const query = new URLSearchParams({ base: opts.base, sw: "off" });
  if (opts.game !== null) query.set("game", opts.game);
  if (opts.renderer !== null) query.set("renderer", opts.renderer);

  let fail;
  const fatal = new Promise((_resolve, reject) => fail = reject);
  fatal.catch(() => {});
  page.on("console", (msg) => {
    if (msg.text().startsWith("Icaro Engine Fatal Error") === true) {
      fail(new Error("open: " + msg.text()));
    }
  });
  const ready = (async () => {
    await lib.openGame(page, String(query), OPEN_TIMEOUT);
    if (new URL(page.url()).origin !== lib.ORIGIN) {
      throw new Error("open: the server sent the page to " + page.url());
    }
    await page.waitForFunction(
      () =>
        globalThis.icaro !== undefined && globalThis.cls !== undefined &&
        globalThis.renderer !== undefined,
      null,
      { timeout: OPEN_TIMEOUT, polling: 100 },
    );
    // quake.rc runs on the first frames
    await lib.waitFrames(page, 30);
  })();
  await Promise.race([ready, fatal]);

  // a silent fallback would make a two-renderer check mean nothing
  const renderer = await lib.backendOf(page);
  if (opts.renderer !== null && renderer !== opts.renderer) {
    throw new Error(
      "open: asked for " + opts.renderer + ", the page renders with " +
        renderer,
    );
  }
  const mounted = await page.evaluate(async () => {
    const pak = await import(globalThis.__icaroDevSrc + "core/pak.ts");
    return pak.COM_Mounts().packs.map((p) => p.path ?? p.pack.filename);
  });
  // any case: url_config.ts matches the mission packs' names so
  for (const pak of paks) {
    if (mounted.some((m) => m.toLowerCase() === pak.toLowerCase()) === false) {
      throw new Error(
        "open: the page did not mount " + pak + " (it has " +
          mounted.join(", ") + ")",
      );
    }
  }

  await page.evaluate(setup, CONSOLE_MARK);
}

// OPS

async function map(name) {
  if (typeof name !== "string" || /^[^"\s;]+$/.test(name) === false) {
    throw new Error("map: bad map name " + JSON.stringify(name));
  }
  await flush();
  const from = log.length;
  const state = await page.evaluate(async (name) => {
    const pak = await import(globalThis.__icaroDevSrc + "core/pak.ts");
    // checked before the running game ends
    if (await pak.COM_EnsureFile("maps/" + name + ".bsp") !== true) {
      return "missing";
    }
    const cmd = await import(globalThis.__icaroDevSrc + "core/cmd.ts");
    // so that the level counts as loaded only once the new one is
    cmd.Cmd_ExecuteString("disconnect", cmd.src_command);
    await globalThis.icaro.cmd("map " + name);
    const { sv } = await import(
      globalThis.__icaroDevSrc + "core/server/server.ts"
    );
    const client = await import(
      globalThis.__icaroDevSrc + "core/client/client.ts"
    );
    return sv.active === true &&
        sv.name.toLowerCase() === name.toLowerCase() &&
        client.cls.signon === client.SIGNONS ?
      "ok" :
      "failed";
  }, name);
  if (state === "missing") throw new Error('map: no map "' + name + '"');
  if (state !== "ok") {
    await flush();
    throw new Error(
      'map: "' + name + '" did not start\n' +
        log.slice(from).map((entry) => entry.text).join("\n"),
    );
  }
}

// dev and eval answer with the JSON of their result, made in the page, so that
// both backends turn values into JSON alike
async function dev([module, fn, ...rest]) {
  if (typeof module !== "string" || /^[a-z0-9_]+$/.test(module) !== true) {
    throw new Error("dev: bad module name " + JSON.stringify(module));
  }
  const json = await page.evaluate(async ({ module, fn, rest }) => {
    const mod = await import(
      globalThis.__icaroDevSrc + "app/dev/" + module + ".ts"
    );
    if (
      typeof fn !== "string" || Object.hasOwn(mod, fn) === false ||
      typeof mod[fn] !== "function"
    ) {
      throw new Error(
        "dev: " + module + " exports no function " + JSON.stringify(fn),
      );
    }
    return JSON.stringify(await mod[fn](...rest)) ?? "null";
  }, { module, fn, rest });
  return JSON.parse(json);
}

async function evaluate([source, ...rest]) {
  const json = await page.evaluate(async ({ source, rest }) => {
    const guard = await import(globalThis.__icaroDevSrc + "app/dev/guard.ts");
    guard.Dev_CheckWrite("eval");
    const fn = (0, eval)("(" + source + "\n)");
    if (typeof fn !== "function") throw new Error("eval takes a function");
    const result = await fn(globalThis.__icaroDev.load, ...rest);
    return JSON.stringify(result) ?? "null";
  }, { source, rest: rest.slice(0, 1) });
  return JSON.parse(json);
}

// Draws the screen as it stands now, without a tic, through view.ts so that a
// freeze holds. Lockstep's tics run in one task, so a level's pipeline warm-up
// (gl_warmup.ts), which holds the loading plaque over the view, may not have
// ended yet.
async function redraw(has_view) {
  const warmup = await import(globalThis.__icaroDevSrc + "render/gl_warmup.ts");
  while (warmup.R_WarmupPending() === true) {
    await new Promise((done) => setTimeout(done, 20));
  }
  await new Promise((done) => requestAnimationFrame(done));
  if (has_view === true) {
    const view = await import(globalThis.__icaroDevSrc + "app/dev/view.ts");
    view.draw();
  } else {
    const screen = await import(
      globalThis.__icaroDevSrc + "core/client/gl_screen.ts"
    );
    screen.SCR_UpdateScreen();
  }
}

// PNG of the page: the game's view and its 2D overlay
async function shot(file) {
  const path = Dev_ShotPath(file);
  await page.evaluate(redraw, has_view);
  const png = await page.screenshot({ type: "png" });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, png);
  return path;
}

// Mean luminance (0 to 255, Rec. 709 weights) of a picture shot wrote
async function stats(file) {
  const png = await readFile(Dev_ShotPath(file));
  return await page.evaluate(async (base64) => {
    const blob = await (await fetch("data:image/png;base64," + base64)).blob();
    const image = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return {
      width: image.width,
      height: image.height,
      luminance: sum / (data.length / 4),
    };
  }, png.toString("base64"));
}

async function run(op, args, dir) {
  if (op === "open") return await open(args[0] ?? {}, dir);
  if (page === null) throw new Error(op + ": open the session first");
  const alive = await page.evaluate(() => {
    globalThis.__icaroDev?.hook();
    return globalThis.__icaroDev !== undefined;
  });
  if (alive === false) {
    throw new Error(op + ": the page has reloaded; open a new session");
  }

  switch (op) {
    case "map":
      return await map(args[0]);
    case "cmd":
      return await page.evaluate(async (text) => {
        globalThis.__icaroDev.take();
        await globalThis.icaro.cmd(text);
        return globalThis.__icaroDev.take();
      }, args[0]);
    case "step": {
      const tics = args[0];
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      return await page.evaluate(
        ({ action, tics }) => globalThis.icaro.step(action, tics),
        { action: args[1] ?? {}, tics },
      );
    }
    case "dev":
      return await dev(args);
    case "eval":
      return await evaluate(args);
    case "shot":
      return await shot(args[0]);
    case "stats":
      return await stats(args[0]);
    case "mark":
      await flush();
      return log.length;
    case "log":
      await flush();
      return log.slice(args[0] ?? 0);
    default:
      throw new Error("unknown op " + JSON.stringify(op));
  }
}

// THE PROTOCOL

// Playwright's errors carry its call's name and the page's stack: keep what
// the engine said, as the headless child's replies do
function message(err) {
  if (err instanceof Error === false) return String(err);
  return err.message
    .replace(/^page\.\w+: (Error: )?/, "")
    .replace(/\n\s+at [\s\S]*$/, "");
}

function reply(id, body) {
  return new Promise((done) => {
    process.stdout.write(JSON.stringify({ id, ...body }) + "\n", done);
  });
}

// Ends Vite and Chromium, in less than the parent waits before killing this
// process, which would leave Vite running
async function shutdown(id) {
  if (closing === true) return;
  closing = true;
  const ended = Promise.allSettled([browser?.close(), stop_server?.()]);
  await Promise.race([
    ended,
    new Promise((done) => setTimeout(done, CLOSE_TIMEOUT)),
  ]);
  if (id !== undefined) await reply(id, { ok: true, result: null });
  process.exit(0);
}

function main() {
  const dir = process.argv[2];
  // stdout carries only replies: whatever this process prints goes to stderr,
  // which the parent quotes if it dies
  globalThis.console = new Console({
    stdout: process.stderr,
    stderr: process.stderr,
  });
  process.on("SIGTERM", () => shutdown());
  process.on("SIGINT", () => shutdown());

  let queue = Promise.resolve();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line === "") return;
    const { id, op, args } = JSON.parse(line);
    // not queued: a request that hangs must not keep this process alive
    if (op === "close") {
      shutdown(id);
      return;
    }
    queue = queue.then(async () => {
      try {
        const result = await run(op, args, dir);
        await reply(id, { ok: true, result: result ?? null });
      } catch (err) {
        await reply(id, { ok: false, error: message(err) });
      }
    });
  });
  lines.on("close", () => shutdown());
}

if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}
