- `base-content.md`, status line: step 2 (console and 2D) is built: Icaro's own
  8x8 glyphs as text bitmaps (`base/fonts/small.glyphs`,
  `tools/base/glyphs.js`), generated `conchars`, `conback`, `backtile`, `disc`,
  `net` and `turtle`, and a WAD2 writer (`tools/base/wad.js`) that puts
  `gfx.wad` and `gfx/conback.lmp` into the pak: 104 KB of the 2 MiB budget.
  `deno task base-render <folder>` renders them to PNG. A headless client boots
  on the base alone; the only boot-time lumps still missing are the HUD's
  (`Sbar_Init`, step 3), which `tests/base_boot_test.js` lists by name.
