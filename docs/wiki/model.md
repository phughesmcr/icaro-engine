# Model

Reading maps, models and sprites, the replacements that mods and the rerelease
bring for them, and the cache that holds them. Drawing them is on
[renderer](renderer.md).

Quake has three formats: BSP for maps (version 29, cut into a tree so the engine
knows what each room can see), MDL for animated models, and SPR for sprites, all
with 8-bit pictures in one palette. They are compact and tightly limited; a BSP29
map can't number more than 32,767 of some of its parts. The community raised those
limits with RMQ's 2PSB and then BSP2, lit maps in colour with `.lit` files, and
packed more into a map with BSPX lumps. The 2021 rerelease added smoother models
in Doom 3's MD5 format.

Icaro reads all of these, starting from GLQuake's `gl_model.c`. Reading is separate
from drawing: the loaders in `src/sim/model/` run in the server too, which needs a
map's shape but no pictures, and the page gives them a `ModelUploader` to make
textures and meshes.

## In the code

- `src/sim/model/`: `cache.ts` (the cache, and which loader a file gets),
  `brush.ts` and the `bsp_*.ts` files, `alias.ts`, `sprite.ts`, `iqm.ts` and
  `skeleton.ts`. `types.ts` has the `Model` record and the constants of
  `gl_model.h`; `types_brush.ts`, `types_alias.ts` and `types_sprite.ts` have
  the structures and constants of each kind.
- `src/render/frontend/model_upload.ts`: the uploader. `alias_mesh.ts` and
  `md5_mesh.ts` beside it make the meshes.
- `src/render/model_upload.ts` and `skeleton_draw.ts`: the Three.js side.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| BSP29, MDL and SPR | id | done | |
| BSP2 and 2PSB maps | QS, IW | done | |
| Quake 64 maps | QS | done | |
| `.vis` and `.ent` files beside a map | QS | done | |
| Coloured light: `.lit`, and BSPX `RGBLIGHTING` and `LIGHTING_E5BGR9` | QS, QSS | partial | bright HDR light is cut to 8 bits |
| BSPX light grid (`LIGHTGRID_OCTREE`) | QSS, FTE | done | |
| BSPX lightmap scale (`DECOUPLED_LM`, `LMSHIFT`, `LMSTYLE16`) | QSS, FTE | done | |
| BSPX `LIGHTINGDIR` and `.lux` files | FTE | planned | for normal maps: see [renderer](renderer.md) |
| BSPX `BRUSHLIST`, normals and `ENVMAP` | QSS, FTE | missing | ignored; waits for a mod that needs them |
| Bigger MDL models than QuakeSpasm takes | IW | done | |
| 32-bit sprites | QSS | done | |
| Image files in place of textures and skins, with `_glow` and `_luma` | QS, QSS | done | always looked for |
| `gl_load24bit`, `external_textures`, `_pants` and `_shirt` images | QS, QSS | missing | player colours use the 8-bit skin |
| The rerelease's MD5 models (`r_enhancedmodels`) | IW | done | moved by the graphics card; their shadows by the CPU. Skins are `.lmp` or any image with `_glow`/`_luma`; each mesh of a file is a row of its own, with its own shadow |
| IQM models, with skeletons | QSS, FTE | partial | the meshes of one material are one draw (a material whose meshes have no triangles is none), and each material is a row of its own with its own skin (the image of its name, with `_glow`/`_luma`; one that is not found stays grey, the others unaffected); a custom skin's `replace "mesh" "image"` names a mesh, and reaches every mesh of its material; tangents, vertex colours and FTE's own blocks, except `FTE_EVENT`, are ignored |
| Replacement models (`r_replacemodels`), MD16 | QSS | missing | a precache warns; only a model the engine must have is an error |
| Half-Life's BSP30 maps | FTE | not planned | they don't serve link-shared multiplayer web games (owner, 21 December 2026) |
| MD3 models | IW | not planned | a precache warns; they don't serve link-shared multiplayer web games (owner, 21 December 2026) |

## Open issues

- MD5 and IQM models have been drawn only in desktop Chromium, not on a phone or a
  headset. (unchecked)
- `RGBLIGHTING` has been tried only with made-up files. (unchecked)
- Replacement skins haven't been tried with a real one. (unchecked)
- It isn't known which published maps need `LMSHIFT` and not `RGBLIGHTING`.

## Decisions

- A fault in a model file's content (a count, an offset, a frame, a texture
  cycle, a triangle that names a missing vertex) is a Host_Error that names the
  file; the C stops the whole program. It ends the game and the next map starts,
  and the model stays unloaded, so the next use reads the file again. Only a
  fault of the engine (no loader registered) or of `gfx.wad` is a Sys_Error. A
  .bsp may have 4095 submodels at most (what the server's 4096-entry precache
  list can name; the largest map I know has 1096); each takes a slot in the
  8192-entry model table (QuakeSpasm and Ironwail have 4096, Quakespasm-Spiked
  8192), and the other half is for the world, the other models and the last
  map's. More is a Host_Error before any slot is taken. An
  .md5anim and an IQM may ask for 4M floats of poses at most. A brush model
  with no clipnodes (a compiler's `-noclip`) or a headnode outside its hull
  loads; walking that hull (a player or a monster in the world) is a Host_Error
  that names that .bsp, as is a liquid face of 60 edges that cuts into 61.

- The server and the client know a model's real size from every one of its poses,
  as Ironwail does, for drawing and culling. `setmodel` gives an alias model id's
  +/-16 box, as Quakespasm-Spiked and FTEQW do, so a mod that never calls
  `setsize` plays as it was written; `sv_gameplayfix_setmodelrealbox 1` gives the
  real bounds, as QuakeSpasm and Ironwail. A brush model gives its clip box, a
  sprite its size.
- The cache holds 4,096 models, as QuakeSpasm and Ironwail do (GLQuake has 512).
- A skin taller than 480 pixels warns, as in QuakeSpasm and Ironwail; in id's it
  ends the game.
- Which models glow (flames, Chthon) is listed by the game module, not the engine.
- Light without colour stays as one value a point, where Ironwail makes it three.
