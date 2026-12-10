// Origin: Icaro
// The Renderer port (docs/design/engine-interfaces.md, sections 2.1 to 2.4). Types
// only: core/ defines the port and the client fills it; the three.js
// implementation (src/render/three_renderer.ts) reads only these types. The
// types are structural, so the client's own objects satisfy them without core
// importing game code.

import type { dlight_t, entity_t } from "../common/engine_defs.ts";
import type {
  aliashdr_t,
  model_t,
  msurface_t,
  texture_t,
} from "../model/mod_types.ts";

/** Structural view of `refdef_t` (render.ts); `r_refdef` satisfies it. */
export interface RefDef {
  readonly vrect: { x: number; y: number; width: number; height: number };
  vrectScale: number;
  readonly vieworg: Float32Array; // [3]
  readonly viewangles: Float32Array; // [3]
  fov_x: number;
  fov_y: number;
}

/** Structural view of the client's `lightstyle_t` (client.ts). */
export interface LightStyle {
  length: number;
  map: string;
}

/** Resolved fog for this frame (Ironwail gl_fog.c Fog_GetColor/GetDensity). */
export interface RenderFog {
  density: number; // 0 = off; the node stays, only the value changes (#346)
  readonly color: Float32Array; // [4] r, g, b, 1: Fog_GetColor's own array
  skyfog: number; // r_skyfog, or the worldspawn "skyfog" key
}

/**
 * One rendered frame. The client owns the object, allocates it once and
 * keeps it for the session (Golden Rule #4). Fields marked "accessor" are
 * getters over the client's canonical state, so they can never go stale;
 * the rest are written by V_RenderView. Arrays are the client's own
 * preallocated arrays, passed by reference: the frame is a view, not a copy.
 */
export interface RenderFrame {
  // Clock (accessors). Each read of a double allocates: read once a frame.
  readonly time: number; // cl.time
  readonly oldtime: number; // cl.oldtime
  readonly realtime: number; // host.ts realtime (water warp)
  readonly frametime: number; // host_frametime (sound mixing, dlight decay)

  // View.
  readonly refdef: RefDef; // r_refdef itself (plain field)
  readonly viewentity: number; // accessor: cl.viewentity
  readonly maxclients: number; // accessor: cl.maxclients (cheat locks, skins)
  readonly forceunderwater: boolean; // accessor: cl.forceunderwater (warp)
  readonly viewent: entity_t; // accessor: cl.viewent (replaced by CL_ClearState)
  // Accessor: cls.state === ca_connected && cls.signon === SIGNONS. Read by
  // R_SoftEmuLookupTable in endFrame, which also runs when V_RenderView doesn't.
  readonly signon: boolean;
  readonly sv_gravity: number; // accessor: sv_gravity.value (particle fall)
  // Written by V_RenderView before renderView():
  drawviewmodel: boolean; // !chase_active && !IT_INVISIBILITY && health > 0
  readonly v_blend: Float32Array; // [4] RGBA from V_CalcBlend
  v_gamma: number; // gamma cvar (view.ts)
  v_contrast: number; // contrast cvar (view.ts)

  // Scene: references to client arrays (plain fields, fixed at import).
  readonly visedicts: (entity_t | null)[]; // capacity MAX_VISEDICTS
  numvisedicts: number; // get/set accessor over cl_state.cl_numvisedicts
  readonly dlights: readonly dlight_t[]; // MAX_DLIGHTS
  readonly lightstyles: readonly LightStyle[]; // MAX_LIGHTSTYLES
  readonly fog: RenderFog;
}

/** What a map hands the renderer at signon (R_NewMap, R_WarmupStart). */
export interface RenderWorld {
  readonly worldmodel: model_t | null; // accessor: cl.worldmodel
  readonly model_precache: readonly (model_t | null)[]; // accessor
  readonly entities: readonly entity_t[]; // cl_entities (grows in place)
  readonly static_entities: readonly entity_t[]; // cl_static_entities
  readonly temp_entities: readonly entity_t[]; // cl_temp_entities
}

/** Structural view of a local server edict, for r_showbboxes. */
export interface DebugEdict {
  readonly free: boolean;
  readonly num_leafs: number;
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
 * and SV_FatPVS on r_scene). Null on a client with no local server.
 */
export interface DebugServerView {
  active(): boolean; // sv.active
  numEdicts(): number; // sv.num_edicts
  edict(n: number): DebugEdict; // sv.edicts[n]
  player(): DebugEdict | null; // sv_player
  model(index: number): model_t | null; // sv.models[index]
  /** sv_main.ts SV_FatPVS(org): bytes valid until the next call. */
  fatPVS(org: Float32Array): Uint8Array;
}

/**
 * What the renderer adds to a GPU texture, in its own types (the port can't
 * name three.js's). src/render/glquake.ts augments this with
 * `extends THREE.Texture` and the fields the renderer hangs on the texture
 * (`_cutout`, `_paliashdr`); core never reads them. Unaugmented, GpuTexture is
 * only the brand below.
 */
export interface GpuTextureSlots {
  /** never set: it keeps the interface non-empty for the linter */
  readonly _port?: never;
}

/**
 * What the renderer adds to an entity_t (the per-entity meshes, geometry and
 * materials it caches on it), in its own types. src/render/glquake.ts
 * augments this; core never reads those fields. entity_t extends it, so a
 * plain entity_t carries them (all optional).
 */
export interface EntitySlots {
  /** never set: it keeps the interface non-empty for the linter */
  readonly _port?: never;
}

/** Unique nominal brand symbol for `GpuTexture`. */
export declare const gpuTexture: unique symbol;

/**
 * Brand for GPU objects core stores: the uploader mints it, so a renderer
 * texture only becomes a handle at the upload sites. Core looks inside only
 * in `Mod_ClearAll` (`model.ts`), which disposes a model's textures and drops
 * a brush texture's fullbright layer. With `src/render/glquake.ts` in the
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
  createFallbackTexture(tx: texture_t): void;
  /** Asynchronously replaces a world texture (and optional glow/luma layer) from external images. */
  loadExternalTexture(
    texture: GpuTexture,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  /** Asynchronously replaces an alias model skin texture from an external image. */
  loadExternalSkin(texture: GpuTexture, name: string): void;
  /** Subdivides a turbulent/sky surface into warped GL display polygons. */
  subdivideSurface(s: msurface_t): void;
  /** Builds packed vertex pose streams and triangle-strip/fan command lists for an alias model. */
  makeAliasModelDisplayLists(mod: model_t, hdr: aliashdr_t): void;
  /** Parses an `.md5mesh` (and optional `.md5anim`) replacement into an `aliashdr_t`. */
  loadMD5MeshModel(
    mod: model_t,
    meshText: string,
    animText: string | null,
  ): aliashdr_t | null;
  /** Splits and uploads the dual-layer scrolling sky texture from `tx`. */
  initSky(tx: texture_t): void;
  /** Re-clamps and applies `gl_texture_anisotropy` against the driver maximum. */
  checkAnisotropy(maxAnisotropy: number): void;
  /** Returns the current value of `r_novis`. */
  novis(): number;
  /** Returns `vid.fullbright`, the first fullbright palette index. */
  fullbright(): number;
  /** Returns the current string value of `r_nolerp_list`. */
  nolerpList(): string;
}

/** Map-lifetime and on-demand calls. */
export interface RenderSession {
  /** CL_ParseServerInfo, after the models are precached (R_NewMap). */
  newMap(world: RenderWorld): void;
  /** Leaving a map or Host_ClearMemory (D_FlushCaches). */
  clearMemory(): void;
  /**
   * Compile the first frame's pipelines (R_WarmupStart). `frame` holds the
   * state the first real frame will have, fog included (#346).
   */
  warmup(frame: RenderFrame): void;
  whenWarm(callback: () => void): void; // R_WarmupWhenReady
  cancelWarmup(): void; // R_WarmupCancel
  /** svc_updatecolors and friends (R_TranslatePlayerSkin). */
  translatePlayerSkin(playernum: number, colors: number): void;
  loadSkyBox(name: string): void; // Sky_LoadSkyBox ("sky" command, worldspawn)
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
  entityParticles(ent: entity_t): void;
  particleExplosion(org: Float32Array): void;
  particleExplosion2(
    org: Float32Array,
    colorStart: number,
    colorLength: number,
  ): void;
  blobExplosion(org: Float32Array): void;
  lavaSplash(org: Float32Array): void;
  teleportSplash(org: Float32Array): void;
  /** DarkPlaces rain or snow in a box (part_script.ts) */
  particleWeather(
    mins: Float32Array,
    maxs: Float32Array,
    dir: Float32Array,
    count: number,
    colour: number,
    effect: "rain" | "snow",
  ): void;
  clear(): void; // R_ClearParticles
}

/** What the renderer computed this frame that the client reads back. */
export interface RenderFeedback {
  readonly r_origin: Float32Array; // [3] view origin used (XR: the head)
  readonly vpn: Float32Array; // [3]
  readonly vright: Float32Array; // [3]
  readonly vup: Float32Array; // [3]
  readonly r_framecount: number; // 3D frames drawn (scr_showfps)
  /** r_gputime: 0 off, 1 timing, 2 on but this device can't time the GPU */
  readonly gpu_status: number;
  /** Frames with a GPU time, and the sum of those times in ms (only grow). */
  readonly gpu_samples: number;
  readonly gpu_total_ms: number;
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
  /** The entity's index in cl_entities; 0 for the world and for nothing */
  labels: Uint16Array;
}

/** The port the host and client call. core/ defines it; render/ implements it. */
export interface Renderer {
  /**
   * CL_Host_Register: binds the client's frame and world once (2.1, 2.2).
   */
  bind(frame: RenderFrame, world: RenderWorld): void;
  /** Host_Init, client only (R_Init, GL_ModelUpload_Init). */
  init(): Promise<void> | void;
  readonly models: ModelUploader;
  readonly session: RenderSession;
  readonly particles: ParticleSink;
  readonly feedback: RenderFeedback;
  /**
   * Once per frame, after V_CalcRefdef. Returns 0 if this frame won't draw
   * (r_norefresh, or no world yet: R_RenderView's early returns). Otherwise
   * sets r_origin (r_refdef.vieworg, or last frame's XR head) and the view
   * leaf, and returns the leaf's contents (CONTENTS_*, always negative).
   */
  beginView(vieworg: Float32Array): number;
  /**
   * SCR_UpdateScreen: R_CheckQuality and VID_DynResFrame. `timedemo` is
   * cls.timedemo, which DynRes_Held needs.
   */
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /** V_RenderView: R_PushDlights then R_RenderView. */
  renderView(frame: RenderFrame): void;
  /** SCR_UpdateScreen tail: R_WarpScreen then R_GammaCorrect. */
  endFrame(frame: RenderFrame): void;
  /**
   * Web-only: draws the last view's scene once more, off screen, and reads its
   * depth and entity labels back. Call it after a draw. Null while the view
   * can't be drawn (a level's warm-up, no view yet, WebXR). Costs nothing
   * unless called.
   */
  readViewBuffers(width: number, height: number): Promise<ViewBuffers> | null;
  /** gl_texturemode changed the filter state (GL_UpdateTextureFiltering). */
  textureModeChanged(): void;
  shutdown(): void;
}

/** Filled by the client before S_Update (cl_host.ts updateAudio). */
export interface SoundListener {
  readonly origin: Float32Array; // [3]
  readonly forward: Float32Array; // [3]
  readonly right: Float32Array; // [3]
  readonly up: Float32Array; // [3]
  readonly viewentity: number; // cl.viewentity: its sounds aren't spatialized
  readonly worldmodel: model_t | null; // listener's leaf; null unless connected
  readonly frametime: number; // host_frametime (ambient fade)
  readonly forceunderwater: boolean; // cl.forceunderwater (//v_water)
}
