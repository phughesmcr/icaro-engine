- `architecture-plan.md`, Status (Phase 7): step 7.14 is done. CD tracks and the
  `music` command also play from a game directory's paks, in QuakeSpasm
  `bgmusic.c`'s order (game directory, then extension, a pak before the loose
  file). Tracks 100 to 255 play, and a lazily opened pak's `music/` entries are
  read when they play instead of at load.
- `fidelity-baseline-2026-12.md`, F12: fixed. `CDAudio_Play` also refused any
  track from 100 up, so Arcane Dimensions' track 180 could not play from a loose
  file either.
- `audit/README.md`, Status, the FLAC, Opus, WAV and tracker music entry: music
  inside paks now plays.
- `rerelease-gaps.md`, items 6f and 6j: music is looked up in each game
  directory's paks as well as its loose files, and `DEFERRED_DIRS`
  (`src/core/pak.ts`) also lists `music/`.
