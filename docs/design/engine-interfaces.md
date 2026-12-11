# Engine interfaces

Built, except moving the fog state into `view` (decision 3), the `rdata` entity slot (decision 5), the `Draw2D` port (decision 6) and the debug view's final cut, which deletes `R_SetDebugServerHooks` (3.1); status and open work: [codebase](../wiki/codebase.md). Full text with history: `git show fe7b366:docs/design/engine-interfaces.md`.

The interfaces Phase 2 implements: the per-frame snapshot the renderer draws
(`RenderFrame`), the map-lifetime calls (`RenderSession`), the `Renderer` port,
what sound needs, and the `GameModule` a game hands the engine.

Where this sits: `docs/architecture-plan.md` defines the platform, core and game
layers. The seams G1 to G6 are in
`docs/archive/architecture-plan-2026-11.md`.

Step names used below come from the maintainer's staged plan for this work,
which is not in the repository:

- **1B**: one trust model for cvars and commands (`SERVER_OK`, `CLIENT_OK`,
  `URL_SAFE` flags).
- **2D**: put the renderer behind the port this doc defines.
- **2E**: untangle the server (the 7-file cycle, `sv`/`svs`/host timing in owned
  objects, the `SV_*` setters), in parallel with 2D.
- **2F**: a mechanical PR after 2D and 2E: creates `src/render/`, renames files.
  2D and 2E rename and move nothing.
- **Phase 3**: client state objects and TypeScript, one subsystem at a time.
- **Phase 4**: the engine/game split; `games/quake/` exports one `GameModule`,
  and a stub game boots the engine headless in a test.

Names and paths are the code's current ones. Names of things the work removed
(`r_scene`, `isDedicated`, the `SV_*_SetCallbacks`) are left as they were, and
"today" means before Phase 2.

Where this design departs from the brief it answers:

- Model upload hangs off the `Renderer` (`renderer.models`), not the session: it
  is registered once at init and outlives maps.
- The session has no console-command method: renderer commands keep registering
  themselves.
- Particles go through a `ParticleSink` on the port, not the frame, because the
  client spawns them while parsing, before the frame is filled.
- The headless host passes no renderer (section 6, decision 4).

## 2. Interfaces

These are written as TypeScript in `src/core/`
(`src/core/draw/render_port.ts`, plus `src/core/game/game_module.ts`). Every block below
type-checked with `deno check` against the current `mod_types.ts`,
`engine_defs.ts` and `progs.ts` while this doc was written. The types are
structural: core `.ts` files can't import `client.ts` or `render.ts` without
creating new upward edges, and the client's objects already have these shapes.

### 2.1 `RenderFrame`

```ts
import type { DLight, Entity } from "../common/engine_defs.ts";

/** Structural view of `refdef_t` (render.ts); `r_refdef` satisfies it. */
export interface RefDef {
  readonly vrect: { x: number; y: number; width: number; height: number };
  vrectScale: number;
  readonly vieworg: Float32Array; // [3]
  readonly viewangles: Float32Array; // [3]
  fov_x: number;
  fov_y: number;
}

/** Structural view of the client's `LightStyle` (client.ts). */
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
 * the rest are written by vRenderView. Arrays are the client's own
 * preallocated arrays, passed by reference: the frame is a view, not a copy.
 */
export interface RenderFrame {
  // Clock (accessors).
  readonly time: number; // cl.time
  readonly oldtime: number; // cl.oldtime
  readonly realtime: number; // host.ts realtime (water warp)
  readonly frametime: number; // hostFrametime (sound mixing, dlight decay)

  // View.
  readonly refdef: RefDef; // r_refdef itself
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
  readonly vBlend: Float32Array; // [4] RGBA from vCalcBlend
  v_gamma: number; // gamma cvar (view.ts)
  v_contrast: number; // contrast cvar (view.ts)

  // Scene: references to client arrays.
  readonly visedicts: (Entity | null)[]; // capacity MAX_VISEDICTS
  numvisedicts: number; // get/set accessor over clState.clNumvisedicts
  readonly dlights: readonly DLight[]; // MAX_DLIGHTS
  readonly lightstyles: readonly LightStyle[]; // MAX_CL_LIGHTSTYLES
  readonly fog: RenderFog;
}
```

How it is bound and filled:

- **One object, bound once.** The client allocates it once, at import
  (`cl_frame.ts`), and hands it to the renderer and sound code at registration.
  Particle spawners, sound starts and skin translation read it outside
  `renderView` too, so the renderer keeps the reference rather than receiving
  the frame only as an argument. `renderView(frame)` still takes it, so a test
  can pass its own. Binding by reference means the frame can't cross to a
  worker; that is accepted for Phase 2 (decision 1).
- **Client state is read through accessors, not copied.** The client's frame is
  a plain object with getters over the canonical state:

  ```js
  // src/core/client/cl_frame.ts (sketch; allocated once, no per-frame work)
  export const clFrame = {
    get time() {
      return cl.time;
    },
    get viewent() {
      return cl.viewent;
    },
    get numvisedicts() {
      return clState.clNumvisedicts;
    },
    set numvisedicts(n) {
      clState.clNumvisedicts = n;
    },
    // oldtime, viewentity, maxclients and forceunderwater read cl the same
    // way; realtime and frametime read hostTiming; signon reads cls and
    // sv_gravity the cvar.
    refdef: r_refdef,
    visedicts: clVisedicts,
    dlights: clDlights,
    lightstyles: clLightstyle,
    fog: cl_fog, // 2.6
    drawviewmodel: false, // written by vRenderView, as are the rest
    vBlend,
    v_gamma: 1,
    v_contrast: 1,
  };
  ```

  Getters run lazily, so import cycles can't hit a TDZ error at module load. The
  arrays, `refdef` and `fog` are plain fields now (the import cycle is gone). A
  getter that returns a double allocates a heap number on every read, so the
  clock getters (`time`, `oldtime`, `realtime`, `frametime`, `sv_gravity`) are
  read once per frame or per call, never per surface or per light (`gl_surf_anim.ts`
  `rReadFrameClock`).
- **Why accessors.** Copying would need a write next to every writer, and some
  writers replace the object, not its fields:
  - `clClearState` assigns `cl.viewent = new Entity()` (`cl_main.ts`) on
    every connect and map change, so a frame bound once to the old entity would
    draw a stale gun. The getter always returns the current one.
  - `cl.time` is written by `clClearState`, `clLerpPoint`,
    `clReadFromServer` (`cl_main.ts`) and demo rewind (`cl_demo.ts`). Through
    the getter every reader sees the value it sees today at the same moment,
    with no copy step to miss. Particles, sounds and `svc_fog` read in the
    middle of parsing, so a copy taken once per frame would change their timing.
- **The view is written in `vRenderView`** before `renderView`. `refdef` is
  `r_refdef` itself; `drawviewmodel` folds `chase_active`, `IT_INVISIBILITY` and
  `STAT_HEALTH` into one bit, which removes the renderer's need for `cl.items`,
  `cl.stats` and the `chase_active` hook. `v_gamma` and `v_contrast` are copied
  here too. The accessor `signon` replaces `isConnectedAndSignedOn`, and
  `realtime` replaces `getRealtime`.
- **The scene is references.** `visedicts`, `dlights` and `lightstyles` are the
  client's arrays (`clVisedicts`, `clDlights`, `clLightstyle`). Nothing is
  copied per frame.
- **One visedict count.** `clState.clNumvisedicts` (`cl_state.ts`) stays the
  only count; the frame has no storage of its own. The client writes it
  directly, and the renderer's `R_StoreEfrags` appends static entities through
  the frame's setter, as C does. This replaces
  `getNumVisEdicts`/`setNumVisEdicts`. A reader that loops over the list caches
  the count in a local first, as `rDrawEntitiesOnList` does.
- **`fog` is resolved.** The client-side half of the fog code (2.6) writes
  density, colour and sky fog into `frame.fog` each frame. The renderer reads
  only `frame.fog`.

What the frame deliberately leaves out:

- **The world model and precache list** are map-lifetime, so they go through
  `RenderSession.newMap` (2.2), not the frame.
- **Particles** are spawned by the client while it parses and relinks, before
  the frame is filled, so they go through `renderer.particles` (2.3). The
  spawners read the clock from the bound frame.
- **Entity state** stays on the entities. The renderer reads `Entity` fields
  and keeps writing its lerp and efrag fields, which are not renamed yet
  (4.2). Its three.js objects on underscore fields are private to the
  renderer and stay as they are in Phase 2; Phase 3 moves them to one opaque
  `rdata` slot (decision 5).

### 2.2 `RenderSession`

```ts
import type {
  aliashdr_t,
  model_t,
  msurface_t,
  texture_t,
} from "../model/mod_types.ts";

/** What a map hands the renderer at signon (rNewMap, rWarmupStart). */
export interface RenderWorld {
  readonly worldmodel: model_t | null; // accessor: cl.worldmodel
  readonly modelPrecache: readonly (model_t | null)[]; // accessor
  readonly entities: readonly Entity[]; // clEntities (grows in place)
  readonly static_entities: readonly Entity[]; // clStaticEntities
  readonly temp_entities: readonly Entity[]; // clTempEntities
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
  model(index: number): model_t | null; // sv.models[index]
  /** sv_main.ts svFatPVS(org): bytes valid until the next call. */
  fatPVS(org: Float32Array): Uint8Array;
}

/**
 * Brand for GPU objects core stores. Core looks inside only in Mod_ClearAll
 * (dispose, _fullbright). GpuTextureSlots and EntitySlots are empty slots the
 * renderer fills by `declare module` (src/render/glquake.ts), so it reads its
 * own fields on GpuTexture and Entity without casts.
 */
export declare const gpuTexture: unique symbol;
export type GpuTexture = {
  readonly [gpuTexture]: true;
  dispose(): void;
  _fullbright?: GpuTexture | null;
} & GpuTextureSlots;

/**
 * Model GPU upload (replaces Mod_SetRendererHooks's 14 hooks). Model loading
 * is core; with no uploader, models load CPU-only.
 */
export interface ModelUploader {
  initCvars(): void;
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
  // spr32 sprite frames
  loadSpriteRGBA(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
  ): GpuTexture | null;
  unregisterTexture(texture: GpuTexture): void;
  createFallbackTexture(tx: texture_t): void;
  loadExternalTexture(
    texture: GpuTexture,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  loadExternalSkin(texture: GpuTexture, name: string): void;
  subdivideSurface(s: msurface_t): void;
  makeAliasModelDisplayLists(mod: model_t, hdr: aliashdr_t): void;
  loadMD5MeshModel(
    mod: model_t,
    meshText: string,
    animText: string | null,
  ): aliashdr_t | null;
  initSky(tx: texture_t): void;
  checkAnisotropy(maxAnisotropy: number): void;
  // renderer cvars the loader reads
  novis(): number; // r_novis
  fullbright(): number; // vid.fullbright, the first fullbright index
  nolerpList(): string; // r_nolerp_list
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
```

Notes:

- **`newMap(world)`** replaces the `cl` argument of `rNewMap` and the renderer's
  reads of
  `cl.worldmodel` and `cl.modelPrecache`. The world object is the client's,
  allocated once and bound at registration with the frame, as `r_scene.cl` is
  bound today; `newMap(world)` takes the same object and marks the map change
  (cache resets, mesh builds). `entities` grows in place (`clEnsureEntities`),
  so the reference stays valid. Like the frame, its `worldmodel` and
  `modelPrecache` are getters over `cl`
  (`get worldmodel() { return cl.worldmodel; }`). Together, binding at
  registration and the getters keep code that assigns `cl.worldmodel` without
  calling `rNewMap` working: three benches do exactly
  that, and their checksums must not change. If 2D binds the world only in
  `newMap`, or copies its fields, those benches must call `session.newMap` after
  assigning.
- **The model uploader stays a hook object**, typed. Model loading (`model.ts`,
  `mod_alias.ts`, `mod_brush.ts`) is core and runs on the server too; it calls
  the uploader when one is registered and loads CPU-only otherwise, as
  `Mod_SetRendererHooks(null)` does today. Core never sees a three.js texture,
  only the branded `GpuTexture`. It hangs off the `Renderer` as `models` (2.3)
  and is registered once by `Renderer.init`, so `Mod_SetRendererHooks` goes away
  as a public setter but keeps its test seam (`tools/bench/net_bench.js`) as
  `Mod_RegisterUploader(null)`.
- **`isDedicated` splits in two.** Its 11 uses ask two different
  questions, and with the headless host passing `null` (decision 4) both answers
  follow from whether the host draws:
  - the 6 draw-data uses (skin flood-fill and texel copies, alias display lists,
    texture resampling, warp subdivision) ask **`Mod_HasUploader()`**: true once
    `Renderer.init` has registered the uploader. It is the old
    `Mod_HasRendererHooks()`, renamed along with `Mod_RegisterUploader`;
    `mod_alias.ts` checks it. The registration at import (in
    `gl_model_upload.ts`) goes, so only a host with a renderer has one;
  - the 5 client-asset uses (external skins and textures, MD5 replacements,
    `.lit`) ask **`Mod_LoadClientAssets()`**, a flag set with
    `Mod_SetLoadClientAssets(boolean)` (both in `mod_shared.ts`). It defaults to
    true, which is today's answer whenever `cls.state` isn't `ca_dedicated`, so
    tests that load `.lit` or MD5 files without a host keep working.

  | host      | `Mod_HasUploader()` | `Mod_LoadClientAssets()` | today                                 |
  | --------- | ------------------- | ------------------------ | ------------------------------------- |
  | browser   | true                | true (default)           | same                                  |
  | dedicated | false               | false                    | same                                  |
  | headless  | false               | false                    | true, true (against the stub)         |
  | tests     | only if registered  | true (default)           | same, but the uploader came at import |

  The client assets are separate from the uploader only for the tests: in every
  host the two agree. Headless sets both false because with no renderer nothing
  reads what they load: `.lit` colour, replacement skins and textures and MD5
  meshes feed only drawing (`rLightPoint` is called only from `gl_rmain.ts` and
  `gl_rlight.ts`), and collision uses the BSP hulls. That is a behaviour change
  (4.5): faster map loads, nothing agents observe. `isDedicated()` itself is
  read live, but its value is fixed before any model loads, and both
  replacements are set before `hostInit` loads one.
- **Warm-up takes the frame** (#346): see 4.3.
- **`translatePlayerSkin`** reads `cl.scores[n].colors` today. It takes the
  colours as an argument instead, so the renderer needs no scoreboard. The
  renderer keeps the last colours per player slot (a preallocated
  `Uint8Array(MAX_SCOREBOARD)`), which the frame-time retranslate in
  `gl_playerskin.ts` uses when a model's header changes.
- **`setDebugServer`** is where `R_SetDebugServerHooks` ends up. The composition
  root registers a `DebugServerView` when a local server starts, and null when
  it stops. `fatPVS` fixes the two-argument type. The cut is staged so 2D never
  edits `sv_main.ts`: 2D keeps `R_SetDebugServerHooks` (now in `r_bind.ts`)
  as the entry point and adapts what it stores into the `DebugServerView` the
  renderer reads.
- **Console commands** (`fog`, `pointfile`, `timerefresh`, `sky`) keep
  registering themselves; they need no session method. `pointfile` and
  `timerefresh` read the frame's clock and the session's world.

### 2.3 The `Renderer` port

```ts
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
  // DarkPlaces rain or snow in a box (part_script.ts)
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
  readonly r_origin: Float32Array; // [3] view origin used (XR: the head)
  readonly vpn: Float32Array; // [3]
  readonly vright: Float32Array; // [3]
  readonly vup: Float32Array; // [3]
  readonly rFrameCount: number; // 3D frames drawn (scr_showfps)
  readonly gpu_status: number; // r_gputime: 0 off, 1 timing, 2 no GPU timer
  readonly gpu_samples: number; // frames with a GPU time (only grows)
  readonly gpu_total_ms: number; // their sum, in ms (averaged as differences)
}

/** Web-only: the 3D view's depth and entity labels, width * height of each. */
export interface ViewBuffers {
  width: number;
  height: number;
  depth: Float32Array; // along the view axis, Quake units; 0 = nothing drawn
  labels: Uint16Array; // index in clEntities; 0 = the world or nothing
}

/** The port the host and client call. core/ defines it; render/ implements it. */
export interface Renderer {
  /** clHostRegister: binds the client's frame and world once (2.1, 2.2). */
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
   * sets r_origin (r_refdef.vieworg, or last frame's XR head) and the view
   * leaf, and returns the leaf's contents (CONTENTS_*, always negative).
   */
  beginView(vieworg: Float32Array): number;
  /** SCR_UpdateScreen: rCheckQuality and vidDynResFrame. */
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /** vRenderView: rPushDlights then rRenderView. */
  renderView(frame: RenderFrame): void;
  /** SCR_UpdateScreen tail: rWarpScreen then rGammaCorrect. */
  endFrame(frame: RenderFrame): void;
  /**
   * Web-only: draws the last view again off screen and reads it back. Null
   * while the view can't be drawn (warm-up, no view yet, WebXR).
   */
  readViewBuffers(width: number, height: number): Promise<ViewBuffers> | null;
  /** gl_texturemode changed the filter state (glUpdateTextureFiltering). */
  textureModeChanged(): void;
  shutdown(): void;
}
```

2D added `bind`, which the client calls at registration, and `timedemo` on
`beginFrame`, because `dynresHeld` reads `cls.timedemo`.

The frame, in order (the calls behind each step in brackets):

1. Host frame: `clReadFromServer` advances `cl.time` (the frame's clock reads
   it through its getter), then parses. Parsing calls `renderer.particles.*`,
   sound starts and `renderer.session.translatePlayerSkin`.
2. `ClientHost.renderFrame` calls `renderer.beginFrame(maxfps, timedemo, now)`
   [`rCheckQuality`, `vidDynResFrame`], then `SCR_UpdateScreen`.
3. `vRenderView` runs `vCalcRefdef`, then
   `const contents = renderer.beginView(r_refdef.vieworg)`. If `contents` is
   non-zero it calls `vSetContentsColor(contents)` and `vCalcBlend()` itself
   and fills `frame.vBlend`. Either way it fills the rest of the view and calls
   `renderer.renderView(frame)` [`rPushDlights`, `rRenderView`], which still
   runs `rPushDlights` and then returns early on the frames `beginView`
   refused, as today. The renderer no longer calls back into `view.ts`.
   - **The gating is kept.** `rRenderView` returns before `rSetupFrame` when
     `r_norefresh` is set or no world is loaded (`gl_rmain.ts`), so
     the contents colour and the blend are not updated on those frames.
     `beginView` makes the same two checks and returns 0, and the client skips
     the blend. Past those checks a world is loaded, so `Mod_PointInLeaf` always
     finds a leaf and the contents are negative: today's
     `rViewLeaf ? rViewLeaf.contents : 0` fallback can't be reached there, and
     0 is free to mean "won't draw".
   - **The XR block stays in the renderer.** `rSetupFrame`'s web-only deviation
     (`gl_rmain.ts`: `_xrLastViewOrg`, the jump test,
     `xrResetHeadOrigin`, `xrGetHeadOrigin`) moves into `beginView` unchanged,
     owned by 2D. It runs once per frame, as now; `rSetupFrame` then reuses the
     `r_origin` and `rViewLeaf` `beginView` set, and still computes
     `vpn`/`vright`/`vup`.
   - **`timerefresh` bypasses `vRenderView`.** It calls `rRenderView` 128
     times with only the yaw changing (`gl_rmisc.ts`). It is inside the
     renderer and reuses the last `beginView`'s origin and leaf, which an angle
     change doesn't move. It no longer calls `vSetContentsColor` and
     `vCalcBlend` each pass; their inputs don't change during the loop, so the
     blend is the same (4.5).
   - _Estimated_: the view-leaf lookup and the two blend calls now run before
     `rAnimateLight` and the `rFrameCount` increment rather than after. None
     of the four reads what the others write, so no output should change, but 2D
     must confirm it with the render bench.
4. `SCR_UpdateScreen` draws the 2D layers and calls `renderer.endFrame(frame)`
   [`rWarpScreen`, `rGammaCorrect`].
5. `updateAudio` reads `renderer.feedback` for the listener (2.4).

Rules:

- **Per-frame methods take no allocations.** `beginView` returns a number and
  writes only renderer state; `feedback` is preallocated; every other method
  returns `void`. `readViewBuffers` is the exception: web-only, on demand, not
  per frame.
- **The `r_fullbright` multiplayer lock** (`rSetupFrame`) reads
  `frame.maxclients`, as it reads `cl.maxclients` today.
- **No three.js type appears in the port.** `camera` and `scene` stay inside the
  implementation; `engine_start.ts` gets them for XR from the implementation's
  own module (`createThreeRenderer` returns them alongside the port), not from
  the port.

### 2.4 Sound

```ts
/** Filled by the client before sUpdate (cl_host.ts updateAudio). */
export interface SoundListener {
  readonly origin: Float32Array; // [3]
  readonly forward: Float32Array; // [3]
  readonly right: Float32Array; // [3]
  readonly up: Float32Array; // [3]
  readonly viewentity: number; // cl.viewentity: its sounds aren't spatialized
  readonly worldmodel: model_t | null; // ambient sounds from the view's leaf
  readonly frametime: number; // hostFrametime (ambient fade)
  readonly forceunderwater: boolean; // cl.forceunderwater (//v_water)
}
```

What `snd_dma.ts` read before 2D: `cl.viewentity` and `cl.worldmodel` through
`r_scene` (9 occurrences, 5 lines), the listener vectors as `sUpdate`
arguments, and `hostFrametime` through `sSetCallbacks`. The listener replaces
all three:

- the client owns one `SoundListener`, binds it to sound once, and fills it
  before `sUpdate`, which still takes the four vectors as arguments (the
  listener's arrays);
- with a renderer, the vectors are copied from `renderer.feedback`; with none
  (headless), they are left as allocated: zeros. That is what headless passed
  before: `r_origin`, `vpn`, `vright` and `vup` are written only by the
  renderer's view setup, which the headless stub never ran, so `updateAudio`
  (`cl_host.ts`) handed `sUpdate` zeros;
- `sSetCallbacks` keeps its audio-unlock members (`onUnlockAudio`,
  `onBlockSound`, `onUnblockSound`), which belong to the platform audio port
  (`src/platform/ports/audio_port.ts`), and loses `getHostFrametime`.

Sound starts from the parser (`sStartSound`) use `viewentity` from the bound
listener, so the listener must hold the current `cl.viewentity` from signon, not
just at `sUpdate`. The client's listener (`clListener`, `cl_frame.ts`) does:
`viewentity`, `worldmodel`, `frametime` and `forceunderwater` are getters over
`cl.viewentity`, `cl.worldmodel`, `hostFrametime` and `cl.forceunderwater`, so
nothing has to write them. `worldmodel` is null unless connected, as C's
`S_UpdateAmbientSounds` does nothing then.

### 2.5 Composition roots

`src/app/` holds composition helpers: `host_guard.ts` (the frame-loop
guard `engine_start.ts` runs `hostFrame` through) and `net_browser.ts`
(`netRegisterBrowserTransports`, which registers the browser network drivers
and which dedicated and headless hosts don't import). The renderer follows the
same pattern: a new `src/app/render_browser.ts` builds the three.js renderer and
is imported only by `engine_start.ts`. Today's three hosts become:

```js
// src/app/render_browser.ts (new): the only importer of the implementation
import { createThreeRenderer } from "../render/three_renderer.ts";
export function rCreateBrowserRenderer() {
  return createThreeRenderer(); // { renderer, camera, scene }
}

// src/app/engine_start.ts (browser)
const browserRenderer = rCreateBrowserRenderer(); // camera, scene: getters
const clhost = clHostRegister({
  vid,
  renderer: browserRenderer.renderer, // Renderer.init registers the uploader
  game: clientGame,
  // ... the platform's video, input, audio and autosave functions
});
await hostInit(parms, game, clhost);
xrInit(browserRenderer.scene);

// server/game_server.ts (dedicated): in Host_Init_Server, its own hostInit
Mod_SetLoadClientAssets(false); // no clHostRegister, no renderer

// src/app/headless_host.ts
Mod_SetLoadClientAssets(false);
const clhost = clHostRegister({
  vid,
  renderer: null,
  game: clientGame,
  vidInit: (palette, gammaparm) =>
    vidInit(palette, gammaparm, { headless: true }),
  // ... the platform's other video, input and autosave functions
});
await hostInit(parms, game, clhost);
```

- **Only `src/app/render_browser.ts` imports the three.js implementation**, and
  only `engine_start.ts` imports it. `core/` defines the port and never imports
  three; the implementation lives in `src/render/` (moved there by 2F); `games/`
  reaches the renderer only through the port it is handed.
- **The headless host passes `null`**, which replaces its
  `SCR_SetExternals({ V_RenderView: noop })` stub (`headless_host.ts`). It
  still calls `vidInit(…, { headless: true })`, which returns before creating a
  canvas or a three.js renderer.
  - **With no renderer, `SCR_UpdateScreen` skips `vRenderView` entirely**,
    exactly as the noop does today. This is required, not a detail: it is what
    keeps view computation off the headless host. `vCalcRefdef` writes
    `r_refdef.vieworg`/`viewangles`, `cl.viewent` (origin, angles, model, frame,
    colormap), the player entity's angles, `_oldz` and `steptime`, and through
    `vDriftPitch` (`view.ts`) it writes `cl.driftmove`, `cl.pitchvel` and
    `cl.viewangles[PITCH]`, which feeds the agents' movement commands. Running
    it headless would change what agents send.
  - **Sound is unchanged**: the listener vectors stay zero, as above (2.4).
  - **What does change**: code that today runs against the stub (`rInit`,
    `rNewMap`, the warm-up, and the draw-data and client-asset model work in
    2.2) no longer runs. Agents observe game state, not pixels, except the
    browser-only `screen` tier, so nothing they see should change, but 2D must
    check `agent_mcp` and the headless tests. Decision 4 chose this over keeping
    a stub renderer.
- **`Mod_SetLoadClientAssets(false)`** is called by the dedicated and headless
  hosts and the server worker; draw-data work keys on `Mod_HasUploader()` (2.2).

### 2.6 Fog state

Before 2D, `gl_fog.ts` held both the fog state machine and the three.js calls
that apply it. Only `Fog_SetupFrame(scene)` used three, called from
`gl_rmain.ts` and `gl_warmup.ts`; it is now `Fog_FillFrame` (`gl_fog.ts`, steps
1 and 2 below) and `rSetupFog` (`gl_rmain.ts`, steps 3 and 4). The rest
(`Fog_Update`, `Fog_ParseServerMessage`, `Fog_FogCommand_f`,
`Fog_ParseWorldspawn`, `Sky_ParseSkyfog`, `Fog_GetColor`, `Fog_GetDensity`,
`Fog_NewMap`, `Fog_Init`) is client state that reads `cl.time` and the net
message.

`Fog_SetupFrame` did four things, which split between the two sides:

| Step                                                                                                   | Side     | Fills / does                                                                   |
| ------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------ |
| 1. `r_skyfog` change detection (`_seenSkyFog`; sets `skyfog` as `R_SetSkyfog_f` does)                  | client   | `frame.fog.skyfog`, together with `Sky_ParseSkyfog` (the worldspawn key)       |
| 2. `Fog_GetDensity()` and `Fog_GetColor()`, both fading against `cl.time`                              | client   | `frame.fog.density`; `frame.fog.color` is `Fog_GetColor`'s own 4-element array |
| 3. `glSetSkyFog(c0, c1, c2, density > 0 ? clamp(skyfog, 0, 1) : 0)` (three, `gl_materials.ts`)         | renderer | reads `frame.fog`                                                              |
| 4. create or update the scene's `FogExp2` (`_threeFog`) with `density / 64 / scene.scale.x` and colour | renderer | reads `frame.fog`; changes values, never the node (#346)                       |

- `Fog_GetColor` returns the same `_fogColor` array every call, 4 elements with
  `c[3] = 1`, so `frame.fog.color` can be that array itself: no copy, stable
  identity. Hence `[4]` in `RenderFog`.
- Steps 1 and 2 run in `vRenderView` before `renderView`, and before
  `session.warmup(frame)` on the signon path (`cl_parse.ts`), so the
  warm-up sees the first frame's fog (4.3).

Decided (decision 3): steps 3 and 4 move into the renderer (`gl_rmain.ts`, used
by the warm-up too), and the fog state stays in `gl_fog.ts`, which becomes
three-free client-side fog state that fills `frame.fog`. No file is renamed in
Phase 2; moving the fog state into `view.ts` is a Phase 3 job.

### 2.7 `GameModule`

Phase 4 built this section's design, and changed it:
`docs/archive/architecture-phases-2026-12.md` "Phase 4, decided 2026-12-01" says
why. A game hands the engine two objects, and the engine hands the host a third:

- the `GameModule`, the server and host half, which every entry point loads, the
  dedicated server included;
- the `ClientGame`, the client half (the `GameClient` factory and the temp
  entities), which only the browser and headless entry points load;
- the `ClientHost`, the engine client as the host sees it, made by
  `clHostRegister`. It is engine code, not game code, and no `ClientHost`
  means a dedicated server.

`src/core/game/game_module.ts` holds the game types (`GameModule`, `ProgsProfile`,
`RoomRules`, `ClientGame`, `ClientServices`, `GameClient`, `TempEntities`) and
`GameContent`, what the engine must know of the content before a pak is mounted.
`src/core/game/game_client.ts` declares no game type: it holds `game_client_state`,
where `clHostRegister` installs the game's client half.
`src/core/host/client_host.ts` holds the `ClientHost` port and `clientHostState`.
All three import only types, so any module can import them without joining a
cycle.

```ts
/** The game's part of the QuakeC VM profile (pr_profile, progs.ts; G3). */
export interface ProgsProfile {
  readonly headerCrc: number; // progdefs.h PROGHEADER_CRC
  initBuiltins(): void; // pr_cmds.c: the builtin table (prInit)
  initProgsBuiltins(): void; // per-progs setup after prLoadProgs
  readonly checkextensionCvar: Cvar | null; // pr_checkextension
}

/** Lobby room options (room_rules.ts); only the ones given are applied. */
export interface RoomOptions {
  coop?: number;
  teamplay?: number;
  skill?: number;
  fraglimit?: number;
  timelimit?: number;
}

export interface RoomRules {
  applyGameOptions(options: RoomOptions): void; // Room_ApplyGameOptions
  exitRuleValues(options: RoomOptions): { noexit: number; samelevel: number };
  applyExitRules(options: RoomOptions): void; // Room_ApplyExitRules
}

/** Everything a game supplies to the engine's server and host. */
export interface GameModule {
  readonly name: string; // "quake"
  readonly protocolId: string; // the game profile id in PROTOCOL_ICARO's hello
  readonly progs: ProgsProfile;
  readonly assets: GameAssets; // the player model, landing and splash sounds
  readonly defaultCfg: string | null; // default.cfg when the pak has none
  readonly roomRules: RoomRules | null;
  initCommands(): void; // the game's commands (Quake's give)
}

/** A 2D picture the draw functions take (gl_draw.ts qpic_t). */
export type ClientPic = qpic_t | null;

/** What the engine gives a game's client half. */
export interface ClientServices {
  readonly renderer: Renderer | null;
  // gl_draw.ts
  readonly Draw_CachePic: (path: string) => ClientPic;
  readonly Draw_PicFromWad: (name: string) => ClientPic;
  readonly Draw_Pic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPic: (x: number, y: number, pic: ClientPic) => void;
  readonly Draw_TransPicTranslate: (
    x: number,
    y: number,
    pic: ClientPic,
    translation: Uint8Array,
  ) => void;
  readonly Draw_SubPic: (
    x: number,
    y: number,
    pic: ClientPic,
    srcY: number,
    srcH: number,
  ) => void;
  readonly Draw_Character: (x: number, y: number, num: number) => void;
  readonly Draw_String: (x: number, y: number, str: string) => void;
  readonly Draw_Fill: (
    x: number,
    y: number,
    w: number,
    h: number,
    c: number,
  ) => void;
  readonly Draw_FadeScreen: () => void;
  readonly Draw_ConsoleBackground: (lines: number) => void;
  readonly sLocalSound: (name: string) => void;
  readonly inRequestPointerLock: () => void; // web-only (in_web.ts)
  // Web-only: the lobby and browser-hosted rooms (net_main.ts), null for a
  // host with no lobby
  readonly netMultiplayerAvailable: typeof netMultiplayerAvailable | null;
  readonly netLobbyServer: typeof netLobbyServer | null;
  readonly netQueryRooms: typeof netQueryRooms | null;
  readonly netCreateRoom: typeof netCreateRoom | null;
  readonly netLobbyJoinURL: typeof netLobbyJoinURL | null;
  readonly netRoomURL: typeof netRoomURL | null;
  readonly netCanHostInBrowser: typeof netCanHostInBrowser | null;
  readonly netDefaultHostInBrowser: typeof netDefaultHostInBrowser | null;
  readonly netHostRoom: typeof netHostRoom | null;
}

/** client.h cshift_t: the colour shift a GameClient fills. */
export interface ClientCshift {
  destcolor: number[] | Int32Array;
  percent: number;
}

/** Client-side game code: menus, HUD and intermission (G4). */
export interface GameClient {
  initMenus(): void; // M_Init (hostInit)
  initScreen(): void; // the HUD's cvars (SCR_Init)
  initHud(): void; // Sbar_Init (the ClientHost's initClient)

  keydown(key: number): void; // M_Keydown
  keyRepeats(key: number): boolean; // web-only M_KeyRepeats
  toggleMenu(): void; // M_ToggleMenu_f
  menuMain(): void; // M_Menu_Main_f
  menuState(): ClientMenuState; // web-only: cursor, grab, name and rows
  loadPics(load: (path: string) => Promise<ClientPic>): Promise<void>; // web-only

  shouldReturnOnError(): boolean; // web-only mShouldReturnOnError
  connectionError(reason: string): void; // web-only mConnectionError

  hudLines(size: number, vrectScale: number): number; // sb_lines
  hudLayoutChanged(): boolean; // a HUD setting that sizes the view changed
  hudChanged(): void; // Sbar_Changed
  drawHud(): void; // Sbar_Draw
  drawIntermission(): void; // Sbar_IntermissionOverlay
  drawFinale(): void; // Sbar_FinaleOverlay
  drawMenu(): void; // M_Draw

  powerupCshift(items: number, cshift: ClientCshift): void; // view.c
  hidesViewModel(items: number): boolean; // rDrawViewModel's item check

  // The screen, until the engine half of gl_screen.ts moves into core
  updateScreen(): void; // SCR_UpdateScreen
  beginLoadingPlaque(): void; // scrBeginLoadingPlaque
  endLoadingPlaque(): void; // scrEndLoadingPlaque
  modalMessage(text: string, callback: (yes: boolean) => void): void;
}

/** Temp entities: the game's TE numbers (protocol-design.md). */
export interface TempEntities {
  init(): void; // clInitTEnts: precache the beam models
  parse(): void; // CL_ParseTEnt: reads svc_temp_entity's payload
  update(): void; // clUpdateTEnts: beams into the visedicts
}

/** The game's client half, which clHostRegister takes. */
export interface ClientGame {
  createClient: ((services: ClientServices) => GameClient) | null;
  readonly assets: ClientAssets; // the models and picture drawn specially
  readonly agent: AgentGame; // weapons, items, keys, the game part of the RL view
  readonly protocol: {
    readonly id: string; // the GameModule.protocolId the client accepts
    readonly tempEntities: TempEntities;
  };
}
```

What changed from the first sketch:

- **`ProgsProfile` has four members and no type parameters.** The QuakeC field
  layout (`EntVars`, `GlobalVars`) is the engine's ABI, which every Quake
  mod shares, so it isn't the game's: the VM builds them itself, from
  `src/core/server/progdefs.ts`. `unlinkEdict` and `reserveSignonSpace` became the
  `svUnlinkEdict` and `svReserveSignonSpace` members of `server_context.ts`.
- **`GameConstants` is gone.** The stats layout (`MAX_CL_STATS`, `STAT_*`) is
  core protocol (`engine_defs.ts`). The item bits stay in the game, behind
  `GameClient.hidesViewModel` and `powerupCshift`, and behind `give`, which the
  game registers in `initCommands` (`hostInitCommands` calls it).
- **The protocol profile split in two.** `GameModule.protocolId` is what the
  server sends in the hello (`svSendServerinfo`); `ClientGame.protocol.id` is
  what the client accepts, and `protocol.tempEntities` is the temp-entity table.
  The protocol versions are core's (`protocol_defs.ts`), not the game's.
- **`createClient` moved off `GameModule` onto `ClientGame`**, so the dedicated
  server, which imports the `GameModule`, loads no client module.

Both halves come from a table of games: `src/app/games.ts` has the server halves
and `src/app/client_games.ts` the client halves, so the dedicated server loads
no client module. The entry points read the tables and name no game: once the
paks are mounted, `chooseGame` (`games.ts`) reads the module's name from
`icaro-module.txt`, and content without one gets `quake`. `headlessInit` takes a
`GameChoice` as its first argument: the content, and a function it calls for both
halves after mounting.

`games.ts` also has the `GameContent`: the mission packs and the registered
version's picture. It isn't in a row of the table, because it belongs to the data
and not to the module that runs on it. Each entry point installs it with
`comSetContent` before `comInitArgv`. `comInitArgv` hands it the game
directories, from which Quake sets `rogue`, `hipnotic` and `standard_quake`.

Where each half goes at run time:

- **`GameModule`**: the entry point passes it to
  `hostInit(parms, game, clhost)`, which sets `serverContext.game`, calls
  `cmdInit(game.defaultCfg)` and `prInit(game.progs)`, and passes it to
  `hostInitCommands`, which calls `game.initCommands()`.
  `server/game_server.ts` never calls `hostInit`: its `Host_Init_Server` makes
  the same calls with the game from `games.ts`.
- **`ClientGame`**: the entry point passes it to `clHostRegister` as
  `platform.game`. `clHostRegister` calls `createClient(services)` once and
  writes the result, `protocol.tempEntities`, `protocol.id`, `assets` and
  `agent` to `game_client_state` (`game_client.ts`). A host with no game gets
  `NO_AGENT_GAME`. The client, `keys.ts`, `console.ts`,
  `host.ts` and `host_cmd.ts` reach the game's client half only there, and find
  `client` null on a dedicated server.

How the seams map:

| seam                                             | now                                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| G1 render scene                                  | not `GameModule`: `RenderFrame` and `RenderSession` (2.1, 2.2)                                                                              |
| G2 header constants                              | the stats layout is core's (`engine_defs.ts`); item bits stay in the game, behind `GameClient` hooks and `initCommands`                     |
| G3 QuakeC profile, progdefs                      | `progs`, given to `prInit`: CRC, builtins, extension cvar. The field layout is core's (`progdefs.ts`)                                       |
| G4 keys, draw, menus                             | `ClientGame.createClient(services)` returns the `GameClient`, held in `game_client_state`                                                   |
| G5 renderer calling the view                     | not `GameModule`: the client fills `vBlend`, `drawviewmodel`, `v_gamma`, `v_contrast` in the frame (2.3)                                    |
| G6 engine services calling the game: default.cfg | `defaultCfg`, given to `cmdInit`                                                                                                            |
| G6: `clc_stringcmd` for `cmdForwardToServer`     | not `GameModule`: `cmdForwardToServer` reads `cls` from the `ClientHost` and `clc_stringcmd` from `protocol_defs.ts`                        |
| G6: `net_main`, `net_loop` read `sv`, `svs`      | not `GameModule`: `server_context.ts` (2E)                                                                                                  |
| protocol (`protocol-design.md` "Game profiles")  | `protocolId` and `ClientGame.protocol` (`id`, `tempEntities`); the svc table joins at protocol migration step 4                             |
| room rules                                       | `roomRules`, which `server/game_server.ts` reads; `menu_gameoptions.ts`, a game module itself, still imports `Room_ExitRuleValues` directly |

The Quake implementation, abridged (`src/games/quake/game.ts` and
`src/games/quake/cl_game.ts`):

```js
// src/games/quake/game.ts: loaded by every entry point
export const quakeGame = {
  name: "quake",
  protocolId: ICARO_GAME_QUAKE,
  progs: {
    headerCrc: PROGHEADER_CRC,
    initBuiltins: prInitBuiltins,
    initProgsBuiltins: prInitProgsBuiltins,
    checkextensionCvar: pr_checkextension,
  },
  assets: quakeAssets, // src/games/quake/assets.ts
  defaultCfg: default_cfg,
  roomRules: {
    applyGameOptions: Room_ApplyGameOptions,
    exitRuleValues: Room_ExitRuleValues,
    applyExitRules: Room_ApplyExitRules,
  },
  initCommands() {
    cmdAddCommand("give", Host_Give_f, CLIENT_OK);
  },
};

// src/games/quake/cl_game.ts: loaded through src/app/client_games.ts only
export const quakeClientGame = {
  createClient: createQuakeClient, // the menus, HUD and screen
  assets: quakeClientAssets,
  agent: quakeAgent, // src/games/quake/agent_game.ts
  protocol: { id: ICARO_GAME_QUAKE, tempEntities: quakeTempEntities },
};
```

**The `ClientHost` port** (`src/core/host/client_host.ts`) is what the host,
`host_cmd.ts` and `cmd.ts` call or read of the engine client:

```ts
export interface ClientHost {
  readonly cls: ClientStatic; // the cls fields the host reads and writes
  readonly cl: ClientState; // the cl fields the host reads and writes
  readonly cl_name: { readonly string: string }; // _cl_name
  cl_rate: { value: number }; // _cl_rate
  readonly cl_color: { readonly value: number }; // _cl_color
  readonly autosave: ClientAutosave | null; // the page's autosave, if any

  // host.c
  clearMemory(): void; // dFlushCaches
  initPreLocal(): void; // vInit, chaseInit
  loadWad(): void; // W_LoadWadFile("gfx.wad")
  initClient(parms: ClientInitParms): Promise<void>; // vidInit to inInit
  beforeFrame(): void; // inCommands
  sendCmd(): void; // clSendCmd
  accumulateCmd(): boolean; // clAccumulateCmd
  readFromServer(): void; // clReadFromServer
  isXRActive(): boolean; // web-only
  renderFrame(maxfps: number, now: number): void; // SCR_UpdateScreen
  updateAudio(): void; // sUpdate, clDecayLights, cdAudioUpdate
  endLoadingPlaque(): void; // scrEndLoadingPlaque (hostError)
  onServerShutdown(): void; // web-only: a browser-hosted room shut down
  shutdownClient(): void; // cdAudioShutdown, S_Shutdown, inShutdown, vidShutdown

  // cl_main.c and cl_demo.c, for host.c and host_cmd.c
  clDisconnect(): void;
  clEstablishConnection(host: string): Promise<boolean>;
  clNextDemo(): void;
  clStopPlayback(): void;
  clClearSignons(): void; // starts the signon again (reconnect)
}
```

- **`clHostRegister`** (`src/core/client/cl_host.ts`) makes it, after binding
  the client to the renderer, the sound listener and the game's client half.
- **`engine_start.ts` and `src/app/headless_host.ts` pass it** as `hostInit`'s
  third argument, which `hostInit` stores in `clientHostState.host`. The host
  reads it from there and checks it for `null`.
- **No `ClientHost` means a dedicated server.** `server/game_server.ts` calls
  neither `hostInit` nor `clHostRegister`, so `clientHostState.host` stays
  `null` and the dedicated server's import graph has no client module. In C a
  dedicated server has a `cls` whose state is `ca_dedicated`; here there is no
  `cls` at all, and `hostFindMaxClients` sets `ca_disconnected` only when a
  client is installed. The `cactive_t` values, `SIGNONS` and `MAX_DEMOS` live in
  `client_host.ts`, so the host imports no client module for them.

**Sound stays injected, with types** (the plan's "Still injected, with a type"
row):

- **`SoundListener`** (`src/core/draw/render_port.ts`, 2.4), bound with
  `sSetListener` (`snd_dma.ts`). `clHostRegister` binds the client's
  `clListener` (`cl_frame.ts`); a host with no client leaves it `null`.
- **`SoundCallbacks`** (`src/platform/ports/audio_port.ts`): `sSetCallbacks`
  takes `{ onUnlockAudio, onBlockSound, onUnblockSound }`, all required, or
  null to unbind them. The browser CD/BGM driver (`cd_audio.ts`) installs them
  through `audioPort.setSoundCallbacks`.
  `getHostFrametime` is gone: the listener's `frametime` replaced it (2.8).

**The stub game** (`tests/stub_game_test.js`) is Phase 4's acceptance test. It
boots a dedicated server the way `server/game_server.ts`'s `Host_Init_Server`
does, minus the network and with no `ClientHost`, from a stub `GameModule` and
no `src/games/` code. It loads the `start` map of Icaro's base
(`docs/base-content.md`) with a `progs.dat` it builds in memory (core's field
layout, empty entry points, a `StartFrame` that counts frames) and runs frames.
A second test walks its import graph and fails if it reaches `src/games/`. Its
module:

```js
const stubGame = {
  name: "stub",
  protocolId: "stub",
  progs: {
    headerCrc: STUB_CRC, // not PROGHEADER_CRC: Quake's progs.dat is refused
    initBuiltins: prInitBuiltins, // core's builtin table (pr_cmds.ts)
    initProgsBuiltins: prInitProgsBuiltins,
    checkextensionCvar: null,
  },
  assets: { playerModel: null, landSound: null, splashSound: null },
  defaultCfg: null,
  roomRules: null,
  initCommands() {
    cmdAddCommand("stub_game", () => {});
  },
};
```

`prLoadProgs` rejects a `progs.dat` whose header CRC isn't `progs.headerCrc`,
so the CRC is the game's to choose even though the field layout is core's.

The content files that id's C names in the engine come from the game: the server
reads `GameModule.assets`, and the client and renderer `ClientGame.assets`. If a
game names a `playerModel`, its `worldspawn` must precache it:
`svCreateBaseline` (`sv_main.ts`, as id's `sv_main.c`) looks it up for every
client slot and calls `sysError` if it is missing. The stub names none.

`tests/stub_client_game_test.js` does the same for the client half: it boots the
headless client with a stub `GameModule` and `ClientGame`, runs a map of Icaro's
base, and checks that its import graph reaches nothing in `src/games/`.

### 2.8 Coverage

Where every measured read goes.

| today                                             | replacement                                                                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `cl.time`, `cl.oldtime`                           | `frame.time`, `frame.oldtime` (accessors)                                          |
| `cl.worldmodel`                                   | `RenderWorld.worldmodel` (renderer); `SoundListener.worldmodel` (sound)            |
| `cl.modelPrecache`                                | `RenderWorld.modelPrecache`                                                        |
| `cl.viewent`                                      | `frame.viewent` (accessor: `clClearState` replaces the entity)                     |
| `cl.viewentity`                                   | `frame.viewentity` (renderer); `SoundListener.viewentity` (sound)                  |
| `cl.maxclients`                                   | `frame.maxclients`                                                                 |
| `cl.scores[n].colors`                             | `session.translatePlayerSkin(n, colors)`, plus the renderer's per-slot cache (2.2) |
| `cl.stats[STAT_HEALTH]`, `cl.items`               | `frame.drawviewmodel`                                                              |
| `r_scene.cls`                                     | never read: dropped                                                                |
| `entities`, `static_entities`, `temp_entities`    | `RenderWorld`                                                                      |
| `visedicts`, `getNumVisEdicts`, `setNumVisEdicts` | `frame.visedicts`, `frame.numvisedicts` (get/set over `clState.clNumvisedicts`)    |
| `dlights`, `lightstyle`                           | `frame.dlights`, `frame.lightstyles`                                               |
| `isDedicated`                                     | `Mod_LoadClientAssets()` (5 uses); `Mod_HasUploader()` (6 uses) (2.2, 2.5)         |
| `isConnectedAndSignedOn`, `getRealtime`           | `frame.signon`, `frame.realtime`                                                   |
| `chase_active`                                    | `frame.drawviewmodel`                                                              |
| `v_gamma`, `v_contrast`                           | `frame.v_gamma`, `frame.v_contrast`                                                |
| `vCalcBlend`, `vSetContentsColor`                 | called by the client in `vRenderView` when `renderer.beginView` is non-zero (2.3)  |
| `getSv`, `getSvPlayer`, `svFatPVS`                | `session.setDebugServer(DebugServerView)`                                          |
| `cl` arguments (`rNewMap`, `rWarmupStart`, …)     | `session.newMap(world)`, `session.warmup(frame)`, `renderView(frame)`              |
| `R_SetParticleExternals` (`sv_gravity`, `scene`)  | `frame.sv_gravity`; `scene` stays inside the implementation                        |
| `R_Efrag_SetExternals({ cl })`                    | `R_Efrag_Init(cl)`, typed: see below                                               |
| `r_origin`, `vpn`, `vright`, `vup`, `rFrameCount` | `renderer.feedback`                                                                |
| the renderer's `v_blend` array                    | `frame.vBlend`                                                                     |
| `camera`, `scene` imported by `engine_start.ts`   | returned by `rCreateBrowserRenderer` (2.5)                                        |
| `Mod_SetRendererHooks`                            | `renderer.models` (`ModelUploader`)                                                |
| `sSetCallbacks` `getHostFrametime`                | `SoundListener.frametime`                                                          |

**Efrags stay outside the port.** `gl_refrag.ts` links entities into BSP leaves
for the client (C's `r_efrag.c`); it doesn't reach three and runs with or
without a renderer. The client hands it its state with `R_Efrag_Init`,
typed as `EfragClientState`, a structural view of what it reads:
`{ readonly worldmodel: model_t | null; freeEfrags: Efrag | null }`. The
client passes `cl`, which satisfies it. `freeEfrags` is a list head the efrag
code rewrites, so it must be the client's own object, not a copy.

## 3. Migration

### 3.1 What each Phase 2 step does

Neither 2D nor 2E renames or moves a file; that is 2F.

**2D: renderer behind the port.**

- Add `src/core/draw/render_port.ts` with 2.1 to 2.4, and `createThreeRenderer` in an
  existing renderer module (proposed: a new `src/render/three_renderer.ts` that 2F
  moves).
- The client fills the frame and the sound listener; the renderer and sound read
  only the port types.
- Removes every `r_scene` read, `R_SetScene`, `R_SetViewHooks`,
  `R_Misc_SetCallbacks` (dead; deleted, decision 8), `R_SetParticleExternals`,
  and the `cl` arguments (efrags excepted, 2.8). `R_SetDebugServerHooks`
  stays as the entry point into a `DebugServerView` until the final cut after 2E;
  the renderer calls `fatPVS` through that view, not `svFatPVS` through
  `r_scene`.
- Replaces the game-side renderer imports with calls through the port.
  `vid_dynres.ts` doesn't reach three, but its call moves into
  `renderer.beginFrame`. What stays as a plain import, because it doesn't reach
  three after 2D:
  - `gl_refrag.ts` (efrags are client-side world linking) and `model.ts` (model
    loading);
  - `render.ts` (`r_refdef`, `LERP_*`, `r_lerpmodels`, `r_lerpmove`,
    `R_AddEfrags`, `R_RemoveEfrags`), once 2D cuts its one three edge: it
    re-exports the `r_part.ts` spawners, which callers reach through
    `renderer.particles` instead. `r_origin`, `vpn`, `vright` and `vup` are read
    from `renderer.feedback`;
  - `gl_fog.ts` (`Fog_ParseServerMessage`), once `Fog_SetupFrame` leaves it
    (2.6);
    - `gl_draw.ts`: the `Draw2D` port comes in Phase 3 with the client (decision
      6).
- Moves the texture filter state (`gl_filter_min`, `gl_filter_max`, the `GL_*`
  filter constants) out of `glquake.ts` into a new three-free module, and
  `glUpdateTextureFiltering` behind `Renderer.textureModeChanged()`. That cuts
  the three edge from `gl_draw.ts` and `menu.ts`.
- Makes `Mod_SetRendererHooks` the typed `ModelUploader`, registered by
  `Renderer.init`.
- Replaces `isDedicated` with `Mod_HasUploader()` and `Mod_LoadClientAssets()`
  (2.2), removes the uploader's registration at import, and makes the dedicated
  and headless hosts call `Mod_SetLoadClientAssets(false)`.

**2E: untangle the server.**

- Breaks the 7-file cycle and moves `sv`, `svs` and host timing into owned
  objects.
- Replaces the `SV_*` setters (3.3).
- Moves `Cmd_SetDefaultCfg` to a host-side registration that Phase 4 later fills
  from `GameModule.defaultCfg`. _Proposed_: it can stay as is in Phase 2.

**2F: the moves.**

- Moves the 20 three-importing renderer modules, `three_renderer.ts` and
  `anorm_dots.ts` from `src/core/` to `src/render/`. `tools/layer_graph.js`
  gives `src/render/` its own layer: it may import `core/` and target-neutral
  `platform/`; `core/`, `platform/` and `games/` may not import it, it may not
  import `games/`, and no `server/` file may import it. Only
  `src/app/render_browser.ts` does.
- Renames `server`, `sv_move` and `sv_send` (now in `src/core/server/`) to
  `.ts`. The other server files 2E touched stay `.js` until Phase 3 types them.

### 3.3 The `SV_*` setters

The plan says to replace the three `SV_*_SetCallbacks` with `GameModule` pieces.
What they carry is engine-internal, so they don't fit a game interface.
Per member:

| member                                                                                                 | where it should come from                               |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| `svMove`, `svTestEntityPosition`, `svLinkEdict`, `svPointContents` (`SV_SetCallbacks`)                 | direct import of `world.ts` once the cycle is broken    |
| `svStartSound`                                                                                         | direct import of the server send module                 |
| `prExecuteProgram`, `EDICT_TO_PROG`, `PROG_TO_EDICT`, `NEXT_EDICT`, `edFindFieldOffset`                | the progs module (core)                                 |
| `pfChangeyaw`, `G_FLOAT`, `G_FLOAT_SET` (`SV_Move_SetCallbacks`)                                       | the progs profile's builtins: game (`GameModule.progs`) |
| `vCalcRoll` (`SV_User_SetCallbacks`)                                                                   | direct import of `v_roll.ts`, as `sv_user.ts` does      |
| `svDropClient`, `netGetMessage`, `cbufInsertText`, `cmdExecuteString`, `hostClient`, `set_host_client` | direct imports, or the `ServerContext` 2E owns          |
| `get_key_dest`                                                                                         | a host-level "local game paused" flag the client sets   |

Decided (decision 2): 2E turns these into direct imports plus a `ServerContext`
it owns, and only `SV_Move_SetCallbacks`' QuakeC members move toward
`GameModule.progs`. `SV_SetState`, `NET_SetServerState` and `PR_SetHostError`
go the same way.

## 4. Risks

### 4.1 Hot-path allocation

- **The frame and listener are allocated once.** No method in 2.1 to 2.4 returns
  an object, except the on-demand `readViewBuffers`; `beginView` returns a
  number, and preallocated feedback carries the rest.
- **`DebugServerView.edict(n)`** must return the existing edict, not a wrapper.
  It runs per edict per frame when `r_showbboxes` is set.

### 4.2 C-parity names

Names follow `AGENTS.md` ("Names", under "Compatibility and fidelity"): code,
state objects' fields included, takes TypeScript names that cite their C
originals with `@see`; what players or content see, and file-format and protocol
constants, keep the reference's spelling; and an area not yet renamed keeps its
C names until its own rename PR. So the port has `vBlend` and `rFrameCount`
beside `r_origin`, `vpn` and `drawviewmodel`. The port methods stay thin and
cite the function they call in a comment, as the blocks above do.

### 4.3 Warm-up and fog (#346)

#346 found that three rebuilds render pipelines when a scene-level node's
identity changes, so toggling fog rebuilt every material. The fix keeps one
`FogExp2` and one fog node, with density 0 when fog is off, and the warm-up
calls `rSetupFog(scene, fog)` (then `Fog_SetupFrame`) before `compileAsync` so
the compiled pipelines match the first frame. The interfaces must keep both:

- **Fields that feed scene-level nodes change values, never identity.**
  `frame.fog.color` is one `Float32Array` for the client's lifetime and
  `density` is a number; the renderer copies them into its existing fog uniform.
  The same holds for `vBlend`, `v_gamma` and `v_contrast`, which feed
  post-processing uniforms.
- **The warm-up receives the first frame's state.** `session.warmup(frame)` runs
  after `newMap`, after the worldspawn fog keys are parsed, so `frame.fog`
  already holds the map's fog. The client must fill `frame.fog` (and the view
  fields the warm-up camera uses) before calling it, which is the order
  `cl_parse.ts` has.
- **Risk:** if 2D fills `frame.fog` only in `vRenderView`, the warm-up sees
  last map's fog and #346's rebuild returns on the first frame. 2D's browser
  check should load a map with fog after one without, and compare warm-up and
  first-frame pipeline counts.

### 4.4 What 2D can and can't achieve without moves

- **Can:** no game, app or server file reaches a three-importing module except
  through the port, and `main.js` through `createThreeRenderer`. Reviewable
  during 2D (paths as they were then) with
  `rg -n "core/(gl_|render\.|r_part|glquake)" src/games server main.js`:
  expected, only imports of `gl_draw.js`, `gl_refrag.js`, `gl_model.js`,
  `gl_fog.js` and `render.js` remain (3.1 says why each no longer reaches
  three), plus `src/app/render_browser.ts`. No new CI check.
- **Can't:** three still lives in `src/core/` until 2F creates `src/render/`.
  The layer checker sees no change from 2D. (2F has since moved it.)

### 4.5 Behaviour changes

- The headless host without a renderer (2.5, decision 4): no `rInit`,
  `rNewMap`, warm-up, draw-data model work or client assets (2.2). View
  computation (`vCalcRefdef`) and the sound listener stay exactly as today,
  because `vRenderView` is still skipped and the listener vectors stay zero.
- `vSetContentsColor` and `vCalcBlend` moving from inside `rSetupFrame` to
  `vRenderView` (2.3, step 3). The `r_norefresh` and no-world gating is kept,
  and `rPushDlights` still runs on refused frames; their order against
  `rAnimateLight` and the frame counter changes, and `timerefresh` no longer
  calls them.
- `drawviewmodel` computed by the client (decision 7).

Each must be noted in the 2D PR body and checked: render bench checksums,
headless tests, and a browser check of the viewmodel under invisibility and
death, underwater tint, and chase cam.

## 6. Decisions (2026-12-01)

The user answered the open questions of the first draft on 2026-12-01, agreeing
with each recommendation below. The sections above are written to match.

1. **Worker boundary: not in Phase 2.** The frame stays bound by reference
   (2.1). A flat, transferable layout is revisited in Phase 5, and only if
   profiling shows the main thread is the bottleneck on low-end devices.
2. **`SV_*` setters: direct imports plus a 2E-owned `ServerContext`** (3.3).
   Only the QuakeC members go to the progs profile (`GameModule.progs`).
3. **Fog state stays in a three-free `gl_fog.ts`** (2.6). Moving it into
   `view.ts` is a Phase 3 job.
4. **The headless host passes `null`** (2.5). `vRenderView` stays skipped, the
   sound listener stays zero, and with no renderer the host loads neither draw
   data nor client assets (2.2), which settles the `isDedicated` split.
5. **Renderer-private entity fields stay in Phase 2.** Phase 3 moves them to one
   opaque `rdata` slot on `Entity`. No `WeakMap`.
6. **The `Draw2D` port comes in Phase 3**, with the client. `gl_draw.ts` stays a
   plain import in Phase 2 (3.1).
7. **`drawviewmodel` is computed client-side.** 2D's browser check covers the
   viewmodel under invisibility and death, the underwater tint and chase cam
   (4.5).
8. **2D deletes `R_Misc_SetCallbacks`**, which has no caller.
