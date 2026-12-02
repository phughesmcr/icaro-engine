- `architecture-plan.md`, Phase 6 outline: step 6.9 (production bundle audit)
  is done. `main.js` holds only the intro half and imports the engine
  (`src/app/engine_start.js`) dynamically, so the intro page needs 25 KB gzip of
  JavaScript instead of 596 KB; the bytes before the first game frame are
  unchanged. `libopenmpt` was already lazy. Findings and the deferrals left out
  are in `perf-bundle-2026-12.md`.
- `agent-interface.md`, Status: `window.icaro` is exposed by
  `src/app/engine_start.js`, not `main.js`.
