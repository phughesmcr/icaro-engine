- `base-content.md`, status line and steps (step 4): sounds are built. The base
  now holds the 13 sounds that tiers 1 to 3 name outside the progs: `misc/talk`,
  `misc/menu1`–`3`, the looping `ambience/water1` and `wind2` (each with a `cue`
  chunk), and the temporary entities' `weapons/ric1`–`3`, `tink1`, `r_exp3`,
  `wizard/hit` and `hknight/hit`. They are Icaro's own: a small synthesiser
  (`tools/base/synth.js`: tones, noise, envelopes, filters) renders each from a
  JSON description in `base/sound/`, and `tools/base/wav.js` writes the 11,025
  Hz mono 8-bit WAV. The sounds the progs precache, among them the two
  `sv_phys.ts` plays by name (`misc/h2ohit1`, `demon/dland2`), are step 6's; the
  draft's "about 17" did not list its sounds, so the extra four are unknown. The
  pak is 758,544 bytes of the 2 MiB budget (68 KB of it sounds).
  `deno task base-render <folder>` now also writes the clips as `.wav` files.
  `tests/base_sounds_test.js` reads the sound names from the engine's sources
  and each clip through `GetWavinfo`, and `tests/base_boot_test.js` finds each
  through the booted engine's search path.
