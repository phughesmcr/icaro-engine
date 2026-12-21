// apps/headless/agent/screen.ts screen tier: agentScreenshot and
// agentScreenRGBA against
// stub canvases (the headless host has no renderer), and the MCP screenshot
// tool, which says it has no pixels headless.

import { assert } from "../../../../tests/support/assert.ts";
import {
  local_open,
  mcp_session,
} from "../../../../tests/support/agent_mcp_client.ts";
import {
  agentAttach,
  agentScreenRGBA,
  agentScreenshot,
  agentStep,
  agentViewBuffers,
  SCREEN_MAX,
  SCREEN_MIN,
} from "../../agent/api.ts";
import { clState } from "../../../../src/client/client_state.ts";
import { scrState } from "../../../../src/ui/screen_state.ts";
import { rRefdef } from "../../../../src/render/frontend/refdef.ts";
import { d2dPassSkipped } from "../../../../src/ui/draw2d.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";

// One host per process, kept across tests (local_open, in
// tests/support/agent_mcp_client.ts)
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

// A 2D canvas that records what is drawn into it
function stub_canvas(log) {
  const c = {
    width: 300,
    height: 150,
    toDataURL: (type, quality) => {
      log.push(["toDataURL", type, quality, c.width, c.height]);
      return "data:" + type + ";base64,";
    },
    getContext: (kind, opts) => {
      log.push(["getContext", kind, opts?.willReadFrequently === true]);
      return {
        drawImage: (src, x, y, w, h) =>
          log.push(["drawImage", src.name, x, y, w, h]),
        getImageData: (x, y, w, h) => {
          log.push(["getImageData", x, y, w, h]);
          return { data: new Uint8ClampedArray(w * h * 4) };
        },
      };
    },
  };
  return c;
}

// The page's canvas: a 640x480 WebGL view
function stub_page(log) {
  return {
    gl: {
      name: "gl",
      width: 640,
      height: 480,
      ownerDocument: {
        createElement: (tag) => {
          log.push(["createElement", tag]);
          return stub_canvas(log);
        },
      },
    },
  };
}

// One page for every test: the screen tier keeps the canvas it made first
const log = [];
const page = stub_page(log);

Deno.test({
  name: "agent screen: RGBA pixels at a chosen size, 2D layer on top",
  ...ENGINE_TEST,
  fn: () => {
    log.length = 0;
    const a = agentScreenRGBA(page.gl, true, 84);
    assert(a.width === 84 && a.height === 63, "aspect kept: " + a.height);
    assert(a.data.length === 84 * 63 * 4, "RGBA bytes: " + a.data.length);
    const draws = log.filter((l) => l[0] === "drawImage").map((l) => l[1]);
    assert(draws.join() === "gl", "the game canvas only: " + draws);
    const reads = log.filter((l) => l[0] === "getContext");
    // the file's first capture makes the canvas and its context
    assert(reads.length === 1, "one context: " + reads.length);
    assert(reads[0][2] === true, "a context for reading back");

    log.length = 0;
    const b = agentScreenRGBA(page.gl, false, 64, 48);
    assert(b.width === 64 && b.height === 48, "both sizes given");
    assert(
      log.filter((l) => l[0] === "drawImage").map((l) => l[1]).join() === "gl",
      "the 3D view alone without the overlay",
    );
    assert(
      !log.some((l) => l[0] === "createElement"),
      "the canvas is reused",
    );
    assert(!d2dPassSkipped(), "the 2D pass is back after a 3D-only frame");

    const tiny = agentScreenRGBA(page.gl, false, 1, 1);
    assert(tiny.width === SCREEN_MIN && tiny.height === SCREEN_MIN, "min");
    const huge = agentScreenRGBA(page.gl, false, 1e6);
    assert(huge.width === SCREEN_MAX, "max");
    const def = agentScreenRGBA(page.gl, false, NaN, NaN);
    assert(def.width === 84 && def.height === 63, "defaults");

    // A phone held upright: the height from the aspect is clamped too
    try {
      page.gl.width = 400;
      page.gl.height = 900;
      const tall = agentScreenRGBA(page.gl, false, SCREEN_MAX);
      assert(tall.height === SCREEN_MAX, "tall: " + tall.height);
      page.gl.width = 4000;
      page.gl.height = 100;
      const wide = agentScreenRGBA(page.gl, false, SCREEN_MIN);
      assert(wide.height === SCREEN_MIN, "wide: " + wide.height);
    } finally {
      page.gl.width = 640;
      page.gl.height = 480;
    }
  },
});

Deno.test({
  name: "agent screen: a screenshot is a data URL at a chosen width",
  ...ENGINE_TEST,
  fn: () => {
    log.length = 0;
    const url = agentScreenshot(page.gl, 320, "image/png");
    assert(url.startsWith("data:image/png"), url);
    const out = log.find((l) => l[0] === "toDataURL");
    assert(out[3] === 320 && out[4] === 240, "size " + out[3] + "x" + out[4]);
    agentScreenshot(page.gl, 8);
    const small = log.filter((l) => l[0] === "toDataURL").at(-1);
    assert(small[3] === 32 && small[1] === "image/jpeg", "min 32, JPEG");
  },
});

Deno.test({
  name:
    "agent screen: the MCP screenshot tool refuses headless and points to screen_rgba",
  ...ENGINE_TEST,
  fn: async () => {
    const session = await mcp_session({ open: local_open });
    await session.raw("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    const r = await session.raw("screenshot", { width: 320 });
    assert(r.isError === true, "screenshot succeeded headless");
    const text = r.content[0].text;
    assert(text.includes("screen_rgba"), text);
    const bad = await session.raw("screenshot", { width: 1 });
    assert(bad.isError === true, "width 1 accepted");
  },
});

// A renderer that only counts: the headless host has none. A view whose
// beginView returns 0 draws no further, but its frame still ends
function counting_renderer(count) {
  const sink = new Proxy({}, { get: () => () => {} });
  return {
    session: sink,
    feedback: {
      rOrigin: new Float32Array(3),
      vpn: new Float32Array(3),
      vright: new Float32Array(3),
      vup: new Float32Array(3),
      rFrameCount: 0,
      gpuStatus: 0,
    },
    beginView: () => 0,
    renderView: () => {},
    endFrame: () => count.frames++,
    draw2D: () => {},
    readViewBuffers: (width, height) => {
      count.reads.push([width, height]);
      // not ready the first time, as during a level's warm-up
      return count.reads.length === 1 ?
        null :
        Promise.resolve({ width, height });
    },
  };
}

Deno.test({
  name: "agent screen: a step with render false draws nothing",
  ...ENGINE_TEST,
  fn: async () => {
    await (await mcp_session({ open: local_open })).raw("start", {
      map: GD_MAPS.level,
      skill: 1,
      seed: 1,
    });
    const count = { frames: 0, reads: [] };
    clState.clRenderer = counting_renderer(count);
    try {
      await agentStep({}, 4);
      assert(count.frames === 4, "drawn tics: " + count.frames);
      await agentStep({}, 4, { render: false });
      assert(count.frames === 4, "skipped tics drew: " + count.frames);
      assert(scrState.scrSkipdraw === false, "left skipping");
      await agentStep({}, 2);
      assert(count.frames === 6, "drawing again: " + count.frames);

      agentAttach("realtime");
      let error = "";
      await agentStep({}, 1, { render: false }).catch((e) => error = e.message);
      assert(/needs lockstep/.test(error), "realtime: " + error);
    } finally {
      agentAttach("lockstep");
      clState.clRenderer = null;
    }
  },
});

Deno.test({
  name: "agent screen: view buffers draw, then read at the size asked",
  ...ENGINE_TEST,
  fn: async () => {
    await (await mcp_session({ open: local_open })).raw("start", {
      map: GD_MAPS.level,
      skill: 1,
      seed: 1,
    });
    let error = "";
    await agentViewBuffers().catch((e) => error = e.message);
    assert(/browser's renderer/.test(error), "headless: " + error);

    const count = { frames: 0, reads: [] };
    const { width, height } = rRefdef.vrect;
    clState.clRenderer = counting_renderer(count);
    try {
      rRefdef.vrect.width = 640;
      rRefdef.vrect.height = 480;
      const b = await agentViewBuffers();
      assert(b.width === 84 && b.height === 63, "aspect: " + b.height);
      assert(count.reads.length === 2 && count.frames === 2, "retried");
      await agentViewBuffers(1, 1e6);
      assert(count.reads.at(-1).join() === "16,1920", "clamped");
    } finally {
      rRefdef.vrect.width = width;
      rRefdef.vrect.height = height;
      clState.clRenderer = null;
    }
  },
});
