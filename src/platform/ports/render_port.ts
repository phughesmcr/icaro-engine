// Origin: Icaro
// The Renderer port (docs/design/engine-interfaces.md, sections 2.1 to 2.4). Types
// only: the core layer defines the port and the client fills it; the three.js
// implementation (src/render/renderer.ts) reads only these types. The
// types are structural, so the client's own objects satisfy them without core
// importing game code.

import type { DLight, Entity } from "../../sim/engine_defs.ts";
import type {
  AliasHdr,
  Model,
  MSurface,
  Texture,
} from "../../sim/model/types.ts";

/** How the renderer makes the render target of a page */
export interface D2DTarget {
  /** `VF_RT_*` format: 1 RGBA8, 2 RGBA16F, 3 RGBA32F */
  readonly format: number;
  /** Sampled with Nearest (a negative format) and not Linear */
  readonly nearest: boolean;
}

/**
 * A page of pixels the renderer makes a GPU texture of. The renderer keeps its
 * copy in step through version.
 */
export interface D2DTexture {
  /** Index in the pages' list; never reused */
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, 8 bits a channel, straight alpha, top row first */
  readonly pixels: Uint8Array;
  /** Raised when pixels change */
  version: number;
  /** An atlas page, with a white texel at its top left */
  readonly atlas: boolean;
  /** The picture on a page of its own was released: the renderer drops it */
  released: boolean;
  /**
   * Not texels but a render target the renderer draws a scene into (a CSQC
   * program's `VF_RT_DESTCOLOUR0`); `pixels` is empty
   */
  readonly target: D2DTarget | null;
}

/** A picture: a rectangle of a page */
export interface D2DImage {
  readonly tex: D2DTexture;
  /** Texels from the page's top left */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * gl_draw.c qpic_t as the port keeps it: the pic's size and its texels in the
 * 2D command list's pages (draw2d.ts).
 * @see WinQuake/wad.h qpic_t
 */
export interface GLPic {
  width: number;
  height: number;
  image?: D2DImage;
}

/** Structural view of `RefDef` (refresh.ts); `rRefdef` satisfies it. */
export interface RefDef {
  readonly vrect: { x: number; y: number; width: number; height: number };
  vrectScale: number;
  readonly vieworg: Float32Array; // [3]
  readonly viewangles: Float32Array; // [3]
  fovX: number;
  fovY: number;
}

/** Structural view of the client's `LightStyle` (client.ts). */
export interface LightStyle {
  length: number;
  map: string;
}

/** Resolved fog for this frame (Ironwail gl_fog.c Fog_GetColor/GetDensity). */
export interface RenderFog {
  density: number; // 0 = off; the node stays, only the value changes (#346)
  readonly color: Float32Array; // [4] r, g, b, 1: fogGetColor's own array
  skyfog: number; // r_skyfog, or the worldspawn "skyfog" key
}

/**
 * One rendered frame. The client owns the object, allocates it once and
 * keeps it for the session (Golden Rule #4). Fields marked "accessor" are
 * getters over the client's canonical state, so they can never go stale;
 * the rest are written by vRenderView. Arrays are the client's own
 * preallocated arrays, passed by reference: the frame is a view, not a copy.
 */
export interface RenderFrame {
  // Clock (accessors). Each read of a double allocates: read once a frame.
  readonly time: number; // cl.time
  readonly oldtime: number; // cl.oldtime
  readonly realtime: number; // host.ts realtime (water warp)
  readonly frametime: number; // hostFrametime (sound mixing, dlight decay)

  // View.
  readonly refdef: RefDef; // rRefdef itself (plain field)
  readonly viewentity: number; // accessor: cl.viewentity
  readonly maxclients: number; // accessor: cl.maxclients (cheat locks, skins)
  readonly forceunderwater: boolean; // accessor: cl.forceunderwater (warp)
  readonly viewent: Entity; // accessor: cl.viewent (replaced by clClearState)
  // Accessor: cls.state === ca_connected && cls.signon === SIGNONS. Read by
  // rSoftEmuLookupTable in endFrame, which also runs when vRenderView doesn't.
  readonly signon: boolean;
  readonly sv_gravity: number; // accessor: sv_gravity.value (particle fall)
  // Written by vRenderView before renderView():
  drawviewmodel: boolean; // !chase_active && !IT_INVISIBILITY && health > 0
  /**
   * Whether the view draws the world, its sky, water and particles, as
   * r_refdef.drawworld: false for a CSQC view with VF_DRAWWORLD 0 (entities
   * only). The blend goes with it.
   * @see Quakespasm-Spiked Quake/render.h refdef_t.drawworld
   */
  drawworld: boolean;
  /**
   * How many views this frame has drawn before the one being drawn: a CSQC
   * program that calls `renderscene` more than once. A view after the first
   * keeps the colour of those before it and clears depth only; the earlier
   * view is finished (water warp, gamma) first.
   */
  viewsdrawn: number;
  /**
   * The render target the view draws into (a CSQC program's
   * `VF_RT_DESTCOLOUR0`), or null for the screen. A target's view is not one of
   * `viewsdrawn`: it leaves the screen, its 2D and the views on it alone.
   * @see FTEQW engine/client/pr_csqc.c VF_RT_DESTCOLOUR0
   */
  viewtarget: D2DTexture | null;
  /**
   * VF_SKYROOM_CAMERA: the skyroom's camera, in the world, when
   * `skycameraon`. The view's angles carry over, as FTEQW's.
   * @see FTEQW engine/client/pr_csqc.c VF_SKYROOM_CAMERA
   */
  readonly skycamera: Float32Array; // [3]
  /** the camera's turn: an axis, then degrees (0 for none) */
  readonly skyspin: Float32Array; // [4]
  skycameraon: boolean;
  /**
   * VF_VRBASEORIENTATION: where the headset's room is in the world, in WebXR
   * (angles then origin). Kept until the program unloads.
   * @see FTEQW engine/client/pr_csqc.c VF_VRBASEORIENTATION
   */
  readonly vrbaseangles: Float32Array; // [3]
  readonly vrbaseorigin: Float32Array; // [3]
  vrbaseknown: boolean;
  /** @see WinQuake/view.c v_blend */
  readonly vBlend: Float32Array; // [4] RGBA from vCalcBlend
  v_gamma: number; // gamma cvar (view.ts)
  v_contrast: number; // contrast cvar (view.ts)

  // Scene: references to client arrays (plain fields, fixed at import).
  readonly visedicts: (Entity | null)[]; // capacity MAX_VISEDICTS
  numvisedicts: number; // get/set accessor over clState.clNumvisedicts
  readonly dlights: readonly DLight[]; // MAX_DLIGHTS
  readonly lightstyles: readonly LightStyle[]; // MAX_CL_LIGHTSTYLES
  readonly fog: RenderFog;
}

/** What a map hands the renderer at signon (rNewMap, rWarmupStart). */
export interface RenderWorld {
  readonly worldmodel: Model | null; // accessor: cl.worldmodel
  readonly modelPrecache: readonly (Model | null)[]; // accessor
  readonly entities: readonly Entity[]; // clEntities (grows in place)
  readonly staticEntities: readonly Entity[]; // clStaticEntities
  readonly tempEntities: readonly Entity[]; // clTempEntities
}

/** Structural view of a local server edict, for r_showbboxes. */
export interface DebugEdict {
  readonly free: boolean;
  readonly numLeafs: number;
  readonly leafnums: Int32Array;
  readonly v: {
    readonly origin: Float32Array;
    readonly mins: Float32Array;
    readonly maxs: Float32Array;
    readonly view_ofs: Float32Array;
    readonly health: number;
    readonly modelindex: number;
  };
}

/**
 * The local server as the debug views see it (replaces getSv, getSvPlayer
 * and svFatPVS on r_scene). Null on a client with no local server.
 */
export interface DebugServerView {
  active(): boolean; // sv.active
  numEdicts(): number; // sv.numEdicts
  edict(n: number): DebugEdict; // sv.edicts[n]
  player(): DebugEdict | null; // svPlayer
  model(index: number): Model | null; // sv.models[index]
  /** sv_main.ts svFatPVS(org): bytes valid until the next call. */
  fatPVS(org: Float32Array): Uint8Array;
}

/**
 * What the renderer adds to a GPU texture, in its own types (the port can't
 * name three.js's). src/render/definitions.ts augments this with
 * `extends THREE.Texture` and the fields the renderer hangs on the texture
 * (`_cutout`); core never reads them. Unaugmented, GpuTexture is
 * only the brand below.
 */
export interface GpuTextureSlots {
  /** never set: it keeps the interface non-empty for the linter */
  readonly _port?: never;
}

/**
 * What the renderer adds to an Entity (the per-entity meshes, geometry and
 * materials it caches on it), in its own types. src/render/definitions.ts
 * augments this; core never reads those fields. Entity extends it, so a
 * plain Entity carries them (all optional).
 */
export interface EntitySlots {
  /** never set: it keeps the interface non-empty for the linter */
  readonly _port?: never;
}

/** Unique nominal brand symbol for `GpuTexture`. */
declare const gpuTexture: unique symbol;

/**
 * Brand for GPU objects core stores: the uploader mints it, so a renderer
 * texture only becomes a handle at the upload sites. Core looks inside only
 * in `modClearAll` (`load.ts`), which disposes a model's textures and drops
 * a brush texture's fullbright layer. With `src/render/definitions.ts` in the
 * program, the handle is a three.js texture (`GpuTextureSlots`) the renderer
 * reads without a cast.
 */
export type GpuTexture = {
  readonly [gpuTexture]: true;
  dispose(): void;
  _fullbright?: GpuTexture | null;
} & GpuTextureSlots;

/**
 * Model GPU upload (replaces `Mod_SetRendererHooks`'s 14 hooks). Model loading
 * is core; with no uploader, models load CPU-only.
 */
export interface ModelUploader {
  /** Registers renderer-side texture and subdivision cvars. */
  initCvars(): void;
  /** Uploads an 8-bit palette-indexed texture to the GPU and returns its handle. */
  loadTexture(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
    mipmap: boolean,
    alpha: boolean,
    splitFullbright: boolean,
    keepBase: boolean,
    fence: boolean,
  ): GpuTexture | null;
  /** Uploads a 32-bit sprite frame's RGBA pixels (`spr32`). */
  loadSpriteRGBA(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
  ): GpuTexture | null;
  /** Removes a disposed texture from the renderer's global texture registry. */
  unregisterTexture(texture: GpuTexture): void;
  /** Creates and attaches the fallback checkerboard GPU texture on `tx`. */
  createFallbackTexture(tx: Texture): void;
  /** Asynchronously replaces a world texture (and optional glow/luma layer) from external images. */
  loadExternalTexture(
    texture: GpuTexture,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  /** Asynchronously replaces an alias model skin texture from an external image. */
  loadExternalSkin(texture: GpuTexture, name: string): void;
  /** Subdivides a turbulent surface into warped GL display polygons. */
  subdivideSurface(s: MSurface): void;
  /** Gives a sky surface its one polygon (the sky is shaded per pixel). */
  polyForUnlitSurface(s: MSurface): void;
  /** Builds packed vertex pose streams and triangle-strip/fan command lists for an alias model. */
  makeAliasModelDisplayLists(mod: Model, hdr: AliasHdr): void;
  /**
   * Gives a skeletal model's header (an IQM's, built by `iqm.ts`) its
   * skin and its culling sphere.
   */
  loadSkelModel(mod: Model, hdr: AliasHdr): void;
  /** Parses an `.md5mesh` (and optional `.md5anim`) replacement into an `AliasHdr`. */
  loadMD5MeshModel(
    mod: Model,
    meshText: string,
    animText: string | null,
  ): AliasHdr | null;
  /** Splits and uploads the dual-layer scrolling sky texture from `tx`. */
  initSky(tx: Texture): void;
  /** Re-clamps and applies `gl_texture_anisotropy` against the driver maximum. */
  checkAnisotropy(maxAnisotropy: number): void;
  /** Returns the current value of `r_novis`. */
  novis(): number;
  /** Returns `vid.fullbright`, the first fullbright palette index. */
  fullbright(): number;
  /** Returns the current string value of `r_nolerp_list`. */
  nolerpList(): string;
  /** Returns the current string value of `r_noshadow_list`. */
  noshadowList(): string;
}

/** Map-lifetime and on-demand calls. */
export interface RenderSession {
  /** clParseServerInfo, after the models are precached (rNewMap). */
  newMap(world: RenderWorld): void;
  /** Leaving a map or hostClearMemory (dFlushCaches). */
  clearMemory(): void;
  /**
   * Compile the first frame's pipelines (rWarmupStart). `frame` holds the
   * state the first real frame will have, fog included (#346).
   */
  warmup(frame: RenderFrame): void;
  whenWarm(callback: () => void): void; // rWarmupWhenReady
  cancelWarmup(): void; // rWarmupCancel
  /** svc_updatecolors and friends (rTranslatePlayerSkin). */
  translatePlayerSkin(playernum: number, colors: number): void;
  loadSkyBox(name: string): void; // skyLoadSkyBox ("sky" command, worldspawn)
  /** The local server for r_showbboxes, or null. */
  setDebugServer(view: DebugServerView | null): void;
}

/** Effects the client spawns while parsing and relinking (r_part.c). */
export interface ParticleSink {
  runParticleEffect(
    org: Float32Array,
    dir: Float32Array,
    color: number,
    count: number,
  ): void;
  rocketTrail(start: Float32Array, end: Float32Array, type: number): void;
  entityParticles(ent: Entity): void;
  particleExplosion(org: Float32Array): void;
  particleExplosion2(
    org: Float32Array,
    colorStart: number,
    colorLength: number,
  ): void;
  blobExplosion(org: Float32Array): void;
  lavaSplash(org: Float32Array): void;
  teleportSplash(org: Float32Array): void;
  /** DarkPlaces rain or snow in a box (particle_script.ts) */
  particleWeather(
    mins: Float32Array,
    maxs: Float32Array,
    dir: Float32Array,
    count: number,
    colour: number,
    effect: "rain" | "snow",
  ): void;
  clear(): void; // rClearParticles
}

/** What the renderer computed this frame that the client reads back. */
export interface RenderFeedback {
  readonly rOrigin: Float32Array; // [3] view origin used (XR: the head)
  readonly vpn: Float32Array; // [3]
  readonly vright: Float32Array; // [3]
  readonly vup: Float32Array; // [3]
  readonly rFrameCount: number; // 3D frames drawn (scr_showfps)
  /** r_gputime: 0 off, 1 timing, 2 on but this device can't time the GPU */
  readonly gpuStatus: number;
  /** Frames with a GPU time, and the sum of those times in ms (only grow). */
  readonly gpuSamples: number;
  readonly gpuTotalMs: number;
}

/**
 * Web-only (Icaro, no C counterpart): the 3D view's depth and entity labels,
 * row by row from the top left. Each array has width * height items.
 */
export interface ViewBuffers {
  width: number;
  height: number;
  /** Distance along the view axis, Quake units; 0 where nothing was drawn */
  depth: Float32Array;
  /** The entity's index in clEntities; 0 for the world and for nothing */
  labels: Uint16Array;
}

/** The port the host and client call. the core layer defines it; render/ implements it. */
export interface Renderer {
  /**
   * clHostRegister: binds the client's frame and world once (2.1, 2.2).
   */
  bind(frame: RenderFrame, world: RenderWorld): void;
  /** hostInit, client only (rInit, glModelUploadInit). */
  init(): Promise<void> | void;
  readonly models: ModelUploader;
  readonly session: RenderSession;
  readonly particles: ParticleSink;
  readonly feedback: RenderFeedback;
  /**
   * Once per frame, after vCalcRefdef. Returns 0 if this frame won't draw
   * (r_norefresh, or no world yet: rRenderView's early returns). Otherwise
   * sets rOrigin (rRefdef.vieworg, or last frame's XR head) and the view
   * leaf, and returns the leaf's contents (CONTENTS_*, always negative).
   */
  beginView(vieworg: Float32Array): number;
  /**
   * scrUpdateScreen: rCheckQuality and vidDynResFrame. `timedemo` is
   * cls.timedemo, which dynresHeld needs.
   */
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /** vRenderView: rPushDlights then rRenderView. */
  renderView(frame: RenderFrame): void;
  /** scrUpdateScreen tail: rWarpScreen then rGammaCorrect. */
  endFrame(frame: RenderFrame): void;
  /**
   * scrUpdateScreen tail: draws the frame's 2D command list (draw2d.ts) over
   * the finished view. Nothing when the list is empty.
   */
  draw2D(): void;
  /**
   * Web-only: draws the last view's scene once more, off screen, and reads its
   * depth and entity labels back. Call it after a draw. Null while the view
   * can't be drawn (a level's warm-up, no view yet, WebXR). Costs nothing
   * unless called.
   */
  readViewBuffers(width: number, height: number): Promise<ViewBuffers> | null;
  /** gl_texturemode changed the filter state (glUpdateTextureFiltering). */
  textureModeChanged(): void;
  shutdown(): void;
}

/** Filled by the client before sUpdate (wire/client_setup.ts updateAudio). */
export interface SoundListener {
  readonly origin: Float32Array; // [3]
  readonly forward: Float32Array; // [3]
  readonly right: Float32Array; // [3]
  readonly up: Float32Array; // [3]
  readonly viewentity: number; // cl.viewentity: its sounds aren't spatialized
  readonly worldmodel: Model | null; // listener's leaf; null unless connected
  readonly frametime: number; // hostFrametime (ambient fade)
  readonly forceunderwater: boolean; // cl.forceunderwater (//v_water)
}
