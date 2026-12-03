- `mobile-roadmap.md`, Status, item 22: `vid_dynres` no longer takes the
  shortest frame interval ever seen as the refresh interval, which on a Galaxy
  S25 Ultra took it to half resolution with every frame on time. It now times
  frames on the frame loop's clock, averages blocks of them, believes a faster
  rate only once about 2 s of blocks agree on it, never expects faster than 60
  Hz on touch-primary devices, and gives the full scale back when two or more
  steps end at a floor that is no faster. Checked on that phone: the scale held
  at 1 on `lqdm4`, at 60 Hz under DevTools touch, in real touch play at 120 Hz,
  and through repeated drops from 120 to 60 Hz as the finger lifted.
- `perf-device-2026-12.md`, "vid_dynres" (and its Summary bullet): the estimate
  fault is fixed (`src/core/vid_dynres.ts`'s header describes the new estimate);
  measured again on the phone (75 s of DevTools touch and a 65 s spin on
  `lqdm4`, WebGPU and WebGL2): the scale stayed at 1, with no full second at 120
  Hz, and it also stayed at 1 in real touch play at 120 Hz and through drops to
  60 Hz as the finger lifted. The figures there are the old controller's.
- `architecture-plan.md`, Phase 6 Progress, 6.D: the `vid_dynres` refresh
  estimate is no longer open; the new one held full scale on the phone,
  including through drops from 120 to 60 Hz.
- `docs/README.md`, `perf-device-2026-12.md` line: the estimate fault has since
  been fixed.
