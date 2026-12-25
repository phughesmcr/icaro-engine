# Performance

What has been measured, and the performance work still open. Netplay's numbers
are on [netplay](netplay.md), and device trials on [mobile](mobile.md).

Quake measured itself with `timedemo`, which plays a demo as fast as it can and
prints the frame rate, and Icaro has it too. A browser adds costs that Quake's C
didn't have: the download before the first frame, a garbage collector that can
pause a frame, shaders compiled while playing, and a phone that slows down as it
warms up. So Icaro also measures load time, memory and the slowest frames.

## In the code

- `tools/bench/`: benchmarks of the engine's parts under Deno. Each prints a
  checksum, so a change that makes something faster by breaking it shows.
  `deno task bench-ab` runs one alternately on a commit and the working tree.
- `tools/browser/perf.ts`: frame time, memory (the JavaScript heap, and GPU
  memory as Three.js estimates it) and load in a browser or on a phone
  (`deno task perf`).
- `src/render/dynamic_resolution.ts` (its controller is `src/util/dynres.ts`),
  `gpu_time.ts`, `warmup.ts` and `world_batch.ts`; `src/platform/perf_marks.ts`.

In the game, `scr_showfps` shows the frame rate and `r_gputime` the GPU's time.

### `r_bench`

`r_bench [frames] [rounds] [cvar ...]` measures what settings cost where the
player stands; `r_bench stop` ends it. On a phone, open the console with the
`CON` button, run it, keep still, and read the table when it says `done`.

It measures the settings as they are, then each cvar at 0, then all of them at
0, in interleaved rounds (120 frames and 2 rounds by default, after 30 frames or
more of warm-up each). The default cvars are `r_dynamic`, `r_particles`,
`r_shadows`, `r_waterwarp`, `gl_fullbrights` and `r_softemu`; one already at 0 is
left out. `spread` is how far the rounds lay apart: a smaller `diff` is noise.

- A frame rate cap (`host_maxfps`) or vsync hides differences in frame time.
  Compare GPU times then, where the device has them.
- Dynamic resolution and the adaptive particle limit stay where they were.
- In single player an open console pauses the game, which keeps the view still.
- Cvars are put back at the end, on `r_bench stop`, and on a disconnect or a new
  map. The temporary values are never saved.

The idea is from [QuakeShack](https://github.com/quakeshack/engine)'s `r_bench`.

## Measurements

Each was true on its date and hasn't been repeated. LibreQuake's `lq_e1m1`
unless the row says otherwise.

| Date | What | Result |
| --- | --- | --- |
| 2026-12-02 | Desktop, CPU slowed 4 times | median frame 2.0-6.7 ms on WebGPU, 2.2-9.2 ms on WebGL2 |
| 2026-12-02 | Download before the first frame | 597 KB gzip; 25 KB for the launcher |
| 2026-12-03 | Galaxy S25 Ultra | holds 60 and 120 Hz; 66 MB of JavaScript heap (the page's objects, without its buffers or a server Worker); loads in 2.4-2.6 s |
| 2026-12-03 | The same phone, 5 minutes of combat | "light" heat after 3 minutes; the engine's part of a frame rose from 1.9 to 2.9 ms |
| 2026-12-14 | The server in a Worker against on the page, desktop and S25 Ultra | one frame more latency (p95 36-38 ms against 19-22), the same frame time, about 70 MB more memory |
| 2026-12-15 | iPhone 11, Safari | holds 60 Hz on both renderers |
| 2026-12-15 | QuakeC's `find` over one block of memory, Arcane Dimensions' `ad_sepulcher` (4075 entities), 300 server tics | 741 ms before, 456 ms after |
| 2026-12-16 | The base's HUD in client QuakeC, with a list of 8 players, Chromium on a Mac | 12.5 µs a frame and 5.8 KB allocated, or 88 µs with the CPU slowed 6 times. The list shows only while scores are held; health alone takes 1.7 µs and 292 bytes. In an earlier run the TypeScript HUD took 1.7 µs with the list and 0.3 µs without |
| 2026-12-18 | Per-pixel clustered dynamic lights (`r_dlightpixel 1`) against the per-luxel CPU ones (the default), `r_bench` (as set minus `r_dynamic 0`), `lq_e1m1` at 1280x720, a Mac's GPU, three r187 (its GPU times sum the passes). Lights of radius 300 piled on the camera: 8, then 64 | frame (CPU) +0.3 then +1.4 ms before, +0.0 then +0.3 after, on WebGPU (WebGL2 +0.3, +1.5 before; +0.1, +0.2 after); GPU +0.0 before, +1.1 then +2.9 ms after on WebGPU (+2.3, +4.8 on WebGL2). 64 lights of radius 200 spread over the map: GPU +1.5 ms on WebGPU, +3.3 on WebGL2, the frame the same. With no light listed the shader does no more work |
| 2026-12-16 | Memory of the page and its server Worker on `lq_e1m1` again after eight different LibreQuake maps (heap and buffers after a collection, Chromium on a Mac) | 576 MB before and 287 MB after both let go of the last map and the Worker of texture pixels and sounds; 285 and 262 MB on the first map |
| 2026-12-16 | From opening a link to the base's `start` map to moving in it, first visit: the built client in Chromium on a Mac, page and Worker slowed 5.5 times, gzip, Play pressed at once, medians of 5 | 4G (9 Mbit/s, 60 ms): alone 3.7 s before and 2.9 s after the Worker started beside the page and took its paks, joining a room 3.9 and 3.0 s. Slow 4G (1.6 Mbit/s, 150 ms): 10.3 and 8.5 s alone, 10.5 and 8.0 s in a room. The first frame comes 30-90 ms before. The launcher is up after 0.3 s and 0.8 s |
| 2026-12-16 | The same, a later visit | 4G: 2.1 s before, 1.3 s after. Slow 4G: 3.0 and 1.5 s |
| 2026-12-16 | Download before the first frame on that first visit | 1537 KB gzip before, 1329-1366 KB after; 33 KB for the launcher. three.js is 303 KB, the engine 432 KB, the base's pak 345 KB and the server's Worker 170 KB |
| 2026-12-16 | The 3D view drawn to the canvas without Three.js's hidden copy, 2880x1800, WebGPU, Chromium on a Mac | 7 passes a frame and 79 MB of view buffers before, 4 and 60 MB after (underwater with the gamma changed, 199 MB before and 60 after). Median GPU time on `lqdm4` 1.74 ms before and 1.25 after; on WebGL2, 4.6 and 2.6 |
| 2026-12-16 | Garbage the page makes a frame in combat, one run each, WebGPU, Chromium on a Mac | `lq_e1m1` 99 KB before four small fixes and 43 after; `ad_sepulcher` 969 and 148 |
| 2026-12-17 | All JavaScript memory, page and server Worker, objects and buffers after a collection, on the first map loaded, WebGPU, Chromium on a Mac | `lq_e1m1` 246 MB on 16 December, before the memory fixes, and 215 after: the page's 48 of objects and 95 of buffers, the Worker's 30 and 42. `ad_sepulcher` about 1,610 and 1,480 from the dev server; 1,440 from the built client. The base's `start` 75 |
| 2026-12-17 | The same total with the game files in the browser's storage, as players have them, before and after the Worker read them only when needed | LibreQuake's `lq_e1m1` 214 and 195 MB; id's `e1m1` 196 and 146; `ad_sepulcher` 1,456 and 1,267, with the page's process 1,630 and 1,440 and its load 3.5 and 3.7 s (medians of 3) |
| 2026-12-17 | The same total, before and after the page stopped holding a stored pak's sounds, models and maps, medians of 3 (load times of 8, `ad_sepulcher` 18, over three batches) | `lq_e1m1` 155.9 and 126.9 MB, id's `e1m1` 135.6 and 87.3, `ad_sepulcher` 849 and 711; after several map changes 176.6 and 147.6, 156.4 and 108, 901 and 763. Peak resident memory of the page's process while loading 440 and 426 MB, 351 and 319, 1,477 and 1,184. Load 1.45 and 1.49 s, 1.23 and 1.21, 3.77 and 3.82 |
| 2026-12-17 | The 3D view limited to 1440 lines (`vid_viewlimit`) against no limit, `ad_sepulcher`, M4 Pro, Chromium | 2880x1800: the view's buffers 59 MB without and 42 with, median GPU time 4.4 and 3.6 ms on WebGPU, 5.2 and 4.5 on WebGL2. 3840x2160: 95 and 42 MB, 5.8 and 3.8 ms, 7.0 and 4.8 |
| 2026-12-22 | `vid_fsaa` 0, 2 and 4, `lq_e1m1` spin at 2880x1800 (view limited to 1440 lines), M4 Pro, Chromium | median GPU time 0.79, 0.72 and 0.92 ms on WebGPU (2 is 4 samples there), 2.22, 2.12 and 2.23 ms on WebGL2: within the run-to-run noise of a light scene; a heavier scene or a slower GPU may differ. Memory not measured |
| 2026-12-17 | Garbage and time a server tic at 72 Hz, before and after moves reused their traces, Deno, M4 Pro | `lq_e1m1` idle 5.7 and 0.5 KB, in a fight (70 monsters woken) 6.6 and 1.0; `ad_sepulcher` 20.9 and 0.5, and 32.8 and 1.9 (515 woken); `lq_e1m1` with 8 bots 42.6 and 1.9. Time a tic fell 5 to 15% with one player and 15 to 30% with 8, on a busy machine. A room of 4 WebSocket clients on `lqdm1`, 60 Hz: 30 and 19 KB, most of the rest Deno's sockets, events and timers |
| 2026-12-17 | All JavaScript memory with the game files in the browser's storage, measured the same way, before and after clipnodes and hull 0 became typed arrays, medians of 5 | `lq_e1m1` 196.3 and 188.6 MB: 3.2 MB less of objects in each of page and Worker, and 1.3 less of buffers in the two together. `ad_sepulcher` 1,266 and 1,203: 25 MB less of objects in each, and 13 less of buffers together. Load 1.16 and 1.17 s, 3.64 and 3.64 s. In Deno, a predicted move took 8 to 29% less time |
| 2026-12-17 | World batches with a material each, against one for each merged key and one pair of matrix and indirect textures for all but water, medians of 5 | Materials 239 and 26 on `lq_e1m1`, 599 and 197 on `ad_sepulcher`. The page and Worker total 155.9 and 152.0 MB, 848.6 and 831.2; textures at spawn 174 and 50, 1,171 and 318; graphics memory as Three.js counts it 0.5 and 9.9 MB less. Frame time is the same. Load 1.27 and 1.23 s, 3.63 and 3.42 s |
| 2026-12-17 | The same total, before and after the world walls' vertices got an index and smaller types, a lit one 32 bytes from 52, medians of 5 | `lq_e1m1` 115.2 and 113.1 MB, `ad_sepulcher` 645.3 and 621.4, all of it the page's buffers; `renderer.info` graphics memory 35.0 and 34.1 MB, 176.4 and 156.6. The index is about half of each saving. Load takes the same time |
| 2026-12-17 | The same total, before and after edges and vertexes became typed arrays, medians of 5 | `lq_e1m1` 188.7 and 178.3 MB: 5.2 MB less of objects in each of page and Worker. `ad_sepulcher` 1,203 and 1,084: 59 MB less of objects in each. Buffers are the same. Load 1.24 and 1.20 s, 3.77 and 3.74 s |
| 2026-12-17 | Peak memory of the renderer process (page and server Worker, resident size) while the first map loads, before and after a load stopped holding the map file twice, a polygon for every surface and the vertex arrays the backend had copied, WebGPU, Chromium on a Mac, medians of 4 or 8 | `lq_e1m1` 618 and 597 MB, `ad_sepulcher` 1,531 and 1,384, `ad_tears` 1,863 and 1,499, `alk_dismal` 1,650 and 1,238, `shib1` 1,616 and 1,232, mg3 `secret2` 1,094 and 954, mg1 `hub` 988 and 778. A blank tab is about 330 of each. The total after a collection and the load time are no higher |
| 2026-12-17 | The same total, before and after each entity kept only the vector views it uses, not a slot a QuakeC field, medians of 5 | `ad_sepulcher` (1,129 fields) 848.7 and 829.5 MB: 19.2 MB less of objects in the Worker. `lq_e1m1` 155.9 and 155.7 MB. A server tic takes the same time in Deno |
| 2026-12-17 | The same total, before and after QuakeC's statements were kept once, in the interpreter's array, not also as an object each, medians of 5 | `lq_e1m1` 115.2 and 114.5 MB, `ad_sepulcher` 645.4 and 639.6: 0.7 and 5.8 MB less of objects, nearly all in the Worker. Loading `ad_sepulcher`'s program took 16 to 20 ms in Deno, against 20 to 23 |
| 2026-12-17 | The same total, before and after surfaces, nodes, leafs, planes and texinfo became flat tables, medians of 5 | `lq_e1m1` 178.3 and 155.9 MB: 11.8 MB less of objects in the page and 11.3 in the Worker. `ad_sepulcher` 1,084 and 848: 123 MB less in the page and 119 in the Worker. The tables add 1.3 and 13 MB to the page's buffers; the Worker's shrink by 0.6 and 7.5, because it no longer keeps what only drawing reads. Load 1.20 and 1.18 s, 3.87 and 3.65 s |
| 2026-12-17 | The same total, before and after the page dropped its copy of the light maps' style planes, medians of 5 | `lq_e1m1` 155.8 and 149.1 MB, `ad_sepulcher` 848 and 825: all of it the page's buffers. After eight LibreQuake maps 176.6 and 169.8, after five changes between Arcane Dimensions' and id's 901 and 879 (medians of 3). Load 1.31 and 1.31 s, 4.2 and 4.0 s. Filling one page again as a brush entity first shows it takes under 1.3 ms, all of `ad_sepulcher`'s after a lost device about 20 ms (M4 Pro) |
| 2026-12-17 | The 64 network snapshots kept per client, before and after each became one block of typed arrays (75 bytes an entity) | Page and Worker, medians of 3: `lq_e1m1` 155.9 and 155.1 MB, `ad_sepulcher` 848.5 and 843.5 (3 MB less of objects in each, 0.4 more of buffers). The snapshots of a server with 8 players, in Deno: `lq_e1m1` 8.8 and 2.3 MB, `ad_sepulcher` 51 and 6.9, `ad_tears` 95 and 11. Bytes sent are the same; encoding and parsing are no slower |
| 2026-12-17 | Light map uploads in a rocket fight, a changed block's whole layer against only its changed rows, a demo of the fight timed with `timedemo`, 1280x720, Chromium on a Mac, medians of 3 | WebGPU: `lq_e1m1` 354 and 65 KB a frame, 61 and 48 KB of garbage, 0.66 and 0.54 ms of script; `ad_sepulcher` 1747 and 210 KB, 188 and 171 KB of garbage, 0.53 and 0.09 ms in the upload calls, its script time within the spread between runs. WebGL2, which sent the rows of one rectangle: 214 and 66 KB, 465 and 210 KB, in 1.8 to 2.4 times the calls, with garbage and script time unchanged |
| 2026-12-18 | Node builds (three compiles a material's node graph the first time it draws) in 14 s of a fight on `lq_e1m1`, a build made for each texture pair and entity against one for each kind of material, Chromium on a Mac, one run | WebGL2 64 builds in 47 ms and WebGPU 64 in 38 ms, 43 of them for walls and 5 for models, against 27 in 9 ms and 16 in 8 ms (a wall or a model not seen before builds nothing; what is left are sprites, one for each texture, the sky and water, and the batched world arrays). The same frame is pixel-for-pixel the same on both backends |
| 2026-12-18 | The node builds in 14 s of a fight on `lq_e1m1` (as above, `impulse 9`, forward and attack, turning), a build made for each sprite texture against one for all sprites, Chromium on a Mac, 2 runs a backend | WebGL2 12 builds in 6.0 ms and WebGPU 13 in 6.4 and 7.3 ms (12 of them sprites), against 0 and 1 in 1.7 and 1.9 ms (the one is the particles; the sprites are built in the warm-up). The 14 frames, of which 9 had a sprite, are byte-identical to `dev` except two frames with a few hundred pixels, 1 to 15 levels off, which two runs of `dev` differ by too |
| 2026-12-21 | Draw calls a view by kind (each `renderer.info` draw sorted by what it drew) and the CPU time of a screen update (`scrUpdateScreen`, the mean of 20 blocks of 10), with and without entities (`r_drawentities 0`). 10 views on `lq_e1m1` (the start, after rockets, and behind 8 monsters) and 8 on `ad_sepulcher`, the same on both backends, 1280x720, Playwright Chromium on an M4 Pro, one run each, before sky surfaces were batched | `lq_e1m1`: a median of 50 draws (16 to 130): world batches 27 (8 to 42), brush entities 8 (up to 38, and up to 16 more for their liquids), alias models 5 (1 to 14, the view weapon one of them), the sky up to 24, the world's liquids up to 12 on WebGPU and 1 on WebGL2, the 2D layer and gamma 7, sprites up to 2, id's particles 1, a corona 1 each. CPU 0.34 ms on both (0.16 to 0.96), 0.30 and 0.25 without entities; at most 0.65 ms for the brush entities, 0.12 for the alias models. `ad_sepulcher`: a median of 205 draws (95 to 692): alias models 48 (9 to 192), brush entities 35 (7 to 188), world batches 38 (18 to 54), scripted particles 18 to 46, the sky up to 24, the world's liquids up to 223 on WebGPU and 1 on WebGL2. CPU 1.86 ms on WebGPU and 1.47 on WebGL2, 1.09 and 0.85 without entities; at the start's view (191 alias and 188 brush draws, two interleaved runs) entities took 1.35 and 1.43 ms, the alias models alone about 0.8 and the brush entities 0.6 and 0.7. Hiding a kind removes all its work, so batching or instancing it would save less |
| 2026-12-21 | The world's sky as a mesh a surface and layer against one batch a layer, a view up into `lq_e1m1`'s sky (72 sky meshes) and `lq_e1m2`'s spawn (62), Chromium on an Apple M4 Pro, medians of 7 interleaved rounds of 500 frames | Draw calls 125 and 26, 118 and 34. CPU time to draw a frame on WebGPU 0.24 and 0.13 ms, 1.20 and 1.10; on WebGL2 0.24 and 0.15, 1.16 and 1.08. GPU time the same within the rounds' spread. Rewriting the batch's index for a new list takes under 1 µs, before the upload |
| 2026-12-21 | The world's liquids as one indexed mesh a batch (`WorldBatch`) against a `BatchedMesh` each, Arcane Dimensions' `ad_sepulcher` (see-through liquids), WebGPU, Chromium on a Mac, 16 rounds, one build open at a time and the order swapped each round | draws at the start 654 before, 430 after (the liquids 223, then 1); CPU 1.905 ms a frame before, 1.825 after (-4.2%), or 0.800 and 0.770 ms without entities; GPU 1.07 ms both. From two monsters' views the liquids took 90 draws, then 1, and the CPU 2.8% and 9.1% less. The same build against itself moved by up to 1.6% (CPU) and 7.7% (GPU). In 8-round runs on WebGL2, which drew them in one multi-draw before, and on `lq_e1m1`, the times moved no more than in views with no liquids, which moved by up to 33% (CPU) and 22% (GPU) |
| 2026-12-22 | The launcher's own files, gzip: page, script, font and one backdrop, on a wide and a tall screen | 48 and 49 KB; 60 and 57 KB before its new look, whose script is 3 KB larger and backdrops a third of the size |

### How entities are stored

QuakeC's entities live in one flat block a map, a row of words for each entity.
A spike on 13 December 2026 (Apple M4 Pro, Deno) compared that with a buffer an
entity, which Icaro had, and with a column a field:

- The flat block was at least 0.6 ns faster on every field read and write than a
  buffer an entity.
- It tied with columns on mixed access, and was 5 to 30 times faster at clearing
  an entity (25 ns against 125 to 806).

The interpreter itself still reads each entity through its own view. Having it
index the block was slower (field access by 12%, maths by 6%), so that was
dropped.

## In flight and planned

Known ways to save, which nobody has scheduled:

- load the agent API, the network code and touch controls only when needed. Together they were about 48 KB gzip on 2 December 2026. The agent API alone
  is 21 KB, about 0.1 s of the 8.5 s on Slow 4G.
- use less memory. An audit on 16 December 2026 found these, largest first:
  - a game with a CSQC program, as Arcane Dimensions, keeps its models' files in
    the page (about 70 MB of AD's), and the page keeps any pak of 64 MB or less
    from a web server whole, as the Worker does;
  - textures keep a CPU copy, 16 MB on `lq_e1m1` and 64 on `ad_sepulcher`, read
    again after a lost GPU context and by `gl_texturemode` and
    `gl_texture_anisotropy`, so dropping them needs a way to make them again. Of
    the light maps only the dynamic lights' plane keeps one (2 and 12 MB).
- record the launcher's first paint and the game's first frame in
  `deno task perf`, which records only the engine's load.
- share code between the page and the Worker: each downloads its own bundle of
  the engine, and the Worker's is 170 KB gzip.

The renderer's open draw calls and CPU work are on [renderer](renderer.md#in-flight-and-planned).

## Open issues

- No low-end device has been measured, nor what the server Worker's second copy
  of the engine costs one in memory. (unchecked)
- A phone's GPU and native memory and its battery drain are unmeasured.
  `deno task perf` records Three.js's estimate of the GPU memory, not what the
  driver holds. (unchecked)
- Found by reading the code on 12 December 2026:
  - QuakeC's entity block reserves 12 MB in the Worker on `lq_e1m1`, with room
    for 16,384 entities. The unused part took almost no real memory in Deno;
  - each client's datagram looks up its weapon's model by name (0.2 µs, no
    garbage);
  - underwater surfaces are drawn even when they are out of view.
- Water is drawn with one batch a texture, and lit water one a lightmap block
  too. The world's walls need fewer.
- Shader warm-up at a map load draws every world batch from the last map's view,
  so how many batches reach the graphics card varies with the maps visited.
- `demo3`'s map once failed to load in a `timedemo`, and the cause is unknown.
  (unchecked)

## Decisions

- The targets are proposed, not agreed: 16.7 ms a frame on a flagship phone (8.3
  with touch), `lq_e1m1` in under 70 MB of heap and 3 s of loading. The 70 MB
  counts only the page's objects, about a quarter of what Icaro uses, so it needs
  restating as a total. Low-end targets wait for a low-end phone to measure.
- A change made for speed is judged by interleaved runs of both builds, against
  a 5% gate.
- There is no low-end preset until a low-end device shows the need. The setting
  that has helped most so far is the number of pixels (`vid_viewlimit`, `r_scale`,
  `vid_dynres`).
