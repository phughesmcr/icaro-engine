/// <reference lib="dom" />
// Browser smoke test on the WebGPU and WebGL2 backends, in headless Chromium
// by default.
// First Icaro's own base from the built client, which needs no game data: its
// map, the console, the menu, the status bar, the same map after a second load
// with a save from the server Worker, and a reload of that with the web server
// stopped. Then LibreQuake maps, changing map and turning fog on and off
// through the console. It fails on any console error, page error, unexpected
// failed request or WebGPU validation error. See README.md.
//
// Usage (from the repository root): deno task smoke
//   SMOKE_RENDERERS=webgl   only these backends (comma-separated)
//   SMOKE_BROWSERS=webkit   these browsers (comma-separated): chromium,
//                           firefox, webkit (Playwright's builds)
//   HEADED=1                show the browser window
//   SWIFTSHADER=1           software Vulkan for WebGPU (Linux CI, lib.ts)

import { Buffer } from "node:buffer";
import { mkdirSync } from "node:fs";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright";

import {
  backendOf,
  type BrowserName,
  BROWSERS,
  checkGpuErrors,
  closePage,
  haveLibreQuake,
  launchBrowser,
  loadDemo,
  loadMap,
  openPage,
  ORIGIN,
  pipelineLabels,
  type RendererName,
  requireLibreQuake,
  ROOT,
  startBuiltServer,
  startServer,
  waitForEngine,
  waitForMap,
  waitForPipelines,
  waitFrames,
  webgpuMissing,
} from "./lib.ts";
import { BASE_PAK_PATH } from "../../content/base/gen/build.js";
import { ENGINE_PAK_PATH } from "../../content/base/gen/engine_pak.js";

const OUT = ROOT + "tools/browser/out/";
// software rendering (CI) draws a smaller window in reasonable time
const VIEWPORT = process.env.SWIFTSHADER === "1" ?
  { width: 640, height: 360 } :
  { width: 1280, height: 720 };
/** The comma-separated values of an option, each one of `known`. */
function list<T extends string>(
  option: string,
  what: string,
  known: readonly T[],
  fallback: string,
): T[] {
  return (process.env[option] ?? fallback)
    .split(",").map((v) => v.trim()).filter((v) => v !== "")
    .map((v) => {
      const found = known.find((k) => k === v);
      if (found === undefined) {
        throw new Error(`${option}: unknown ${what} "${v}"`);
      }
      return found;
    });
}
const RENDERERS: RendererName[] = list(
  "SMOKE_RENDERERS",
  "renderer",
  ["webgpu", "webgl"],
  "webgpu,webgl",
);
const SELECTED = list("SMOKE_BROWSERS", "browser", BROWSERS, "chromium");

/** What the last line reports beside passes: every check that didn't run. */
const skips: string[] = [];
function skip(what: string, why: string): void {
  skips.push(what);
  console.log(`SKIP ${what}: ${why}`);
}

/** How output names a run: Chromium's by the renderer alone. */
function label(browser: BrowserName, renderer: RendererName): string {
  return browser === "chromium" ? renderer : `${browser} ${renderer}`;
}

// Waits until the console is open or closed, as the agent API reports it
// (api.ts agentUIText: the observation says "ui=console" while it is open)
async function waitForConsole(page: Page, open: boolean): Promise<void> {
  await page.waitForFunction(
    (open) =>
      window.icaro.observe({ ents: 0, events: false })
        .includes("ui=console") === open,
    open,
    { timeout: 10_000, polling: 50 },
  );
}

/**
 * Types one console command. The backquote key is bound to toggleconsole,
 * which runs from the command buffer on the next frame, so each step waits
 * for the console to open or close before the next key. `closes` is for
 * commands that close the console themselves (map: hostMapF).
 */
async function consoleCommand(
  page: Page,
  text: string,
  { closes = false }: { closes?: boolean } = {},
): Promise<void> {
  await page.keyboard.press("Backquote");
  await waitForConsole(page, true);
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press("Enter");
  if (closes) return;
  await page.keyboard.press("Backquote");
  await waitForConsole(page, false);
}

/** The fog density the `fog` command reports (fog.ts Fog_FogCommand). */
async function fogDensity(page: Page): Promise<number> {
  const text = await page.evaluate(() => window.icaro.cmd("fog"));
  // The last one: the output can also hold an earlier `fog` typed into the
  // console
  const match = [...text.matchAll(/"density" is "([^"]*)"/g)].at(-1);
  if (match === undefined) throw new Error(`no fog density in:\n${text}`);
  return Number(match[1]);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function step(
  name: string,
  problems: string[],
  page: Page,
  fn: () => Promise<void>,
): Promise<void> {
  const start = Date.now();
  await fn();
  await checkGpuErrors(page, problems);
  const ok = problems.length === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${Date.now() - start} ms)`);
  if (!ok) throw new Error(`${name}:\n  ${problems.join("\n  ")}`);
}

/**
 * `work`, rejected as soon as a problem is recorded: a base that can't load
 * stops at once instead of at a wait's timeout.
 */
async function unlessProblem(
  problems: string[],
  work: Promise<void>,
): Promise<void> {
  let done = false;
  const watch = async () => {
    while (done === false && problems.length === 0) await sleep(100);
    if (done === false) throw new Error(problems.join("\n  "));
  };
  try {
    await Promise.race([work, watch()]);
  } finally {
    done = true;
    // the loser of the race settles later (the page closes under it)
    work.catch(() => {});
  }
}

/** A step of the base run: step(), failing on the first problem. */
function baseStep(
  name: string,
  problems: string[],
  page: Page,
  fn: () => Promise<void>,
): Promise<void> {
  return step(name, problems, page, async () => {
    try {
      await unlessProblem(problems, fn());
    } catch (e) {
      console.log(`FAIL ${name}`);
      throw new Error(`${name}:\n  ${message(e)}`, { cause: e });
    }
  });
}

/** Waits for the observation's `ui=` line: "menu:main", or null in game. */
async function waitForUI(page: Page, ui: string | null): Promise<void> {
  await page.waitForFunction(
    (ui) => {
      const text = window.icaro.observe({ ents: 0, events: false });
      return ui === null ? !text.includes("ui=") : text.includes("ui=" + ui);
    },
    ui,
    { timeout: 10_000, polling: 50 },
  );
}

/**
 * The top right of the view, where only the HUD draws, as the engine draws it
 * (icaro.screen_rgba): the HUD is on the game canvas, which a page screenshot
 * may not capture on a software WebGPU device.
 */
async function statusBar(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(() => {
    const view = window.icaro.screen_rgba(160, 0, true);
    const rows = Math.floor(view.height / 8);
    const left = Math.floor(view.width * 2 / 3);
    const out: number[] = [];
    for (let y = 0; y < rows; y++) {
      const row = y * view.width * 4;
      out.push(...view.data.subarray(row + left * 4, row + view.width * 4));
    }
    return out;
  });
  return Buffer.from(bytes);
}

/** Icaro's own paks, as the site serves them */
const ICARO_PAKS = ["static/" + BASE_PAK_PATH, "static/" + ENGINE_PAK_PATH];

/** The first visit to Icaro's base, and play in it. */
async function playBase(
  page: Page,
  problems: string[],
  renderer: RendererName,
  name: string,
): Promise<void> {
  await baseStep(`${name}: base boot`, problems, page, async () => {
    await page.goto(`${ORIGIN}/?base=icaro&renderer=${renderer}`);
    const play = page.locator("#intro button.intro-main");
    await play.waitFor({ timeout: 60_000 });
    // Press Play once the service worker controls the page, as a person is
    // slower than its install: it then sees the engine's request for the pak
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      null,
      { timeout: 60_000 },
    );
    await play.click();
    await waitForEngine(page);
    const backend = await backendOf(page);
    if (backend !== renderer) {
      problems.push(
        `asked for ${renderer} but three.js runs the ${backend} backend`,
      );
    }
  });

  // Play alone gets here: no command is typed (engine_start.ts)
  await baseStep(`${name}: base map start`, problems, page, async () => {
    await waitForMap(page, "start", 60_000);
  });

  await baseStep(`${name}: base console`, problems, page, async () => {
    await consoleCommand(page, "version");
    await waitFrames(page, 10);
  });

  await baseStep(`${name}: base menu`, problems, page, async () => {
    await page.keyboard.press("Escape");
    await waitForUI(page, "menu:main");
    await waitFrames(page, 10);
    await page.keyboard.press("Escape");
    await waitForUI(page, null);
  });

  // The player stands still in a closed room, so the bottom of the screen
  // changes only if the status bar draws the new health
  await baseStep(`${name}: base HUD`, problems, page, async () => {
    // past the notify lines and the console closing
    await waitFrames(page, 60);
    const before = await statusBar(page);
    // Every pixel of the strip has alpha 255, so none lit means the page's
    // readback of the canvas is empty: some software WebGPU devices (the CI
    // runner's) give no pixels from a canvas, and then nothing here can be seen
    if (before.every((v) => v === 0)) {
      const gpu = await page.evaluate(async () => {
        const adapter = await navigator.gpu?.requestAdapter();
        const info = adapter?.info;
        return info === undefined ? "no adapter" : [
          info.vendor,
          info.architecture,
          info.description,
          info.isFallbackAdapter === true ? "fallback adapter" : "",
        ].filter((x) => x).join(" ");
      }).catch(() => "unknown adapter");
      skip(`${name}: status bar`, `the frame reads back empty (${gpu})`);
      return;
    }
    await waitFrames(page, 10);
    if (!before.equals(await statusBar(page))) {
      problems.push("the status bar changes on its own");
    }
    await consoleCommand(page, "give h 50");
    await waitFrames(page, 60);
    if (before.equals(await statusBar(page))) {
      problems.push("the status bar didn't change with the player's health");
    }
  });

  // The worker stores each of Icaro's paks as the page loads it
  await baseStep(`${name}: base paks cached`, problems, page, async () => {
    await page.waitForFunction(
      async (paths) => {
        const cache = await caches.open("icaro-base-v1");
        const found = await Promise.all(paths.map((p) => cache.match(p)));
        return found.every((response) => response !== undefined);
      },
      ICARO_PAKS,
      { timeout: 30_000, polling: 100 },
    );
  });
}

/**
 * "Continue your last game?" (host/commands/save_page.ts), for an earlier visit's autosave:
 * no. A page whose server ran in a Worker may have left none: its autosave on
 * pagehide doesn't finish, and a key with no question would go to the console.
 */
async function declineContinue(page: Page): Promise<void> {
  // the accessibility mirror's alert region holds a y/n question's text
  const asked = await page.evaluate(() => {
    const alert = document.getElementById("a11y-alert");
    return alert !== null && alert.textContent.includes("Continue");
  });
  if (asked) await page.keyboard.press("KeyN");
}

/** That the map runs in the server Worker, not on the page. */
async function checkServerWorker(
  page: Page,
  problems: string[],
): Promise<void> {
  const inWorker = page.workers().some((worker) =>
    new URL(worker.url()).pathname.includes("server_worker")
  );
  if (inWorker === false) problems.push("no server Worker started");
  const linked = await page.evaluate(() =>
    window.localServerLink() !== null && window.localServer().active
  );
  if (linked !== true) {
    problems.push("the page runs the server, not the Worker");
  }
}

/**
 * The base again: the page's client plays a map
 * the server Worker runs, and saves in it. The
 * offline reload after it then also needs the Worker's script precached.
 */
async function playBaseInWorker(
  page: Page,
  problems: string[],
  renderer: RendererName,
  name: string,
): Promise<void> {
  await baseStep(
    `${name}: base server Worker`,
    problems,
    page,
    async () => {
      await page.goto(`${ORIGIN}/?base=icaro&renderer=${renderer}`);
      // a second visit skips the intro page
      await waitForEngine(page);
      await declineContinue(page);
      await waitForMap(page, "start", 60_000);
      await checkServerWorker(page, problems);
      await consoleCommand(page, "save smoke_worker");
      await page.waitForFunction(
        () => localStorage.getItem("icaro_save_smoke_worker") !== null,
        null,
        { timeout: 10_000, polling: 100 },
      );
    },
  );
}

/** The same page reloaded with the server gone: sw.js answers everything. */
async function replayOffline(
  page: Page,
  problems: string[],
  name: string,
): Promise<void> {
  await baseStep(
    `${name}: base offline reload`,
    problems,
    page,
    async () => {
      const fromWorker = new Set<string>();
      page.on("response", (response) => {
        const path = new URL(response.url()).pathname.slice(1);
        if (response.ok() && response.fromServiceWorker()) fromWorker.add(path);
      });
      await page.reload();
      await waitForEngine(page);
      await declineContinue(page);
      await waitForMap(page, "start", 60_000);
      // the Worker's script came from the service worker too
      await checkServerWorker(page, problems);
      for (const path of ICARO_PAKS) {
        if (fromWorker.has(path) === false) {
          problems.push(`${path} didn't come from the service worker`);
        }
      }
    },
  );
}

/** Saves what the page shows, for a failed run. */
async function screenshot(page: Page, name: string): Promise<void> {
  if (page.isClosed()) return;
  mkdirSync(OUT, { recursive: true });
  const path = `${OUT}${name}.png`;
  await page.screenshot({ path }).catch(() => {});
  console.log(`screenshot: ${path}`);
}

/** One backend's visit to the base, reloaded once the server is gone. */
interface BaseVisit {
  name: string;
  context: BrowserContext;
  page: Page;
  problems: string[];
  /** whether everything before the reload passed */
  ok: boolean;
}

/**
 * Icaro's base from the built client, on each backend: a first visit with the
 * service worker on, then, with the server stopped, a reload of each. Each
 * backend has its own context, so its own worker and caches. Returns whether
 * every backend passed.
 */
async function runBase(
  browser: Browser,
  renderers: RendererName[],
  browserName: BrowserName,
): Promise<boolean> {
  const stopServer = await startBuiltServer();
  const visits: BaseVisit[] = [];
  let passed = true;
  const attempt = async (
    name: string,
    page: Page,
    fn: () => Promise<void>,
  ): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch (e) {
      passed = false;
      console.error(message(e));
      await screenshot(page, `smoke-base-${name.replace(" ", "-")}`);
      return false;
    }
  };
  try {
    for (const renderer of renderers) {
      const name = label(browserName, renderer);
      const context = await browser.newContext({ viewport: VIEWPORT });
      const problems: string[] = [];
      const page = await openPage(context, problems);
      const ok = await attempt(
        name,
        page,
        async () => {
          await playBase(page, problems, renderer, name);
          await playBaseInWorker(page, problems, renderer, name);
        },
      );
      visits.push({ name, context, page, problems, ok });
    }
    // offline: nothing listens on the port any more
    await stopServer();
    for (const { name, context, page, problems, ok } of visits) {
      if (ok) {
        await attempt(name, page, async () => {
          await replayOffline(page, problems, name);
          await closePage(page, problems);
          if (problems.length > 0) {
            console.log(`FAIL ${name}: closing the base page`);
            throw new Error(
              `${name}: closing the base page:\n  ` +
                problems.join("\n  "),
            );
          }
        });
      }
      await context.close();
    }
  } finally {
    await stopServer();
  }
  return passed;
}

async function runRenderer(
  context: BrowserContext,
  renderer: RendererName,
  name: string,
): Promise<void> {
  const problems: string[] = [];
  let page = await openPage(context, problems);
  const checkBackend = (backend: RendererName) => {
    if (backend !== renderer) {
      problems.push(
        `asked for ${renderer} but three.js runs the ${backend} backend`,
      );
    }
  };
  const expect = async (map: string) => {
    const query = `map=${map}&renderer=${renderer}`;
    checkBackend((await loadMap(page, query, map)).backend);
  };
  // The last WebGPU errors a page raised fail the step it closes after
  const close = async (after: string) => {
    await closePage(page, problems);
    if (problems.length > 0) {
      console.log(`FAIL ${name}: closing the page after ${after}`);
      throw new Error(
        `${name}: ${after}, at close:\n  ${problems.join("\n  ")}`,
      );
    }
  };
  try {
    // The page a player sees first. Its map loads with fog (the first demo's
    // map, lq_e1m4, sets fog in worldspawn). A warm-up that compiles the scene
    // without that fog makes the first frame rebuild it mid-render, which is a
    // WebGPU validation error.
    await step(`${name}: attract demo`, problems, page, async () => {
      // named: a first visit's plain Play starts Icaro's base
      const query = `base=librequake&renderer=${renderer}`;
      checkBackend((await loadDemo(page, query)).backend);
    });
    await close("attract demo");

    page = await openPage(context, problems);
    await step(
      `${name}: load lqdm2`,
      problems,
      page,
      () => expect("lqdm2"),
    );

    // Fog on and off must not rebuild the scene's pipelines: the scene keeps
    // one fog node, so only its uniforms change. A fog node coming and going
    // changes every render object's cache key, and three.js rebuilding them
    // mid-render frees a buffer still in use.
    //
    // First, let the warm-up end, and the pipelines of everything the map
    // draws for the first time a few frames in (particles, sprites) be made:
    // how long they take depends on the machine, and they are not the fog's.
    // Quiet frames alone don't show it: the warm-up's next stage, whose last
    // pipeline is gamma.ts's underwater pass, waits for the one before.
    let settled = 0;
    for (let i = 0; i < 20 && settled < 3; i++) {
      await waitForPipelines(page);
      const before = (await pipelineLabels(page)).length;
      await waitFrames(page, 30);
      settled = (await pipelineLabels(page)).length === before ?
        settled + 1 :
        0;
    }
    let pipelines = (await pipelineLabels(page)).length;
    const newPipelines = async () => {
      const labels = await pipelineLabels(page);
      const added = labels.slice(pipelines);
      pipelines = labels.length;
      return added;
    };
    const noNewPipelines = async (what: string) => {
      const added = await newPipelines();
      if (added.length > 0) {
        problems.push(
          `${what} created ${added.length} render pipelines: ` +
            added.join(", "),
        );
      }
    };

    // The same console round trip with no fog change (`fog` alone prints the
    // fog), so pipelines that the console or anything else first drawn now
    // creates are not counted as the fog's. Logged, not failed.
    await step(
      `${name}: console, no fog change`,
      problems,
      page,
      async () => {
        await consoleCommand(page, "fog");
        await waitFrames(page, 30);
        const added = await newPipelines();
        if (added.length > 0) {
          console.log(
            `     note: ${added.length} render pipelines with no fog change: ` +
              added.join(", "),
          );
        }
      },
    );

    await step(`${name}: fog on`, problems, page, async () => {
      await consoleCommand(page, "fog 0.05 0.3 0.3 0.3");
      await waitFrames(page, 30);
      const density = await fogDensity(page);
      if (density !== 0.05) problems.push(`fog density ${density}, not 0.05`);
      await noNewPipelines("fog on");
    });

    await step(`${name}: fog off`, problems, page, async () => {
      await consoleCommand(page, "fog 0");
      await waitFrames(page, 30);
      const density = await fogDensity(page);
      if (density !== 0) problems.push(`fog density ${density}, not 0`);
      await noNewPipelines("fog off");
    });

    await step(
      `${name}: change map to lq_e1m1`,
      problems,
      page,
      async () => {
        await consoleCommand(page, "map lq_e1m1", { closes: true });
        await waitForMap(page, "lq_e1m1");
      },
    );
    await close("change map to lq_e1m1");

    page = await openPage(context, problems);
    await step(`${name}: load lq_e1m1`, problems, page, async () => {
      await expect("lq_e1m1");
      await waitFrames(page, 60);
    });
    await close("load lq_e1m1");
  } catch (e) {
    await screenshot(page, `smoke-${name.replace(" ", "-")}`);
    throw e;
  }
}

/** The LibreQuake run on each backend. Returns whether every one passed. */
async function runLibreQuake(
  browser: Browser,
  renderers: RendererName[],
  browserName: BrowserName,
): Promise<boolean> {
  const stopServer = await startServer();
  let passed = true;
  try {
    // One context for every page, so the intro page's Play button is pressed
    // once (the first page without a ?map=); the service worker is blocked so
    // nothing is served from its cache
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: VIEWPORT,
    });
    for (const renderer of renderers) {
      try {
        await runRenderer(context, renderer, label(browserName, renderer));
      } catch (e) {
        passed = false;
        console.error(message(e));
      }
    }
    await context.close();
  } finally {
    await stopServer();
  }
  return passed;
}

/**
 * The renderers to run in `browser`: RENDERERS, without WebGPU where its pages
 * get no device. Chromium is never asked, so a Chromium that loses WebGPU fails
 * (CI relies on that).
 */
async function renderersIn(
  browser: Browser,
  name: BrowserName,
): Promise<RendererName[]> {
  if (name === "chromium" || RENDERERS.includes("webgpu") === false) {
    return RENDERERS;
  }
  const stopServer = await startServer();
  try {
    const context = await browser.newContext();
    const missing = await webgpuMissing(context);
    await context.close();
    if (missing === null) return RENDERERS;
    skip(
      `${name} webgpu`,
      `${missing} (${process.env.HEADED === "1" ? "headed" : "headless"})`,
    );
    return RENDERERS.filter((r) => r !== "webgpu");
  } finally {
    await stopServer();
  }
}

/**
 * Both parts in one browser. Returns whether all that ran passed; `ran` gets
 * "browser: renderers" for the last line.
 */
async function runBrowser(name: BrowserName): Promise<boolean> {
  const browser = await launchBrowser({
    browser: name,
    headless: process.env.HEADED !== "1",
  });
  try {
    const renderers = await renderersIn(browser, name);
    if (renderers.length === 0) {
      console.log(`FAIL ${name}: no renderer to run`);
      return false;
    }
    ran.push(`${name}: ${renderers.join(", ")}`);
    let passed = await runBase(browser, renderers, name);
    if (name !== "chromium") console.log(`${name} ${browser.version()}`);
    // Without LibreQuake the base run stands on its own, so a checkout with no
    // game data still has a smoke test. Not in CI, which fetches it: skipping
    // there would pass a pull request that was never tried on it.
    if (haveLibreQuake() || process.env.CI !== undefined) {
      requireLibreQuake();
      passed = await runLibreQuake(browser, renderers, name) && passed;
    } else {
      skip(
        "LibreQuake run",
        "not in the data folder (`deno task fetch-data`)",
      );
    }
    return passed;
  } finally {
    await browser.close();
  }
}

const ran: string[] = [];
let passed = true;
for (const name of SELECTED) passed = await runBrowser(name) && passed;
if (!passed) {
  console.error("browser smoke test failed");
  process.exit(1);
}
const covered = SELECTED.join() === "chromium" ?
  RENDERERS.join(", ") :
  ran.join("; ");
const skipped = skips.length === 0 ? "" : `; SKIPPED ${skips.join(", ")}`;
console.log(`browser smoke test passed (${covered})${skipped}`);
