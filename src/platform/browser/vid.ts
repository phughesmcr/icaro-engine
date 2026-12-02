/// <reference lib="dom" />
// Ported from: WinQuake/vid.h -- video driver defs (browser/Three.js)

import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { Sys_Printf } from "../sys.ts";
import {
  d_8to16table,
  d_8to24table,
  type RendererLike,
  vid,
  VID_CBITS,
  vid_dprcap,
  VID_GRADES,
  VID_MaxScale,
  VID_RegisterDriver,
  VID_SetPalette,
  VID_ShiftPalette,
  vid_state,
  viddef_t,
  vrect_t,
} from "../vid_state.ts";
import {
  URLCfg_PixelRatio,
  URLCfg_Renderer,
  URLCfg_RenderScale,
} from "./url_config.ts";

export {
  d_8to16table,
  d_8to24table,
  vid,
  VID_CBITS,
  vid_dprcap,
  VID_GRADES,
  VID_MaxScale,
  VID_SetPalette,
  VID_ShiftPalette,
  viddef_t,
  vrect_t,
};

// menu callback function pointers (stubs for browser)
export const vid_menudrawfn = null;
export const vid_menukeyfn = null;

// The Three.js renderer (WebGPURenderer with automatic WebGL2 fallback) is
// vid_state.renderer (vid_state.ts), so target-neutral modules can read it.

let canvas: HTMLCanvasElement | null = null;

// VID_GetPixelRatio
//
// Web-only deviation, no C equivalent. The device pixel ratio that every
// canvas size and UI scale is derived from. On touch-primary devices (see
// VID_IsTouchPrimary) it is capped at VID_TOUCH_DPR_CAP: a DPR-3
// phone would otherwise fill about 3M pixels per frame, the biggest battery
// and thermal cost. ?dpr=<number> sets it explicitly (clamped to 0.5..4) and
// ?dpr=native removes the cap on any device. Taps are mapped in CSS pixels,
// so they are unaffected. Desktop is not capped; DPR 2 displays are common.

export const VID_TOUCH_DPR_CAP = 2;

/**
 * True on touch-first devices: the primary pointer is coarse, and no mouse or
 * trackpad is attached. A fine pointer alone doesn't count as one: a phone
 * with a stylus (Galaxy S25 Ultra) reports one, but nothing there can hover.
 * match(query) is window.matchMedia(query).
 */
export function VID_IsTouchPrimary(
  match: (query: string) => { matches: boolean },
): boolean {
  return match("(pointer: coarse)").matches === true &&
    !(match("(any-pointer: fine)").matches === true &&
      match("(any-hover: hover)").matches === true);
}

// Returns the ?dpr= override: a number, 'native', or null when absent/invalid.
// The URL is read in url_config.ts.
export function VID_ParsePixelRatio(search: string): number | "native" | null {
  return URLCfg_PixelRatio(new URLSearchParams(search));
}

let _appliedDprCap = 0;

// Pure part of VID_GetPixelRatio. override is VID_ParsePixelRatio's result;
// cap is vid_dprcap's value (0 = none).
export function VID_ComputePixelRatio(
  dpr: number,
  override: number | "native" | null,
  touchPrimary: boolean,
  cap = 0,
): number {
  if (typeof override === "number") return override;
  if (!(dpr > 0)) dpr = 1;
  if (override === "native") return dpr;
  if (cap > 0) return Math.min(dpr, Math.max(cap, 0.5));
  return touchPrimary === true ? Math.min(dpr, VID_TOUCH_DPR_CAP) : dpr;
}

// Applies a changed vid_dprcap: a 'resize' event reaches VID_Resize and
// gl_draw's overlay canvas, which both re-read VID_GetPixelRatio. Called
// once a frame; it only compares numbers.
export function VID_CheckPixelRatio(): void {
  if (vid_dprcap.value === _appliedDprCap) return;
  _appliedDprCap = vid_dprcap.value;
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
export function VID_GetPixelRatio(): number {
  if (_dprOverride === undefined) {
    _dprOverride = VID_ParsePixelRatio(
      window.location !== undefined && window.location !== null ?
        window.location.search :
        "",
    );
    _dprTouchPrimary = typeof window.matchMedia === "function" &&
      VID_IsTouchPrimary((query) => window.matchMedia(query));
  }

  return VID_ComputePixelRatio(
    window.devicePixelRatio,
    _dprOverride,
    _dprTouchPrimary,
    vid_dprcap.value,
  );
}

// Forget the cached override and pointer check (tests).
export function VID_ResetPixelRatio(): void {
  _dprOverride = undefined;
  _dprTouchPrimary = false;
}

// VID_ParseRenderScale
//
// Web-only, no C equivalent. Reads ?scale= from a URL query string: the
// fraction of the screen's pixels the 3D view is rendered at, which the
// browser then stretches to fill the page. 0.5 renders a quarter of the
// pixels, for weak GPUs such as smart-TV browsers. Clamped to 0.25..1;
// missing or invalid values give 1 (full resolution).

// WebGL drawing-buffer pixels per 2D overlay pixel: ?scale= (set once by
// VID_Init) times the dynamic resolution step (VID_SetDynamicScale), divided
// by r_scale (VID_SetScaleDivisor). R_SetupGL scales the view rectangle by it.
// It is vid_state.vid_renderscale.
let vid_basescale = 1; // ?scale=
let vid_dynscale = 1; // vid_dynres step
let vid_scalediv = 1; // r_scale

/** Tests only: a stub renderer and ?scale=, without VID_Init. */
export function VID_SetTestRenderer(r: RendererLike, basescale: number): void {
  vid_state.renderer = r;
  vid_basescale = basescale;
  vid_dynscale = 1;
  vid_scalediv = 1;
  vid_state.vid_renderscale = basescale;
}

// Recomputes vid_renderscale and resizes the drawing buffer. The canvas's CSS
// size and the 2D overlay are unchanged.
function VID_ApplyRenderScale() {
  vid_state.vid_renderscale = vid_basescale * vid_dynscale / vid_scalediv;
  if (vid_state.renderer === null) return;
  if (
    vid_state.renderer.xr != null && vid_state.renderer.xr.isPresenting === true
  ) return;
  vid_state.renderer.setPixelRatio(
    VID_GetPixelRatio() * vid_state.vid_renderscale,
  );
  VID_SetPixelated();
}

/**
 * Web-only, no C equivalent: sets the dynamic resolution step (src/
 * vid_dynres.ts), a fraction of ?scale= and r_scale.
 */
export function VID_SetDynamicScale(scale: number): void {
  vid_dynscale = scale;
  VID_ApplyRenderScale();
}

/**
 * Ironwail r_scale (gl_screen.c SCR_UpdateScreen sets r_refdef.scale): the 3D
 * view is drawn at 1/divisor of the screen's pixels and stretched back with
 * nearest filtering. Ironwail renders to a smaller framebuffer and scales it
 * up (R_WarpScaleView); here the WebGL canvas is the smaller buffer, which
 * the browser stretches with image-rendering: pixelated. The divisor is
 * multiplied with ?scale= and vid_dynres rather than replacing them.
 */
export function VID_SetScaleDivisor(divisor: number): void {
  if (divisor === vid_scalediv) return;
  vid_scalediv = divisor;
  VID_ApplyRenderScale();
}

/** The screen's height in device pixels (Ironwail's vid.height). */
export function VID_PhysicalHeight(): number {
  return Math.floor(vid.height * VID_GetPixelRatio());
}

// A lower-resolution buffer is stretched with hard pixel edges, not blurred
function VID_SetPixelated() {
  if (canvas === null || canvas.style == null) return;
  canvas.style.imageRendering = vid_basescale < 1 || vid_scalediv > 1 ?
    "pixelated" :
    "";
}

// The ?scale= render scale, read in url_config.ts
export function VID_ParseRenderScale(search: string): number {
  return URLCfg_RenderScale(new URLSearchParams(search));
}

let _rendererOverride: "webgpu" | "webgl" | null = null;

/** Host-supplied renderer override ('webgpu', 'webgl', or null for auto). */
export function VID_SetRendererOverride(backend: string | null): void {
  if (backend === "webgpu" || backend === "webgl") {
    _rendererOverride = backend;
  } else {
    _rendererOverride = null;
  }
}

// The ?renderer= backend override ('webgpu', 'webgl', or null for auto)
export function VID_ParseRenderer(search: string): string | null {
  return URLCfg_Renderer(new URLSearchParams(search));
}

// VID_Init
//
// Called at startup to set up translation tables.
// Takes 256 8-bit RGB values. The palette data will go away after the call,
// so it must be copied off if the video driver will need it again.
//
// For browser: creates a canvas and initializes Three.js WebGPURenderer
// (automatically falling back to WebGL2 when WebGPU is unavailable or when
// ?renderer=webgl is requested).

export async function VID_Init(
  palette: Uint8Array | null,
  gammaparm: number | null = null,
  { headless = false, forceWebGL = null }: {
    headless?: boolean;
    forceWebGL?: boolean | null;
  } = {},
): Promise<void> {
  Sys_Printf("VID_Init");

  _appliedDprCap = vid_dprcap.value;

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
  vid.recalc_refdef = 1;

  // allocate buffers
  vid.buffer = new Uint8Array(vid.width * vid.height);
  vid.conbuffer = vid.buffer;
  vid.conrowbytes = vid.rowbytes;
  vid.colormap = new Uint8Array(256 * VID_GRADES);

  // build palette lookup
  if (palette) {
    Check_Gamma(palette, gammaparm);
    VID_SetPalette(palette);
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
  const preferredRenderer = _rendererOverride !== null ?
    _rendererOverride :
    VID_ParseRenderer(search);
  const useWebGL = forceWebGL !== null ?
    forceWebGL === true :
    preferredRenderer === "webgl";

  // create Three.js WebGPURenderer (automatic WebGL2 fallback when WebGPU is
  // unavailable or ?renderer=webgl is requested). Port boundary: RendererLike
  // describes what core and render read of it, and WebGPURenderer doesn't fit
  // it: getContext, backend, getViewport (Vector4), onDeviceLost
  // (DeviceLostInfo) and xr.setReferenceSpaceType/setSession (XR types)
  // differ, so it goes in as unknown until RendererLike is aligned (after
  // 5T18).
  vid_state.renderer = new WebGPURenderer({
    canvas: canvas,
    antialias: false, // Quake didn't have AA
    alpha: false,
    depth: true,
    stencil: false,
    powerPreference: "high-performance",
    forceWebGL: useWebGL,
  }) as unknown as RendererLike;
  // set: WebGPURenderer has init; the port leaves it optional for stubs
  await vid_state.renderer.init!();

  // Web-only: ?scale= renders the 3D view below screen resolution (see
  // VID_ParseRenderScale). The 2D overlay canvas in gl_draw.ts keeps the
  // same VID_GetPixelRatio, so menus and the HUD stay sharp.
  vid_basescale = VID_ParseRenderScale(search);
  vid_state.vid_renderscale = vid_basescale * vid_dynscale / vid_scalediv;
  vid_state.renderer.setSize(canvas.width, canvas.height);
  vid_state.renderer.setPixelRatio(
    VID_GetPixelRatio() * vid_state.vid_renderscale,
  );
  VID_SetPixelated();
  vid_state.renderer.outputColorSpace = THREE.SRGBColorSpace;
  vid_state.renderer.autoClear = false; // we manage clearing ourselves, like Quake did
  vid_state.renderer.sortObjects = false; // we sort manually via BSP front-to-back

  // LinearToneMapping at exposure 1 changes nothing. The gamma and contrast
  // cvars are QuakeSpasm's post-process (gl_gamma.ts), not an exposure.
  vid_state.renderer.toneMapping = THREE.LinearToneMapping;
  vid_state.renderer.toneMappingExposure = 1.0;

  // listen for window resize
  window.addEventListener("resize", function () {
    VID_Resize();
  });

  // Web-only: Three.js restores the size it saved when the session began,
  // and any resize during the session was skipped (see VID_Resize), so
  // resync canvas, vid and renderer once it ends.
  if (
    vid_state.renderer.xr != null &&
    typeof vid_state.renderer.xr.addEventListener === "function"
  ) {
    vid_state.renderer.xr.addEventListener("sessionend", function () {
      VID_Resize();
    });
  }

  const backendName = vid_state.renderer.backend?.isWebGPUBackend === true ?
    "WebGPU" :
    "WebGL2";
  Sys_Printf(
    "WebGPURenderer initialized [" + backendName + "] (" + vid.width + "x" +
      vid.height + ")\n",
  );
}

// VID_Resize
//
// Web-only, no C equivalent: the window 'resize' handler. While an XR
// session is presenting, the headset owns the drawing buffer size, so
// setSize/setPixelRatio are skipped; the sessionend listener calls this
// again so canvas, vid and renderer agree afterwards.

export function VID_Resize(
  r: RendererLike | null = vid_state.renderer,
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
  vid.recalc_refdef = 1;

  // Re-read the pixel ratio: browser zoom and moving the window to a
  // screen with another DPI change it and fire 'resize'.
  r.setSize(c.width, c.height);
  r.setPixelRatio(VID_GetPixelRatio() * vid_state.vid_renderscale);
}

// VID_Shutdown
//
// Called at shutdown.

export function VID_Shutdown(): void {
  Sys_Printf("VID_Shutdown");

  if (vid_state.renderer) {
    vid_state.renderer.dispose();
    vid_state.renderer = null;
  }

  if (canvas && canvas.parentNode) {
    canvas.parentNode.removeChild(canvas);
    canvas = null;
  }
}

// VID_Update
//
// Flushes the given rectangles from the view buffer to the screen.
// In Three.js, the actual rendering is handled by renderer.render() in
// gl_rmain.ts, so this is largely a no-op.

export function VID_Update(_rects: unknown): void {
  // Three.js handles buffer swaps internally via renderer.render()
}

// VID_SetMode
//
// Sets the mode; only used by the Quake engine for resetting to mode 0
// (the base mode) on memory allocation failures.

export function VID_SetMode(
  _modenum: number,
  palette: Uint8Array | null,
): number {
  // In browser, we only have one "mode" - the canvas size
  if (palette) {
    VID_SetPalette(palette);
  }

  vid.recalc_refdef = 1;

  return 1; // success
}

// VID_HandlePause
//
// Called only on Win32, when pause happens, so the mouse can be released.
// In browser, we use Pointer Lock API instead.

export function VID_HandlePause(_pause: boolean): void {
  // Browser: Pointer Lock API handles this naturally
  // When paused, we can exit pointer lock if desired
}

// Check_Gamma (gl_vidnt.c)
//
// GLQuake bakes a gamma curve into the palette once, at VID_Init:
// pow( ( c + 1 ) / 256, vid_gamma ). vid_gamma is 1 on 3Dfx cards and 0.7 on
// everything else, or the -gamma command-line value (read by Host_Init and
// passed in, so vid.ts needn't import common.ts). The port takes the non-3Dfx
// path. Like the C it rewrites the palette in place, so host_basepal
// (Draw_Fill, 2D pics) sees the corrected colours too.

let vid_gamma = 1.0;
const _gamma_checked = new WeakSet<Uint8Array>(); // palettes already corrected

export function Check_Gamma_Palette(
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

export function Check_Gamma(
  pal: Uint8Array,
  gammaparm: number | null = null,
): void {
  // C runs this once per VID_Init on a freshly loaded palette; guard so a
  // second call can't apply the curve twice to the same array.
  if (_gamma_checked.has(pal)) return;
  _gamma_checked.add(pal);

  if (gammaparm === null) {
    vid_gamma = 0.7; // default to 0.7 on non-3dfx hardware
  } else {
    vid_gamma = gammaparm;
  }

  Check_Gamma_Palette(pal, vid_gamma);
}

VID_RegisterDriver({
  getPixelRatio: VID_GetPixelRatio,
  checkPixelRatio: VID_CheckPixelRatio,
  setDynamicScale: VID_SetDynamicScale,
  setScaleDivisor: VID_SetScaleDivisor,
});
