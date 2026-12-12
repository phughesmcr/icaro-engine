# Stage 6: contracts

Four boundaries the engine does not have yet: a scene the renderer can draw
without knowing Quake structs, a game that registers itself, a UI that can
be DOM or Quake 2D, and an audio device that is not WebAudio buried in the
mixer. This note is the interfaces. It does not add them.

## The problem

`src/core/draw/render_port.ts` is the renderer's view of a frame, and it is
shaped like Quake. `RefDef` (`render_port.ts:13`) is a view rectangle, an
origin and a fov. The file imports `MSurface`, `AliasHdr` and `Model` from
`src/core/model/mod_types.ts` (`render_port.ts:10`). A renderer that is not
drawing Quake brush models still has to speak those types.
`src/render/three_renderer.ts` is the only implementation, and the port's
own header says it reads only these types (`render_port.ts:2-6`).

Games are a fixed table. `src/app/games.ts:17-20` maps `quake` and `icaro`
to their `GameModule`s. The dedicated server imports that file
(`games.ts:6-7`). There is no call a loaded module makes to register
itself. Product facts (mission packs, pak rules, launcher titles) go
through `src/platform/ports/products_port.ts`, installed once by the entry
point (`products_port.ts:1-5`).

Menus are Quake 2D. `src/games/shared/menu/` draws with the 2D command list.
A DOM menu has nowhere to plug in.

Sound is WebAudio inside `src/core/sound/snd_dma.ts`. The header says each
playing channel has an `AudioBufferSourceNode` (`snd_dma.ts:3-5`). The mixer
and the device are one file. `src/platform/ports/audio_port.ts` is the start
of a port and does not own playback.

## Scene

The renderer accepts a scene. It does not accept an `MSurface`. Quake's
world, alias models and particles are producers that fill the scene. The
Three.js backend is one consumer.

```ts
/** One drawable. Producers fill it. The backend does not know who did. */
export interface SceneMesh {
  readonly transform: Float32Array; // 16, column-major
  readonly geometry: number; // handle from Scene.createGeometry
  readonly material: number;
  readonly firstVertex: number;
  readonly vertexCount: number;
}

export interface SceneLight {
  readonly position: Float32Array; // 3
  readonly color: Float32Array; // 3
  readonly radius: number;
}

export interface SceneFrame {
  readonly view: Float32Array; // 16
  readonly projection: Float32Array; // 16
  readonly fog: { readonly density: number; readonly color: Float32Array };
  readonly meshes: readonly SceneMesh[];
  readonly lights: readonly SceneLight[];
}

export interface Scene {
  createGeometry(positions: Float32Array, indexes: Uint32Array): number;
  createMaterial(color: Float32Array, blend: "opaque" | "alpha" | "add"): number;
  draw(frame: SceneFrame): void;
}
```

`RefDef` (`render_port.ts:13-20`) becomes the view and projection matrices
inside `SceneFrame`. Fog stays the `RenderFog` idea (`render_port.ts:29-30`):
density 0 is off. `MSurface`, `AliasHdr` and the particle records stay on
the producer side, in today's `src/render/gl_*.ts` and `src/render/r_part.ts`,
which become the code that fills `SceneMesh`. `three_renderer.ts` implements
`Scene` and loses its import of those Quake types.

What moves behind `Scene`:

- `src/render/three_renderer.ts`, `three_batched_mesh.ts` — the backend.
- `src/render/gl_rmain.ts`, `gl_rsurf.ts`, `gl_mesh.ts`, `gl_alias` loaders
  (`gl_model_upload.ts`, `mod_alias` in `src/core/model/`) — producers.
- `src/core/draw/render_port.ts` — replaced by the interfaces above. The
  Quake-shaped fields do not survive.

`r_bind.ts` (`src/core/draw/r_bind.ts`) is import-time registration. The
app's `compose` passes the `Scene` in. That file goes away in the same PR
as the interface, not before.

## Games

A game registers. The table in `games.ts` becomes the result of those
calls, not a source file the dedicated server must edit to add a game.

```ts
export interface GameContentRules {
  /** Directory name under the data folder. */
  readonly id: string;
  /** Pak recognition. Today's PakRule (products_port.ts). */
  readonly pakRules: readonly PakRule[];
  readonly title: string;
}

export interface RegisteredGame {
  readonly content: GameContentRules;
  readonly module: GameModule; // src/core/game/game_module.ts
}

export function registerGame(game: RegisteredGame): void;
```

`registerGame` appends to the list `games.ts` walks. Calling it twice with
the same `content.id` is an error. `productsSet` (`products_port.ts`) is
what `registerGame` does for the active game, so the port stays the read
side and stops being a second place a game is named.

What moves behind it:

- `src/app/games.ts` and `src/app/client_games.ts` — the table, filled by
  registration instead of by imports of every game.
- `src/games/quake/products.ts` and `src/games/quake/content.ts` — the
  `GameContentRules` for Quake.
- `src/games/icaro/game.ts` and `src/games/icaro/assets.ts` — Icaro's row.
- `src/platform/ports/products_port.ts` — the read side, unchanged in shape.

The dedicated server (`server/game_server.ts`) imports `registerGame`'s
module and the games it was asked to host, not a table of all of them.

## UI

A menu asks a port to show a list, a slider, or text. Quake 2D and the DOM
are two implementations. The game does not know which.

```ts
export interface UiList {
  readonly id: string;
  readonly items: readonly string[];
  selected: number;
}

export interface UiPort {
  begin(): void;
  text(x: number, y: number, s: string): void;
  list(list: UiList): void;
  end(): void;
}
```

The Quake 2D implementation writes the command list `src/core/draw/draw2d.ts`
and `src/games/shared/menu/menu_draw.ts` already build. The DOM
implementation writes elements and is allowed to touch the document. Nothing
under the future `src/ui/` touches the DOM at import time. That matches the
review: only an app and `platform/browser` may.

What moves behind `UiPort`:

- `src/games/shared/menu/` — callers of the port.
- `src/core/draw/gl_screen.ts`, `gl_draw.ts`, `draw2d.ts` — the Quake 2D
  implementation.
- `src/core/console/con_draw.ts` — console text through the same `text` call.
- A new `src/platform/browser/` DOM implementation, not written in this note.

## Audio

The mixer decides what is audible. A device plays buffers. WebAudio is one
device.

```ts
export interface AudioBuffer {
  readonly samples: Float32Array;
  readonly rate: number;
}

export interface AudioVoice {
  play(buffer: AudioBuffer, when: number): void;
  stop(): void;
  setGain(left: number, right: number): void;
}

export interface AudioDevice {
  /** Sample rate the mixer should produce. */
  readonly rate: number;
  voice(): AudioVoice;
  /** Listener. Today's SoundListener idea in engine-interfaces.md. */
  setListener(origin: Float32Array, forward: Float32Array): void;
}
```

`snd_dma.ts` splits. The channel logic (which sounds, what gain) stays in
`src/core/sound/`. `AudioBufferSourceNode` construction moves to
`src/platform/browser/audio/`. A headless host uses a device whose `play`
discards samples, so the dedicated server does not open an audio context.

What moves behind `AudioDevice`:

- The WebAudio half of `src/core/sound/snd_dma.ts` (the nodes named at
  `snd_dma.ts:3-5`).
- `src/platform/browser/audio/bgm_tracker.ts` and the worklets — they already
  are the device side for music and the underwater filter.
- `src/platform/ports/audio_port.ts` — replaced by `AudioDevice`, or kept as
  the thin getter the mixer calls.

## PRs and gates

Each interface is its own PR. None of them change movement or the protocol.

1. `Scene`, with `three_renderer.ts` behind it and the Quake producers
   filling it. Gate: `deno task ci`, and `icaro-browser-check` on a map,
   because this is rendering. Bench checksums for `render` may change. The
   PR says so.
2. `registerGame`. Gate: `deno task ci`, and the dedicated server still
   starts Quake and Icaro. No visual change.
3. `UiPort` with the Quake 2D implementation only. The DOM implementation is
   a later PR. Gate: `deno task ci` and a browser check of the main menu.
4. `AudioDevice`. Gate: `deno task ci` and a browser check that a gunshot
   and the underwater filter still play. Headless starts without an audio
   context.

## Open questions

- Does `SceneMesh` batch, or does the backend batch meshes that share a
  material? `three_batched_mesh.ts` exists because batching is the win.
  The interface should not force a draw call per mesh.
- Is `registerGame` called from the game's module body, or from the app's
  `compose`? Module-body registration is the import-time style the review
  wants gone. `compose` is the better caller. The interface above allows
  either. The PR should pick `compose`.
- Is the DOM menu a second `UiPort` for the same screens, or only for the
  launcher (`src/platform/browser/intro.ts`), leaving the in-game menu on
  Quake 2D?
