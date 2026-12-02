# Browser smoke test and performance harness

Playwright drives Chromium against the Vite dev server with LibreQuake. Both
scripts run under **Node**, not Deno (Playwright needs Node); the `deno task`
entries just start Node.

Setup, once:

```bash
npm ci
```

```bash
npx playwright install chromium
```

```bash
deno task fetch-data
```

Each run starts its own Vite from this checkout on a free `127.0.0.1` port and
stops it afterwards. To use a server you already run, set
`ICARO_URL=http://127.0.0.1:8137`. On that local host the intro page counts the
server's LibreQuake (`static/librequake/`) as installed, so the game reads it
from there by URL: nothing is downloaded into the browser profile or fetched
from the network. A page without `?map=` shows the intro page once, and the
script presses its Play button. Failure screenshots and perf JSON go to
`tools/browser/out/` (gitignored).

## Smoke test: `deno task smoke`

For each backend (`?renderer=webgpu`, then `?renderer=webgl`):

1. **Attract demo:** the page with no map, as a player first sees it. The first
   demo's map (`lq_e1m4`) has worldspawn fog, the case where #346's WebGPU
   validation error showed.
2. **`?map=lqdm2`.** Then `fog 0.05 0.3 0.3 0.3` and `fog 0`, typed into the
   console (the backquote key opens it). Each must change the fog density the
   `fog` command reports, and on WebGPU neither may create a render pipeline:
   the scene keeps one fog node, so turning fog on or off changes uniforms only.
3. **`map lq_e1m1`** typed into the console (a map change).
4. **`?map=lq_e1m1`** in a new page.

A map counts as loaded when the client is fully signed on to it (`cls`, `cl` and
`renderer` are on `window` for debugging; this is what the agent API calls
ready) and three.js has rendered 30 more frames with draw calls since. The
console's state comes from the agent API (`icaro.observe()` says `ui=console`).
It also fails when `?renderer=webgpu` falls back to WebGL2.

It fails on:

- any `console.error`;
- any uncaught page error;
- any failed request or HTTP error, except the 404s below;
- any WebGPU validation, out-of-memory or internal error, or device loss. An
  init script listens for `uncapturederror` on every `GPUDevice`, because Chrome
  stops logging them to the console after a few. WebGPU warnings in the console
  count too.

Allowed 404s (`ALLOWED_404` in `lib.js`), exact paths, each a probe for data
LibreQuake doesn't have:

| Path                              | Who asks                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `/static/pak0.pak`                | `intro.ts` `Intro_LocalPaks`: on a local development host, looks for a developer's own id1 data |
| `/static/librequake/id1/pak2.pak` | `pak.ts` `COM_AddPakSequence`: LibreQuake ships pak0 and pak1, so pak2 ends the sequence        |
| `/static/librequake/id1/PAK2.PAK` | `COM_AddPakSequence`: its upper-case retry of the missing name                                  |

Options: `SMOKE_RENDERERS=webgl` (comma-separated), `HEADED=1` (show the
window), `CHANNEL=chrome` (the installed Google Chrome instead of Playwright's
Chromium), `SWIFTSHADER=1` (software Vulkan, for machines without a GPU).

**In CI** (`browser-smoke` job in `.github/workflows/runtime.yml`, skipped for
changes that only touch docs or Markdown) the runner has no GPU, so both
backends run on SwiftShader at 640×360.

## Performance harness: `deno task perf`

Local only; it needs a real GPU. It measures frame times on `lq_e1m1`, `lqdm2`
and `lqdm4` (the heavy map, see below), on WebGPU and WebGL2, for two profiles:

| Profile    | Viewport               | Device pixel ratio            | CPU               |
| ---------- | ---------------------- | ----------------------------- | ----------------- |
| `high-end` | 1440×900               | 2 (`PERF_DPR`), `?dpr=native` | as is             |
| `low-end`  | 915×412, mobile, touch | 1, `?dpr=1`                   | 4× throttle (CDP) |

**The low-end profile is an approximation, not a real device.** CDP's CPU
throttle slows only the page's main thread: not the GPU, the GPU process or the
compositor. The GPU is still this machine's. Treat its numbers as a relative
signal between commits, not as what a phone would do.

Method:

- **Path:** at the spawn point (`god`, `notarget`), the camera turns one yaw
  revolution every 480 frames (`PERF_FRAMES`). The angle comes from the frame
  count, not the clock, so the path is the same under the throttle. The first
  revolution warms up (shader and pipeline compiles) and isn't timed; the second
  is.
- **Frame time:** the interval between consecutive `requestAnimationFrame`
  timestamps, with Chromium's vsync and frame-rate limit off
  (`--disable-gpu-vsync --disable-frame-rate-limit`) and `host_maxfps 0`. It is
  wall-clock time per frame, so it includes GPU time when the GPU holds the next
  frame back. It reports the median, p95, worst and mean.
- **JSON:** `tools/browser/out/perf-<time>.json` (or `PERF_OUT`), with the
  commit, whether `src/` had local changes, the Chromium version, the GPU
  adapter string, the viewport, the actual drawing-buffer size and pixel ratio,
  and the average draw calls and triangles per frame.

Numbers vary between runs on the same machine: on an M4 Pro the high-end medians
moved by up to 1 ms between two runs. To compare two commits, run each more than
once and compare like with like (same machine, same power state).

Options: `PERF_MAPS`, `PERF_RENDERERS`, `PERF_PROFILES` (comma-separated),
`PERF_DPR`, `PERF_FRAMES`, `PERF_OUT`.

**Heavy map:** `lqdm4`, picked from a survey of all 56 LibreQuake maps
(`PERF_PROFILES=high-end PERF_RENDERERS=webgpu PERF_FRAMES=120`, every map in
`PERF_MAPS`). Over the spin at its spawn point it averaged 4251 draw calls and
20125 triangles a frame, second on both counts (`lqdm3` drew the most, 4947, and
`lqdm13` had the most triangles, 21790). `lq_e1m1` averaged 1264 draw calls and
3371 triangles, `lqdm2` 1428 and 3946. The survey sees only what is in view from
the spawn point.
