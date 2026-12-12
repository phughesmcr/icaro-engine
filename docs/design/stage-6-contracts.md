# Stage 6: contracts

Four boundaries: a scene the renderer can draw without knowing Quake structs,
a game that registers itself, a UI that can be DOM or Quake 2D, and an audio
device that is not WebAudio buried in the mixer. This note is the interfaces.
It does not add them.

Think and touch are not installed here. Stage 7 owns that API and adds the
hook compose calls. This note and the stage 7 note agree on that.

## The problem

`src/core/draw/render_port.ts` is the renderer's view of a frame, and it is
shaped like Quake. `RefDef` (`render_port.ts:13-20`) is a view rectangle, an
origin and a fov. The file imports `MSurface`, `AliasHdr` and `Model` from
`src/core/model/mod_types.ts` (`render_port.ts:10`). A renderer that is not
drawing Quake brush models still has to speak those types.
`src/render/three_renderer.ts` is the only implementation. The port's header
says it reads only these types (`render_port.ts:2-6`). The same file also
holds `SoundListener` (`render_port.ts:384-393`), which is the mixer's
listener, not a draw.

`src/core/draw/r_bind.ts` holds what `Renderer.bind` last stored, plus the
debug view of the local server. It is not import-time registration of the
renderer. See below.

Games are a fixed table. `src/app/games.ts:17-20` maps `quake` and `icaro`
to their `GameModule`s. The client halves are `client_games.ts`. The
dedicated server imports `games.ts` and loads no client module
(`games.ts:5-6`). There is no call a loaded module makes to register itself.

Menus are Quake 2D. The accessibility mirror already turns the open menu
into DOM (`src/platform/browser/a11y_mirror.ts:1-10`).

Sound is WebAudio inside `src/core/sound/snd_dma.ts`. Each playing channel
has an `AudioBufferSourceNode` (`snd_dma.ts:3-5`). The mixer and the device
are one file.

Client-side QuakeC draws through `scene_poly.ts` and `cl_csqc_view.ts`.
Particles are simulated in `part_script.ts` and drawn by files that import
three.js. Neither is on the port except `ParticleSink`, which is a spawn
list, not the simulation and not the draw.

## Scene

The renderer accepts preallocated tables and a view record. It does not
accept an `MSurface`, and it does not accept a fresh `SceneMesh` object
each frame. Allocating one object per drawable per frame breaks Golden
Rule #4. Producers write counts and fields into buffers the session
allocated at map load. A drawable is a handle (a number) plus the fields
in its slot.

Ironwail's `R_RenderView` (`Quake/gl_rmain.c:2037`, read from
`https://raw.githubusercontent.com/andrei-drexler/ironwail/master/Quake/gl_rmain.c`)
draws one view: `R_SetupView` (`gl_rmain.c:965`) then the scene. The file
keeps `r_matview` and `r_matproj` (`gl_rmain.c:36-37`). QuakeSpasm-Spiked's
`PF_cl_renderscene` (`Quake/pr_ext.c:7200`, read from
`https://raw.githubusercontent.com/Shpoike/Quakespasm/qsrebase/Quake/pr_ext.c`)
computes the refdef and calls `R_RenderView`. There is no `pr_csqc.c` on
that branch (the fetch returned 404). Icaro already draws more than one
view a frame. The cap is `CSQC_MAX_SCENES` (`cl_csqc_view.ts:234`), and
`csqcViewRender` (`cl_csqc_view.ts:467`) draws each `renderscene` as it is
called.

```ts
/** One view. The session owns a fixed array of these. */
export interface ViewRecord {
  readonly vrect: { x: number; y: number; width: number; height: number };
  vrectScale: number;
  readonly origin: Float32Array; // 3
  readonly angles: Float32Array; // 3
  fovX: number;
  fovY: number;
  drawworld: boolean;
  drawviewmodel: boolean;
  /** Views already finished this frame. 0 clears colour. */
  viewsdrawn: number;
  /** Render-target handle, or -1 for the screen. */
  viewtarget: number;
  readonly skycamera: Float32Array; // 3
  readonly skyspin: Float32Array; // 4
  skycameraon: boolean;
  readonly vrbaseangles: Float32Array; // 3
  readonly vrbaseorigin: Float32Array; // 3
  vrbaseknown: boolean;
  readonly vBlend: Float32Array; // 4
  gamma: number;
  contrast: number;
  forceunderwater: boolean;
  realtime: number;
}

export interface Scene {
  /** Map load. Returns a texture handle. */
  createTexture(width: number, height: number, rgba: Uint8Array): number;
  disposeTexture(handle: number): void;
  /**
   * Draw `viewCount` views from the session's view table, then the 2D
   * command list. No allocation.
   */
  draw(viewCount: number): void;
}
```

`RefDef` (`render_port.ts:13-20`) becomes one `ViewRecord`. Fog stays the
`RenderFog` idea (`render_port.ts:29-32`): density 0 is off, plus `skyfog`.
The backend builds the view and projection matrices. It may batch any
slots that share a texture. The interface does not force a draw call per
slot. Whether this backend batches is an open question; `three_batched_mesh.ts`
exists because batching is the win.

### What replaces each member of render_port.ts

`RefDef` → `ViewRecord` (rectangle, origin, angles, fov).

`LightStyle` (`render_port.ts:23-26`) → a preallocated array on the world
upload: length and map string. Producers read it when they rebuild a
lightmap. It is not a per-frame object.

`RenderFog` → one fog record on the session (density, color, skyfog).

`RenderFrame` (`render_port.ts:42-110`), field by field:

- `time`, `oldtime`, `realtime`, `frametime` → the session clock, written
  once a frame. `realtime` is the warp clock. `frametime` is the mixer's,
  and moves with `SoundListener`.
- `refdef` → the `ViewRecord` being drawn.
- `viewentity`, `maxclients` → integers on the session.
- `forceunderwater` → `ViewRecord.forceunderwater` (warp).
- `viewent` → the viewmodel entity the alias producer reads. The draw is
  gated by `drawviewmodel`.
- `signon` → the session refuses `draw` until signon, which is today's
  early return in `renderView`.
- `sv_gravity` → a number the particle sim reads. It leaves the renderer
  with the sim, for `fx/`.
- `drawviewmodel` → `ViewRecord.drawviewmodel`. `gl_rmain.ts:823` already
  skips the weapon when this is false.
- `drawworld` → `ViewRecord.drawworld`.
- `viewsdrawn` → `ViewRecord.viewsdrawn`. A later view keeps colour and
  clears depth (`render_port.ts:69-73`).
- `viewtarget` → `ViewRecord.viewtarget`, a handle. `null` today
  (`render_port.ts:81`) is handle `-1`. `cl_csqc_view.ts:590` sets it for
  a render target, and that view is not one of `viewsdrawn`
  (`render_port.ts:78`). The cap is `CSQC_MAX_TARGET_SCENES`
  (`cl_csqc_view.ts:236`).
- `skycamera`, `skyspin`, `skycameraon` → the same fields on `ViewRecord`.
- `vrbaseangles`, `vrbaseorigin`, `vrbaseknown` → the same fields. The
  headset pose the backend used is `RenderFeedback.rOrigin`
  (`render_port.ts:313`), still a preallocated `Float32Array`.
- `vBlend` → `ViewRecord.vBlend`. `rPolyBlend` reads it
  (`gl_rmain.ts:1705`).
- `v_gamma`, `v_contrast` → `ViewRecord.gamma` and `contrast`.
  `Renderer.endFrame` (`render_port.ts:363-365`) is the gamma pass after
  the warp.
- `visedicts`, `numvisedicts` → the alias producer's input. The scene
  stores the instance slots that producer filled, not the `Entity` array.
- `dlights` → a preallocated light table (position, colour, radius),
  count set each frame.
- `lightstyles` → the world array above.
- `fog` → the fog record.

`RenderWorld` (`render_port.ts:113-119`) → the map-load upload:
`worldmodel`, `modelPrecache`, `entities`, `staticEntities`, `tempEntities`
stay producer inputs. `RenderSession.newMap` still receives them once.
The scene keeps the handles that upload created.

`DebugEdict` and `DebugServerView` (`render_port.ts:122-148`) → not scene
data. See `r_bind` below. After stage 4 the renderer does not read `sv`.
BBox debug is a message, or it is absent when there is no local server.

`GpuTextureSlots` and `EntitySlots` (`render_port.ts:157-171`) → stay on
the three.js side of the backend, so core never names three.js types.
Core's handle is `GpuTexture`.

`GpuTexture` (`render_port.ts:184-188`) → a texture handle plus
`disposeTexture`. The fullbright layer is a second handle. `unregisterTexture`
(`ModelUploader`, `render_port.ts:217`) drops it from the backend's
registry. `RenderSession.clearMemory` (`render_port.ts:266`) and
`Renderer.shutdown` (`render_port.ts:380`) are the other disposal points.
`ModelUploader.loadTexture`, `loadSpriteRGBA`, `createFallbackTexture`,
`loadExternalTexture` and `loadExternalSkin` (`render_port.ts:198-227`)
are the uploads that mint handles.

`ModelUploader` (`render_port.ts:194-258`), the rest:

- `initCvars` → backend init.
- `subdivideSurface` → the producer builds warp meshes at load. The scene
  stores a mesh handle per turbulent surface.
- `polyForUnlitSurface` and `initSky` → sky mesh and sky texture handles.
- `makeAliasModelDisplayLists`, `loadSkelModel`, `loadMD5MeshModel` →
  pose buffers. The per-frame record is below (alias lerp).
- `checkAnisotropy`, `novis`, `fullbright`, `nolerpList`, `noshadowList`
  → session queries the producer already makes. They are not drawables.

`RenderSession` (`render_port.ts:261-278`):

- `newMap`, `clearMemory`, `warmup`, `whenWarm`, `cancelWarmup` → session
  lifetime. Warmup still takes the first view, fog included.
- `translatePlayerSkin` → replaces one skin handle.
- `loadSkyBox` → skybox textures. The command and worldspawn key stay.
- `setDebugServer` → the debug message, not a live `sv`.

`ParticleSink` (`render_port.ts:281-309`) → the spawn API the sim in
`fx/` implements. The renderer does not. See Particles.

`RenderFeedback` (`render_port.ts:312-323`) → one preallocated struct the
backend writes and the client reads: `rOrigin`, `vpn`, `vright`, `vup`,
`rFrameCount`, `gpuStatus`, `gpuSamples`, `gpuTotalMs`.

`ViewBuffers` and `Renderer.readViewBuffers` (`render_port.ts:329-336`,
`377`) → the same offscreen depth and label read. The caller passes
width and height; the session reuses the buffers. Null while the view
cannot be drawn, as today.

`Renderer` (`render_port.ts:339-381`):

- `bind` → once a session, the client's world and the view table.
- `init` → backend init, including `ModelUploader.initCvars`.
- `models`, `session`, `particles`, `feedback` → the pieces above.
  `particles` is the sim, not the backend.
- `beginView` → picks the leaf and returns contents. Still no draw.
- `beginFrame` → quality and dynamic resolution.
- `renderView` → `Scene.draw` for the views queued this frame.
- `endFrame` → warp, then gamma, using the view's `forceunderwater`,
  `vBlend`, `gamma` and `contrast`.
- `draw2D` → the command list in `draw2d.ts`, which is already
  preallocated (`D2D_MAX_QUADS` at `draw2d.ts:25`). The backend uploads
  that buffer. It does not walk Quake 2D calls.
- `textureModeChanged` → the backend refilters its texture handles.
- `shutdown` → dispose the handles and the device.

`SoundListener` → the audio port. It does not stay on the scene.

### Textures, lightmaps, UVs, lerp, sky, warp, viewmodel

Textures are the handles above. A world surface slot holds a texture
handle, a lightmap handle, and the UV ranges. Today the lightmap chain is
`gl_rsurf.ts:208-209`, and the lightmap UVs are written at
`gl_rsurf.ts:929`. Those numbers move into the surface slot at load, and
the frame only dirties a lightmap handle when a style or a stain changes.

Alias lerp is three numbers on an instance slot: `pose1`, `pose2`,
`blend`. `rDrawAliasModel` (`gl_mesh.ts:1081`) already computes them into
`lerpdata` (`gl_mesh.ts:1092-1094`). The slot is that record. No new
object. `r_lerpmodels` still forces `blend` to 1 (`gl_mesh.ts:1235`).

Sky is `initSky` plus `loadSkyBox`, and the skycamera fields on the view.
Sky surfaces are the skychain `gl_rsurf.ts` already builds (`gl_rsurf.ts:343-344`).

Warp is the underwater flag and `realtime` on the view, the subdivided
water meshes (`gl_rsurf.ts:145` and `171`), and `endFrame`.

The viewmodel is an alias instance with `drawviewmodel` clear meaning
"skip it". `gl_rmain.ts:823` is that test today.

The VR pose is the view's `vrbase*` fields. The pose the backend actually
used comes back in `rOrigin`.

### r_bind

`rBound` (`r_bind.ts:29-33`) is the bound frame, the bound world, and
`rDebugserver`. `rBindScene` (`r_bind.ts:36`) is what `Renderer.bind`
calls. `rSetDebugServer` (`r_bind.ts:45`) stores the debug view.
`rSetDebugServerHooks` (`r_bind.ts:67-85`) is the part that reads `sv`:
`sv_main.ts` passes `getSv`, `getSvPlayer` and `svFatPVS`, and the view
calls them. The file header says `sv_main.ts` calls this once at import
(`r_bind.ts:62-64`). That is bound state plus a live server read. It is
not how a game registers a renderer.

Compose passes the `Scene`. The debug view is a stage 4 realm problem:
the client worker must not call into `sv`. This stage does not pretend
the read is gone. The scene PR stops the backend importing `sv`; the
debug path stays a port the server side fills, and stage 4 is what
makes that fill a message.

### CSQC

`scene_poly.ts` is the client program's 3D polygons. The header cites
FTE `engine/client/pr_csqc.c`. The list is allocated once
(`scene_poly.ts:49-57`): positions, UVs, colours, and runs that share a
picture, a blend and a cull flag. `scenePolyClear` resets counts
(`scene_poly.ts:62`). The scene consumes that list as one mesh handle
whose vertex count is `scenePolyList.verts`. Nothing in the draw allocates.

`cl_csqc_view.ts` is the view. `csqcViewRender` writes `viewsdrawn` and,
for a target, `viewtarget` (`cl_csqc_view.ts:590`). The scene's view
table is those records, length `CSQC_MAX_SCENES` plus
`CSQC_MAX_TARGET_SCENES`, allocated once. QSS's `PF_cl_renderscene`
(`pr_ext.c:7200-7212`) draws one `R_RenderView`, then the blend and the
2D canvas. Icaro's several views are the `viewsdrawn` rule already on
`RenderFrame`.

### Particles

`part_script.ts` simulates. Its header says it has no renderer code and
that `render/r_part_script.ts` draws the pool. `r_part.ts` draws the
legacy pool and imports three (`r_part.ts:5`). Both stay the wrong side
of the port until the split below.

Simulation moves to `fx/`, as the migration plan says. `ParticleSink` is
the spawn API that sim implements (`runParticleEffect`, trails,
explosions, weather, `clear`). `sv_gravity` moves with it.

The path-map PR, which is separate, puts the server's particle builtins
in `src/server/builtins/particles.ts` and the three.js particle drawing
in `src/render/particles/`. The drawing does not move to `fx/`. `fx/`
owns the sim and the sink. `src/render/particles/` reads the pool and
fills scene instance slots.

### Several renderer PRs

These producers import three, so one PR that hides all of them behind
`Scene` is not a reviewable change:

- `src/render/gl_rmain.ts:6`
- `src/render/gl_rsurf.ts:11`
- `src/render/gl_mesh.ts:5`
- `src/render/r_part.ts:5`
- `src/render/gl_model_upload.ts:10`

Each PR below keeps the pixels. A PR that does not change a draw does
not change a bench checksum. A PR that does change a draw says so.

1. Scene tables, `ViewRecord`, and `three_renderer.ts` drawing the world
   from surface slots (lightmaps, UVs, sky, skybox, warp). Gate:
   `deno task ci`, and `icaro-browser-check` on a map with water and a
   skybox.
2. Alias slots, skins, lerp and the viewmodel (`gl_mesh.ts`,
   `gl_model_upload.ts`). Gate: `deno task ci`, and a browser check of a
   player and a monster, including the weapon model.
3. CSQC: scene polygons and the view table (`scene_poly.ts`,
   `cl_csqc_view.ts`, `gl_scenepoly.ts`), including a second view and a
   `viewtarget`. Gate: `deno task ci`, and a browser check of a CSQC
   program that calls `renderscene` twice.
4. Particle drawing in `src/render/particles/`, with the sink pointed at
   the sim. The move of `part_script.ts` into `fx/` is this PR only if
   the sink is the boundary it crosses. The server builtins wait for the
   path-map PR. Gate: `deno task ci`, and a browser check of a rocket
   trail and of rain or snow.
5. `draw2D` consuming the existing `draw2d.ts` buffer, if PR 1 did not
   already. Gate: `deno task ci`, and a browser check of the console and
   the status bar.

`r_bind.ts`'s debug server read is removed from the backend in PR 1.
The hook that fills it stays until stage 4.

## Games

A game registers from compose, not from a module body. The table in
`games.ts` becomes the result of those calls.

```ts
export interface RegisteredGame {
  readonly module: GameModule; // src/core/game/game_module.ts
  /** Null on a dedicated server, which loads no client module. */
  readonly client: ClientGame | null;
  /**
   * Stage 7 adds this. Compose calls it once the entity table exists.
   * This stage does not define it and does not install think or touch.
   */
  // install?(api: EntityGame): void
}

export function registerGame(game: RegisteredGame): void;
```

`ClientGame` already exists (`game_module.ts:384-397`): `createClient`,
`assets`, `agent`, and the protocol id the client accepts. Separate
realms need that half. The dedicated server registers `client: null`.
A host with a client registers both, which is what `GameChoice.choose`
returns today (`game_module.ts:406-410`, `client_games.ts:18-20`).

Content is `GameContent` (`game_module.ts:100-116`): mission packs, the
registered picture, and `setGameDirs`. The entry point installs it with
`comSetContent` before `comInitArgv`. `engineStart` does that at
`engine_start.ts:336-337`, and calls `contentGame.choose()` only after
the paks are mounted (`engine_start.ts:418`). The game is chosen then
because `chooseGame` reads `icaro-module.txt` (`games.ts:39-41`).
`registerGame` does not change that order. Compose installs the content,
mounts, then chooses and registers the module.

`id1` and `hipnotic` both map to the `quake` module. `DEFAULT_GAME` is
`"quake"` (`games.ts:32`). `hipnotic` is a flag on Quake's content
(`src/games/quake/content.ts:18-19`), set when the mounted directories
include `hipnotic` or `quoth` (`content.ts:70-72`). It is not a second
`GameModule`. The product list already treats it as a mission pack
(`src/games/quake/products.ts`).

`PakRule` is not exported. It is a private interface in
`products_port.ts:11`. The exported bundle is `PlatformProducts`
(`products_port.ts:55`), which holds `pakRules`, and `productsSet`
(`products_port.ts:74`) is what the entry point calls. `registerGame`
does not take pak rules. The game's `products.ts` still fills
`PlatformProducts`, and compose still calls `productsSet` before URL and
pak code runs.

Calling `registerGame` twice with the same `GameModule.name` is an error.
`productsSet` stays the read side for launcher facts. It is not a second
place the module is named.

Think and touch are the stage 7 game API. This interface does not
install them. Stage 7 adds `install` on `RegisteredGame` and says compose
calls it after the entity table exists. A game with no TypeScript
entities omits it.

What moves behind the registration:

- `src/app/games.ts` and `src/app/client_games.ts` — the table, filled by
  compose instead of by a source file that imports every game.
- `src/games/quake/` and `src/games/icaro/` — the modules compose
  registers. Quake's content and Icaro's content stay `GameContent`.
- `src/platform/ports/products_port.ts` — unchanged in shape. `PakRule`
  stays unexported.

The dedicated server imports `registerGame` and the games it was asked
to host, not a table of all of them.

## UI

The menu is the retained `ClientMenuState` (`game_module.ts:223-232`):
a cursor, a grab flag, a name, and rows. A row is `ClientMenuRow`
(`game_module.ts:212-217`): `id`, `label`, `kind`, `value`.
`a11y_mirror.ts` already renders that as a DOM listbox and moves focus
with the cursor (`a11y_mirror.ts:8-10`).

`kind` grows `slider`, `pic` and `text`. A slider's `value` is the
position. A pic's `value` is the picture path. A text row's `value` is
the string being edited, and the row carries `focus: boolean`. The DOM
implementation binds those. It does not take `text(x, y)`. That call is
the Quake 2D command list (`draw2d.ts`), which is the canvas
implementation of the same state: `GameClient.drawMenu`
(`game_module.ts:285`) keeps writing quads.

Nothing under the future `src/ui/` touches the DOM at import time. The
mirror stays in `platform/browser`, which is the DOM implementation.
The Quake 2D implementation is `src/games/shared/menu/` plus
`draw2d.ts`. Console text stays on the 2D command list. It is not a
menu row.

What moves behind the retained state:

- `src/games/shared/menu/` — fills `ClientMenuState`, including the new
  kinds.
- `src/core/draw/gl_screen.ts`, `gl_draw.ts`, `draw2d.ts` — the canvas
  implementation.
- `src/platform/browser/a11y_mirror.ts` — the DOM implementation that
  already exists, extended for slider, pic, text and focus.

## Audio

The mixer decides what is audible. A device plays clips. WebAudio is one
device. The clip type is not named `AudioBuffer`: that is the DOM name
`snd_dma.ts` already uses for `AudioBufferSourceNode`.

```ts
export interface PcmClip {
  readonly samples: Float32Array;
  readonly rate: number;
  /** Sample index to loop from, or -1. Today's Sfx.loopstart. */
  readonly loopStart: number;
}

export interface AudioVoice {
  play(clip: PcmClip, when: number): void;
  stop(): void;
  setGain(left: number, right: number): void;
  /** snd_dma.ts sStartVoice sets source.loop from loopstart (1189-1192). */
  loop(on: boolean): void;
  /**
   * Not set anywhere in src/ today. Builtin #63 changepitch is pfFixme
   * (pr_cmds.ts:2009). The device exposes it so pitch is not a mixer
   * change later.
   */
  playbackRate(rate: number): void;
}

export interface AudioDevice {
  readonly rate: number;
  /** snd_dma.ts creates masterGain and sets it from the volume cvar (233-235). */
  setMasterGain(gain: number): void;
  /**
   * The underwater bus. snd_dma.ts puts the worklet between masterGain
   * and the output (279-281). Music does not go through masterGain
   * (snd_dma.ts:281).
   */
  setUnderwater(intensity: number): void;
  /** SoundCallbacks.onUnlockAudio (audio_port.ts:21), inside a user gesture. */
  unlock(): void;
  /** cd_audio.ts. Looping is the track's looping flag, separate from a voice. */
  playMusic(url: string, loop: boolean): void;
  stopMusic(): void;
  voice(): AudioVoice;
  /** SoundListener, which today lives in render_port.ts:384-393. */
  setListener(listener: SoundListener): void;
}
```

`snd_dma.ts` splits. Channel choice and gain stay in `src/core/sound/`.
Node construction moves to `src/platform/browser/audio/`. A headless host
uses a device whose `play` discards samples. `headless_host.ts:37` already
says `sInit` finds no `AudioContext`, so sound stays off. The device must
not open one.

What moves behind `AudioDevice`:

- The WebAudio half of `snd_dma.ts` (the nodes at `snd_dma.ts:3-5`, the
  master gain, the underwater worklet).
- `src/platform/browser/audio/cd_audio.ts` and the worklets — music and
  the underwater filter.
- `src/platform/ports/audio_port.ts` — the thin getter. `SoundCallbacks`
  stay the unlock and block hooks.

## PRs and gates

The renderer PRs are the five above. Then:

6. `registerGame`, from compose, with `ClientGame` and the existing
   content order. No think or touch. Gate: `deno task ci`, and the
   dedicated server still starts Quake and Icaro. `id1` and `hipnotic`
   still choose `quake`. No visual change. No bench-checksum change.
7. Retained menu state grows slider, pic, text and focus. The canvas
   implementation only. The DOM mirror learns the new kinds in a later
   PR if the open question below says the in-game menu is DOM. Gate:
   `deno task ci`, and a browser check of the main menu.
8. `AudioDevice`. Gate: `deno task ci`, and a browser check that a
   gunshot, the underwater filter and a music track still play. Headless
   starts without an `AudioContext`.

None of these change movement or the protocol.

## Open questions

- Does the backend batch slots that share a texture, or does the producer
  hand it batches? `three_batched_mesh.ts` exists because batching is the
  win. The interface should not force a draw call per slot.
- Are in-game menus DOM, or only the launcher (`src/platform/browser/intro.ts`),
  leaving the in-game menu on Quake 2D? The accessibility mirror already
  renders the in-game menu as DOM either way.
