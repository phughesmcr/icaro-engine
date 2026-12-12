# Performance audit

12 December 2026. Read-only audit of `src/` (Three.js and the JS heap). Open
work: [perf](../wiki/perf.md). No low-end device was measured.

Measured already: median frame 2.0–6.7 ms WebGPU and 2.2–9.2 ms WebGL2 at 4×
CPU throttle; JS heap 66.5 MB on `lq_e1m1`; 597 KB gzip before the first frame.
Proposed targets: 16.7 ms a frame (8.3 ms with touch) on a flagship phone;
`lq_e1m1` under 70 MB JS heap and 3 s to load.

Brush models and paks stay resident after load, on the page and on the worker,
and the worker builds a draw BSP it never uploads. The frame pays for map-wide
water, underwater faces with frustum culling off, and a full lightmap-block
upload on WebGPU whenever a dynamic light moves. World textures keep their
8-bit mip chain after the RGBA atlas upload. The server tick allocates a trace
per move and rebuilds the weapon-model string per client. Startup fetches each
pak twice, in series, and the page waits on the worker's copy.

This pass confirmed the following, which were already known:

- World solids are merged by texture array and map region (`gl_world_batch.ts`,
  `three_batched_mesh.ts`). Water was not.
- World model typed-array views are about 11 MB. Textures keep a CPU copy after
  upload, about 19 MB native. That 19 MB is the RGBA atlas (one copy). C3 is an
  additional 8-bit mip chain.
- Agent API, transports, touch, and WebMCP are eager, about 48 KB gzip.
  `chase.ts` is imported statically from `cl_main.ts` and `cl_host.ts` and also
  dynamically from `view.ts`; the dynamic import does not keep it off the
  bundle.
- `WEBGL_provoking_vertex` (`src/platform/browser/gl_provoking.ts`) fixed ANGLE
  rebuilding index buffers for flat varyings. Three.js does not emulate
  provoking vertex. Its WebGL2 backend prefixes integer and `uint` varyings
  with `flat`
  (`node_modules/three/src/renderers/webgl-fallback/nodes/GLSLNodeBuilder.js:1290-1292`).
  `BatchedMesh`'s batch id is a `uint` varying
  (`node_modules/three/src/nodes/accessors/Batch.js:108`). If the extension is
  missing, any index-buffer rebuild is ANGLE. No second emulation trigger
  showed up in Icaro's shaders. Bone indices are stored as floats. World
  batches are non-indexed. Lightmaps and world textures are RGBA8.

## Summary

The 66.5 MB figure is one map on the main thread. The server worker keeps a
second BSP and a second pak, and the next map leaves the previous brush model
in `known[]`.

1. C1. `clearAll` drops GPU textures and leaves each map's BSP slabs and object
   graph in `known[]`, so the second map keeps the first (~11 MB of slabs, plus
   one object per vertex, edge, and surface, on each thread).
2. C4. A pak of 64 MiB or less stays fully resident on both the page and the
   worker; the worker does not play sounds or draw.
3. C2. With client assets disabled, the worker still allocates `Texture.pixels`
   and the draw BSP (vertices, edges, surfaces, light).
4. B4. A moving dynamic light re-uploads a whole 64 KiB lightmap block on
   WebGPU, and a second copy when that block also has a standalone texture.
   WebGL2 sends the dirty rows.
5. B1. Water is one map-wide batch per texture. `r_wateralpha` below 1 turns
   draw merging off, so translucent water is one draw per surface.
6. A1. Every server trace does `new Trace()` (the object, two `Float32Array`s,
   and a `Plane`). A grounded player does that up to about seven times a tick.
7. A2. Every client datagram rebuilds the weapon-model string a character at a
   time, then scans the precache list.
8. B2. Underwater faces share one batch with frustum culling off, so one PVS
   face draws the rest of that texture's underwater set.
9. C3. World textures keep the 8-bit mip chain after the RGBA atlas upload.
   Picmip and context restore do not read it.
10. E1. Boot waits for the worker to download the paks the page already has, and
    the page loads pak0, pak1, … one after another.

## Rules a fix must respect

- No allocation on hot paths.
- Quake behaviour unchanged: entity link order, float32 rounding, QC VM memory,
  and wire, demo, and save formats.
- `src/core/` must not import `three`. Only `src/app/` imports `src/render/`.
- Explicit null checks (`x !== null`).
- A timing change is judged by interleaved A/B runs against a 5% gate.

## Findings

The first ten follow the summary order. The rest follow.

### C1. Brush models stay resident after a map change

**Area:** C. **Location:** `src/core/model/model_cache.ts:618` (`clearAll`),
called from `src/core/host/host.ts:210` via `src/core/server/sv_main.ts:3019` at
the start of `svSpawnServer`. Submodels share the arrays
(`src/core/model/mod_brush.ts:457`).

**What happens:** `clearAll` disposes GPU textures, clears `_threeTextures`,
and sets `needload` on non-alias models. It leaves `vertexes`, `edges`,
`surfaces`, `nodes`, `leafs`, `planes`, `clipnodes`, `textures[].pixels`,
`lightdata`, `visdata`, and `entities` on the `Model` in `known[]`.

**Frequency:** Once per distinct map, retained for the session, on both
threads.

**Cost:** *Needs measurement* per map. The known ~11 MB typed-array slabs are
this payload and are not freed. One `MVertex`, `MEdge`, `MSurface`, `MPlane`,
`MNode`, `MLeaf`, and `DClipNode` object sits on top of each element.

**Fix:** After the GPU dispose, null those brush fields on every non-alias
model. The next `loadModel` already re-reads the pak
(`src/core/model/model_cache.ts:717`). Leave alias models and their `texels`
(`src/core/model/mod_alias.ts:410`).

**Risk:** A holder of a previous map's surface or hull across `hostClearMemory`
would see null. Alias skins stay.

**Verify:** Heap snapshot after `lq_e1m1`, then `lq_e1m2`. The e1m1 `Model`
should retain the name and `needload` only. Do this on the main thread and the
worker.

### C4. Each thread keeps the whole pak at or under 64 MiB

**Area:** C. **Location:** `src/core/pak/pak_readers.ts:35`
(`COM_LAZY_PAK_SIZE`). `loadPackFile` sets `pack.data`
(`src/core/pak/pak_fs.ts:1822`, `src/core/pak/pak_format.ts:412`). The page
mounts at `src/app/engine_start.ts:389`; the worker mounts the same URLs at
`src/app/server_worker.ts:230`. `comLoadFile` then copies each file into a new
`ArrayBuffer` (`src/core/pak/pak_fs.ts:1637`).

**What happens:** At or under 64 MiB the browser holds the pak body on that
heap. Above it, non-deferred entries stay on `file.data` and are never cleared
(`src/core/pak/pak_readers.ts:254`, `src/core/pak/pak_fs.ts:1419`). Maps over
32 KiB are deferred (`src/core/pak/pak_readers.ts:78`). Sounds, models, and
`progs.dat` are not (`src/core/pak/pak_readers.ts:45`).

**Frequency:** Once per thread, for the session. The `loadFile` copy is a peak
per file, then garbage. The archive is not.

**Cost:** *Needs measurement* of that pak's `byteLength` on each heap. The
threshold that forces a full load is 64 MiB. Whether the measured LibreQuake
pak is under that line is still open.

**Fix:** Open the worker's paks lazily even under 64 MiB, and defer `sound/`
and `gfx/` there. The worker does not play sounds
(`src/app/server_worker.ts:13`). Leave the client archive so picmip and sound
reloads still have a source.

**Risk:** A server builtin that reads a deferred file has to go through
`comEnsureFile`. Maps already do (`src/core/client/cl_parse.ts:847`).

**Verify:** `pack.data.byteLength` on main and worker after the menu and after
`lq_e1m1`. Worker `file.data` should not include wavs.

### C2. The worker builds a draw BSP it never uploads

**Area:** C. **Location:** `src/app/server_worker.ts:238` sets
`modSetLoadClientAssets(false)`. `src/core/model/bsp_geometry.ts:303` still
allocates `tx.pixels` and calls `glLoadTexture`
(`src/core/model/bsp_geometry.ts:330`), which returns null with no uploader
(`src/core/model/mod_shared.ts:53`). `modLoadBrushModel`
(`src/core/model/mod_brush.ts:318`) still builds vertices, edges, surfaces,
light, and hulls.

**What happens:** `loadClientAssets` only skips external images, `.lit`, and
MD5 (`src/core/model/bsp_external.ts:159`, `src/core/model/bsp_geometry.ts:341`).
The worker still allocates texture pixels and the draw BSP. The client must
keep hulls: prediction walks `cl.worldmodel.hulls`
(`src/core/client/cl_pred.ts:1092`, `src/core/client/pmove.ts:590`).

**Frequency:** Per map, on the worker, retained until C1 is fixed.

**Cost:** *Needs measurement* of the worker heap after `lq_e1m1`. Texture
pixels there are `floor((width * height / 64) * 85)` bytes per miptex
(`src/core/model/bsp_geometry.ts:288`), with no RGBA image beside them.

**Fix:** When `modHasUploader()` is false, skip the `tx.pixels` copy and
`glLoadTexture`. Keep `name`, `width`, and `height` so `DP_QC_GETSURFACE` can
still return a texture name (`src/core/server/pr_surfaces.ts:31`). Defer
vertices, edges, and surfaces until the first `getsurface`. Keep nodes, leafs,
planes, clipnodes, and hulls on both threads.

**Risk:** A mod that calls `getsurface` on the first frame pays a hitch if
those lumps were deferred. Vanilla physics does not read them. Whether
LibreQuake's `progs.dat` calls it is still open.

**Verify:** Main-thread heap against the worker heap on the same map. After the
skip, the worker has hulls and no `Texture.pixels`.

### B4. WebGPU re-uploads a full lightmap block when a dynamic light moves

**Area:** B. **Location:** `src/render/gl_lightmap.ts:504-617`,
`src/render/gl_lightmap.ts:652-687`, `src/render/gl_rsurf.ts:1032-1034`.
`BLOCK_BYTES` is `256 * 256 * 4` (`src/render/gl_lightmap.ts:790`).

**What happens:** Dynamic lights rewrite a plane and grow a dirty rectangle.
WebGL2's `copyTextureToTexture` sends those rows. WebGPU's `needsUpdate` sends
the whole 256×256 RGBA block. A block also sampled on its own
(`lightmapGpuUsed`: brush models, lit water, a world batch that missed the
array) is sent again as a standalone texture. Mono light is stored as RGBA
(`src/render/gl_lightmap.ts:358-365`). `r_dynamic` defaults to 1
(`src/render/glquake.ts:287-293`).

**Frequency:** Every frame a dynamic light touches a surface.

**Cost:** *Estimate* 64 KiB per modified block per frame on WebGPU, 128 KiB
when `lightmapGpuUsed` is set, times the blocks the light covers. WebGL2 sends
`BLOCK_WIDTH * rect.h * 4` of that plane. *Needs measurement* of bytes queued
in `writeTexture` during a rocket volley, and whether that shows up in GPU
time.

**Fix:** On WebGPU, `writeTexture` with the origin and size of `theRect`, into
the array layer and, only if `lightmapGpuUsed` is set, into the standalone
texture. Keep the CPU block; the next frame's lights read it.

**Risk:** A partial write that misses a row leaves a stale luxel. Both backends
have to show the same light. R8 for mono maps would be a shader and format
change; `.lit` and stains already write RGBA.

**Verify:** Byte counts around `rUploadLightmapRect` with a moving dlight,
WebGPU against WebGL2. A/B frame time in a lit corridor, 5% gate. The light
picture has to match.

### B1. Water is one map-wide batch per texture, and translucent water is one draw per surface

**Area:** B. **Location:** `src/render/gl_water.ts:685-726`,
`src/render/gl_water.ts:901-916`, `src/render/gl_water.ts:973-986`,
`src/render/three_batched_mesh.ts:105-110`. World solids are split by region at
`src/render/gl_world_meshes.ts:350-368`. Lit water builds a material per
lightmap block at `src/render/gl_water.ts:339-361`.

**What happens:** Liquids group only by texture and, when lit, by lightmap
block. Each group is one `BatchedMesh`. `r_wateralpha` defaults to 1
(`src/render/glquake.ts:280-286`), so opaque water keeps `sortObjects` false
and adjacent runs merge. Below 1, `sortObjects` is true and the draw update
uses Three.js's list, which does not merge neighbours. WebGPU has no multi-draw
(`src/render/gl_world_batch.ts:7-9`). Lit water also sets `lightmapGpuUsed`, so
that block is uploaded as its own texture as well as an array layer (B4).

Two `MeshBasicNodeMaterial`s share one WebGPU pipeline when they emit the same
shader string (`node_modules/three/src/renderers/common/Pipelines.js:192-198`
and `444-446`). The backend key is blend, depth, side, formats, and vertex
layout (`node_modules/three/src/renderers/webgpu/WebGPUBackend.js:2479-2508`),
not the texture object. A lit-water material per lightmap block is extra
bindings and one node-build per material (`Node.customCacheKey` is the node
id, `node_modules/three/src/nodes/core/Node.js:741-744`), not an extra
pipeline. The draw-count and triangle cost is unchanged. Confirmed in Three.js
0.187.

**Frequency:** Every frame a water batch's bounds meet the frustum. The
unmerged list is every frame the liquid is translucent. Opaque water still
draws every PVS surface of that texture once any of the batch is on screen.

**Cost:** *Needs measurement* of `BatchedMesh` draws and
`renderer.info.render.triangles` for one water texture at `r_wateralpha` 1 and
below 1, on both backends. An unmerged translucent batch is one draw per
surface on WebGPU and one `multiDrawArrays` slot per surface on WebGL2. The
comment on a map-wide world batch is +7 to +19% triangles
(`src/render/gl_world_meshes.ts:350-354`). Water has that shape and is not
region-split.

**Fix:** Split water on the same region grid as world solids. Keep `sortObjects`
off where surfaces do not overlap in screen space. Point lit water at the
lightmap array (`lmPage` on the vertex, as world batches do) so one material
covers every block.

**Risk:** Translucent water has to stay back-to-front where layers overlap
(`src/render/gl_water.ts:982-985`). A region split changes which faces share a
draw. `FrontSide` on batched water stands in for the BSP walk's side test
(`src/render/gl_water.ts:690-694`).

**Verify:** `renderer.info.render.calls` and `.triangles` with water on screen,
A/B frame time, 5% gate, both backends. A heap snapshot should show one turb
material per texture.

### A1. Every collision trace allocates a Trace

**Area:** A. **Location:** `src/core/server/world.ts:1690`, constructor
`src/core/server/world.ts:96-105`. Callers on the tick: ideal pitch
`src/core/server/sv_user.ts:373`, stuck test `src/core/server/sv_phys.ts:1083`,
fly/walk `src/core/server/sv_phys.ts:511`, friction
`src/core/server/sv_user.ts:422`.

**What happens:** `svMove` returns a new trace because callers can still hold
the previous one when QuakeC touch runs another move. Each trace is the object,
a `Float32Array(3)` for `endpos`, a `Plane`, and another `Float32Array(3)` for
the normal. The player's on-ground datagram calls `svSetIdealPitch`
(`src/core/server/sv_main.ts:1987`), which traces up to `MAX_FORWARD` of 6
(`src/core/server/sv_user.ts:363`). `svCheckStuck` traces once per walking
player even at zero velocity (`src/core/server/sv_phys.ts:1268`).

**Frequency:** Per server tick, in the worker (`src/core/host/host.ts:852-859`)
or on the page when `sv.active`.

**Cost:** Four objects per trace. *Estimate* for one grounded player: 2–7
traces a tick (ideal pitch often returns early) × 4 × 72 Hz ≈ 600–2000
short-lived objects a second, before monsters, missiles, and doors. The hidden
class is stable. The cost is young-generation GC. *Needs measurement* of the
real trace count while standing still.

**Fix:** `svMoveInto` already fills a caller-owned trace. Ideal pitch, friction,
and the stuck test finish with the trace before the next `svMove` and do not
run QuakeC in between, so each can use one module-level `Trace`. Fly-move and
`svPushEntity` hold the trace across `svImpact`, which can call `svMove` again,
so those need a LIFO pool: checkout, release after the last read, and a
function that returns a trace transfers ownership. Past the pool depth,
allocate as today.

**Risk:** Releasing a trace that a touch function is still reading changes the
hit normal and the entity that was hit. A missed release only allocates, which
is today's behaviour. Prediction already uses scratch traces
(`src/core/client/pmove.ts:197-198`); this change is the server. A clobbered
server trace can desync prediction, so the mismatch test is part of the gate.

**Verify:** Allocation sampling on the worker for a still, grounded player on
`lq_e1m1`, then running into a step. Server-tick time, 5% A/B, plus a
prediction-mismatch test.

### A2. Weapon model string rebuilt every client datagram

**Area:** A. **Location:** `src/core/server/sv_main.ts:2117`, decoder
`src/core/progs/progs.ts:387-392`, precache scan
`src/core/server/sv_main.ts:2826-2829`.

**What happens:** Every spawned client's datagram resolves `weaponmodel` by
decoding the progs string a character at a time (`s += String.fromCharCode`),
then comparing that string to each precached name. Opcode compares already use
`prStrcmpOfs` and do not build strings.

**Frequency:** Per client per server tick, including while standing still
(`svSendClientDatagram` always writes clientdata,
`src/core/server/sv_main.ts:2648`).

**Cost:** *Estimate* two allocations per character, then one flattened string
at the compare. A 16-character `progs/v_shot.mdl` is about 30 objects per tick
per client, plus a linear scan of the precache list.

**Fix:** Walk `prStringsData` from the field offset and compare bytes to
`sv.modelPrecache[i]` with `charCodeAt`. Cache the index on the client while
the offset is unchanged. Skip the cache when the offset falls in the
`pr_string_temp` window.

**Risk:** Caching a temp-string offset returns the previous weapon after that
slot is reused. A byte compare with no cache does not change the index on the
wire.

**Verify:** Allocation sampling of `prGetString` during a still player. The
model index must match a full string lookup, including a temp-string
`weaponmodel`.

### B2. Underwater faces are one batch and are never frustum-culled

**Area:** B. **Location:** `src/render/gl_world_meshes.ts:367-368`,
`src/render/gl_world_meshes.ts:426-434`,
`src/render/gl_world_meshes.ts:688-716`.

**What happens:** `SURF_UNDERWATER` faces go through the texture-array merge,
then all land in cell 0. `frustumCulled` is false because the warp can move
vertices 8 units past the static bounds. Instance visibility is PVS-only. One
underwater surface in the PVS draws every other PVS underwater surface in that
texture array, and the batch sphere cannot drop the mesh.

**Frequency:** Every frame on a map with underwater faces, whenever any of them
is in the PVS.

**Cost:** *Needs measurement* of triangles with `r_novis 0`, looking away from
most of the underwater PVS. Same class of overdraw as the map-wide prototype in
`src/render/gl_world_meshes.ts:350-354`. Draw count stays low because runs
still merge.

**Fix:** Split underwater batches by region. Pad each batch's bounding sphere
by 8 units and leave `frustumCulled` on.

**Risk:** A sphere short by those 8 units drops a face the warp still puts on
screen. The warp picture must stay the same.

**Verify:** `renderer.info.render.triangles` on a map with a lot of
`SURF_UNDERWATER`, view inside the PVS aimed at dry ground. 5% frame-time
gate, both backends.

### C3. World textures keep an 8-bit CPU copy after the RGBA upload

**Area:** C. **Location:** `src/core/model/bsp_geometry.ts:303` copies every mip
into `Texture.pixels` (`src/core/model/mod_types.ts:449`).
`src/render/gl_model_upload.ts:102` builds an RGBA `Uint8Array` and a second
one for fullbrights (`src/render/gl_model_upload.ts:136`).
`src/render/gl_world_arrays.ts:200-207` copies those into one array buffer and
repoints `image.data` at that layer. Three.js keeps that image on
`source.data`. `Texture.pixels` is never cleared.

**What happens:** After `worldarraysBuild`, the live RGBA copy is the array
buffer. That is the known ~19 MB upload source, including fullbrights, and it
is one copy: the per-texture RGBA array becomes unreachable. The 8-bit mip
chain is a separate JS copy. The same texels also still sit in `pack.data`
(C4).

**Frequency:** Per map, client only, retained with the model.

**Cost:** *Needs measurement* of the sum of `floor((width * height / 64) * 85)`
over the world textures. Relative to an RGBA mip0 of the same dimensions that
is about 0.33×. *Estimate.* `gl_picmip` shrinks only the RGBA
(`src/render/glquake.ts:495`).

**Fix:** Null `tx.pixels` after `glLoadTexture` and after `rInitSky` has read
the sky (`src/render/gl_model_upload.ts:254`). Picmip already reapplies from
the pak on the next load. Context restore marks the RGBA images `needsUpdate`
(`src/render/gl_lightmap.ts:626`, `src/render/gl_draw2d.ts:536`) and does not
re-read `Texture.pixels`. Keep alias `header.texels`
(`src/core/model/mod_alias.ts:411`) and 2D page pixels
(`src/core/draw/draw2d.ts:322`).

**Risk:** Nulling pixels before sky init breaks the sky. The pak entry is still
held (C4), so a later picmip reload still has a source.

**Verify:** Snapshot `Texture.pixels` byte length against the world-array
buffers on `lq_e1m1`, then after a context-loss restore and after `gl_picmip 1`
plus a map restart.

### E1. The page waits while the worker downloads paks the page already has

**Area:** E. **Location:** `src/app/engine_start.ts:389` awaits
`comAddPakSequence`. `src/app/engine_start.ts:472` then awaits
`serverWorkerStart`, which resolves on the worker's `ready`
(`src/app/server_worker_link.ts:198`). The worker awaits each mount
(`src/app/server_worker.ts:230`) before `hostInit`
(`src/app/server_worker.ts:246`). The page's `hostInit` runs after that
(`src/app/engine_start.ts:535`). `addPakSequence` awaits pak0, pak1, … one at a
time (`src/core/pak/pak_fs.ts:1908`).

**What happens:** Pak bytes are fetched twice, and the second fetch blocks the
page. The numbered paks on one thread do not overlap either.

**Frequency:** Once per page load.

**Cost:** *Needs measurement* of the waterfall from `paks-start` to `host-init`
(`src/app/engine_start.ts:433`, `src/app/engine_start.ts:540`).

**Fix:** Start the worker with the same URLs before the page finishes reading
bodies, and let the two fetches overlap. Fetch a thread's pak0, pak1, …
together. Do not transfer `pack.data`; that detaches the page's copy.

**Risk:** A worker that fails to start still falls back to the in-page server
(`src/app/engine_start.ts:481`).

**Verify:** Performance timeline of the two `pak0.pak` responses. They should
overlap, and `host-init` should not sit behind the worker's copy.

### A3. HUD numbers become strings every rendered frame

**Area:** A. **Location:** `src/games/quake/sbar_common.ts:302`,
`src/games/quake/sbar.ts:492`. The bar is rebuilt every frame
(`src/games/quake/sbar.ts:962-963`). Default `viewsize` 100 and classic
`hudstyle` set `sbLines` to 48 (`src/games/quake/gl_screen_hud.ts:91-92`).

**What happens:** Health, armor, and ammo go through `String(Math.trunc(num))`.
The four inventory counts also `padStart`. The modern HUD uses the same
`sbarDrawNumWith` (`src/games/quake/sbar2.ts:498-519`). Deathmatch adds frags
and a ping string (`src/games/quake/sbar.ts:620`,
`src/games/quake/sbar.ts:1095`).

**Frequency:** Per rendered frame, up to `host_maxfps` 250.

**Cost:** *Estimate* 7 strings per frame on the default classic HUD, about
400–1000 a second at 60–144 Hz. Small next to A1. FPS, clock, and netgraph
strings are rebuilt only when the value changes
(`src/core/draw/gl_screen.ts:1236-1239`, `1311-1314`, `827-831`).

**Fix:** Draw digits by integer division into the existing `drawCharacter` /
`drawPic` calls. Inventory still reads three characters and skips spaces
(`src/games/quake/sbar.ts:493-500`). Keep the rightmost `digits` and the minus
sign.

**Risk:** A value longer than the field, or a negative, has to produce the same
glyphs. `666` for the invulnerability disc is one of those
(`src/games/quake/sbar.ts:1030`).

**Verify:** Screenshot the HUD at health 100, 5, 0, −1, and 1000, classic and
modern. The alloc sample should show those `String` / `padStart` sites gone.
Frame-time A/B is optional.

### A4. A new Usercmd every tick

**Area:** A. **Location:** `src/core/client/cl_main.ts:1855`, constructor
`src/core/client/client.ts:54-55`. The fields are copied into the prediction
ring (`src/core/client/cl_pred.ts:655-656`).

**What happens:** Each sent move allocates a command and a 3-float view-angle
array, stores it on `cl.cmd`, and copies it into the ring. The next tick drops
the object. Render frames between ticks reuse `_accumulateCmd`.

**Frequency:** Per server tick (72 Hz at the default `host_maxfps` 250, because
isolation sends only on a tick).

**Cost:** Two objects per tick, about 144 a second. *Estimate.*

**Fix:** One module-level `Usercmd`. `clBaseMove` and `inMove` already write
into the object they are given. `src/core/client/view.ts:388` only reads
`cl.cmd.forwardmove` later in the same frame.

**Risk:** Low if the object is not replaced until the next `clSendCmd`. The
ring already holds its own copy.

**Verify:** Allocation sample around `clSendCmd`. Forward move must still stop
pitch drift.

### B5. Every visible brush model is removed and added each frame

**Area:** B. **Location:** `src/render/gl_rsurf.ts:414`,
`src/render/gl_brush.ts:556-563`, `src/render/gl_brush.ts:370-372`. Alias
models stay and are removed only when they were not drawn
(`src/render/gl_rmain.ts:1824-1829`).

**What happens:** `rDrawWorld` calls `rRemoveBrushEntityGroups`, which `remove`s
every brush group that was in the scene. Each brush that passes `rCullBox` is
`add`ed again. Children already have `matrixAutoUpdate` false
(`src/render/gl_brush.ts:281`). The group is posed every frame, which doors
need.

**Frequency:** Every frame, once per visible brush (doors, buttons, plats,
illusionary brushes).

**Cost:** *Needs measurement* of `scene.add` / `remove` and of Three's
render-list build. *Estimate* is one detach and one attach per visible bmodel
per frame, a CPU cost, not a GPU upload. Whether each add bumps the render-list
version was not confirmed in Three's `Object3D.add`.

**Fix:** Leave the group in the scene and set `visible` from the cull result.
Keep the pose update.

**Risk:** A group left `visible` after a failed cull draws at the last pose.
`r_drawworld 0` and the skyroom's second walk both call
`rRemoveBrushEntityGroups`; those paths still have to hide groups.

**Verify:** `renderer.info.render.calls` stable across frames in a room of
doors. CPU time in `rDrawBrushModel`, 5% frame-time gate. A door that leaves
the frustum must disappear the same frame.

### B3. The BSP walk frustum-culls; the batches draw the whole PVS

**Area:** B. **Location:** `src/render/gl_rsurf.ts:225-245`,
`src/render/gl_rsurf.ts:317-327`, `src/render/gl_rsurf.ts:421-422`,
`src/render/gl_world_meshes.ts:764-796`.

**What happens:** `rRecursiveWorldNode` drops nodes outside the frustum, marks
`surf.visframe`, and skips backfaces. `rUpdateWorldVisibility` never reads
`surf.visframe`. It shows an instance when any of its leaves has the PVS
`visframe`, and only when the view leaf changes. Inside one leaf, every PVS
surface in a batch whose sphere hits the frustum stays drawn. Regions of 512
units (`src/render/gl_world_meshes.ts:357-358`) limit that to a cell. Textures
that miss the texture array stay one batch per texture and lightmap
(`src/render/gl_world_meshes.ts:256-289`) with no cell split. Per-instance
frustum and sort are off on purpose: both were on, they re-uploaded the
indirect texture every frame, and turning them off halved a busy E1M1 view
(`src/render/gl_world_meshes.ts:675-686`).

**Frequency:** Every frame. The visibility bits change only when the view leaf
changes.

**Cost:** *Needs measurement* of triangles inside one 512-unit cell that fail
the frustum or the backface test. The +7–19% figure is the old map-wide batch,
and regions already cut that down.

In Three.js 0.187, `setVisibleAt` returns immediately when the instance is
already in that state
(`node_modules/three/src/objects/BatchedMesh.js:1177-1188`). A bit that
actually flips sets `_visibilityChanged`. The draw update then walks every
instance, rebuilds the draw list, and marks the whole indirect texture
(`BatchedMesh.js:1585-1588`, `1789-1793`). That texture is `ceil(sqrt(N))²`
uint32s, not `N` (`BatchedMesh.js:369-377`). WebGPU runs this from
`node_modules/three/src/nodes/accessors/Batch.js:178-180`. Calling
`setVisibleAt` on an unchanged bit does not upload. One real flip in a batch
still rebuilds that batch's draw list and uploads the whole indirect texture.
Skyrooms start disabled (`src/render/gl_sky.ts:230`), so the twice-a-frame
visibility pass is off the default path.

**Fix:** After the walk, `setVisibleAt` only where the bit changed, using
`surf.visframe` and the side test the walk already did. Leave
`perObjectFrustumCulled` false. A batch with no bit changes must not set
`_visibilityChanged`.

**Risk:** Updating visibility every frame reintroduces the indirect-texture
upload this code was written to avoid. World faces are one-sided, so the walk's
backface test is the Quake behaviour. If triangles fall and frame time rises,
the upload won and the change should not land.

**Verify:** Triangle counter and a CPU profile of `rSetWorldBatchVisibility`
plus indirect-texture uploads, leaf held still, then while turning. 5%
frame-time gate.

### B7. Merged world vertices are wider than the surface data

**Area:** B. **Location:** `src/render/gl_world_meshes.ts:227-231`,
`src/render/gl_world_meshes.ts:603-654`, `src/render/gl_surf_polys.ts:271-275`.
The 3.15M-vertex batch is this layout
(`src/platform/browser/gl_provoking.ts:9-12`).

**What happens:** Merged batches are non-indexed, so a triangle fan is stored
as three vertices per triangle. Each corner is position, a normal constant for
the surface, uv, uv1, `lmStyles` as four normalized bytes, and `texLayer` plus
`lmPage` as float32. That is 52 bytes a corner. `texLayer` and `lmPage` are one
value for the whole surface (`src/render/gl_world_meshes.ts:651-653`).

**Frequency:** Uploaded at map load. Fetched every frame for every visible run.

**Cost:** *Estimate* 52 bytes per expanded vertex. At 3.15 million vertices that
is about 156 MiB of attributes if they all sit in merged batches. A quad is 6
corners against 4 indexed vertices. `Uint8` for `texLayer` and `lmPage` drops 6
bytes a corner, about 18 MiB at that count. `lq_e1m1` is much smaller. *Needs
measurement* of `renderer.info.memory.geometries` on a live map. This is GPU
memory, not the JS heap target.

**Fix:** Store `texLayer` and `lmPage` as unnormalized `Uint8` and convert in
the vertex stage, which the shader already does
(`src/render/gl_materials.ts:591-612`). Indexing is a larger change: the merge
kernel treats a missing index as byte stride 1
(`src/render/three_batched_mesh.ts:114-115`), so indexed batches have to merge
on index ranges.

**Risk:** `Uint8` layer ids must match the array layer. Integer vertex
attributes are an ANGLE emulation path; unnormalized `UNSIGNED_BYTE` consumed
as a float is the safer of the two and needs a WebGL2 check. Indexing must not
change winding.

**Verify:** `renderer.info.memory.geometries` before and after on a large BSP2
map. GPU frame time, 5% gate, both backends. A capture should show the same
pixels.

### B8. Static objects skip updateMatrix and still update matrixWorld

**Area:** B. **Location:** `src/render/gl_surf_state.ts:54-64`. Three.js:
`node_modules/three/src/core/Object3D.js:1710-1717`
(`matrixWorldAutoUpdate` defaults true), `Object3D.js:1154-1171` and
`1190-1220`, called from
`node_modules/three/src/renderers/common/Renderer.js:1104`.

**What happens:** `rSetStatic` sets `matrixAutoUpdate` false and leaves
`matrixWorldAutoUpdate` at its default. Each frame the renderer calls
`scene.updateMatrixWorld()`. The scene's own `matrixAutoUpdate` is still true,
so `updateMatrix()` sets `matrixWorldNeedsUpdate` and forces every descendant.
A child with `matrixAutoUpdate` false still runs `multiplyMatrices` because
`matrixWorldAutoUpdate` stayed on. The Icaro comment puts this at about 1000
objects on `lq_e1m1`. The non-XR camera already writes `matrixWorld` itself and
turns both flags off (`src/render/gl_rmain.ts:588-590`).

**Frequency:** Every frame, for every static object under the scene.

**Cost:** *Needs measurement* of time inside `updateMatrixWorld` on `lq_e1m1`.
One matrix multiply per object. It will not show up in `renderer.info`. Likely
under a millisecond on desktop, which is why it is not in the top ten until a
phone profile says otherwise.

**Fix:** Set `matrixWorldAutoUpdate` false on the world group and on batches
whose local matrix is identity, and recompute them when `scene.scale` changes.
Brush children keep following their group.

**Risk:** An XR scale applied a frame late, or a brush child that no longer
inherits its group's pose, is a visible break. Non-XR world batches are
identity under an identity group, so a frozen `matrixWorld` matches what they
have now.

**Verify:** CPU profile of `updateMatrixWorld` with XR off, then a headset
session that scales the scene.

### B9. Warmup misses the first alias, entity-alpha, and gamma programs

**Area:** B. **Location:** `src/render/gl_warmup.ts:65-130`,
`src/render/gl_warmup.ts:172-177`. Alias materials are created on first draw
(`src/render/gl_mesh.ts:968-986`). Entity-alpha clones change `transparent`,
`depthWrite`, and side (`src/render/gl_entalpha.ts:85-95`). Gamma and the
softemu LUT shader are built on first use (`src/render/gl_gamma.ts:178`,
`src/render/gl_softemu.ts:166-192`).

**What happens:** `compileAsync` covers the live scene plus stand-ins for one
water texture, sky, a sprite, particles, the screen warp, and the view blend.
The alias comment says one pipeline is shared, so that hitch is once per map.
Defaults keep gamma off (`src/core/client/view.ts:441`) and `r_softemu` at 0.
`r_waterwarp` defaults to 1 and is in the warmup. The wait is capped at 1500 ms
(`src/render/gl_warmup.ts:37`).

**Frequency:** Once per map, on the first frame that needs the missing program.

**Cost:** *Needs measurement* of the warmup log line against a GPU capture of
the first frame with a monster, a translucent entity, or `gamma` not equal to
1. A hitch, not the median frame.

**Fix:** Add one skinned and one unskinned alias stand-in, and one transparent
alias clone, to `rWarmupExtras`. Compile the gamma material only when `gamma`
or `contrast` will make `rPostprocessWanted` true.

**Risk:** Unused programs lengthen the loading plaque. A stand-in whose
attributes do not match the real mesh compiles a program the real mesh will not
use.

**Verify:** `renderer.info.programs` stable across the first frame that shows a
monster, both backends.

### C5. Precached sounds keep PCM and a float32 buffer across maps

**Area:** C. **Location:** `precache` defaults to 1
(`src/core/sound/snd_dma.ts:141`). `sLoadSound` stores resampled samples
(`src/core/sound/snd_mem.ts:166`). First play keeps an `AudioBuffer` at 11025 Hz
(`src/core/sound/snd_dma.ts:1156`, `src/core/sound/sound.ts:34`). `knownSfx` is
cleared only in `sShutdown` (`src/core/sound/snd_dma.ts:275`). Cap is
`MAX_SOUNDS` 2048 (`src/core/common/engine_defs.ts:74`).

**What happens:** `sc.data` is read only to fill that buffer
(`src/core/sound/snd_dma.ts:1159`). `loadas8bit` defaults to 0
(`src/core/sound/sound.ts:141`), so an 8-bit wav stays 1 byte per sample in
`sc.data` and 4 bytes per sample in the `AudioBuffer`. The wav bytes are also
inside `pack.data` when C4 applies.

**Frequency:** PCM at map precache. `AudioBuffer` per sound actually played.
Names accumulate across maps until 2048. Client only.

**Cost:** *Needs measurement* of the sum of `sc.data.length` after precache,
plus `4 * sc.length` once played.

**Fix:** Null `sc.data` after `sGetAudioBuffer`. If the context is recreated,
set `cache` null so `sLoadSound` reads the pak again. Drop `knownSfx` entries
whose names are not on the new precache list inside `hostClearMemory`.

**Risk:** A sound started in the same turn it is precached still needs
`sc.data` until `sGetAudioBuffer` runs.

**Verify:** Snapshot `knownSfx` sample bytes after `lq_e1m1` precache, after
firing a weapon, and after changing maps.

### C6. Lightmap CPU data is a padded RGBA copy, and the dynamic-light plane is allocated up front

**Area:** C. **Location:** `src/render/gl_lightmap.ts:790`,
`src/render/gl_lightmap.ts:962`. `lightdata` is a separate slice of the lighting
lump (`src/core/model/bsp_external.ts:258`) and stays, because dynamic lights
read `surf.samples`.

**What happens:** `rBuildLightmapPlanes` allocates `BLOCK_BYTES` times
`lightmapCount` for each style plane and for the dynamic-light plane. Mono
samples are 1 byte in `lightdata` and 4 bytes in the atlas, plus block padding.
The atlas is disposed on the next `glBuildLightmaps`
(`src/render/gl_lightmap.ts:900`). This is not a map-change leak. Context
restore re-uploads it (`src/render/gl_lightmap.ts:621`).

**Frequency:** Per map, client only, freed on the next map's lightmap build.

**Cost:** *Needs measurement* of `lightmapCount`. Bytes are
`262144 * lightmapCount * (lightmapPlanes + 1)` for a mono map. *Estimate* from
those constants. `lightdata.byteLength` is extra and smaller.

**Fix:** Allocate the dynamic-light plane on the first dynamic light. Keep the
style-plane atlas and `lightdata`.

**Risk:** A light on the first frame after the map must find the plane already
allocated, or the first upload misses a frame.

**Verify:** `lightmapCount` and `_lightmapShared[*].byteLength` on `lq_e1m1`,
against `model.lightdata.byteLength`.

### C7. The slabs are one object per element, and hulls are flattened again

**Area:** C. **Location:** vertices `count * 12`
(`src/core/model/bsp_geometry.ts:379`), edges `(count + 1) * 8`
(`src/core/model/bsp_geometry.ts:424`), surfaces `count * 28` with
`MAX_DLIGHTS` 64 (`src/core/model/mod_types.ts:527`,
`src/core/common/engine_defs.ts:153`), nodes `count * 24`
(`src/core/model/bsp_tree.ts:376`), clipnodes `count * 8`
(`src/core/model/bsp_tree.ts:558`). Planes are allocated `count * 2`
(`src/core/model/bsp_tree.ts:98`) and the upper half is never filled
(`src/core/model/bsp_tree.ts:123`). The client copies hulls into `PmHullFlat`
(`src/core/client/pmove.ts:443`). The server does the same in `HullFlat`
(`src/core/server/world.ts:885`) and adds `LeafTree`
(`src/core/server/world.ts:598`).

**What happens:** The known ~11 MB is the slabs. Each element is also an
object, and `planes` has an unused second half. The flat hulls are the trace
path. The `DClipNode` and `MPlane` objects stay after the copy. Flats are built
on the first trace and kept in a `WeakMap` keyed by the clipnode array.

**Frequency:** Per map, per thread.

**Cost:** Object headers *need measurement*. One flat hull is
`29 * clipnodeCount` bytes *estimate* before allocator padding, twice on the
client (hull 0 and the shared hull 1/2 array) and again on the worker. No
reader of the unused plane half showed up.

**Fix:** Stop allocating the unused plane half if a test confirms nothing
indexes it. Leave `PmHullFlat` and `HullFlat`. Replacing the per-element
objects with the slabs is a large change and has to keep link order and float32
results.

**Risk:** WinQuake allocates the back planes. Dropping the empty half is safe
only while nothing indexes them.

**Verify:** `model.planes.length` against `numplanes`, and `PmHullFlat` byte
length against the clipnode slab, on one map.

### E2. Map precache parses the BSP and converts the palette on the main thread

**Area:** E. **Location:** `src/core/client/cl_parse.ts:883`
(`clLoadPrecache` from `clParseServerInfo`). Palette loop
`src/render/gl_model_upload.ts:108`. External images are already parallel
(`src/render/gl_model_upload.ts:425`).

**What happens:** Signon runs `comLoadFile` (a full copy, C4) and
`modLoadBrushModel` synchronously, then a JS loop from palette index to RGBA,
on the turn that blocks the first frame of the map. The worker parses the same
BSP on its own thread and produces no RGBA (C2).

**Frequency:** Per map load, main thread.

**Cost:** *Needs measurement* of the `clLoadPrecache` turn.

**Fix:** Parse the BSP and run the palette loop in a short-lived worker, and
post back the slabs and the RGBA array. Keep the same float32 reads and the
same `gl_picmip` size (`src/render/glquake.ts:495`).

**Risk:** High. A worker that rounds differently, or that applies picmip
differently, shows up as seams and bad lightmaps. The server worker cannot do
this while it has no uploader.

**Verify:** Profile the signon turn. The RGBA loops and `loadVertexes` /
`loadFaces` should leave the main thread. Pixel compare of lightmaps and world
textures against the current path.

### E3. Modules needed only later sit on the first-frame graph

**Area:** E. **Location:** agent barrel `src/app/engine_start.ts:122`
(`src/core/agent/agent.ts:38` re-exports navigation, which imports the server
world at `src/core/agent/agent_nav.ts:30`). Transports
`src/app/net_browser.ts:10` from `src/app/engine_start.ts:82`. Touch
`src/platform/browser/in_web.ts:77` from `src/app/engine_start.ts:98`
(`nipplejs` itself is dynamic, `src/platform/browser/touch/touch.ts:1743`).
WebMCP `src/app/engine_start.ts:120`, cvar default 0
(`src/platform/browser/webmcp.ts:20`). Also on that graph: touch editor
`src/platform/browser/in_web.ts:98`, WebXR `src/app/engine_start.ts:97` and
`src/platform/browser/webxr.ts:6` (imports `three`, `three/webgpu`, and
`three/tsl`; `xrInit` at `src/app/engine_start.ts:588`), CD audio
`src/app/engine_start.ts:122`. `chase.ts` is static from
`src/core/client/cl_main.ts:128` and `src/core/client/cl_host.ts:49`; the
dynamic import in `src/core/client/view.ts:1175` does not keep it off the
bundle.

**What happens:** The known ~48 KB gzip group (agent, transports, touch,
WebMCP) is on the first-frame graph, and so are the touch editor, WebXR, and
CD audio. `window.icaro` is installed at `src/app/engine_start.ts:590` and does
nothing until called.

**Frequency:** Once, parsed before the first frame.

**Cost:** The 48 KB gzip figure stands for the four known groups. The extras
*need measurement*. The measured first-frame bundle is 597 KB gzip.

**Fix:** Dynamic-import `agent.ts`, `net_browser.ts`, `touch.ts`,
`touch_editor.ts`, `webmcp.ts`, `webxr.ts`, and `cd_audio.ts` at first use.
Keep `chase.ts` static and delete the dynamic import in `view.ts`. Call
`xrInit` from the XR button path.

**Risk:** The VR button and `window.icaro` have to exist before a user or a
test reaches for them. A dynamic import that races `?map=` has to be awaited on
that branch (`src/app/engine_start.ts:594`).

**Verify:** The first-frame graph without those modules, then with them after
opening touch settings, the VR button, or `icaro.help`. Gzip of the first-frame
chunk before and after.

### D1. The QuakeC interpreter loop sits in try / finally

**Area:** D. **Location:** `src/core/progs/pr_exec.ts:465` through
`src/core/progs/pr_exec.ts:973`.

**What happens:** Every statement runs inside this `try`. The `finally` always
restores `prDepth`, `localstackUsed`, `prXfunction`, and `prExitDepth`. The
opcode `switch` uses integer literals (`src/core/progs/pr_exec.ts:489-493`).
There is no allocation on the opcode path. TurboFan can compile `try` /
`finally`. The handler edge and the size of `prRun` are why it might stay on
Maglev.

**Frequency:** Per QuakeC statement, per server tick.

**Cost:** *Needs measurement.* If `--trace-opt` shows `prRun` optimized and
staying optimized, leave it.

**Fix:** Only if the trace says it is not optimized. Move the `while` into an
inner function. The inner `catch` writes the statement index and rethrows. The
outer `finally` keeps the unwind. The integer case labels stay in the inner
function.

**Risk:** A `TypeError` from a bad edict must still reach `prCheckBadEdict`
(`src/core/progs/pr_exec.ts:958-961`). Dropping the `finally` leaves the VM
stack deep after a host error.

**Verify:** `--trace-opt` and `--trace-deopt` on a bot match before any split.
A/B the server tick only if the function is actually unoptimized.

## Checked and fine

### Frame and server tick

Client prediction traces are scratch (`src/core/client/pmove.ts:197-198`).
Slide buffers in `src/core/common/nq_phys.ts` are module-level. Hull midpoint
pools are preallocated (server 32, `src/core/server/world.ts:55-56`; client
fills once per depth). `svMoveInto`, touch traces, and push vectors are
scratch. `pfTraceline` builds its `Trace` once
(`src/core/server/pr_cmds.ts:729`). Edict and global vector views are cached on
first read. Classic particles are typed arrays (`src/render/r_part.ts:864-975`).
2D quads are typed-array command lists (`src/core/draw/draw2d.ts:125-130`).
`drawCharacter` does not allocate. Center print draws by index. Packet-entity
states grow once. `clc_move` slots are preallocated. The host frame's `try`
wraps the tick; it does not put a handler inside the tick body.

### Renderer

Post passes are skipped at default gamma, contrast, `r_softemu`, and scale
(`src/render/gl_gamma.ts:139-150`). Underwater warp with identity gamma draws
to the canvas and never allocates `warpTarget`. Particles and 2D quads upload
with `updateRanges`. Alias poses lerp on the GPU. Map change disposes world
and water batches, their materials, lightmap textures, brush geometries, and
entity meshes. No `onBeforeRender` hook is registered under `src/render/`.
World batches set `sortObjects` and `perObjectFrustumCulled` false. The
renderer has `sortObjects` false. World texture layers are copied once into the
array and the source view is repointed, so those RGBA pixels are not stored
twice (the extra copy is the 8-bit chain in C3). `r_shadows`, `gl_finish`, and
`r_mirroralpha` default off the expensive path. `vid_dynres` defaults off.

### Heap and startup

Edicts start at 1024, not 32000 (`src/core/server/sv_main.ts:3057`). VM buffers
and temp strings are well under a megabyte, and only the worker loads
`progs.dat` when the server runs there. PVS scratch grows to one row and is
capped. Under 64 MiB, `file.data` is a view of `pack.data`, not a second cache
(`src/core/pak/pak_fs.ts:549`). External image decodes already use
`Promise.all`. `zip.js` and the tracker WASM are dynamic imports. No
multi-megabyte table is built at import time. Import-time objects include 1024
sound channels (`src/core/sound/sound.ts:136`).

### V8 shapes

The `Trace` hidden class is stable. No hot `delete`, no mixed-kind arrays, and
no string-keyed `Map` on the tick turned up in the frame pass. D1 is the one
function worth a `--trace-opt` look.

## Open questions

- Is the 66.5 MB snapshot main-thread only? The worker heap is separate and,
  from this code, holds another BSP and another pak.
- Is the LibreQuake pak that was measured under or over 64 MiB? That chooses
  `pack.data` versus lazy `file.data`, and it decides how large C4 actually is.
- `lightmapCount` and the sum of `Texture.pixels.byteLength` on `lq_e1m1` turn
  C3 and C6 from formulas into bytes.
- Does LibreQuake's `progs.dat` call `DP_QC_GETSURFACE`? If it does not, the
  worker can defer surfaces without a hitch on that map.
- No low-end device has been measured. The 2.0–9.2 ms medians are a desktop at
  4× CPU throttle. B1, B2, B4, and B7 are the ones most likely to move a phone,
  and each needs the measurement named on that finding.
- Whether each `scene.add` of a brush group bumps Three's render-list version
  (B5). `Object3D.add` was not opened.

## Coverage

Files read for this audit.

### Frame and server

`src/core/host/host.ts`, `src/core/host/client_host.ts`,
`src/core/client/cl_host.ts`, `src/core/client/cl_main.ts`,
`src/core/client/cl_input.ts`, `src/core/client/cl_pred.ts`,
`src/core/client/pmove.ts`, `src/core/client/view.ts`,
`src/core/client/client.ts`, `src/core/client/part_script.ts`,
`src/core/client/part_type.ts`, `src/core/client/part_surface.ts`,
`src/core/draw/gl_screen.ts`, `src/core/draw/scr_state.ts`,
`src/core/draw/draw2d.ts`, `src/core/draw/gl_draw.ts`,
`src/core/server/world.ts`, `src/core/server/sv_phys.ts`,
`src/core/server/sv_user.ts`, `src/core/server/sv_main.ts`,
`src/core/server/pr_cmds.ts`, `src/core/server/progdefs.ts`,
`src/core/progs/pr_exec.ts`, `src/core/progs/progs.ts`,
`src/core/progs/progs_state.ts`, `src/core/progs/pr_edict.ts`,
`src/core/progs/pr_builtins.ts`, `src/core/progs/pr_common.ts`,
`src/core/common/nq_phys.ts`, `src/core/common/engine_defs.ts`,
`src/core/common/protocol_defs.ts`, `src/core/common/msg_io.ts`,
`src/core/console/cvar.ts`, `src/core/console/cvar_registry.ts`,
`src/core/sound/snd_dma.ts`, `src/core/model/model.ts`,
`src/games/quake/sbar.ts`, `src/games/quake/sbar2.ts`,
`src/games/quake/sbar_common.ts`, `src/games/quake/gl_screen_hud.ts`,
`src/render/gl_draw2d.ts`, `src/render/r_part.ts`, `src/render/r_part_script.ts`.

### Renderer

Under `src/render/` except `src/platform/browser/gl_provoking.ts` and
`src/platform/browser/vid.ts`: `gl_world_batch.ts`, `three_batched_mesh.ts`,
`gl_surf_state.ts`, `gl_world_meshes.ts`, `gl_world_arrays.ts`, `gl_rsurf.ts`,
`gl_water.ts`, `gl_lightmap.ts`, `gl_materials.ts`, `gl_warmup.ts`,
`gl_postprocess.ts`, `gl_screenwarp.ts`, `gl_gamma.ts`, `gl_softemu.ts`,
`vid_dynres.ts` (header and the step table), `gl_frustum.ts`, `gl_provoking.ts`,
`gl_mesh.ts`, `gl_skel.ts`, `gl_brush.ts`, `gl_entalpha.ts`, `gl_rmain.ts`,
`gl_model_upload.ts`, `glquake.ts`, `r_part.ts`, `r_part_script.ts` (upload
path), `gl_surf_polys.ts`, `gl_viewbuffers.ts` (header), `gl_contextloss.ts`,
`vid.ts` (renderer flags), `gl_sky.ts` (skyroom enable and clear).

### Heap and startup

`src/app/engine_start.ts`, `src/app/server_worker.ts`,
`src/app/server_worker_link.ts`, `src/app/net_browser.ts`, `src/app/main.ts`,
`src/app/render_browser.ts`, `src/core/model/mod_types.ts`,
`src/core/model/mod_brush.ts`, `src/core/model/bsp_geometry.ts`,
`src/core/model/bsp_tree.ts`, `src/core/model/bsp_external.ts`,
`src/core/model/bspfile.ts`, `src/core/model/model_cache.ts`,
`src/core/model/mod_shared.ts`, `src/core/model/mod_alias.ts`,
`src/core/pak/pak_fs.ts`, `src/core/pak/pak_format.ts`,
`src/core/pak/pak_readers.ts`, `src/core/pak/pak.ts`, `src/core/server/world.ts`,
`src/core/server/sv_main.ts`, `src/core/server/pr_surfaces.ts`,
`src/core/progs/progs.ts`, `src/core/progs/pr_edict.ts`,
`src/core/host/host.ts`, `src/core/client/cl_parse.ts`,
`src/core/client/cl_main.ts`, `src/core/client/cl_host.ts`,
`src/core/client/cl_pred.ts`, `src/core/client/pmove.ts`,
`src/core/client/view.ts`, `src/core/client/chase.ts`,
`src/core/sound/snd_dma.ts`, `src/core/sound/snd_mem.ts`,
`src/core/sound/sound.ts`, `src/core/agent/agent.ts`,
`src/core/agent/agent_nav.ts`, `src/render/gl_model_upload.ts`,
`src/render/gl_world_arrays.ts`, `src/render/gl_lightmap.ts`,
`src/render/gl_draw2d.ts`, `src/render/glquake.ts`,
`src/platform/browser/gl_contextloss.ts`, `src/platform/browser/in_web.ts`,
`src/platform/browser/webmcp.ts`, `src/platform/browser/webxr.ts`,
`src/platform/browser/touch/touch.ts` (imports and the dynamic `nipplejs`
import), `src/platform/browser/touch/touch_editor.ts` (header),
`src/platform/browser/audio/cd_audio.ts` (header).

### Three.js 0.187

Sources opened for B1, B3, and B8:
`node_modules/three/src/objects/BatchedMesh.js`,
`node_modules/three/src/core/Object3D.js`,
`node_modules/three/src/renderers/common/Renderer.js`,
`node_modules/three/src/renderers/common/Pipelines.js`,
`node_modules/three/src/renderers/webgpu/WebGPUBackend.js`,
`node_modules/three/src/nodes/core/Node.js`,
`node_modules/three/src/nodes/accessors/Batch.js`,
`node_modules/three/src/renderers/webgl-fallback/nodes/GLSLNodeBuilder.js`,
`node_modules/three/src/textures/DataTexture.js`,
`node_modules/three/src/textures/Texture.js`.
