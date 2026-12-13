# Stage 6: contracts

Four boundaries: a scene a three.js backend can draw without Quake structs, a
game that registers itself, a UI that can be DOM or Quake 2D, and an audio
output port with WebAudio in `platform/browser`. This note is the interfaces. It
does not add them.

Think and touch are not installed here. Stage 7 owns that API and adds the hook
compose calls.

## The problem

`src/core/draw/render_port.ts` is the renderer's view of a frame, and it is
shaped like Quake. It imports `MSurface`, `AliasHdr` and `Model`
(`render_port.ts:10`) and hands the renderer the client's entity list
(`render_port.ts:104-109`). The only implementation,
`src/render/three_renderer.ts`, walks the BSP itself
(`rRecursiveWorldNode`, `gl_rsurf.ts:218`) and caches meshes on core's `Entity`
(`render_port.ts:168-171`). The same file holds the mixer's `SoundListener`
(`render_port.ts:384-393`). `src/core/draw/r_bind.ts` holds what `Renderer.bind`
stored, plus a live view of the local server (`r_bind.ts:67-85`).

Games are a fixed table (`src/app/games.ts:17-20`), with the client halves in
`client_games.ts`. Sound is WebAudio inside `src/core/sound/snd_dma.ts`
(`snd_dma.ts:3-4`). Menus are Quake 2D, mirrored into DOM for screen readers
(`src/platform/browser/a11y_mirror.ts:1-10`).

## Rendering

### Layers

| Layer       | Where                                                | Imports three | Reads Quake structs                                      |
| ----------- | ---------------------------------------------------- | ------------- | -------------------------------------------------------- |
| Front-end   | `src/render/frontend/`                               | no            | yes: `MSurface`, `mnode`, `Entity`, `AliasHdr`, `refdef` |
| Backend     | `src/render/` (the rest)                             | yes           | no; it draws `fx/` particles (below)                     |
| Port        | `src/core/draw/scene_port.ts`                        | no            | no: numbers, typed arrays, records                       |
| Client port | `src/core/draw/view_port.ts` (from `render_port.ts`) | no            | yes: it is what the client fills                         |

The client keeps calling a port in core with today's methods (`beginView`,
`renderView`, `endFrame`, `draw2D`). The front-end implements it. It turns a
`RenderFrame` into tables and calls `Scene`, which the backend implements. By
then the freeze has replaced the per-file layer table with folder rules; this
stage adds two: the front-end may not import `three` or the backend, and the
backend may not import `core/model/`, `core/client/` or the front-end. One edge
into `fx/` is allowed: `render/particles/` imports `part_script.ts`,
`part_decal.ts` and `part_type.ts` to draw scripted particles and decals. Their
look is per-effect state (pictures, blend, beams, runs), which a table would
copy per particle per frame. It may not import `part_surface.ts`, which runs
only inside `fx.step`. The folder rules check direct imports only: these `fx/`
modules read models and client state themselves. `gl_materials.ts` takes
its blend types from `part_type.ts` over the same edge.

### Visibility runs in the front-end

The backend never sees a leaf or a node. The front-end does everything today's
world walk does:

- finds the view leaf (`beginView`, `gl_rmain.ts:312`) and marks the PVS
  (`rMarkLeaves`, `gl_rsurf.ts:656`);
- walks the BSP with frustum culling (`gl_rsurf.ts:218-357`) and collects water
  and sky surfaces;
- appends each visible leaf's static entities to the visedicts
  (`gl_rsurf.ts:250-258`), before it fills the instance table;
- marks dynamic lights on surfaces, computes alias light, and builds the changed
  lightmap texels;
- notes that sky was seen, for the next frame's skyroom;
- culls brush and alias entities.

The backend receives `surfaceVisible`, one byte per surface, set from the PVS as
`rSetWorldBatchVisibility` does today (`gl_world_meshes.ts:770`), plus the water
and sky surface index lists. In WebXR the walk needs the headset: the front-end fills
the view record, then `Scene.readHeadPose` gives this frame's eye frusta for
culling and the head origin for the next frame's leaf, as `rSetupXRFrustum`
(`gl_frustum.ts:96`) and `rBeginView` (`gl_rmain.ts:312`) do now.

### Handles and lifetimes

A handle is a non-negative integer; `-1` is none. Creating and disposing may
allocate. Drawing does not, except on first use: a new entity `key`, or a new or
resized render target.

```ts
export interface TextureDesc {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array; // RGBA, width * height * 4
  readonly mipmap: boolean;
}

export interface PalettedDesc {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array; // palette indexes, width * height
  readonly mipmap: boolean;
  readonly alpha: boolean;
  readonly splitFullbright: boolean;
  readonly keepBase: boolean;
  readonly fence: boolean;
}

/** One model's streams, decoded by the front-end. */
export interface AliasMeshDesc {
  readonly kind: "mdl" | "skeletal";
  readonly numVerts: number;
  readonly numPoses: number;
  readonly numJoints: number; // 0 for an .mdl
  readonly indices: Uint32Array; // triangle list
  readonly uv: Float32Array; // 2 per vertex
  /** 3 per vertex: every pose of an .mdl, or a skeletal bind pose. */
  readonly position: Float32Array;
  readonly normal: Float32Array; // as position
  readonly joints: Uint16Array | null; // 4 per vertex
  readonly weights: Float32Array | null; // 4 per vertex
  /** Skin matrices, numPoses * numJoints * 12 floats. */
  readonly poses: Float32Array | null;
  readonly cullCenter: Float32Array; // 3
  readonly cullRadius: number;
}

export interface SceneResources {
  /** RGBA pixels. */
  createTexture(desc: TextureDesc): number;
  /**
   * 8-bit paletted pixels plus today's upload flags (mipmap, alpha,
   * splitFullbright, keepBase, fence). One handle names the base texture and
   * its fullbright layer, if it has one.
   */
  createPalettedTexture(desc: PalettedDesc): number;
  /** Replaces the contents, and maybe the size. The handle stays valid. */
  replaceTexture(handle: number, desc: TextureDesc | PalettedDesc): void;
  /** External replacement images, fetched and applied later. */
  loadExternalTexture(
    handle: number,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  loadExternalSkin(handle: number, name: string): void;
  /** Six faces in cube order; a null face is black. */
  createCubeTexture(size: number, faces: (Uint8Array | null)[]): number;
  disposeTexture(handle: number): void;

  createAliasMesh(desc: AliasMeshDesc): number;
  disposeMesh(handle: number): void;

  /** Every brush surface of the map, once. Replaces the previous world. */
  loadWorld(world: WorldDesc): void;
  clearWorld(): void;
  setSkyLayers(solid: number, alpha: number): void;
  setSkyBox(cube: number): void;
  textureModeChanged(): void;
}
```

- **Fullbright** pairing is inside the handle, so an external image that adds a
  glow layer later needs no table rewrite, and core disposes one thing. This
  replaces `GpuTexture._fullbright` and `dispose()` (`render_port.ts:184-188`):
  `Texture` and the model headers store numbers, and `modClearAll` calls
  `disposeTexture`.
- **2D pages** keep their own ids (`D2DTexture.id`, `draw2d.ts`). They are core
  data with pixels and a version, which the backend uploads when it draws them.
  The 2D batches and the client program's polygon runs name pages, not scene
  handles.
- **Render targets** are 2D pages with `target` set, made by
  `d2dCreateTargetImage(width, height, format, nearest)` (`draw2d.ts:301`).
  `ViewRecord.viewtarget` is that page id, or `-1`. The backend creates the GPU
  target on first use (`rTargetFor`, `gl_draw2d.ts:212`) and disposes it when the
  page is released. There is no second create call.
- **Skybox**: the front-end resolves the name, fetches and checks the six images
  (`skyLoadSkyBoxFaces`, `gl_sky.ts:80`), orders them by `cubemapOrder`, and
  calls `createCubeTexture` then `setSkyBox`. A stale load is dropped as
  today.
- **Disposal**: `disposeTexture` and `disposeMesh` at model clear; `clearWorld`
  on leaving a map, which also empties the backend's per-instance cache;
  `Scene.dispose` frees everything left. `Renderer.shutdown` is a no-op today
  (`three_renderer.ts:157-160`), so this adds a call and no pixels.

### The world, written at map load

`WorldDesc` covers the world model and every precached brush model (ammo boxes
are their own `.bsp`), as `glBuildLightmaps` does:

```ts
export interface WorldDesc {
  readonly numVerts: number; // triangle list
  readonly numSurfaces: number;
  readonly numModels: number; // brush models
  readonly numMaterials: number;
  readonly numPages: number; // lightmap pages
  readonly position: Float32Array; // 3 per vertex
  readonly normal: Float32Array; // 3 per vertex
  readonly uv: Float32Array; // 2 per vertex
  readonly lmUv: Float32Array; // 2 per vertex
  readonly lmStyles: Uint8Array; // 4 per vertex
  readonly firstVertex: Int32Array; // per surface, as are the next five
  readonly vertexCount: Int32Array;
  readonly material: Int32Array;
  readonly lmPage: Int32Array; // -1 none
  readonly flags: Uint8Array; // sky, water, underwater, fence
  readonly order: Int32Array; // first leaf, then index: today's batch sort
  readonly modelFirstSurface: Int32Array; // per brush model
  readonly modelSurfaceCount: Int32Array;
  readonly materialTexture: Int32Array; // handle per material
  /**
   * The map's 1 to 3 light style planes: 256 x 256 x 4 bytes per page, page
   * after page. The front-end owns and keeps writing these and dlightPlane.
   */
  readonly stylePlanes: readonly Uint8Array[];
  readonly dlightPlane: Uint8Array; // laid out as a style plane
}
```

Warp polygons from
`subdivideSurface` and the sky polygons are vertices in the same stream. The
backend batches: it builds its batches once, at `loadWorld`, from `material`,
`lmPage`, `flags` and `order`, and each frame they read only `surfaceVisible`,
as `three_batched_mesh.ts` and `rSetWorldBatchVisibility` do today. The water,
sky and mirror passes read their own lists.

### Tables written each view

The backend allocates `Scene.tables`: once when it is created (compose passes it
the particle limit), and at `loadWorld` for the arrays sized by the map. The one
exception is `polys`, which is core's list (`scene_poly.ts:49`); `tables.polys`
refers to it. The front-end writes every other table, except that the client
program's builtins write `polys` and `fx.step` fills `particles`, which the
front-end passes to it (`fx/` cannot import `render/`). The backend only reads
them, during `draw`, and clears the dirty marks it has uploaded. They stay
valid until the next fill, which `readViewBuffers` relies on.

| Table        | Fields                                                                                      | Capacity                                   | Written                          |
| ------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------- |
| `view`       | the `ViewRecord` below                                                                      | 1, reused                                  | every pass                       |
| `visibility` | `surfaceVisible` bytes; `water`, `sky`, `mirror` index lists and counts                     | surface count, sized at `loadWorld`        | every pass                       |
| `materials`  | current and alternate texture handle                                                        | material count, sized at `loadWorld`       | once a view, for animation       |
| `lightmaps`  | dirty rectangle (4 ints) and dirty plane bits per page                                      | page count, sized at `loadWorld`           | when a dlight or a stain changes |
| `styles`     | light style values, `Int32Array`                                                            | 256 (`dLightStyleValue`, `glquake.ts:191`) | once a view                      |
| `instances`  | see below; `count`                                                                          | `MAX_VISEDICTS` + 2 (weapon, mirror body)  | every pass                       |
| `bones`      | 12 floats per joint, for poses a client program built                                       | 8192 joints                                | every pass                       |
| `coronas`    | origin, radius, colour; `count`                                                             | `MAX_DLIGHTS`                              | every pass                       |
| `polys`      | today's `ScenePolyList`: `pos`, `uv`, `color`, runs of page, blend, two-sided, start, count | 16384 verts, 64 runs                       | by the client program's builtins |
| `particles`  | `ParticlePools`: legacy position and colour                                                 | the particle limit                         | by `fx.step` (see Particles)     |
| `lines`      | debug box segments and colours; `count`                                                     | grows only when a debug view needs it      | while `r_showbboxes` is on       |

The `bones` pool is new: today each entity owns its matrices
(`Entity.skelBones`). It holds 8192 joints (98304 floats, 384 KiB): 8 poses of
`SKEL_MAX_JOINTS` (1024), or 64 of 128 joints. Each fill hands out
`boneOffset`, a float offset, from the start of the pool; a pose that does not
fit warns once and draws from the mesh's poses (`boneOffset` -1). That is a new
limit players can see: past it, a program-posed model draws unposed.

```ts
/** Arrays without readonly are reallocated at loadWorld (lines: on growth). */
export interface SceneTables {
  readonly view: ViewRecord;
  surfaceVisible: Uint8Array;
  readonly water: SurfaceList;
  readonly sky: SurfaceList;
  readonly mirror: SurfaceList; // world surfaces on view.mirrorPlane
  materialTexture: Int32Array; // current handle per material
  materialAlternate: Int32Array;
  lightmapRects: Int32Array; // 4 per page
  lightmapDirty: Uint8Array; // plane bits per page
  readonly styles: Int32Array; // 256
  readonly instances: InstanceTable;
  readonly bones: Float32Array;
  readonly coronas: CoronaList;
  readonly polys: ScenePolyList; // core/draw/scene_poly.ts
  readonly particles: ParticlePools;
  readonly lines: LineList;
}

export interface SurfaceList {
  index: Int32Array; // surface count long
  count: number;
}

export interface CoronaList {
  readonly origin: Float32Array; // 3 per entry
  readonly radius: Float32Array;
  readonly color: Float32Array; // 3 per entry
  count: number;
}

export interface LineList {
  position: Float32Array; // 6 per segment
  color: Float32Array; // 3 per segment
  count: number;
  /** The backend grows both arrays to hold n segments. */
  reserve(n: number): void;
}

/** Parallel columns, MAX_VISEDICTS + 2 rows. */
export interface InstanceTable {
  count: number;
  readonly kind: Uint8Array; // alias, skeletal, sprite, brush
  /** viewmodel, shadow, fullbright, mirror only, alternate animation */
  readonly flags: Uint8Array;
  readonly key: Int32Array; // stable cache id, from 1
  readonly label: Int32Array; // cl.entities index for readViewBuffers, 0 none
  readonly mesh: Int32Array;
  readonly skin: Int32Array;
  readonly firstSurface: Int32Array; // brush
  readonly surfaceCount: Int32Array; // brush
  readonly origin: Float32Array; // 3 per row
  readonly angles: Float32Array; // 3 per row
  readonly scale: Float32Array;
  readonly alpha: Float32Array;
  readonly pose1: Int32Array;
  readonly pose2: Int32Array;
  readonly blend: Float32Array;
  readonly boneOffset: Int32Array; // into bones, -1 to use the mesh's poses
  readonly light: Float32Array; // rgb per row
  readonly shadeVector: Float32Array; // 3 per row
  readonly shadowSpot: Float32Array; // 3 per row
  readonly right: Float32Array; // sprite, 3 per row
  readonly up: Float32Array; // sprite, 3 per row
  readonly extents: Float32Array; // sprite, 4 per row
}
```

```ts
/** Legacy particles. Allocated once, at the particle limit. */
export interface ParticlePools {
  readonly position: Float32Array; // 3 per particle
  readonly color: Uint8Array; // rgba per particle
  count: number;
}
```

Scripted particles and decals are not in the port (see Layers).

**Alias lerp** is `pose1`, `pose2`, `blend`. `rSetupAliasFrame`
(`gl_mesh.ts:649`) and `rSetupEntityTransform` (`gl_mesh.ts:771`) move to the
front-end and write the columns; `r_lerpmodels 0` still writes `blend` 1
(`gl_mesh.ts:1235`). **Player and custom skins** are built in the front-end from
paletted pixels and written with `replaceTexture` to a handle per player.

**The entity cache.** The backend keeps its meshes and materials in an array
indexed by `key`, instead of on `Entity`. The front-end assigns
`entity.renderKey` the first time it draws an entity and keeps the list of
owners. Keys are dense from 1 and not reused within a map, so the cache grows
only when an entity is first drawn. At a new map the front-end zeroes the keys
and the backend drops the cache, which is what `_entityMeshCacheOwners` does now
(`gl_rmain.ts:924`, `2265`). The label is looked up once, when the key is
assigned. `EntitySlots` goes.

**The viewmodel.** An entity with `EFLAGS_VIEWMODEL` gets the flag whether or
not `drawviewmodel` is set; `cl.viewent` gets it only when it is
(`gl_rmain.ts:795-833`). `r_drawviewmodel` and `r_drawentities` gate both in
the front-end. In WebXR the backend pins flagged instances to the controller.

### Passes and multiple views

```ts
export interface ViewRecord {
  readonly vrect: Int32Array; // x, y, width, height
  vrectScale: number;
  readonly origin: Float32Array; // 3
  readonly angles: Float32Array; // 3
  fovX: number; // with the r_waterwarp 2 wobble already applied
  fovY: number;
  drawworld: boolean;
  /** Screen views already drawn this frame. 0 clears colour. */
  viewsdrawn: number;
  /** A 2D target page id, or -1 for the screen. */
  viewtarget: number;
  skyMask: boolean; // a skyroom pass is under this one
  signon: boolean;
  readonly mirrorPlane: Float32Array; // 4
  readonly vrbaseangles: Float32Array; // 3
  readonly vrbaseorigin: Float32Array; // 3
  vrbaseknown: boolean;
  readonly vBlend: Float32Array; // 4
  gamma: number;
  contrast: number;
  forceunderwater: boolean;
  time: number; // cl.time: screen warp
  waterTime: number; // host realtime: water surface warp
  fogDensity: number; // 0 = off
  readonly fogColor: Float32Array; // 4
  skyfog: number;
}

export type ScenePass = "skyroom" | "view";

export interface Scene {
  readonly resources: SceneResources;
  /** Allocated by the backend; see Tables written each view. */
  readonly tables: SceneTables;
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /** Draws the tables now, as one pass: "skyroom" or "view". */
  draw(pass: ScenePass): void;
  /** Warp, then gamma, on the last view if it has not been presented. */
  present(): void;
  draw2D(): void;
  warmup(): void;
  whenWarm(callback: () => void): void;
  cancelWarmup(): void;
  readViewBuffers(width: number, height: number): Promise<ViewBuffers> | null;
    /**
   * WebXR: poses the rig from tables.view, then writes this frame's eye frusta
   * and the head origin they give, which the next frame's view leaf uses.
   * frusta: per eye, 4 planes of normal x, y, z and dist, in world units (32
   * floats for 2 eyes). origin: 3 floats. Returns the eye count, 0 outside XR.
   */
  readHeadPose(origin: Float32Array, frusta: Float32Array): number;
  dispose(): void;
}
```

**Each `renderscene` draws at once; there is no view queue.** `csqcViewRender`
calls the renderer as it is called (`cl_csqc_view.ts:467-505`), and QSS's
`PF_cl_renderscene` calls `R_RenderView` in place
(`Quake/pr_ext.c:7200-7222`, Quakespasm-Spiked `4c0c55f`). Deferring would need
a copy of every table per view, for up to `CSQC_MAX_SCENES` (4,
`cl_csqc_view.ts:234`) plus `CSQC_MAX_TARGET_SCENES` (4, `cl_csqc_view.ts:236`):

- `clearscene` resets the entity list and the polygons between views
  (`cl_csqc_view.ts:351-353`);
- viewmodel entities are moved into the world and put back around the one draw
  (`cl_csqc_view.ts:492-494`);
- 2D drawn before a later view is flushed under it, and the earlier view is
  warped and corrected first (`three_renderer.ts:140-147`);
- a view into a target can be sampled by what is drawn next.

WebXR has one view: the front-end returns before filling a later view or a
target view, as `three_renderer.ts:131` and `142` do today.

So one frame is: fill, `draw`, fill, `draw`, …, `present`. A skyroom view is its
own fill and pass before the main one (`rRenderSkyRoom`, `gl_rmain.ts:1876`),
because it needs its own visibility. The mirror reuses the main pass's scene
(`rMirror`, `gl_rmain.ts:2105`), so it needs only `tables.mirror` and `view.mirrorPlane`.

The reference for one view is Ironwail `R_RenderView` (`Quake/gl_rmain.c:2037`,
`d5979e2`), which calls `R_SetupView` (`gl_rmain.c:965`) and then the scene.

### Where each effect lives

| Effect                 | Front-end writes                                   | Backend does                                         |
| ---------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| Lightstyles            | `styles`                                           | shader uniforms and per-vertex `lmStyles`; no upload |
| Dynamic lights, stains | CPU lightmap texels and dirty rects                | uploads the rects (`rUploadLightmapRect`)            |
| Water warp             | `view.waterTime`, water list                       | vertex warp                                          |
| Screen warp, gamma     | `forceunderwater`, `time`, `gamma`, `contrast`     | `present`, or before the next view (`finishView`)    |
| `vBlend`               | `view.vBlend`                                      | at the end of a screen pass that draws the world     |
| Sky                    | sky list, `materials`, skycamera as a skyroom pass | layers, skybox, skyroom mask                         |
| VR                     | `vrbase*`; leaf and culling from the head pose     | camera and rig, eye views, HUD quad                  |
| `r_showtris`           |                                                    | reads the cvar, redraws its scene                    |
| `r_showbboxes`         | `lines`, from `DebugServerView`                    | draws the lines                                      |

Render cvars are not Quake structs: each side reads the ones it uses.

**`r_showbboxes`** works after every renderer PR. Stages run in order, so stage 4
has already stopped the client reading `sv`, and keeping the boxes fed (a
message, or a debug view over the Worker link) is its job. The renderer PR that
moves the box building out of `gl_rdebug.ts` puts it in the front-end, reading
whatever stage 4 left; the backend only gets `tables.lines`.

### Particles

Today the legacy pool, its spawners and its physics are in
`src/render/r_part.ts`, which imports three, and the physics runs inside the draw
(`rDrawParticles`, `r_part.ts:840`). The scripted pool is in
`core/client/part_script.ts` and is also stepped from the draw
(`rDrawScriptParticles`, `r_part_script.ts:870`).

| Moves to `fx/` (no three)                                                | Stays in `render/particles/`                 |
| ------------------------------------------------------------------------ | -------------------------------------------- |
| the legacy pool, `allocParticle`, the limit, `MAX_PARTICLES`             | the instanced sprite, textures and material  |
| spawners (`r_part.ts:409-792`), pointfile (`r_part.ts:328-407`), `clear` | upload of the live range                     |
| the physics loop, and `anorm_dots.ts`                                    | scripted particle and decal quads (`layOut`) |
| `part_script.ts`, `part_surface.ts`, `part_decal.ts`, weather            | pictures and blend modes                     |

The client may not import `fx/` (`server|client < ui|fx < render`), so the
interfaces stay on the consumer's side, in `core/client/`: `ParticleSink`, plus
the scripted-effect calls that `cl_main.ts`, `cl_parse.ts`, `cl_csqc_fx.ts` and
`games/shared/cl_tent.ts` make into `part_script.ts` today. `fx/` implements
them and compose passes them in; `cl_frame.ts` calls that instead of
`renderer.particles`. The front-end calls `fx.step(time, oldtime, gravity, tables.particles)` once,
at the frame's first screen view, as now: not for a later view, a target view or
a skyroom. The legacy step writes each live particle's position and colour into
preallocated arrays before it advances it, which keeps the drawn positions the
pre-step ones. The scripted step runs its surface emitters with the frame count
and view origin passed in, and is drawn after stepping, as now. The backend reads
the legacy pool through `tables.particles` and the scripted one from `fx/`.

The adaptive cap (`r_part_cap.ts`) moves to `fx/` too. It paces itself with
`vid_dynres.ts`'s controller, so the pure part (`dynresNewState`,
`dynresSample`, `dynresHeld` and what they use) moves to `core/common/`, and the
front-end passes the cap `hold` and whether the device is touch-primary.

The server's particle builtins are not part of this: the path-map PR puts them in
`src/server/builtins/particles.ts`.

### Replacing render_port.ts and r_bind.ts

Stage 2 removes `r_bind`, so by stage 6 its contents are whatever that left:
arguments compose passes to the renderer. They end up on the front-end.

The last renderer PR deletes `render_port.ts`. What the client still calls or
fills moves to `src/core/draw/view_port.ts`, which the front-end implements and
the backend never imports: `Renderer`, `RenderSession`, `RenderFeedback`,
`RenderFrame`, `RenderWorld`, `RefDef`, `LightStyle`, `RenderFog`,
`ModelUploader` (returning handles), and whatever stage 4 leaves of
`DebugServerView` and `DebugEdict`.
`ViewBuffers` moves to `scene_port.ts`.

| Today                                                                                                                                                                                          | Replacement                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `RefDef`                                                                                                                                                                                       | `view.vrect`, `vrectScale`, `origin`, `angles`, `fovX`, `fovY`                                                            |
| `LightStyle`                                                                                                                                                                                   | front-end input; `tables.styles` carries the values                                                                       |
| `RenderFog`                                                                                                                                                                                    | `view.fogDensity`, `fogColor`, `skyfog`                                                                                   |
| `RenderFrame.time`, `oldtime`                                                                                                                                                                  | `view.time`; both are passed to `fx.step`                                                                                 |
| `RenderFrame.realtime`                                                                                                                                                                         | `view.waterTime` (`gl_surf_anim.ts:40`)                                                                                   |
| `RenderFrame.frametime`                                                                                                                                                                        | the mixer's listener (Audio), and dlight decay in the client                                                              |
| `refdef`, `drawworld`, `viewsdrawn`, `viewtarget`                                                                                                                                              | `ViewRecord`                                                                                                              |
| `viewentity`, `maxclients`                                                                                                                                                                     | front-end only (skins, cheat locks, mirror body)                                                                          |
| `forceunderwater`                                                                                                                                                                              | `view.forceunderwater`                                                                                                    |
| `viewent`, `drawviewmodel`                                                                                                                                                                     | the viewmodel instance                                                                                                    |
| `signon`                                                                                                                                                                                       | `view.signon`, which the front-end writes in `endFrame` too (it runs on frames with no view); software emulation reads it |
| `sv_gravity`                                                                                                                                                                                   | argument of `fx.step`                                                                                                     |
| `skycamera`, `skyspin`, `skycameraon`                                                                                                                                                          | the skyroom pass the front-end builds                                                                                     |
| `vrbaseangles`, `vrbaseorigin`, `vrbaseknown`, `vBlend`                                                                                                                                        | `ViewRecord`                                                                                                              |
| `v_gamma`, `v_contrast`                                                                                                                                                                        | `view.gamma`, `view.contrast`                                                                                             |
| `visedicts`, `numvisedicts`                                                                                                                                                                    | `tables.instances`                                                                                                        |
| `dlights`                                                                                                                                                                                      | lightmap texels, instance `light`, `tables.coronas`                                                                       |
| `lightstyles`, `fog`                                                                                                                                                                           | `tables.styles`, fog fields                                                                                               |
| `RenderWorld.worldmodel`, `modelPrecache`                                                                                                                                                      | `loadWorld`, `createAliasMesh`                                                                                            |
| `RenderWorld.entities`, `staticEntities`, `tempEntities`                                                                                                                                       | front-end input; labels and render keys                                                                                   |
| `DebugEdict`, `DebugServerView` (`active`, `numEdicts`, `edict`, `player`, `model`, `fatPVS`)                                                                                                  | what stage 4 leaves of them; read by the front-end only, fills `tables.lines`                                             |
| `GpuTextureSlots`, `GpuTexture`                                                                                                                                                                | texture handles                                                                                                           |
| `EntitySlots`                                                                                                                                                                                  | `renderKey` and the backend's cache                                                                                       |
| `ModelUploader.initCvars`                                                                                                                                                                      | front-end init; upload cvars in the backend's                                                                             |
| `loadTexture`, `loadSpriteRGBA`                                                                                                                                                                | `createPalettedTexture`, `createTexture`                                                                                  |
| `unregisterTexture`                                                                                                                                                                            | `disposeTexture`                                                                                                          |
| `createFallbackTexture`                                                                                                                                                                        | front-end: `createTexture` of the checkerboard                                                                            |
| `loadExternalTexture`, `loadExternalSkin`                                                                                                                                                      | the same names on `SceneResources`, taking handles                                                                        |
| `subdivideSurface`, `polyForUnlitSurface`                                                                                                                                                      | front-end, vertices in `WorldDesc`                                                                                        |
| `makeAliasModelDisplayLists`, `loadSkelModel`                                                                                                                                                  | front-end builds the streams, `createAliasMesh`                                                                           |
| `loadMD5MeshModel`                                                                                                                                                                             | front-end parses (returns `AliasHdr`), then `createAliasMesh`                                                             |
| `initSky`                                                                                                                                                                                      | front-end splits the layers, `setSkyLayers`                                                                               |
| `checkAnisotropy`                                                                                                                                                                              | backend, at `textureModeChanged`                                                                                          |
| `novis`, `fullbright`, `nolerpList`, `noshadowList`                                                                                                                                            | front-end, which still implements `ModelUploader` for the model loader                                                    |
| `RenderSession.newMap`                                                                                                                                                                         | front-end: `loadWorld`, new render keys                                                                                   |
| `clearMemory`                                                                                                                                                                                  | `clearWorld`                                                                                                              |
| `warmup(frame)`                                                                                                                                                                                | front-end fills the first view, fog included, then `Scene.warmup`                                                         |
| `whenWarm`, `cancelWarmup`                                                                                                                                                                     | `Scene.whenWarm`, `Scene.cancelWarmup`                                                                                    |
| `translatePlayerSkin`                                                                                                                                                                          | front-end rebuilds the pixels, `replaceTexture`                                                                           |
| `loadSkyBox`                                                                                                                                                                                   | front-end, `createCubeTexture`, `setSkyBox`                                                                               |
| `setDebugServer`                                                                                                                                                                               | front-end                                                                                                                 |
| `ParticleSink` (`runParticleEffect`, `rocketTrail`, `entityParticles`, `particleExplosion`, `particleExplosion2`, `blobExplosion`, `lavaSplash`, `teleportSplash`, `particleWeather`, `clear`) | the same methods, interface in `core/client/`, implemented by `fx/`                                                       |
| `RenderFeedback.rOrigin`, `vpn`, `vright`, `vup`, `rFrameCount`                                                                                                                                | front-end (`rOrigin` from `readHeadPose` in XR)                                                                           |
| `gpuStatus`, `gpuSamples`, `gpuTotalMs`                                                                                                                                                        | front-end getters over `Scene` getters                                                                                    |
| `ViewBuffers`, `Renderer.readViewBuffers`                                                                                                                                                      | `Scene.readViewBuffers`, labels from the instance table                                                                   |
| `Renderer.bind`                                                                                                                                                                                | the front-end's constructor arguments                                                                                     |
| `Renderer.init`                                                                                                                                                                                | backend init, then front-end init                                                                                         |
| `Renderer.models`, `session`, `particles`, `feedback`                                                                                                                                          | front-end, front-end, `fx/`, front-end                                                                                    |
| `beginView`                                                                                                                                                                                    | front-end; draws nothing                                                                                                  |
| `beginFrame`                                                                                                                                                                                   | front-end quality and particle limit, then `Scene.beginFrame` (dynamic resolution, GPU timer)                             |
| `renderView`                                                                                                                                                                                   | front-end fill and `Scene.draw`                                                                                           |
| `endFrame`                                                                                                                                                                                     | `Scene.present`                                                                                                           |
| `draw2D`                                                                                                                                                                                       | `Scene.draw2D`, reading the `draw2d.ts` list (16383 quads, 512 batches, `draw2d.ts:25-28`)                                |
| `textureModeChanged`, `shutdown`                                                                                                                                                               | `resources.textureModeChanged`, `Scene.dispose`                                                                           |
| `SoundListener`                                                                                                                                                                                | `core/sound/sound_listener.ts` (PR 6); not a renderer type                                                                |
| `rBound.rFrame`, `rBound.rWorld`, `rBindScene`                                                                                                                                                 | front-end constructor arguments                                                                                           |
| `rBound.rDebugserver`, `rSetDebugServer`                                                                                                                                                       | front-end field and `setDebugServer`                                                                                      |
| `DebugServerHooks` (`getSv`, `getSvPlayer`, `svFatPVS`), `rSetDebugServerHooks`                                                                                                                | gone by stage 4: the client no longer reads `sv`                                                                          |
| `createThreeRenderer().camera`, `scene`                                                                                                                                                        | unchanged: compose hands them to WebXR                                                                                    |

## Games

`GameModule` (`src/core/game/game_module.ts:119`) is the server half.
`ClientGame` (`game_module.ts:384`) is the client half. A game registers both,
from compose, never from a module body.

```ts
export interface RegisteredGame {
  readonly module: GameModule;
  /** Null on a dedicated server, which imports no client module. */
  readonly client: ClientGame | null;
    /** What the agent harness knows about this game, or null. */
  readonly agent: AgentGame | null;
  // Stage 7 adds: install?(api: EntityGame): void
}

export interface GameRegistry {
  /** Throws on a second game with the same module.name. */
  registerGame(game: RegisteredGame): void;
  /**
   * The game called name, or DEFAULT_GAME when name is null; warns and gives
   * the default for a name nobody registered.
   */
  chooseGame(name: string | null): RegisteredGame;
}
```

The order, and who calls what:

1. `productsSet` (`src/app/main.ts:24`), before any URL or pak code.
2. Compose creates the registry and calls `registerGame` for **every** game the
   build ships. Nothing is chosen yet.
3. Compose calls `comSetContent` with the content's rules
   (`engine_start.ts:330`), then `comInitArgv` (`engine_start.ts:331`).
4. The entry point mounts the paks and game directories.
5. It calls `chooseGame(comGameModuleName())`, which is today's
   `contentGame.choose()` (`engine_start.ts:412`). The name is in
   `icaro-module.txt`, so this cannot happen earlier.
6. The chosen module goes to `clHostRegister` and `hostInit`.
7. From stage 7, compose calls `install?.(api)` on the chosen game once the
   entity table exists. A game with no TypeScript entities has no `install`.

The dedicated server does the same with `client: null` (`server/game_server.ts:460-494`
today). The server worker takes the page's game name if it is registered and
otherwise chooses from the paks, as now (`server_worker.ts:225`).

**Content is not part of a game's registration.** The plan has games own their
content rules and products: each game's folder defines its `GameContent` and
`products.ts`, and compose reads the build's default game's before anything is
chosen. **Known limit:** games in one build cannot have different content rules;
accepted for now. `GameContent`
(`game_module.ts:100`) describes the data (mission packs, the registered
picture) and is needed at step 3, before any game is chosen; `games.ts` gives
every game Quake's (`games.ts:26`). `GameChoice` (`game_module.ts:406`) keeps its
shape, `{ content, choose() }`, built by compose from the content and the
registry, so `headlessInit` and `fixedGame` do not change.

`id1` and `hipnotic` both run `quake`: neither names a module, so both get
`DEFAULT_GAME` (`games.ts:32`). Hipnotic is a flag on Quake's content
(`src/games/quake/content.ts:68-73`), not a second module.

`registerGame` takes no pak rules. `PakRule` stays a private type
(`products_port.ts:11`); the game's `products.ts` fills `PlatformProducts`
(`products_port.ts:55`) for `productsSet`.

**The agent harness.** The target layout puts it in `apps/headless/`
([structure review](structure-review-2026-12.md)), and `src/` may not import
`apps/`. `ClientGame.agent` (`game_module.ts:388`) therefore moves to
`RegisteredGame.agent`. The `AgentGame` type stays in `src/core/game/`
(`agent_game.ts`) as a contract, the game's data stays in `src/games/`, and
whatever composes a harness passes it in, using `NO_AGENT_GAME` for a game
with none. The harness folder moves at the freeze, with the `window.icaro` agent
verbs in the web app that need it.

## UI

The menu is already retained: `ClientMenuState` (`game_module.ts:223`) holds a
cursor, a grab flag, a name and rows of `ClientMenuRow` (`game_module.ts:212`:
`id`, `label`, `kind`, `value`). `a11y_mirror.ts` renders it as a DOM listbox
that follows the cursor (`a11y_mirror.ts:8-10`), reading it every
`A11Y_MENU_POLL_MS` (`a11y_mirror.ts:21`) because building it allocates.

The port is that state plus input:

- `kind` gains documented values: `slider` (`value` is the position, with new
  `min` and `max`), `pic` (`value` is the pak path; the DOM side gets the decoded
  picture from a loader it is given, not from a URL) and `text` (`value` is the
  string; new `caret`). The row under `cursor` has focus, so there is no second
  focus flag.
- A DOM menu answers with `keydown` (`GameClient.keydown`) and one new call,
  `menuSelect(row)`, for a pointer. It never calls `text(x, y)`.
- A DOM menu that replaces the canvas one also needs a change counter on the
  state, so it can skip building rows when nothing changed.

The Quake 2D implementation is `GameClient.drawMenu` (`game_module.ts:285`) over
the 2D command list; it does not change. Console text stays on that list and is
not a menu row. The DOM implementation stays in `platform/browser/`, and nothing
under `ui/` touches the DOM at import time.

## Audio

The mixer (`core/sound/`, later `audio/`) picks channels and computes left and
right gains from the `SoundListener`. The device plays what it is told. It never
sees the listener. The clip type is not named `AudioBuffer`, which is the DOM
type.

```ts
export interface PcmClip {
  readonly samples: Float32Array; // mono
  readonly rate: number;
  /** Sample to loop from, or -1 (Sfx loopstart). */
  readonly loopStart: number;
}

export interface AudioVoice {
  /** Starts clip offset samples in, at the voice's current gains. */
  play(clip: PcmClip, offset: number): void;
  stop(): void;
  setGain(left: number, right: number): void;
  readonly ended: boolean;
}

export interface AudioDevice {
  /** False until a user gesture has the device running. */
  readonly running: boolean;
  /** One per channel, made with the device. */
  readonly voices: readonly AudioVoice[];
  setMasterGain(gain: number): void;
  /** 0 (off) to 2, Ironwail's underwater filter. Music bypasses it. */
  setUnderwater(intensity: number): void;
  unlock(): void;
  block(): void;
  unblock(): void;
  /** Releases what was cached for a clip the sound cache dropped. */
  release(clip: PcmClip): void;
  /** Low and high band levels, for gamepad rumble. */
  readLevels(out: Float32Array): void;
  dispose(): void;
}
```

- There is no playback rate. Nothing in `src/` sets one; builtin #63
  (`changepitch`) is `pfFixme` (`pr_cmds.ts:2009`) and turns an entity, not a
  sound.
- Looping comes from the clip (`snd_dma.ts:1189-1192`). The master gain is the
  `volume` cvar (`snd_dma.ts:233-235`). The underwater worklet sits between it
  and the output (`snd_dma.ts:279-281`).
- WebAudio needs a new source node per start. That is per sound, as now, not per
  frame.
- The client program's streams and reverbs (`snd_stream.ts`, `snd_reverb.ts`)
  join the graph through `sOutputNodes` (`snd_dma.ts:109`). Both are WebAudio
  through and through, so they move to `platform/browser/audio/` with the device
  and reach the mixer through a small port of their own, shaped in that PR.
- Music stays behind the existing `AudioDriver` in `audio_port.ts`, implemented
  by `cd_audio.ts`. The port's `getAudioContext` goes; the browser code shares
  the context directly.
- A headless host passes no device, and sound stays off, as now
  (`headless_host.ts:37`).

## PRs and gates

The [migration plan](structure-migration-plan.md) makes stage 6 a behaviour
gate, one PR for each row or item here. So every PR below runs the content sweep
(`docs/wiki/games.md`), the netplay baseline (`deno task netplay` against
`docs/netplay-baseline-2026-12.md`) and the browser smoke test, plus what it
names. All of them aim to keep the pixels; a `tools/bench` checksum that moves is
explained in the PR.

The producers import three (`gl_rmain.ts`, `gl_rsurf.ts`, `gl_mesh.ts`,
`r_part.ts`, `gl_model_upload.ts`), so the renderer is six PRs. PR 1 creates
`scene_port.ts`, `Scene` with its `tables`, and `src/render/frontend/`; each
later PR adds its own tables and calls. Until the last, the backend may still
read old state for what has not moved.

| PR | Moves                                                                                                                                  | Also run                                                                                                       |
| -- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1  | The port's first piece, with `ParticlePools`; particles split, `part_*` to `fx/`, `ParticleSink` off the renderer                      | `deno task ci`; `icaro-browser-check`: rocket trail, rain, a two-view frame                                    |
| 2  | Texture and mesh handles: `gl_model_upload.ts` split, `GpuTexture` gone                                                                | tests for handle disposal; browser check: external textures, a level change                                    |
| 3  | World: visibility and lightmap building to the front-end, `WorldDesc` (`gl_rsurf.ts`), XR culling from `readHeadPose`                  | tests that visibility matches today's on E1M1; browser: water, skybox, stains; WebXR if a headset is available |
| 4  | Instances: alias, sprite and brush (`gl_mesh.ts`), skins, lerp, viewmodel, render keys                                                 | tests of the instance columns; browser: player, monster, weapon, team colours                                  |
| 5  | Passes: `gl_rmain.ts` split, `ViewRecord`, skyroom, mirror, polys, debug lines, view buffers                                           | browser: a CSQC program with two `renderscene`s and a target; `r_showbboxes 1`                                 |
| 6  | Move the client-facing types to `view_port.ts` and `SoundListener` to `core/sound/`, delete `render_port.ts`; add the two folder rules | `deno task layers`; browser check                                                                              |

Every file in `src/render/` that imports `core/model/`, `core/client/` or
`r_bind` today, plus `gl_csqcskin.ts`, is listed once, under the PR that leaves
it on one side. "Split" files put their Quake half in the front-end (or `fx/`)
and their three.js half in the backend; an earlier PR may already take a part.

| PR | To the front-end or `fx/` | Split                                                                                                                                                               | Stays in the backend, reads the port only                                              |
| -- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1  | `r_part_cap`              | `r_part`, `r_part_script`                                                                                                                                           | `gl_materials`                                                                         |
| 2  |                           | `gl_model_upload`, `gl_md5`, `gl_skel`                                                                                                                              |                                                                                        |
| 3  | `gl_frustum`              | `gl_rsurf`, `gl_surf_polys`, `gl_lightmap`, `gl_rlight`, `gl_surf_anim`, `gl_surf_state`, `gl_water`, `gl_warp`, `gl_skychain`, `gl_mirrorchain`, `gl_world_meshes` | `gl_world_arrays`                                                                      |
| 4  |                           | `gl_playerskin`, `gl_mesh`, `gl_brush`, `gl_csqcskin`                                                                                                               |                                                                                        |
| 5  |                           | `gl_rmain`, `gl_rdebug`, `gl_rmisc`, `r_state`, `three_renderer`                                                                                                    | `gl_rmirror`, `gl_screenwarp`, `gl_gamma`, `gl_softemu`, `gl_viewbuffers`, `gl_warmup` |
| 6  |                           | `glquake`                                                                                                                                                           |                                                                                        |

Then:

7. `registerGame`, from compose, with the agent field. Tests: the registry, the
   unknown-name warning; the dedicated server starts Quake and Icaro; `id1` and
   `hipnotic` choose `quake`.
8. The menu state's new row fields and `menuSelect`, canvas and mirror. Tests:
   each menu's rows; browser check of the main menu with the keyboard and touch.
9. `AudioDevice`. Browser check: a gunshot, a looping ambient, the underwater
   filter, a music track, a CSQC reverb. A test that a headless start makes no
   `AudioContext`.

None of these change movement or the protocol.

## Open questions

1. Are in-game menus DOM, or only the launcher
   (`src/platform/browser/intro.ts`), leaving the in-game menu on Quake 2D? The
   accessibility mirror renders the in-game menu as DOM either way.
