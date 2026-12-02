- `base-content.md`, status line and steps (step 3): menus and HUD are built.
  The base now holds every tier-2 picture: the menu pics (`ttl_*`, `mainmenu`,
  `sp_menu`, `mp_menu`, `menudot1`–`6`, `qplaque`, `bigbox`, `menuplyr` drawn in
  the shirt and pants colour ranges, the `box_*` tiles), `loading`, `pause`, the
  intermission pics, six help pages (`help0`–`5`), and every `gfx.wad` lump
  `Sbar_Init` loads for standard Quake (bars, digits, weapon sets, ammo, armour,
  keys, powerups, sigils, faces). The art is Icaro's own and generated
  (`tools/base/{bigfont,icons,hud,menus,help}.js`); the "large font" is not a
  lump, it is the console font's glyphs scaled and baked into the pics. The
  `-rogue`/`-hipnotic` lumps, `mainmenu_ext` and the menu sounds (step 4) are
  left out. The pak is 690,360 bytes of the 2 MiB budget.
  `tests/base_boot_test.js` now expects nothing missing, and
  `tests/base_menus_test.js` covers every tier-2 picture name and size.
