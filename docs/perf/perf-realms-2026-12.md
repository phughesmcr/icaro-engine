# Single-player server in thread against the Worker, 2026-12-14

Stage 4's PR 1 ([separate realms](../design/stage-4-separate-realms.md), "Latency
and frame budget"): the single-player server in the page (`?serverworker=0`)
against the server in its Worker (`?serverworker=1`), on the desktop and on a
phone, before stage 4 removes the in-thread path. Harness:
`tools/browser/perf.js` with `PERF_SERVERS`, summarised by
`tools/browser/perf_compare.js` ([README](../../tools/browser/README.md)).
Runs made at commit `a7c658f`, a clean tree. Raw JSON is kept outside the repo, in the
coordinating session's notes folder (`stage4-pr1/`).

## Result

**The Worker as it is meets [decision 14](../design/stage-4-separate-realms.md#owner-decisions)'s
bar on the phone and the desktop at the display's rate** (paced). Its p95 move
to reply is under the limit (in-thread p95 plus one page frame plus 2 ms) by
1.1 to 2.2 ms on the phone and 1.9 to 2.9 ms on the desktop, in all twelve
configurations; two phone margins are smaller than the A/A spread. Its page
frame p95 is the same as in thread, except two desktop WebGL2 rows 0.1 ms
higher, within the A/A spread and the p95's resolution at vsync.

With the desktop's frame loop uncapped (400 to 1,000 frames a second, not
the bar), the Worker's p95 on WebGPU spin `lq_e1m1` is 16.9 ms against 7.1 ms in
thread, a miss outside the noise: some moves wait a whole 72 Hz tick interval
for the next `tick`. That is the probe's doing, not the Worker's: each jump
started a fixed number of frames after a reply was read, so it fell at nearly
the same place between ticks every time ([below](#uncapped-vsync-and-the-frame-rate-limit-off-not-the-bar)).

- **Latency:** one page frame more than in thread, as designed: about 17 ms
  against 34 ms (median) at 60 Hz, on the phone and the desktop alike.
- **Frame time:** the same on both paths. Main-thread task time is 0.2 to 0.6 ms
  lower with the Worker on the phone.
- **Memory:** the Worker path costs more in total. On `lq_e1m1` the Worker's
  own heap is about 29 MB and the page's falls by about 4 MB, so the JS heap
  is about 96 MB (66.4 + 29.2) against 70.5 MB in thread; with backing stores
  (array buffers outside the heap: the Worker's 50 MB, the page's about 3 MB
  less) the Worker path holds about 70 MB more. On `lqdm4` the difference is
  about 50 MB (heap 59 against 48 MB). The page's heap alone stays under the
  proposed 70 MB JS heap target with the Worker (66.4 MB); the page and the
  Worker together don't.
- **Autosave:** a hide saves on both paths. Closing the tab saves only in
  thread: no Worker close wrote the autosave (0 of 58), so a page closed
  outright keeps the last periodic or hidden autosave, the deviation
  [server-worker](../design/server-worker.md#save-and-load) already documents.
- **Not measured: low-end phones.** The phone is a flagship (Galaxy S25 Ultra).
  Low-end memory and latency remain unmeasured, and so does a single core.

## Method

- **Content:** LibreQuake, maps `lq_e1m1` and `lqdm4`; the spin path on both and
  the combat path (rockets, explosions, trails) on `lq_e1m1`; WebGPU and WebGL2.
- **Rounds:** three rounds of every configuration, the two servers interleaved
  (thread first in odd rounds, the Worker first in even ones), plus an A/A run
  (`worker,worker,thread,thread`, WebGPU spin `lq_e1m1`) to size the noise.
  The site's storage is cleared after every run.
- **Phone:** Samsung SM-S938B (Galaxy S25 Ultra, Snapdragon SM8750, Adreno),
  Android 17, Chrome 158.0.8127.107 over USB (`PERF_DEVICE=android`), in
  landscape, charging, "stay awake while charging" on for the runs and off
  after. The page is 816 by 324 CSS pixels, drawn at pixel ratio 2 (1632 by
  648). Chrome is paced by the display at 60 Hz, so frame times sit at 16.7 ms;
  the work behind them is in **task ms** (main-thread task time per frame) and
  **unpaced ms** (the path run again with `vid_vsync 0`: mean wall-clock
  time per engine frame, several to a display refresh).
- **Desktop:** Apple M4 Pro (12 cores), macOS, Playwright's Chromium
  160.0.8195.19, high-end profile, GPU timing off. Two passes: **paced** (`PERF_PACED=1`,
  vsync on, 60 Hz display) and **uncapped** (vsync and the frame-rate limit off,
  the harness's usual pass). The desktop ran alone (no other benchmarks).
- **Samples:** 480 frames per timed pass (the second revolution); 60 round
  trips per run on the phone and the paced desktop, 30 on the uncapped
  desktop.
- **Low-end profile not used:** its CPU throttle slows only the page's main
  thread, so it throttles the in-thread server and not the Worker, which would
  flatter the Worker.

### What the round trip times

After the timed pass, on the same path (the view keeps spinning; combat keeps
firing), the harness waits until the player has stood on the ground for ten
frames, then, at the end of a page frame (`requestAnimationFrame` callback),
reads `t0 = performance.now()` and queues `+jump`. `t1` is `performance.now()`
in the first later frame callback in which `cl.mvelocity[0][2]` (the client's
copy of the player's vertical velocity, from the server's reply) is above 100.
The round trip is `t1 - t0`: the move is sent in the next host frame, the
server runs the tick, and the reply is parsed. In thread that happens in one
host frame; with the Worker the page sends the move, posts `tick` after its
reads, and reads the reply in a later page frame. A sample with no reply
within 2 s is a miss (combat's explosions sometimes hold the player in the air).

For the Worker the harness also records when the page posts each `tick` and
receives each `tock` (wrapping `MessagePort.prototype.postMessage` and the
`onmessage` setter), and splits each sample: **move to tick** (`t0` to the next
`tick` posted), **tick to tock** (the Worker's turnaround) and **tock to frame
end** (until the frame that reads the reply ends). A **late tick** is a gap of
more than 1.5 tick intervals (at 72 Hz) between ticks.

The bar (decision 14): Worker p95 ≤ thread p95 + one page frame + 2 ms, where
the page frame is the Worker run's median frame during the round-trip pass,
and Worker page frame p95 ≤ thread page frame p95. "Within noise" marks a
margin smaller than the A/A spread (the largest difference in that figure
between rounds of one server).

### Memory

After load and after the run, the harness forces a GC and reads
`Runtime.getHeapUsage` from the page and from each worker over CDP
(`Target.setAutoAttach`): used heap, plus the backing stores (array buffers
outside the heap) where Chrome reports them. The page isn't cross-origin
isolated, so `performance.measureUserAgentSpecificMemory` isn't available.
Chrome on Android, as driven here over CDP, reports no process memory (RSS),
no GPU memory and no Worker CPU or task time, and the harness doesn't read them
on the desktop either; those are unmeasured.

### Autosave

At the end of each run the harness detaches the agent (an attached agent skips
the hide autosave), arms listeners and a `Storage.prototype.setItem` probe, and
then:

- **hide:** sets `document.visibilityState` to `hidden` and dispatches
  `visibilitychange` (and back to `visible` after). No real hide happens under
  Playwright: minimizing the window, switching tabs, CDP lifecycle states and,
  on the phone, a new tab, activating another target and the Home key all left
  the page visible. So this is the engine's handler, not the browser's
  lifecycle.
- **close:** closes the page (`pagehide`, then `visibilitychange`), waits 1 s and
  reads the site's storage from another page of the origin.

A save "landed" when both `quake_save_autosave` and `quake_autosave_meta` were
written. Times run from the first event: **in event** is the time spent inside
the engine's listeners, the total is until the last key is written.

## Phone

SM-S938B, paced at 60 Hz. Three runs per row; frame and memory figures are the
median of the runs, the round trip pools the runs' samples.

| Configuration | Server | Runs | Frame median / p95 / p99 ms | Slow | Task ms | Unpaced ms (task) | Round trip median / p95 ms (n) | Page heap load / run MB | Worker heap load / run MB | Hide autosave: landed, ms (in event) | Close: landed (in event ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SM-S938B paced webgpu spin lq_e1m1 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 6.48 | 1.93 (1.91) | 17.1 / 19.3 (180) | 70.5 / 75 | - / - | 3/3, 27.7 (29.7) | 3/3 (18.5) |
| SM-S938B paced webgpu spin lq_e1m1 | worker | 3 | 16.6 / 16.7 / 16.8 | 0 | 5.95 | 1.95 (1.93) | 33.7 / 35.9 (180) | 66.4 / 70.1 | 29.2 / 30 | 3/3, 41.9 (3.1) | 0/3 (1.1) |
| SM-S938B paced webgpu spin lqdm4 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 7.37 | 2.29 (2.27) | 17.3 / 19.9 (180) | 48 / 52.2 | - / - | 3/3, 6.6 (8.8) | 3/3 (5.9) |
| SM-S938B paced webgpu spin lqdm4 | worker | 3 | 16.6 / 16.7 / 16.7 | 0 | 7.09 | 2.36 (2.34) | 33.6 / 36.3 (180) | 44.4 / 47.8 | 15 / 15.7 | 3/3, 12.8 (2) | 0/3 (1) |
| SM-S938B paced webgpu combat lq_e1m1 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 7.57 | 1.53 (1.49) | 17.3 / 20 (180, 3 missed) | 70.5 / 78.4 | - / - | 3/3, 17.4 (19.4) | 3/3 (10.2) |
| SM-S938B paced webgpu combat lq_e1m1 | worker | 3 | 16.6 / 16.7 / 16.8 | 0 | 7.06 | 1.64 (1.6) | 33.5 / 37.5 (180, 3 missed) | 66.5 / 75.2 | 29.2 / 30.6 | 3/3, 34.8 (1.4) | 0/3 (0.4) |
| SM-S938B paced webgl spin lq_e1m1 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 7.33 | 1.06 (0.85) | 17.2 / 19.9 (180) | 70.7 / 75.3 | - / - | 3/3, 27.1 (28.7) | 3/3 (15) |
| SM-S938B paced webgl spin lq_e1m1 | worker | 3 | 16.6 / 16.7 / 16.8 | 0 | 6.85 | 1.16 (0.97) | 33.7 / 37.3 (180) | 66.6 / 70.5 | 29.2 / 30 | 3/3, 39.8 (2.2) | 0/3 (0.9) |
| SM-S938B paced webgl spin lqdm4 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 8.35 | 1.39 (1.27) | 17.2 / 21.1 (180) | 48.5 / 53 | - / - | 3/3, 3.7 (5) | 3/3 (3.6) |
| SM-S938B paced webgl spin lqdm4 | worker | 3 | 16.6 / 16.7 / 16.8 | 0 | 8.1 | 1.46 (1.36) | 33.7 / 38.3 (180) | 44.7 / 48.7 | 14.9 / 15.6 | 3/3, 12.6 (1.9) | 0/3 (0.6) |
| SM-S938B paced webgl combat lq_e1m1 | thread | 3 | 16.6 / 16.7 / 16.8 | 0 | 8.11 | 1.09 (0.93) | 17 / 20.2 (180, 3 missed) | 70.6 / 78.9 | - / - | 3/3, 24.4 (25.9) | 3/3 (14.2) |
| SM-S938B paced webgl combat lq_e1m1 | worker | 3 | 16.6 / 16.7 / 16.8 | 0 | 7.52 | 1.35 (1.23) | 33.6 / 37.1 (180, 1 missed) | 66.8 / 76 | 29.2 / 30.6 | 3/3, 23.4 (1.6) | 0/3 (0.8) |

Decision 14's bar (ms):

| Configuration | Thread round-trip p95 | Worker page frame | Limit | Worker round-trip p95 | Margin (A/A) | Round trip | Thread frame p95 | Worker frame p95 | Margin (A/A) | Frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SM-S938B paced webgpu spin lq_e1m1 | 19.3 | 16.6 | 37.9 | 35.9 | 2 (0.8) | meets | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| SM-S938B paced webgpu spin lqdm4 | 19.9 | 16.6 | 38.5 | 36.3 | 2.2 (0.3) | meets | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| SM-S938B paced webgpu combat lq_e1m1 | 20 | 16.6 | 38.6 | 37.5 | 1.1 (4.8) | meets (within noise) | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| SM-S938B paced webgl spin lq_e1m1 | 19.9 | 16.6 | 38.5 | 37.3 | 1.2 (1.7) | meets (within noise) | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| SM-S938B paced webgl spin lqdm4 | 21.1 | 16.6 | 39.7 | 38.3 | 1.4 (1.1) | meets | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| SM-S938B paced webgl combat lq_e1m1 | 20.2 | 16.6 | 38.8 | 37.1 | 1.7 (0.9) | meets | 16.7 | 16.7 | 0 (0) | meets (within noise) |

The Worker's round trip, split (medians over runs, ms), and backing stores
(page / Worker MB, after the run):

| Configuration | Server | Move to tick posted | Tick to tock | Tick to tock p95 | Tock to frame end | Late ticks | Backing stores |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SM-S938B paced webgpu spin lq_e1m1 | worker | 12.2 | 4.8 | 6.6 | 16.6 | 5/8882 | 132.6 / 49.9 |
| SM-S938B paced webgpu spin lqdm4 | worker | 10.7 | 6.4 | 7.7 | 16.4 | 3/8881 | 108.9 / 42.1 |
| SM-S938B paced webgpu combat lq_e1m1 | worker | 9.6 | 6.7 | 10.2 | 16.4 | 79/8708 | 141.3 / 50 |
| SM-S938B paced webgl spin lq_e1m1 | worker | 11.4 | 5.9 | 8 | 16.4 | 2/8882 | 132.5 / 49.9 |
| SM-S938B paced webgl spin lqdm4 | worker | 9.4 | 7.5 | 9.9 | 16.5 | 5/8880 | 108.8 / 42.1 |
| SM-S938B paced webgl combat lq_e1m1 | worker | 9.2 | 7.8 | 10.7 | 16.6 | 67/8490 | 141.4 / 50 |

A/A (WebGPU spin `lq_e1m1`, one run each): the Worker's round-trip p95 was
36.1 and 35.2 ms and the thread's 18.7 and 19.5 ms; task ms 5.80 and 5.58
against 6.46 and 6.42. The spread between rounds, by configuration, is in the
table below; combat's round trip is the noisiest (4.7 to 4.8 ms).

| Configuration | Server | Runs | Frame median ms | Frame p95 ms | Task ms | Unpaced ms | Round-trip p95 ms | Worst thermal status | Battery % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SM-S938B paced webgpu spin lq_e1m1 | thread | 3 | 0 | 0 | 0.13 | 0.64 | 0.8 | 1 | 100-100 |
| SM-S938B paced webgpu spin lq_e1m1 | worker | 3 | 0 | 0 | 0.12 | 0.7 | 0.4 | 1 | 100-100 |
| SM-S938B paced webgpu spin lqdm4 | thread | 3 | 0 | 0 | 0.23 | 0.39 | 0.3 | 1 | 100-100 |
| SM-S938B paced webgpu spin lqdm4 | worker | 3 | 0 | 0 | 0.08 | 0.09 | 0.2 | 1 | 100-100 |
| SM-S938B paced webgpu combat lq_e1m1 | thread | 3 | 0 | 0 | 0.28 | 0.28 | 4.7 | 2 | 100-100 |
| SM-S938B paced webgpu combat lq_e1m1 | worker | 3 | 0 | 0 | 0.6 | 0.06 | 4.8 | 2 | 100-100 |
| SM-S938B paced webgl spin lq_e1m1 | thread | 3 | 0 | 0 | 0.13 | 0.02 | 0.6 | 1 | 100-100 |
| SM-S938B paced webgl spin lq_e1m1 | worker | 3 | 0 | 0 | 0.16 | 0.23 | 1.7 | 1 | 100-100 |
| SM-S938B paced webgl spin lqdm4 | thread | 3 | 0 | 0 | 0.1 | 0.09 | 1.1 | 1 | 100-100 |
| SM-S938B paced webgl spin lqdm4 | worker | 3 | 0 | 0 | 0.03 | 0.03 | 0.3 | 1 | 100-100 |
| SM-S938B paced webgl combat lq_e1m1 | thread | 3 | 0 | 0 | 0.33 | 0.29 | 0.9 | 1 | 100-100 |
| SM-S938B paced webgl combat lq_e1m1 | worker | 3 | 0 | 0 | 0.42 | 0.13 | 0.3 | 1 | 100-100 |

Phone state: charging at 100% throughout; Android's thermal status was 0 to 1
("none" to "light") on spin and reached 2 ("moderate") on WebGPU combat and in
the A/A; skin 31 to 43 °C. Per-run figures are in the raw JSON.

## Desktop

Apple M4 Pro, Chromium 160.0.8195.19 (Playwright), page 1440 by 900 CSS pixels
at pixel ratio 2 (2880 by 1800), Metal. Three runs per row, as on the phone.

### Paced (60 Hz, vsync on): the bar

| Configuration | Server | Runs | Frame median / p95 / p99 ms | Slow | Task ms | Unpaced ms (task) | Round trip median / p95 ms (n) | Page heap load / run MB | Worker heap load / run MB | Hide autosave: landed, ms (in event) | Close: landed (in event ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| high-end paced webgpu spin lq_e1m1 | thread | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.65 | - (-) | 16.7 / 20.2 (180) | 70.5 / 75 | - / - | 3/3, 7.4 (8) | 3/3 (5.6) |
| high-end paced webgpu spin lq_e1m1 | worker | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.47 | - (-) | 33.4 / 36.7 (180) | 66.5 / 70.1 | 29.1 / 30 | 3/3, 8.3 (0.8) | 0/3 (0.2) |
| high-end paced webgpu spin lqdm4 | thread | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.35 | - (-) | 16.8 / 21 (180) | 47.8 / 52.2 | - / - | 3/3, 2.1 (2.8) | 3/3 (1.6) |
| high-end paced webgpu spin lqdm4 | worker | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.45 | - (-) | 33.4 / 37.1 (180) | 44.4 / 47.9 | 14.9 / 15.6 | 3/3, 2.5 (0.9) | 0/3 (0.3) |
| high-end paced webgpu combat lq_e1m1 | thread | 3 | 16.7 / 16.8 / 16.8 | 0 | 3.56 | - (-) | 16.8 / 20.2 (180) | 70.4 / 76.7 | - / - | 3/3, 7.5 (8.2) | 3/3 (5.6) |
| high-end paced webgpu combat lq_e1m1 | worker | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.55 | - (-) | 33.6 / 37 (180, 1 missed) | 66.5 / 73.1 | 29.1 / 30.3 | 3/3, 8.3 (0.7) | 0/3 (0.3) |
| high-end paced webgl spin lq_e1m1 | thread | 3 | 16.7 / 16.8 / 16.8 | 0 | 3.43 | - (-) | 16.6 / 21.4 (180) | 70.6 / 75.3 | - / - | 3/3, 7.5 (8.2) | 3/3 (5.5) |
| high-end paced webgl spin lq_e1m1 | worker | 3 | 16.7 / 16.8 / 16.8 | 0 | 3.41 | - (-) | 33.4 / 37.2 (180) | 66.7 / 70.5 | 29.2 / 30 | 3/3, 7.6 (0.9) | 0/3 (0.2) |
| high-end paced webgl spin lqdm4 | thread | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.35 | - (-) | 16.5 / 21.5 (180) | 48.3 / 53.1 | - / - | 3/3, 2.2 (2.9) | 3/3 (1.5) |
| high-end paced webgl spin lqdm4 | worker | 3 | 16.7 / 16.8 / 16.8 | 0 | 3.4 | - (-) | 33.6 / 37.7 (180) | 44.9 / 48.8 | 14.8 / 15.6 | 3/3, 2.6 (0.9) | 0/3 (0.3) |
| high-end paced webgl combat lq_e1m1 | thread | 3 | 16.7 / 16.7 / 16.8 | 0 | 3.48 | - (-) | 16.6 / 21.4 (180) | 70.6 / 77 | - / - | 3/3, 7.4 (8.1) | 3/3 (5.9) |
| high-end paced webgl combat lq_e1m1 | worker | 3 | 16.7 / 16.8 / 16.8 | 0 | 3.55 | - (-) | 33.4 / 37.6 (180, 2 missed) | 66.7 / 74 | 29.1 / 30.3 | 3/3, 7.8 (0.8) | 0/3 (0.3) |

Decision 14's bar (ms):

| Configuration | Thread round-trip p95 | Worker page frame | Limit | Worker round-trip p95 | Margin (A/A) | Round trip | Thread frame p95 | Worker frame p95 | Margin (A/A) | Frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| high-end paced webgpu spin lq_e1m1 | 20.2 | 16.7 | 38.9 | 36.7 | 2.2 (1.1) | meets | 16.7 | 16.7 | 0 (0) | meets (within noise) |
| high-end paced webgpu spin lqdm4 | 21 | 16.7 | 39.7 | 37.1 | 2.6 (1.4) | meets | 16.7 | 16.7 | 0 (0.1) | meets (within noise) |
| high-end paced webgpu combat lq_e1m1 | 20.2 | 16.7 | 38.9 | 37 | 1.9 (1.2) | meets | 16.8 | 16.7 | 0.1 (0.1) | meets (within noise) |
| high-end paced webgl spin lq_e1m1 | 21.4 | 16.7 | 40.1 | 37.2 | 2.9 (0.5) | meets | 16.8 | 16.8 | 0 (0.1) | meets (within noise) |
| high-end paced webgl spin lqdm4 | 21.5 | 16.7 | 40.2 | 37.7 | 2.5 (0.8) | meets | 16.7 | 16.8 | -0.1 (0.1) | misses (within noise) |
| high-end paced webgl combat lq_e1m1 | 21.4 | 16.7 | 40.1 | 37.6 | 2.5 (0.7) | meets | 16.7 | 16.8 | -0.1 (0.1) | misses (within noise) |

The Worker's round trip, split, and backing stores:

| Configuration | Server | Move to tick posted | Tick to tock | Tick to tock p95 | Tock to frame end | Late ticks | Backing stores |
| --- | --- | --- | --- | --- | --- | --- | --- |
| high-end paced webgpu spin lq_e1m1 | worker | 13.7 | 3.2 | 4.4 | 16.5 | 0/8883 | 126.3 / 50.1 |
| high-end paced webgpu spin lqdm4 | worker | 13.9 | 3.1 | 5 | 16.3 | 3/8883 | 102.4 / 42.3 |
| high-end paced webgpu combat lq_e1m1 | worker | 14.2 | 2.9 | 4.6 | 16.7 | 2/10354 | 134.8 / 50.1 |
| high-end paced webgl spin lq_e1m1 | worker | 13.3 | 3.5 | 5.4 | 16.3 | 0/8883 | 126.3 / 50.1 |
| high-end paced webgl spin lqdm4 | worker | 14.4 | 2.2 | 5.9 | 16.3 | 0/8883 | 102.4 / 42.3 |
| high-end paced webgl combat lq_e1m1 | worker | 14 | 2.4 | 5.4 | 16.4 | 2/10528 | 134.8 / 50.1 |

A/A (WebGPU spin `lq_e1m1`, one run each): Worker round-trip p95 36.4 and
36.8 ms, thread 20.6 and 20.3 ms; task ms 3.59 and 3.57 against 3.66 and 3.62.
The spread between the three rounds of one server was at most 1.4 ms on the
round-trip p95 and 0.1 ms on the frame p95.

Two WebGL2 rows "miss" the frame half of the bar by 0.1 ms (16.8 against
16.7 ms p95), inside the 0.1 ms A/A spread; at vsync the p95 can't resolve
less than that, and task ms is within 0.1 ms on both paths (3.40 against 3.35 and
3.55 against 3.48 ms). They are read as a tie.

### Uncapped (vsync and the frame-rate limit off): not the bar

With the frame loop unpaced the page runs a frame every 1 to 2.5 ms, which
no player sees; the bar is judged on the paced pass. Recorded because the
Worker's tail is different there.

| Configuration | Thread round-trip p95 | Worker page frame | Limit | Worker round-trip p95 | Margin (A/A) | Round trip | Thread frame p95 | Worker frame p95 | Margin (A/A) | Frame |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| high-end uncapped webgpu spin lq_e1m1 | 7.1 | 1.2 | 10.3 | 16.9 | -6.6 (0.3) | misses | 1.4 | 1.4 | 0 (0) | meets (within noise) |
| high-end uncapped webgpu spin lqdm4 | 10.9 | 1.1 | 14 | 16.5 | -2.5 (3.9) | misses (within noise) | 1.5 | 1.4 | 0.1 (0.1) | meets (within noise) |
| high-end uncapped webgpu combat lq_e1m1 | 181.7 | 0.9 | 184.6 | 238.7 | -54.1 (174.4) | misses (within noise) | 2.8 | 3.7 | -0.9 (0.8) | misses |
| high-end uncapped webgl spin lq_e1m1 | 15.8 | 2.5 | 20.3 | 18.2 | 2.1 (3.8) | meets (within noise) | 3.4 | 3.6 | -0.2 (1.2) | misses (within noise) |
| high-end uncapped webgl spin lqdm4 | 12.4 | 2.5 | 16.9 | 18.6 | -1.7 (6.7) | misses (within noise) | 3.4 | 3.3 | 0.1 (0.3) | meets (within noise) |
| high-end uncapped webgl combat lq_e1m1 | 17.5 | 2.2 | 21.7 | 20.9 | 0.8 (47.5) | meets (within noise) | 3.3 | 3.3 | 0 (0.6) | meets (within noise) |

| Configuration | Server | Move to tick posted | Tick to tock | Tick to tock p95 | Tock to frame end | Late ticks | Backing stores |
| --- | --- | --- | --- | --- | --- | --- | --- |
| high-end uncapped webgpu spin lq_e1m1 | worker | 0.5 | 2.2 | 2.5 | 0.8 | 3/4202 | 142.1 / 50.3 |
| high-end uncapped webgpu spin lqdm4 | worker | 0.5 | 2.1 | 2.4 | 0.9 | 9/4195 | 118 / 42.3 |
| high-end uncapped webgpu combat lq_e1m1 | worker | 6.7 | 2.3 | 8.6 | 1.3 | 333/3764 | 149 / 50.3 |
| high-end uncapped webgl spin lq_e1m1 | worker | 5.8 | 3.7 | 7.7 | 2.5 | 0/4294 | 141.9 / 50.2 |
| high-end uncapped webgl spin lqdm4 | worker | 3.6 | 3.8 | 6.3 | 2.5 | 0/4275 | 118.1 / 42.4 |
| high-end uncapped webgl combat lq_e1m1 | worker | 4.1 | 4.2 | 7.3 | 2.5 | 120/3525 | 148.9 / 50.2 |

- **Spin:** medians are the same on both paths (3.6 ms on WebGPU `lq_e1m1`),
  but on WebGPU `lq_e1m1` the Worker's p95 is 16.9 ms against 7.1 ms, a miss
  outside the A/A spread (0.3 ms). Its samples are bimodal: about two thirds
  at 3 to 4 ms, the rest at 11 to 19 ms. The split puts the tail in **move to
  tick** (p95 13.5 ms, about one 72 Hz interval): some moves wait a whole tick
  for the next `tick` to be posted, while the Worker's turnaround stays at
  2.5 ms p95. The other spin rows are within noise.
- **The uncapped round trip is a probe artefact.** Each jump started 10 page
  frames after the client read a reply (the settle in `tools/browser/realms.js`
  `roundTrip`), and a reply is read only in a frame that ran a tick (in
  thread) or a frame or two after it (with the Worker). So t0 fell at nearly
  the same place between 72 Hz ticks every jump instead of anywhere in the
  interval: at about 1.2 ms a frame, about 2 ms before the next tick in thread
  (a short wait every time) and right on it with the Worker (a short wait or
  a whole tick, by frame jitter). Uncapped, both paths tick every 13.9 ms on
  frame boundaries, and a move at a random moment waits 0 to 13.9 ms on either.
  Shown in these runs: on WebGL (2.5 ms frames, a different place between
  ticks) the in-thread server waits a whole tick too, in 16 to 19 of 30 jumps
  on `lq_e1m1`; an in-thread median of 3 frames isn't possible with t0 spread
  over the interval (that gives about 8 ms); and late ticks (0 to 3 a run)
  are far fewer than long jumps (5 to 9), so the Worker isn't skipping ticks.
  An untimed rerun with the old settle (`PERF_RTT_SETTLE=frames`, WebGPU spin
  `lq_e1m1`, one round of 30 jumps each, `rtt.phaseMs` recording t0's offset
  from the last tick) shows the cause directly. The Worker's 20 long jumps
  (14 to 18 ms) all started 1 to 5 ms after a tick, and its 6 short ones
  (3 to 5 ms) about 13 ms after, just before the next. The thread's 8 long
  jumps started 1 to 7 ms after a tick, and its short ones 12 to 15 ms after.
  On both, the round trip plus the phase is about one tick plus the
  turnaround. The move to the reply from the tick that sent it
  (`rtt.tickToReply`) stayed short: a median of 3.6 ms and a worst of 8.8 ms
  with the Worker, against 2.6 and 4.5 ms in thread, with no jump waiting a
  second tick. That run was untimed: it shared the machine with a netplay run.
  A timed A/B then compared the old settle with jumps spread over the interval
  (`PERF_RTT_SETTLE=spread`, now the default). It ran the settles interleaved,
  twice each, every run 3 rounds of 60 jumps on each server. Pooled:

  | Server, settle  | Jumps over 10 ms | Median ms | p95 ms | Tick to reply median / p95 ms |
  | --------------- | ---------------- | --------- | ------ | ----------------------------- |
  | Thread, frames  | 26%              | 5.1       | 15.1   | 2.8 / 5.4                     |
  | Thread, spread  | 38%              | 8.3       | 14.8   | 2.8 / 4.7                     |
  | Worker, frames* | 67%              | 13.5      | 19.2   | 4.1 / 8.1                     |
  | Worker, spread* | 54%              | 11.0      | 18.6   | 3.9 / 7.6                     |

  The share of long jumps follows the settle, in opposite directions on the
  two servers, toward the even figure a move at a random moment gives. Spread,
  the Worker's excess is 2.7 ms at the median and 3.8 ms at the p95, with the
  thread's own p95 at about one tick: the 7.1 ms in-thread p95 above was the
  probe, not the thread. The machine was loaded during the A/B (a 15-minute
  load average of about 32 from other sessions). The settles were interleaved,
  so the comparison between them holds, but the absolute figures are a loaded
  machine's, not a regression: the Worker runs had 9 to 322 late ticks of
  about 2,800, against 0 to 3 above, with replies up to 70 ms after the tick
  in the worst. *The Worker rows pool only the 7 of 12 runs with 30 late
  ticks or fewer. The thread runs weren't affected that way. Not yet run: the
  A/B on an idle machine, which should give the same split with fewer late
  ticks. The paced figures above aren't affected: at 60 Hz every frame runs a
  tick.
- **Combat:** not meaningful uncapped. Combat sets `host_framerate` to one tic
  a frame, so at about 1,000 frames a second game time runs many times faster
  than real time. The likely result, not checked further: the in-thread server
  ticks every frame while the Worker, with one tick in flight, falls behind
  (120 to 333 late ticks of about 3,600). The thread's own p95 swung by 174 ms
  between rounds.
- **Frame time:** the same on both paths except WebGPU combat (p95 3.7 against
  2.8 ms, outside the 0.8 ms spread), the same mismatch.

Load (not a bar, the desktop quiet): the Worker's page loaded in about 1.2 to
1.3 s against 1.0 to 1.1 s in thread, the first run of each round slower on
both.

## Reading the figures

- **Latency is one frame, not one tick.** In thread the reply is read in the
  frame that sends the move (one 16.7 ms frame at 60 Hz, a median of 17 ms);
  with the Worker it arrives in the next (34 ms). The design estimated 14 ms
  at 72 Hz, the tick interval; at 60 Hz the cost is the page frame. The
  Worker's turnaround (tick to tock) is 5 to 8 ms on the phone (p95 under
  11 ms) and 2 to 4 ms on the desktop (p95 under 6 ms), inside one frame, so
  the extra frame comes from the tick being posted after the page's reads, not
  from the Worker's work.
- **Late ticks:** paced, on the phone 2 to 5 of about 8,880 ticks on spin and
  67 to 79 of about 8,500 on combat came more than 1.5 intervals after the
  last; on the desktop 0 to 3 and 2.
- **Memory:** the Worker's own heap (29 MB on `lq_e1m1`, 15 MB on `lqdm4`) and
  backing stores (50 and 42 MB) are close to the design's estimate of a second
  copy at about 60 MB plus paks ([server-worker](../design/server-worker.md#build)).
  The page saves about 4 MB of heap and about 3 MB of backing stores (2 to
  8 MB) with the Worker, so the net cost is about 70 MB on `lq_e1m1` and
  50 MB on `lqdm4`; the page's own backing stores are about 100 to 150 MB.
  GPU memory and RSS aren't reported, so the whole cost of the Worker on a
  low-memory phone is not known from these runs.
- **Hide autosave:** lands on both paths, every time (58 of 58 runs a path,
  the phone and the desktop together). In thread the save is written inside
  the event (2 to 41 ms); with the Worker the page spends 1 to 3.5 ms in the
  event and the save lands 2 to 48 ms after it.
- **Close autosave:** in thread the save runs inside `pagehide`, so it lands
  (58 of 58). With the Worker the page asks and the Worker answers later, and
  the page is gone first: neither key was written in any of 58 closes (the
  harness removes both keys before each probe), and the run after merging
  `dev` with #1187 still shows it. In play, an earlier hide or periodic
  autosave remains, so a tab or browser closed outright keeps that older one
  rather than losing the autosave; a hide that leaves the page alive
  (switching apps) saves on both paths. This is the documented deviation
  ([server-worker](../design/server-worker.md#save-and-load)), and stage 4
  keeps it.

## Caveats

- **Load times aren't comparable.** During the phone runs another session ran
  CI, the smoke test and the content sweep on the desktop that served the pages,
  so the phone's load times are slowed by an unknown amount. They aren't used
  here. (For what it is worth, the Worker's page loaded about 1.2 s later than
  the thread's in every round, 4.4 to 5.7 s against 3.0 to 4.1 s.)
- **Dispatched hide.** The hide autosave was tested by dispatching the event,
  not by a real hide in which the browser stops frames and may freeze timers
  and the Worker; that remains unverified.
- **One flagship phone.** Low-end memory and latency remain unmeasured, as does
  a single-core device. The risk table's "Low-end phones run out of memory"
  row still stands.
- **Trial runs** made while the harness was built are not in these figures.
