# Renderer

Drawing the world, models, sky, water, lights, particles and the 2D layer.
Loading models is on [model](model.md), what the HUD and menus show on
[client](client.md), and VR on [mobile](mobile.md).

Quake shipped in 1996 with a software renderer; its triangles were filled by the
CPU in a 256-colour palette. GLQuake (1997) drew the same maps with OpenGL, a
surface at a time, with the light baked into "lightmap" textures. It also lost
some of the look, such as the rippling view underwater. FitzQuake, and then
QuakeSpasm, fixed and extended GLQuake: fog, skyboxes, see-through surfaces,
bigger maps. Ironwail moved the work to the graphics card, and put back much of
the software renderer's look. Quakespasm-Spiked added FTE's scripted particles.

Icaro's renderer comes from GLQuake's code (`gl_*.c`) with QuakeSpasm's and
Ironwail's features, drawn through Three.js. Its `WebGPURenderer` uses WebGPU
where the browser has it and WebGL2 elsewhere, from the same shaders. A browser
makes each draw call expensive, so Icaro merges what Quake drew one surface at a
time.

## In the code

The renderer has two halves that don't import each other:

- The **front-end** (`src/render/frontend/`) is the Quake half. It decides what is
  visible, lights it, places each entity and writes it all into tables of numbers.
  It has no Three.js, and owns the `Renderer` that the client calls.
- The **backend** (the rest of `src/render/`) is the Three.js half. It draws those
  tables and knows nothing of Quake's maps or entities.

Between them is `src/platform/ports/scene_port.ts`, the tables and what may be
done with them; `src/render/shared/` has the cvars that both read. `deno task
layers` enforces the split, so another backend could replace Three.js.

- `src/render/world_batch.ts` and `lightmap.ts`: the world. A world batch is one
  mesh whose index holds the surfaces the PVS shows, rewritten when the PVS
  changes (QuakeSpasm's `R_BatchSurface`), so each is one draw on both backends.
  The graphics card combines the light styles. The liquids' batches
  (`water.ts`) are the same, one a texture and lit lightmap block.
- `src/render/sky_chain.ts`: the sky. The world's is one mesh a layer over one
  geometry, whose index holds the sky surfaces in the walk's list, rewritten
  when the list changes, so it is a draw a layer. A brush entity's sky faces
  are a mesh each.
- `src/render/alias_batch.ts`: entities of one `.mdl`, skin and pair of poses are
  one instanced draw, each with its own transform, light, pose blend and label (as
  Ironwail's `R_DrawAliasModel`, whose batches don't split by pose). Alpha, a
  player's or a program's skin, MD5 and IQM models, the weapon and a batch of one
  are still drawn one mesh an entity (`mesh.ts`). Three.js culls a batch as a
  whole, so a few instances out of view are still drawn. `r_shadows` stays one mesh
  an entity, on the CPU.
- `src/fx/`: particles, with no Three.js. `particles.ts` is id's own,
  `particle_script.ts` the scripted ones.
- `src/ui/draw2d.ts`: the HUD, menus, console and client QuakeC's 2D drawing, as
  one list of quads that `src/render/draw2d_pass.ts` draws over the 3D view, in
  the list's order.
- `src/platform/browser/context_loss.ts`: see below.

### From the 3D view to the canvas

The 3D view is drawn into a half-float target of its own, which has the only
depth buffer, and `gamma.ts` draws it to the canvas in one pass: the view's tint
(damage, powerups, water; `gl_polyblend 1`), gamma, contrast, `r_softemu` and
the underwater ripple. The tint is a term of that shader, not a quad drawn into
the view, which on WebGPU would be a pass more that stores the target and loads
it back; VR still draws the quad, blended in linear light, so a tint looks
stronger there. The screen's is blended in display values, as GLQuake
and QuakeSpasm do, and `gl_polyblend 0` turns it off. `draw2d_pass.ts` then draws the 2D layer
over it. `video.ts` sets Three.js to write the canvas's values as they are,
because otherwise Three.js draws into a full-size target of its own and copies it
to the canvas after every pass. VR keeps that path. Three.js r188 also makes that
target for `renderer.dithering`, so dithering stays off.

A target is freed at the end of a frame that has no view of its size.

The target can be smaller than the canvas, so the 2D layer stays sharp while the 3D
view costs less. `vid_viewlimit` ("3D resolution" in the menu) caps the view at the
number of pixels in a 16:9 picture of that many lines, whatever the canvas's shape:
1440, the default, is 2560x1440, and 0 is no limit. `r_scale` and `?scale=` ask for a
fraction of the canvas, and the smaller of the two wins; a `vid_dynres` step then
shrinks it further. The view is stretched back smoothly where the limit sets its size,
and with hard pixels under `r_scale`. CSQC's render targets keep their own size.

### When the browser takes the graphics card away

A browser can drop a page's graphics context at any time, and Three.js's
`WebGPURenderer` can't restore one, though its classic `WebGLRenderer` can. Its
WebGL2 backend doesn't listen for the context coming back, and once it has seen a
loss on either backend it never draws again. So Icaro throws the renderer away and
makes a new one; client QuakeC is asked to draw its pictures again
(`CSQC_RendererRestarted`), and a VR session ends. Most textures are uploaded
again from the page's copies. The light maps' style planes have none:
`lightmap.ts` releases them once the card has them, and they are filled again
from the map's light data after a loss, or while `r_stains` is on. The device is
lost for good if that fails, or if three in a row are each lost within 5 seconds
of being made. In the first 10 seconds that reloads the page once by itself,
because Safari on an iPhone can lose its graphics process while a page loads.

After that, a WebGPU device lost for good moves the page to WebGL2. It remembers
the choice in this browser, reloads without `?renderer=`, and carries on
(`apps/web/src/loss_resume.ts`):

- **Single player:** saves into the autosave slot and loads it, whatever
  `web_autosave` says. Where no save can be made (a dead player, an
  intermission), it loads the last one, or starts the map again without one.
- **Guest:** the address names the room, so the new page joins it again.
- **Host of a browser-hosted room:** gets the room back under the same code with
  its host ticket, passing Turnstile again. The map starts again, and the list
  of removed players is empty. A hidden tab does this once it is shown. If the
  lobby doesn't give the room back, a reload within 10 minutes asks again.

The browser may refuse WebGL2 for a while: Chromium does, for about two minutes,
after its GPU process has crashed twice. The new page says so and waits up to 3
minutes. A loss on WebGL2 that can't be repaired asks for a reload, so the page
never goes round.

`context_loss.ts` also watches the WebGPU device itself, because Three.js ignores
a loss whose reason is `destroyed`. iOS Safari is reported to give that reason
when it kills the graphics process
([three.js #35903](https://github.com/mrdoob/three.js/issues/35903), closed as
not planned).

Options, Video has the **Renderer** choice: automatic, WebGPU or WebGL2
(`icaro_renderer` in the browser's storage; `?renderer=` wins over it). A change
applies after a reload. Automatic takes WebGL2 where the browser reports
immersive VR, Android phones excepted (see [mobile](mobile.md#vr)), and WebGPU
otherwise, where there is one.

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Fence textures, lit water (`r_litwater`), entity `.scale` | QS, IW | done | |
| Fog and skyboxes | QS, IW | done | |
| Texture filtering (`gl_texturemode`) and anisotropy (`gl_texture_anisotropy`) | QS, IW | done | Options, Texture Filtering flips Ironwail's Classic (`GL_NEAREST_MIPMAP_LINEAR`) and Smooth (`GL_LINEAR_MIPMAP_LINEAR`); the default stays GLQuake's `GL_LINEAR_MIPMAP_NEAREST`. Three.js applies anisotropy only in Smooth |
| Skyrooms | QSS, FTE | done | not in VR |
| Portal views (`SOLID_PORTAL`, `r_portalrecursion`) | FTE | done | not in VR; no CSQC portal entities yet; see Decisions |
| Sky worked out for each pixel, so it has no ripples at its seams | QS, IW | done | |
| `r_softemu`, `r_scale`, `r_showtris`, `r_showbboxes` | IW | done | `r_softemu 2` looks like 3 |
| Scripted particles (`r_part`, `effectinfo.txt`) | QSS | done | all of `r_part_fte.c` |
| Fewer particles while a touch device's frames are slow (`r_part_adaptive`) | Icaro | done | scripted particles only |
| Stains on walls (`r_stains`) | FTE | done | off by default |
| What each setting costs where you stand (`r_bench`, [perf](perf.md)) | Icaro | done | idea from QuakeShack |
| Player colours on corpses | QSS | done | |
| No seeing through walls at the water's surface | QS, IW | done | |
| `.pcx` and `.jpeg` images, skybox faces in any format | QS, IW, QSS | done | |
| `r_noshadow_list`, `r_pos`, `r_clearcolor`, `r_drawworld` | QS, IW | done | `r_drawworld 0` works in single player only |
| Clean edges on see-through pictures | QS, IW | partial | not on `MF_HOLEY` skins, 8-bit sprites or replacement textures |
| `.lmp` and `.dds` images | IW, QSS | missing | |
| `r_fastsky`, `r_skyalpha`, `r_oldskyleaf` | QS, IW | done | Ironwail registers the first two and never reads them |
| `skywind`, `r_skywind` | IW | done | all but `skywind_save`: a wind file can't be written into the game directory |
| `r_oldwater` | QS | done | 0, the default, warps each pixel, as Ironwail does; QuakeSpasm warps into an image on an `r_waterquality` grid |
| `r_quadparticles` | QS | missing | |
| `gl_zfix` | QS, IW | missing | |
| Filters, links and health colours for entity boxes (`r_showbboxes_*`) | IW | missing | |
| `colormod` | QSS, FTE | done | the tint multiplies an alias, MD5 or IQM model's light, so a skin's fullbright layer isn't tinted, as in Quakespasm-Spiked; it also tints brush entities (not their liquids) and sprites, which Quakespasm-Spiked tints only with the red value. A model drawn with no light (no world loaded) isn't tinted. Not checked on a phone (unchecked) |
| `devstats` | QS, IW | missing | |
| `r_drawflat` | id, QS | missing | needs a colour for each polygon |
| `r_stereo`, `r_stereodepth` | QS | missing | |
| `.traileffectnum` and `.emiteffectnum` on an entity with no model | FTE | missing | nor in Quakespasm-Spiked |
| `svcfte_particle2`, `3` and `4` | FTE | missing | |
| The software renderer | id | not planned | |
| Refraction in see-through water (`r_waterstyle 2`) | FTE | done | off by default (`r_waterstyle 1`); water and slime only, with alpha below 1 (FTE refracts any opacity, mixes by fresnel; lava and teleporters stay as FTE's defaults); styles 0, 3, 4 and 5 are missing; not in WebXR |
| Normal and gloss maps on walls (`_norm`, `_gloss`) | FTE | planned | after 1.0 |
| Shadow maps | FTE | not planned | they don't serve link-shared multiplayer web games (owner, 21 December 2026) |
| Antialiasing (`vid_fsaa`) | QS, IW | done | 0 by default (off), 2 or 4 samples on the 3D view's target, "Antialiasing" in the menu; changes show at once, with no reload. WebGPU has only 1 and 4 samples, so 2 is 4 there. Off in WebXR (no view target), and while water refracts (`r_waterstyle 2`: three can't copy a multisampled depth on WebGPU). The HUD and menu are not multisampled. Costs memory more than time: a half-float target with 4 samples is about 4 times the colour memory ([perf](perf.md)) |

## In flight and planned

- Open after the Three.js pass (see [Decisions](#decisions)), from the draws
  counted on 21 December 2026 ([perf](perf.md#measurements)):
  - Alias models were a draw each before `alias_batch.ts` (#1687) instanced
    those of one `.mdl`, skin and pair of poses; they are still lit on the CPU
    by a trace through the map for each entity in each view. Before batching,
    on `ad_sepulcher` they were up to 192 draws a view and about 0.8 ms of the
    frame's CPU time; on `lq_e1m1` up to 14 and 0.1 ms. That is all of their
    work, light and poses included, so instancing saved less.
  - Brush entities are a draw for each entity and texture or light map page: up
    to 38 a view on `lq_e1m1` and 188 on `ad_sepulcher`. On `lq_e1m1` most of
    their CPU time (0.5 of 0.6 ms at the views that cost most) goes to the ones
    with liquid surfaces, which add only 6 to 16 draws, so find what they do
    each frame before batching draws.
  - Scripted particles are a draw for each texture and blend (18 to 46 a view on
    `ad_sepulcher`); id's are one.
  - Sprites, coronas (`gl_flashblend 1`) and a brush entity's liquids are a draw
    each, and its sky faces a draw each a layer.
  - The default dynamic lights (`r_dlightpixel 0`) are added to the light maps
    on the CPU.
- Planned after 1.0: normal and gloss maps, with the light's direction from a `.lux`
  file or BSPX `LIGHTINGDIR` (`light -bspxlux` writes it), ported from FTE's
  `defaultwall.glsl`. Walls without the images keep today's shader. Draw calls are the
  risk, as for other replacement images below. FTE's `r_glsl_pbr` follows only if
  these fall short.

### Three.js r188

Icaro is on r188. Left from the upgrade:

- r188 came out on 21 December 2026, so `deno.json` exempts `npm:three` from
  `minimumDependencyAge` (7 days). Drop the `exclude` entry after 28 December.
- `@types/three` has no 0.188 yet. The `@ts-types` pragmas in
  `src/render/materials/` and `view_buffers.ts` and the members in `vid_state.ts` stay on 0.187's, and
  `gpu_time.ts` declares `GPUTimer` itself. When the types are out, bump them
  and drop that declaration.
- `r_gputime` uses r188's `GPUTimer`. On WebGPU it measures from the start of
  the frame's first pass to the end of its last, so the GPU's waits between
  passes count; on WebGL2 it still adds up the passes. WebGPU values from before
  r188 (the 18 December 2026 rows in [perf](perf.md)) don't compare with today's.
- r188's `Info.beginRender` allocates an object on every `render()`, a few a
  frame. That is three's, and Icaro can't avoid it.

## Open issues

- `r_part_adaptive` doesn't limit id's own particles.
- Whether see-through passes should be drawn in Ironwail's order
  (`R_GetEffectiveAlphaMode`) isn't settled.
- The world's texture arrays haven't been checked pixel for pixel with a mirror or a
  separate `.lit` file. (unchecked)
- Nobody has compared by eye: dynamic lights and lit water with the other
  engines, and fences on Quoth and Arcane Dimensions maps. (unchecked)
- Dynamic lights haven't been tried on a weak or mobile graphics card, the 2D
  layer on a real headset, or `vid_vsync` at anything but 120 Hz. (unchecked)
- On CI's software WebGPU, the `screenshot` command and `icaro.screen_rgba` return
  an empty picture, as does a screenshot of the page. The smoke test skips its
  status bar check there.

Portals:

- A thin black line shows where a pool's wall meets the water in the view
  through a portal. It is there with `r_novis 1` too; not looked into.
- The box drawn while the eye is in a hole takes the quad's edge texels on its
  sides, so they are in the rim's colour. A player in the hole is at least 24
  units from its edges and the box is about 7 deep, so a ray reaching a side is
  outside a 90° view; a field of view over about 130° could see a sliver. The
  sides could take the far side's image instead.
- With `r_portalrecursion 0`, or before a portal has an image, the surface is a
  flat sprite, and an eye within 4 units of it still shows the clear colour.
- A mod's portal sprite with a transparent edge shows no rim, and leaves the
  box's sides unseen.
- Depth 2 and over reuse the frame before's images, so the depth isn't bounded
  and an image trails by a frame. Where and which way up that image sits on a
  nested surface hasn't been checked: a wrong y flip would look the same in the
  shot taken. (unchecked)
- Not tried: a low-end device or a slow GPU (the perf harness opens no
  portals; `r_portaladaptive 1` was tried only through its forced levels), a
  ceiling portal with the eye close below it, a map not vised for transparent
  water (id1), where the exit leaf's fat PVS can't reach across the surface as
  in the reference engines, `r_waterwarp 2` through a portal, and phones,
  Safari, Firefox and headsets. WebXR draws the flat sprite. (unchecked)

## Decisions

Light and colour:

- A dynamic light brightens the walls around it (`gl_flashblend 0`), as in
  WinQuake. GLQuake draws a glowing ball. By default the CPU adds each light into
  a lightmap plane of its own, per luxel, as WinQuake does (`r_dlightpixel 0`).
  With `r_dlightpixel 1` (Icaro's name; no reference engine has a switch, Ironwail
  always does this) the world's shader adds each light per pixel, as Ironwail's
  does: the CPU lists the live lights (up to 64) and sets, for each cell of a
  32 × 16 × 32 grid over the view (depth slices evenly spaced in log2), a bit for
  every light that reaches it, in an `RG32UI` 3D texture; a pixel visits only the
  lights of its cell (`shared/dlight_clusters.ts`; Ironwail builds the grid in a
  compute shader, which WebGL2 lacks). Off, none of that is made: no grid, no 3D
  texture, no uniforms, no shader variant. Once it has been on, the grid (about
  128 KB), the light uniforms and the shader stay for the session. Changing the
  cvar builds the world's lightmaps and materials again, as a map load does, so
  the stains are lost and, with no warm-up, the first frame after compiles the
  pipelines (expect a hitch); particles, sky, `r_bench` and the frame count carry
  on. The per-pixel path caps the light at full light, as GLQuake and Ironwail
  do, where the default can stack dynamic light over a bright wall: a visible
  difference with strong lights on bright walls. The live lights are packed, one after the
  other, as Ironwail packs them (not culled by the view's frustum, which a mirror
  would see past). In the per-pixel path, from WinQuake (Ironwail has these too):
  light is per pixel, not per lightmap luxel, and uses true distance, not
  WinQuake's approximation; a light has a 16-unit soft edge (Ironwail's addition);
  mono maps get coloured light; a rotated brush model is lit in world space; stains
  darken only the style light; and a face with a texture scale (or a decoupled
  lightmap) is lit by a light of its size in world units, where WinQuake measured
  texels. From Ironwail: the grid marks the box of cells a light reaches, not the
  exact sphere test. Mirrors and XR try every light at every pixel (no grid; in XR
  the shader is told the scene's scale, which is in metres). Alias models are lit
  on the CPU, per entity, in both, as in Ironwail. The per-pixel path costs the CPU
  less and the GPU more (`perf.md`), so it is off until it wins on a device.
- In Quake a dynamic light shines through a wall into the next room.
  `r_dlightpvs 1`, the default, stops that; 0 is QuakeSpasm's behaviour. With
  `r_dlightpixel 1` the surface's 32-bit mask of lights, in the dlight plane, is
  ANDed with the pixel's cell. The mask has 32 bits, so with more than 32 live
  lights the one at place n + 32 of the list shares the bit of the one at n (a
  surface keeps one out only when it keeps both out). Lights near water aren't limited, because id's maps say that nothing is
  visible across its surface, nor is any light with `r_novis 1` or on a map without
  visibility data.
- Shadow maps are not planned: they don't serve link-shared multiplayer web games
  (owner, 21 December 2026). The lightmap already holds the world's shadows, and
  `r_shadows` draws Quake's simple ones under models.
- Gamma and contrast change the HUD, menus and console as well as the 3D view,
  as in QuakeSpasm and Ironwail, but each 2D quad is corrected before it blends,
  not the finished frame: the same for opaque pixels, a little different for
  translucent ones. A multiply-blend quad (CSQC's DRAWFLAG_MODULATE) uses gamma
  alone, exact at contrast 1; above it the picture under it is already clamped to
  1, where QuakeSpasm multiplies first. Nothing runs at gamma and contrast 1. In VR neither the view
  nor the HUD layer is corrected.
- Fog is Ironwail's: by distance from the eye, with its 0.85 factor. QuakeSpasm
  fogs by depth, so its maps are a little clearer in the middle of the view here.

Movement:

- `r_lerpmodels` and `r_lerpmove` are 0, so monsters move as they did in 1996;
  QuakeSpasm and Ironwail smooth them.
- `r_waterwarp` takes Ironwail's values: 1, the default, ripples the view
  underwater, and 2 wobbles its width, which is QuakeSpasm's 1.

Particles:

- id's particles upload the fx pool's RGBA8 colours as they are, 4 bytes each, and
  the material decodes the sRGB to linear in the vertex stage; there is no
  per-frame colour loop.
- With a skyroom on screen, rain and snow fall from the surfaces that either view
  sees; in Quakespasm-Spiked the sky outside stops.
- Scripted particles add nothing while the game is paused; Quakespasm-Spiked keeps
  adding to some.
- As in Quakespasm-Spiked, decals aren't masked by surface, and QuakeC is told no
  when it asks for `DP_SV_POINTPARTICLES`.
- Stains follow FTEQW, because Quakespasm-Spiked compiles them out; like FTEQW,
  Icaro ignores the stain keys in `effectinfo.txt`. Without a
  `.lit` file they are grey, unless `r_stains` was on when the map loaded.

Replacement images:

- They come from paks and listed files. The client never asks a web server for a
  name it doesn't know exists.
- A wall with one joins the texture arrays by its size. Before the world is
  built, the client reads each `.png` or `.tga` header (32 bytes, one ranged
  request per file on the web; none on a restart under `gl_picmip` or
  `gl_max_size`, whose shrunk images are kept) and holds the level back until
  all are in, or 2 s have passed (`externalSizesReady`); a map with none
  waits for nothing. The images themselves are fetched after that. Walls of one
  size, after `gl_picmip` and `gl_max_size`, share an array. Each layer holds
  the 8-bit texture resampled to that size until the image arrives, then the
  image replaces it (`worldarraysArrive`). A wall whose header can't be read
  (`.jpg`, `.pcx`, a glow of another size, a read past the 2 s, demos) keeps its
  own draw. An image that won't decode, or whose size differs from its header,
  leaves the placeholder, with the 8-bit fullbrights. An array holds at most
  64 MB (`WORLD_ARRAY_MAX_BYTES`), so big images fill several. Once the arrays
  are on the GPU, arriving images upload one array every 250 ms, as an upload
  regenerates the mipmaps of the whole array (4 to 16 ms for 7 to 24 MB on
  WebGPU).
  With all of `lq_e1m1` replaced by 4x images the world is 239 batches, as with
  none, not 535, and takes the same draw calls (before: 1.5 times as many on
  WebGPU, 1.7 on WebGL). Map start was no slower on a local server, and
  80 ms slower on a simulated 170 ms, 9 Mbit/s link (the header reads: one
  round trip).
- `gl_picmip` and `gl_max_size` shrink those of walls, water and models when they
  load; `gl_max_size` alone shrinks a skybox's faces (as Ironwail does; `gl_picmip`
  doesn't). Particles and 2D pictures keep their size. In the other engines
  `gl_max_size` shrinks all of them.
- A skybox whose faces aren't all square and the same size has each face stretched
  to one square, the largest side, at most 2048 whatever `gl_max_size` is. Ironwail draws six separate quads instead; the
  picture is the same and the box keeps one cube-map path.
- Each loader picks between formats as the engine it came from: `.png` before
  `.tga` for walls and skyboxes (Ironwail), the reverse for particles
  (Quakespasm-Spiked).
- A map's own moving sky isn't replaced.

Portals:

- A portal is a `SOLID_PORTAL` entity drawn as an oriented sprite whose
  `skin` (1 to 255) pairs it with the other entity of that skin
  (`src/sim/portal_pair.ts`; the contract is in
  [QuakeC](quakec.md#portals)). FTE's client reads the
  pair from `tagentity`, which Icaro's entity state doesn't carry.
- Before the view's own passes, each portal in sight (up to 2, nearest first)
  gets a `"portal"` pass (`frontend/portal_views.ts`): the camera turned
  through the pair's half turn, the world and entities refilled from the
  partner's leaf, the partner left out, the player's body put in as the
  mirror does, and the near plane clipped to the partner's face
  (`portal_pass.ts`, `mirror.ts`'s oblique projection). It draws into a target
  the size of the view (dynamic resolution and all); the surface's opaque
  texels show it at their place on the screen.
- The surface keeps a border in its colour: the sprite's own texels in a band
  6/128 of the frame in from each edge, then a glow of them fading into the
  image over the next 8/128 (`portal_pass.ts`; a few instructions a texel, no
  texture or pass more). Icaro's sprite paints the same rim and glow, so a
  portal with no image yet, or no partner, shows the same border. A mod's
  sprite gets the band too, in its own edge texels.
- The pass's leaf, and the fat PVS of a leaf by a liquid surface, are found 2
  units in front of the partner, never at the camera, which is behind the
  partner's wall. `r_waterwarp 2`'s wobble is the view's, not the far side's,
  as the image is sampled where the view sees the hole.
- While the view's eye is in a portal's hole, closer to its plane than the
  near plane's corners (about 7 units at a 90° view), the surface is also drawn
  as a box reaching that far behind the plane (`shared/portal_box.ts`): the
  flat surface and the wall would both be clipped, and the clear colour shown,
  as a player stepping through stands in the hole. The box's sides would let
  the wall beside the hole be clipped within 4 units of an edge, which a
  player's box keeps the eye out of.
- `r_portalrecursion` 0 draws no views, 1 (the default) the portals the view
  sees, with the portals seen through them flat. 2 or more shows those the
  frame before's images, framed as the view saw them, each portal keeping two
  targets in turn. That deviates from FTE, which draws each level again: the
  depth isn't bounded, and an image trails by a frame.
- `r_portaladaptive` 1 (Icaro's) halves the views' resolution while frames are
  slow, then draws each every other frame (the `util/dynres.ts` controller
  that `r_part_adaptive` uses); 0 always draws them in full, and 2 and 3 hold
  the first and second steps. On an M-series Mac, at 1280×720, a view cost
  about 1.8 ms of CPU and GPU on `lq_e1m1` (WebGPU; WebGL2, CPU only, about
  the same): half resolution saved nothing there, every other frame about
  half. Not measured on a slow GPU.
- The server adds the partner's PVS to a client's that holds a portal
  (`svAddPortalsToPVS`), so what is beyond it is sent.

Other:

- See-through alias and brush entities are drawn back to front by the distance
  from the eye to their bounding box (`r_alphasort`, default 1, as in
  Ironwail; 0 keeps the order their meshes joined the scene in). Particles stay
  last. World liquids, sprites and surfaces within one model aren't sorted, and
  there is no `r_oit`. See-through liquids don't write depth, as in
  QuakeSpasm and Ironwail (GLQuake's do), so a particle under the surface, drawn
  after it, shows over it untinted.
- `scr_conscale`, `scr_sbarscale` and `scr_menuscale` are 0, which fits them to
  the screen. A menu that takes taps fills the screen whatever `scr_menuscale`
  says.
- `^` colour codes are drawn as written, as in Ironwail.

Three.js:

- A pass over Three.js on 18 December 2026 merged #1495 to #1501, #1503,
  #1504, #1507 to #1516 and #1518. First fixes: shader warm-up one material at
  a time (#1495), unfiltered float targets where WebGL2 can't filter them
  (#1499), the mirror's target cleared (#1500), WebGL2 on devices with VR
  (#1504), and GPU memory in the perf tool (#1497). Then: world batches as one indexed mesh each (#1512), one node build for each kind
  of material (#1511) and one for all sprites (#1518), the world's uniforms
  that don't change in a frame set once (#1509), no forced world matrices
  (#1507), the screen cleared by the first render (#1508), the view's tint in
  the gamma pass (#1514), id's particle colours as an RGBA8 attribute (#1510),
  replacement wall images in texture arrays (#1515), refraction with
  `r_waterstyle 2` (#1513) and per-pixel dynamic lights (#1516).
- Tried and dropped, with no PR (M4 Pro, Chromium):
  - One dynamic-resolution target at full size, drawn through a viewport, so a
    step allocates nothing. On `ad_sepulcher` it cost 17% and 21% more GPU time
    at steps 0.6 and 0.5 on WebGPU (11% and 21% on WebGL2) and 32 MB, to remove
    a hitch that wasn't there: the worst frame after a step was 6.8 ms either
    way.
  - Three.js's reversed depth buffer. It fixed nothing on `ad_sepulcher` (no
    z-fighting in 240 views) and cost 5% more GPU time on WebGPU (WebGL2 too
    noisy to tell). Three.js then reversed only cameras outside VR, so VR
    would break; that was read in the source, not tried.
  - Other view target formats. sRGB-tagged RGBA8 was within a level of half
    floats at gamma 1, but dark colours band below it (10 levels at gamma 0.5),
    and `r_softemu` picked another palette colour in about 2.5% of pixels.
    RG11B10 has no alpha, so blending into it lost water and the view's tint.
  - Folding the skyroom's depth clear into the first render: one pass fewer,
    but slower on WebGPU at 5120 pixels wide (2.27 ms against 2.16, and 1.54
    against 1.45 again).
    A full-screen triangle for the post passes made no difference.
  - An 8-bit output buffer for VR: a dark ramp kept 6 levels where half floats
    kept 40, so it bands. Tried on a stand-in XR session, not a headset.
  - The world in a `BundleGroup`: 0.12 ms less CPU time a frame on `lq_e1m1`
    (WebGPU), whose whole world costs about 0.28 ms. It changed the draw order
    and was recorded again at each change of what is visible. Not built for the
    same reason: compacting the index on the graphics card (`setIndirect`),
    which could save at most 0.055 to 0.11 ms, and a `drawingPipeline` of
    Icaro's own, at most 0.026 ms.
  - Scripted particles made into quads in the vertex shader. With 16,000 test
    particles on `lq_e1m1`, freezing their buffers saved 0.55 ms of CPU time,
    about 0.035 ms for each 1,000, so the rewrite could save less; it was
    estimated at 600 lines. It is worth it only if a phone's CPU near the
    65,536-particle cap matters.
- Not tried, and still open (see [In flight and planned](#in-flight-and-planned)):
  - Instancing alias models. It waited for their light to move to the graphics
    card, and #1516 kept it on the CPU, as Ironwail does.
  - Batching brush entities. Then, the 40 brush entities in view on `lq_e1m1`
    took about 0.1 ms of `renderer.render`, the most batching could save. The
    count of 21 December, which times the whole screen, found up to 0.65 ms at
    other views, most of it in the brush entities with liquids.
