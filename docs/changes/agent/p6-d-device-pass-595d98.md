- `architecture-plan.md`, Phase 6 Progress: 6.D is done. `deno task perf` runs
  on an Android phone (`PERF_DEVICE=android`, `PERF_SUSTAIN`), and a Galaxy S25
  Ultra holds 60 Hz (120 Hz while touched) on both backends, with 66.4 MB of JS
  heap on `lq_e1m1` and a 2.4–2.6 s load; five minutes of unpaced combat reach
  "light" thermal status. No low-end preset is needed on that phone; low-end
  targets are still estimates. `vid_dynres`'s thresholds are unchanged, but its
  refresh estimate falls too low on the phone and drops the resolution while
  frames are on time: open. Findings: `perf-device-2026-12.md`.
- `architecture-plan.md`, Phase 6 Progress, "Left (2026-12-03)": 6.D is no
  longer left; a low-end device is still unmeasured.
