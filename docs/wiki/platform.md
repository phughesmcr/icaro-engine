# Platform

What the engine stands on: finding and reading game files, the window, mouse and
gamepad input, and small shared helpers. Touch and phones are on
[mobile](mobile.md).

Quake kept each system's code in its own files (`sys_*.c`, `vid_*.c`, `in_*.c`)
and everything common in `common.c`. Its files come from `pak` archives and loose
files in a game directory, searched newest first, which is why a mod is only a
folder of changes over `id1`. Memory was one block (the hunk, zone and cache in
`zone.c`). QuakeSpasm moved windows and input to SDL, and Quakespasm-Spiked let
paks have any name.

In Icaro the browser or Deno is the system. A host passes the engine what it has
through ports (`src/platform/ports/`), so the engine's core hardly ever calls a
browser directly. JavaScript's own heap replaces Quake's memory code, so `flush` does
nothing.

## In the code

- `src/platform/`: `sys.ts`, `ports/`, `browser/` (`video.ts`, `web_input.ts`,
  the keyboard, mouse, gamepad and XR controllers in `input/`, and `touch/`) and
  `deno/`.
- The page's address (`sysPageParam`, `sysPageURL`, `sysPageReplaceURL`,
  `sysPageOpenURL`) goes through hooks in `sys.ts` that only a page fills
  (`browser/page.ts`, installed by `apps/web/src/main.ts`); on a server or a
  headless run they find no query and do nothing. `src/net` and the rest of core
  use them and touch no `location` or `history`.
- `src/fs/`: the search path, paks and game directories.
- `src/console/loc.ts` (translated text) and `src/sim/mathlib.ts`.
- `src/games/quake/default_cfg.ts`: the built-in `default.cfg`.

## Where game files come from

`src/fs/virtual_fs.ts` searches a game directory's loose files, then its paks, then
the next directory down, as Quakespasm-Spiked does. In one directory the paks go,
first to last:

1. those with any other name, in reverse order of name (none with
   `-nowildpaks`);
2. `pakN.pak`, highest number first;
3. the names in `pak.lst`.

Loose files outside a game directory come after every pak.

On a computer the game files are in `$ICARO_DATA`, or else `~/.quake`, laid out as
Quake installs them: `id1/`, `rogue/`, `rerelease/`, `librequake/id1/`, and
Icaro's own paks in `icaro/`. Each of `rerelease/`, `librequake/` and `icaro/` is
a basedir with its game directories in it. At the bottom of the search path is
`id1/`, except in Icaro's base, which is its own game directory with no `id1`:
`icaro/icaro/pak0.pak`, so a mod over it is `icaro/<mod>/` on `icaro/icaro/`, and
`game` and `com_gamedir` say `icaro`. `icaro/engine.pak` sits beside it, in
no game directory. Under WSL, point it at the copy on Windows. Code
gets paths from `src/platform/deno/game_data.ts` and needs
`--allow-env=ICARO_DATA,HOME,USERPROFILE`. `deno task fetch-data` downloads
LibreQuake, which the tests use.

In a browser, the same folders are at `/static/<game>/`. The development server
reads them from the data folder, then `apps/web/static/`, and builds Icaro's
paks in memory. A game directory must have a `pak0.pak`, a `progs.dat`, or an
`icaro-files.json`, the list of its files that Icaro's servers and `deno task
client-build` write. A listing with `"allPaks": true`, as the development
server's has, names every pak too, so no other `pakN.pak` is asked for (Icaro's
base pak always is). A pak that is a link clears it.
Without a listing, a file is looked for by name, and a reply that is empty, typed
`text/html`, or starts with `<` is the host's fallback page, not the file. Files a
listing, the disk or the player's storage names are not checked this way.
A listed game directory is asked for no music it doesn't name (stored tracks
play all the same), so music added by hand beside a built client goes in its
listing. The development server's lists no links, so a linked track or
`music/` folder isn't played.

`src/fs/byte_source.ts` is the one place that tells the player's storage, the disk and
HTTP apart: reads, the top-level names of a disk folder, `walk` (the regular files of a folder
tree up to 8 levels deep and 65536 entries, in name order, skipping symbolic links and
names that start with `.`), and stat. `virtual_fs.ts`
keeps the rules (listing, probes, search order).

## Features

| Feature | From | Status | Notes |
| --- | --- | --- | --- |
| Paks with any name, and `pak.lst` | QSS, FTE | done | |
| Several game directories at once | IW, QSS | done | the game server takes one `-game` |
| zip, pk3 and kpf archives | QSS, FTE | missing | zips are unpacked when they are added in the browser, never mounted |
| Translated text | QS, IW | partial | from loose and pak files, not the rerelease's `QuakeEX.kpf` |
| A built-in `default.cfg` when no pak has one | QS, IW | done | |
| Listing and downloading add-ons | IW | missing | |
| `vid_vsync` | QS, IW | done | |
| Raw mouse input (`in_rawmouse`) | Icaro | done | where the browser allows it |
| A Mouse Look menu entry | IW | missing | `freelook` is a cvar only |
| Gamepad sticks, deadzones and response curve | QS, IW | done | defaults are Ironwail's; `joy_sensitivity_yaw` and `_pitch` set the turning speed, `joy_invert` and `joy_swapmovelook` the sticks |
| Pad buttons bound in the Keys menu | QS, IW | done | |
| Rumble (`joy_rumble`) | IW | done | |
| `joy_flick*`, `joy_device`, aiming by a gamepad's gyro | IW | missing | touch has its own gyro aiming |

## Open issues

- The game server takes only one `-game`.
- A few files outside `src/platform/` still use the browser's `window` and
  `document` directly: `connection.ts`, `net/reconnect.ts` and `net/demo.ts` in
  `src/client/`, `pics.ts` and `screen/screen.ts` in `src/ui/`, and the `menu.ts` of
  both game modules.
- No file in `src/` has an SPDX licence header.
- Fullscreen and a real gamepad haven't been checked. (unchecked)

## Decisions

- A key is known by its place on the keyboard (`event.code`, as SDL scancodes do in
  QuakeSpasm), so binds and saved key names don't change with Shift or the layout. What
  a press types into the console, chat and menu fields is the character the browser
  reports (`event.key`), passed to `keyEvent` as `text`. Ctrl, Alt (but not Option on a Mac) and Cmd chords and
  named keys carry none, and the on-screen keyboard has none, so the US shift table
  makes it.
- A game directory needs no `pak0.pak`.
- The bottom game directory is `id1` in C. Icaro's base has its own, named after
  it (`icaro/icaro/`). The file system knows one by its parent having the same
  name (`virtual_fs.ts` `baseGameDir`).
- File names in paks ignore case; in id's and QuakeSpasm's they don't.
- A pak entry that points outside its pak is skipped with a warning, and the rest
  still load.
- A `pak0.pak` that the server answers with an error other than 404 (403, 5xx) is a
  fatal error saying so; in C a pak that won't open is skipped. A pak that is
  itself wrong (not a pak, a bad directory, too many files) is fatal as in C,
  whatever its number and whether it is read whole or lazily.
- `vid_vsync` is 1; QuakeSpasm and Ironwail use 0.
- The number pad has QuakeSpasm's `KP_*` keys. While one is unbound, and always
  outside the game, it sends the key WinQuake gave it (the arrows, Enter, Ins,
  Del, `+ - * / 5`), as unbound pad buttons send keyboard keys.
- The built-in `default.cfg` leaves out three of Ironwail's lines:
  `scr_autoscale`, `contrast 1.2` (Icaro's default look is the unadjusted picture), and `bind F11 zoom_in`, because F11 is the
  browser's fullscreen key. It sets `gamma` to 1, not Ironwail's 0.95, as does
  Icaro's own game's.
