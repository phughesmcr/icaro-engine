# Model

Loading maps, alias models, sprites and their external replacements, and the
cache that holds them. Drawing them is the renderer's.

## In the code

- `src/sim/model/`: `cache.ts` (the cache and format dispatch), `alias.ts`,
  `sprite.ts`, `brush.ts`, the `bsp_*.ts` files, and `iqm.ts` and `skeleton.ts`
  (which read an IQM).
- `src/render/frontend/model_upload.ts`: the uploader the loaders call. It makes
  the pixels, the water and sky polygons (`frontend/warp.ts`) and the mesh
  streams (`frontend/alias_mesh.ts`, `frontend/md5_mesh.ts`).
- `src/render/model_upload.ts` and `skeleton_draw.ts`: the three.js textures,
  and the bone texture of a skeletal model.
- Tests: `tests/sim/model/`.

## References

`WinQuake/gl_model.c`, extended as QuakeSpasm and Ironwail do. BSPX lumps and
external skins follow Quakespasm-Spiked.

## Features

| Feature | From | Status | Notes / PR |
| --- | --- | --- | --- |
| BSP29, MDL, SPR | id | done | |
| BSP2 and RMQ 2PSB maps | QS, IW | done | |
| Quake 64 maps | QS | done | #820 |
| Half-Life BSP30 maps | FTE | missing | |
| Alias models past QuakeSpasm's limits | IW | done | #813 |
| Alias bounds from every pose, so `setmodel` gets the real box | IW | done | D4, #806 |
| 32-bit sprites | QSS | done | #818 |
| MD5 replacement models (`r_enhancedmodels`), skinned on the GPU from one bone texture a model | IW | done | PR 18 of the full CSQC; shadows and the cull sphere still skin on the CPU |
| `.lit`, including HDR; BSPX `RGBLIGHTING`, `LIGHTING_E5BGR9` | QS, QSS | partial | #826; HDR clips to 8-bit lightmaps |
| BSPX light grid (`LIGHTGRID_OCTREE`) | QSS, FTE | done | #835 |
| BSPX lightmap scale (`DECOUPLED_LM`, `LMSHIFT`, `LMSTYLE16`) | QSS, FTE | done | #853 |
| BSPX `LIGHTINGDIR`, `BRUSHLIST`, normals, `ENVMAP` | QSS, FTE | missing | ignored at load |
| External `.vis` and `.ent` | QS | done | |
| External textures and skins, `_glow` and `_luma` | QS, QSS | done | |
| `external_textures`, `gl_load24bit`, `_pants` and `_shirt` skins | QS, QSS | missing | external textures are always looked up (deliberate); player colours keep the 8-bit skin |
| MD3 models | IW | not planned | a precache warns (#870) |
| IQM models (version 1 and 2: bones, poses, animations and FTE's `FTE_EVENT` list, one mesh; no tangents or other `iqmext_fte_*`), as skeletal models on the GPU | QSS, FTE | partial | PRs 18 and 19 of the full CSQC; a frame is an animation (a pose when the file has none), as in FTE, and a program's `skel_*` skeletons and base frames are drawn from a per-entity bone texture; several meshes are drawn as one with the first's skin, whose image is the material's external skin or a grey placeholder |
| MD16, `r_replacemodels` | QSS | missing | N6: a precache warns (#870); fatal only where the model is required |

## Open issues

- Allocations are bounded by header checks, but an MD5 pose buffer can still be
  large; an IQM's joints, vertices, triangles, frames and pose floats have
  limits. (unchecked)
- GPU skinning has been checked only in Playwright's Chromium, not on a phone
  or a headset, and its frame time against `dev` only on a desktop GPU.
  (unchecked)
- BSP2 maps with more than 32767 leafs haven't been checked in a browser;
  2PSB and `RGBLIGHTING` have only synthetic test data. (unchecked)
- External alias skins haven't been tried with a real replacement skin.
  (unchecked)
- Which shipped maps need `LMSHIFT` rather than `RGBLIGHTING` is not known.
  (unchecked)

## Projects

No model project is planned. MD3 and further BSPX lumps wait for a mod
that needs them.

## Decisions

- Fullbright models with overbright off (flames and Chthon) are listed by the
  game module, not the engine (`fullLightModels`; #859).
- The model cache holds 2048: id has 512, QuakeSpasm and Ironwail 4096,
  Quakespasm-Spiked 8192.
- An alias skin taller than 480 warns, as in QuakeSpasm and Ironwail; id stops
  with `Sys_Error`.
- Without a `.lit`, mono light data isn't expanded to RGB, unlike Ironwail.
- The renderer registers a `ModelUploader`; a headless host loads no client
  assets.

## Design notes

[engine-interfaces](../design/engine-interfaces.md) §2.2 (the model uploader).
