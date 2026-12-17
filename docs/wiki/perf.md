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
- `tools/browser/perf.js`: frame time, memory and load in a browser or on a
  phone (`deno task perf`).
- `src/render/dynamic_resolution.ts` (its controller is `src/util/dynres.ts`),
  `gpu_time.ts`, `warmup.ts` and `world_batch.ts`; `src/platform/perf_marks.ts`.

In the game, `scr_showfps` shows the frame rate and `r_gputime` the GPU's time.

## Measurements

Each was true on its date and hasn't been repeated. LibreQuake's `lq_e1m1`
unless the row says otherwise.

| Date | What | Result |
| --- | --- | --- |
| 2026-12-02 | Desktop, CPU slowed 4 times | median frame 2.0-6.7 ms on WebGPU, 2.2-9.2 ms on WebGL2 |
| 2026-12-02 | Download before the first frame | 597 KB gzip; 25 KB for the launcher |
| 2026-12-03 | Galaxy S25 Ultra | holds 60 and 120 Hz; 66 MB of JavaScript heap; loads in 2.4-2.6 s |
| 2026-12-03 | The same phone, 5 minutes of combat | "light" heat after 3 minutes; the engine's part of a frame rose from 1.9 to 2.9 ms |
| 2026-12-14 | The server in a Worker against on the page, desktop and S25 Ultra | one frame more latency (p95 36-38 ms against 19-22), the same frame time, about 70 MB more memory |
| 2026-12-15 | iPhone 11, Safari | holds 60 Hz on both renderers |
| 2026-12-15 | QuakeC's `find` over one block of memory, Arcane Dimensions' `ad_sepulcher` (4075 entities), 300 server tics | 741 ms before, 456 ms after |
| 2026-12-16 | The base's HUD in client QuakeC, with a list of 8 players, Chromium on a Mac | 12.5 µs a frame and 5.8 KB allocated, or 88 µs with the CPU slowed 6 times. The list shows only while scores are held; health alone takes 1.7 µs and 292 bytes. In an earlier run the TypeScript HUD took 1.7 µs with the list and 0.3 µs without |
| 2026-12-16 | Memory of the page and its server Worker on `lq_e1m1` again after eight different LibreQuake maps (heap and buffers after a collection, Chromium on a Mac) | 576 MB before and 287 MB after both let go of the last map and the Worker of texture pixels and sounds; 285 and 262 MB on the first map |
| 2026-12-16 | From opening a link to the base's `start` map to moving in it, first visit: the built client in Chromium on a Mac, page and Worker slowed 5.5 times, gzip, Play pressed at once, medians of 5 | 4G (9 Mbit/s, 60 ms): alone 3.7 s before and 2.9 s after the Worker started beside the page and took its paks, joining a room 3.9 and 3.0 s. Slow 4G (1.6 Mbit/s, 150 ms): 10.3 and 8.5 s alone, 10.5 and 8.0 s in a room. The first frame comes 30-90 ms before. The launcher is up after 0.3 s and 0.8 s |
| 2026-12-16 | The same, a later visit | 4G: 2.1 s before, 1.3 s after. Slow 4G: 3.0 and 1.5 s |
| 2026-12-16 | Download before the first frame on that first visit | 1537 KB gzip before, 1329-1366 KB after; 33 KB for the launcher. three.js is 303 KB, the engine 432 KB, the base's pak 345 KB and the server's Worker 170 KB |
| 2026-12-16 | The 3D view drawn to the canvas without Three.js's hidden copy, 2880x1800, WebGPU, Chromium on a Mac | 7 passes a frame and 79 MB of view buffers before, 4 and 60 MB after (underwater with the gamma changed, 199 MB before and 60 after). Median GPU time on `lqdm4` 1.74 ms before and 1.25 after; on WebGL2, 4.6 and 2.6 |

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
- make the heap smaller. The world model's typed-array views take about 11 MB,
  and the textures' CPU copies 19 MB more. Those copies are read again after a
  lost GPU context and by `gl_picmip`.
- record the launcher's first paint and the game's first frame in
  `deno task perf`, which records only the engine's load.
- share code between the page and the Worker: each downloads its own bundle of
  the engine, and the Worker's is 170 KB gzip.

Planned: a deeper pass on Three.js; see [renderer](renderer.md).

## Open issues

- No low-end device has been measured, nor what the server Worker's second copy
  of the engine costs one in memory. (unchecked)
- GPU memory, a phone's native memory and battery drain are unmeasured.
  (unchecked)
- Found by reading the code on 12 December 2026:
  - the Worker keeps any pak of 64 MB or less whole, sounds and all. Opening
    it lazily would leave out a map over 32 KB that a mod precaches as a model;
  - QuakeC's entity block takes 12 MB in the Worker whatever the map;
  - WebGPU uploads a whole lightmap block when a light moves over part of it;
  - many traces on the server allocate, and each client's datagram looks up its
    weapon's model by name;
  - underwater surfaces are drawn even when they are out of view.
- Water is drawn with one batch a texture, and lit water one a lightmap block
  too. The world's walls need fewer.
- `demo3`'s map once failed to load in a `timedemo`, and the cause is unknown.
  (unchecked)

## Decisions

- The targets are proposed, not agreed: 16.7 ms a frame on a flagship phone (8.3
  with touch), `lq_e1m1` in under 70 MB of heap and 3 s of loading. Low-end
  targets wait for a low-end phone to measure.
- A change made for speed is judged by interleaved runs of both builds, against
  a 5% gate.
- There is no low-end preset until a low-end device shows the need. The setting
  that has helped most so far is the number of pixels (`vid_viewlimit`, `r_scale`,
  `vid_dynres`).
