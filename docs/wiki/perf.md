# Performance

What has been measured, and the performance work still open. Each report in
`docs/perf/` is a dated snapshot; netplay's numbers are not here.

## In the code

- `tools/bench/`: benchmarks with checksums (`deno task bench-ab`).
- `tools/spikes/column_fields.js`: a one-off comparison of five layouts for
  QuakeC fields ([results](#quakec-field-layout)). It has no checksum and
  `bench-ab` does not run it.
- `tools/browser/perf.js`: frame time, memory and load in a browser or on a
  phone (`deno task perf`).
- `src/render/dynamic_resolution.ts` (its controller is `src/util/dynres.ts`),
  `gpu_time.ts`, `warmup.ts`,
  `world_batch.ts`;
  `src/platform/perf_marks.ts`.

## Measurements

| Date | What | Headline | Report |
| --- | --- | --- | --- |
| 2026-12-02 | Baseline before Phase 6, 4x CPU throttle | median frame 2.0-6.7 ms WebGPU, 2.2-9.2 ms WebGL2 | [baseline](../archive/perf/perf-baseline-2026-12.md) |
| 2026-12-02 | Production bundle | 597 KB gzip before the first frame; 25 KB for the launcher | [bundle](../perf/perf-bundle-2026-12.md) |
| 2026-12-03 | World batches, step 6.7 | about 1 ms (WebGPU) and 1.9 ms (WebGL2) saved by merging runs | [world batches](../perf/perf-world-batches-2026-12.md) |
| 2026-12-03 | Galaxy S25 Ultra | holds 60 and 120 Hz; JS heap 66 MB and load 2.4-2.6 s on `lq_e1m1` | [device](../archive/perf/perf-device-2026-12.md) |
| 2026-12-03 | Same phone, 5 minutes of combat | thermal status "light" after 3 minutes; engine frame 1.9 to 2.9 ms | [device](../archive/perf/perf-device-2026-12.md) |
| 2026-12-03 | Memory, 4x throttle | JS heap 66.5 MB (WebGPU), under the 70 MB estimate | [memory and load](../archive/perf/perf-memory-load-2026-12.md) |
| 2026-12-12 | Read-only audit of `src/` | brush models and small paks stay resident on both threads; water, underwater faces and lightmap uploads dominate the frame | [audit](../perf/perf-audit-2026-12.md) |
| 2026-12-13 | QuakeC field layout spike | a flat row-major buffer beats per-edict buffers on field loads and stores | [below](#quakec-field-layout) |
| 2026-12-14 | QuakeC interpreter indexing the block (stage 7 PR 3), Deno | slower than the per-edict views (fields +11.8%, math +6.3% in `qcvm_bench`), and no faster even without bounds checks; shelved | [stage 7](../design/stage-7-entity-store.md#the-interpreter-pr-3-shelved) |
| 2026-12-14 | Single-player server in thread against the Worker (stage 4 PR 1), desktop and Galaxy S25 Ultra | the Worker meets decision 14's bar at 60 Hz: one frame more latency (p95 36-38 against 19-22 ms), same frame time; about 70 MB more memory on `lq_e1m1` (Worker heap 29 MB plus 50 MB buffers); its close autosave never lands | [realms](../perf/perf-realms-2026-12.md) |
| 2026-12-15 | QuakeC's `find` scanning the word block (`src/vm/edict_find.ts`), Deno, no player, every monster thinking each tick, shared machine | server physics, 300 ticks: Arcane Dimensions' `ad_sepulcher` (4075 edicts) 992 to 500 ms, `ad_tears` (3478) 241 to 143 ms; LibreQuake's maps no slower | [stage 7](../design/stage-7-entity-store.md#the-interpreter-pr-3-shelved) |

## QuakeC field layout

`tools/spikes/column_fields.js`, 13 December 2026: Apple M4 Pro, Deno 2.9.9,
LibreQuake's `progs.dat` (198 field words). Entity storage is to be one flat
row-major buffer (`edict * entityfields + ofs`); this checks that choice. The
layouts are today's buffer per edict, row-major, field-major, per-field columns
found through offset tables, and "direct" columns, one array per word
(`cols[ofs][edict]`).

Nanoseconds per op, median of 7 sweeps in one of three launches. "Run N" is N
ops in a row on one edict. The mix is eight field ops in the proportions of the
statements in `progs.dat`. Clear is nanoseconds per entity.

| edicts | op | per-edict | row | field | columns | direct |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 675 | scalar load, run 8 | 1.93 | 0.87 | 0.88 | 1.62 | 1.09 |
| 675 | scalar store, run 8 | 1.95 | 0.99 | 1.03 | 1.56 | 1.23 |
| 675 | vector load, run 8 | 2.54 | 1.44 | 1.44 | 1.81 | 2.46 |
| 675 | vector store, run 8 | 2.20 | 1.55 | 1.48 | 1.66 | 2.60 |
| 675 | mix, random | 2.80 | 1.80 | 1.59 | 2.07 | 1.77 |
| 675 | mix, run 8 | 4.22 | 1.88 | 1.63 | 2.12 | 1.79 |
| 675 | mix, run 16 | 4.27 | 0.98 | 1.72 | 2.08 | 1.78 |
| 675 | clear one entity | 28 | 24 | 125 | 396 | 417 |
| 8000 | scalar load, run 8 | 2.67 | 0.94 | 1.01 | 1.88 | 1.28 |
| 8000 | scalar store, run 8 | 2.47 | 0.97 | 1.07 | 1.71 | 1.36 |
| 8000 | vector load, run 8 | 3.67 | 1.54 | 1.72 | 1.92 | 3.00 |
| 8000 | vector store, run 8 | 2.87 | 1.53 | 1.86 | 1.85 | 8.65 |
| 8000 | mix, random | 4.43 | 1.95 | 1.98 | 2.11 | 1.95 |
| 8000 | mix, run 8 | 5.06 | 1.95 | 2.00 | 2.06 | 2.01 |
| 8000 | mix, run 16 | 5.13 | 1.57 | 1.95 | 2.02 | 2.66 |
| 8000 | clear one entity | 36 | 25 | 152 | 660 | 806 |

A gap under 0.3 ns is read as a tie.

**Verdict on flat row-major:** the data supports it over per-edict buffers;
supports it over columns and field-major on the clear and on 3-word stores at
8000 edicts; and on the mix in runs of 8 or fewer it is a tie with both, except
that field-major is lower at 675.

- Against per-edict buffers it is 0.6 ns or more faster on every field load and
  store in all three launches.
- Against columns it is also 0.5 to 1 ns faster on scalar ops. The table lookup
  is most of that gap on loads and about half on stores: direct columns are 0.15
  to 0.55 ns behind row-major.
- Against field-major, scalar ops tie.
- On the mix at 8000 edicts, random and in runs of 4 or 8, the four flat and
  column layouts tie. At 675, field-major's median is 0.1 to 0.5 ns under
  row-major's.
- In long runs row-major's mix falls to about 1 ns and no other flat or column
  layout's does: by 16 ops per edict at 675, by 24 at 8000, on three random
  plans. The cause was not identified.

Not measured: how long QuakeC's runs on one edict are, the ops it actually
executes, the interpreter's dispatch between them (the spike's ops are
independent, so the CPU can overlap their cache misses), and any other machine.

## Open issues

- No low-end device has been measured ([mobile](mobile.md)). (unchecked)
- GPU memory, native memory on a phone and battery drain are unmeasured.
  (unchecked)
- The memory cost of the server Worker's second copy of the engine on a low-end
  phone is unmeasured. (unchecked)
- From the [12 December audit](../perf/perf-audit-2026-12.md): a map change
  leaves the previous brush model in `known[]`; the worker keeps texture
  pixels, a draw BSP and any pak of 64 MiB or less; WebGPU re-uploads a whole
  lightmap block when a dynamic light moves; each server trace allocates;
  each client datagram rebuilds the weapon-model string; underwater faces of
  one texture draw with frustum culling off; startup fetches each pak again
  on the worker and loads them one after another.
- `demo3`'s map failed to load in one `timedemo` attempt (#326), cause unknown.
  (unchecked)
- Water draws weren't cut as the world's were: there is a batch per texture,
  and lit water has one per lightmap block too.
- The world's texture arrays haven't been checked pixel for pixel with a mirror
  or a separate `.lit` file. (unchecked)

## Projects

| Project | Status | Notes |
| --- | --- | --- |
| Rendering performance and more | in progress | second in the old plan order (`docs/vision.md`, deleted 2026-12-12) |
| Load the agent API, transports, touch controls and WebMCP lazily | missing | about 48 KB gzip (2026-12-02); `chase.ts` is also imported both ways |
| Smaller heap: the world model's typed-array views | missing | about 11 MB (2026-12-03); `clearAll` leaves them in `known[]` |
| Drop textures' CPU copies after upload | missing | 19 MB native RGBA atlas, plus the 8-bit mip chain; context loss and `gl_picmip` need the atlas re-read |
| A GPU time readout (`r_gputime`) | done | #434; drawn above `scr_showfps`, and `deno task perf` records it |
| Record intro-ready and first-frame times in `deno task perf` | missing | it records only the engine's load marks |

## Decisions

- Targets are proposed and not yet set: 16.7 ms a frame (8.3 ms with touch) on
  a flagship phone, `lq_e1m1` under 70 MB of JS heap and 3 s to load. Low-end
  targets wait for a low-end phone.
- A timing change is judged by interleaved A/B runs against a 5% gate.
- No low-end preset until a low-end device shows the need; the lever measured
  so far is pixels (`vid_dprcap`, `r_scale`, `vid_dynres`).

## Design notes

[architecture-phases](../archive/architecture-phases-2026-12.md), Phase 6.
