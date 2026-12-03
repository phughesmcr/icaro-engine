- `mobile-roadmap.md`, Status, item 22: `vid_dynres` no longer takes the
  shortest frame interval ever seen as the refresh interval, which on a Galaxy
  S25 Ultra took it to half resolution with every frame on time. It averages
  blocks of frames, believes a faster rate only once it holds for about 2 s, and
  gives the scale back when the lowest step makes frames no faster. The new
  estimate hasn't been checked on a phone.
- `perf-device-2026-12.md`, "vid_dynres" (and its Summary bullet): the estimate
  fault is fixed (`src/core/vid_dynres.ts`'s header describes the new estimate);
  not yet measured again on the phone, so the figures there are the old
  controller's. This also closes the "open" in step 6.D's own note.
