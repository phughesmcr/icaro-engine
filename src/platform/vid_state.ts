/// <reference lib="dom" />
// Origin: Icaro; WinQuake/vid.h; Ironwail Quake/gl_vidsdl.c
// Target-neutral video, WebXR, and WebGL context-loss state and driver port.
// Browser implementations (video.ts, vsync.ts, webxr.ts, context_loss.ts)
// register into this module so core and game modules never import browser-only
// files directly.

import type { ArrayCamera, ColorRepresentation, Group } from "three";
import {
  storageGetSetting,
  storageRemoveSetting,
  storageSetSetting,
} from "./ports/storage_port.ts";
import { URL_SAFE } from "./trust.ts";
import type { CvarDesc } from "./cvar_desc.ts";

export interface VidDriver {
  getPixelRatio: () => number;
  checkSize: () => void;
  setDynamicScale: (scale: number) => void;
  setScaleDivisor: (divisor: number) => void;
}

interface RendererViewportLike {
  x: number;
  y: number;
  z: number;
  w: number;
  width?: number;
  height?: number;
  multiplyScalar?: (s: number) => unknown;
}

interface RendererSizeLike {
  x: number;
  y: number;
}

// Methods, not function-typed properties, below and in RendererLike: their
// parameters are checked bivariantly, so three's WebGPURenderer (whose
// methods take Object3D, Camera, Texture, Vector4...) assigns to the port
// without the port naming three's types. Members mirror @types/three
// 0.187's declarations (Renderer.d.ts, XRManager.d.ts), the newest there is;
// three itself is r188. The three types are `import type`s, erased at build
// time, so nothing of three loads here.
interface RendererXRLike {
  enabled: boolean;
  readonly isPresenting: boolean;
  setReferenceSpaceType(type: string): void;
  setSession(session: XRSession | null): Promise<void>;
  getSession(): XRSession | null;
  getController(index: number): Group;
  getCamera(): ArrayCamera;
  addEventListener(type: string, listener: () => void): void;
}

/**
 * Types a module that can name three's classes fills in for the port, by
 * augmenting this interface (webxr.ts adds `xr`: the port names only a few
 * of three's types, as `import type`). Unaugmented, RendererLike keeps the
 * neutral type.
 */
export interface RendererSlots {
  /** never set: it keeps the interface non-empty for the linter */
  readonly _port?: never;
}

export interface RendererBackendLike {
  /** three's Backend base declares it, so the port isn't a weak type to it */
  readonly domElement?: HTMLCanvasElement | OffscreenCanvas | null;
  readonly isWebGPUBackend?: boolean;
  readonly isWebGLBackend?: boolean;
  /** WebGPUBackend's GPUDevice, once initialized (context_loss.ts) */
  readonly device?: {
    readonly lost: Promise<
      { readonly reason: string; readonly message: string }
    >;
  } | null;
  /**
   * three r188's read-back of GPU timer queries, which its animation loop
   * calls once a frame (gpu_time.ts calls it too). Optional: @types/three
   * has no r188 declarations yet.
   */
  resolveTimestamps?(): void;
}

/** three's DeviceLostInfo, as Renderer.onDeviceLost receives it. */
export interface RendererDeviceLostInfo {
  api: "WebGL" | "WebGPU";
  message: string;
  reason: string | null;
  originalEvent: unknown;
}

/** What the WebGL2 backend's getContext() returns, once narrowed. */
export interface RendererContextLike {
  depthRange?: (zNear: number, zFar: number) => void;
  finish?: () => void;
  readPixels?: (
    x: number,
    y: number,
    width: number,
    height: number,
    format: number,
    type: number,
    pixels: ArrayBufferView | null,
  ) => void;
  RGBA?: number;
  UNSIGNED_BYTE?: number;
  isContextLost?: () => boolean;
}

export interface RendererLike {
  domElement: {
    addEventListener?: (
      type: string,
      listener: (event: { preventDefault?: () => void }) => void,
    ) => void;
    width?: number;
    height?: number;
    style?: { imageRendering?: string };
    /** HTMLCanvasElement.toDataURL (the screenshot command) */
    toDataURL?: (type: string) => string;
  };

  xr: RendererSlots extends { xr: infer X } ? X : RendererXRLike;
  backend: RendererBackendLike;
  /**
   * three's Renderer.contextNode. Its version is in the cache key of every
   * render object, so `needsUpdate = true` rebuilds all their shaders
   * (definitions.ts glUpdateTextureFiltering).
   */
  readonly contextNode?: { needsUpdate: boolean };
  onDeviceLost: (info: RendererDeviceLostInfo) => void;
  autoClear: boolean;
  /** whether the canvas, and three's own target for it, has a depth buffer */
  depth: boolean;
  sortObjects: boolean;
  outputColorSpace: string;
  toneMapping: number;
  toneMappingExposure: number;
  init(): Promise<unknown>;
  /** three's Renderer.hasFeature, after init: "timestamp-query" for timers */
  hasFeature(name: string): boolean;
  render(scene: unknown, camera: unknown): void;
  compileAsync(
    scene: unknown,
    camera: unknown,
    targetScene?: unknown,
  ): Promise<unknown>;
  clear(color?: boolean, depth?: boolean, stencil?: boolean): void;
  setClearColor(color: ColorRepresentation, alpha?: number): void;
  getClearAlpha(): number;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  setPixelRatio(value: number): void;
  getPixelRatio(): number;
  setViewport(
    x: number,
    y: number,
    width: number,
    height: number,
    minDepth?: number,
    maxDepth?: number,
  ): void;
  setScissor(x: number, y: number, width: number, height: number): void;
  setScissorTest(enable: boolean): void;
  getViewport(target: RendererViewportLike): RendererViewportLike;
  getCurrentViewport?(target: RendererViewportLike): RendererViewportLike;
  getDrawingBufferSize(target: RendererSizeLike): RendererSizeLike;
  getRenderTarget(): unknown;
  setRenderTarget(target: unknown): void;
  /** what three draws its output into in place of the canvas (warmup.ts) */
  setOutputRenderTarget(target: unknown): void;
  copyFramebufferToTexture(texture: unknown, position?: unknown): void;
  copyTextureToTexture(
    srcTexture: unknown,
    dstTexture: unknown,
    srcRegion?: unknown,
    dstPosition?: unknown,
  ): void;
  getMaxAnisotropy(): number;
  capabilities?: { getMaxAnisotropy?: () => number };
  /** unknown in three: narrow it to RendererContextLike at the call */
  getContext(): unknown;
  initTexture(texture: unknown): void;
  setAnimationLoop(callback: ((time: number) => void) | null): Promise<void>;
  dispose(): Promise<void>;
}

export interface ContextLossDriver {
  init: (renderer: RendererLike | null) => void;
  isLost: () => boolean;
}

/**
 * The WebXR rig rSetupGL places at the view origin each frame (a
 * THREE.Group in the browser driver, kept out of the scene).
 */
interface XRRigLike {
  position: { set(x: number, y: number, z: number): unknown };
  quaternion: { setFromRotationMatrix(m: unknown): unknown };
  updateMatrixWorld(force?: boolean): void;
}

// Methods, not function-typed properties: their parameters are checked
// bivariantly, so webxr.ts can register functions that take three's types
// (Vector3, Camera, ...), which this target-neutral port can't name.
export interface XRDriver {
  isXRActive(): boolean;
  getXRRig(): XRRigLike | null;
  xrGetControllerWorldPose(outPos: unknown, outQuat: unknown): boolean;
  xrGetHeadOrigin(out: Float32Array | number[]): boolean;
  xrGetAimAngles(outAngles: Float32Array | number[]): boolean;
  xrPolyBlend(blend: Float32Array | number[]): void;
  xrRenderHUD(camera: unknown): void;
  xrResetHeadOrigin(): void;
  xrSetCamera(camera: unknown): void;
  xrSetupFrusta(views: unknown): number;
}

// vid.h constants
export const VID_CBITS = 6;
export const VID_GRADES = 1 << VID_CBITS;

// VRect
/** @see WinQuake/vid.h vrect_t */
export class VRect {
  x = 0;
  y = 0;
  width = 0;
  height = 0;
  pnext: VRect | null = null;
}

// VidDef -- global video state
/** @see WinQuake/vid.h viddef_t */
class VidDef {
  buffer: Uint8Array | null = null; // invisible buffer
  colormap: Uint8Array | null = null; // 256 * VID_GRADES size
  colormap16: Uint16Array | null = null; // 256 * VID_GRADES size
  fullbright = 0; // index of first fullbright color
  rowbytes = 0; // may be > width if displayed in a window
  width = 0;
  height = 0;
  aspect = 0; // width / height -- < 0 is taller than wide
  numpages = 0;
  recalcRefdef: number | boolean = 0; // if true, recalc vid-based stuff
  conbuffer: Uint8Array | null = null;
  conrowbytes = 0;
  conwidth = 0;
  conheight = 0;
  maxwarpwidth = 0;
  maxwarpheight = 0;
  direct: Uint8Array | null = null; // direct drawing to framebuffer, if not NULL
}

// Globals
export const vid = new VidDef();

// palette lookup tables
/** @see WinQuake/vid.h d_8to16table */
const d8to16table = new Uint16Array(256);
/** @see WinQuake/vid.h d_8to24table */
export const d8to24table = new Uint32Array(256);

// vid_viewlimit and vid_vsync cvar descriptors (registered by core/game init)

/**
 * Web-only: the most pixels the 3D view is drawn with, as the lines of a 16:9
 * picture (1440 is 2560x1440), whatever the canvas's shape; 0 is no limit.
 */
export const vid_viewlimit: CvarDesc = {
  name: "vid_viewlimit",
  string: "1440",
  value: 1440,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Multisample antialiasing of the 3D view (QuakeSpasm's and Ironwail's
 * vid_fsaa, 0 by default). Web-only deviation: those two read it when the
 * window is made; here the view's targets (render/post_process.ts) take it
 * when they are next made, so a change shows at once. 0 and 1 are off; 2 and
 * 4 are the sample counts, and WebGPU, which has only 1 and 4, takes 4 for
 * both. Not in VR, where the headset's own framebuffer is drawn into.
 */
export const vid_fsaa: CvarDesc = {
  name: "vid_fsaa",
  string: "0",
  value: 0,
  archive: true,
};

// Deviation: QuakeSpasm and Ironwail default to 0; 1 here keeps frames on
// requestAnimationFrame, as the browser always drew them (vsync.ts).
export const vid_vsync: CvarDesc = {
  name: "vid_vsync",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * QuakeSpasm's anisotropic filtering. The model loader registers it (modInit,
 * with or without a renderer); the renderer clamps it to the device's maximum
 * and applies it (model_upload.ts glCheckAnisotropy). Defaults to 8, as in
 * Ironwail; QuakeSpasm has 1 (off). Three.js applies it only under
 * gl_texturemode GL_LINEAR_MIPMAP_LINEAR, so the default mode,
 * GL_LINEAR_MIPMAP_NEAREST, draws the same at any value.
 * @see Ironwail Quake/gl_texmgr.c gl_texture_anisotropy
 */
export const gl_texture_anisotropy: CvarDesc = {
  name: "gl_texture_anisotropy",
  string: "8",
  value: 8,
  archive: true,
  flags: URL_SAFE,
};

interface VidState {
  /** the live renderer (video.ts creates it), or null before vidInit */
  renderer: RendererLike | null;
  /**
   * the 3D view's pixels per canvas pixel before vid_viewlimit: ?scale= times
   * vidDynScale, divided by vidScaleDiv (video.ts vidApplyRenderScale)
   */
  vidRenderScale: number;
  /** the vid_dynres step (video.ts vidSetDynamicScale) */
  vidDynScale: number;
  /** r_scale's divisor (video.ts vidSetScaleDivisor) */
  vidScaleDiv: number;
  /** vidIsTouchPrimary's answer (video.ts vidGetPixelRatio sets it) */
  touchPrimary: boolean;
  /** r_bench is running: dynamic resolution and particle limit stay put */
  holdAdaptive: boolean;
  /** the canvas is still to be cleared this frame (vidRenderToScreen) */
  screenClear: boolean;
}

/** The video driver's live state; video.ts writes it, the rest read it. */
export const vidState: VidState = {
  renderer: null,
  vidRenderScale: 1,
  vidDynScale: 1,
  vidScaleDiv: 1,
  touchPrimary: false,
  holdAdaptive: false,
  screenClear: false,
};

/**
 * A render into the canvas, cleared by its load op when it is the frame's
 * first: three's clear() is a pass of its own on WebGPU. The caller has
 * autoClear off, as video.ts sets it.
 */
export function vidRenderToScreen(scene: unknown, camera: unknown): void {
  const r = vidState.renderer!; // the callers check it
  if (vidState.screenClear === false) {
    r.render(scene, camera);
    return;
  }
  vidState.screenClear = false;
  r.autoClear = true;
  r.render(scene, camera);
  r.autoClear = false;
}

/** Clears the canvas now, if no render has: in a pass of its own. */
export function vidClearScreen(): void {
  if (vidState.screenClear === false || vidState.renderer === null) return;
  vidState.screenClear = false;
  vidState.renderer.clear(true, false, false);
}

/**
 * The 3D view's pixels per canvas pixel on a canvas of that many pixels.
 * vid_viewlimit caps what ?scale= and r_scale leave, so an r_scale already
 * below the limit looks the same with it; the vid_dynres step shrinks either.
 */
export function vidViewScale(canvasPixels: number): number {
  return Math.min(vidState.vidRenderScale, vidLimitScale(canvasPixels));
}

/**
 * Whether that view is stretched back with hard pixel edges, as Ironwail's
 * r_scale is. Where vid_viewlimit sets the size it is stretched smoothly: the
 * ratio is rarely a whole number, which makes hard edges uneven.
 */
export function vidViewHardPixels(canvasPixels: number): boolean {
  const scale = vidState.vidRenderScale;
  return scale < 1 &&
    (vidState.vidScaleDiv > 1 || scale <= vidLimitScale(canvasPixels));
}

function vidLimitScale(canvasPixels: number): number {
  const lines = vid_viewlimit.value;
  if (!(lines > 0)) return vidState.vidDynScale;
  const limit = Math.sqrt(lines * lines * 16 / 9 / canvasPixels);
  return Math.min(1, limit) * vidState.vidDynScale;
}

/**
 * Called at startup and after any gamma correction.
 * Takes 256 entries of RGB byte triplets (768 bytes total).
 * @see WinQuake/vid.h VID_SetPalette
 */
export function vidSetPalette(
  palette: ArrayLike<number> | null | undefined,
): void {
  if (palette == null) return;

  for (let i = 0; i < 256; i++) {
    const r = palette[i * 3 + 0];
    const g = palette[i * 3 + 1];
    const b = palette[i * 3 + 2];

    // d8to24table: RGBA packed as 32-bit unsigned (ABGR on little-endian)
    d8to24table[i] = (255 << 24) | (b << 16) | (g << 8) | r;

    // d8to16table: RGB565 format
    d8to16table[i] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
  }

  // index 255 is transparent (alpha 0, palette color preserved)
  d8to24table[255] &= 0xffffff;
}

/** @see WinQuake/vid.h VID_ShiftPalette */
export function vidShiftPalette(
  palette: ArrayLike<number> | null | undefined,
): void {
  vidSetPalette(palette);
}

/**
 * Ironwail vid.maxscale (gl_vidsdl.c VID_Init: q_max( 4, vid.height / 240 ))
 * for a screen physicalHeight device pixels tall.
 */
export function vidMaxScale(physicalHeight: number): number {
  return Math.max(4, Math.floor(physicalHeight / 240));
}

// The video driver (browser/video.ts)
export const vidDriverDefaults: Readonly<VidDriver> = Object.freeze({
  getPixelRatio: () => 1,
  checkSize: () => {},
  setDynamicScale: (_scale: number) => {},
  setScaleDivisor: (_divisor: number) => {},
});

const _vidDriver: VidDriver = { ...vidDriverDefaults };

/** Installs the whole video driver (browser/video.ts). */
export function vidDriverInstall(driver: VidDriver): void {
  Object.assign(_vidDriver, driver);
}

export function vidGetPixelRatio(): number {
  return _vidDriver.getPixelRatio();
}

export function vidCheckSize(): void {
  _vidDriver.checkSize();
}

export function vidSetDynamicScale(scale: number): void {
  _vidDriver.setDynamicScale(scale);
}

export function vidSetScaleDivisor(divisor: number): void {
  _vidDriver.setScaleDivisor(divisor);
}

export function vidPhysicalHeight(): number {
  return Math.floor(vid.height * vidGetPixelRatio());
}

/**
 * The 2D layer as WebXR shows it: the render target the 2D pass draws into
 * while a session is presenting (draw2d_pass.ts). Its texture holds the layer's
 * sRGB bytes, premultiplied by alpha, and is `width` by `height` pixels.
 */
export interface XRHudSource {
  /** A three.js Texture */
  texture: unknown;
  width: number;
  height: number;
}

// Set by the page's wiring, so webxr.ts does not import src/render/.
let _getXRHud: () => XRHudSource | null = () => null;

export function vidSetXRHudGetter(fn: () => XRHudSource | null): void {
  _getXRHud = fn;
}

/** The 2D layer for the headset quad, or null before the pass has drawn it */
export function vidGetXRHud(): XRHudSource | null {
  return _getXRHud();
}

// The renderer the player asked for (web-only, Options > Video). A setting of
// this browser and no cvar: the renderer is made before any config runs, and
// no server or link may set it. ?renderer= overrides it (video.ts vidInit).
export const VID_RENDERERS = ["auto", "webgpu", "webgl"] as const;
export type VidRenderer = typeof VID_RENDERERS[number];
const VID_RENDERER_KEY = "icaro_renderer";

export function vidRendererSetting(): VidRenderer {
  const value = storageGetSetting(VID_RENDERER_KEY);
  return value === "webgpu" || value === "webgl" ? value : "auto";
}

/** false if the browser didn't keep it */
export function vidSetRendererSetting(value: VidRenderer): boolean {
  if (value === "auto") storageRemoveSetting(VID_RENDERER_KEY);
  else storageSetSetting(VID_RENDERER_KEY, value);
  return vidRendererSetting() === value;
}

// WebGL/WebGPU context-loss driver (context_loss.ts), and restore
// hooks, which the wiring registers (src/wire/client.ts, the page's compose.ts).
export const vidContextLossDefaults: Readonly<ContextLossDriver> = Object
  .freeze({
    init: (_r: RendererLike | null) => {},
    isLost: () => false,
  });

const _contextLossDriver: ContextLossDriver = { ...vidContextLossDefaults };
const _contextRestoredHooks: (() => void)[] = [];

/** Installs the context-loss driver (browser/context_loss.ts). */
export function vidContextLossInstall(driver: ContextLossDriver): void {
  Object.assign(_contextLossDriver, driver);
}

export function vidRegisterContextRestoredHook(fn: () => void): void {
  if (!_contextRestoredHooks.includes(fn)) {
    _contextRestoredHooks.push(fn);
  }
}

export function vidNotifyContextRestored(): void {
  for (let i = 0; i < _contextRestoredHooks.length; i++) {
    _contextRestoredHooks[i]();
  }
}

export function glContextLossInit(r: RendererLike | null): void {
  _contextLossDriver.init(r);
}

export function glContextLost(): boolean {
  return _contextLossDriver.isLost();
}

// WebXR state and the driver's hooks (webxr.ts)
export const XR_SCALE = 30;

export const vidXRDefaults: Readonly<XRDriver> = Object.freeze({
  isXRActive: () => false,
  getXRRig: () => null,
  xrGetControllerWorldPose: (_outPos: unknown, _outQuat: unknown) => false,
  xrGetHeadOrigin: (_out: Float32Array | number[]) => false,
  xrGetAimAngles: (_outAngles: Float32Array | number[]) => false,
  xrPolyBlend: (_blend: Float32Array | number[]) => {},
  xrRenderHUD: (_camera: unknown) => {},
  xrResetHeadOrigin: () => {},
  xrSetCamera: (_camera: unknown) => {},
  xrSetupFrusta: (_views: unknown) => 0,
});

const _xrDriver: XRDriver = { ...vidXRDefaults };

/** Installs the whole XR driver (browser/webxr.ts). */
export function vidXRInstall(driver: XRDriver): void {
  Object.assign(_xrDriver, driver);
}

export function isXRActive(): boolean {
  return _xrDriver.isXRActive();
}

export function getXRRig(): XRRigLike | null {
  return _xrDriver.getXRRig();
}

export function xrGetControllerWorldPose(
  outPos: unknown,
  outQuat: unknown,
): boolean {
  return _xrDriver.xrGetControllerWorldPose(outPos, outQuat);
}

export function xrGetHeadOrigin(out: Float32Array | number[]): boolean {
  return _xrDriver.xrGetHeadOrigin(out);
}

export function xrGetAimAngles(outAngles: Float32Array | number[]): boolean {
  return _xrDriver.xrGetAimAngles(outAngles);
}

export function xrPolyBlend(blend: Float32Array | number[]): void {
  _xrDriver.xrPolyBlend(blend);
}

export function xrRenderHUD(camera: unknown): void {
  _xrDriver.xrRenderHUD(camera);
}

export function xrResetHeadOrigin(): void {
  _xrDriver.xrResetHeadOrigin();
}

export function xrSetCamera(camera: unknown): void {
  _xrDriver.xrSetCamera(camera);
}

export function xrSetupFrusta(views: unknown): number {
  return _xrDriver.xrSetupFrusta(views);
}
