- `base-content.md`, Status: step 9, widened by `intro-design-2026-12.md`'s step
  1, is built: `client-build` ships the base pak at `static/icaro/id1/pak0.pak`,
  compressed under the Worker's local server; `sw.js` keeps it for offline play;
  the desktop host serves it from the built client. The sentence saying
  `client-build`, `sw.js` and the desktop host don't ship it no longer holds.
- `intro-design-2026-12.md`, status line: step 1 (ship the base) is built. The
  built client ships the base pak, and `?base=icaro` replays offline instead of
  stopping with `W_GetLumpinfo: conchars not found`; the measurements of the
  first visit describe `dev` before this.
- `README.md` index, `base-content.md` and `intro-design-2026-12.md` lines: the
  base ships with the client (intro design step 1); the later steps are design.
- `mobile-roadmap.md`, Status: the service worker keeps one pak, Icaro's base
  (`static/icaro/id1/pak0.pak`), and answers Range requests for it offline.
- `audit/multiplayer-security.md`, addressed notes for S8 and S9: the service
  worker now caches one pak, Icaro's base built from `base/`, network first; the
  client build allows exactly that path and denies every other pak.
