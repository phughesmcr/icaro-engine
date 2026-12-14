// Origin: Icaro
// Web-only (WinQuake/GLQuake never lost its GPU context).
//
// WebGL context loss/restore and WebGPU device loss handling. The browser may
// drop the GPU context/device at any time (GPU reset, a phone backgrounding the
// tab, too many contexts). While lost, scrUpdateScreen asks glContextLost()
// and skips drawing so the engine keeps running (network, sound, game) without
// calling the renderer on a dead context/device.
//
// On restore (WebGL webglcontextrestored, or WebGPU recovery), glContextRestored
// resets raw GL depthRange (if present on a WebGL backend) and notifies all
// registered renderer modules (gl_lightmap, gl_screenwarp, gl_gamma, gl_softemu)
// to rebuild their render targets and upload state.
//
// glContextLossInit is called from scrInit. This module touches neither
// window nor document: it uses the renderer and its canvas.

import {
  type ContextLossDriver,
  type RendererContextLike,
  type RendererDeviceLostInfo,
  type RendererLike,
  vidNotifyContextRestored,
} from "../vid_state.ts";
import { glUseFirstVertexConvention } from "./provoking_vertex.ts";

let contextLost = false;
let hookedCanvas: NonNullable<RendererLike["domElement"]> | null = null;
let hookedRenderer: RendererLike | null = null;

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

export function glContextLossInit(r: RendererLike | null | undefined): void {
  if (r === null || r === undefined) {
    return; // dedicated server or headless: nothing to lose
  }

  // WebGPU / WebGPURenderer device-lost hook (chaining any existing handler)
  if (hookedRenderer !== r && "onDeviceLost" in r) {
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
      console.warn("WebGL context lost; drawing paused until it is restored");
    },
  );

  canvas.addEventListener("webglcontextrestored", function () {
    glContextRestored(r);
    console.warn("WebGL context restored");
  });
}

// For tests: forget the hooked canvas/renderer and the lost flag
export function glContextLossReset(): void {
  contextLost = false;
  hookedCanvas = null;
  hookedRenderer = null;
}

export const contextLossDriver: ContextLossDriver = {
  init: glContextLossInit,
  isLost: glContextLost,
};
