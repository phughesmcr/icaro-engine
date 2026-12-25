# QuakeC

Quake's scripting language: the two virtual machines that run it, the functions the
engine gives it, the extensions that mods ask for, and client QuakeC (CSQC).

Quake's rules aren't in the engine. Monsters, weapons, doors and scoring are
written in QuakeC, compiled to `progs.dat`, and run by a small interpreter in the
server (`pr_exec.c`); a mod is mostly a different `progs.dat`. QuakeC works on
entities, and asks the engine for anything else through about 80 numbered
functions, the builtins. DarkPlaces and FTE added hundreds more, and
`checkextension` so that a mod can ask which are there. Quakespasm-Spiked brought
many of them to QuakeSpasm.

In Quake, QuakeC runs only on the server, so a mod can't change the HUD or draw
anything of its own. FTE added a second program, `csprogs.dat`, which runs in the
client. Ironwail runs one for the HUD only; Quakespasm-Spiked lets it draw the whole
view, read input and receive its own entities.

Icaro runs both, with the aim that a program written for Quakespasm-Spiked works.
Because a player may have come by a link, it trusts a client program from a server
much less than those engines do.

## In the code

- `src/vm/`: the interpreter (`exec.ts`), reading a program (`progs_load.ts`)
  and loading it into a VM (`progs_init.ts`), entities (`edict.ts`,
  `edict_mem.ts`), their saved text (`edict_text.ts`), and `builtins/`, which
  both machines use. `builtins/extensions.ts` has the lists that
  `checkextension` answers from.
- `src/server/builtins/` and `src/server/qc_overrides.ts`: the server's builtins and
  hooks.
- `src/client/csqc/`: the client's. `program.ts` loads the program and calls it. It
  also has the builtins with no subject of their own (stats, keys, player and server
  keys, `localcmd`) and the trust checks of the builtins it hands on, such as
  `setproperty`'s. Each other file is one subject, such as `draw.ts` (2D drawing),
  `view.ts`, `entities.ts` or `font.ts`.
- `content/base/csqc/`: the HUD of Icaro's base, the program to copy.

## How it works

- **Programs.** Version 6, id's, and version 7 with FTE's instructions. A program is
  known by the checksum in its header: id's, FTE's or DarkPlaces'.
- **Two machines.** One set of code runs both. Each machine has its own memory,
  entities, strings and view of the world, and `prSwitchQCVM` picks the active one.
  In a page they are in different realms: the server's is in the Worker.
- **One unload.** What a machine holds is the `Qcvm`'s own: the program, its call
  stack, `memalloc` heap and threads, and what its builtins keep in
  `Qcvm.builtinState`, which is open files and the folder rule, searches, string
  buffers and hash tables (FTEQW's table 0 is kept when the server loads the next
  map's progs, and goes when the program unloads; a loaded save replaces it with the save's), and JSON trees. Handles and their caps (256 files, 16 searches) are per
  machine. `prClearProgs` is the one unload, as Ironwail's and Quakespasm-Spiked's
  `PR_ClearProgs` with `PR_ShutdownExtensions`: it saves open files as `fclose`
  does and frees the rest. `prLoadProgs`, a client program's unload, `hostError` and
  a server shutdown all call it, so a caller keeps no list of things to clear. The
  server's `Qcvm` is not replaced, since its builtin table and `prExtfields` are
  held once; it is reset in place.
- **Files on the server.** A server program has no folder of its own: each file it
  writes is held to 4 MiB, but its files have no total cap.
- **Entities.** All of a map's entities are in one flat block of memory
  ([perf](perf.md)).
- **Full and HUD-only programs.** A client program that is the very file the server
  named runs in full: it can draw the whole view and gets every hook. During an old demo,
  which names no file, any program does. Otherwise it draws only the HUD, as in Ironwail,
  so a player can't bring a program that steers a game the server didn't agree to. A
  HUD-only program can't read the view's origin and angles or the player's aim with
  `getproperty`, as in Quakespasm-Spiked, nor set the aim with `setproperty`, which
  Quakespasm-Spiked allows. The engine doesn't write the aim into its `view_angles`
  either, as in Quakespasm-Spiked and FTEQW, and `getinputstate` fills none of its
  `input_*` globals, as in FTEQW, though Quakespasm-Spiked does. A HUD may also be in
  `progs.dat` itself.
- **Where a client program comes from.** The player's own files, or the server. The
  server names the program it has by checksum and size, and a client that lacks it
  downloads it (8 MB at most) and checks both. The last 8 are kept.

### What a downloaded program may not do

The checksum proves that the file is the one the server named, not that the server is
honest. So a downloaded program:

- writes files only in a folder of its own, up to a limit;
- can't fetch a web address until the player allows it with
  `csqc_uri_allow <origin>`; the player's own may use the page's origin;
- can't change the `cl_download_csprogs` setting that let it in.

The bindings that any program makes with `setkeybind` lie on top of the player's, aren't
saved and go when the program does, and it can't take the keys for Escape, the console or
the menu.

In the game, `CSQC_InputEvent` sees an Escape press first, as in FTEQW, so a program can
close a screen of its own with it; returning true keeps the menu shut. It never sees
Shift+Escape, and a second Escape in a row, with no other key pressed between, always
opens the menu, so a program can't keep a player on touch or a gamepad out of it. One
program is offered every Escape, so that a menu of its own can open and close on it: the
`csprogs.dat` of the game the page was built for (the page's `icaro-game` meta), as the
site serves it. A program from a server or a room, one sent over the connection, one from
a game directory a link's `?game=` or an added pak names, or from a file the player
stored, keeps the rule above. The engine decides this from where the file was read
(`csprogsGameDir`), and nothing the program, a server or a link sets can change it. A
program that declines an Escape still gets the engine's menu, and Shift+Escape is always
the console's.

A program that holds the cursor (`setcursormode(TRUE)`) has a screen of its own up, so the
engine sends it no Escape of its own: not when the pointer lock is lost, which the
program's own request causes, and not when the page is hidden. Hiding a single-player
game over such a screen pauses it with `setpause` instead (so it can't unpause a game the
program had paused), with no menu of the engine's over the program's, and the pause the
page took ends in the frame after the player's first key, click, touch or gamepad press
after they come back, so the program has heard that input first. The page remembers what
the program last asked of `setpause` (a call that changed nothing too), and never takes a
pause when the program wants one, nor ends one then: a program that asks for its own
pause while the page's is on keeps it, and one that asks for none ends it. A pause the
player ends with the pause key makes a wish that contradicts it stale, and it is dropped,
as it is when the program unloads or the level changes. With `pausable 0` the server
refuses the page's pause as it does the program's, so the hidden game isn't paused.

`setpause(paused)` (#531, `DP_CSQC_SETPAUSE`) pauses or unpauses the game. Unlike the
`pause` command it sets the state, so asking twice, or for the state the game is in, does
nothing, and a program that opens a menu can't swap "menu open" and "paused" with a lost
or doubled command. It sends the `setpause <0|1>` command, so the server's rules apply
as to `pause`: a guest can't pause, `pausable 0` refuses, and a pause tells every client
(`svc_setpause`). It compares with the request not yet answered if there is one, else
with the client's state, which lags behind a request: so open, close and open again
before any answer sends 1, 0 and 1, and a state already asked for isn't asked again, so a
refusal isn't repeated each frame. The server's answer, a level change and the program
going end the request. A demo ignores it. A `pause` the player
types still toggles. DarkPlaces pauses a local game only and FTEQW sets an implicit
pause of its own; here a program on any server asks and the server decides.

### Clicks and taps

A program that is the server's own and has asked for the cursor (`setcursormode(TRUE)`)
is told of the mouse and of each finger alike, so a menu it draws, such as a shop, needs
no code for touch. `CSQC_InputEvent(type, x, y, device)` gets:

| Type | When | `x`, `y` |
| --- | --- | --- |
| `CSIE_MOUSEABS` (3) | the mouse moved, or a finger landed, moved or lifted | the place, in the units it draws in |
| `CSIE_KEYDOWN` (0) | a click, or a finger landed, after its place | `K_MOUSE1` (512), 0 |
| `CSIE_KEYUP` (1) | the button or the finger lifted | the same |

- `device` is 0 for the mouse, and 1 and up for the fingers.
- Return true for the press to keep the finger until it lifts. Otherwise the stick, the
  view or the button under it has it, and the program hears only of its release. So a game
  that always holds the cursor can leave the stick's side alone.
- The program comes before every touch button but the menu button, the row beside it
  (`screen_touch_min`) and an open weapon row. The buttons stay on the screen, so draw a
  menu clear of them, or have a tap on one act on what is drawn beneath.
- A finger the browser takes away, as for a system gesture, is a release like any other.
- FTEQW differs: it sends fingers whether or not the program asked for the cursor, and as
  `K_TOUCH` (600), `K_TOUCHSLIDE`, `K_TOUCHTAP` and `K_TOUCHLONG` (601 to 603). A program
  written for those needs `K_MOUSE1` too.

## Making a HUD

A program with `CSQC_DrawHud` and no `CSQC_UpdateView` draws over the engine's
picture of the world. Start from Icaro's own,
[hud.qc](../../content/base/csqc/hud.qc); `HUD_More` in it is the place for
ammo, keys or a score.

1. Copy `content/base/csqc/` and change it. `progs.src` names the output and
   the files; `defs.qc` declares the few globals and builtins the program uses.
2. Compile it in that folder with [FTEQCC](https://www.fteqcc.org/):
   `fteqcc -Tid -O1`. The first line of `defs.qc` turns off its warning Q208
   ("system defs not recognised"): a client program declares only the globals it
   uses, so the compiler's CRC check of the system defs never matches.
   In QuakeC `=` binds tighter than `&&` and `||`, and FTEQCC gives no
   warning: write `x = (a && b);`.
3. Put `csprogs.dat` in your game's folder or its pak, beside `progs.dat`. It
   is read when a level loads. A guest who has none, or another one, gets the
   host's over the connection.

To change the base game's own HUD, edit it in place and run `deno task base-qc`
([README](../../content/base/qc/README.md)).

The engine calls, if the program has them:

| Function | When |
| --- | --- |
| `CSQC_Init` | the program loads, at the start of every level: load pictures here |
| `CSQC_DrawHud(virtsize, showscores)` | each frame |
| `CSQC_DrawScores(virtsize, showscores)` | after it, and by itself when the level is over (`intermission` 1 or 2) |
| `CSQC_Parse_Damage(save, take, dir)` | the player was hurt; return `FALSE` to keep the engine's tint |

Everything is drawn in units, not pixels: `virtsize` is the screen's size in
them, about 560 by 260 on a phone on its side and 390 by 840 on one held
upright. `scr_sbarscale` changes it.

Declare any of these globals and the engine fills them in, in the same units,
before each drawing call (Icaro only):

| Global | What it is |
| --- | --- |
| `vector screen_safe_min, screen_safe_max` | the corners of the area that no notch, rounded corner or home bar hides |
| `vector screen_touch_min, screen_touch_max` | the corners of the row of touch buttons along the top; equal when there are none |
| `float screen_message_top` | the program sets it: the engine's messages start below it |

On a phone, thumbs cover the lower corners, so draw along the top.

`cl_nocsqc 1` turns client programs off. A program with an error is unloaded
and the console says why; the base game then shows its health as a line of text.

## Extensions and builtins

"Server" and "client" are the two machines; a mod's `progs.dat` is the server's. An
empty cell means that it doesn't apply there.

| Builtins | From | Server | Client |
| --- | --- | --- | --- |
| id's, and Ironwail's extensions | id, IW | done | done |
| Strings, cvars, maths, files (`FRIK_FILE`), memory | QSS | done | done |
| `spawnfunc_<classname>`, `.button3` to `.button8`, `.movement`, `EndFrame` | QSS, FTE | done | |
| `sleep`, `fork`, `abort`; a server save keeps the waiting threads of the same program ([saves](server.md#what-a-save-keeps-of-the-programs-own-data)) | FTE | done | done |
| `clientstat`, `globalstat` | IW, QSS, FTE | done | |
| `infokey`, `multicast` | QSS, FTE | done | missing |
| Reading a map's surfaces (`getsurface*`) | QSS, FTE | done | missing |
| Scripted particles, rain and snow | QSS, FTE | done | done |
| `tracebox`, `findfloat`, `findchain`, `findflags`, `copyentity`; the server's `tracebox` isn't lag compensated, unlike `traceline`, so a mod that uses it for hitscan or melee registers hits online differently (owner, 21 December 2026, to match QSS) | QSS, FTE | done | done |
| String buffers (`buf_*`), hash tables (`hash_*`), `json_*`; a server save keeps the buffers and tables, table 0 included, all of them, not only those a program flags as FTEQW does ([saves](server.md#what-a-save-keeps-of-the-programs-own-data)) | QSS, FTE | done | done |
| `whichpack`, `search_*`; renaming, copying and removing files | QSS, FTE | done | done |
| `te_*` effects, besides rain and snow | QSS, FTE | done | partial |
| `registercvar`, `checkbuiltin`, `builtin_find`, `digest_hex`, `calltimeofday` | QSS, FTE | done | done | the saved flag (`1<<5`, FTEQW's `CVAR_ARCHIVE`) keeps a player's own program's setting: see Keeping a setting. The other DarkPlaces flags (cheat `1<<4`, serverinfo `1<<8`, userinfo `1<<9`, nounsafeexpand `1<<11`) are ignored, without FTEQW's warning for an unknown one |
| `uri_get` and `uri_post` | FTE | missing | done |
| `instr`, `strtrim`, `crc16`, `uri_escape`, `bitshift` | QSS, FTE | done | done |
| `checkpvs`, `getmodelindex`, `stopsound` | QSS, FTE | done | done |
| `precache_model` and `precache_sound` during play (`DP_SV_PRECACHEANYTIME`): the name is numbered, and each client told with `svcdp_precache`, also one that joins later or loads a save; a file the server has yet to fetch loads when it arrives, and a full list refuses the name during play (a precache gives 0 and a warning, and `setmodel` with a name that isn't numbered gives model 0 and a warning) instead of ending the map; while the map loads both are still errors. A demo being recorded keeps only the lists it began with: a late model or sound is invisible or silent on playback | QSS, DP | done | |
| The `GameCommand` entry point | QSS | missing | done |
| Skeletons (`skel_*`) | FTE | missing | partial |
| `findradius_list`; its list lasts only until about 256 temporary strings later | FTE | done | missing |
| `isbackbuffered` | QSS, FTE | done | |
| `forceinfokey` | QSS, FTE | missing | missing |
| `addprogs` and `extern*`, which join several programs | FTE | missing | missing |
| `shaderforname`, `stuffcmdflags`, `pointcontentsmask`, a coloured `lightstyle` | FTE | missing | missing |
| `SOLID_PORTAL` and `camera_transform` ([Portals](#portals)) | FTE | partial | partial |
| Client traces that hit the server's entities, and `trace_networkentity` | QSS, DP, FTE | | done |

A client program's `traceline`, `tracebox` and `tracetoss` stop at the program's own
solid edicts and at what the server sent: brush entities such as doors and `func_wall`,
solid boxes such as monsters, and the other players who are alive, where they are drawn.
One of the server's sets `trace_ent` to `world`, as in QSS, DarkPlaces and FTEQW, and
`trace_networkentity`, if the program declares it, to its entity number (0 otherwise).
`MOVE_NOMONSTERS` still stops at a brush entity but passes boxes and players. The local
player is never hit, as in DarkPlaces, nor is the player being viewed, so a trace from
their origin isn't solid.

Also missing from the server:

- `traceline`'s extra flags and forms; it takes id's four arguments.
- `WritePicture` and the `SV_PausedTic` hook.
- `setpause` (#531, DarkPlaces and FTEQW have it in a server program too).
- `sv_gameplayfix_random` (IW): `random()` can return 0, which Ironwail's never does.

MenuQC, where a mod writes its own menus in `menu.dat` (QSS, FTE), is **not planned**:
it doesn't serve link-shared multiplayer web games (owner, 21 December 2026).

`checkextension` says yes only to a name whose every promise Icaro keeps, so it says no
to many that mostly work, such as `DP_QC_TOKENIZE_CONSOLE`. More of the client's names
(`FTE_CSQC_*`, `DP_CSQC_*`) wait for someone to check each one's whole promise.
`FTE_INFOBLOBS` would need an addition to the protocol.

`setattachment` (#443), `.tag_entity` and `.tag_index` work in the server's program and the
client's: the child's `origin` and `angles` are an offset from the parent's, and the client puts
it there ([client](client.md)). The tag name is not looked up, so `DP_GFX_QUAKE3MODELTAGS` is
not offered; the server's program needs the two fields declared (`.entity tag_entity;
.float tag_index;`).

### Keeping a setting

`registercvar("my_option", "1", 32)` makes a cvar whose value the player's
browser keeps: the third argument is DarkPlaces' saved flag (`1<<5`). The next
time the program registers the name, the cvar has the kept value, and
`reset my_option` brings back the `"1"` it registered. A value is kept per
game directory, when the player's own `cvar_set` or the console changes it.

- Only a program from the player's own files may do it: the server's program
  where a player is at the machine (single player, or hosting a room), and a
  client program loaded from the player's files. A client program downloaded from
  a server, and the server's program on a dedicated room (which has no settings
  of a player's), get an ordinary cvar that lives for the run, and read nothing.
- The name takes letters, digits, `_`, `.` and `-`, up to 64; any other name
  makes an unsaved cvar. Up to 64 saved cvars are alive at once, 256 values are
  kept in all, and a value over 1024 characters isn't kept.
- It is kept apart from the engine's cvars and the other settings (under keys of
  its own, not in `config.cfg`), so a name that an engine cvar takes later
  doesn't read it. A change a remote server's `stuffcmd` makes is never kept.
- A server in a Worker keeps the value in the page's settings, as it does a save.
  The Worker tells the page of the cvar, with its registered value, so the console
  reaches it and `reset` restores that value.
- A client program changes its own cvar with `cvar_set` only where the server is the
  player's own (single player, or a room they host). On someone else's server
  `cvar_set` goes through the same filter as a `stuffcmd` (Ironwail's rule), which
  refuses a cvar the server may not set, so the program's cvar is neither changed nor
  kept; the console still changes it.

### Portals

FTEQW's `SOLID_PORTAL` (21) and `.vector(vector org, vector ang) camera_transform`
make a pair of portals that players walk through and see through
([server](server.md), [netplay](netplay.md), [renderer](renderer.md)); the portal
game's `content/portal/qc/portal.qc` uses them ([games](games.md#the-portal-game)).
FTE names no extension for them, so `checkextension` has no entry. The server
calls `camera_transform` with `self` the portal, as FTE does. The client never
calls a client program's: it finds a pair, and turns by it, from entity state
alone, so a portal entity follows this contract (`src/sim/portal_pair.ts`,
`src/client/predict/portals.ts`):

- **The surface is the `SOLID_PORTAL` edict**, drawn with an oriented sprite
  (`SPR_ORIENTED`, type 3) in the plane of its `angles` and facing their forward,
  out of the surface. `origin` is the hole's centre on the surface: pitch -90 on a
  floor, 90 on a ceiling, 0 on a wall.
- **`skin` is the pair's key, 1 to 255:** both portals of a pair have it and no
  other oriented sprite does (the portal game uses the opener's entity number).
  The colour goes in `frame`. Skin 0 is an ordinary sprite; a portal with no
  partner draws as its sprite.
- **The transform is a half turn about the portal's up:** (f, r, u) in this
  portal's axes comes out at (-f, -r, u) in the partner's. `camera_transform`
  must do the same, or the view and the crossing disagree.
- **The hole** is square, its side `.impulse`, which isn't sent, so the sprite's
  frames, all one width (its `maxwidth`), times `scale` are the side exactly (128
  texels at scale 1 for 128). `mins`/`maxs` are the hole's square in the plane and
  8 units behind the face, axis-aligned; the client builds the same box from
  `origin` and `angles`. The hole must lie wholly on its surface: it cuts away all
  of the world in front of it, so one that ran past a wall's edge would cut what is
  there too.
- **Paired:** `SOLID_PORTAL` only while the partner is open, `SOLID_NOT` alone. The
  client treats a portal as solid only while its partner is in the same snapshot,
  which the server's PVS sends (a portal in the client's PVS adds its partner's,
  from 2 units in front of it).
- **Texels:** opaque ones show the far side, transparent ones (palette 255) the
  wall. Where no view is drawn the sprite is the flat fill.
- **Angles travel as 16 bits** (about 0.005°): faces at multiples of 90° are exact.
- **Never the player's `.owner`:** traces skip an entity's owner and what it owns,
  so the player couldn't use their own portals.
- A client program that adds portal entities itself keeps the model, `skin`,
  `origin` and `angles` as above.

## Client QuakeC

FTEQW is the [reference](README.md#the-reference-and-010). The first goal was every
hook, field and builtin of Quakespasm-Spiked, with FTE's and DarkPlaces' where it has
none, and most of that is built. Arcane Dimensions' program runs in
full and draws its own view.

| Area | Status | Not there yet |
| --- | --- | --- |
| HUD, console, print, damage and key hooks | done | `keynumtostring_omgwtf`, the `_menu` forms, the `vid_conwidth` and `vid_conheight` variables |
| Drawing the view (`CSQC_UpdateView`), up to four views a frame | partial | a skyroom outside what the server sends shows nothing; only the first view in VR |
| Its own entities and models | partial | `RF_DEPTHHACK`, `RF_ADDITIVE`, `RF_USEAXIS`, `RF_NOSHADOW`; tags (`gettagindex`, `gettaginfo`, `rotatevectorsbytag`); `pushmove`, `getlight`, `frameforname`, `loadfromdata`; colliding with the server's entities |
| Entities the server sends it (`SendEntity`, `CSQC_Ent_Update`), and messages both ways | done | `CSQC_Event`, and `F`, `I` and `U` in `sendevent` |
| Watching the engine's entities (`deltalisten`, `getentity`) | partial | solidity, speed, glow and tags; `RSES_NOLIGHTS` is ignored (FTEQW never reads it) |
| Sound, lights and particles | partial | DarkPlaces' particle spawner, `adddecal`, `boxparticles`, `getsoundtime`, `getchannellevel`, `soundupdate`, `getsoundindex`, `soundnameforindex`, `particleeffectquery`, `effect`, and `te_*` such as `te_blood`, `te_explosionrgb`, `te_bloodshower` and `te_particlecube` |
| Input and player movement | partial | `getmousepos`, `setmousepos`, `input_cursor_*`, `input_clienttime`, gyro and VR input, the `pmove_*` and `movevar_*` variables, rumble |
| Polygons, lines and turned pictures | partial | repeating textures, `addtrisoup_simple`, DarkPlaces' guess between 2D and 3D |
| Drawing into textures | partial | 2D, depth (`VF_RT_DEPTH`), more colours, `VF_RT_SOURCECOLOUR`, `VF_RT_RIPPLE`, cube maps, `r_uploadimage`, `r_readimage`, VR |
| Fonts (`loadfont`) | partial | `scale=`, `outline=`, `blur=`, `voffset=`, `drawfontscale`, font maps, the system's fonts |
| Custom skins, and light for an entity | partial | `compose`, `geomset`, `qwskin`, `h2class`, models of several surfaces, the light's direction |
| Skeletons | partial | ragdolls, `skel_mmap`, the `_ptr` forms, so `FTE_CSQC_SKELETONOBJECTS` isn't offered |
| `sendpacket` to the server | done | it goes over the game's connection, to that server only |

Limits: 16,384 vertices of a program's own shapes in a scene, 32 of its lights drawn at
once, textures to draw into of up to 2048 pixels a side, 32 font slots, web replies of 1 MB
with 32 requests waiting (`pr_enable_uriget 0` blocks all), and `sendpacket` of 1,023
bytes, 10 a second.

`CSIE_PASTE` isn't built, because FTEQW's client programs never get it either.

## In flight and planned

Nothing is in flight. Not planned until a mod needs them: FTE's editor, physics, shader
scripts and debugger. `js_run_script` is refused.

## Open issues

- `SendEntity` and `CSQC_Ent_Update` have run one published mod, FTE's `csqctest`: its
  players, monsters, rockets and nails are sent, change and are removed in a local
  game, and a guest in a browser-hosted room gets them too, with the rockets' and
  nails' removals (21 December 2026, two Chromium tabs on one machine).
- A client program's `trailparticles("tr_rocket")` and `pointparticles("te_explosion")`
  draw nothing unless `r_particledesc` names a script that has them, as in
  Quakespasm-Spiked. This is why `csqctest`'s rockets have no trail.
- `VF_VRBASEORIENTATION` hasn't been tried on a headset. (unchecked)
- Portals in client QuakeC: the client turns a crossing by the [contract](#portals)'s
  half turn, never by a client program's `camera_transform` (FTE's `csqc_world`
  calls it), and a program's own `runplayerphysics` lists no portals, so it predicts
  no crossing. No client program has added portal entities itself
  (`CSQC_Ent_Update`). The portal game has no client program of its own, so no
  crosshair shows which portals are open.

## Decisions

- Builtin 80 is `infokey`, as in Quakespasm-Spiked and FTEQW. Ironwail gives 79 and 80
  to two of the rerelease's, which Icaro finds by name.
- `ftos` and `vtos` print as FTEQW's do; `pr_brokenfloatconvert 1` brings back id's
  `%5.1f`.
- A loop is stopped as "runaway" after Quakespasm-Spiked's limit of 268 million
  instructions; id's is 100,000.
- A broken `progs.dat`, or a bad entity or field number, ends the game with an error the
  player can recover from; id's quits.
- `remove` refuses the world and players, as FTEQW's does.
- `traceline` takes a position that isn't a number as 0, and `lightstyle` ignores a
  style past 255 (Quakespasm-Spiked takes 1024; id and QuakeSpasm 64). Demos keep 64.
- Custom stats (`clientstat`, `globalstat`) go up to 255. In a game over Icaro's base, 32
  to 63 are the base's and 64 to 255 the game's own. Giving a number that is in use a
  second field or global replaces the first, as in Ironwail and Quakespasm-Spiked, but
  with a console warning.
- `clientstat` refuses strings, as Ironwail and Quakespasm-Spiked do, though Arcane Dimensions asks for
  them.
- A page fetches sounds, music, maps and most pictures only when something needs them,
  and a builtin can't wait for a fetch. `fopen` and `search_fopen` open such a file all the
  same, so a program can use them to ask whether it exists, and `fsize` knows its size.
  The first read starts the fetch: until it is done `fgets` and `fread` give nothing, and
  `buf_loadfile` and `fcopy` fail, each with a console warning, so try again in a later
  frame. `whichpack` also says whether a file exists, and opens nothing. The headless
  tools and servers read every file at once, so only a browser shows this.
- A `cmd` that a client program sends while joining waits until the player is in the
  game. Quakespasm-Spiked sends it at once, and Arcane Dimensions' is lost.
- Temporary strings share a ring of buffers, as in QuakeSpasm, so a mod that keeps one
  too long finds another's text in it.
- A `csprogs.dat` is used only with the game module it came with. So content that names its
  own module (`icaro-module.txt`) over Icaro's base doesn't get the base's HUD, and a game
  folder that names none does.
- The `screen_*` globals are found by name and can't be read with `getproperty`, so they
  need no number that another engine might use.
- `intermission` and `intermission_time` are set before every drawing call, so that
  `CSQC_DrawHud` can tell a cutscene (3) from play.
- A client program's key hook also gets the character that a key types, as in FTEQW.
- A mod may move its players itself. `SV_RunClientCommand` runs for each step, after
  `PlayerPreThink`; the client predicts an ordinary walk, not what the mod's function
  does. `SV_PlayerPhysics` replaces the engine's movement and isn't predicted; `pr_no_playerphysics 1` skips
  it. The server doesn't fill in `input_weapon`, `input_cursor_*`, `input_clienttime` or
  `input_lightlevel`. The rest is on [server](server.md).

## Design notes

The full design of client QuakeC, with a reason for each of the three engines' symbols,
is in git: see [deleted documents](../README.md#deleted-documents).
