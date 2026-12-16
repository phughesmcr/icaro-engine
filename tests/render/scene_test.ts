// The backend's Scene (render/scene.ts): what isn't a pass.

import { assertEquals } from "@std/assert";
import * as THREE from "three";
import { vidState } from "../../src/platform/vid_state.ts";
import type { WorldDesc } from "../../src/platform/ports/scene_port.ts";
import type { Model } from "../../src/sim/model/types.ts";

// Bootstrap the renderer's circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");
const { backendScene } = await import("../../src/render/scene.ts");
const { rState } = await import("../../src/render/render_state.ts");
const { gputime } = await import("../../src/render/gpu_time.ts");
const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);

function emptyWorld(): WorldDesc {
  return worldDescBuild(
    {
      numsurfaces: 0,
      surfaces: [],
      numleafs: 0,
      leafs: [null],
      numsubmodels: 0,
      submodels: null,
      numtextures: 0,
      textures: [],
    } as unknown as Model,
  );
}

Deno.test("the warm-up compiles the loaded map's, in the view record's fog", async () => {
  const { view } = backendScene.tables;
  const oldRenderer = vidState.renderer;
  const oldScene = rState.scene;
  const oldDensity = view.fogDensity;
  const compiled: THREE.Scene[] = [];
  const scene = rState.scene = new THREE.Scene();
  vidState.renderer = {
    setOutputRenderTarget: () => {},
    compileAsync: (s: THREE.Scene) => (compiled.push(s), Promise.resolve()),
  } as unknown as typeof vidState.renderer;
  try {
    view.fogDensity = 32;
    backendScene.resources.clearWorld();
    backendScene.warmup();
    assertEquals(compiled.length, 0, "no map");

    backendScene.resources.loadWorld(emptyWorld());
    backendScene.warmup();
    let ended = 0;
    backendScene.whenWarm(() => ended++);
    assertEquals([compiled[0] === scene, ended], [true, 0], "still compiling");
    assertEquals((scene.fog as THREE.FogExp2).density, 0.5);
    await new Promise<void>((resolve) => backendScene.whenWarm(resolve));
    assertEquals(compiled.length, 3, "the scene, stand-ins and gamma pass");
  } finally {
    backendScene.cancelWarmup();
    backendScene.resources.clearWorld();
    view.fogDensity = oldDensity;
    rState.scene = oldScene;
    vidState.renderer = oldRenderer;
  }
});

Deno.test("the GPU timer's figures are the timer's as they are now", () => {
  const old = { ...gputime };
  try {
    Object.assign(gputime, { status: 1, samples: 3, total_ms: 12 });
    const { gpuStatus, gpuSamples, gpuTotalMs } = backendScene;
    assertEquals([gpuStatus, gpuSamples, gpuTotalMs], [1, 3, 12]);
  } finally {
    Object.assign(gputime, old);
  }
});

Deno.test("finish waits for WebGL and reads a pixel back, and does nothing without it", () => {
  const old = vidState.renderer;
  const calls: string[] = [];
  const gl = {
    RGBA: 1,
    UNSIGNED_BYTE: 2,
    finish: () => calls.push("finish"),
    readPixels: (...args: unknown[]) =>
      calls.push("read " + args.slice(0, 6).join(" ")),
  };
  const use = (renderer: unknown) => {
    vidState.renderer = renderer as typeof vidState.renderer;
    backendScene.finish();
    return calls.splice(0);
  };
  try {
    assertEquals(use({ getContext: () => gl }), ["finish", "read 0 0 1 1 1 2"]);
    assertEquals(use({ getContext: () => ({}) }), [], "a WebGPU context");
    assertEquals(use({}), []);
    assertEquals(use(null), []);
  } finally {
    vidState.renderer = old;
  }
});
