/// <reference lib="dom" />
// Origin: Icaro
// Icaro Engine: agent interface, screen tier
// Web-only: the view buffers and the view and menu images.

import { clamp } from "../common/mathlib.ts";
import { d2dSetPassSkipped } from "../draw/draw2d.ts";
import { scrUpdateScreen } from "../draw/gl_screen.ts";
import { clState } from "../client/cl_state.ts";
import { rRefdef } from "../draw/render.ts";
import type { ViewBuffers } from "../draw/render_port.ts";
import {
  agentLoading,
  agentReady,
  agentSerial,
  agentSettle,
} from "./agent_clock.ts";

// RENDER SKIP AND VIEW BUFFERS

// how long view_buffers waits for a view to draw (a level's warm-up)
const BUFFERS_WAIT_MS = 10000;

/**
 * The rl tier's pixel buffers, in the browser only: draws the current view,
 * then reads its depth and entity labels at width x height (height 0 keeps the
 * 3D view's aspect), row by row from the top left. A label is the entity's id
 * as in observe; 0 is the world, or nothing. Each call returns new arrays.
 */
export function agentViewBuffers(
  width = 84,
  height = 0,
): Promise<ViewBuffers> {
  return agentSerial(async () => {
    const renderer = clState.clRenderer;
    if (renderer === null) {
      throw new Error("view_buffers needs the browser's renderer");
    }
    if (agentLoading()) await agentSettle();
    const start = performance.now();
    for (;;) {
      if (agentReady() === false) {
        throw new Error("view_buffers: no game running");
      }
      scrUpdateScreen(); // the scene the buffers read is the last drawn
      const w = agentScreenClamp(width, 84);
      const h = Number.isFinite(height) && height > 0 ?
        agentScreenClamp(height, 84) :
        agentScreenClamp(
          Math.round(w * rRefdef.vrect.height / rRefdef.vrect.width),
          w,
        );
      const read = renderer.readViewBuffers(w, h);
      if (read !== null) return read;
      if (performance.now() - start > BUFFERS_WAIT_MS) {
        throw new Error("view_buffers: the view can't be drawn (in WebXR?)");
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  });
}

// SCREEN TIER

// Browser only: the headless host has no renderer, so these need the page's
// WebGL canvas (and the 2D overlay canvas: HUD, menus, console)
export const SCREEN_MIN = 16;
export const SCREEN_MAX = 1920;

/** The canvas the screen tier draws into, reused across calls */
let screenCanvas: HTMLCanvasElement | null = null;
let screenCtx: CanvasRenderingContext2D | null = null;

// A size in pixels, clamped, or def when it isn't a number
function agentScreenClamp(size: number, def: number): number {
  if (!Number.isFinite(size)) return def;
  return clamp(Math.floor(size), SCREEN_MIN, SCREEN_MAX);
}

// Draws the current view (3D canvas, then the overlay unless null) scaled to
// w x h into the reused canvas, and returns its context
function agentScreenDraw(
  glCanvas: HTMLCanvasElement,
  overlayCanvas: HTMLCanvasElement | null,
  w: number,
  h: number,
): CanvasRenderingContext2D {
  // draw now, so the WebGL buffer is still readable; with no overlay the 3D
  // view alone is wanted, which the renderer's 2D pass would otherwise cover
  d2dSetPassSkipped(overlayCanvas === null);
  try {
    scrUpdateScreen();
  } finally {
    d2dSetPassSkipped(false);
  }
  if (screenCanvas === null) {
    screenCanvas = glCanvas.ownerDocument.createElement("canvas");
    screenCtx = screenCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (screenCanvas.width !== w) screenCanvas.width = w;
  if (screenCanvas.height !== h) screenCanvas.height = h;
  screenCtx!.drawImage(glCanvas, 0, 0, w, h); // set with the canvas above
  if (overlayCanvas !== null) {
    screenCtx!.drawImage(overlayCanvas, 0, 0, w, h);
  }
  return screenCtx!;
}

// The height that keeps the view's aspect at width w, clamped like a width
function agentScreenHeight(glCanvas: HTMLCanvasElement, w: number): number {
  return agentScreenClamp(
    Math.round(w * glCanvas.height / glCanvas.width),
    w,
  );
}

/**
 * Draws the current view (3D canvas and 2D overlay) into a small image and
 * returns a data URL. In a browser with its own screenshot tool, that tool is
 * cheaper: a data URL comes back as text, which costs far more tokens than an
 * image. This is for adapters (MCP) that return it as an image.
 */
export function agentScreenshot(
  glCanvas: HTMLCanvasElement,
  overlayCanvas: HTMLCanvasElement | null,
  width = 320,
  type = "image/jpeg",
  quality = 0.7,
): string {
  const w = Math.max(32, agentScreenClamp(width, 320));
  agentScreenDraw(
    glCanvas,
    overlayCanvas,
    w,
    agentScreenHeight(glCanvas, w),
  );
  return screenCanvas!.toDataURL(type, quality); // agentScreenDraw made it
}

/** agentScreenRGBA's pixels: RGBA bytes, row by row from the top left. */
interface AgentScreenRGBA {
  width: number;
  height: number;
  data: ImageDataArray;
}

/**
 * The screen tier's pixels for RL programs: the current view (3D canvas, then
 * the 2D overlay unless overlayCanvas is null) scaled to width x height
 * (height 0 keeps the view's aspect), as { width, height, data }, where data
 * is RGBA bytes, row by row from the top left (ImageData's layout). Each call
 * returns a new array (getImageData allocates it).
 */
export function agentScreenRGBA(
  glCanvas: HTMLCanvasElement,
  overlayCanvas: HTMLCanvasElement | null,
  width = 84,
  height = 0,
): AgentScreenRGBA {
  const w = agentScreenClamp(width, 84);
  const h = Number.isFinite(height) && height > 0 ?
    agentScreenClamp(height, 84) :
    agentScreenHeight(glCanvas, w);
  const ctx = agentScreenDraw(glCanvas, overlayCanvas, w, h);
  return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
}
