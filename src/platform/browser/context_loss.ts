// Origin: Icaro
// Web-only (WinQuake/GLQuake never lost its GPU context).
//
// WebGL context loss/restore and WebGPU device loss handling. The browser may
// drop the GPU context/device at any time (GPU reset, a phone backgrounding the
// tab, too many contexts). While lost, scrUpdateScreen asks glContextLost()
// and skips drawing so the engine keeps running (network, sound, game) without
// calling the renderer on a dead context/device.
//
// three's WebGL2 backend can't restore a context: its renderer stops drawing
// for good once told of the loss, and holds GL objects of the old context. So
// the renderer is disposed on loss, while the GL calls are still silent
// no-ops, and a new one is made on restore, which uploads everything again
// from the CPU copies. A lost WebGPU device is not recovered.
//
// On restore (WebGL webglcontextrestored), glContextRestored resets raw GL
// state on the new renderer and notifies the registered renderer modules to
// rebuild their render targets and upload state.
//
// glContextLossInit is called from scrInit.

import {
  type ContextLossDriver,
  type RendererContextLike,
  type RendererDeviceLostInfo,
  type RendererLike,
  vidNotifyContextRestored,
} from "../vid_state.ts";
import { glUseFirstVertexConvention } from "./provoking_vertex.ts";
import { vidRecreateRenderer } from "./video.ts";
import { vidHoldFrameLoop, vidResumeFrameLoop } from "./vsync.ts";
import { xrRendererReplaced } from "./webxr.ts";

/** How the WebGL2 renderer is replaced; tests pass their own. */
export interface RendererRebuild {
  /** Frees the renderer of the context just lost. */
  release(r: RendererLike): void;
  /** A renderer for the restored context. */
  recreate(): Promise<RendererLike>;
}

const browserRebuild: RendererRebuild = {
  release(r) {
    vidHoldFrameLoop(); // disposing stops the renderer's own loop
    r.dispose().catch((err: unknown) => console.warn(err));
  },
  async recreate() {
    const r = await vidRecreateRenderer();
    vidResumeFrameLoop(r);
    xrRendererReplaced();
    return r;
  },
};

let contextLost = false;
let hookedCanvas: NonNullable<RendererLike["domElement"]> | null = null;
let hookedRenderer: RendererLike | null = null;
let current: RendererLike | null = null; // the renderer now drawing
let released = false; // current is disposed and waits to be replaced
let losses = 0; // to spot a loss while a renderer is being made

// True while the WebGL context or WebGPU device is lost.
export function glContextLost(): boolean {
  return contextLost;
}

// Marks the context/device lost (used by both WebGL events and WebGPU onDeviceLost).
export function glDeviceLost(info?: RendererDeviceLostInfo | null): void {
  if (info != null && info.reason === "destroyed") {
    return; // explicit dispose(), not an unexpected loss
  }
  contextLost = true;
  const api = info != null && info.api != null ? info.api : "WebGPU";
  const msg = info != null && info.message != null ? `: ${info.message}` : "";
  console.warn(
    `${api} device lost${msg}; drawing paused until restored`,
  );
}

// Everything to redo after the context/device is back. Exported so tests can run it.
export function glContextRestored(r: RendererLike | null | undefined): void {
  contextLost = false;

  // depthRange is raw GL state on a WebGL backend; a new context starts at
  // 0..1, so this ensures nothing leaked into the first frame.
  const gl =
    r !== null && r !== undefined && typeof r.getContext === "function" ?
      r.getContext() as RendererContextLike | null :
      null;
  if (gl !== null && typeof gl.depthRange === "function") {
    gl.depthRange(0, 1);
  }
  // so is the provoking-vertex convention
  glUseFirstVertexConvention(r?.backend);

  vidNotifyContextRestored();
}

// WebGPU / WebGPURenderer device-lost hook (chaining any existing handler)
function glHookDeviceLost(r: RendererLike): void {
  if (hookedRenderer === r || !("onDeviceLost" in r)) return;
  hookedRenderer = r;
  const prevHandler = typeof r.onDeviceLost === "function" ?
    r.onDeviceLost :
    null;
  r.onDeviceLost = function (info: RendererDeviceLostInfo) {
    glDeviceLost(info);
    if (prevHandler !== null) {
      prevHandler.call(r, info);
    }
  };
}

// Restored: replaces the released renderer, then redoes the rest
function glRebuildRenderer(rebuild: RendererRebuild): void {
  const lossesBefore = losses;
  rebuild.recreate().then((next) => {
    current = next;
    glHookDeviceLost(next);
    if (losses !== lossesBefore) {
      rebuild.release(next); // lost again: wait for the next restore
      return;
    }
    released = false;
    glContextRestored(next);
    console.warn("WebGL context restored");
  }).catch((err: unknown) => {
    console.error("WebGL context restored, but no new renderer:", err);
  });
}

export function glContextLossInit(
  r: RendererLike | null | undefined,
  rebuild: RendererRebuild = browserRebuild,
): void {
  if (r === null || r === undefined) {
    return; // dedicated server or headless: nothing to lose
  }

  current = r;
  glHookDeviceLost(r);

  const canvas = r.domElement;
  if (
    canvas === null || canvas === undefined ||
    typeof canvas.addEventListener !== "function"
  ) {
    return;
  }
  if (hookedCanvas === canvas) {
    return;
  }
  hookedCanvas = canvas;

  canvas.addEventListener(
    "webglcontextlost",
    function (event: { preventDefault?: () => void }) {
      // Without preventDefault the browser never restores the context.
      if (event != null && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      contextLost = true;
      losses++;
      console.warn("WebGL context lost; drawing paused until it is restored");
      if (current?.backend?.isWebGLBackend === true && !released) {
        released = true;
        rebuild.release(current);
      }
    },
  );

  canvas.addEventListener("webglcontextrestored", function () {
    if (released) {
      glRebuildRenderer(rebuild);
      return;
    }
    glContextRestored(current);
    console.warn("WebGL context restored");
  });
}

// For tests: forget the hooked canvas/renderer and the lost flag
export function glContextLossReset(): void {
  contextLost = false;
  hookedCanvas = null;
  hookedRenderer = null;
  current = null;
  released = false;
  losses = 0;
}

export const contextLossDriver: ContextLossDriver = {
  init: glContextLossInit,
  isLost: glContextLost,
};
