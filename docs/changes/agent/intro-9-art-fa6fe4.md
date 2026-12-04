- `intro-design-2026-12.md`, status paragraph and the Steps table's row 9: step
  9, the art, is done (`tools/base/launcher_art.js`): the launcher's backdrop is
  a still of the base's start room, one image per orientation (10 kB and 8 kB,
  fetched by CSS, kept offline), and the icons and iOS launch images are drawn
  at build time instead of committed. It adds about 0.1 kB gzip before first
  paint. Every step is now built. "Its backdrop is a placeholder (step 9)" and
  "Only step 9 (art) isn't built" no longer hold.
- `README.md`, the `intro-design-2026-12.md` index line, if it says what is
  built: all ten steps.
