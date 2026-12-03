- `intro-design-2026-12.md`, status line and Steps (step 10): the desktop first
  run is done. Run with a fresh profile, the app opened no window at all
  (`desktop/main.js` awaited `app.whenReady()` at the top level), and with that
  fixed the LibreQuake download was a 404 as suspected. Without `-lqmirror` the
  host now streams the two pinned zips from the GitHub release, Range included;
  the page's SHA-256 check is unchanged. The "Desktop app" paragraph under "What
  each visitor sees" describes `dev` before this.
