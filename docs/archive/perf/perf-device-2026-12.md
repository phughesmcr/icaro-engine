# Device pass, 2026-12-03 (step 6.D)

Step 6.D of `docs/archive/architecture-phases-2026-12.md`: the harness on a real
phone. A snapshot: check claims against the code before relying on them.

## Summary

- **The phone holds its refresh rate in every scene measured**, on both
  backends: 60 Hz (median 16.6 ms, p95 16.7 ms, no slow frames on spin and
  combat), and 120 Hz while a finger is on the screen (WebGPU `lqdm4`).
- **JS heap after GC on `lq_e1m1`: 66.4 MB** (WebGPU, dev server), 64.9 MB with
  the production bundle. **Load: 2.4–2.6 s** with the production bundle, over
  USB.
- **Five minutes of unpaced combat:** thermal status reached "light" after about
  three minutes, skin 33.9 → 40.9 °C, and the engine's time per frame rose by
  about half (1.9 → 2.9 ms). The 60 Hz-paced frame times did not move.
- **`vid_dynres` is wrong on this phone:** it falls to half resolution while
  every frame is on time. Its refresh estimate is at fault, not its thresholds.
  Not changed here (see "vid_dynres"). **Fixed since (#456).**
- **No low-end preset is needed for this phone.** It is a flagship, so it says
  nothing about what a low-end device needs.

## Method

- **Phone:** Samsung Galaxy S25 Ultra (SM-S938B), Snapdragon 8 Elite (SM8750,
  Adreno 830), Android 17, Chrome 158.0.8127.107. Screen 1440×3120, device pixel
  ratio 3.5. Charging over USB at 96–100% throughout.
- **Page:** landscape, 816×324 CSS pixels, pixel ratio 2 (the touch cap,
  `VID_TOUCH_DPR_CAP`), drawing buffer 1632×648.
- **Commit:** `5a54965` (`dev` through #453, plus the harness's phone mode).
- **Harness:** `PERF_DEVICE=android deno task perf` (`tools/browser/README.md`):
  `adb reverse` and `adb forward`, Playwright `connectOverCDP`, no CPU throttle
  and no viewport emulation. LibreQuake, Vite dev server unless "prod".
- One run per configuration. The `vid_dynres` and touch figures come from
  one-off probe scripts, not the harness.
- Raw JSON is outside the repository, in the coordinating session's notes folder
  (`p6-d/`).

Chrome on the phone can't be started with flags, so frames are paced by the
display and **frame time only says whether the phone keeps up**. Cost is in the
other columns:

- **Task** is main-thread time per paced frame, and **GPU** is `r_gputime`
  (WebGPU only: Chrome on this phone gives WebGL2 no GPU timer). Both read
  several times higher paced than unpaced (a guess: the CPU and GPU clock down
  between frames), so don't compare them with the desktop harness's figures.
- **Unpaced** is wall time per engine frame with `vid_vsync 0`, a loop with a 1
  ms floor; the WebGPU values are close enough to it to be inflated.

## Results

Spin at the spawn point, dev server. Frame times were the same everywhere:
median 16.6, p95 16.7, p99 16.7–16.8, worst 16.8 ms, no slow frames.

| Backend, map     | Task / script, ms | GPU median (p95), ms | Unpaced, ms | Heap after load → run, MB | Load, ms | Draws | Triangles |
| ---------------- | ----------------- | -------------------- | ----------- | ------------------------- | -------- | ----- | --------- |
| WebGPU `lq_e1m1` | 6.6 / 5.6         | 3.9 (4.2)            | 1.4         | 66.4 → 69.8               | 3017     | 126   | 3713      |
| WebGPU `lqdm2`   | 5.7 / 4.7         | 3.4 (4.1)            | 1.2         | 36.7 → 38.5               | 2481     | 81    | 4039      |
| WebGPU `lqdm4`   | 7.5 / 6.6         | 4.4 (4.8)            | 1.5         | 47.9 → 51.5               | 2398     | 221   | 26138     |
| WebGL2 `lq_e1m1` | 6.7 / 6.0         | none                 | 5.3         | 66.7 → 70.0               | 2920     | 76    | 3713      |
| WebGL2 `lqdm2`   | 5.8 / 5.0         | none                 | 4.6         | 37.1 → 38.8               | 2521     | 71    | 4039      |
| WebGL2 `lqdm4`   | 8.3 / 7.6         | none                 | 5.7         | 48.7 → 52.4               | 2591     | 143   | 26138     |

PVS-visible world batches: 75 (`lq_e1m1`), 66 (`lqdm2`), 138 (`lqdm4`). GC in
the census pass: 1–8 scavenges, no major GC, 28–83 KB freed a frame. The spin
took the skin temperature from 29.8 to 31.9 °C (thermal status 0).

Combat on `lq_e1m1` and the `demo3` timedemo (map `lqdm3`), dev server:

| Backend, path | Slow frames (worst, ms) | Task, ms | GPU, ms | Heap after load → run, MB | Load, ms | Draws |
| ------------- | ----------------------- | -------- | ------- | ------------------------- | -------- | ----- |
| WebGPU combat | 0                       | 6.9      | 4.1     | 66.4 → 70.6               | 2704     | 128   |
| WebGL2 combat | 0                       | 7.9      | none    | 66.5 → 70.7               | 2756     | 77    |
| WebGPU demo   | 2 (100)                 | 9.6      | 4.9     | 114.4 → 194.2             | 5072     | 419   |
| WebGL2 demo   | 2 (133)                 | 10.6     | none    | 115.3 → 193.6             | 4853     | 314   |

**The demo path's heap grows by about 80 MB over the run on the phone**, with 4
major GCs (about 200–240 ms of GC in all). The same WebGPU path on the desktop
the same day (low-end profile) grew 113.8 → 127.2 MB, with 3 major GCs. The
cause was not investigated. The desktop run had `PERF_GPU=0`, so it is not quite
the same run; on the phone WebGL2, with no GPU timer, grew as much.

### Production bundle

Spin, no slow frames; draws as in the dev build.

| Backend, map     | Task, ms | GPU, ms | Heap after load → run, MB | Load, ms |
| ---------------- | -------- | ------- | ------------------------- | -------- |
| WebGPU `lq_e1m1` | 6.4      | 3.9     | 64.9 → 67.9               | 2407     |
| WebGPU `lqdm4`   | 7.2      | 4.4     | 46.7 → 49.8               | 2394     |
| WebGL2 `lq_e1m1` | 6.7      | none    | 65.3 → 68.2               | 2619     |
| WebGL2 `lqdm4`   | 7.8      | none    | 47.2 → 50.6               | 2440     |

### Load phases

`load.phases` on `lq_e1m1`, ms. About 1 s of each load is the pak transfer over
the USB tunnel (54 MB with the production bundle), so these loads say nothing
about a network.

| Phase           | WebGPU dev | WebGL2 dev | WebGPU prod | WebGL2 prod |
| --------------- | ---------- | ---------- | ----------- | ----------- |
| `paks`          | 865        | 1001       | 920         | 970         |
| `host-init`     | 87         | 148        | 75          | 133         |
| `sv-spawn`      | 199        | 216        | 201         | 213         |
| `sv-bsp`        | 74         | 94         | 75          | 94          |
| `map-newmap`    | 86         | 89         | 94          | 84          |
| `map-warmup`    | 219        | 595        | 258         | 311         |
| Whole load (ms) | 3017       | 2920       | 2407        | 2619        |

The dev WebGPU `lq_e1m1` load was the first, cold one; the same map loaded in
2704 ms on the combat path.

### Touch and 120 Hz

Chrome draws at 60 Hz while the phone is left alone and at 120 Hz while it is
touched. A finger dragged for 25 s on WebGPU `lqdm4` (2961 touch events) gave
118–121 frames in each full second at 8.3 ms, none over 20 ms. So **a touch
player's frame budget on this phone is 8.3 ms**, and it was met. WebGL2 was not
tried at 120 Hz (unpaced it takes 4.6–5.7 ms).

### Native resolution

At `?dpr=native` (3.5, a 2856×1134 buffer, about three times the pixels) on
`lqdm4`'s spawn point, the unpaced WebGL2 frame rose from 5.9 to 9.6 ms: over
the 120 Hz budget. WebGPU was not measurable this way (4 ms both times, the
pacing of the default `host_maxfps 250`).

### A cap without vsync

In the passive probe on `lqdm4`, `vid_vsync 0` with `host_maxfps 60` gave a
frame every 26.6 ms (WebGPU) and 24.9 ms (WebGL2), not 16.7, with 9.6 and 9.9 ms
of main-thread time a frame. The uncapped-timer loop doesn't hold a 60 fps cap
on this phone; not investigated.

## Five minutes of combat

WebGPU, `lqdm4`, `impulse 9`/`+attack`, `vid_vsync 0`, `host_maxfps 0`,
charging. The thermals are Android's (`dumpsys thermalservice`,
`dumpsys battery`). No errors.

| At, s      | Engine frame, ms | GPU median, ms | Thermal status | Skin, °C | SoC (AP), °C | Battery, °C |
| ---------- | ---------------- | -------------- | -------------- | -------- | ------------ | ----------- |
| before     |                  |                | 0              | 33.9     | 38.1         | 30.6        |
| 0          | 1.9              | 0.95           | 0              | 34.6     | 43.9         | 30.6        |
| 20         | 2.6              | 1.28           | 0              | 37.0     | 49.8         | 31.5        |
| 61         | 2.2              | 1.11           | 0              | 38.3     | 50.4         | 33.0        |
| 122        | 2.5              | 1.22           | 0              | 39.3     | 50.4         | 34.7        |
| 183        | 2.8              | 1.39           | 1 (light)      | 40.0     | 50.2         | 35.7        |
| 244        | 2.8              | 1.40           | 1              | 40.2     | 50.4         | 36.2        |
| 294        | 2.9              | 1.40           | 1              | 40.9     | 50.7         | 37.3        |
| 60 s after |                  |                | 1              | 38.3     | 41.8         | 37.5        |

- The SoC sat at about 50 °C from 10 s on. The engine's frame took about 2.0 ms
  at first, 2.2–2.5 ms until two minutes and 2.7–2.9 ms by three; the GPU median
  went 0.95 → 1.2 → 1.4 ms.
- Most of the rise (to 2.5 ms) came while the status was still 0, and the frame
  cost was not measured again after cooling: the figures are consistent with
  thermal or clock throttling but don't prove it.
- The display-paced frame times were unchanged: every 10 s window had median
  16.6 and p95 16.7 ms. Three of the 30 windows had one or two slow frames
  (worst 42 ms).
- The skin temperature was still rising at the end, so a longer session may
  throttle further. Status 2 starts at 42 °C on this phone; it was not reached.
- Unpaced rendering is harsher than play: it drew several hundred frames a
  second.

## vid_dynres

With `vid_dynres 1`, all six probe runs (both backends: combat at the default
and native resolution, and a passive run that only turned the cvar on) fell to
the lowest step, 0.5 of the resolution, within 6–19 s, while the median frame
stayed at 16.6 ms.

The controller compares the average frame interval with the display's refresh
interval, which it takes to be the shortest interval it has ever seen
(`DynRes_Sample`, `src/render/vid_dynres.ts`). Two things make that too short:

1. **Clock jitter.** The interval is timed with `Sys_FloatTime()` when
   `VID_DynResFrame` runs, not with the frame's timestamp. With every
   `requestAnimationFrame` interval at 16.5 ms or more (WebGL2), the estimate
   still fell to 4.7 ms, and the first step down came at 14 s.
2. **A real, brief 120 Hz.** On WebGPU the rAF intervals themselves were 8.3 ms
   for a moment at 2 s; the estimate went to 4.3 ms and the first step came at
   3.8 s. A touch makes Chrome run at 120 Hz, so on a phone this is routine, and
   60 Hz then reads as half speed for the rest of the session.

What was run: `?map=lqdm4`, then `vid_dynres 1`, for 30 s, reading the
controller's state (`dynres_state`) each frame over DevTools. It was not
confirmed by eye with no debugger attached.

**Thresholds:** nothing here argues for changing `DYNRES_SLOW` (1.25),
`DYNRES_FAST` (1.08) or the steps: with a correct refresh interval every
measured scene reads as on time. The fix is a design change to the estimate (for
example: sample the frame clock, and require a refresh rate to be sustained
before expecting it, or forget old minima), so it is not in this pass. A better
clock alone would not fix it, because of the second cause. `vid_dynres` is off
by default.

**Fixed (#456):** the estimate fault is fixed (`src/render/vid_dynres.ts`'s header
describes the new estimate). Measured again on the phone (75 s of DevTools touch
and a 65 s spin on `lqdm4`, WebGPU and WebGL2): the scale stayed at 1, with no
full second at 120 Hz, and it also stayed at 1 in real touch play at 120 Hz and
through drops to 60 Hz as the finger lifted. The figures above are the old
controller's.

## Low-end preset

Not needed on this phone: it holds 60 and 120 Hz at its default settings.
Whether a low-end device needs one can't be decided from a flagship. If one is
added, the lever measured here is pixels: `vid_dprcap`, `r_scale` or `?dpr=`
first, and `vid_dynres` once its estimate is fixed.

## The Phase 6 table's estimates

The table's targets are desktop, low-end-profile milliseconds. A phone run after
the fact gives **absolute values, not the before/after change** a step claimed.

| Step | Estimate                       | On this phone                                                                                               |
| ---- | ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 6.4  | Allocation −15 KB a frame      | **Still an estimate** (no before/after). Now 55 KB freed a frame on `lq_e1m1` and `lqdm4`, WebGPU spin      |
| 6.6  | First target: half the ceiling | **Still an estimate** (no before). Visible world batches 75 (`lq_e1m1`), 138 (`lqdm4`); target was under 40 |
| 6.7  | −0.2 to −0.4 ms                | **Still an estimate** for the time. Draws: 126 (`lq_e1m1`), 221 (`lqdm4`), as on the desktop                |
| 6.8  | `lq_e1m1` heap under 70 MB     | **Device number: 66.4 MB** (dev), 64.9 MB (prod), WebGPU                                                    |
| 6.8  | Load under 3 s (at 4×)         | **Device number: 2.4 s** WebGPU, 2.6 s WebGL2 (prod, over USB)                                              |
| 6.9  | Critical-path JS gzip −20%     | Not a device figure (bytes). Not met, per `../../perf/perf-bundle-2026-12.md`                                          |

## Targets to use

Proposed, for the maintainer to set:

- **Frame:** 16.7 ms without touch and 8.3 ms with it, on a phone of this class;
  both are met today.
- **Memory and load:** keep `lq_e1m1` under 70 MB of JS heap and under 3 s.
- **Low-end targets stay estimates** until a low-end phone is measured. The
  desktop harness's 4× profile remains a relative signal between commits only.

## Not measured

A low- or mid-range phone, iOS, a headset; WebGL2 at 120 Hz; GPU time on WebGL2;
load over a real network; GPU and native memory; battery drain; a session longer
than five minutes or off the charger.
