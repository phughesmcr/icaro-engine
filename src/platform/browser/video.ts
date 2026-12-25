/// <reference lib="dom" />
// Origin: WinQuake/vid.h; WinQuake/gl_vidnt.c
// video driver defs (browser/Three.js)

import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
// the features three asks a device for; three/webgpu doesn't export the list
import {
  GPUFeatureName as threeFeatures,
} from "three/src/renderers/webgpu/utils/WebGPUConstants.js";
import { sysPrintf } from "../sys.ts";
import { glUseFirstVertexConvention } from "./provoking_vertex.ts";
import { vidStopFrameLoop } from "./vsync.ts";
import {
  type RendererLike,
  vid,
  VID_GRADES,
  type VidDriver,
  type VidRenderer,
  vidRendererSetting,
  vidSetPalette,
  vidState,
} from "../vid_state.ts";
import {
  urlCfgPixelRatio,
  urlCfgRenderer,
  urlCfgRenderScale,
} from "./url_config.ts";

// The Three.js renderer (WebGPURenderer with automatic WebGL2 fallback) is
// vidState.renderer (vid_state.ts), so target-neutral modules can read it.

let canvas: HTMLCanvasElement | null = null;

// vidGetPixelRatio
//
// Web-only deviation, no C equivalent. The device pixel ratio that every
// canvas size and UI scale is derived from. On touch-primary devices (see
// vidIsTouchPrimary) it is capped at VID_TOUCH_DPR_CAP: a DPR-3
// phone would otherwise fill about 3M pixels per frame, the biggest battery
// and thermal cost. ?dpr=<number> sets it explicitly (clamped to 0.5..4) and
// ?dpr=native removes the cap on any device. Taps are mapped in CSS pixels,
// so they are unaffected. Desktop is not capped; DPR 2 displays are common.
// vid_viewlimit limits the 3D view alone, below this (vid_state.ts vidViewScale).

export const VID_TOUCH_DPR_CAP = 2;

/**
 * True on touch-first devices: the primary pointer is coarse, and no mouse or
 * trackpad is attached. A fine pointer alone doesn't count as one: a phone
 * with a stylus (Galaxy S25 Ultra) reports one, but nothing there can hover.
 * match(query) is window.matchMedia(query).
 */
export function vidIsTouchPrimary(
  match: (query: string) => { matches: boolean },
): boolean {
  return match("(pointer: coarse)").matches === true &&
    !(match("(any-pointer: fine)").matches === true &&
      match("(any-hover: hover)").matches === true);
}

// Returns the ?dpr= override: a number, 'native', or null when absent/invalid.
// The URL is read in url_config.ts.
export function vidParsePixelRatio(search: string): number | "native" | null {
  return urlCfgPixelRatio(new URLSearchParams(search));
}

// Pure part of vidGetPixelRatio. override is vidParsePixelRatio's result.
export function vidComputePixelRatio(
  dpr: number,
  override: number | "native" | null,
  touchPrimary: boolean,
): number {
  if (typeof override === "number") return override;
  if (!(dpr > 0)) dpr = 1;
  if (override === "native") return dpr;
  return touchPrimary === true ? Math.min(dpr, VID_TOUCH_DPR_CAP) : dpr;
}

// Is the canvas another size than the window? Safari on an iPhone fires
// 'resize' with the old height when its tab bar goes, and no other once the
// window has grown, so the event alone leaves the canvas short.
function vidWindowDiffers(): boolean {
  // Where vidResize would do nothing, there is nothing to ask of it
  const r = vidState.renderer;
  if (canvas === null || r === null) return false;
  if (r.xr != null && r.xr.isPresenting === true) return false;
  return window.innerWidth !== vid.width || window.innerHeight !== vid.height;
}

// Applies a changed window size: a 'resize' event reaches vidResize, gl_draw's
// screen size and the touch controls, which re-read vidGetPixelRatio and the
// window. Called once a frame; it only compares numbers.
export function vidCheckSize(): void {
  if (!vidWindowDiffers()) return;
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" && typeof Event === "function"
  ) {
    window.dispatchEvent(new Event("resize"));
  }
}

let _dprOverride: number | "native" | null | undefined = undefined; // undefined = not read yet
let _dprTouchPrimary = false;

// The override and pointer type are fixed for the page's lifetime, so read
// them once; this runs several times a frame (gl_draw's virtual size getters).
export function vidGetPixelRatio(): number {
  if (_dprOverride === undefined) {
    _dprOverride = vidParsePixelRatio(
      window.location !== undefined && window.location !== null ?
        window.location.search :
        "",
    );
    _dprTouchPrimary = typeof window.matchMedia === "function" &&
      vidIsTouchPrimary((query) => window.matchMedia(query));
    vidState.touchPrimary = _dprTouchPrimary;
  }

  return vidComputePixelRatio(
    window.devicePixelRatio,
    _dprOverride,
    _dprTouchPrimary,
  );
}

// Forget the cached override and pointer check (tests).
export function vidResetPixelRatio(): void {
  _dprOverride = undefined;
  _dprTouchPrimary = false;
  vidState.touchPrimary = false;
}

// vidParseRenderScale
//
// Web-only, no C equivalent. Reads ?scale= from a URL query string: the
// fraction of the screen's pixels the 3D view is rendered at, which the
// browser then stretches to fill the page. 0.5 renders a quarter of the
// pixels, for weak GPUs such as smart-TV browsers. Clamped to 0.25..1;
// missing or invalid values give 1 (full resolution).

// ?scale=, set once by vidInit. Times the dynamic resolution step
// (vidSetDynamicScale) and divided by r_scale (vidSetScaleDivisor) it is
// vidState.vidRenderScale, which vidViewScale sizes the view's target by.
let vidBaseScale = 1;

/** Tests only: a stub renderer and ?scale=, without vidInit. */
export function vidSetTestRenderer(
  r: RendererLike | null,
  basescale: number,
): void {
  vidState.renderer = r;
  vidBaseScale = basescale;
  vidState.vidDynScale = 1;
  vidState.vidScaleDiv = 1;
  vidState.vidRenderScale = basescale;
}

// Recomputes vidRenderScale. The canvas and the 2D drawing keep their size.
function vidApplyRenderScale() {
  vidState.vidRenderScale = vidBaseScale * vidState.vidDynScale /
    vidState.vidScaleDiv;
  if (vidState.renderer === null) return;
  if (
    vidState.renderer.xr != null && vidState.renderer.xr.isPresenting === true
  ) return;
  // the canvas stays full size: post_process.ts draws the 3D view into a
  // smaller target, so the 2D drawing is sharp at any render scale
  vidState.renderer.setPixelRatio(vidGetPixelRatio());
}

/**
 * Web-only, no C equivalent: sets the dynamic resolution step (src/
 * dynamic_resolution.ts), a fraction of ?scale= and r_scale.
 */
export function vidSetDynamicScale(scale: number): void {
  vidState.vidDynScale = scale;
  vidApplyRenderScale();
}

/**
 * Ironwail r_scale (gl_screen.c SCR_UpdateScreen sets r_refdef.scale): the 3D
 * view is drawn at 1/divisor of the screen's pixels and stretched back with
 * nearest filtering. Ironwail renders to a smaller framebuffer and scales it
 * up (R_WarpScaleView); so does post_process.ts's view target, which
 * rGammaCorrect draws to the full-size canvas. The divisor is multiplied with
 * ?scale= and vid_dynres rather than replacing them.
 */
export function vidSetScaleDivisor(divisor: number): void {
  if (divisor === vidState.vidScaleDiv) return;
  vidState.vidScaleDiv = divisor;
  vidApplyRenderScale();
}

/** The screen's height in device pixels (Ironwail's vid.height). */
export function vidPhysicalHeight(): number {
  return Math.floor(vid.height * vidGetPixelRatio());
}

// The ?scale= render scale, read in url_config.ts
export function vidParseRenderScale(search: string): number {
  return urlCfgRenderScale(new URLSearchParams(search));
}

// The ?renderer= backend override ('webgpu', 'webgl', or null for auto)
export function vidParseRenderer(search: string): string | null {
  return urlCfgRenderer(new URLSearchParams(search));
}

// A browser that doesn't answer about VR in this long starts as it would
// without a headset
const XR_PROBE_MS = 2000;

// An Android phone's browser. A headset's says "VR Safari", with or without
// "Mobile" before it, and a tablet's plain "Safari".
function vidIsAndroidPhone(userAgent: string): boolean {
  return userAgent.includes("Android") && userAgent.includes("Mobile Safari/");
}

/**
 * Web-only: whether to make the renderer on WebGL2. preferred is ?renderer=,
 * setting is Options > Video's. Under 'auto' a device with immersive VR gets
 * WebGL2: three's WebGPU backend can't present to a WebXR session without the
 * "webgpu" session feature. It is asked before the renderer is made, since a
 * canvas can't switch backends afterwards. Android phones are not asked: their
 * Cardboard support would answer yes with no headset.
 */
export async function vidChooseWebGL(
  preferred: string | null,
  setting: VidRenderer,
  xr: Pick<XRSystem, "isSessionSupported"> | null | undefined,
  userAgent: string,
  timeoutMs: number = XR_PROBE_MS,
): Promise<boolean> {
  const chosen = preferred ?? setting;
  if (chosen !== "auto") return chosen === "webgl";
  if (xr === null || xr === undefined || vidIsAndroidPhone(userAgent)) {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      xr.isSessionSupported("immersive-vr"),
      new Promise<boolean>((done) => {
        timer = setTimeout(done, timeoutMs, false);
      }),
    ]);
  } catch {
    return false; // refused, as in a frame without "xr-spatial-tracking"
  } finally {
    clearTimeout(timer);
  }
}

// vidInit
//
// Called at startup to set up translation tables.
// Takes 256 8-bit RGB values. The palette data will go away after the call,
// so it must be copied off if the video driver will need it again.
//
// For browser: creates a canvas and initializes Three.js WebGPURenderer
// (automatically falling back to WebGL2 when WebGPU is unavailable). WebGL2 is
// also used when ?renderer=webgl or else Options > Video asks for it, and when
// neither chooses and the device has immersive VR, Android phones aside
// (vidChooseWebGL).

/** @see WinQuake/gl_vidnt.c VID_Init */
export async function vidInit(
  palette: Uint8Array | null,
  gammaparm: number | null = null,
  { headless = false, forceWebGL = null }: {
    headless?: boolean;
    forceWebGL?: boolean | null;
  } = {},
): Promise<void> {
  sysPrintf("VID_Init");

  // default video dimensions
  vid.width = 640; // was 320 in software Quake
  vid.height = 480; // was 200 in software Quake
  vid.aspect = vid.width / vid.height;
  vid.numpages = 1;
  vid.rowbytes = vid.width;
  vid.conwidth = vid.width;
  vid.conheight = vid.height;
  vid.maxwarpwidth = 320;
  vid.maxwarpheight = 200;
  vid.fullbright = 256 - 32; // last 32 colors are fullbright in Quake palette
  vid.recalcRefdef = 1;

  // allocate buffers
  vid.buffer = new Uint8Array(vid.width * vid.height);
  vid.conbuffer = vid.buffer;
  vid.conrowbytes = vid.rowbytes;
  vid.colormap = new Uint8Array(256 * VID_GRADES);

  // build palette lookup
  if (palette !== null) {
    checkGamma(palette, gammaparm);
    vidSetPalette(palette);
  }

  if (headless === true) {
    return;
  }

  // create canvas element
  canvas = document.createElement("canvas");
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.display = "block";
  document.body.appendChild(canvas);

  // update vid dimensions to match actual canvas
  vid.width = canvas.width;
  vid.height = canvas.height;
  vid.aspect = vid.width / vid.height;
  vid.rowbytes = vid.width;
  vid.conwidth = vid.width;
  vid.conheight = vid.height;

  const search = window.location !== undefined && window.location !== null ?
    window.location.search :
    "";
  const useWebGL = forceWebGL !== null ?
    forceWebGL === true :
    await vidChooseWebGL(
      vidParseRenderer(search),
      vidRendererSetting(),
      navigator.xr,
      navigator.userAgent,
    );

  // Web-only: ?scale= renders the 3D view below screen resolution (see
  // vidParseRenderScale), into a smaller target (post_process.ts). The
  // canvas keeps vidGetPixelRatio, so menus and the HUD stay sharp.
  vidBaseScale = vidParseRenderScale(search);
  vidState.vidRenderScale = vidBaseScale * vidState.vidDynScale /
    vidState.vidScaleDiv;

  vidState.renderer = await vidCreateRenderer(canvas, useWebGL);

  // listen for window resize
  window.addEventListener("resize", function () {
    vidResize();
  });

  const backendName = vidState.renderer.backend?.isWebGPUBackend === true ?
    "WebGPU" :
    "WebGL2";
  sysPrintf(
    "WebGPURenderer initialized [" + backendName + "] (" + vid.width + "x" +
      vid.height + ")\n",
  );
}

/**
 * Web-only: what three draws the canvas as. Outside WebXR the canvas takes
 * display values as they are written and has no depth, so every pass that
 * draws to it encodes its own colour (gamma.ts, draw2d_pass.ts) and the 3D view
 * has a target with depth (post_process.ts). With an sRGB canvas or tone
 * mapping, three would draw into a full-size target of its own and copy it to
 * the canvas after each render and clear: 12 bytes a pixel, and 4 for the
 * canvas's depth.
 *
 * WebXR's views are drawn straight to the headset's buffers, which need all of
 * that, so webxr.ts turns it on for a session, before three makes them.
 * LinearToneMapping at exposure 1 changes nothing. The gamma and contrast cvars
 * are QuakeSpasm's post-process (gamma.ts), not an exposure.
 */
export function vidSetCanvasOutput(
  renderer: Pick<
    RendererLike,
    "depth" | "outputColorSpace" | "toneMapping" | "toneMappingExposure"
  >,
  xr: boolean,
): void {
  renderer.depth = xr;
  renderer.outputColorSpace = xr ?
    THREE.SRGBColorSpace :
    THREE.LinearSRGBColorSpace;
  renderer.toneMapping = xr ? THREE.LinearToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
}

// Web-only: an initialized renderer on the canvas, set up as the engine draws.
async function vidCreateRenderer(
  target: HTMLCanvasElement,
  useWebGL: boolean,
  device?: GPUDevice,
): Promise<RendererLike> {
  // Three.js WebGPURenderer (automatic WebGL2 fallback when WebGPU is
  // unavailable or ?renderer=webgl is requested). Port boundary: RendererLike
  // (vid_state.ts) mirrors three's declarations of what core and render read
  // of the renderer, so it assigns without a cast.
  const renderer: RendererLike = new WebGPURenderer({
    canvas: target,
    antialias: false, // Quake didn't have AA
    alpha: false,
    depth: false, // vidSetCanvasOutput
    stencil: false,
    powerPreference: "high-performance",
    forceWebGL: useWebGL,
    device, // undefined: three asks for one
  });
  await renderer.init();
  // Web-only: keeps ANGLE on Metal from emulating GL's last-vertex rule for
  // flat varyings, a draw at a time (provoking_vertex.ts)
  glUseFirstVertexConvention(renderer.backend);

  renderer.setSize(vid.width, vid.height);
  renderer.setPixelRatio(vidGetPixelRatio());
  vidSetCanvasOutput(renderer, false);
  renderer.autoClear = false; // we manage clearing ourselves, like Quake did
  renderer.sortObjects = false; // we sort manually via BSP front-to-back

  // Web-only: Three.js restores the size it saved when the session began,
  // and any resize during the session was skipped (see vidResize), so
  // resync canvas, vid and renderer once it ends.
  if (
    renderer.xr != null &&
    typeof renderer.xr.addEventListener === "function"
  ) {
    renderer.xr.addEventListener("sessionend", function () {
      vidResize();
    });
  }

  return renderer;
}

/**
 * Web-only (see context_loss.ts): replaces vidState.renderer, on the same
 * canvas and backend (a canvas can't switch), after a lost WebGL context or
 * WebGPU device. The caller has disposed the old renderer.
 */
export async function vidRecreateRenderer(
  useWebGL: boolean,
): Promise<RendererLike> {
  const started = generation;
  const target = canvas;
  if (target === null) throw new Error("no canvas");
  const device = useWebGL ? undefined : await vidRequestDevice(started);
  let renderer: RendererLike;
  try {
    renderer = await createRenderer(target, useWebGL, device);
  } catch (err) {
    device?.destroy();
    throw err;
  }
  if (device !== undefined) vidOwnDevice(renderer, device);
  if (started !== generation) {
    await renderer.dispose();
    vidCheckGeneration(started);
  }
  vidState.renderer = renderer;
  return renderer;
}

// three destroys only a device it asked for, so the one given to it goes once
// its renderer is disposed
function vidOwnDevice(renderer: RendererLike, device: GPUDevice): void {
  const dispose = renderer.dispose.bind(renderer);
  renderer.dispose = () => dispose().finally(() => device.destroy());
}

// vidShutdown ends a generation; a renderer being made for it is dropped
let generation = 0;
let cancelRetry: (() => void) | null = null; // ends the adapter retry's wait

/** How often the video driver was shut down (context_loss.ts). */
export function vidGeneration(): number {
  return generation;
}

function vidCheckGeneration(started: number): void {
  if (started !== generation) throw new Error("video was shut down");
}

let createRenderer = vidCreateRenderer;

// Right after a loss the browser may have no adapter yet
const ADAPTER_RETRY_MS = 1000;

// A device for a replaced renderer, asked for here and not by three: with no
// adapter, three falls back to its WebGL2 backend, which throws on a canvas
// that held a WebGPU context and leaves a listener on it
async function vidRequestDevice(started: number): Promise<GPUDevice> {
  // as three asks; featureLevel isn't in the declared options yet
  const options = {
    powerPreference: "high-performance" as const,
    featureLevel: "compatibility",
  };
  const request = () => navigator.gpu.requestAdapter(options);
  let adapter = await request();
  vidCheckGeneration(started);
  if (adapter === null) {
    await new Promise<void>((done) => {
      const timer = setTimeout(done, ADAPTER_RETRY_MS);
      cancelRetry = () => {
        clearTimeout(timer);
        done();
      };
    });
    cancelRetry = null;
    vidCheckGeneration(started);
    adapter = await request();
    vidCheckGeneration(started);
  }
  if (adapter === null) throw new Error("no WebGPU adapter");
  const features = adapter.features;
  const device = await adapter.requestDevice({
    requiredFeatures: (Object.values(threeFeatures) as GPUFeatureName[])
      .filter((name) => features.has(name)),
  });
  if (started !== generation) device.destroy();
  vidCheckGeneration(started);
  return device;
}

/** Tests only: the canvas and renderer factory vidRecreateRenderer uses. */
export function vidSetTestCanvas(
  target: HTMLCanvasElement | null,
  create: typeof vidCreateRenderer = vidCreateRenderer,
): void {
  canvas = target;
  createRenderer = create;
}

// vidResize
//
// Web-only, no C equivalent: the window 'resize' handler. While an XR
// session is presenting, the headset owns the drawing buffer size, so
// setSize/setPixelRatio are skipped; the sessionend listener calls this
// again so canvas, vid and renderer agree afterwards.

export function vidResize(
  r: RendererLike | null = vidState.renderer,
  c: HTMLCanvasElement | null = canvas,
): void {
  if (r === null || c === null) return;
  if (r.xr != null && r.xr.isPresenting === true) return;

  c.width = window.innerWidth;
  c.height = window.innerHeight;
  vid.width = c.width;
  vid.height = c.height;
  vid.aspect = vid.width / vid.height;
  vid.rowbytes = vid.width;
  vid.conwidth = vid.width;
  vid.conheight = vid.height;
  vid.recalcRefdef = 1;

  // Re-read the pixel ratio: browser zoom and moving the window to a
  // screen with another DPI change it and fire 'resize'.
  r.setSize(c.width, c.height);
  r.setPixelRatio(vidGetPixelRatio());
}

// vidShutdown
//
// Called at shutdown.

/** @see WinQuake/gl_vidnt.c VID_Shutdown */
export function vidShutdown(): void {
  sysPrintf("VID_Shutdown");
  generation++;
  cancelRetry?.();
  vidStopFrameLoop(); // held on the window's frames while a renderer is lost

  if (vidState.renderer !== null) {
    vidState.renderer.dispose();
    vidState.renderer = null;
  }

  if (canvas !== null && canvas.parentNode !== null) {
    canvas.parentNode.removeChild(canvas);
    canvas = null;
  }
}

// Check_Gamma (gl_vidnt.c)
//
// GLQuake bakes a gamma curve into the palette once, at VID_Init:
// pow( ( c + 1 ) / 256, vidGamma ). vidGamma is 1 on 3Dfx cards and 0.7 on
// everything else, or the -gamma command-line value (read by hostInit and
// passed in, so video.ts needn't import the command line). The port takes the non-3Dfx
// path. Like the C it rewrites the palette in place, so host_basepal
// (drawFill, 2D pics) sees the corrected colours too.

/** @see WinQuake/gl_vidnt.c vid_gamma */
let vidGamma = 1.0;
const _gammaChecked = new WeakSet<Uint8Array>(); // palettes already corrected

export function checkGammaPalette(
  pal: Uint8Array,
  gamma: number,
): Uint8Array {
  for (let i = 0; i < 768; i++) {
    const f = Math.pow((pal[i] + 1) / 256.0, gamma);
    let inf = Math.floor(f * 255 + 0.5);
    if (inf < 0) {
      inf = 0;
    }
    if (inf > 255) {
      inf = 255;
    }
    pal[i] = inf;
  }

  return pal;
}

/** @see WinQuake/gl_vidnt.c Check_Gamma */
export function checkGamma(
  pal: Uint8Array,
  gammaparm: number | null = null,
): void {
  // C runs this once per VID_Init on a freshly loaded palette; guard so a
  // second call can't apply the curve twice to the same array.
  if (_gammaChecked.has(pal)) return;
  _gammaChecked.add(pal);

  if (gammaparm === null) {
    vidGamma = 0.7; // default to 0.7 on non-3dfx hardware
  } else {
    vidGamma = gammaparm;
  }

  checkGammaPalette(pal, vidGamma);
}

export const videoDriver: VidDriver = {
  getPixelRatio: vidGetPixelRatio,
  checkSize: vidCheckSize,
  setDynamicScale: vidSetDynamicScale,
  setScaleDivisor: vidSetScaleDivisor,
};
