# Performance

What has been measured, and the performance work still open. Each report in
`docs/perf/` is a dated snapshot; netplay's numbers are not here.

## In the code

- `tools/bench/`: benchmarks with checksums (`deno task bench-ab`).
- `tools/spikes/column_fields.js`: a one-off comparison of the per-edict
  field buffer, a flat row-major buffer, a flat field-major buffer, and
  per-field columns. It has no checksum and `bench-ab` does not run it.
- `tools/browser/perf.js`: frame time, memory and load in a browser or on a
  phone (`deno task perf`).
- `src/render/vid_dynres.ts`, `gl_gputime.ts`, `gl_warmup.ts`,
  `gl_world_batch.ts`;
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
