- `mobile-roadmap.md`, Status, item 22: `vid_dynres` no longer takes the
  shortest frame interval ever seen as the refresh interval, which on a Galaxy
  S25 Ultra took it to half resolution with every frame on time. It now times
  frames on the frame loop's clock, averages blocks of them, believes a faster
  rate only once about 2 s of blocks agree on it, and when the floor is still
  slow either gives the full scale back (the steps bought nothing) or, with too
  few steps to tell, waits 5 s and probes back up. The new estimate hasn't been
  checked on a phone.
- `perf-device-2026-12.md`, "vid_dynres" (and its Summary bullet): the estimate
  fault is fixed (`src/core/vid_dynres.ts`'s header describes the new estimate);
  not yet measured again on the phone, so the figures there are the old
  controller's.
- `architecture-plan.md`, Phase 6 Progress, 6.D: the `vid_dynres` refresh
  estimate is no longer open; the new one is not yet checked on a phone.
- `docs/README.md`, `perf-device-2026-12.md` line: the estimate fault has since
  been fixed.
