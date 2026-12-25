// apps/headless/agent/screen.ts screen tier: agentScreenshot and
// agentScreenRGBA against
// stub canvases (the headless host has no renderer).

import {
  assert,
  assertExists,
  assertRejects,
} from "../../../../tests/support/assert.ts";
import { call, ENGINE_TEST } from "../../../../tests/support/agent_session.ts";
import {
  agentAttach,
  agentScreenRGBA,
  agentScreenshot,
  agentStep,
  agentViewBuffers,
  SCREEN_MAX,
  SCREEN_MIN,
} from "../../agent/api.ts";
import type { Renderer } from "../../../../src/platform/ports/view_port.ts";
import { clState } from "../../../../src/client/client_state.ts";
import { scrState } from "../../../../src/ui/screen_state.ts";
import { rRefdef } from "../../../../src/render/frontend/refdef.ts";
import { d2dPassSkipped } from "../../../../src/ui/draw2d.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";

// What the screen tier asked of the stub canvases, in order
type CanvasCall =
  | ["createElement", tag: string]
  | ["getContext", kind: string, readBack: boolean]
  | ["drawImage", from: string, ...box: number[]]
  | ["getImageData", x: number, y: number, w: number, h: number]
  | ["toDataURL", type: string, quality: number, w: number, h: number];
type CallNamed<K extends CanvasCall[0]> = Extract<
  CanvasCall,
  [K, ...unknown[]]
>;

const log: CanvasCall[] = [];

const logged = <K extends CanvasCall[0]>(name: K): CallNamed<K>[] =>
  log.filter((l): l is CallNamed<K> => l[0] === name);

/** A `T` with only `parts`, all that the code under test may use of it */
const stub = <T extends object>(parts: Partial<T>): T => parts as T;

// A 2D canvas that records what is drawn into it
function stub_canvas(): HTMLCanvasElement {
  const c = stub<HTMLCanvasElement>({
    width: 300,
    height: 150,
    toDataURL: (type = "image/png", quality: number) => {
      log.push(["toDataURL", type, quality, c.width, c.height]);
      return "data:" + type + ";base64,";
    },
    getContext: ((kind: string, opts?: CanvasRenderingContext2DSettings) => {
      log.push(["getContext", kind, opts?.willReadFrequently === true]);
      return stub<CanvasRenderingContext2D>({
        drawImage: (src: CanvasImageSource, ...box: number[]) => {
          log.push(["drawImage", src === gl ? "gl" : "another", ...box]);
        },
        getImageData: (x: number, y: number, w: number, h: number) => {
          log.push(["getImageData", x, y, w, h]);
          return new ImageData(w, h);
        },
      });
    }) as HTMLCanvasElement["getContext"],
  });
  return c;
}

// The page's canvas: a 640x480 WebGL view. One for every test: the screen tier
// keeps the canvas it made first
const gl = stub<HTMLCanvasElement>({
  width: 640,
  height: 480,
  ownerDocument: stub<Document>({
    createElement: ((tag: string) => {
      log.push(["createElement", tag]);
      return stub_canvas();
    }) as Document["createElement"],
  }),
});

Deno.test({
  name: "agent screen: RGBA pixels at a chosen size, 2D layer on top",
  ...ENGINE_TEST,
  fn: () => {
    log.length = 0;
    const a = agentScreenRGBA(gl, true, 84);
    assert(a.width === 84 && a.height === 63, "aspect kept: " + a.height);
    assert(a.data.length === 84 * 63 * 4, "RGBA bytes: " + a.data.length);
    const draws = logged("drawImage").map((l) => l[1]);
    assert(draws.join() === "gl", "the game canvas only: " + draws);
    const reads = logged("getContext");
    // the file's first capture makes the canvas and its context
    assert(reads.length === 1, "one context: " + reads.length);
    assert(reads[0][2] === true, "a context for reading back");

    log.length = 0;
    const b = agentScreenRGBA(gl, false, 64, 48);
    assert(b.width === 64 && b.height === 48, "both sizes given");
    assert(
      logged("drawImage").map((l) => l[1]).join() === "gl",
      "the 3D view alone without the overlay",
    );
    assert(logged("createElement").length === 0, "the canvas is reused");
    assert(!d2dPassSkipped(), "the 2D pass is back after a 3D-only frame");

    const tiny = agentScreenRGBA(gl, false, 1, 1);
    assert(tiny.width === SCREEN_MIN && tiny.height === SCREEN_MIN, "min");
    const huge = agentScreenRGBA(gl, false, 1e6);
    assert(huge.width === SCREEN_MAX, "max");
    const def = agentScreenRGBA(gl, false, NaN, NaN);
    assert(def.width === 84 && def.height === 63, "defaults");

    // A phone held upright: the height from the aspect is clamped too
    try {
      gl.width = 400;
      gl.height = 900;
      const tall = agentScreenRGBA(gl, false, SCREEN_MAX);
      assert(tall.height === SCREEN_MAX, "tall: " + tall.height);
      gl.width = 4000;
      gl.height = 100;
      const wide = agentScreenRGBA(gl, false, SCREEN_MIN);
      assert(wide.height === SCREEN_MIN, "wide: " + wide.height);
    } finally {
      gl.width = 640;
      gl.height = 480;
    }
  },
});

Deno.test({
  name: "agent screen: a screenshot is a data URL at a chosen width",
  ...ENGINE_TEST,
  fn: () => {
    log.length = 0;
    const url = agentScreenshot(gl, 320, "image/png");
    assert(url.startsWith("data:image/png"), url);
    const [out] = logged("toDataURL");
    assert(out[3] === 320 && out[4] === 240, "size " + out[3] + "x" + out[4]);
    agentScreenshot(gl, 8);
    const small = logged("toDataURL").at(-1);
    assertExists(small, "no data URL");
    assert(small[3] === 32 && small[1] === "image/jpeg", "min 32, JPEG");
  },
});

// A renderer that only counts: the headless host has none. A view whose
// beginView returns 0 draws no further, but its frame still ends
interface FrameCount {
  frames: number;
  reads: [width: number, height: number][];
}

function counting_renderer(count: FrameCount): Renderer {
  const sink = new Proxy({} as Renderer["session"], { get: () => () => {} });
  return stub<Renderer>({
    session: sink,
    feedback: {
      rOrigin: new Float32Array(3),
      vpn: new Float32Array(3),
      vright: new Float32Array(3),
      vup: new Float32Array(3),
      rFrameCount: 0,
      gpuStatus: 0,
      gpuSamples: 0,
      gpuTotalMs: 0,
    },
    beginView: () => 0,
    renderView: () => {},
    endFrame: () => {
      count.frames++;
    },
    draw2D: () => {},
    readViewBuffers: (width, height) => {
      count.reads.push([width, height]);
      // not ready the first time, as during a level's warm-up
      return count.reads.length === 1 ? null : Promise.resolve({
        width,
        height,
        depth: new Float32Array(width * height),
        labels: new Uint16Array(width * height),
      });
    },
  });
}

Deno.test({
  name: "agent screen: the 2D layer is drawn only when it is asked for",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    const renderer = counting_renderer({ frames: 0, reads: [] });
    const skipped: boolean[] = [];
    renderer.endFrame = () => {
      skipped.push(d2dPassSkipped());
    };
    clState.clRenderer = renderer;
    try {
      agentScreenRGBA(gl, true, 64, 48);
      agentScreenRGBA(gl, false, 64, 48);
      agentScreenshot(gl, 64);
      assert(skipped.join() === "false,true,false", "skipped: " + skipped);
      assert(!d2dPassSkipped(), "left skipping");
    } finally {
      clState.clRenderer = null;
    }
  },
});

Deno.test({
  name: "agent screen: a step with render false draws nothing",
  ...ENGINE_TEST,
  fn: async () => {
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    const count: FrameCount = { frames: 0, reads: [] };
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
      await assertRejects(
        () => agentStep({}, 1, { render: false }),
        /needs lockstep/,
        "realtime",
      );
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
    await call("start", { map: GD_MAPS.level, skill: 1, seed: 1 });
    await assertRejects(
      () => agentViewBuffers(),
      /browser's renderer/,
      "headless",
    );

    const count: FrameCount = { frames: 0, reads: [] };
    const { width, height } = rRefdef.vrect;
    clState.clRenderer = counting_renderer(count);
    try {
      rRefdef.vrect.width = 640;
      rRefdef.vrect.height = 480;
      const b = await agentViewBuffers();
      assert(b.width === 84 && b.height === 63, "aspect: " + b.height);
      assert(count.reads.length === 2 && count.frames === 2, "retried");
      await agentViewBuffers(1, 1e6);
      assert(count.reads.at(-1)?.join() === "16,1920", "clamped");
    } finally {
      rRefdef.vrect.width = width;
      rRefdef.vrect.height = height;
      clState.clRenderer = null;
    }
  },
});
