- `base-content.md`, Steps, step 8: partly done. The tests that mount a pak
  themselves and need nothing of LibreQuake's run on the base:
  `canvas2d_restore`, `conback_version`, `gl_texturemode` and `stub_game` (which
  no longer skips without LibreQuake). `protocol_icaro` (its data tests parse
  LibreQuake's `demo1.dem` and `demo3.dem`; the base has no demo),
  `dedicated_model_load` (it asserts warp polygons; the base's rooms have no
  water), `loose_cfg_exec` (its data test is about LibreQuake's own cfg files)
  and `server_lobby` (it already runs with no data folder) stay as they are.
