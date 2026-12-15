# Stage 6: contracts

Four boundaries: a scene a three.js backend can draw without Quake structs, a
game that registers itself, a UI port for the engine-drawn menus, and an audio
output port with WebAudio in `platform/browser`. This note is the interfaces. It
does not add them.

Think and touch are not installed here. Stage 7 owns that API and adds the hook
compose calls.

## The problem

This section describes the code before stage 6; its paths and line numbers are
from then.

`src/platform/ports/render_port.ts` is the renderer's view of a frame, and it is
shaped like Quake. It imports `MSurface`, `AliasHdr` and `Model`
(`render_port.ts:10`) and hands the renderer the client's entity list
(`render_port.ts:104-109`). The only implementation,
`src/render/renderer.ts`, walks the BSP itself
(`rRecursiveWorldNode`, `world_surfaces.ts:218`) and caches meshes on core's `Entity`
(`render_port.ts:168-171`). The same file holds the mixer's `SoundListener`
(`render_port.ts:384-393`). `src/render/bound.ts` holds what `Renderer.bind` and `setDebugServer`
stored; the view of the local server is `server_init.ts`'s `svDebugServerView`.

Games are a fixed table (`src/games/registry.ts:17-20`), with the client halves in
`client_registry.ts`. Sound is WebAudio inside `src/audio/output.ts`
(`output.ts:3-4`). Menus are Quake 2D, mirrored into DOM for screen readers
(`src/platform/browser/a11y_mirror.ts:1-10`).

## Rendering

### Layers

| Layer       | Where                                                     | Imports three | Reads Quake structs                                      |
| ----------- | --------------------------------------------------------- | ------------- | -------------------------------------------------------- |
| Front-end   | `src/render/frontend/`                                    | no            | yes: `MSurface`, `mnode`, `Entity`, `AliasHdr`, `refdef` |
| Backend     | `src/render/` (the rest)                                  | yes           | no; it draws `fx/` particles (below)                     |
| Port        | `src/platform/ports/scene_port.ts`                        | no            | no: numbers, typed arrays, records                       |
| Client port | `src/platform/ports/view_port.ts` (from `render_port.ts`) | no            | yes: it is what the client fills                         |

The client keeps calling a port in core with today's methods (`beginView`,
`renderView`, `endFrame`, `draw2D`). The front-end implements it. It turns a
`RenderFrame` into tables and calls `Scene`, which the backend implements. By
then the freeze has replaced the per-file layer table with folder rules; this
stage adds two: the front-end may not import `three` or the backend, and the
backend may not import `sim/model/`, `client/` or the front-end. One edge
into `fx/` is allowed: `render/particles/` and `materials.ts` import only
`particles.ts` (the legacy pool's size), `particle_script.ts`,
`decal.ts` and `particle_type.ts` to draw scripted particles and decals. Their
look is per-effect state (pictures, blend, beams, runs), which a table would
copy per particle per frame. It may not import `surface.ts`, which runs
only inside `fx.step`. The folder rules check direct imports only: these `fx/`
modules read models and client state themselves. `materials.ts` takes
its blend types from `particle_type.ts` over the same edge.

### Visibility runs in the front-end

The backend never sees a leaf or a node. The front-end does everything today's
world walk does:

- finds the view leaf (`beginView`, `scene_passes.ts:312`) and marks the PVS
  (`rMarkLeaves`, `world_surfaces.ts:656`);
- walks the BSP with frustum culling (`world_surfaces.ts:218-357`) and collects water
  and sky surfaces;
- appends each visible leaf's static entities to the visedicts
  (`world_surfaces.ts:250-258`), before it fills the instance table;
- marks dynamic lights on surfaces, computes alias light, and builds the changed
  lightmap texels;
- notes that sky was seen, for the next frame's skyroom;
- culls brush and alias entities.

The backend receives `surfaceVisible`, one byte per surface, set from the PVS:
a surface is visible when a marked leaf holds it, the rule
`rSetWorldBatchVisibility` (`world_meshes.ts`) applied to each surface's leaves
before PR 3. It also receives the water and sky surface index lists. In WebXR
the walk needs the headset: the front-end fills the view record, then
`Scene.readHeadPose` poses the rig there and gives this frame's eye frusta for
culling (`frontend/view_frustum.ts` `viewSetupXRFrusta`). The head origin for
the next frame's leaf is the WebXR driver's, which resets it with the session:
`frontend/view_setup.ts` `viewBegin` reads it from `platform/vid_state.ts`.

### Handles and lifetimes

A handle is a non-negative integer; `-1` is none. The backend never reuses a
handle, so a late load for a freed one (an external image fetched after
`modClearAll`) finds nothing and is dropped; tables that store handles are
`Int32Array`s. Alias meshes follow the same rule (`AliasHdr.mesh`). Every
alias model's mesh comes from the front-end's streams (`createAliasMesh`:
an .mdl's in PR 4b's third part, a skeletal model's in its fourth). Creating
and disposing
may allocate. Drawing does not, except on first use: a new entity `key`, or a
new or resized render target.

```ts
export interface TextureDesc {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array; // RGBA, width * height * 4
  readonly mipmap: boolean;
  /** One level, filtered so both ways, whatever gl_texturemode is. */
  readonly filter?: "nearest" | "linear";
  /** Plain values, not sRGB colours. */
  readonly raw?: boolean;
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

/**
 * One model's streams, decoded by the front-end (scene_port.ts). An .mdl's
 * (PR 4b, third part) has one deviation: its poses are the header's packed
 * bytes (4 per vertex: x, y, z, normal index) with the model's `scale` and
 * `scaleOrigin`, not float `position` and `normal`, and the backend decodes a
 * pose the first time it is drawn, as it did before. Measured on lq_e1m1 (51
 * models, 2552 poses): the packed poses are 4.4 MB, every pose as floats
 * 26.5 MB, and building every template up front added 42 MB of heap and 56 ms
 * to the load, while a second of play drew 47 poses. A skeletal model's (PR
 * 4b, fourth part) is as planned: the bind pose, four joints and weights a
 * vertex, and every pose's skin matrices, which the backend already uploaded
 * whole at load (the bone texture); a pose's CPU-skinned template (the
 * shadow's) is still made the first time it is drawn.
 */
export interface MdlMeshDesc {
  readonly kind: "mdl";
  readonly numVerts: number;
  readonly numPoses: number;
  readonly indices: Uint32Array; // triangle list
  readonly uv: Float32Array; // 2 per vertex
  /** Per pose, 4 bytes per vertex: x, y, z, normal index. */
  readonly poses: readonly Uint8Array[];
  readonly scale: ArrayLike<number>; // 3
  readonly scaleOrigin: ArrayLike<number>; // 3
  readonly cullCenter: Float64Array; // 3
  readonly cullRadius: number;
}

export interface SkelMeshDesc {
  readonly kind: "skeletal";
  readonly numVerts: number;
  readonly numPoses: number;
  readonly numJoints: number;
  readonly indices: Uint32Array; // triangle list
  readonly uv: Float32Array; // 2 per vertex
  readonly position: Float32Array; // bind pose, 3 per vertex
  readonly normal: Float32Array; // as position
  readonly joints: Uint16Array; // 4 per vertex
  readonly weights: Float32Array; // 4 per vertex
  /** Skin matrices, numPoses * numJoints * 12 floats. */
  readonly poses: Float32Array;
  readonly cullCenter: Float64Array; // 3
  readonly cullRadius: number;
}

export type AliasMeshDesc = MdlMeshDesc | SkelMeshDesc;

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
  target on first use (`rTargetFor`, `draw2d_pass.ts:212`) and disposes it when the
  page is released. There is no second create call.
- **Skybox**: the front-end resolves the name, fetches and checks the six images
  (`skyLoadSkyBoxFaces`, `frontend/sky.ts`), orders them by `cubemapOrder`, and
  calls `createCubeTexture` then `setSkyBox`. A stale load is dropped as
  today.
- **Disposal**: `disposeTexture` at model clear. `disposeMesh` has no caller
  yet: model clear keeps alias models (their meshes live as long as the
  page), so it is there for a later unload of a model; it frees a skeletal
  model's bone texture with the mesh. `clearWorld`
  on leaving a map, which also empties the backend's per-instance cache.
  `Renderer.shutdown` frees nothing: the device goes with `vidShutdown`, so
  `Scene` has no `dispose`.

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
  readonly monoLight: boolean; // one light a texel (no .lit, no stains)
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
as `batched_mesh.ts` and `rSetWorldBatchVisibility` do today. The water,
sky and mirror passes read their own lists.

As built (PR 3c, second part): `order` is a `Float64Array`, since first leaf
× 2^24 + index passes 2^31 on large maps, and -1 marks a surface in no leaf.
A skipped surface (sky, liquid, no polygon, no texture) keeps its row with a
`vertexCount` of 0. The world batches read the descriptor. Third part:
`loadWorld` and `clearWorld`, without the lightmap pages, which
`glBuildLightmaps` (`buildLightmaps` now) still frees and builds. The front-end then frees the
polygons of the surfaces the batches hold; a brush entity that draws the world
model builds them again. Fourth part: a liquid's row holds its warp
polygons' vertices (normals 0) and `WORLD_SURF_TILED` marks an unlit one; the
water batches read them. Fifth part: a world sky's row holds its polygons as
a triangle list in the sky pass's winding (positions only), from which the
backend builds both sky layers' geometry at `loadWorld`. Liquids and sky keep
their polygons: the turb pass and a brush entity drawing the world still read
them. A brush model's sky and liquid rows have no vertices. Sixth part: the
models are the world (0) and its inline submodels, by `submodels[i].firstface`
and `numfaces`. At `loadWorld` the backend builds each submodel's merged
geometry, one a (texture, lightmap page) in first-seen order, which every
entity drawing it shares and only `clearWorld` frees; their solid polygons go
too. The world drawn as an entity, and a model of another file, still merge
their polygons per entity. Seventh part: the external models (the precache
list's brush models of their own `.bsp`, `worldDescExternals`) follow the
world's rows, a file after another, so row k is still world surface k, and
are in no leaf. They get the same shared geometry, and their polygons go too.
An instance's `firstSurface` is its model's row (`worldDescFirstRow`), -1 for
a model precached after the load, which still merges its polygons per entity.
Eighth part: `material` numbers the textures the rows name, first named first
(one a `Texture`, so the groups and their order are today's), and
`materialTexture` holds each one's base handle. The world, water and brush
builds group by it and read the handle from it; they still read a material's
animation frames from its texture (`worldDescMaterial`) until the view's
`materialTexture` and `materialAlternate` carry them.
Ninth part: they do, as `tables.materials.texture` and `.alternate` (nested
like `world` and `lightmaps`). `loadWorld` sizes them (grow-only) and writes
every material's frames at the load's clock; once a view, before the world is
drawn or hidden, the front-end rewrites the materials that animate
(`frontend/texture_anim.ts`, which now holds R_TextureAnimation). The world
batches, the texture arrays' slots and the brush groups of loaded models read
them. A brush model precached after the load, a brush entity's liquids and the
legacy chains still animate their `Texture`s through the same function; the
texture arrays' load still walks a material's frames from its `Texture`.
Tenth part: `numPages`, `stylePlanes` and `dlightPlane` are the front-end's
plane buffers themselves (`lightmapShared`), which it goes on writing, so the
backend keeps them: `loadWorld` makes the pages' textures and arrays over them
first, before the batches that sample them, and sizes `tables.lightmaps`;
`clearWorld` disposes them. The front-end binds the resized changes table once
`loadWorld` returns (`rLightmapChangesLoad`). A map's pages are only made with
a world now. The backend still reads the pages' format (`lightmapBytes`, mono
or RGBA) and the dynamic lights' frame from the front-end.

As built (surfaces, between PRs 5 and 6): the backend's surface code
(`world_meshes.ts`, `world_arrays.ts`, `water.ts`, `brush_meshes.ts`,
`brush_draw.ts` and the world's sky) reads only descriptor rows, no `MSurface`,
`GLPoly` or `Texture`. What replaces the statements above:

- A brush model's sky and liquid rows have vertices too, and each row has a
  `plane` (normal and distance, negated for a surface that faces away from
  its plane). `order` is still -1 in no leaf, which keeps them out of the
  world's sky and water passes. `brush_meshes.ts` builds each model's solid
  and liquid groups and its sky faces; entities share them by `firstSurface`.
- The materials carry their name, `WORLD_MATERIAL_*` flags (cycle, alternate,
  mirror), the handles of their cycle and their first frames.
  `tables.materials.alpha` is a liquid's opacity, which the front-end writes
  each view with the animated frames (`frontend/world_materials.ts`,
  `frontend/liquid_alpha.ts`), and `view.litWater` says if liquids take their
  lightmaps.
- A model `loadWorld` didn't have (one precached during the map, or the world
  itself drawn as an entity) gets rows after every earlier one the first time
  an instance draws it, through `SceneResources.loadBrushModel`
  (`frontend/brush_models.ts`). Its new textures follow the table's, which
  grows and keeps its rows. Nothing merges polygons per entity any more.
- The front-end brings a brush entity's lit liquids' lightmap texels up to
  date with its walls' (`brushEntityFill`).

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
| `visibility` | `surfaceVisible` bytes, `visibleChanged`; `sky`, `mirror` index lists and counts            | surface count, sized at `loadWorld`        | every pass                       |
| `materials`  | current and alternate texture handle                                                        | material count, sized at `loadWorld`       | once a view, for animation       |
| `lightmaps`  | dirty rectangle (4 ints) and dirty plane bits per page                                      | page count, sized at `loadWorld`           | when a dlight or a stain changes |
| `styles`     | light style values, `Int32Array`                                                            | 256 (`dLightStyleValue`, `definitions.ts:191`) | once a view                      |
| `instances`  | see below; `count`                                                                          | `MAX_VISEDICTS` + 2 (weapon, mirror body)  | every pass                       |
| `coronas`    | origin, radius, colour; `count`                                                             | `MAX_DLIGHTS`                              | every pass                       |
| `polys`      | today's `ScenePolyList`: `pos`, `uv`, `color`, runs of page, blend, two-sided, start, count | 16384 verts, 64 runs                       | by the client program's builtins |
| `particles`  | `ParticlePools`: legacy position and colour                                                 | the particle limit                         | by `fx.step` (see Particles)     |
| `lines`      | debug box segments and colours; `count`                                                     | grows only when a debug view needs it      | while `r_showbboxes` is on       |

A pose a client program built is in its row's `bones` column, as the entity's own
array of matrices (12 floats per joint, `Entity.skelBones`). The pool planned here,
8192 joints with an offset in each row, was not built: it would copy every pose
once more and, past its limit, draw a program-posed model unposed.

```ts
/** Arrays without readonly are reallocated at loadWorld (lines: on growth). */
export interface SceneTables {
  readonly view: ViewRecord;
  surfaceVisible: Uint8Array;
  visibleChanged: boolean; // set by the fill, cleared once shown
  readonly sky: SurfaceList;
  readonly mirror: SurfaceList; // world surfaces on view.mirrorPlane
  materialTexture: Int32Array; // current handle per material
  materialAlternate: Int32Array;
  lightmapRects: Int32Array; // 4 per page (built: lightmaps.rects)
  lightmapDirty: Uint8Array; // plane bits per page (built: lightmaps.dirty)
  readonly styles: Int32Array; // 256
  readonly instances: InstanceTable;
  readonly coronas: CoronaList;
  readonly polys: ScenePolyList; // src/render/frontend/scene_poly.ts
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
  color: Uint32Array; // RGBA bytes, one per segment
  count: number;
  /** The backend grows both arrays to hold n segments. */
  reserve(n: number): void;
}

/** Parallel columns, MAX_VISEDICTS + 2 rows. */
export interface InstanceTable {
  count: number;
  readonly kind: Uint8Array; // alias, skeletal, sprite, brush
  /** viewmodel, shadow, fullbright, mirror only, alternate animation, gun, decal */
  readonly flags: Uint8Array;
  readonly key: Int32Array; // stable cache id, from 1
  readonly label: Int32Array; // cl.entities index for readViewBuffers, 0 none
  readonly mesh: Int32Array;
  readonly skin: Int32Array; // a sprite's texture, or a coloured skin, or -1
  readonly modelSkin: Int32Array; // alias: the model's skin, its frame now
  readonly modelSkinFirst: Int32Array; // and its first frame, or -1
  readonly skinImage: string[]; // a program's image, "" none
  readonly firstSurface: Int32Array; // brush
  readonly surfaceCount: Int32Array; // brush
  readonly origin: Float32Array; // 3 per row
  readonly angles: Float32Array; // 3 per row
  readonly scale: Float32Array;
  readonly alpha: Float32Array;
  readonly pose1: Int32Array;
  readonly pose2: Int32Array;
  readonly blend: Float64Array; // the shadow lerps on the CPU in doubles
  readonly bones: (Float32Array | null)[]; // a program's pose, null to use the mesh's
  readonly originZ: Float32Array; // the entity's own, for the shadow's height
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
(`mesh.ts:649`) and `rSetupEntityTransform` (`mesh.ts:771`) move to the
front-end and write the columns; `r_lerpmodels 0` still writes `blend` 1
(`mesh.ts:1235`). **Player and custom skins** are built in the front-end from
paletted pixels (`frontend/player_skin.ts`) and written with `createTexture`
to a handle per player, model header and skin (a player's `.mdl`, its MD5 and
a corpse's head each need their own; at most eight a player), which new
colours rebuild with `replaceTexture` when next drawn. A CSQC program's
coloured skins are a handle per header, skin and colours. The alias row's
`skin` column holds the handle, -1 for the model's own skin, which `modelSkin`
and `modelSkinFirst` name. A program's replacement image is loaded by the backend
(`csqc_skin.ts`) from the path in `skinImage`, and covers the row's skin once
loaded. Done in PR 4b, second part; the last three columns came with the rows
(see Third, below).

**The entity cache.** The backend keeps its meshes and materials in an array
indexed by `key`, instead of on `Entity`. The front-end assigns
`entity.renderKey` the first time it draws an entity and keeps the list of
owners. Keys are dense from 1 and not reused within a map, so the cache grows
only when an entity is first drawn. At a new map the front-end zeroes the keys
and the backend drops the cache, which is what `_entityMeshCacheOwners` does now
(`scene_passes.ts:924`, `2265`). The label is looked up once, when the key is
assigned. `EntitySlots` goes. In PR 4b the alias and sprite caches move to a
record per key (`draw_cache.ts`), and in 3c's first part the brush groups, sky
faces and the alpha state; the rest of 3c gives brush entities their meshes by
handle.

**The viewmodel.** An entity with `EFLAGS_VIEWMODEL` gets the flag whether or
not `drawviewmodel` is set; `cl.viewent` gets it only when it is
(`scene_passes.ts:795-833`). `r_drawviewmodel` and `r_drawentities` gate both in
the front-end. In WebXR the backend pins flagged instances to the controller.
`cl.viewent` also gets the gun flag (PR 4a): Ironwail's fov scale, the
`cl_gun_*` offsets, its light floors and no shadow are the gun's, not a CSQC
program's `RF_VIEWMODEL` entities'. A sprite with `SPR_ORIENTED` gets the decal
flag, which picks its material. `blend` is a `Float64Array`, not a
`Float32Array`, so the shadow's CPU lerp is the same as before. PR 4a writes
the columns the backend reads so far: `skin` is the sprite frame's texture,
and `light`, `shadeVector`, `shadowSpot`, `bones` and `alpha` came later, with
the lighting and the rows.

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
  /** Once: the backend's cvars, its scene and its camera. */
  init(): void;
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
   * WebXR: poses the rig from tables.view, then writes this frame's eye
   * frusta. frusta: per eye, 4 planes of normal x, y, z and dist, in world
   * units (32 floats for 2 eyes). Returns the eye count: -1 outside XR, 0 in
   * XR before the first pose (cull nothing). PR 3 changed this from "0
   * outside XR": outside XR the view's own frustum culls. PR 5 dropped the
   * head origin: the driver keeps it (vid_state.ts xrGetHeadOrigin).
   */
  readHeadPose(frusta: Float32Array): number;
  /** glFinish, for timerefresh. */
  finish(): void;
  readonly gpuStatus: number;
  readonly gpuSamples: number;
  readonly gpuTotalMs: number;
}
```

**Each `renderscene` draws at once; there is no view queue.** `csqcViewRender`
calls the renderer as it is called (`view.ts:467-505`), and QSS's
`PF_cl_renderscene` calls `R_RenderView` in place
(`Quake/pr_ext.c:7200-7222`, Quakespasm-Spiked `4c0c55f`). Deferring would need
a copy of every table per view, for up to `CSQC_MAX_SCENES` (4,
`view.ts:234`) plus `CSQC_MAX_TARGET_SCENES` (4, `view.ts:236`):

- `clearscene` resets the entity list and the polygons between views
  (`view.ts:351-353`);
- viewmodel entities are moved into the world and put back around the one draw
  (`view.ts:492-494`);
- 2D drawn before a later view is flushed under it, and the earlier view is
  warped and corrected first (`renderer.ts:140-147`);
- a view into a target can be sampled by what is drawn next.

WebXR has one view: the front-end returns before filling a later view or a
target view, as `renderer.ts:131` and `142` do today.

So one frame is: fill, `draw`, fill, `draw`, …, `present`. A skyroom view is its
own fill and pass before the main one (`frontend/view_passes.ts` `viewPassesDraw`),
because it needs its own visibility. The mirror reuses the main pass's scene
(`rMirror`, `scene_passes.ts:2105`), so it needs only `tables.mirror` and `view.mirrorPlane`.

The reference for one view is Ironwail `R_RenderView` (`Quake/gl_rmain.c:2037`,
`d5979e2`), which calls `R_SetupView` (`gl_rmain.c:965`) and then the scene.

PR 5, first part: `tables.view` holds the client's per-view scalars
(`drawworld`, `viewsdrawn`, `viewtarget` as a page id, `signon`, the `vrbase`
fields, `gamma`, `contrast`, `forceunderwater`), the clock (`time`,
`waterTime`) and the fog, copied from the client's frame by
`frontend/view_record.ts`. `renderView` fills it before it presents the view
before, which reads it; `endFrame` writes `signon`; map load writes the clock,
since the material frames are picked at the load's time; `warmup` writes the
fog. `vBlend`
stays on the client's frame until the coronas move (the seventh part), as
their screen blend (`AddLightBlend`) adds into the client's array.

PR 5, second part: the refdef fields (`vrect`, `vrectScale`, `origin`,
`angles`, `fovX`, `fovY`), copied from the client's `rRefdef` by the same
fill, and by `timerefresh` on each of its turns. The backend's camera,
frustum, viewport, skyroom pass, gun fov scale, scripted particles and brush
sky read them; the skyroom pass swaps the record's origin and angles, not the
client's refdef. `fovX` and `fovY` are the refdef's, without the
`r_waterwarp 2` wobble: the wobble needs the view leaf, which `rBeginView`
sets in the backend beside the WebXR head origin, so `rSetupFrame` keeps its
scales until the view leaf moves. The gun fov scale and the particles' pixel
size read the unwobbled `fovY`, as they did.

PR 5, third part: the passes. `frontend/view_passes.ts` `viewPassesDraw`
decides a view's passes: it puts the skyroom's camera, view leaf and eye in,
calls `draw("skyroom")`, puts the view's back with `skyMask` set, and calls
`draw("view")`. `frontend/sky_room.ts` holds the skyroom's settings, command and
camera. The backend's `draw` (`scene_passes.ts` `rDrawPass`) starts a view in
its first pass: it presents the view before it, draws the 2D since under it,
binds the target or the off-screen buffer and clears. `present` is the end of
the frame, so it also moves the counter that has a target's first view of the
next frame clear it, and stops the GPU timer.
`beginFrame` is the pixel ratio, the dynamic resolution and the GPU timer; the
quality presets and the particle limit stay with the caller, which is the
front-end's side. `view.mirrorPlane` replaces `rState.mirrorPlane`. `draw` still
walks the world and fills the instances itself, and says whether it met a sky
surface (`skyroomPass.seen`): the fill moves out of it with the view leaf and
the water, sky and mirror lists.

PR 5, fourth part: a view's head. `frontend/view_setup.ts` has `R_SetupFrame`'s
two halves: `viewBegin` (the renderer's `beginView`) finds the eye and the view
leaf, and `viewSetup`, which `viewPassesDraw` calls before each `draw`, steps
the light styles and the frame count and builds the vectors, the culling
frustum, the WebXR eye frusta and the material frames. The `r_waterwarp 2`
scales are `view.fovScaleX` and `view.fovScaleY`, per pass: a skyroom wobbles by
its own camera's leaf. `fovX` and `fovY` stay unscaled, since the gun's fov
scale and the particles' pixel size read them so. The backend keeps the camera
(`rSetupGL`) and poses the WebXR rig in `readHeadPose`.

PR 5, fifth part: the world's fill. `frontend/world_fill.ts` `worldFill`, which
`viewPassesDraw` calls after each `viewSetup`, marks the leaves, walks the
world and writes the sky and mirror lists and `view.mirrorPlane`; a view that
doesn't draw the world gets empty lists. The backend shows the batches when
`visibleChanged` is set and clears it. There is no `water` list: every liquid
the walk reaches is in a batch, which `surfaceVisible` shows. The skyroom rule
reads the sky list before the view's `draw`.

PR 5, sixth part: the instances and the particles. `viewPassesDraw` fills
`tables.instances` after each `worldFill`: the entities in both passes, then in
the view's the weapon models and, when the mirror list isn't empty, the
player's body. The backend picks the last two by their row's flag.
`frontend/brush_entity.ts` does the front-end's half of `R_DrawBrushModel` as a
brush entity's row is written: it culls (a culled entity has no row), marks the
dynamic lights, brings its lightmap texels up to date, and says whether a sky
face is turned to the eye, so the skyroom rule no longer waits for the `draw`.
The backend uploads the texels once a pass, after the entities. `fxStep` runs
last before the view's `draw`, at the frame's first view on the screen. PR 5, seventh part: the rest of the tables. `frontend/coronas.ts`
`coronasFill` writes `view.vBlend` (the client's colour shifts, then
`AddLightBlend` for each light around the eye) and `tables.coronas`, once a
view, before the skyroom's `draw`, since the view's first pass picks its
off-screen buffer by the blend. The client's array keeps only its colour
shifts (`vCalcBlend` rewrites it before every view on the screen, so no light's
blend was carried over). The gamma pass keeps the blend of the view it will present, since the
next view's record is filled first. `frontend/debug_view.ts` builds the
`r_showbboxes` boxes into `tables.lines` and decides `view.showTris`
(`r_showtris` is off with more than one client, which the backend can't see).
`tables.polys` is the list the program's builtins fill; its type and run
constants are in the port. `readViewBuffers` reads the label each row gave its
mesh, not the client's entities, and leaves out every weapon row.

Then the halves come apart, in four PRs before PR 6. First, what both halves
read moves out of `frontend/`: the cvars, the tables' storage and the texture
filter state to `src/render/shared/` (a core folder with no three.js), and the
lightmap page's constants, `XR_MAX_VIEWS` and `POSEVERT_MISSING` to
`scene_port.ts`. The view record gains the pass's `eye`, `forward`, `right` and
`up`, so the gun's offsets, the scripted particles and the brush sky no longer
read the front-end's `rOrigin` and vectors, and `inLiquid` replaces `contents`,
so the screen warp needs no `CONTENTS_*`.

Second, the alias models' light: `frontend/alias_light.ts` `aliasLightFill` lights
the alias rows last before each `draw`, after `fxStep`, whose effects may start a
light. The rows hold it as `shade` (in doubles, for the contract's `light`),
`shadedots` (-1 for unlit), `shadeVector` and `shadowSpot`, and every row holds its
entity's `alpha` byte and `frame`. `INSTANCE_HOLEY` stands for the model's `MF_HOLEY`.

Third, the draw's last reads of `render/bound.ts`. The view record gains
`showWorld` (`r_drawworld`, in single player), `refused` (`viewRefused`, so the
pass only presents the view before), `fullLight` and `dynamicLightmaps` (what the
world's shader takes of the lightmaps, filled with the stains just before each
`draw`) and `unlitMap` (software emulation's table, written with `signon`). The
front-end prints `r_pos`, after the view. The mirror finds the gun by
`INSTANCE_GUN`.

Fourth, the rows: the backend draws an entity from its row and its mesh handle, and
no longer reads the client's `Entity` or a model's `AliasHdr`. The front-end picks
the model's skin for the time (`modelSkin`, with `modelSkinFirst` for a frame with
no texture and for the fullbright mask a coloured skin shows), and writes
`skinImage`, `bones`, `originZ` (the shadow's height is from the entity's own
origin, not the row's slid one) and `INSTANCE_DOUBLESIZE` (the model is one of the
eyes; `gl_doubleeyes` stays the backend's). A model's materials and bone texture
are its mesh record's. The CPU skinning, which the front-end's culling sphere and
the backend's shadow share, is in `src/render/shared/skel_pose.ts`. Only
`alias_light.ts`, in the front-end, still asks for a row's entity
(`instanceEntity`).

Fifth, the map load: `frontend/new_map.ts` holds `R_NewMap` and
`GL_BuildLightmaps` over `Scene` (`newMap`, `buildLightmaps`). `clearWorld` also
frees what the backend keeps by render key, whose keys start again, and the
sprites' materials (`entity_meshes.ts`); `loadWorld` sizes `tables.world` and
`tables.lightmaps`. `WorldDesc` gains `waterTexture` and `hasSky`, which the
warm-up compiles the liquids' and the sky's programs for.

Then the port itself. `frontend/renderer.ts` `createRenderer(scene)` implements
`Renderer` over any `Scene`, and `render_browser.ts` gives it the three.js one
(`render/scene.ts`), so neither half imports the other. `bound.ts`,
`render/startup.ts` and `render/renderer.ts` are gone: the bound frame, world
and debug server are fields of the renderer, and `frontend/startup.ts` registers
the front-end's cvars and runs `timerefresh`. `rState` splits: the front-end
keeps the counts and leaves (`frontend/state.ts`), the backend its scene and
camera. The backend counts its own passes for the GPU timer and the programs'
poses, and takes `r_speeds`' brush polygons from the view record
(`view.brushPolys`). `Scene` has no `dispose`: `Renderer.shutdown` frees
nothing, since the device goes with `vidShutdown`.

### Where each effect lives

| Effect                 | Front-end writes                                   | Backend does                                         |
| ---------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| Lightstyles            | `styles`                                           | shader uniforms and per-vertex `lmStyles`; no upload |
| Dynamic lights, stains | CPU lightmap texels and dirty rects                | uploads the rects (`rUploadLightmapRect`)            |
| Water warp             | `view.waterTime`                                   | vertex warp                                          |
| Screen warp, gamma     | `forceunderwater`, `time`, `gamma`, `contrast`     | `present`, or before the next view (`finishView`)    |
| `vBlend`               | `view.vBlend`                                      | at the end of a screen pass that draws the world     |
| Sky                    | sky list, `materials`, skycamera as a skyroom pass | layers, skybox, skyroom mask                         |
| VR                     | `vrbase*`; leaf and culling from the head pose     | camera and rig, eye views, HUD quad                  |
| `r_showtris`           | `view.showTris`                                    | redraws its scene                                    |
| `r_showbboxes`         | `lines`, from `DebugServerView`                    | draws the lines                                      |

Render cvars are not Quake structs: each side reads the ones it uses.

**`r_showbboxes`** works after every renderer PR. Stages run in order, so stage 4
has already stopped the client reading `sv`, and keeping the boxes fed (a
message, or a debug view over the Worker link) is its job. The renderer PR that
moves the box building out of `debug_view.ts` puts it in the front-end, reading
whatever stage 4 left; the backend only gets `tables.lines`.

### Particles

Today the legacy pool, its spawners and its physics are in
`src/render/particles/points.ts`, which imports three, and the physics runs inside the draw
(`rDrawParticles`, `points.ts:840`). The scripted pool is in
`src/fx/particle_script.ts` and is also stepped from the draw
(`rDrawScriptParticles`, `script_draw.ts:870`).

| Moves to `fx/` (no three)                                                | Stays in `render/particles/`                 |
| ------------------------------------------------------------------------ | -------------------------------------------- |
| the legacy pool, `allocParticle`, the limit, `MAX_PARTICLES`             | the instanced sprite, textures and material  |
| spawners (`points.ts:409-792`), pointfile (`points.ts:328-407`), `clear` | upload of the live range                     |
| the physics loop (`normal_dots.ts` had no reader left and is deleted) | scripted particle and decal quads (`layOut`) |
| `particle_script.ts`, `surface.ts`, `decal.ts`, weather            | pictures and blend modes                     |

The client may not import `fx/` (`server|client < ui|fx < render`), so the
interfaces stay on the consumer's side, in `client/`: `ParticleSink`, plus
the scripted-effect calls that `connection.ts`, `parse/{effects,svc}.ts`, `effects.ts` and
`src/games/shared/temp_entities.ts` make into `particle_script.ts` (the client's three go through `clientEffects`,
`src/client/effect_calls.ts`; `temp_entities.ts` still imports it). `fx/` implements
them and compose passes them in; `frame.ts` calls that instead of
`renderer.particles`. The front-end calls `fx.step(time, oldtime, gravity, tables.particles)` once,
at the frame's first screen view, as now: not for a later view, a target view or
a skyroom. The legacy step writes each live particle's position and colour into
preallocated arrays before it advances it, which keeps the drawn positions the
pre-step ones. The scripted step runs its surface emitters with the frame count
and view origin passed in, and is drawn after stepping, as now. The backend reads
the legacy pool through `tables.particles` and the scripted one from `fx/`.

The adaptive cap (`cap.ts`) moves to `fx/` too. It paces itself with
`dynamic_resolution.ts`'s controller, so the pure part (`dynresNewState`,
`dynresSample`, `dynresHeld` and what they use) moves to `util/`, and the
front-end passes the cap `hold` and whether the device is touch-primary.

The server's particle builtins are not part of this: the path-map PR puts them in
`src/server/builtins/particles.ts`.

### Replacing render_port.ts and bound.ts

Stage 2 moved `r_bind`'s state to `src/render/bound.ts`. By stage 6 it ends up on
the front-end.

The last renderer PR deletes `render_port.ts`. Its 2D pictures (`D2DTexture`,
`D2DImage`, `D2DTarget`, `GLPic`), which `ui/`, CSQC and the backend's 2D pass
all read, move to `src/platform/ports/draw2d_port.ts`. What the client still calls or
fills moves to `src/platform/ports/view_port.ts`, which the front-end implements and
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
| `RenderFrame.realtime`                                                                                                                                                                         | `view.waterTime` (`surface_anim.ts:40`)                                                                                   |
| `RenderFrame.frametime`                                                                                                                                                                        | the mixer's listener (Audio), and dlight decay in the client                                                              |
| `refdef`, `drawworld`, `viewsdrawn`, `viewtarget`                                                                                                                                              | `ViewRecord`                                                                                                              |
| `viewentity`, `maxclients`                                                                                                                                                                     | front-end only (skins, cheat locks, mirror body)                                                                          |
| `forceunderwater`                                                                                                                                                                              | `view.forceunderwater`                                                                                                    |
| `viewent`, `drawviewmodel`                                                                                                                                                                     | the viewmodel instance                                                                                                    |
| `signon`                                                                                                                                                                                       | `view.signon`, which the front-end writes in `endFrame` too (it runs on frames with no view), with `view.unlitMap`; software emulation reads them |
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
| `ParticleSink` (`runParticleEffect`, `rocketTrail`, `entityParticles`, `particleExplosion`, `particleExplosion2`, `blobExplosion`, `lavaSplash`, `teleportSplash`, `particleWeather`, `clear`) | the same methods, interface in `client/`, implemented by `fx/`                                                            |
| `RenderFeedback.rOrigin`, `vpn`, `vright`, `vup`, `rFrameCount`                                                                                                                                | front-end (`rOrigin` from `readHeadPose` in XR)                                                                           |
| `gpuStatus`, `gpuSamples`, `gpuTotalMs`                                                                                                                                                        | front-end getters over `Scene` getters                                                                                    |
| `ViewBuffers`, `Renderer.readViewBuffers`                                                                                                                                                      | `Scene.readViewBuffers`, labels from the instance table                                                                   |
| `Renderer.bind`                                                                                                                                                                                | front-end fields, set by `bind`                                                                                           |
| `Renderer.init`                                                                                                                                                                                | backend init, then front-end init                                                                                         |
| `Renderer.models`, `session`, `particles`, `feedback`                                                                                                                                          | front-end, front-end, `fx/`, front-end                                                                                    |
| `beginView`                                                                                                                                                                                    | front-end; draws nothing                                                                                                  |
| `beginFrame`                                                                                                                                                                                   | front-end quality and particle limit, then `Scene.beginFrame` (dynamic resolution, GPU timer)                             |
| `renderView`                                                                                                                                                                                   | front-end fill and `Scene.draw`                                                                                           |
| `endFrame`                                                                                                                                                                                     | `Scene.present`                                                                                                           |
| `draw2D`                                                                                                                                                                                       | `Scene.draw2D`, reading the `draw2d.ts` list (16383 quads, 512 batches, `draw2d.ts:25-28`)                                |
| `textureModeChanged`, `shutdown`                                                                                                                                                               | `resources.textureModeChanged`, nothing                                                                                   |
| `SoundListener`                                                                                                                                                                                | `audio/sound_listener.ts`; not a renderer type                                                                     |
| `rBound.rFrame`, `rBound.rWorld`, `rBindScene`                                                                                                                                                 | front-end fields, set by `bind`                                                                                           |
| `rBound.rDebugserver`, `rSetDebugServer`                                                                                                                                                       | front-end field and `setDebugServer`                                                                                      |
| `createThreeRenderer().camera`, `scene`                                                                                                                                                        | unchanged: compose hands them to WebXR                                                                                    |

## Games

`GameManifest` (`src/game-api/game_module.ts`, `games/<game>/manifest.ts`) is
what every realm loads; it imports nothing from `src/server/`. `GameModule`
(`games/<game>/game.ts`) is the server half and holds its `manifest`.
`ClientGame` is the client half. A game registers all three, from compose,
never from a module body. [Stage 4](stage-4-separate-realms.md)'s PR 12b made
the split; `server` is null on the page once stage 4 PR 11 removes the page's
server. `agent` is a field of the registration, from `ClientGame.agent`, as
below, since the harness is in `apps/headless/`. Stage 7's `install` is on the
server module (`GameModule.install`).

```ts
export interface RegisteredGame {
  readonly manifest: GameManifest;
  /** The server half; null on a page with no server (after stage 4 PR 11). */
  readonly server: GameModule | null;
  /** Null on a dedicated server, which imports no client module. */
  readonly client: ClientGame | null;
  /** What the agent harness knows about this game, or null. */
  readonly agent: AgentGame | null;
}

export interface GameRegistry {
  /** Throws on a second game with the same manifest.name. */
  registerGame(game: RegisteredGame): void;
  /**
   * The game called name, or DEFAULT_GAME when name is null; warns and gives
   * the default for a name nobody registered.
   */
  chooseGame(name: string | null): RegisteredGame;
  /** The game called name, or null, with no warning (the Worker's lookup). */
  findGame(name: string): RegisteredGame | null;
}
```

The order, and who calls what:

1. `productsSet` (`apps/web/src/main.ts:24`), before any URL or pak code.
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
   realm's game API exists, before the first map. A game with no TypeScript
   entities has no `install`.

The dedicated server does the same with `client: null` (`apps/room-server/game_server.ts:460-494`
today). The server worker takes the page's game name if it is registered and
otherwise chooses from the paks, as now (`server_worker.ts:225`).

**As built (item 7).** `createGameRegistry` (`src/games/registry.ts`) makes a
registry per realm, so a process that boots twice registers twice without
tripping the duplicate check. It imports no game. Two lists fill it:
`registerServerGames` (`src/games/server_games.ts`, `client: null`, `agent:
null`) for the dedicated server and the Worker, and `registerPlayableGames`
(`src/games/client_registry.ts`, both halves and the agent's data) for the page
and the headless host. `contentGame` and `fixedGame` keep their names and make
their registry when `choose()` runs, not on import; `choose()` returns the
`RegisteredGame`, and the page and the headless host throw if its `server` is
null until PR 11. `findGame` is an addition: the Worker's lookup of the page's
game must not warn when the page's game is one only the page has (a test's
stub), as `isGameName` didn't. The agent's data reaches the client as
`ClientPlatform.agent` (`src/wire/client_setup.ts`), null for `NO_AGENT_GAME`.

**Content is not part of a game's registration.** The plan has games own their
content rules and products: each game's folder defines its `GameContent` and
`products.ts`, and compose reads the build's default game's before anything is
chosen. **Known limit:** games in one build cannot have different content rules;
accepted for now. `GameContent`
(`game_module.ts:100`) describes the data (mission packs, the registered
picture) and is needed at step 3, before any game is chosen; `registry.ts` gives
every game Quake's (`registry.ts:26`). `GameChoice` (`game_module.ts:406`) keeps its
shape, `{ content, choose() }`, built by compose from the content and the
registry, so `headlessInit` and `fixedGame` do not change.

`id1` and `hipnotic` both run `quake`: neither names a module, so both get
`DEFAULT_GAME` (`registry.ts:32`). Hipnotic is a flag on Quake's content
(`src/games/quake/content.ts:68-73`), not a second module.

`registerGame` takes no pak rules. `PakRule` stays a private type
(`products_port.ts:11`); the game's `products.ts` fills `PlatformProducts`
(`products_port.ts:55`) for `productsSet`.

**The agent harness.** The target layout puts it in `apps/headless/`
([structure review](structure-review-2026-12.md)), and `src/` may not import
`apps/`. `ClientGame.agent` (`game_module.ts:388`) therefore moves to
`RegisteredGame.agent`. The `AgentGame` type stays in `src/game-api/agent_game.ts` as a contract, the game's data stays in `src/games/`, and
whatever composes a harness passes it in, using `NO_AGENT_GAME` for a game
with none. The harness folder moves at the freeze, with the `window.icaro` agent
verbs in the web app that need it.

## UI

In-game menus stay engine-drawn, on the 2D draw path. Only the launcher
(`apps/web/src/intro.ts`) is DOM, and it is not behind this port.
`a11y_mirror.ts` keeps mirroring the open menu into the DOM for accessibility.

The menu is already retained: `ClientMenuState` (`game_module.ts:223`) holds a
cursor, a grab flag, a name and rows of `ClientMenuRow` (`game_module.ts:212`:
`id`, `label`, `kind`, `value`). `a11y_mirror.ts` renders it as a DOM listbox
that follows the cursor (`a11y_mirror.ts:8-10`), reading it every
`A11Y_MENU_POLL_MS` (`a11y_mirror.ts:21`) because building it allocates.

The port is that state, which the mirror and the agent read. Input still goes to
the game as keys (`GameClient.keydown`); there is no second input path.

- `kind` gains documented values: `slider` (`value` is the position, with new
  `min` and `max`), `pic` (`value` is the pak path) and `text` (`value` is the
  string; new `caret`). The row under `cursor` has focus, so there is no second
  focus flag.

The menus are drawn by `GameClient.drawMenu` (`game_module.ts:285`) over the 2D
command list; it does not change. Console text stays on that list and is not a
menu row. The mirror stays in `platform/browser/`, and nothing under `ui/`
touches the DOM at import time.

## Audio

The mixer (`audio/`) picks channels and computes left and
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
  (`changepitch`) is `pfFixme` (`server_builtins.ts:2009`) and turns an entity, not a
  sound.
- Looping comes from the clip (`output.ts:1189-1192`). The master gain is the
  `volume` cvar (`output.ts:233-235`). The underwater worklet sits between it
  and the output (`output.ts:279-281`).
- WebAudio needs a new source node per start. That is per sound, as now, not per
  frame.
- The client program's streams and reverbs (`stream.ts`, `reverb.ts`)
  join the graph through `sOutputNodes` (`output.ts:109`). Both are WebAudio
  through and through, so they move to `platform/browser/audio/` with the device
  and reach the mixer through a small port of their own, shaped in that PR.
- Music stays behind the existing `AudioDriver` in `audio_port.ts`, implemented
  by `cd_audio.ts`. The port's `getAudioContext` goes; the browser code shares
  the context directly.
- A headless host passes no device, and sound stays off, as now
  (`host.ts:37`).

As built in item 9 (`src/platform/ports/audio_device.ts`), the interface has
what the mixer turned out to need beyond the above:

- `time` and `sampleRate`. `paintedtime`, a channel's end and the stream's
  queued time run off the output clock, which stops while the device is
  suspended, so a host clock would not do.
- `ended` is true whenever nothing plays (never started, stopped, ran out, or a
  start that failed). The mixer polls it at the top of `sUpdate` and in
  `sndPickChannel` in place of the old `onended` handler.
- `stream` (`AudioStreamOut`: `open`, `queued`, `queue`, `stop`) and `reverb`
  (`AudioReverbOut`: `select`, `clear`) are the small ports for the client
  program's audio. `stream.ts` and `reverb.ts` split in place: the checks, the
  conversion, the slots and the impulse responses stay in `audio/`, and the
  graphs are in `platform/browser/audio/web_audio_stream.ts` and
  `web_audio_reverb.ts`.
- A host passes an `AudioOutput` (`ClientPlatform.audio`), not a device:
  `open(voices, gain)`, called by `sInit` after the `nosound` checks, and
  `decode(file, rate)` for Ogg, Opus, MP3 and FLAC effects, which was
  `sample_cache.ts`'s `OfflineAudioContext`. With none, nothing is decoded.
- The two worklet processors (`waterfx_worklet.ts`, `stream_worklet.ts`) are in
  `platform/browser/audio/` too, moved there by a mechanical PR of their own.
  They import nothing, and the browser code loads them by URL.

## PRs and gates

The [migration plan](structure-migration-plan.md) makes stage 6 a behaviour
gate, one PR for each row or item here. So every PR below runs the content sweep
(`docs/wiki/games.md`), the netplay baseline (`deno task netplay` against
`docs/netplay-baseline-2026-12.md`) and the browser smoke test, plus what it
names. All of them aim to keep the pixels; a `tools/bench` checksum that moves is
explained in the PR.

The producers import three (`scene_passes.ts`, `world_surfaces.ts`, `mesh.ts`,
`points.ts`, `model_upload.ts`), so the renderer is six PRs. PR 1 creates
`scene_port.ts`, `Scene` with its `tables`, and `src/render/frontend/`; each
later PR adds its own tables and calls. Until the last, the backend may still
read old state for what has not moved.

| PR | Moves                                                                                                                                  | Also run                                                                                                       |
| -- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1  | The port's first piece, with `ParticlePools`; particles split, `part_*` to `fx/`, `ParticleSink` off the renderer                      | `deno task ci`; `icaro-browser-check`: rocket trail, rain, a two-view frame                                    |
| 2  | Texture and mesh handles: `model_upload.ts` split, `GpuTexture` gone                                                                | tests for handle disposal; browser check: external textures, a level change                                    |
| 3a | World visibility to the front-end: leaf marking, fat PVS, the walk and its chains, `surfaceVisible`; frustum culling; XR culling from `readHeadPose` | tests that visibility matches today's on E1M1, lq_e1m1 and a synthetic map; browser: water, skybox, mirrors |
| 3b | World lightmap building and dynamic light marking to the front-end (`lightmap.ts`, `dynamic_light.ts` split), in two PRs: `dynamic_light.ts`, then `lightmap.ts`                           | tests of the built texels; browser: stains, dynamic lights, `.lit` colour                                      |
| 3c | `WorldDesc` and `loadWorld` (`world_surfaces.ts` `glBuildLightmaps`, `world_meshes.ts`); sky seen                                    | tests of the descriptor; browser: a level change, water, skybox                                                |
| 4a | Instances: the table and its fill, alias and sprite rows (`mesh.ts`), lerp, viewmodel, render keys; brush rows written, drawn from the entity until 3c | tests of the instance columns; browser: player, monster, weapon, team colours                                  |
| 4b | Skins by handle (`player_skin`, `csqc_skin`), the backend's cache by key (`EntitySlots` go), `createAliasMesh`, in PRs of their own: the cache first | as 4a                                                                                                          |
| 5  | Passes: `scene_passes.ts` split, `ViewRecord`, skyroom, mirror, polys, debug lines, view buffers                                           | browser: a CSQC program with two `renderscene`s and a target; `r_showbboxes 1`                                 |
| 6  | Move the client-facing types to `view_port.ts` and `SoundListener` to `audio/`, delete `render_port.ts`; add the two folder rules      | `deno task layers`; browser check                                                                              |

Every file in `src/render/` that imports `sim/model/`, `client/` or
`render/bound.ts` today, plus `csqc_skin.ts`, is listed once, under the PR that leaves
it on one side (PR 3's files across 3a, 3b and 3c). "Split" files put their Quake half in the front-end (or `fx/`)
and their three.js half in the backend; an earlier PR may already take a part.

| PR | To the front-end or `fx/` | Split                                                                                                                                                               | Stays in the backend, reads the port only                                              |
| -- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1  | `r_part_cap`              | `r_part`, `r_part_script`                                                                                                                                           | `gl_materials`                                                                         |
| 2  |                           | `gl_model_upload`, `gl_md5`, `gl_skel`                                                                                                                              |                                                                                        |
| 3  | `gl_frustum`              | `gl_rsurf`, `gl_surf_polys`, `gl_lightmap`, `gl_rlight`, `gl_surf_anim`, `gl_surf_state`, `gl_water`, `gl_warp`, `gl_skychain`, `gl_mirrorchain`, `gl_world_meshes` | `gl_world_arrays`                                                                      |
| 4  |                           | `gl_playerskin`, `gl_mesh`, `gl_brush`, `gl_csqcskin`                                                                                                               |                                                                                        |
| 5  |                           | `scene_passes`, `gl_rdebug`, `gl_rmisc`, `r_state`, `three_renderer`                                                                                                    | `gl_rmirror`, `gl_screenwarp`, `gl_gamma`, `gl_softemu`, `gl_viewbuffers`, `gl_warmup` |
| 6  |                           | `glquake`                                                                                                                                                           |                                                                                        |

Then:

7. `registerGame`, from compose, with the agent field. Tests: the registry, the
   unknown-name warning; the dedicated server starts Quake and Icaro; `id1` and
   `hipnotic` choose `quake`.
8. The menu state's new row fields, in the menus and the mirror. Tests:
   each menu's rows; browser check of the main menu with the keyboard and touch.
9. `AudioDevice`. Browser check: a gunshot, a looping ambient, the underwater
   filter, a music track, a CSQC reverb. A test that a headless start makes no
   `AudioContext`.

None of these change movement or the protocol.
