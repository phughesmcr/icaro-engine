// Browser smoke test: loads LibreQuake maps in headless Chromium on the
// WebGPU and WebGL2 backends, changes map and turns fog on and off through
// the console, and fails on any console error, page error, unexpected failed
// request or WebGPU validation error. See README.md.
//
// Usage (Node, from the repository root): deno task smoke
//   SMOKE_RENDERERS=webgl   only these backends (comma-separated)
//   HEADED=1                show the browser window
//   SWIFTSHADER=1           software Vulkan for WebGPU (Linux CI, lib.js)

import { mkdirSync } from "node:fs";

import {
  checkGpuErrors,
  closePage,
  launchBrowser,
  loadDemo,
  loadMap,
  openPage,
  pipelineLabels,
  requireLibreQuake,
  ROOT,
  startServer,
  waitForMap,
  waitFrames,
} from "./lib.js";

const OUT = ROOT + "tools/browser/out/";
const RENDERERS = (process.env.SMOKE_RENDERERS ?? "webgpu,webgl")
  .split(",").map((r) => r.trim()).filter((r) => r !== "");
for (const r of RENDERERS) {
  if (r !== "webgpu" && r !== "webgl") {
    throw new Error(`SMOKE_RENDERERS: unknown renderer "${r}"`);
  }
}

// Waits until the console is open or closed, as the agent API reports it
// (agent.ts Agent_UIText: the observation says "ui=console" while it is open)
async function waitForConsole(page, open) {
  await page.waitForFunction(
    (open) =>
      globalThis.icaro.observe({ ents: 0, events: false })
        .includes("ui=console") === open,
    open,
    { timeout: 10_000, polling: 50 },
  );
}

/**
 * Types one console command. The backquote key is bound to toggleconsole,
 * which runs from the command buffer on the next frame, so each step waits
 * for the console to open or close before the next key. `closes` is for
 * commands that close the console themselves (map: Host_Map_f).
 */
async function consoleCommand(page, text, { closes = false } = {}) {
  await page.keyboard.press("Backquote");
  await waitForConsole(page, true);
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press("Enter");
  if (closes) return;
  await page.keyboard.press("Backquote");
  await waitForConsole(page, false);
}

/** The fog density the `fog` command reports (gl_fog.ts Fog_FogCommand). */
async function fogDensity(page) {
  const text = await page.evaluate(() => globalThis.icaro.cmd("fog"));
  // The last one: the output can also hold an earlier `fog` typed into the
  // console
  const match = [...text.matchAll(/"density" is "([^"]*)"/g)].at(-1);
  if (match === undefined) throw new Error(`no fog density in:\n${text}`);
  return Number(match[1]);
}

async function step(name, problems, page, fn) {
  const start = Date.now();
  await fn();
  await checkGpuErrors(page, problems);
  const ok = problems.length === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${Date.now() - start} ms)`);
  if (!ok) throw new Error(`${name}:\n  ${problems.join("\n  ")}`);
}

async function runRenderer(context, renderer) {
  const problems = [];
  let page = await openPage(context, problems);
  const checkBackend = (backend) => {
    if (backend !== renderer) {
      problems.push(
        `asked for ${renderer} but three.js runs the ${backend} backend`,
      );
    }
  };
  const expect = async (map) => {
    const query = `map=${map}&renderer=${renderer}`;
    checkBackend((await loadMap(page, query, map)).backend);
  };
  // The last WebGPU errors a page raised fail the step it closes after
  const close = async (after) => {
    await closePage(page, problems);
    if (problems.length > 0) {
      console.log(`FAIL ${renderer}: closing the page after ${after}`);
      throw new Error(
        `${renderer}: ${after}, at close:\n  ${problems.join("\n  ")}`,
      );
    }
  };
  try {
    // The page a player sees first. Its map loads with fog (the first demo's
    // map, lq_e1m4, sets fog in worldspawn), which is where #346's WebGPU
    // validation error showed: the warm-up compiled the scene without fog
    // and the first frame rebuilt it mid-render.
    await step(`${renderer}: attract demo`, problems, page, async () => {
      checkBackend((await loadDemo(page, `renderer=${renderer}`)).backend);
    });
    await close("attract demo");

    page = await openPage(context, problems);
    await step(
      `${renderer}: load lqdm2`,
      problems,
      page,
      () => expect("lqdm2"),
    );

    // Fog on and off must not rebuild the scene's pipelines: since #346 the
    // scene keeps one fog node, so only its uniforms change. A fog node
    // coming and going changes every render object's cache key, and three.js
    // rebuilding them mid-render is what freed a buffer still in use.
    let pipelines = (await pipelineLabels(page)).length;
    const newPipelines = async () => {
      const labels = await pipelineLabels(page);
      const added = labels.slice(pipelines);
      pipelines = labels.length;
      return added;
    };
    const noNewPipelines = async (what) => {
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
      `${renderer}: console, no fog change`,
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

    await step(`${renderer}: fog on`, problems, page, async () => {
      await consoleCommand(page, "fog 0.05 0.3 0.3 0.3");
      await waitFrames(page, 30);
      const density = await fogDensity(page);
      if (density !== 0.05) problems.push(`fog density ${density}, not 0.05`);
      await noNewPipelines("fog on");
    });

    await step(`${renderer}: fog off`, problems, page, async () => {
      await consoleCommand(page, "fog 0");
      await waitFrames(page, 30);
      const density = await fogDensity(page);
      if (density !== 0) problems.push(`fog density ${density}, not 0`);
      await noNewPipelines("fog off");
    });

    await step(
      `${renderer}: change map to lq_e1m1`,
      problems,
      page,
      async () => {
        await consoleCommand(page, "map lq_e1m1", { closes: true });
        await waitForMap(page, "lq_e1m1");
      },
    );
    await close("change map to lq_e1m1");

    page = await openPage(context, problems);
    await step(`${renderer}: load lq_e1m1`, problems, page, async () => {
      await expect("lq_e1m1");
      await waitFrames(page, 60);
    });
    await close("load lq_e1m1");
  } catch (e) {
    if (!page.isClosed()) {
      mkdirSync(OUT, { recursive: true });
      const path = `${OUT}smoke-${renderer}.png`;
      await page.screenshot({ path }).catch(() => {});
      console.log(`screenshot: ${path}`);
    }
    throw e;
  }
}

requireLibreQuake();
const stopServer = await startServer();
const browser = await launchBrowser({ headless: process.env.HEADED !== "1" });
let failed = false;
try {
  // One context for every page, so the intro page's Play button is pressed
  // once (the first page without a ?map=); the service worker is blocked so
  // nothing is served from its cache
  const context = await browser.newContext({
    serviceWorkers: "block",
    // software rendering (CI) draws a smaller window in reasonable time
    viewport: process.env.SWIFTSHADER === "1" ?
      { width: 640, height: 360 } :
      { width: 1280, height: 720 },
  });
  for (const renderer of RENDERERS) {
    try {
      await runRenderer(context, renderer);
    } catch (e) {
      failed = true;
      console.error(e.message);
    }
  }
  await context.close();
} finally {
  await browser.close();
  stopServer();
}
if (failed) {
  console.error("browser smoke test failed");
  process.exit(1);
}
console.log(`browser smoke test passed (${RENDERERS.join(", ")})`);
