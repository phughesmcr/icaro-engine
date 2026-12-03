- `intro-design-2026-12.md`, the opening status paragraph and the steps table:
  step 5, fast Play, is built. Once the launcher is painted it fetches the
  engine pak, and the base pak when the base's Play is on the page, unless the
  browser reports Save-Data; the engine takes those bytes. The base pak is asked
  for without Range, so it comes compressed with or without `sw.js`, and the
  progress bar measures a compressed download by the pak's own header. On the
  slow-phone profile (1.6 Mbit/s, 150 ms, 4x CPU, local server), press Play to
  engine up went from 7.5 s to 3.7 s when pressed as soon as the button shows,
  and from 5.1 s to 0.56 s when pressed 8 s later.
- `librequake-content.md`, the intro page section ("Nothing pak-related is
  fetched until a person presses a button"): once the launcher is painted, the
  page fetches Icaro's own two paks, never under Save-Data. LibreQuake and a
  player's own data are still never fetched before a press, so bots that load
  the page download neither.
- `architecture-plan.md`, "In flight": intro design step 5 is built, with the
  uncompressed base-pak fetch without the service worker fixed.
