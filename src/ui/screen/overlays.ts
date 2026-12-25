// Origin: WinQuake/gl_screen.c; QW/client/gl_ngraph.c; QW/client/gl_rmain.c; QuakeSpasm Quake/gl_screen.c
// Overlays: the netgraph, the pause pic, and the fps, gpu and clock
// counters

import {
  NET_COLUMN_CHOKED,
  NET_COLUMN_DROPPED,
  NET_COLUMN_INVALID,
  NET_TIMINGS,
  netDiagChoke,
  netDiagGet,
  netDiagGraph,
  netDiagLoss,
} from "../../net/diagnostics.ts";
import { drawCharacter } from "../text.ts";
import { drawCachePic, drawPic } from "../pics.ts";
import { drawFill } from "../primitives.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cl, cls } from "../../client/session.ts";
import { clState } from "../../client/client_state.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { STAT_HEALTH } from "../../sim/limits.ts";
import { scr_clock, scr_showfps, scr_showpause, scrScores } from "./cvars.ts";
import { _vid, sbLines } from "./view_size.ts";

/** QW/client/gl_rmain.c r_netgraph */
export const r_netgraph = new Cvar("r_netgraph", "0");

const NET_GRAPHHEIGHT = 32;
// QW/client/gl_ngraph.c R_LineGraph's palette colours
const NET_COLOR_CHOKED = 0x6f; // yellow
const NET_COLOR_OK = 0xfe; // white
const NET_COLOR_DROPPED = 0x4f; // red
const NET_COLOR_INVALID = 0xd0; // blue

// the label is rebuilt only when a figure changes, not every frame
let netgraphLoss = -1;
let netgraphChoke = -1;
let netgraphLabel = "";
const netgraphStates = new Uint8Array(NET_TIMINGS);
const netgraphLatencies = new Float32Array(NET_TIMINGS);

/**
 * QW/client/gl_ngraph.c R_NetGraph: the last NET_TIMINGS incoming packets,
 * newest on the right, 1 pixel per 50 ms of round trip, full height in red
 * for one that never arrived and in yellow for one the server held back, and
 * the loss percentage above, then the held back one if any (diagnostics.ts says
 * how the columns differ from QW's). Deviations: columns are solid, not
 * stippled, drawn as runs of equal ones, on a plain box rather than a menu
 * text box.
 */
export function scrDrawNetGraph() {
  if (r_netgraph.value === 0 || cls.demoplayback) return;

  const diag = netDiagGet(cls.netcon);
  const loss = Math.max(netDiagLoss(cls.netcon), 0);
  const choke = Math.max(netDiagChoke(cls.netcon), 0);
  if (loss !== netgraphLoss || choke !== netgraphChoke) {
    netgraphLoss = loss;
    netgraphChoke = choke;
    netgraphLabel = String(loss).padStart(3, " ") + "% packet loss" +
      (choke > 0 ? "  " + choke + "% choke" : "");
  }

  const x = 8;
  const y = _vid.height - sbLines - 24 - NET_GRAPHHEIGHT - 1;
  drawFill(x - 4, y - 4, NET_TIMINGS + 8, NET_GRAPHHEIGHT + 16, 0);
  for (let i = 0; i < netgraphLabel.length; i++) {
    drawCharacter(x + i * 8, y, netgraphLabel.charCodeAt(i));
  }
  if (diag === null) return;
  netDiagGraph(diag, netgraphStates, netgraphLatencies);

  const bottom = y + 8 + NET_GRAPHHEIGHT;
  let runStart = 0;
  let runHeight = 0;
  let runColor = 0;
  // one past the end flushes the last run
  for (let column = 0; column <= NET_TIMINGS; column++) {
    let height = 0;
    let color = 0;
    if (column < NET_TIMINGS && netgraphStates[column] !== 0) {
      const state = netgraphStates[column];
      if (state === NET_COLUMN_CHOKED) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_CHOKED;
      } else if (state === NET_COLUMN_DROPPED) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_DROPPED;
      } else if (state === NET_COLUMN_INVALID) {
        height = NET_GRAPHHEIGHT;
        color = NET_COLOR_INVALID;
      } else {
        height = Math.min(
          (netgraphLatencies[column] * 20) | 0,
          NET_GRAPHHEIGHT,
        );
        color = NET_COLOR_OK;
      }
    }
    if (height === runHeight && color === runColor) continue;
    if (runHeight > 0) {
      drawFill(
        x + runStart,
        bottom - runHeight,
        column - runStart,
        runHeight,
        runColor,
      );
    }
    runStart = column;
    runHeight = height;
    runColor = color;
  }
}

/** @see WinQuake/gl_screen.c SCR_DrawPause */
export function scrDrawPause() {
  if (scr_showpause.value === 0) {
    return;
  }

  if (cl.paused === 0) {
    return;
  }

  const pic = drawCachePic("gfx/pause.lmp");
  if (pic !== null) {
    drawPic(
      (_vid.width - (pic.width || 0)) / 2,
      (_vid.height - 48 - (pic.height || 0)) / 2,
      pic,
    );
  }
}

// scrFormatFPS, scrFormatClock
//
// The strings QS's SCR_DrawFPS ("%4.0f fps") and SCR_DrawClock ("%i:%i%i")
// print
export function scrFormatFPS(fps: number): string {
  return String(Math.round(fps)).padStart(4, " ") + " fps";
}

/** "%5.2f ms gpu"; "gpu n/a" when the device can't time, "gpu ..." at first */
export function scrFormatGPU(status: number, ms: number): string {
  if (status === 2) {
    return "gpu n/a";
  }
  if (ms < 0) {
    return "gpu ...";
  }
  return ms.toFixed(2).padStart(5, " ") + " ms gpu";
}

export function scrFormatClock(time: number): string {
  const minutes = Math.trunc(time / 60);
  const seconds = Math.trunc(time) % 60;
  return minutes + ":" + Math.trunc(seconds / 10) + (seconds % 10);
}

// Draws str right-aligned against the bottom-right corner of the screen,
// line lines up from the bottom (QS draws on CANVAS_BOTTOMRIGHT)
function scrDrawBottomRight(str: string, line: number) {
  const x = _vid.width - str.length * 8;
  const y = _vid.height - 8 - line * 8;
  for (let i = 0; i < str.length; i++) {
    drawCharacter(x + i * 8, y, str.charCodeAt(i));
  }
}

// scrDrawFPS -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c. Frames are counted with
// rFrameCount, so the rate is of 3D frames, as in QS.
let fpsOldtime = 0;
let fpsLastfps = 0;
let fpsOldframecount = 0;
let fpsString = "";
let fpsStringValue = -1;

/** @see QuakeSpasm Quake/gl_screen.c SCR_DrawFPS */
export function scrDrawFPS() {
  const rFrameCount = clState.clRenderer !== null ?
    clState.clRenderer.feedback.rFrameCount :
    0;
  const elapsedTime = hostTiming.realtime - fpsOldtime;
  const frames = rFrameCount - fpsOldframecount;

  if (elapsedTime < 0 || frames < 0) {
    fpsOldtime = hostTiming.realtime;
    fpsOldframecount = rFrameCount;
    return;
  }

  // update value every 3/4 second
  if (elapsedTime > 0.75) {
    fpsLastfps = frames / elapsedTime;
    fpsOldtime = hostTiming.realtime;
    fpsOldframecount = rFrameCount;
  }

  if (scr_showfps.value !== 0) {
    // The string only changes every 0.75 s: build it then
    if (fpsStringValue !== fpsLastfps) {
      fpsStringValue = fpsLastfps;
      fpsString = scrFormatFPS(fpsLastfps);
    }

    scrDrawBottomRight(fpsString, scrIsClockVisible() ? 1 : 0); // make room for clock
  }
}

// scrDrawGPU
//
// Not in QS. With r_gputime on, the GPU's time for a frame, averaged over the
// same 3/4 s window as the fps, on the line above scr_showfps and scr_clock.
// It is the time of the render passes: from the first's start to the last's
// end on WebGPU, their sum on WebGL2 (src/render/gpu_time.ts).
let gpuOldtime = 0;
let gpuOldsamples = 0;
let gpuOldtotal = 0;
let gpuMs = -1; // the window's mean; -1 until the first one has samples
let gpuString = "";
let gpuStringValue = -2;
let gpuStringStatus = -1;

export function scrDrawGPU() {
  if (clState.clRenderer === null) {
    return;
  }
  const fb = clState.clRenderer.feedback;
  const status = fb.gpuStatus;
  if (status === 0) {
    gpuOldtime = 0; // the next time it is turned on starts a new window
    gpuMs = -1;
    return;
  }

  const samples = fb.gpuSamples;
  const total = fb.gpuTotalMs;
  const elapsedTime = hostTiming.realtime - gpuOldtime;
  if (gpuOldtime === 0 || elapsedTime < 0 || samples < gpuOldsamples) {
    gpuOldtime = hostTiming.realtime;
    gpuOldsamples = samples;
    gpuOldtotal = total;
  } else if (elapsedTime > 0.75) {
    // a window with no samples keeps the last mean
    if (samples > gpuOldsamples) {
      gpuMs = (total - gpuOldtotal) / (samples - gpuOldsamples);
    }
    gpuOldtime = hostTiming.realtime;
    gpuOldsamples = samples;
    gpuOldtotal = total;
  }

  if (gpuStringValue !== gpuMs || gpuStringStatus !== status) {
    gpuStringValue = gpuMs;
    gpuStringStatus = status;
    gpuString = scrFormatGPU(status, gpuMs);
  }
  scrDrawBottomRight(
    gpuString,
    (scr_showfps.value !== 0 ? 1 : 0) + (scrIsClockVisible() ? 1 : 0),
  );
}

// scrDrawClock -- johnfitz
//
// Ported from QuakeSpasm Quake/gl_screen.c
let clockString = "";
let clockSeconds = -1;

/**
 * Whether the clock shows: scr_clock is on, or the scores are up (+showscores
 * held, or dead). Icaro's clock keeps its place at the bottom right; Ironwail's
 * is at the top right.
 * @see Ironwail Quake/gl_screen.c SCR_IsClockVisible
 * @see Ironwail Quake/sbar.c Sbar_ShowingScores
 */
export function scrIsClockVisible(): boolean {
  return scr_clock.value !== 0 || scrScores.held ||
    cl.stats[STAT_HEALTH] <= 0;
}

/**
 * Deviation: QuakeSpasm (scr_clock is FitzQuake's, id's Quake has none) draws
 * the clock only for scr_clock 1; Ironwail's
 * shows it for any non-zero value and while the scores are up (it has no Time
 * field in its scoreboard).
 * @see Ironwail Quake/gl_screen.c SCR_DrawClock
 */
export function scrDrawClock() {
  if (!scrIsClockVisible()) {
    return;
  }

  const seconds = Math.trunc(cl.time);
  if (seconds !== clockSeconds) {
    clockSeconds = seconds;
    clockString = scrFormatClock(cl.time);
  }

  scrDrawBottomRight(clockString, 0);
}
