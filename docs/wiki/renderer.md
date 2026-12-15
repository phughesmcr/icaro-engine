# Renderer

Drawing the world, models, sky, water, lights, particles and the 2D layer, on
Three.js's `WebGPURenderer` with a WebGL2 fallback. Loading models is on
[model](model.md), the screen and HUD on [client](client.md), and WebXR on
[mobile](mobile.md).

## In the code

- `src/render/`: the three.js renderer; `frontend/` is what core fills it with;
  `shared/` is the cvars and table storage both read;
  `apps/web/src/render_browser.ts`.
- `src/ui/`: 2D drawing (`canvas.ts`, `text.ts`, `pics.ts`, `primitives.ts`,
  `draw_init.ts`, `draw2d.ts`); `src/fs/wad.ts` and `src/fs/image.ts`.
- `src/fx/`: the particles with no three.js. `particle_script.ts` is the
  scripted particles; `particles.ts` is the legacy pool, spawners and physics,
  which `src/render/particles/points.ts` draws; `particle_cap.ts` is the
  adaptive cap, paced by dynamic resolution's controller (`src/util/dynres.ts`).
- `src/platform/ports/scene_port.ts`: what the backend draws (stage 6's scene
  port), so far the particle pools; `src/render/scene_tables.ts` allocates
  them. The client's particle calls are `src/client/particle_sink.ts`.
- Tests: `tests/render/`, `tests/ui/`, `tests/fx/`.

## References

`WinQuake/gl_*.c` (GLQuake), extended as QuakeSpasm and Ironwail do. Scripted
particles follow Quakespasm-Spiked's `r_part_fte.c` in full.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| Fence textures | QS, IW | done | #253 |
| Lit water (`r_litwater`) | QS, IW | done | #303 |
| Entity `.scale` | QS, IW | done | #299, #473 |
| Skyrooms | QSS, FTE | done | #868, #983 |
| Scrolling sky computed per pixel (no sky ripples at `gl_subdivide_size` seams); one polygon per sky face | IW, QS | done | #1041, #1059 |
| `r_softemu`, `r_scale`, `r_showtris`, `r_showbboxes` | IW | done | #289 |
| `r_drawworld 0` hides the world's surfaces, water and sky, in single player only | QS | done | #1112 |
| Player colours on any alias entity whose `colormap` names a player (corpses), kept when the player leaves | QSS | done | #1045 |
| Fat PVS of the view origin in a leaf with a liquid surface (no seeing through walls at a waterline) | QS, IW | done | #1047 |
| Alpha edge fix on `MF_HOLEY` skins, 8-bit sprites and replacement textures | QS, IW | partial | only world fences and 32-bit sprites have it |
| `.pcx` and `.jpeg` images, and skybox faces in any image format | QS, IW, QSS | done | #973 |
| `.lmp` and `.dds` images | IW, QSS | missing | |
| `r_skyalpha`, `r_fastsky` | QS, IW | missing | |
| `skywind` | IW | missing | |
| `r_oldskyleaf` | QS, IW | missing | |
| `r_oldwater`, `r_waterquality` | QS | missing | |
| `r_quadparticles` | QS | missing | |
| `gl_zfix` | QS, IW | missing | |
| Entity box filters, links and health colours (`r_showbboxes_*`) | IW | missing | |
| `r_noshadow_list` | QS, IW | done | #1077 |
| `colormod` | QSS, FTE | missing | |
| `r_pos` | QS, IW | done | #1081 |
| `devstats` | QS, IW | missing | needs counters from many modules and a HUD panel |
| `r_clearcolor` | QS, IW | done | #1069 |
| `r_drawflat` | id, QS | missing | |
| `r_stereo`, `r_stereodepth` | QS | missing | |

### Scripted particles

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| `r_part` configs, `effectinfo.txt`, temp entities, rain and snow, trails, beams, decals, ramps, `r_effect` and `r_trail` | QSS | done | #878 to #960 |
| Colour and motion keys, spawn modes and trail shapes | QSS | done | #948 to #950, #969 |
| `texture`, `tcoords`, `atlas`, `blend` in `r_part` | QSS | done | #967 |
| `spark`, `linespark`, `sparkfan` and `normal` types, type inference, `r_part_sparks*` | QSS | done | #968 |
| `lightradius` and the other light keys, `r_lightflicker` | QSS | done | #960 |
| Splat decal from `clipbounce -2` | QSS | done | #960 |
| A full pool recycles old particles | QSS | done | #951 |
| Legacy effect names, `r_partredirect`, namespaces | QSS | done | #954 |
| `r_part_density`, `r_bouncysparks`, `r_particle_tracelimit`, `r_partinfo` | QSS | done | #956 |
| Draw order, `r_part_maxdecals` | QSS | done | #969 |
| `r_beaminfo` | QSS | done | #972 |
| `.traileffectnum` and `.emiteffectnum` on an entity with no model | FTE | missing | they emit nothing, as in Quakespasm-Spiked |
| `svcfte_particle2`, `3` and `4` | FTE | missing | |
| Lower particle limit while a touch device's frames are slow (`r_part_adaptive`) | Icaro | done | #937 |

Client QuakeC's particle builtins are on [quakec](quakec.md).

### A lost GPU context

Three.js can't restore a lost WebGL2 context or WebGPU device, so the renderer
is disposed and a new one is made (`src/platform/browser/context_loss.ts`):
WebGL2 on `webglcontextrestored`, WebGPU at once. If no new device can be had
(the adapter is asked for again after a second), or three new ones in a row are
each lost within 5 s of being restored, the page shows an error that asks for a
reload. A device lost for good in the engine's first 10 s reloads the page by
itself, once: Safari on an iPhone can lose its GPU process as a page loads, and
only another page gets an adapter then. Three.js is given the new device, so it has no WebGL2 fallback to try on
the used canvas. A live WebXR session ends with the old renderer. CSQC render
targets come back blank until the program draws them again, as
`CSQC_RendererRestarted` asks it to.

## Open issues

- `r_part_adaptive` doesn't limit id's own particles.
- Whether the order of alpha passes should follow Ironwail's
  `R_GetEffectiveAlphaMode` is not settled.
- Not compared by eye: dynamic lights and `r_litwater` against the references,
  and fences on Quoth and Arcane Dimensions maps. (unchecked)
- Weak and mobile GPUs haven't been tried with lightmap dynamic lights, and
  `vid_vsync` was checked at 120 Hz only. (unchecked)
- On the CI runner's software WebGPU adapter, `icaro.screen_rgba` and the
  `screenshot` command read back an empty frame (all zero, alpha included), as
  does a page screenshot. Agents on such a device get no pixels from either; the
  browser smoke test skips its status bar check there and logs the adapter.
  (#1027)

## Projects

| Project | Status | PR |
| --- | --- | --- |
| Scripted particles as Quakespasm-Spiked's, in full | done | #951, #954, #956, #960, #967, #968, #969, #972, #976, #979, #980, #983 |
| FTE's stains on world surfaces (`r_stains`) | done | #970 |
| `BatchedMesh`'s private members in one adapter, checked at `rInit` (`batched_mesh.ts`) | done | #1003 |
| 2D on the GPU (`Draw2D`): the HUD, menus, console and CSQC 2D builtins as one command list, drawn in an orthographic pass into the game canvas, or in WebXR into a target the HUD quad shows. Step 1, the list, atlas and pass behind `r_draw2d`: done (#1024). Step 2, `r_draw2d` defaults to 1: done (#1027). Step 3, `?scale=`, `r_scale` and `vid_dynres` render the 3D view into a smaller target (Ironwail `r_scale`) and the canvas keeps its size: done (#1029). Step 4, the XR HUD from a render target, the menu pointer surface on the game canvas, and the Canvas 2D overlay, `draw_tint.ts`, `canvas2d.ts` and `r_draw2d` removed: done (#1038). Not checked on a real headset or a real low-end device | done | #1024 |
| A deeper pass on Three.js (instanced world and particles, GPU lighting) | later | |
| The scene port ([stage 6](../design/stage-6-contracts.md#prs-and-gates)). PR 1: the legacy particles stepped once a frame into `ParticlePools` with no three.js, the scripted step out of the draw, `ParticleSink` off the renderer: done (#1194). The three-free particle files moved to `fx/` and dynamic resolution's controller to `util/`: done (#1196). PR 2a: textures are handles (`Texture.glTexture`, the skin and sprite slots and the sky layers hold numbers, -1 for none, never reused), with `SceneResources` texture members (`scene_port.ts`) and the table in `render/texture_handles.ts`; `GpuTexture` is gone: done (#1197). PR 2b: alias meshes are handles too (`AliasHdr.mesh`, given by the uploader's alias hooks), and the table in `render/mesh_handles.ts` holds what was on the header: the pose templates, the shared index and uvs, the skeletal template and the cull sphere: done (#1211). PR 3a: the world's visibility in the front-end (`frontend/world_vis.ts`: the leaf marking with the fat PVS at a water portal, the BSP walk and its chains, and `surfaceVisible`, one byte a surface in `Scene.tables.world`, which the world and water batches read), the frustum and `rCullBox` in `frontend/view_frustum.ts`, and XR culling from `Scene.readHeadPose` (-1 outside XR): done (#1221). The uploader's Quake half is in the front-end (`frontend/model_upload.ts`: the loading model owns each handle, and the paletted and sprite loads go through `SceneResources`); its sky, warp, alias and MD5 hooks followed with the wiring. PR 3b, first part: dynamic lights' Quake side in the front-end (`frontend/dynamic_light.ts`: the light styles' values, marking lights on surfaces with `r_dlightpvs`, `rPushDlights`, `rLightPoint`, and the marks' state that was on `rState`); the backend keeps the coronas and the screen blend. PR 3b, second part: the lightmap blocks' Quake side in the front-end (`frontend/lightmap.ts`: placing surfaces, the planes' bytes, dynamic light and stain texels, and the pages' changes in `Scene.tables.lightmaps`, a rectangle and plane bits a page); the backend makes the textures over the bytes and uploads what the changes mark, and the shader reads `Scene.tables.styles`. PR 4a: the instance table (`Scene.tables.instances`) filled in the front-end (`frontend/instances.ts`: which entities a pass draws and in what order, the viewmodel and mirror-body rows, the alias lerp and transform, the sprite frame and axes, shadow and gun flags, and render keys, which replace the backend's owner set), with alias, sprite and weapon draws reading their rows. PR 4b, first part: the backend's alias and sprite meshes and materials kept in a record per render key (`draw_cache.ts`), which `rNewMap` disposes, instead of on the entity; the brush groups stay on it until 3c. PR 4b, second part: player and CSQC coloured skins built in the front-end (`frontend/player_skin.ts`) and drawn by handle from the alias row's `skin` column, rebuilt in place with `SceneResources.replaceTexture`; a coloured skin now samples as a model's own skin does (`gl_texturemode`'s maximize filter, rebuilt when it changes, and repeat), not with a fixed linear filter and clamp: a deliberate deviation from id's `R_TranslatePlayerSkin`, which uploads with a fixed `GL_LINEAR`, following QuakeSpasm's (`Quake/gl_rmisc.c`), which loads the skin through its texture manager. PR 4b, third part: an .mdl meshed in the front-end (`frontend/alias_mesh.ts`: strips and fans, vertex order, triangle list, uvs, cull sphere) and given to the backend with `SceneResources.createAliasMesh`, its poses packed until first drawn (a deviation from the contract: every pose as floats is about 26 MB on lq_e1m1). PR 4b, fourth part: a skeletal model's (an MD5 replacement's, an IQM's) mesh from the front-end's streams too (`render/frontend/md5_mesh.ts` `skelMakeMesh`: bind pose, joints, weights, skin matrices, triangles turned for three.js, cull sphere), the backend making its template, bone texture and CPU-skinned poses from the mesh (`skeleton_draw.ts`) rather than the header's model; `md5_mesh.ts` no longer imports three.js or the mesh table, and moved to `frontend/` (#1256). PR 3c, first part: a brush entity's merged meshes, liquids, sky faces and alpha state kept in its render key's record (`draw_cache.ts`), released at a new map; `EntitySlots` gone (#1255). PR 3c, second part: `WorldDesc` (`platform/ports/scene_port.ts`), written by the front-end at map load (`frontend/world_desc.ts` `worldDescBuild`, with `buildSurfaceDisplayList`): the solid surfaces' triangle lists, light styles, lightmap pages and leaf order, from which the backend builds the world batches (#1257). PR 3c, third part: the world loads and clears through `SceneResources.loadWorld` and `clearWorld` (`world_load.ts`; the Scene composed in `three_scene.ts`, its tables in `scene_tables.ts`), and the world's solid polygons are freed once the batches hold them (`worldDescReleasePolys`; about 7 MB less heap on lq_e1m1). PR 3c, fourth part: the liquids' warp vertices in the descriptor (`rFillWarpArrays`, shared with the brush liquids), from which the backend builds the world's water batches; the turb pass still draws a liquid from its polygons. Fifth part: the world sky's triangles in the descriptor (`rFillSkyArrays`), from which the backend builds the sky geometry at load (`rBuildWorldSky`); a brush model's sky and liquids have no descriptor vertices. Sixth part: the inline brush models in the descriptor (`numModels`, `modelFirstSurface`, `modelSurfaceCount`); `loadWorld` builds each one's merged geometry a (texture, page) once (`brush_meshes.ts`), which its entities share, and their polygons are freed. Seventh part: the external brush models (an ammo box's `.bsp`) have rows after the world's, the same shared geometry, and the instance table's `firstSurface` is a model's descriptor row. Eighth part: the material table (`numMaterials`, `material`, `materialTexture`, one a texture, first named first); the world, water and brush builds group by it. Ninth part: the view's material frames (`tables.materials`, `texture` and `alternate` handles a material), written at load and, for the animated ones, once a view by the front-end (`frontend/texture_anim.ts`, R_TextureAnimation); the world batches, the texture arrays and the brush groups read them. Tenth part: the lightmap pages and planes (`numPages`, `stylePlanes`, `dlightPlane`, the front-end's own buffers), from which `loadWorld` makes the pages' textures and `clearWorld` frees them. PR 5, first part: the view record (`Scene.tables.view`, `frontend/view_record.ts`): the client's per-view scalars, the clock and the fog, copied from the client's frame before each view, which the gamma, screen warp, software emulation, fog, texture animation and target passes read; `vBlend` stays on the frame until the coronas move. Second part: the refdef and fov (`vrect`, `vrectScale`, `origin`, `angles`, `fovX`, `fovY`), which the camera, frustum, viewport, skyroom pass, gun fov scale, scripted particles and brush sky read; the r_waterwarp 2 wobble stays a backend scale until the view leaf moves. Third part: the passes (`Scene.draw`, `present`, `beginFrame`), driven by `frontend/view_passes.ts`, which puts the skyroom's camera in for its own pass. Fourth part: a view's head (the view leaf, the vectors, the culling frustum, the light styles, the material frames, `r_waterwarp 2`'s scales) before each pass, in `frontend/view_setup.ts`. Fifth part: the world's walk and its sky and mirror lists before each pass, in `frontend/world_fill.ts`; the liquids need no list, as the batches hold them all, and GLQuake's texture chains are gone. Sixth part: the entities, the weapon and the mirror's body, the culling and light marks of brush entities (`frontend/brush_entity.ts`) and the particles' step, all before each pass. Seventh part, PR 5's last: the `gl_flashblend` coronas and the view's blend (`frontend/coronas.ts`), the debug boxes (`frontend/debug_view.ts`), the scene's polygons as a table, and `readViewBuffers`'s labels from the instances. Then four PRs take the backend off the front-end's modules before PR 6. First of them: what both halves read (cvars, the tables' storage, the texture filter) is in `src/render/shared/`, and the view record has the pass's eye and axes. The surfaces: the world, water, sky and brush builds read only the descriptor's rows; a model drawn after the load gets its own through `SceneResources.loadBrushModel` (`frontend/brush_models.ts`), and the front-end writes the liquids' opacity (`frontend/world_materials.ts`, `frontend/liquid_alpha.ts`). The model lighting: `frontend/alias_light.ts` lights the alias rows before each pass, and the backend reads the shade, its vector and the shadow's spot from the instance table. The wiring, in four parts: the view record also says whether the view is refused, shows the world, and takes full light in place of the lightmaps, so a draw no longer reads `render/bound.ts`. The rows: an entity is drawn from its instance row and mesh handle alone, with its skins, program-built pose and shadow height in the row and its model's materials on the mesh's record. The map load (`frontend/new_map.ts`) is in the front-end, over `clearWorld` and `loadWorld`. The whole uploader (`frontend/model_upload.ts`), the water and sky polygons and the sky's layers (`frontend/warp.ts`), and the skybox's name, faces and cache (`frontend/sky.ts`) are in the front-end; the backend makes the textures (`model_upload.ts`) and keeps the handles of `setSkyLayers` and `setSkyBox` (`sky_chain.ts`). The `Renderer` port is the front-end's (`frontend/renderer.ts` `createRenderer`), over any `Scene`; `render_browser.ts` gives it the three.js one (`render/scene.ts`), and neither half imports the other. PR 6: what the client fills or calls is `platform/ports/view_port.ts`, the 2D pictures `draw2d_port.ts`, and `deno task layers` refuses three.js or the backend in the front-end, and `sim/model/`, `client/`, `view_port.ts` or the front-end in the backend, type imports included | done | #1194, #1196, #1197, #1211, #1221, #1313, #1314, #1319, #1320, #1321, #1322, #1323 |

Stains follow FTEQW, because Quakespasm-Spiked compiles them out. They are off
by default (`r_stains 0`); `effectinfo.txt`'s stain keys are ignored, as FTE
ignores them. On a map without a `.lit` they are coloured if `r_stains` was on
when it loaded (its lightmaps are then RGB), else grey.

## Decisions

- With a skyroom on screen, rain and snow fall from the surfaces either view
  sees. Quakespasm-Spiked rains only from those the skyroom's camera sees, so
  the sky outside stops (#983).
- Scripted particles add nothing while the game is paused.
  Quakespasm-Spiked keeps adding to a lightning beam, and spawns a type's
  `countextra` and `die 0` particles.
- `r_lerpmodels` and `r_lerpmove` default to 0; QuakeSpasm and Ironwail use 1.
- `r_waterwarp` defaults to 1, as QuakeSpasm and Ironwail do, but its modes
  follow Ironwail's: 1 warps the finished view (a full-screen pass, only while
  the eye is in a liquid; it draws to the canvas itself unless gamma, contrast,
  `r_softemu` or a `gl_polyblend 0` tint needs the gamma pass too), 2 wobbles the FOV, which is QuakeSpasm's only mode,
  so QuakeSpasm's 1 is 2 here.
- `gl_polyblend 0` keeps the view tints and applies them in the gamma pass, to
  display values before gamma, as WinQuake's palette shift did; GLQuake,
  QuakeSpasm and Ironwail drop them. Tints are turned off with
  `gl_cshiftpercent` and its per-kind cvars (QuakeSpasm's; id's QuakeWorld has
  `v_contentblend` and `gl_cshiftpercent`, which these cover); with every tint
  at 0 there is no blend and no off-screen pass. The options menu has "Blend
  all" and the per-kind rows, and no `gl_polyblend` row (it was "Screen
  blends", an off switch that no longer turns tints off); `?gl_polyblend=0`
  is still accepted and means the gamma-pass blend, so use
  `?gl_cshiftpercent=0` for no flashes. `r_softemu`'s palette pass blends the
  tints for either value; Ironwail's blends only with `gl_polyblend` non-zero,
  so that too is part of this deviation. WebXR has no gamma pass: there
  `gl_polyblend 0` still drops the tints.
- Dynamic lights go into the lightmaps (`gl_flashblend 0`, #326); id's
  GLQuake draws flash blends.
- `r_dlightpvs 1` (default) keeps a dynamic light to the leafs its own leaf's
  PVS sees, on world surfaces, on entities' light (an entity on the floor plane
  is looked up half its height higher) and on brush models (filtered only when
  the model's box lies in one leaf), so a flash in the next room doesn't light
  this side of the wall (Quake Info Pool bug 12). It is off with `r_novis 1`
  and on a map without vis data. A light in a leaf with a liquid surface, or
  whose radius reaches one, is unfiltered, and so is an entity or brush model
  in one, because the PVS of a
  map not vised for transparent water (id1) doesn't cross the surface: a quad
  glow on a waist-deep player or a rocket over a pool lights both sides, as in
  QuakeSpasm and Ironwail, which light everything in the radius; `0` does that
  everywhere (#1039, #1057, #1063).
- `scr_conscale`, `scr_sbarscale` and `scr_menuscale` default to 0, an
  automatic UI scale.
- Fog density is FitzQuake's `density / 64` over view depth, so the centre of
  the view is a little denser than in Ironwail.
- Transparency is Three.js's sorting: no `r_oit` or `r_alphasort`.
- No antialiasing (`vid_fsaa`).
- Gamma covers the 3D view only, not the 2D layer or WebXR (#272).
- `r_softemu 2` draws like 3.
- External images come from paks and listed loose files; the client never
  asks a web server for an unlisted name.
- A world texture with an external image is in no texture array, and neither
  is the rest of its animation: an image arrives after the map has loaded, at
  any size, so those surfaces sample the texture itself and are batched by
  texture and lightmap block. An arriving image uploads one texture and
  rebuilds nothing. The cost is more draws: with every wall texture of
  `lq_e1m1` replaced, 1.4 to 2.2 times as many.
- `gl_picmip` and `gl_max_size` shrink the external images of walls, liquids
  and alias models (`glow` and `luma` too, each from its own size) by
  QuakeSpasm's halvings, and the bytes of a file fetched on demand are dropped
  (a pak read whole, 64 MB or less by default, keeps its own). The shrunk
  pixels outlive their textures until a map that doesn't use them has loaded,
  so a restart fetches nothing again; a later map that does fetches the file.
  Like the 8-bit textures, an image keeps the sizes its model loaded with: a
  map's until the next map load, and an alias model's until the page is
  reloaded, as alias models stay loaded. Skyboxes, particle pictures and 2D
  pictures load by other paths and stay full-size. That deviates from the
  references: `gl_max_size` applies to all three there, and `gl_picmip` to
  QuakeSpasm's skybox faces (Ironwail's cubemap, Quakespasm-Spiked's particles
  and 2D pictures are `TEXPREF_NOPICMIP`).
- `^` colour markup is drawn as written, as in Ironwail.
- Skyrooms aren't drawn in WebXR.
- A map's own sky layers aren't replaced by external images.
- Where the references disagree on which image wins, each loader follows its own:
  external textures and skyboxes take `.png` before `.tga` (Ironwail), particle
  textures `.tga` first (Quakespasm-Spiked).
- As Quakespasm-Spiked: no clipped-decal surface mask, and
  `DP_SV_POINTPARTICLES` isn't offered.
- The software renderer is not ported, and `r_lightmapwide` has nothing to
  port: style lights are combined on the GPU in floating point.

## Design notes

[engine-interfaces](../design/engine-interfaces.md) §2.3 and §6 (the renderer
port); [perf-world-batches](../perf/perf-world-batches-2026-12.md) (the
world's texture arrays).
