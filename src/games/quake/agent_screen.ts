/// <reference lib="dom" />
// Icaro Engine: agent interface, screen tier
// Web-only addition with no C counterpart: the render skip, the view buffers
// and the view and menu images. agent.ts re-exports it.

import { SCR_UpdateScreen } from "../../core/client/gl_screen.ts";
import { scr_state } from "../../core/client/scr_state.ts";
import { cl_state } from "../../core/client/cl_state.ts";
import { r_refdef } from "../../core/render.ts";
import type { ViewBuffers } from "../../core/render_port.ts";
import {
  Agent_Loading,
  agent_mode,
  Agent_Ready,
  Agent_Serial,
  Agent_Settle,
} from "./agent.ts";

// RENDER SKIP AND VIEW BUFFERS

// Runs a step with the screen left alone if `render` is false. Lockstep only:
// in realtime the page's own frames would stop drawing too
export async function Agent_Rendering<T>(
  render: boolean | undefined,
  step: () => Promise<T>,
): Promise<T> {
  if (render !== false) return step();
  if (agent_mode !== "lockstep") {
    throw new Error('render: false needs lockstep mode: attach("lockstep")');
  }
  scr_state.scr_skipdraw = true;
  try {
    return await step();
  } finally {
    scr_state.scr_skipdraw = false;
  }
}

// how long view_buffers waits for a view to draw (a level's warm-up)
const BUFFERS_WAIT_MS = 10000;

/**
 * The rl tier's pixel buffers, in the browser only: draws the current view,
 * then reads its depth and entity labels at width x height (height 0 keeps the
 * 3D view's aspect), row by row from the top left. A label is the entity's id
 * as in observe; 0 is the world, or nothing. Each call returns new arrays.
 */
export function Agent_ViewBuffers(
  width = 84,
  height = 0,
): Promise<ViewBuffers> {
  return Agent_Serial(async () => {
    const renderer = cl_state.cl_renderer;
    if (renderer === null) {
      throw new Error("view_buffers needs the browser's renderer");
    }
    if (Agent_Loading()) await Agent_Settle();
    const start = performance.now();
    for (;;) {
      if (Agent_Ready() === false) {
        throw new Error("view_buffers: no game running");
      }
      SCR_UpdateScreen(); // the scene the buffers read is the last drawn
      const w = Agent_ScreenClamp(width, 84);
      const h = Number.isFinite(height) && height > 0 ?
        Agent_ScreenClamp(height, 84) :
        Agent_ScreenClamp(
          Math.round(w * r_refdef.vrect.height / r_refdef.vrect.width),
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
let screen_canvas: HTMLCanvasElement | null = null;
let screen_ctx: CanvasRenderingContext2D | null = null;

// A size in pixels, clamped, or def when it isn't a number
function Agent_ScreenClamp(size: number, def: number): number {
  if (!Number.isFinite(size)) return def;
  return Math.max(SCREEN_MIN, Math.min(SCREEN_MAX, Math.floor(size)));
}

// Draws the current view (3D canvas, then the overlay unless null) scaled to
// w x h into the reused canvas, and returns its context
function Agent_ScreenDraw(
  gl_canvas: HTMLCanvasElement,
  overlay_canvas: HTMLCanvasElement | null,
  w: number,
  h: number,
): CanvasRenderingContext2D {
  SCR_UpdateScreen(); // draw now, so the WebGL buffer is still readable
  if (screen_canvas === null) {
    screen_canvas = gl_canvas.ownerDocument.createElement("canvas");
    screen_ctx = screen_canvas.getContext("2d", { willReadFrequently: true });
  }
  if (screen_canvas.width !== w) screen_canvas.width = w;
  if (screen_canvas.height !== h) screen_canvas.height = h;
  screen_ctx!.drawImage(gl_canvas, 0, 0, w, h); // set with the canvas above
  if (overlay_canvas !== null) {
    screen_ctx!.drawImage(overlay_canvas, 0, 0, w, h);
  }
  return screen_ctx!;
}

// The height that keeps the view's aspect at width w, clamped like a width
function Agent_ScreenHeight(gl_canvas: HTMLCanvasElement, w: number): number {
  return Agent_ScreenClamp(
    Math.round(w * gl_canvas.height / gl_canvas.width),
    w,
  );
}

/**
 * Draws the current view (3D canvas and 2D overlay) into a small image and
 * returns a data URL. In a browser with its own screenshot tool, that tool is
 * cheaper: a data URL comes back as text, which costs far more tokens than an
 * image. This is for adapters (MCP) that return it as an image.
 */
export function Agent_Screenshot(
  gl_canvas: HTMLCanvasElement,
  overlay_canvas: HTMLCanvasElement | null,
  width = 320,
  type = "image/jpeg",
  quality = 0.7,
): string {
  const w = Math.max(32, Agent_ScreenClamp(width, 320));
  Agent_ScreenDraw(
    gl_canvas,
    overlay_canvas,
    w,
    Agent_ScreenHeight(gl_canvas, w),
  );
  return screen_canvas!.toDataURL(type, quality); // Agent_ScreenDraw made it
}

/**
 * The screen tier's pixels for RL programs: the current view (3D canvas, then
 * the 2D overlay unless overlay_canvas is null) scaled to width x height
 * (height 0 keeps the view's aspect), as { width, height, data }, where data
 * is RGBA bytes, row by row from the top left (ImageData's layout). Each call
 * returns a new array (getImageData allocates it).
 */
export function Agent_ScreenRGBA(
  gl_canvas: HTMLCanvasElement,
  overlay_canvas: HTMLCanvasElement | null,
  width = 84,
  height = 0,
) {
  const w = Agent_ScreenClamp(width, 84);
  const h = Number.isFinite(height) && height > 0 ?
    Agent_ScreenClamp(height, 84) :
    Agent_ScreenHeight(gl_canvas, w);
  const ctx = Agent_ScreenDraw(gl_canvas, overlay_canvas, w, h);
  return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
}
