/// <reference lib="dom" />
// Origin: Icaro; WinQuake/vid.h; Ironwail Quake/gl_vidsdl.c
// Target-neutral video, WebXR, and WebGL context-loss state and driver port
// (docs/archive/architecture-plan-2026-11.md step 11, P4).
// Browser implementations (vid.ts, vid_vsync.ts, webxr.ts, gl_contextloss.ts)
// register into this module so core and game modules never import browser-only
// files directly.

import type { ArrayCamera, Group } from "three";
import { type TrustFlags, URL_SAFE } from "./trust.ts";

/** Plain cvar descriptor accepted by `Cvar_RegisterVariable` when platform modules cannot import `cvar_t`. */
export interface CvarDesc {
  /** Variable name as entered at the console. */
  name: string;
  /** Initial string value. */
  string: string;
  /** Initial parsed numeric value. */
  value: number;
  /** When true, saved to `config.cfg` and persistent settings. */
  archive?: boolean;
  /** When true, broadcasts changes to connected players. */
  server?: boolean;
  /** Web-only trust flags (`trust.ts`: `SERVER_OK`, `URL_SAFE`). */
  flags?: TrustFlags;
}

export interface VidDriver {
  getPixelRatio: () => number;
  checkPixelRatio: () => void;
  setDynamicScale: (scale: number) => void;
  setScaleDivisor: (divisor: number) => void;
}

export interface RendererViewportLike {
  x: number;
  y: number;
  z: number;
  w: number;
  width?: number;
  height?: number;
  multiplyScalar?: (s: number) => unknown;
}

export interface RendererSizeLike {
  x: number;
  y: number;
}

// Methods, not function-typed properties, below and in RendererLike: their
// parameters are checked bivariantly, so three's WebGPURenderer (whose
// methods take Object3D, Camera, Texture, Vector4...) assigns to the port
// without the port naming three's types. Members mirror three r187's
// declarations (Renderer.d.ts, XRManager.d.ts). The three types are
// `import type`s, erased at build time, so nothing of three loads here.
export interface RendererXRLike {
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
  /**
   * three's switch for GPU timer queries on the next passes (gl_gputime.ts
   * flips it for one frame at a time)
   */
  trackTimestamp?: boolean;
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
  onDeviceLost: (info: RendererDeviceLostInfo) => void;
  autoClear: boolean;
  sortObjects: boolean;
  outputColorSpace: string;
  toneMapping: number;
  toneMappingExposure: number;
  init(): Promise<unknown>;
  /** three's Renderer.hasFeature, after init: "timestamp-query" for timers */
  hasFeature(name: string): boolean;
  /** the summed GPU ms of the passes timed so far (gl_gputime.ts) */
  resolveTimestampsAsync(type?: string): Promise<unknown>;
  render(scene: unknown, camera: unknown): void;
  compileAsync(
    scene: unknown,
    camera: unknown,
    targetScene?: unknown,
  ): Promise<unknown>;
  clear(color?: boolean, depth?: boolean, stencil?: boolean): void;
  setClearColor(color: number, alpha?: number): void;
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
  getViewport(target: RendererViewportLike): RendererViewportLike;
  getCurrentViewport?(target: RendererViewportLike): RendererViewportLike;
  getDrawingBufferSize(target: RendererSizeLike): RendererSizeLike;
  getRenderTarget(): unknown;
  setRenderTarget(target: unknown): void;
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
 * The WebXR rig R_SetupGL places at the view origin each frame (a
 * THREE.Group in the browser driver, kept out of the scene).
 */
export interface XRRigLike {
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
  XR_GetControllerWorldPose(outPos: unknown, outQuat: unknown): boolean;
  XR_GetHeadOrigin(out: Float32Array | number[]): boolean;
  XR_GetAimAngles(outAngles: Float32Array | number[]): boolean;
  XR_PolyBlend(blend: Float32Array | number[]): void;
  XR_RenderHUD(camera: unknown): void;
  XR_ResetHeadOrigin(): void;
  XR_SetCamera(camera: unknown): void;
  XR_SetupFrusta(views: unknown): number;
}

// vid.h constants
export const VID_CBITS = 6;
export const VID_GRADES = 1 << VID_CBITS;

// vrect_t
export class vrect_t {
  x = 0;
  y = 0;
  width = 0;
  height = 0;
  pnext: vrect_t | null = null;
}

// viddef_t -- global video state
export class viddef_t {
  buffer: Uint8Array | null = null; // invisible buffer
  colormap: Uint8Array | null = null; // 256 * VID_GRADES size
  colormap16: Uint16Array | null = null; // 256 * VID_GRADES size
  fullbright = 0; // index of first fullbright color
  rowbytes = 0; // may be > width if displayed in a window
  width = 0;
  height = 0;
  aspect = 0; // width / height -- < 0 is taller than wide
  numpages = 0;
  recalc_refdef: number | boolean = 0; // if true, recalc vid-based stuff
  conbuffer: Uint8Array | null = null;
  conrowbytes = 0;
  conwidth = 0;
  conheight = 0;
  maxwarpwidth = 0;
  maxwarpheight = 0;
  direct: Uint8Array | null = null; // direct drawing to framebuffer, if not NULL
}

// Globals
export const vid = new viddef_t();

// palette lookup tables
export const d_8to16table = new Uint16Array(256);
export const d_8to24table = new Uint32Array(256);

// vid_dprcap and vid_vsync cvar descriptors (registered by core/game init)
export const vid_dprcap: CvarDesc = {
  name: "vid_dprcap",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

export const vid_vsync: CvarDesc = {
  name: "vid_vsync",
  string: "1",
  value: 1,
  archive: true,
};

export interface vid_state_t {
  /** the live renderer (vid.ts creates it), or null before VID_Init */
  renderer: RendererLike | null;
  /** the canvas's render scale (vid.ts VID_UpdateRenderScale) */
  vid_renderscale: number;
  /** VID_IsTouchPrimary's answer (vid.ts VID_GetPixelRatio sets it) */
  touch_primary: boolean;
}

/** The video driver's live state; vid.ts writes it, the rest read it. */
export const vid_state: vid_state_t = {
  renderer: null,
  vid_renderscale: 1,
  touch_primary: false,
};

/**
 * Called at startup and after any gamma correction.
 * Takes 256 entries of RGB byte triplets (768 bytes total).
 */
export function VID_SetPalette(
  palette: ArrayLike<number> | null | undefined,
): void {
  if (palette == null) return;

  for (let i = 0; i < 256; i++) {
    const r = palette[i * 3 + 0];
    const g = palette[i * 3 + 1];
    const b = palette[i * 3 + 2];

    // d_8to24table: RGBA packed as 32-bit unsigned (ABGR on little-endian)
    d_8to24table[i] = (255 << 24) | (b << 16) | (g << 8) | r;

    // d_8to16table: RGB565 format
    d_8to16table[i] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
  }

  // index 255 is transparent (alpha 0, palette color preserved)
  d_8to24table[255] &= 0xffffff;
}

export function VID_ShiftPalette(
  palette: ArrayLike<number> | null | undefined,
): void {
  VID_SetPalette(palette);
}

/**
 * Ironwail vid.maxscale (gl_vidsdl.c VID_Init: q_max( 4, vid.height / 240 ))
 * for a screen physicalHeight device pixels tall.
 */
export function VID_MaxScale(physicalHeight: number): number {
  return Math.max(4, Math.floor(physicalHeight / 240));
}

// Video driver callbacks registered by platform/browser/vid.ts
const _vidDriver: VidDriver = {
  getPixelRatio: () => 1,
  checkPixelRatio: () => {},
  setDynamicScale: (_scale: number) => {},
  setScaleDivisor: (_divisor: number) => {},
};

export function VID_RegisterDriver(driver: Partial<VidDriver>): void {
  if (driver.getPixelRatio !== undefined) {
    _vidDriver.getPixelRatio = driver.getPixelRatio;
  }
  if (driver.checkPixelRatio !== undefined) {
    _vidDriver.checkPixelRatio = driver.checkPixelRatio;
  }
  if (driver.setDynamicScale !== undefined) {
    _vidDriver.setDynamicScale = driver.setDynamicScale;
  }
  if (driver.setScaleDivisor !== undefined) {
    _vidDriver.setScaleDivisor = driver.setScaleDivisor;
  }
}

export function VID_GetPixelRatio(): number {
  return _vidDriver.getPixelRatio();
}

export function VID_CheckPixelRatio(): void {
  _vidDriver.checkPixelRatio();
}

export function VID_SetDynamicScale(scale: number): void {
  _vidDriver.setDynamicScale(scale);
}

export function VID_SetScaleDivisor(divisor: number): void {
  _vidDriver.setScaleDivisor(divisor);
}

export function VID_PhysicalHeight(): number {
  return Math.floor(vid.height * VID_GetPixelRatio());
}

// Overlay canvas getter registered by gl_draw.ts so webxr.ts / in_web.ts do
// not import gl_draw.ts directly.
let _getOverlayCanvas: () => HTMLCanvasElement | null = () => null;

export function VID_SetOverlayCanvasGetter(
  fn: () => HTMLCanvasElement | null,
): void {
  _getOverlayCanvas = fn;
}

export function VID_GetOverlayCanvas(): HTMLCanvasElement | null {
  return _getOverlayCanvas();
}

// WebGL/WebGPU context-loss driver registered by gl_contextloss.ts, and restore
// hooks registered by renderer modules (gl_lightmap, gl_screenwarp, gl_gamma).
const _contextLossDriver: ContextLossDriver = {
  init: (_r: RendererLike | null) => {},
  isLost: () => false,
};
const _contextRestoredHooks: (() => void)[] = [];

export function VID_RegisterContextLoss(
  driver: Partial<ContextLossDriver>,
): void {
  if (driver.init !== undefined) _contextLossDriver.init = driver.init;
  if (driver.isLost !== undefined) _contextLossDriver.isLost = driver.isLost;
}

export function VID_RegisterContextRestoredHook(fn: () => void): void {
  if (!_contextRestoredHooks.includes(fn)) {
    _contextRestoredHooks.push(fn);
  }
}

export function VID_NotifyContextRestored(): void {
  for (let i = 0; i < _contextRestoredHooks.length; i++) {
    _contextRestoredHooks[i]();
  }
}

export function GL_ContextLoss_Init(r: RendererLike | null): void {
  _contextLossDriver.init(r);
}

export function GL_ContextLost(): boolean {
  return _contextLossDriver.isLost();
}

// WebXR state & driver hooks registered by webxr.ts
export const XR_SCALE = 30;

const _xrDriver: XRDriver = {
  isXRActive: () => false,
  getXRRig: () => null,
  XR_GetControllerWorldPose: (_outPos: unknown, _outQuat: unknown) => false,
  XR_GetHeadOrigin: (_out: Float32Array | number[]) => false,
  XR_GetAimAngles: (_outAngles: Float32Array | number[]) => false,
  XR_PolyBlend: (_blend: Float32Array | number[]) => {},
  XR_RenderHUD: (_camera: unknown) => {},
  XR_ResetHeadOrigin: () => {},
  XR_SetCamera: (_camera: unknown) => {},
  XR_SetupFrusta: (_views: unknown) => 0,
};

export function VID_RegisterXR(driver: Partial<XRDriver>): void {
  if (driver.isXRActive !== undefined) _xrDriver.isXRActive = driver.isXRActive;
  if (driver.getXRRig !== undefined) _xrDriver.getXRRig = driver.getXRRig;
  if (driver.XR_GetControllerWorldPose !== undefined) {
    _xrDriver.XR_GetControllerWorldPose = driver.XR_GetControllerWorldPose;
  }
  if (driver.XR_GetHeadOrigin !== undefined) {
    _xrDriver.XR_GetHeadOrigin = driver.XR_GetHeadOrigin;
  }
  if (driver.XR_GetAimAngles !== undefined) {
    _xrDriver.XR_GetAimAngles = driver.XR_GetAimAngles;
  }
  if (driver.XR_PolyBlend !== undefined) {
    _xrDriver.XR_PolyBlend = driver.XR_PolyBlend;
  }
  if (driver.XR_RenderHUD !== undefined) {
    _xrDriver.XR_RenderHUD = driver.XR_RenderHUD;
  }
  if (driver.XR_ResetHeadOrigin !== undefined) {
    _xrDriver.XR_ResetHeadOrigin = driver.XR_ResetHeadOrigin;
  }
  if (driver.XR_SetCamera !== undefined) {
    _xrDriver.XR_SetCamera = driver.XR_SetCamera;
  }
  if (driver.XR_SetupFrusta !== undefined) {
    _xrDriver.XR_SetupFrusta = driver.XR_SetupFrusta;
  }
}

export function isXRActive(): boolean {
  return _xrDriver.isXRActive();
}

export function getXRRig(): XRRigLike | null {
  return _xrDriver.getXRRig();
}

export function XR_GetControllerWorldPose(
  outPos: unknown,
  outQuat: unknown,
): boolean {
  return _xrDriver.XR_GetControllerWorldPose(outPos, outQuat);
}

export function XR_GetHeadOrigin(out: Float32Array | number[]): boolean {
  return _xrDriver.XR_GetHeadOrigin(out);
}

export function XR_GetAimAngles(outAngles: Float32Array | number[]): boolean {
  return _xrDriver.XR_GetAimAngles(outAngles);
}

export function XR_PolyBlend(blend: Float32Array | number[]): void {
  _xrDriver.XR_PolyBlend(blend);
}

export function XR_RenderHUD(camera: unknown): void {
  _xrDriver.XR_RenderHUD(camera);
}

export function XR_ResetHeadOrigin(): void {
  _xrDriver.XR_ResetHeadOrigin();
}

export function XR_SetCamera(camera: unknown): void {
  _xrDriver.XR_SetCamera(camera);
}

export function XR_SetupFrusta(views: unknown): number {
  return _xrDriver.XR_SetupFrusta(views);
}
