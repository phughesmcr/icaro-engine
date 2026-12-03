- `base-content.md`, status line: steps 1 to 7 are built; the rest is design.
- `base-content.md`, status list: **Step 7 Done** (wiring): `?base=icaro`
  (`url_config.ts`), the Vite dev server's in-memory build of
  `/static/icaro/id1/pak0.pak` (`tools/base/dev_pak.js`, rebuilt when `base/`
  changes), `GD_ICARO_DIR`, `GD_BASE_PAK` and `GD_BASE_MAPS` in
  `server/game_data.js`, `-base icaro` for the agent MCP server, and
  `TD_MountBase` in `tests/test_data.js`. `client-build`, `sw.js` and the
  desktop host don't ship the pak yet (step 9), and the intro page has no
  setting for it (step 11).
