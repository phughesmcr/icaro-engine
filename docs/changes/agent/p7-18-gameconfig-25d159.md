- **7.18 Done.** Each game directory keeps its own saved config and
  `writeconfig` files, as QuakeSpasm writes them into `com_gamedir` (`host.c`
  `Host_WriteConfiguration`); one without its own reads the directory below's,
  down to id1's. The one config there was is id1's. The web defaults also run
  after hipnotic's and rogue's own `default.cfg` (a deviation), and "reset to
  defaults" no longer re-binds WASD over a mod's `default.cfg`. Left: archived
  cvars are also kept one by one for all directories (`cvar.ts`,
  `quake_cvar_*`), so a directory with no config at all, its own or below,
  starts from their last values; reset doesn't run `resetcfg` first, as
  QuakeSpasm's does.
