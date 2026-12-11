# Fidelity audit, December 2026

A check of `archive/engine-by-area.md` against the code and of ported behaviour against
its reference, area by area. Snapshot of `dev` at `ed534fa` (2026-12-10);
the doc's paths and every function named below were checked again at
`de1dcb7`.
Nothing here is fixed yet; each finding is a candidate PR.

References, shallow clones:

- id `id-Software/Quake` `bf4ac42` (`WinQuake/`, `QW/`)
- QuakeSpasm `sezero/quakespasm` `13f16f2`
- Ironwail `andrei-drexler/ironwail` `d5979e2`
- Quakespasm-Spiked `Shpoike/Quakespasm` `qsrebase` `4c0c55f`
- FTEQW `fte-team/fteqw` `f09ac7c` (`engine/`; build flags are those of the
  default `config_fteqw.h`)

Each finding is judged against its layer's reference (AGENTS.md, Compatibility
and fidelity): id for vanilla behaviour, QuakeSpasm then Ironwail for the
community standard (protocols 666/999, BSP2, raised limits), Ironwail for the
2021 rerelease, Quakespasm-Spiked for QC extensions, with FTEQW as a further
fallback. Where `src/` follows id and QuakeSpasm or Ironwail differ, and
nothing settles which layer the behaviour belongs to, the item is under
[Decisions](#decisions), not ranked as a bug.

## Method

Six readers took one or more areas each: Console, Sound and Model; Client;
Server; QuakeC and Net; Renderer; Platform. Each checked every row of its
areas in `archive/engine-by-area.md` (files, functions, status) and fixed the wrong
ones in the same PR as this file, then spot-checked the ported behaviour that
players or content see: cvars and their defaults and flags, commands, QuakeC
builtins, protocol fields, physics, and message and file formats. A seventh
reader tried to refute every content-breaking finding by reading both sides
again.

A second pass repeated the audit against Quakespasm-Spiked (QSS) and FTEQW
(FTE), with six more readers. One put the five Decisions side by side across
id, QuakeSpasm, Ironwail, QSS, FTE and `src/`. Two gave QSS and FTE verdicts
on every content-breaking and visible finding and on every cosmetic row.
Three looked for new gaps that QSS or FTE expose: in QuakeC; in net, server
and client parsing; and in the renderer, models, filesystem, console and
sound. The QuakeC reader also listed the builtin calls, field writes and
`checkextension` strings of the mods' `progs.dat` files in the data folder
(Arcane Dimensions 1.80, Copper 1.30, Quoth 2, the rerelease's) with a
throwaway parser. The results are in each finding's **QSS / FTEQW** bullet,
in [Second pass](#second-pass-gaps-quakespasm-spiked-and-fteqw-expose) and in
[Decisions](#decisions).

Confidence: **read** means the reader read both the `src/` code and the C;
**inferred** means one side, or the effect on real content, was reasoned
rather than read or run. Nothing was run in a browser or against real mod
content; the second pass read mods' compiled QuakeC, not their play.

Ranking: content-breaking first (a map, mod, demo, save or protocol stops
working or plays wrong), then visible differences (a player sees or feels
them), then cosmetic ones (console text, rare cases, maintainers only). Within
a tier, wider reach and smaller size come first. Size: **S** is a small,
local change with a test; **M** touches several functions or a format; **L**
is a feature.

## What the second pass changed

Rank changes (IDs kept; each tier lists its entries in the new order):

- **B1:** first to fourth: FTE's `World_Move` does what `src/` does. B2 and
  B3 move up to first and second.
- **B4:** fourth to third: Ironwail, QSS and FTE all load past QuakeSpasm's
  limits, and QSS warns instead of stopping.
- **V1:** split. The dropped linear motion stays first; the extension gate is
  now [D9](#d9-rotating-pushers-without-the-extension).
- **V7:** seventh to fourth; **V6:** sixth to fifth. All four later engines
  agree against `src/`.
- **V10:** tenth to seventh: Ironwail, QSS and FTE all toss movetype 11.
- **V4:** fourth to ninth: FTE keeps id's 40-byte level name.
- **V9:** to cosmetic (C26): rare, and FTE agrees only through a flag it
  never sets. V7's Ironwail-only names also go to cosmetic (C25).
- **C1:** the format question is now [D8](#d8-ftos-and-vtos-number-format).
  **C2:** narrowed to `OP_MUL_V` and `walkmove`.

Corrections to the first pass:

- **D4:** `PF_setmodel` is not the same in all engines (QuakeSpasm and
  Ironwail differ by model type; QSS and FTE gate on a cvar).
- **B3:** all four later engines read 0xFF as a character on every protocol,
  15 included, so the reader need not depend on the protocol.
- **V7:** Ironwail comments out `JOY_BACK` and `JOY_START`; off the list.
- **V8:** QSS and FTE also skip an unchanged name's broadcast; that part is
  dropped.
- **V10:** `src/`'s comment credits FTE for not moving movetype 11; FTE
  tosses it.

Decisions: D1 to D5 now cover all five engines, each standalone and without a
recommendation; D6 to D9 are new, and D10 (`checkextension` answers) moved
there from N14. The user decided D1 to D10 on 2026-12-10 (see the table at the
top of [Decisions](#decisions)). The second pass also found
43 gaps, N1 to N43, most of them QSS and FTE extensions rather than
regressions.

## Content-breaking

<a id="b2-nehahras-u_trans-is-not-read-on-protocol-15"></a>
### B2. Nehahra's `U_TRANS` is not read on protocol 15 **Fixed (#817)**

- **Where:** Client. `src/core/client/cl_parse.ts` `CL_ParseUpdate`.
  Reference: `QuakeSpasm Quake/cl_parse.c` and Ironwail `CL_ParseUpdate`
  (`if (bits & U_TRANS)`: two floats, a third when the first is 2, then
  `ent->alpha = ENTALPHA_ENCODE(b)`).
- **Differs:** `src/` reads the `U_MOREBITS` byte, so bit 15 can be set, but
  never tests it; the two or three floats are then parsed as the next fields
  and the message goes illegible.
- **Who notices:** anyone playing a Nehahra demo or stream; the demo errors
  out. Whether Nehahra also needs svc 37 and 40 to 44 under protocol 15
  (which the protocol-15 reader refuses by a documented choice) was not
  checked. The second pass found that QSS reads them on any protocol, and
  that QSS also reads Nehahra's svcs 35 and 36 and temp entities 16 and 17
  ([N2](#n2-nehahras-svcs-35-and-36-and-37-to-44-on-protocol-15),
  [N3](#n3-temp-entities-past-ids-0-to-13-stop-the-demo)), so a Nehahra demo
  can also stop at any of those. No doc mentions Nehahra.
- **QSS / FTEQW:** QSS matches QuakeSpasm: `Quake/cl_parse.c`
  `CL_ParseUpdate` reads `U_TRANS` on protocol 15 (and BJP3), with a one-time
  "assuming Nehahra protocol" warning. FTE does something else:
  `engine/client/cl_ents.c` `CLNQ_ParseEntity` reads bit 15 as `U_TRANS` only
  when `cls.protocol_nq == CPNQ_NEHAHRA` (or BJP), which
  `engine/client/cl_parse.c` `CLNQ_ParseProtoVersion` sets for protocol 250
  or, under `HAVE_LEGACY` (on by default), for protocol-15 demo playback in
  the `nehahra` game directory. Elsewhere bit 15 is `DPU_EXTEND1`, so a
  Nehahra stream outside that directory misparses in FTE too.
- **Second pass:** first, because B1 drops; no change of its own. FTE's
  game-directory gate is a narrower precedent; QuakeSpasm's unconditional
  read is the layer's reference.
- **Size:** S for `U_TRANS`. **Confidence:** read, and confirmed by the refute
  pass.

### B3. `MSG_ReadString` ends a string at byte 0xFF on protocols 666 and 999 **Fixed (#810)**

- **Where:** Net. `src/core/common/msg.ts` `MSG_ReadString`. Reference:
  `WinQuake/common.c` `MSG_ReadString` (signed `MSG_ReadChar`, so 0xFF is -1
  and stops it); `QuakeSpasm Quake/common.c` and Ironwail (`MSG_ReadByte`, so
  0xFF is a character).
- **Differs:** `src/` follows id on every protocol. A QuakeSpasm or Ironwail
  demo whose print, centerprint, name, stufftext or lightstyle string holds
  Quake character 255 is cut there, and the rest of the string is parsed as
  messages (desync or `Host_Error`). `fteqw-review-2026-12.md` (Differences
  that need no change) judged this harmless because the server never sends
  0xFF, but `MSG_WriteString` writes QuakeC bytes unfiltered, so Icaro's own
  server can send it too.
- **Who notices:** players of 666 and 999 demos, or of mods whose text uses
  character 255. Rare.
- **QSS / FTEQW:** both read 0xFF as a character on every protocol, 15
  included. QSS `Quake/common.c` `MSG_ReadString` uses `MSG_ReadByte`. FTE
  `engine/common/common.c` `MSG_ReadString` calls the signed `MSG_ReadChar`
  but stops only on a bad read or 0. FTE's server strips 0xFF from player
  names (`engine/server/sv_main.c` `SV_FixupName`) for older clients.
- **Second pass:** second, because B1 drops. Of the five engines only id's
  client stops at 0xFF, so the fix can read it as a character on every
  protocol instead of choosing the reader by protocol.
- **Size:** S. **Confidence:** read.

### B4. Alias models past QuakeSpasm's limits stop the game; Ironwail loads them **Fixed (#813)**

- **Where:** Model. `src/core/model/mod_alias.ts` `Mod_LoadAliasModel`;
  limits in `src/core/model/mod_types.ts`. Reference: Ironwail
  `Quake/gl_model.c` `Mod_LoadAliasModel`, `Quake/gl_model.h`.
- **Differs:** `src/` has QuakeSpasm's `MAXALIASVERTS` 2400 and
  `MAXALIASTRIS` 4096 and calls `Sys_Error` past them, as QuakeSpasm does.
  Ironwail allows 0x7fff vertices and only warns past 4096 triangles (under
  `developer` or map checks). `mod_types.ts` comments the QuakeSpasm limits as
  a deviation from GLQuake, not from Ironwail.
- **Who notices:** players of mods made for Ironwail with dense `.mdl` files.
  The rerelease's own models fit (`archive/rerelease-gaps.md`); no failing
  content was found.
- **QSS / FTEQW:** both go further than Ironwail. QSS `Quake/gl_model.h`
  `MAXALIASVERTS 65536` and `MAXALIASFRAMES 1024`; `Quake/gl_model.c`
  `Mod_LoadAliasModel` warns and marks the model `mod_ext_invalid` past 65536
  vertices (no `Sys_Error`), has no fixed triangle cap, and clamps frames past
  1024 with a warning. FTE `engine/common/com_mesh.c` `Mod_LoadQ1Model`
  rejects only counts below 1 (3 for vertices), without a fatal error, and
  sizes every array from the file; its practical bound is the 16-bit index
  (`VERTEXINDEXBYTES 2`). Ironwail past 0x7fff, and whether FTE checks the
  seam-split vertex count against its index type, were not read.
- **Second pass:** fourth to third. Ironwail, QSS and FTE all load what `src/`
  refuses, and QSS's warning and invalid model would stop the game ending
  even before `gl_mesh.ts`'s buffers are made dynamic. Still below B2 and B3:
  no failing content is known.
- **Size:** M (`gl_mesh.ts` sizes its buffers from `MAXALIASTRIS`).
  **Confidence:** read, and confirmed by the refute pass.

### B1. `traceline` that ignores `world` still hits entities with no owner **Fixed (#823)**

- **Where:** Server. `src/core/server/world.ts` `SV_ClipToLinks` (and the
  same test in `SV_ClipToLagged`). Reference: `WinQuake/world.c`
  `SV_ClipToLinks`; QuakeSpasm and Ironwail `Quake/world.c` the same.
- **Differs:** C skips a touched entity when
  `PROG_TO_EDICT(touch->v.owner) == clip->passedict`, with no zero test. When
  the ignore entity is `world`, an owner of 0 is `world`, so C skips every
  entity with no owner (doors, monsters, players): the trace sees the world
  and owned entities only. `src/` adds `touch_owner !== 0 &&`, so the same
  trace hits them. `PF_traceline` passes `world` through unchanged. Traces
  that ignore `self` or another entity match C. The guard came from
  three-quake, and no comment or doc marks it as a deviation; FTE does the
  same (below).
- **Who notices:** any progs that calls `traceline(a, b, nomonsters, world)`:
  `trace_ent` and `trace_fraction` differ whenever an unowned entity is in the
  way. Which shipped mods do this is inferred.
- **QSS / FTEQW:** QSS matches id (`Quake/world.c` `SV_ClipToLinks`, no zero
  test; `SV_Move` keeps `passedict`). FTE matches `src/`:
  `engine/server/world.c` `World_Move` sets
  `clip.passedict = (passedict!=w->edicts)?passedict:NULL;`, so
  `World_ClipToLinks` skips its owner tests (and its "points never interact"
  test) and hits unowned entities. No cvar or build flag gates it.
- **Second pass:** first to fourth. Still a deviation from id, QuakeSpasm,
  Ironwail and QSS, but FTE does the same by a deliberate assignment, so a mod
  tested only on FTE already gets `src/`'s result. A fix's comment should say
  that FTE differs.
- **Size:** S. **Confidence:** read, and confirmed by the refute pass.

### B5. Quake 64 BSPs don't load (known) **Fixed (#820)**

- **Where:** Model. `src/core/model/mod_brush.ts` `parseBspFormat`.
  Reference: `QuakeSpasm Quake/gl_model.c` `Mod_LoadBrushModel`
  (`BSPVERSION_QUAKE64`, with 16-bit RGB lightmaps); Ironwail has no Q64 code.
- **Differs:** `src/` accepts BSP29, 2PSB and BSP2 only and calls `Sys_Error`
  on `Q64 `. Already recorded in `compat-standard.md` (finding 7 and its
  matrix: QuakeSpasm yes, Ironwail no); `archive/engine-by-area.md` has no row for it.
- **Who notices:** players loading Quake 64 map ports.
- **QSS / FTEQW:** both match QuakeSpasm. QSS `Quake/gl_model.c`
  `Mod_LoadBrushModel` (`case BSPVERSION_QUAKE64`, with Q64 paths in
  `Mod_LoadTextures` and `Mod_LoadLighting`). FTE `engine/gl/gl_model.c`
  `Mod_LoadBrushModel` (`sb_quake64`, 16-bit lightmaps, `q64miptex_t`), under
  `Q1BSPS`, on by default. Ironwail is the only later engine without it.
- **Size:** M. **Confidence:** read.

### B6. QuakeC that writes static entities or sounds byte by byte misparses when Icaro hosts (known) **Fixed (#880)**

- **Where:** Net and QuakeC. `src/core/common/protocol_defs.ts`
  (`PROTOCOL_ICARO`), `src/core/server/pr_cmds.ts` `PF_WriteByte` to
  `PF_WriteEntity`. Reference: `WinQuake/protocol.h`; QuakeSpasm keeps id's
  layout for these and adds `svc_spawnstatic2` and `svc_spawnstaticsound2`.
- **Differs:** `PROTOCOL_ICARO` widens `svc_spawnstatic`,
  `svc_spawnstaticsound` and `svc_spawnbaseline` in place, and Icaro's server
  always speaks it. Protocols 15, 666 and 999 keep the old layouts, so demos
  and other servers are unaffected. Recorded in `compat-standard.md`, which
  found no such writes in Arcane Dimensions or progs_dump.
- **Who notices:** players of a mod that hand-builds these messages; none
  known.
- **QSS / FTEQW:** both match QuakeSpasm: id's layout under the old svc
  numbers, new numbers for wider fields. QSS `Quake/sv_main.c`
  `MSG_WriteStaticOrBaseLine` (`svcfte_spawnstatic2`, `svcdp_spawnstatic2`,
  `svc_spawnstatic2`) and `Quake/cl_parse.c` `CL_ParseStatic(1)` on every
  protocol. FTE `engine/server/sv_user.c` `SV_SendClientPrespawnInfo`
  (`svcfte_spawnstatic2`); `engine/server/net_preparse.c` `NPP_NQWriteByte`
  passes QC bytes unchanged to NQ clients (what QW clients get was not read).
  FTE's one in-place widening is for BJP3 clients, a third-party layout.
- **Size:** M. **Confidence:** read for the layouts; the content is inferred.

## Visible

<a id="v1-a-rotating-movetype_push-drops-its-linear-motion"></a>
### V1. A rotating MOVETYPE_PUSH drops its linear motion **Fixed (#860)**

- **Where:** Server. `src/core/server/sv_phys.ts` `SV_Physics_Pusher`,
  `SV_PushRotate`. Reference: `WinQuake/sv_phys.c` `SV_Physics_Pusher` (the
  rotate path is `#ifdef QUAKE2`); `Quakespasm-Spiked Quake/sv_phys.c`
  `SV_PushMove`.
- **Differs:** `src/`'s `SV_PushRotate` moves angles only, so a pusher with
  both `avelocity` and `velocity` turns but doesn't travel. Every engine that
  rotates pushers moves them too. The first pass also counted rotation
  without `DP_SV_ROTATINGBMODEL` here; that part is now Decision
  [D9](#d9-rotating-pushers-without-the-extension).
- **Who notices:** DP-style movers that rotate and move. Which shipped mods
  do this is inferred.
- **QSS / FTEQW:** both move and turn in the same step. QSS
  `Quake/sv_phys.c` `SV_PushMoveAngles` computes `move` from `velocity` and
  `amove` from `avelocity`. FTE `engine/server/sv_phys.c` `WPhys_PushAngles`
  adds `move` to `origin` and `amove` to `angles`.
- **Second pass:** split from the gate, and stays first: `src/` is alone and
  the fix is local.
- **Size:** M in the first pass, for both parts; the linear motion alone is
  local. **Confidence:** read.

### V2. The deathmatch scoreboard's title and rows are offset differently **Fixed (#812)**

- **Where:** Client (HUD). `src/games/quake/sbar.ts`
  `Sbar_DeathmatchOverlay`. Reference: `WinQuake/sbar.c`
  `Sbar_DeathmatchOverlay` with `WinQuake/menu.c` `M_DrawPic`; Ironwail
  `Quake/sbar.c`.
- **Differs:** `src/` draws `gfx/ranking.lmp` at
  `8 + ((vid.height - 200) >> 1)` but the rows at `y = 40` with no offset.
  id's `M_DrawPic` offsets x only, and Ironwail draws both on one canvas. On a
  virtual screen taller than 200 the title moves down onto or below the rows.
- **Who notices:** every deathmatch player holding Tab, and at deathmatch
  intermission. Not checked in a browser.
- **QSS / FTEQW:** QSS matches QuakeSpasm and Ironwail (`Quake/sbar.c`
  `Sbar_DeathmatchOverlay`: `CANVAS_MENU`, title at y 8 and rows from y 40 on
  one canvas). FTE draws a QW-style table (`engine/client/sbar.c`
  `Sbar_DeathmatchOverlay`) but the title and rows share one origin, so it
  agrees on the point at issue.
- **Size:** S. **Confidence:** read.

### V3. Water opacity, shadows and r_novis are not saved **Fixed (#822)**

- **Where:** Renderer. `src/render/glquake.ts` `r_wateralpha`, `r_shadows`,
  `r_novis`. Reference: `QuakeSpasm Quake/gl_rmain.c` (all three
  `CVAR_ARCHIVE`); Ironwail `Quake/gl_rmain.c` (`r_wateralpha`, `r_novis`).
- **Differs:** `src/` declares them without `archive: true`, so the cvar
  registry never stores them. The advanced menu offers Water opacity and
  Shadows, and its comment says the change is saved.
- **Who notices:** anyone who sets either in the menu; it resets on reload.
- **QSS / FTEQW:** both match QuakeSpasm. QSS `Quake/gl_rmain.c`: all three
  `CVAR_ARCHIVE`. FTE `engine/client/renderer.c`: `r_novis`, `r_shadows` and
  `r_wateralpha` (`CVAR_ARCHIVE | CVAR_SHADERSYSTEM`) archived.
- **Size:** S. **Confidence:** read.

### V7. Key names from QuakeSpasm and Ironwail configs are rejected **Fixed (#869)**, `DPAD_*` **Fixed (#906)**

- **Where:** Client and Platform (keys). `src/core/keys/key_tables.ts`
  `keynames`. Reference: `QuakeSpasm Quake/keys.c` and Ironwail `Quake/keys.c`
  `keynames`.
- **Differs:** `src/` lacks `BACKQUOTE` and `TILDE` (QuakeSpasm's read
  aliases for the console keys), `COMMAND`, and Ironwail's `CAPSLOCK`,
  `NUMLOCK`, `SCROLLLOCK`, `*_ALT`, `MISC1`, `PADDLE1`-`4` and `TOUCHPAD`. A
  `bind BACKQUOTE ...` line prints "isn't a valid key". `KP_*` and `DPAD_*`
  are absent by a documented choice (`in_web.ts`: the numpad maps to the
  shared key codes, as WinQuake's `scantokey` does). Ironwail comments out
  `JOY_BACK` and `JOY_START` in its own `keynames` ("we don't expose the key
  names in order to avoid having the player bind them"), so they are not
  names to add.
- **Who notices:** players pasting a QuakeSpasm or Ironwail `config.cfg`.
- **QSS / FTEQW:** QSS matches QuakeSpasm (`Quake/keys.c` `keynames`:
  `COMMAND`, `BACKQUOTE`, `TILDE`, `KP_*`, QuakeSpasm's pad names; none of
  Ironwail's extras). FTE has a superset of QuakeSpasm's aliases
  (`engine/client/keys.c` `keynames`: `TILDE`, `BACKQUOTE`, `COMMAND`,
  `CAPSLOCK`, `SCROLLLOCK`, `NUMLOCK`, a "quakespasm compat" pad block, its
  own `GP_*` names) and none of Ironwail's unprefixed `PADDLE1`, `TOUCHPAD`,
  `MISC1` or `*_ALT`.
- **Second pass:** seventh to fourth, for the aliases (`BACKQUOTE`, `TILDE`,
  `COMMAND`): QuakeSpasm, Ironwail, QSS and FTE all accept them, and any
  pasted QuakeSpasm config hits them. `CAPSLOCK`, `SCROLLLOCK` and `NUMLOCK`
  are in Ironwail and FTE, so they stay here. The Ironwail-only names
  (`*_ALT`, `MISC1`, `PADDLE1`-`4`, `TOUCHPAD`) are in neither QSS nor FTE:
  settled as cosmetic row C25.
- **Size:** S for the aliases, M for gamepad names that need new key codes.
  **Confidence:** read.

### V6. `record` while connected is refused **Fixed (#863)**

- **Where:** Client. `src/core/client/cl_demo.ts` `CL_Record_f`. Reference:
  `QuakeSpasm Quake/cl_demo.c` `CL_Record_f` (id's refusal is `#if 0`; it
  writes serverinfo, precaches, statics, baselines and signon to start the
  demo mid-game), Ironwail the same.
- **Differs:** `src/` prints "Can not record - already connected to server";
  QuakeSpasm and Ironwail start recording from the current point. The
  `demoplayback`/`demorecording` guards at the top are missing too.
- **Who notices:** anyone typing `record name` in a game, a common habit in
  source ports.
- **QSS / FTEQW:** both record mid-game. QSS `Quake/cl_demo.c` `CL_Record_f`
  (`CL_Record_Serverdata`, `CL_Record_Prespawn`, `CL_Record_Spawn`; protocols
  15, 666, 999 and BJP3; with both guards). FTE `engine/client/cl_demo.c`
  `CL_Record_f` (NQ through `CLNQ_WriteServerData` and
  `CL_Record_ParticlesStaticsBaselines`; refuses only protocols it can't
  rebuild).
- **Second pass:** sixth to fifth: QuakeSpasm, Ironwail, QSS and FTE all
  record mid-game, so `src/` is alone.
- **Size:** M. **Confidence:** read.

### V5. The save and load menus have 12 slots, not 20 **Fixed (#819)**

- **Where:** Client (menu). `src/games/shared/menu/menu_save.ts`
  `MAX_SAVEGAMES`. Reference: `QuakeSpasm Quake/menu.c` and Ironwail
  `MAX_SAVEGAMES 20` ("johnfitz -- increased from 12").
- **Differs:** `src/` has id's 12; saves `s12` to `s19` don't show in the
  menu, though `load` at the console still reads them.
- **Who notices:** players bringing QuakeSpasm saves or wanting more slots.
- **QSS / FTEQW:** QSS matches QuakeSpasm (`Quake/menu.c`
  `MAX_SAVEGAMES 20`). FTE shows a superset (`engine/client/m_single.c`
  `SAVECOUNT_STANDARD 20`, `s0` to `s19`, plus three autosaves and a
  quicksave).
- **Size:** S. **Confidence:** read.

<a id="v10-a-player-edict-with-movetype-11-doesnt-move"></a>
### V10. A player edict with movetype 11 doesn't move **Fixed (#828)**

- **Where:** Server. `src/core/server/sv_phys.ts` `SV_Physics_Client`.
  Reference: Ironwail `Quake/sv_phys.c` `SV_Physics_Client`
  (`case MOVETYPE_GIB: SV_Physics_Toss`).
- **Differs:** `src/` puts 11 with the unknown movetypes that don't move this
  frame; Ironwail, the rerelease reference, tosses it. Non-client entities
  with 11 already match Ironwail. `src/`'s comment cites "FTEQW
  WPhys_RunEntity" for not moving `ANGLENOCLIP`, `ANGLECLIP`, `STEP`, `PUSH`,
  `FLYMISSILE`, `BOUNCEMISSILE` (11) and `FOLLOW` clients, but FTE's switch
  moves six of those; its no-move `default:` covers only `ANGLECLIP` and
  values it lacks.
- **Who notices:** only if rerelease QC sets movetype 11 on a player (as the
  gib after death may); not checked in the rerelease QC.
- **QSS / FTEQW:** both toss it. QSS `Quake/sv_phys.c` `SV_Physics_Client`
  (`MOVETYPE_EXT_BOUNCEMISSILE` with `SV_Physics_Toss`, which treats it as
  bounce for rerelease progs). FTE `engine/server/sv_phys.c`
  `WPhys_RunEntity` sends `MOVETYPE_BOUNCEMISSILE` to `WPhys_Physics_Toss`
  under NQ physics (`sv_nqplayerphysics` default `auto`, NQ physics for NQ
  progs except a listen server with more than one slot); under QW physics
  `SV_PMTypeForClient` maps it to `PM_NORMAL` and pmove moves the player.
- **Second pass:** tenth to seventh; Ironwail, QSS and FTE (NQ physics) all
  move such a player, so `src/` is alone. Confidence for the engines rises
  from inferred to read; the rerelease QC is still unchecked.
- **Size:** S. **Confidence:** read for the engines; the content is
  inferred.

### V8. Player names lose Quake's high-bit characters **Fixed (#840)**

- **Where:** Server. `src/core/host/host_cmd.ts` `Host_Name_f`. Reference:
  `WinQuake/host_cmd.c` `Host_Name_f`.
- **Differs:** `src/` strips everything outside `\x20`-`\x7E` and turns an
  empty result into "player"; C only truncates to 15 characters and keeps
  bytes 128 to 255, the gold and red charset players use in names. The
  stripping came in with a security commit; control characters are what it
  needs to remove, not the high half. (The first pass also counted the
  skipped `svc_updatename` broadcast for an unchanged name; QSS and FTE skip
  it too, so it is dropped.)
- **Who notices:** players with coloured or glyph names from other engines.
- **QSS / FTEQW:** both keep bytes 128 to 255. QSS `Quake/host_cmd.c`
  `Host_Name_f` cuts at 15 and calls `SV_UpdateInfo` (`Quake/cl_main.c`),
  which skips an unchanged value; `SV_DecodeUserInfo` turns an empty name
  into "unnamed". FTE `engine/server/sv_main.c` `SV_FixupName` strips leading
  whitespace, `\1` and `\2`, and `: \ $ \r \n " 0xFF` anywhere, rejects hidden
  markup, keeps the second charset unless `sv_highchars` is 0 (default 1),
  cuts at 40, and doesn't rebroadcast an unchanged name.
- **Second pass:** narrowed to the high-bit stripping, where `src/` stands
  alone against id, QSS and FTE.
- **Size:** S. **Confidence:** read.

### V4. Level names are cut to 39 characters **Fixed (#830)**

- **Where:** Client. `src/core/client/cl_parse.ts` `CL_ParseServerInfo`.
  Reference: `QuakeSpasm Quake/client.h` and Ironwail `levelname[128]`
  ("johnfitz -- was 40").
- **Differs:** `src/` keeps id's 40-byte limit
  (`str.substring(0, 39)`); the ported `Sbar_SoloScoreboard` already scrolls
  titles longer than 40 characters, so long titles scroll cut short.
- **Who notices:** players of custom maps with long titles (Tab, solo
  scoreboard).
- **QSS / FTEQW:** QSS matches QuakeSpasm (`Quake/client.h`
  `levelname[128]`). FTE matches `src/` and id (`engine/client/client.h`
  `levelname[40]`; `engine/client/cl_parse.c` `CLNQ_ParseServerData` copies
  39 characters).
- **Second pass:** fourth to ninth. The finding stands against QuakeSpasm,
  Ironwail and QSS, but FTE keeps id's limit and the effect is a cut title.
  It isn't a Decision: `src/` already ports QuakeSpasm's scrolling, which
  only makes sense with the longer buffer.
- **Size:** S. **Confidence:** read.

### V9. Moved to cosmetic

Mouse Y with +strafe in noclip moving forward, not up, is now cosmetic row
C26: it needs noclip, +strafe and vertical mouse movement at once, and FTE
behaves like `src/` in practice.

## Cosmetic

QSS and FTEQW: `=src` matches `src/`, `=ref` matches the row's reference.
QSS's sources are in `Quake/`, FTE's in `engine/`; the functions are those
the row names unless given.

| # | Area | `src/` | Reference | Differs | Who notices | QSS | FTEQW | Size |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 **Fixed (#844)** | QuakeC | `src/core/progs/pr_print.ts` `PF_Format5_1f` (`ftos`, `vtos`, `PR_ValueString`) | `WinQuake/pr_cmds.c` `PF_ftos`, `PF_vtos` (`%5.1f`) | `toFixed(1)` rounds ties up (0.25 gives `0.3`; libc gives `0.2`) and drops the sign of -0; `NaN`/`Infinity` where C prints `nan`/`inf`. Whether to print `%5.1f` at all is now [D8](#d8-ftos-and-vtos-number-format); this row is the detail if it stays. | Players reading HUD or centerprint numbers at exact quarters; mods that round-trip `vtos` through `stov`. | Other: `Q_ftoa` (D8); `PR_ValueString` =ref | Other: `ftos` `Q_ftoa`, `vtos` `%f` (D8) | S |
| C2 **Fixed (#843)** | QuakeC | `src/core/progs/pr_exec.ts` `OP_MUL_V`; `src/core/server/pr_cmds.ts` `PF_walkmove` | `WinQuake/pr_exec.c`, `WinQuake/pr_cmds.c` (`float` locals) | Double intermediates where C rounds to float32 (the dot product, walkmove's yaw in radians). An ulp or so, but it can tip a boundary test on rare frames; AGENTS.md lists float32 rounding as behaviour to keep. QuakeSpasm and QSS use doubles in `PF_normalize` and `PF_vlen`, as `src/` does, so those are dropped. | Deterministic runs compared with C; bench checksums. | =ref (`normalize`, `vlen` =src) | =ref, all float (`engine/qclib/execloop.h`) | S |
| C3 **Fixed (#844)** | QuakeC | `src/core/progs/pr_print.ts` `PR_UglyValueString` | `WinQuake/pr_edict.c` `PR_UglyValueString` (`%f`) | Save files and autocvar defaults write floats with `String()` (`0.10000000149011612`, `1e-7`) where C writes `0.100000`. Other engines still load them. | Anyone diffing `.sav` text; autocvar strings in the console. | =ref | Other: `%i` when integral, else `%f`; vectors `%i` or `%g` | S |
| C4 **Fixed (#815)** | Server | `src/core/server/sv_move.ts` `SV_NewChaseDir` | `WinQuake/sv_move.c` `SV_NewChaseDir`; QuakeSpasm `abs((int)deltay)` | Compares float distances where C truncates to int first, so near-equal axes swap in rare frames. | Monster chase direction in rare frames; AI determinism. | =ref | =src (`fabs` on floats) | S |
| C5 **Fixed (#836)** | Server | `src/core/host/host_cmd.ts` `Host_Noclip_f`, `Host_Fly_f` | `QuakeSpasm Quake/host_cmd.c` `Host_Noclip_f`, `Host_Fly_f` (Ironwail the same) | Always toggle; QuakeSpasm sets on `noclip 1`/`noclip 0` and prints usage on extra args. `god` and `notarget` already take the argument. | Binds and scripts using `noclip 0` or `fly 1`. | =ref | =src (`engine/server/sv_user.c` `Cmd_Noclip_f`) | S |
| C6 | Sound | `src/core/sound/snd_dma.ts` `S_Init` | `WinQuake/snd_dma.c` (`_snd_mixahead` archived) | `_snd_mixahead` isn't registered, so exec'ing an id or QuakeSpasm `config.cfg` prints "Unknown command". `snd_noextraupdate` is kept for exactly this reason. | Players importing a `config.cfg`. | =ref | =ref (`s_mixahead`, alias `_snd_mixahead`) | S **Fixed (#850)** |
| C7 **Fixed (#856)**, `con_maxcols` columns **Fixed (#900)** | Console | `src/core/console/` (not registered) | Ironwail `Quake/console.c` | `con_notifycenter`, `con_notifyfade`, `con_notifyfadetime`, `con_maxcols` don't exist; Ironwail configs print "Unknown command". | Ironwail users carrying configs over. | =src | =src (has `con_notify_x`/`y`/`w`) | S |
| C8 **Fixed (#866)** | Client | `src/core/client/view.ts`, `src/core/draw/gl_screen.ts` | `QuakeSpasm Quake/view.c` `tracepos`; Ironwail `Quake/gl_screen.c` `cl_gun_x`/`y`/`z` | `tracepos` and the gun offset cvars aren't registered. | Mappers using `tracepos`; Ironwail gun-offset configs. | `tracepos` =ref; no gun cvars | Other: no `tracepos`; `cl_gunx`/`y`/`z` | S |
| C9 **Fixed (#822)** | Client | `src/core/client/view.ts`, `src/core/common/v_roll.ts`, `src/core/draw/gl_screen.ts` | Ironwail `Quake/view.c`, `Quake/gl_screen.c` (`CVAR_ARCHIVE`) | `gl_cshiftpercent` and its four per-type cvars, `cl_bob`, `cl_rollangle` and `fov` aren't archived, as in id and QuakeSpasm; Ironwail archives them. | Players who change bob, roll, fov or flashes. | =src | =src, but `fov` archived | S |
| C10 **Fixed (#852)** | Console | `src/core/console/cvar_registry.ts` `#setInternal` | `QuakeSpasm Quake/cvar.c` `Cvar_SetQuick` (`CVAR_ROM`), `Quake/common.c` | No read-only flag: `registered` and `cmdline` can be set at the console or by QC `cvar_set`. WinQuake had none either. | Rarely anyone. | =ref | =src (no `cmdline`) | S |
| C11 **Fixed (#845)** | Console | `src/core/console/cmd_system.ts` `#alias` | Ironwail `Quake/cmd.c` `Cmd_Alias_f` | With no argument, prints id's listing; with one, Ironwail's. Mixed formats. | Console users. | =ref | Other: id's format, sorted | S |
| C12 **Fixed (#845)** | Console | `src/core/console/cvar_registry.ts` `writeVariables` | Ironwail `Quake/cvar.c` `Cvar_RegisterVariable`, `Cvar_WriteVariables` | `config.cfg` lists archived cvars newest-first (WinQuake's prepended list, commented); QuakeSpasm and Ironwail sort them. | Someone diffing `config.cfg`. | =ref | Near =src: newest-first per group | S |
| C13 **Fixed (#812)** | Client | `src/games/quake/sbar.ts` `Sbar_IntermissionNumber` | `WinQuake/sbar.c` `Sbar_IntermissionNumber` | Uses `Math.abs`, so a negative count loses its minus sign. | Only mods that drive kills or secrets negative. | =ref | =ref | S |
| C14 **Fixed (#836)** | Net | `src/core/net/net_main.ts` `PrintSlist` | `WinQuake/net_main.c` `PrintSlist` (`%-15.15s %-15.15s %2u/%2u`) | Columns no longer line up with the header, and long names aren't cut. | Players running `slist`. | =ref | No `slist` command (a menu) | S |
| C15 **Fixed (#836)** | Server | `src/core/host/host_cmd.ts` `Host_Ping_f` | `WinQuake/host_cmd.c` `Host_Ping_f` (`%4i %s`) | Fixed two-space prefix, so the columns don't line up. | Players reading `ping`. | =ref | Other: `%3i %s` | S |
| C16 | Platform | `src/core/common/com_args_host.ts` `CommandArgs.initArgv`; `src/core/pak/pak_fs.ts` | `WinQuake/common.c` `COM_InitFilesystem` (`-game` sets `com_modified`), `COM_CheckRegistered` | `-game` alone doesn't mark the game modified, so shareware data plus a mod with no pak of its own runs, where C stops with the registered-version error. | Shareware users only. | =ref | Other: never errors | S **Fixed (#833)** |
| C17 | Platform | `src/core/pak/pak_format.ts` `loadPackDirectory`, `loadPackFile` | `QuakeSpasm Quake/common.c` `COM_LoadPackFile`, `COM_AddGameDirectory` | An empty pak is mounted and the `pakN` loop goes on; QuakeSpasm warns "has no files, ignored" and stops there. | Someone with a stray empty pak. | =ref | =src | S **Fixed (#829)** |
| C18 | Platform | `src/core/common/path.ts` `COM_StripExtension`, `COM_FileBase` | `WinQuake/common.c`, `QuakeSpasm Quake/common.c` | Strips at a `.` in a directory name (`a.b/c` gives `a`); `COM_FileBase` doesn't return `?model?` for one-letter names. | Almost nobody. | =ref | =ref | S **Fixed (#838)** |
| C19 | Renderer | `src/render/r_part.ts` `R_BlobExplosion` | `WinQuake/r_part.c` `R_BlobExplosion` (`(rand()&8)*0.05`) | Lifetime is 1.0 to 1.35 s in eight steps; C's `&8` gives 1.0 or 1.4 s. **Fixed (#814)** | Watching a Spawn explode; demo comparisons. | =ref | =ref (`Classic_BlobExplosion`) | S |
| C20 | Renderer | `src/render/gl_rlight.ts` `R_RenderDlight`, `R_RenderDlights` | `WinQuake/gl_rlight.c` `R_RenderDlight` | With `gl_flashblend 1`, the corona is still drawn when the view is inside the light, where C only adds the blend and returns. **Fixed (#814)** | Only with `gl_flashblend 1` (default 0). | =ref | =ref | S |
| C21 | Renderer | `src/render/gl_rmain.ts` `R_SetupAliasLighting` | `QuakeSpasm Quake/r_alias.c` `R_SetupAliasLighting` | With `gl_overbright_models 1` (the default) the gun's minimum light is applied before dynamic lights, in id's order, not after them as in QuakeSpasm. **Fixed (#814)** | Barely; the gun in a dark spot as a light passes. | =ref | =src (`R_CalcModelLighting`) | S |
| C22 | Renderer | `src/render/r_part.ts` `R_DrawParticles` | `WinQuake/r_part.c` `R_DrawParticles` | Replaces a negative or over-0.5 s frametime with 0.016; C uses it as is. **Fixed (#814)** | Only after hitches and map changes. | =ref | Other: clamps to 0..1 | S |
| C23 | Model | `src/games/quake/assets.ts` `fullLightModels` | `QuakeSpasm Quake/gl_model.c` `Mod_SetExtraFlags` | `boss.mdl` isn't in the fullbright list; only matters with `gl_overbright_models 0`, where `src/` follows id's flame-only list on purpose. | Fighting Chthon with overbright models off. | =ref | =src (flames only) | S **Fixed (#859)** |
| C24 **Fixed (#811)** | Server | `src/core/server/sv_user.ts` header | `QW/server/sv_user.c` `SV_RunCmd` | The Origin line doesn't list QW, though the file ports `SV_RunCmd`'s per-move loop, so `deno task layers --origins` undercounts QW. | Maintainers. | n/a | n/a | S |
| C25 **Fixed (#869)**, `MISC1` and `TOUCHPAD` input **Fixed (#904)**, "Alt modifier" menu row **Fixed (#911)** | Client | `src/core/keys/key_tables.ts` `keynames` | Ironwail `Quake/keys.c` `keynames` | Ironwail's own names `*_ALT`, `MISC1`, `PADDLE1`-`4` and `TOUCHPAD` are missing (split from V7). | Players pasting an Ironwail config with gamepad binds. | =src (none of these) | =src (its own `GP_*` names instead) | M |
| C26 **Fixed (#862)** | Platform | `src/platform/browser/in_web.ts` `IN_Move` | `WinQuake/in_win.c` `IN_MouseMove`; QuakeSpasm and Ironwail `Quake/in_sdl.c` | With +strafe in noclip, mouse Y changes `forwardmove`; C changes `upmove` when `noclip_anglehack` is set (was V9; noted in `archive/port-review.md`). | Players flying in noclip with +strafe or mouse look off. | =ref (`Quake/in_sdl.c` `IN_MouseMove`) | =src in effect (`engine/client/in_generic.c`: `noclip_anglehack` never set) | S |

Second pass: C1's format question moved to Decisions, and C2 was narrowed.
No other row changes tier. FTE sides with `src/` on C4, C5, C10, C12, C17,
C21 and C23, and QSS with the reference. C7, the gun cvars in C8, and C9 are
Ironwail-only: neither QSS nor FTE has them. The reader did not reopen the
`src/` side of C6, C8, C14, C16, C18, C19 and C24.

## Second pass: gaps QuakeSpasm-Spiked and FTEQW expose

Gaps the first pass had no reason to look for, because only QSS or FTE (or
both) have the behaviour. Most are **extensions**: `src/` matches id,
QuakeSpasm and Ironwail, the governing references, and the entry says what
QSS-era or FTE-era content would need. The few marked **regression** were
read against QuakeSpasm or Ironwail and differ from them too. Gaps already
in `archive/engine-by-area.md` or above are left out (tracebox, the file builtins,
MD3 and IQM, pk3, `r_particledesc`, B1 to B6, V1, V10, D1, D3, D4). IDs run
in rank order across the section. In the cosmetic table, QSS paths are
relative to `Quake/` and FTE paths to `engine/`.

### Content-breaking

#### N1. QSS's default demos start with an `FTE2` serverinfo prefix **Fixed (#914)**

Demos play: `src/core/client/cl_fte.ts` reads replacement deltas, their stats
and `PROTOCOL_VERSION_FTE` baselines (#865 first refused the prefix by name).
Icaro still offers no extensions to a server. What follows is the gap as
found.

- **Area:** Net and Client. **Kind:** extension.
- **`src/`:** `src/core/client/cl_parse.ts` `CL_ParseServerInfo`: reads one
  long; `CL_FindReader` has no reader for `PROTOCOL_FTE_PEXT2`, so
  `Host_Error` "Server returned version ...".
- **QSS:** `Quake/sv_main.c` `SV_SendServerinfo` writes
  `PROTOCOL_FTE_PEXT1`/`PEXT2` and a mask before `sv.protocol` whenever the
  client negotiated them (`sv_protocol_pext2` defaults to
  `PEXT2_SUPPORTED_SERVER`, `cl_nopext` 0, so a local game does);
  `Quake/cl_demo.c` `CL_Record_Serverdata` writes the same prefix;
  `Quake/cl_parse.c` `CL_ParseServerInfo` reads it. With
  `PEXT2_REPLACEMENTDELTAS` entities then come as `svcfte_spawnbaseline2` and
  `svcfte_updateentities`.
- **FTEQW:** `engine/client/cl_parse.c` `CLNQ_ParseProtoVersion` loops over
  FTE1/FTE2 prefixes; `engine/client/cl_demo.c` writes them into an NQ demo
  when extensions are active.
- **Differs:** a demo a QSS user records in a default setup fails at the
  first message; so do FTE NQ demos with extensions active. This adds a demo
  cost to the Net row "No FTE PEXT handshake" in `archive/engine-by-area.md`.
- **Content:** every QSS-recorded 666/999 demo, inferred from the defaults;
  no sample demo was on disk.
- **Size:** L (S to strip the prefix and refuse cleanly; the stream behind it
  needs replacement deltas).

<a id="n2-nehahras-svcs-35-and-36-and-37-to-44-on-protocol-15"></a>
#### N2. Nehahra's svcs 35 and 36, and 37 to 44 on protocol 15 **Fixed (#837)**

- **Area:** Client. **Kind:** extension for 35 and 36; regression against
  QuakeSpasm and Ironwail for 37 to 44 on protocol 15, where `src/` refuses
  them by a documented choice. Related to
  [B2](#b2-nehahras-u_trans-is-not-read-on-protocol-15).
- **`src/`:** `src/core/client/cl_parse.ts` handler tables: the protocol-15
  table keeps id's list (commented as a choice); 35 and 36 are absent on
  every protocol.
- **QSS:** `Quake/cl_parse.c` `CL_ParseServerMessage`: `svcdp_showpic` (35)
  and `svcdp_hidepic` (36) parsed and ignored (the comment says Nehahra uses
  them); 37 to 44 read under any protocol, as QuakeSpasm and Ironwail do.
- **FTEQW:** not found (no NQ case for 35 or 36 in `engine/client/cl_parse.c`;
  FTE reads svc 51 as fog under Nehahra and BJP).
- **Differs:** a Nehahra demo stops on its first `showlmp` or `hidelmp`
  message, or on any svc 37 to 44 it sends. This answers B2's open question
  for the reader side; whether Nehahra's demos contain 37 to 44 was not
  checked. `archive/engine-by-area.md`'s FTE `PEXT_SHOWPIC` row is FTE's own
  showpic, not these.
- **Content:** Nehahra (named in QSS's comment).
- **Size:** S.

<a id="n3-temp-entities-past-ids-0-to-13-stop-the-demo"></a>
#### N3. Temp entities past id's 0 to 13 stop the demo **Fixed (#848)**

- **Area:** Client. **Kind:** extension; QuakeSpasm and Ironwail not read.
- **`src/`:** `src/games/shared/cl_tent.ts` `CL_ParseTEnt`: the default case
  is `Host_Error("CL_ParseTEnt: bad type")`.
- **QSS:** `Quake/cl_tent.c` `CL_ParseTEnt`: `TENEH_EXPLOSION3` (16),
  `TENEH_LIGHTNING4` (17), `TEFTE_*` (20, 21) and `TEDP_*` 50 to 60 (blood,
  spark, plasmaburn, quad impacts, flashes, flamejet, particlerain and
  particlesnow), with no protocol gate.
- **FTEQW:** `engine/client/cl_tent.c` `CL_ParseTEnt`: `TE_EXPLOSION3_NEH`,
  `TEDP_BLOOD`, `TEDP_PARTICLERAIN` seen; the rest of its list was not read
  case by case.
- **Differs:** QSS and FTE draw or consume these; `src/` ends the demo.
  Nehahra and protocol-15 streams reach it without N1. The server-side
  builtins for rain and snow are
  [N16](#n16-rain-and-snow-dp_te_particlerain-dp_te_particlesnow).
- **Content:** Nehahra demos (16 and 17; the attribution rests on QSS's
  `TENEH_` and FTE's `_NEH` names). AD declares `DP_TE_PARTICLERAIN` and
  `SNOW`; use in a demo inferred.
- **Size:** M.

#### N4. A late precache, or `setmodel` on an unprecached model, ends the map **Partly fixed (#871)**: names already precached

- **Area:** QuakeC, Net and Client. **Kind:** extension (`src/` matches id,
  QuakeSpasm and Ironwail `Quake/pr_cmds.c` `PF_precache_sound`).
- **`src/`:** `src/core/server/pr_cmds.ts` `PF_precache_sound`,
  `PF_precache_model` (`PR_RunError` "Precache can only be done in spawn
  functions" whenever `sv.state !== ss_loading`, even for a name already
  precached); `PF_setmodel` (`PR_RunError` "no precache"). The client has no
  `svcdp_precache` (54).
- **QSS:** `Quake/pr_cmds.c` `SV_Precache_Sound`, `PF_sv_precache_model`: a
  late precache warns ("'DP_SV_PRECACHEANYTIME' not checked"), adds the name
  and sends `svcdp_precache`; only overflow is an error. `PF_sv_setmodel`
  with `pr_checkextension` (default 1) warns "Model was not precached" and
  precaches it. `DP_SV_PRECACHEANYTIME` is reported.
- **FTEQW:** `engine/server/pr_cmds.c` `PF_precache_model_Internal` ("Delayed
  model precache", then `svcfte_precache`/`svcdp_precache`);
  `PF_setmodel_Internal` ("model %s not precached", then added and sent).
- **Differs:** a progs that precaches during play (a triggered spawn calling
  its spawn function, an item setting a model it never precached) runs in
  QSS and FTE with a console warning and ends the map in `src/`. A fix also
  needs a client parse on `PROTOCOL_ICARO`; QSS also uses 54 for
  `svcqe_levelcompleted` on rerelease connections, so the number must not
  clash with Icaro's own rerelease parsing. The demo side of svc 54 is
  [N8](#n8-dp-particle-svcs-54-and-60-to-62-are-illegible).
- **Content:** mods tested only on QSS or FTE; inferred (no mod on disk shown
  to do it).
- **Size:** M (server tolerance S; client parse and protocol piece M).

#### N5. A mod over Quoth or a mission pack can't start from its own directory **Fixed (#846)**

- **Area:** Platform. **Kind:** regression against QuakeSpasm and Ironwail.
- **`src/`:** `src/core/host/host_cmd.ts` `Host_Game_f` (`"game" can't add a
  mission pack to another game here`); `src/platform/browser/url_config.ts`
  `URLCfg_Argv` (one `?game=` directory, either `-<pack>` or `-game <dir>`).
  `-game a -game b` on the command line does stack
  (`src/core/common/com_args_host.ts` `gameDirArgs`).
- **QSS:** `Quake/common.c` `COM_Game_f` takes any number of directories and
  `-pack` flags (`game mymod -quoth`), also as `gamedir`. Ironwail
  `Quake/common.c` `COM_Game_f` the same loop; QuakeSpasm `COM_Game_f`
  `game <dir> -quoth|-hipnotic|-rogue`.
- **FTEQW:** `engine/server/sv_ccmds.c` `SV_Gamedir_f` (`gamedir`) joins its
  arguments into the game directory list.
- **Differs:** `game mymod -quoth` is refused, and the browser can't express
  "Quoth beneath mymod". `src/` also has no `gamedir` alias (QSS, FTE).
- **Content:** Quoth-based releases in their own directory that say to run
  `-game x -quoth`; inferred (no such mod on disk).
- **Size:** M.

#### N6. Precaching a model format `src/` doesn't know is fatal **Fixed (#870)**, except loading MD16

- **Area:** Model. **Kind:** extension (id and QuakeSpasm are fatal too;
  Ironwail refuses MD3 directly on purpose).
- **`src/`:** `src/core/model/model_cache.ts` `ModelCache.loadModel` (`IDPO`
  and `IDSP` only; else the brush loader), then
  `src/core/model/mod_brush.ts` `parseBspFormat` `Sys_Error` "unsupported
  version number"; `PF_precache_model` passes crash true.
- **QSS:** `Quake/gl_model.c` `Mod_LoadModel` loads `MD16`, `IDP3`, `MD5V` and
  `INTE` directly; `RAPO`, `IDP2`, `DARK`, `ACTR`, `IBSP` warn and mark
  `mod_ext_invalid` (fatal only for the world); `Quake/pr_cmds.c`
  `PF_precache_model` passes `crash = (i==1)`.
- **FTEQW:** `engine/gl/gl_model.c` `Mod_LoadModel`, formats registered by
  `Mod_RegisterModelFormatMagic` (`engine/common/com_mesh.c`: `MD16` through
  `Mod_LoadQ1Model`, md2, md3, iqm, md5 and others).
- **Differs:** one `precache_model("progs/x.md3")` (or `.iqm`, `.md5mesh`, an
  MD16 `.mdl`) ends the session in `src/`. The MD3 and IQM rows cover the
  loaders; this is the failure mode, plus MD16, which has no row.
- **Content:** inferred.
- **Size:** S for the non-fatal path; M for MD16.

#### N7. Spawn functions named `spawnfunc_<classname>` are never found **Fixed (#816)**

- **Area:** QuakeC. **Kind:** extension (QuakeSpasm and Ironwail lack it).
- **`src/`:** `src/core/progs/pr_edict.ts` `ED_LoadFromFile` looks up the
  classname only, then prints "No spawn function for:" and frees the entity.
- **QSS:** `Quake/pr_edict.c` `ED_LoadFromFile` tries `spawnfunc_%s` first,
  then the plain name; reports `DP_SV_SPAWNFUNC_PREFIX`.
- **FTEQW:** `engine/server/pr_cmds.c` `PR_DoSpawnInitialEntity` the same, then
  `SV_OnEntityNoSpawnFunction`.
- **Differs:** a progs compiled with prefixed spawn functions (an fteqcc and
  DP convention) spawns no map entities in `src/`. No `checkextension` gates
  the lookup in either engine.
- **Content:** DP- and FTE-first mods; none on disk (AD, Copper and Quoth use
  plain names). Inferred, rare for single player.
- **Size:** S.

<a id="n8-dp-particle-svcs-54-and-60-to-62-are-illegible"></a>
#### N8. DP particle svcs 54 and 60 to 62 are illegible **Fixed (#841)**

- **Area:** Client. **Kind:** extension.
- **`src/`:** absent; `CL_ParseIllegible` (`src/core/client/cl_parse.ts`)
  calls `Host_Error`.
- **QSS:** `Quake/cl_parse.c` `CL_ParseServerMessage`: `svcdp_pointparticles`
  (60), `svcdp_pointparticles1` (61), `svcdp_trailparticles` (62) under
  `PSET_SCRIPT` (on by default) with no protocol gate; `svcdp_precache` (54)
  when pext allows. `Quake/cl_demo.c` writes `svcdp_precache` for particle
  precaches on a mid-map record with no gate. `Quake/pr_ext.c` multicasts 60
  to 62 to pext clients only.
- **FTEQW:** `engine/client/cl_parse.c` NQ switch: `svcdp_precache`,
  `svcdp_trailparticles`, `svcdp_pointparticles`, `svcdp_pointparticles1`.
- **Differs:** a QSS demo of a mod that calls `pointparticles` or
  `particleeffectnum` stops. 60 to 62 only appear in streams that already
  carry N1's `FTE2` prefix; svc 54 from a mid-map record with `cl_nopext 1`
  is the one case reachable alone. Drawing them is
  [N15](#n15-point-particles-and-scripted-effects).
- **Content:** AD 1.80 declares `FTE_PART_NAMESPACE_EFFECTINFO`; Copper's
  csprogs defines `pointparticles`. Use in a recorded demo inferred.
- **Size:** S to parse and drop; L to draw.

#### N9. `svc_lightstyle` index 64 and up stops the demo **Fixed (#834, #905)**

- **Area:** Client. **Kind:** extension (Ironwail keeps 64, as `src/` does).
- **`src/`:** `src/core/client/cl_parse.ts` `CL_Parse_svc_lightstyle`:
  `Host_Error` at `MAX_LIGHTSTYLES` 64. `src/render/gl_rlight.ts`
  `R_AnimateLight` stops at 64, so BSP styles past 63 render at normal light.
- **QSS:** `Quake/quakedef.h` `MAX_LIGHTSTYLES` 1024; `Quake/pr_cmds.c`
  `PF_lightstyle` sends a byte index below 256 and a `//ls` stufftext above;
  `Quake/cl_demo.c` mid-map record writes every style below 1024.
- **FTEQW:** `engine/client/cl_parse.c` accepts up to `MAX_NET_LIGHTSTYLES`
  with a 16-bit index on its extended path.
- **Differs:** QC that switches a style above 63 animates in QSS and FTE and
  ends the demo in `src/`. Live QSS games of such a mod are usually pext
  (N1 first); a `cl_nopext 1` or plain QSS demo reaches it alone.
- **Content:** inferred.
- **Size:** S to accept and store; M to raise the limit.

#### N10. `sound()` on channels 8 to 255, or louder than 1, ends the map **Fixed (#831)**

- **Area:** QuakeC and Server. **Kind:** extension (`src/` matches QuakeSpasm
  and Ironwail `sv_main.c` `SV_StartSound`).
- **`src/`:** `src/core/server/pr_cmds.ts` `PF_sound`: `PR_HostError` for
  channel over 7 and volume over 255; pitch, flags and offset ignored.
- **QSS:** `Quake/pr_cmds.c` `PF_sound` (range checks commented out; reads
  rate, `CF_*` flags and offset); `Quake/sv_main.c` `SV_StartSound2`
  (`Host_Error` only outside 0 to 255, volume clamped, channel 8 and up sets
  `SND_LARGEENTITY` on 666/999).
- **FTEQW:** `engine/server/pr_cmds.c` `PF_sound` (pitch, flags, offset;
  volume clamped); `engine/server/sv_send.c` `SV_StartSound` (out-of-range
  channel prints and returns).
- **Differs:** a mod using channels 8 and up, or volume over 1.0, runs there
  and stops in `src/`.
- **Content:** none on disk (AD's extra channels are 6 and 7, and it passes
  five arguments). Inferred.
- **Size:** S.

#### N11. 32-bit sprites are a fatal error **Fixed (#818)**

- **Area:** Model. **Kind:** extension (QuakeSpasm and Ironwail lack it).
- **`src/`:** `src/core/model/mod_sprite.ts` `Mod_LoadSpriteModel`:
  `Sys_Error` on any version but 1.
- **QSS:** `Quake/gl_model.c` `Mod_LoadSpriteModel`: version 32 loads as RGBA;
  other versions warn and mark the model invalid.
- **FTEQW:** `engine/gl/gl_model.c` `Mod_LoadSpriteModel`,
  `Mod_LoadSpriteFrame`: `SPRITE32_VERSION` and Half-Life sprites.
- **Differs:** a 32-bit sprite (flares, smoke, coronas) stops `src/`.
- **Content:** inferred.
- **Size:** S.

#### N12. The runaway-loop limit is 16 times lower than QSS's **Fixed (#809)**

- **Area:** QuakeC. **Kind:** extension (`src/` matches Ironwail's
  `0x1000000`).
- **`src/`:** `src/core/progs/pr_exec.ts` `PR_ExecuteProgram`
  (`runaway = 0x1000000`).
- **QSS:** `Quake/pr_exec.c` `PR_ExecuteProgram` (`0x10000000`, "spike -- was
  decimal 100000").
- **FTEQW:** not found (qclib's limit was not read).
- **Differs:** one QC call of 16.7M to 268M statements finishes in QSS and
  ends the map with "runaway loop error" in `src/`.
- **Content:** mods tested only on QSS; inferred.
- **Size:** S.

#### N13. More than 4096 static entities stops the demo **Fixed (#827)**

- **Area:** Client. **Kind:** extension (Ironwail has the same cap).
- **`src/`:** `src/core/client/cl_parse.ts` `CL_ParseStatic`: `Host_Error`
  "Too many static entities" at `MAX_STATIC_ENTITIES` 4096.
- **QSS:** `Quake/cl_parse.c` `CL_ParseStatic` grows the array.
- **FTEQW:** `engine/client/cl_parse.c` grows the array.
- **Content:** inferred (very large maps with many `makestatic` props).
- **Size:** S.

Not ranked by its reader: `MAX_SCOREBOARD` is 16 in `src/`
(`engine_defs.ts`), as in Ironwail, and 255 in QSS (`Quake/quakedef.h`), so
`CL_ParseServerInfo`'s "Bad maxclients" stops a QSS demo recorded with more
than 16 slots. Inferred rare; FTE not checked. **Fixed (#913)**: the client reads 255 slots; the
server still hosts 16.

### Visible

#### N14. `checkextension` answers

Moved to [D10](#d10-checkextension-answers): it is a choice, not a fix.

<a id="n15-point-particles-and-scripted-effects"></a>
#### N15. Point particles and scripted effects **Fixed (#878, #884, #886, #887, #889, #892, #893, #909, #912, #916, #919, #920, #922, #927, #929, #930, #937, #938, #939, #943, #944, #947, #948, #949, #950, #951, #954, #956, #960, #967, #968, #969, #970)**

- **Area:** QuakeC, Client and Renderer. **Kind:** extension. Merges the
  QuakeC (`FTE_SV_POINTPARTICLES`, `DP_ENT_TRAILEFFECTNUM`) and renderer
  (particle configs) findings; the demo side is
  [N8](#n8-dp-particle-svcs-54-and-60-to-62-are-illegible).
- **`src/`:** absent. No `particleeffectnum` (#335), `trailparticles` (#336)
  or `pointparticles` (#337); `.traileffectnum` and `.emiteffectnum` are never
  read. `src/core/client/cl_parse.ts` `CL_ParseParticleEffect` and
  `src/render/r_part.ts` `R_RunParticleEffect` are id's only.
- **QSS:** `Quake/pr_ext.c` `PF_sv_particleeffectnum`, `PF_sv_trailparticles`,
  `PF_sv_pointparticles`; `Quake/sv_main.c` `SVFTE_BuildSnapshotForClient`
  sends the effect fields; `Quake/r_part.c` `R_ParseParticleEffect` tries
  `PScript_RunParticleEffect` before the classic effect; `Quake/r_part_fte.c`
  loads `particles/map_<mapname>.cfg`; `Quake/pr_edict.c` `ED_ParseEdict`
  turns map keys `traileffect` and `emiteffect` into effect numbers, adding
  the fields to progs that lack them. `DP_SV_POINTPARTICLES` is deliberately
  not reported. Defaults: `r_particledesc` `classic`.
- **FTEQW:** `engine/server/pr_cmds.c` `PF_sv_particleeffectnum`,
  `PF_sv_pointparticles`; `engine/server/sv_ents.c` sends `traileffectnum`;
  `engine/client/p_script.c` `PScript_RunParticleEffect`, `P_LoadParticleSet`.
- **Differs:** AD's `worldspawn` (disassembled) turns on its DP and FTE
  particle paths when `FTE_SV_POINTPARTICLES` is true, loading
  `effectinfo.txt` and `fte_weather.cfg`; on `src/` every such guard takes
  AD's id-particle fallback, and 16 sites' `.traileffectnum` writes do
  nothing. Separately, a mod's or map's particle config restyles vanilla
  blood, explosions and trails in QSS and FTE with no QC at all.
- **Content:** Arcane Dimensions 1.80 (read from its progs; its changelog
  marks effects "FTE/QSS only"). Config-only restyles: inferred.
- **Size:** L (scripted particles and effectinfo on the client, a protocol
  field; the SSQC builtins alone are S).
- **Part 1 (#878):** `r_part` configs named by `r_particledesc` and
  `particles/map_<mapname>.cfg`, with the keys falling and splashing particles
  use.
- **Part 2 (#884):** `effectinfo.txt` (`r_particledesc "effectinfo"`) with the
  particlefont atlas, effect chains and lights, and temp entities drawn by a
  loaded effect of their name.
- **Part 3 (#886):** models with a trail flag leave the loaded `TR_*` effect
  (`PScript_ParticleTrail`).
- **Part 4 (#887):** `particleeffectnum` and `pointparticles`, the names sent
  to clients and kept in savegames, and configs loaded by a dotted name.
- **Part 5 (#889):** `trailparticles`, and `svcdp_trailparticles` drawn.
- **Part 6 (#892):** `.traileffectnum` and `.emiteffectnum`, the `traileffect` and
  `emiteffect` map keys, and `checkextension` for `DP_ENT_TRAILEFFECTNUM`,
  `FTE_PART_NAMESPACES`, `FTE_PART_NAMESPACE_EFFECTINFO` and
  `FTE_SV_POINTPARTICLES`. As in QSS, an entity without a model emits nothing.
- **Part 7 (#893):** `svc_particle` drawn by a config's `pe_*` effects, and particles
  clip against brush entities. Not ported: ramps, beams, decals and stains,
  rain from sky surfaces and `r_effect`/`r_trail` model assignments.
- **Part 8 (#909):** particle ramps (`rampmode`, `ramp`, `rampindex`,
  `rampindexlist`) and `scaledelta`.
- **Part 9 (#912):** `r_effect` and `r_trail` in a particle config give models
  effects, an emit that can replace the model among them.
- **Part 10 (#916):** beams (`type beam`, effectinfo's `type`/`orientation
  beam` and `r_part_beams`), for point effects and trails. As QSS draws them,
  a textured one's s runs across the whole atlas and its colour isn't
  multiplied by its alpha, so an effectinfo beam is no longer additive where
  the atlas is opaque.
- **Part 11 (#919):** clipped decals (`type decal`/`cdecal`, `clippeddecal`,
  `r_decal_noperpendicular`) on the world and brush entities, and the ones
  DarkPlaces blood leaves where it hits. Stains are not ported: QSS compiles
  them out (`#if UNSUPPORTED`). Part 33 adds FTE's.
- **Part 12 (#920):** rain and snow from surfaces (a `tex_<texture>` effect or the
  worldspawn's `_texpart_<texture>` key, `rainfrequency`, `r_part_rain` and
  `r_part_rain_quantity`). Still unported from `r_part_fte.c`: the trails
  particles emit themselves (`emit`), sounds and `+name` chains.
- **Part 13 (#922):** `r_part_maxparticles`, with QSS's default of 65536 (the pool
  was 8192, which AD's `ad_sepulcher` filled, stopping its rain).
- **Part 14 (#927):** beams' particle effects: `te_lightning1` to `te_lightning4` and
  `te_beam` as trails in place of the bolt models, and their `_end` effects
  where a beam hits the map.
- **Part 15 (#929):** `emit` (with `emitinterval`, `emitintervalrand`, `emitstart`),
  `+name` chains and `spawnmode uniformcircle`. `clippeddecal`'s surface mask
  needs nothing: QSS compiles it out.
- **Part 16 (#930):** types' `sound`s, one picked by weight at each spawn.
- **Part 17 (#937):** `r_part_adaptive`, Icaro's own: on touch-primary devices the
  scripted particles' limit comes down below `r_part_maxparticles` while frames
  are slow. id's particles (`r_particlecap`) are unchanged.
- **Part 18 (#938):** `assoc` in `r_part` configs, refused when it would loop.
- **Part 19 (#939):** drawing again at the same time, as `timerefresh` does, no longer
  moves scripted particles (QSS's own `oldtime`).
- **Part 20 (#943):** `inwater` in `r_part` configs, for point effects and, at every link,
  trails. `r_part_contentswitch` turns it off, with the `notunderwater` check at the
  spawn (and effectinfo's `underwater`).
- **Part 21 (#944):** `underwater` and the contents named after it or `notunderwater`, sky
  counting as a fluid. Both are checked only at the spawn, as QSS does.
- **Part 22 (#947):** one-value `randomvel` spreads z too; `areaspreadvert` on trails is the
  world's z; colour out of range is clamped; `TEDP_BLOOD`, `SPARK`, `SMALLFLASH`,
  `FLAMEJET` and `PLASMABURN` run their `TE_` effects.
- **Part 23 (#948):** the colour keys of `r_part` (`red`, `green`, `blue`, `rgbf`, the
  `*delta`, `*rand` and `*randsync` forms, `alpharand`, `alphachange`, `colorrand`);
  the random part and change now apply to palette colours too.
- **Part 24 (#949):** the `r_part` keys `spawnchance`, `spawntime`, `perframe`,
  `scalerand`, `rotation`, `rotationstart`, `rotationspeed` and `bounce`.
- **Part 25 (#950):** `spawnmode` `spiral`, `tracer`, `telebox`, `lavasplash` and
  `distball`, trails' `circle`, `countrand`, `averageout`, `nospreadfirst`,
  `nospreadlast`, `citracer` and `nostate`, and no random `orgadd` or `veladd`
  on trails. Each chain link has its own `spawntime` clock (Part 24's one per
  emitter was wrong). `syncfield` still draws as a box.
- **Part 26 (#951):** a full particle pool frees 256 for new effects, as decals' does,
  where it stopped spawning.
- **Part 27 (#954):** the older effect names (`t_rocket` and the rest),
  `r_partredirect`, `r_part namespace` with weak configs, and
  `te_explosion2_<start>_<length>` recoloured from `te_explosion2`.
- **Part 28 (#956):** `r_part_density`, `r_bouncysparks`,
  `r_particle_tracelimit` and `r_partinfo`.
- **Part 29 (#960):** `r_part` light keys and `r_lightflicker`, `clipbounce -2`
  splats, the 20 s hold on splat marks, the deprecated key spellings, and
  effectinfo's unknown types, value counts, orientations, older names,
  `particlefont.txt` comments and zero `stretchfactor`.
  Also `diesubrand`, and `r_effect`/`r_trail` assignments outlast a config
  change.
- **Part 30 (#967):** `texture` (with the nearest spellings), `shader`'s name,
  `tcoords`, `atlas`, `blend`'s modes and premultiplying, `beamtexstep`,
  `beamtexspeed`, the 1/128 beam scale, pictures that run on to the next row,
  and QSS's stand-ins for a missing picture. Particles and decals are each one
  mesh, drawn in a group per picture and blend.
- **Part 31 (#968):** the `spark`, `linespark`, `sparkfan` and `texturedspark` shapes,
  the shape worked out for a type with no `type` or `texture`, and
  `r_part_sparks`, `r_part_sparks_trifan` and `r_part_sparks_textured`.
- **Part 32 (#969):** QSS's draw order (what darkens, then what covers, then what
  adds; type by type in activation order, decals with them), `spawnmode
  syncfield` and `r_part_maxdecals`.
- **Part 33 (#970):** lightmap stains, a deliberate addition that follows FTEQW
  (commit f09ac7c), not QSS: `r_stains` (0, so off), `r_stainfadetime`,
  `r_stainfadeammount`, `r_bloodstains` and `r_part`'s `stains` and
  `spawnstain`. Not ported: the temp entities' stains (`cl_legacystains`),
  CSQC's, and those of one-frame (`die 0`) types, whose trace in FTE starts
  from an unset point.

<a id="n16-rain-and-snow-dp_te_particlerain-dp_te_particlesnow"></a>
#### N16. Rain and snow (`DP_TE_PARTICLERAIN`, `DP_TE_PARTICLESNOW`) **Fixed (#878, #892)**

- **Area:** QuakeC and Client. **Kind:** extension.
- **`src/`:** absent (`te_particlerain` #409 and `te_particlesnow` #410).
- **QSS:** `Quake/pr_ext.c` `PF_sv_te_particlerain`, `PF_sv_te_particlesnow`
  (under `PSET_SCRIPT`); QSS also registers the SSQC `te_*` builtins #405 to
  433.
- **FTEQW:** `engine/server/pr_cmds.c` `PF_te_particlerain`,
  `PF_te_particlesnow`.
- **Differs:** AD's `worldspawn` sets `weathersys` from both extensions; its
  weather runs in QSS and FTE and is off in `src/`. The client half is
  among [N3](#n3-temp-entities-past-ids-0-to-13-stop-the-demo)'s `TEDP_*`
  temp entities. QSS has the `te_*` builtins too; `archive/engine-by-area.md`'s
  `te_*` row now says so.
- **Content:** Arcane Dimensions 1.80 (read).
- **Size:** M.
- **Done (#892):** `FTE_SV_POINTPARTICLES` is offered, so AD's `misc_weather`
  starts its rain.

#### N17. Surface queries (`DP_QC_GETSURFACE`, #434 to 439) **Fixed (#864)**

- **Area:** QuakeC. **Kind:** extension.
- **`src/`:** absent.
- **QSS:** `Quake/pr_ext.c` `PF_getsurfacenumpoints`, `PF_getsurfacepoint`,
  `PF_getsurfacenormal`, `PF_getsurfacetexture`, `PF_getsurfacenearpoint`,
  `PF_getsurfaceclippedpoint`; reported unconditionally.
- **FTEQW:** `engine/common/pr_bgcmd.c` `PF_getsurfacetexture`,
  `PF_getsurfacenearpoint` and the rest.
- **Differs:** AD's `check_skycontent` tests the texture under a point for
  "sky"; on `src/` AD takes its fallback. What AD does with the answer was
  not traced.
- **Content:** Arcane Dimensions 1.80 (read).
- **Size:** M.

#### N18. Brush-entity contents from `skin`, and `SOLID_BSPTRIGGER` **Fixed (#876)**

- **Area:** Server and QuakeC. **Kind:** extension. Merges the QuakeC and
  server findings.
- **`src/`:** absent. `src/core/server/world.ts` `SV_PointContents` and the
  clip path ignore a brush entity's negative skin; no `SOLID_BSPTRIGGER`.
- **QSS:** `Quake/world.c`: negative skin on a `SOLID_BSP` entity sets the
  trace's contents (water, slime, lava, sky, clip, ladder), no gate;
  `SV_PointContentsAllBsps`; `SOLID_EXT_BSPTRIGGER` (22) in
  `SV_HullForEntity`, `SV_AreaTriggerEdicts`, `SV_TouchLinks`,
  `SV_LinkEdict`. `Quake/sv_phys.c` `SV_CheckWater` handles ladders. Both
  extensions are reported.
- **FTEQW:** `engine/server/world.c` the same, no gate; `SOLID_BSPTRIGGER`.
- **Differs:** moving water and ladder brushes act as solid or empty in
  `src/`.
- **Content:** AD 1.80 checks `FTE_ENT_SKIN_CONTENTS` and declares
  `TRIG_LADDERFTESKIN` (read); which entities use it, inferred. AD falls back
  to trigger ladders.
- **Size:** M.

#### N19. `misc_model` (and FTE's `func_detail*`) with no spawn function is dropped **Fixed (#816)**

- **Area:** QuakeC. **Kind:** extension (QuakeSpasm and Ironwail drop them
  too).
- **`src/`:** `src/core/progs/pr_edict.ts` `ED_LoadFromFile` ("No spawn
  function for:", `ED_Free`).
- **QSS:** `Quake/pr_edict.c` `ED_LoadFromFile` calls `Quake/pr_cmds.c`
  `PR_spawnfunc_misc_model` when the progs has none: `.mdl` as the model if
  `.model` is empty, random yaw for `angles_y < 0`, precache, `makestatic`.
- **FTEQW:** `engine/server/pr_cmds.c` `PR_DoSpawnInitialEntity`:
  `PR_FallbackSpawn_Misc_Model` (also `func_detail_illusionary`),
  `PR_FallbackSpawn_Func_Detail` (`func_detail`, `func_detail_wall`,
  `func_detail_fence`, `func_group`).
- **Differs:** maps that place `misc_model` decoration but run on a progs
  without it (id1, Quoth, Copper) show the models in QSS and FTE and lose
  them in `src/`.
- **Content:** jam maps for vanilla progs; inferred.
- **Size:** S.

#### N20. Riders on a pusher lose `FL_ONGROUND` **Fixed (#839)**

- **Area:** Server. **Kind:** extension (id and Ironwail do what `src/` does).
- **`src/`:** `src/core/server/sv_phys.ts` `SV_PushMove`, `SV_PushRotate`
  clear `FL_ONGROUND` for every rider that isn't `MOVETYPE_WALK`.
- **QSS:** `Quake/sv_phys.c` `SV_PushMove` keeps it when `pr_checkextension`
  is set (default 1) and the rider stands on the pusher.
- **FTEQW:** `engine/server/sv_phys.c` `WPhys_Push`: a rider whose
  `groundentity` is the pusher keeps it.
- **Differs:** grenades, items and monsters on lifts and trains re-fall every
  frame: landing sounds repeat and they jitter.
- **Content:** inferred (any map with items on moving platforms).
- **Size:** S.

#### N21. `MOVETYPE_FOLLOW` follows id's QUAKE2 code, not DP's **Fixed (#849)**

- **Area:** Server. **Kind:** extension (DP semantics); QuakeSpasm and
  Ironwail not read.
- **`src/`:** `src/core/server/sv_phys.ts` `SV_Physics_Follow`: id's
  `#ifdef QUAKE2` body, `origin = aiment.origin + v_angle`, no early return
  after the think, no angles update.
- **QSS:** `Quake/sv_phys.c` `SV_Physics_Follow`: returns if `SV_RunThink`
  fails; rotates the offset by the aiment's angle change;
  `angles = aiment.angles + v_angle`.
- **FTEQW:** `engine/server/sv_phys.c` `WPhys_Physics_Follow`, the same.
- **Differs:** attached models stay at a fixed world offset and never rotate
  with their parent.
- **Content:** AD 1.80 declares `MOVETYPE_FOLLOW` (use inferred).
- **Size:** S.

#### N22. `SOLID_CORPSE` blocks like a box **Fixed (#847)**

- **Area:** Server. **Kind:** extension (Ironwail has none).
- **`src/`:** `src/core/server/world.ts` `SV_ClipToLinks`: no case for 5;
  `engine_defs.ts` defines 0 to 4.
- **QSS:** `Quake/world.c` `SV_ClipToLinks`: with `pr_checkextension`, a
  slidebox passes through a corpse and a corpse through slideboxes and
  corpses; corpses still block missiles and BSP movers.
- **FTEQW:** `engine/server/world.c` `World_ClipToLinks`, the same when
  `usesolidcorpse` (non-Hexen II progs).
- **Differs:** dead bodies block walking players and monsters.
- **Content:** AD 1.80 and the rerelease `progs.dat` declare `SOLID_CORPSE`
  (use inferred).
- **Size:** S.

#### N23. `MOVETYPE_BOUNCEMISSILE` (11) on non-players **Fixed (#842)**

- **Area:** Server. **Kind:** extension (`src/` matches Ironwail's
  `MOVETYPE_GIB`). Distinct from
  [V10](#v10-a-player-edict-with-movetype-11-doesnt-move).
- **`src/`:** `src/core/server/sv_phys.ts` `SV_Physics_Toss`: 11 behaves as
  TOSS.
- **QSS:** `Quake/sv_phys.c` `SV_Physics_Toss`: gravity, backoff 2, grounds on
  the first floor hit; BOUNCE for rerelease progs (`brokenbouncemissile`).
- **FTEQW:** `engine/server/sv_phys.c` `WPhys_Physics_Toss`: no gravity,
  backoff 2 (or `1 + bouncefactor`), never grounds; BOUNCE with
  `remasterlogic`.
- **Differs:** on plain progs, 11 slides to a stop in `src/` and Ironwail,
  and bounces in QSS (falling) and FTE (straight lines). On rerelease progs,
  `src/` tosses where QSS and FTE bounce like gibs.
- **Content:** AD declares it, Copper defines it (use inferred).
- **Size:** S.

#### N24. A non-client `MOVETYPE_WALK` entity freezes **Fixed (#832)**

- **Area:** Server. **Kind:** extension, but `src/` matches no engine.
- **`src/`:** `src/core/server/sv_phys.ts` `SV_Physics`: no case for WALK on a
  non-client, so it neither moves nor thinks. Its comment cites FTE.
- **QSS:** `Quake/sv_phys.c` `SV_Physics`: think, then walk physics (bots).
- **FTEQW:** `engine/server/sv_phys.c` `WPhys_RunEntity`: walks.
- **Differs:** the entity is dead in `src/`. Ironwail calls `Sys_Error` on
  unknown movetypes and has no such case, so `src/`'s freeze matches
  neither it nor the FTE it cites.
- **Content:** inferred (QC bots, DP-style NPCs).
- **Size:** S.

#### N25. Per-client entity visibility fields **Fixed (#867)**, except drawing a `viewmodelforclient` entity on its view

- **Area:** Server and QuakeC. **Kind:** extension.
- **`src/`:** absent (`nodrawtoclient`, `drawonlytoclient`,
  `viewmodelforclient`, `exteriormodeltoclient`, `customizeentityforclient`).
- **QSS:** `Quake/sv_main.c` `SV_WriteEntitiesToClient`,
  `SVFTE_BuildSnapshotForClient`: all five, with their extensions reported.
- **FTEQW:** `engine/server/sv_ents.c` `SV_Snapshot_BuildQ1`: all five.
- **Differs:** an entity meant for one player is sent to every client.
  Single player hides most of it.
- **Content:** AD declares all five and writes none (read). Coop and DM mods:
  inferred.
- **Size:** S; M for `viewmodelforclient` on the view.

#### N26. `customphysics` **Fixed (#858)**

- **Area:** Server. **Kind:** extension.
- **`src/`:** absent; `src/core/server/sv_phys.ts` dispatches on `movetype`
  only.
- **QSS:** `Quake/sv_phys.c` `SV_Physics`, `SV_Physics_Client`: runs
  `.customphysics` instead of the movetype switch.
- **FTEQW:** `engine/server/sv_phys.c` `WPhys_RunEntity`, the same.
- **Differs:** an entity with its own physics function gets the movetype's
  physics, or none.
- **Content:** none on disk declares it; inferred.
- **Size:** S.

#### N27. String and cvar builtins past Ironwail's set **Fixed (#857, #861)**

- **Area:** QuakeC. **Kind:** extension.
- **`src/`:** absent from `pr_extbuiltins`: `strstrofs` #221, `strcasecmp`
  #229, `strncasecmp` #230, `stoi`/`itos`/`stoh`/`htos` #259 to 262, `print`
  #339, `cvar_string` #448, `cvar_defstring` #482, `cvar_type` #495,
  `strtolower`/`strtoupper` #480/481, `strftime` #478,
  `tokenizebyseparator` #479, `strreplace`/`strireplace` #484/485,
  `strlennocol`/`strdecolorize` #476/477, `tracetoss` #64, `randomvec` #91,
  `anglemod` #102, `crossproduct`, and `vectoangles` with an up vector.
- **QSS:** `Quake/pr_ext.c` `PF_strstrofs`, `PF_strncasecmp`,
  `PF_strtolower`, `PF_strftime`, `PF_tokenizebyseparator`, `PF_strreplace`,
  `PF_print`, `PF_cvar_string`, `PF_cvar_defstring`, `PF_TraceToss`,
  `PF_ext_vectoangles`.
- **FTEQW:** `engine/common/pr_bgcmd.c` the same set and `PF_randomvector`;
  `engine/server/pr_cmds.c` `PF_TraceToss`.
- **Differs:** a mod that calls them without checking hits `PF_Fixme`'s
  `PR_RunError`. `src/` doesn't offer `FTE_STRINGS` (D10) until it has them.
- **Content:** AD calls `strstrofs` and `strncasecmp` behind its checks
  (read); mods reading `cvar_string`, inferred.
- **Size:** S each; M for the set.

#### N28. Sound effects are mono WAV only **Fixed (#855)**

- **Area:** Sound. **Kind:** extension (`src/` matches QuakeSpasm and
  Ironwail).
- **`src/`:** `src/core/sound/snd_mem.ts` `S_LoadSound`: `sound/` only,
  RIFF/WAVE only, stereo refused.
- **QSS:** `Quake/snd_mem.c` `S_LoadSound`: non-WAV names through the music
  codecs (build flags), stereo kept, `sound/<name>` then `<name>`.
- **FTEQW:** `engine/client/snd_mem.c` `S_LoadSoundWorker`: `.wav`, `.opus`,
  `.ogg` (build flags), stereo.
- **Differs:** `precache_sound("foo.ogg")` or a stereo WAV plays in QSS and FTE
  and is silent in `src/`, with a console line.
- **Content:** inferred.
- **Size:** M.

#### N29. Paks not named `pakN.pak`, and `pak.lst`, are not mounted **Fixed (#829)**

- **Area:** Platform. **Kind:** extension; QuakeSpasm and Ironwail not
  checked.
- **`src/`:** `src/core/pak/pak_fs.ts` `addPakSequence`: `pak0.pak`,
  `pak1.pak`, ... until the first gap.
- **QSS:** `Quake/common.c` `COM_AddGameDirectory`: `pak.lst` first, then
  `pakN.pak`/`.pk3`, then every other `*.pak`/`*.pk3` unless `-nowildpaks`.
- **FTEQW:** `engine/common/fs.c` `FS_AddDataFiles`: `pak.lst`, numbered,
  manifest, then wildcard packages.
- **Differs:** an add-on pak under its own name beside `pak0.pak` is never
  seen on disk (data folder, desktop, servers). The browser's Game data card
  stores one such pak as the folder's `pak0.pak`, so one works there, two
  don't.
- **Content:** inferred (the data folder's mods use `pakN.pak`).
- **Size:** M.

#### N30. Extra buttons and `.movement` (`DP_INPUTBUTTONS`) **Fixed (#873)**

- **Area:** QuakeC, Client and Server. **Kind:** extension.
- **`src/`:** `src/core/server/sv_user.ts` `SV_ApplyMove` writes `button0` and
  `button2` only; no `+button3` on the client.
- **QSS:** `Quake/sv_user.c` `SV_ReadClientMove` writes `button3` to
  `button8` and `.movement`; `Quake/cl_input.c` `in_button3` to `in_button8`.
- **FTEQW:** `engine/server/pr_cmds.c` `SV_SetEntityButtons`;
  `engine/server/sv_user.c` `SV_RunCmd` writes `.movement`.
- **Differs:** a mod reading `self.button3` or `self.movement` sees 0.
- **Content:** AD declares them and reads none (read); others inferred.
- **Size:** M.

#### N31. SSQC entry points QSS and FTE call **Decided: as QuakeSpasm (#882)** **Fixed (#877)** (`EndFrame` only; the player entry points stay unsupported)

- **Area:** QuakeC and Server. **Kind:** extension.
- **`src/`:** `src/core/progs/pr_edict.ts` looks up only
  `SV_ParseClientCommand`.
- **QSS:** `Quake/progs.h` (`GameCommand`, `EndFrame`,
  `SV_RunClientCommand`); `Quake/sv_phys.c` `SV_Physics` calls `EndFrame`;
  `Quake/sv_user.c` `SV_ReadClientMove` runs `SV_RunClientCommand` per move.
- **FTEQW:** `engine/server/pr_cmds.c` `PR_LoadGlabalStruct` also finds
  `SV_Shutdown`, `SV_PausedTic`, `SV_CheckRejectConnection` and
  `SV_PlayerPhysics`; `engine/server/sv_phys.c` `SV_Physics` calls
  `EndFrameQC`.
- **Differs:** a mod that predicts movement in CSQC and runs the same code
  through `SV_RunClientCommand` gets NetQuake physics here, so prediction
  and server disagree; `EndFrame` bookkeeping never runs.
- **Content:** full-CSQC mods; inferred (Copper and AD define none).
- **Size:** S for `EndFrame` and `SV_PausedTic`; L for `SV_RunClientCommand`
  and `SV_PlayerPhysics`.

#### N32. HDR-only lighting falls back to grey **Fixed (#826)**

- **Area:** Model. **Kind:** extension (QuakeSpasm and Ironwail lack it).
- **`src/`:** `src/core/model/bsp_external.ts` `loadLightingData`: `.lit`
  version must be 1; no BSPX `LIGHTING_E5BGR9`.
- **QSS:** `Quake/gl_model.c` `Mod_LoadLighting`: `.lit` 0x10001, then
  `LIGHTING_E5BGR9`, then `RGBLIGHTING`.
- **FTEQW:** `engine/gl/gl_model.c` `Mod_LoadLighting`, the same formats.
- **Differs:** when HDR data is the only colour source, `src/` draws the mono
  lump, or no light if `-novanilla` emptied it.
- **Content:** maps lit with ericw-tools `-hdr` or `-bspxhdr` only; inferred.
- **Size:** M.

#### N33. BSPX `LIGHTGRID_OCTREE` is ignored **Fixed (#835)**

- **Area:** Model and Renderer. **Kind:** extension (QuakeSpasm and Ironwail
  lack it).
- **`src/`:** absent (`bsp_bspx.ts` lists it as ignored); models are lit by
  id's floor trace.
- **QSS:** `Quake/gl_rlight.c` `BSPX_LightGridLoad`, used by `R_LightPoint`
  when `mod_lightgrid` is 1 (default).
- **FTEQW:** `engine/gl/gl_rlight.c` `BSPX_LightGridLoad`.
- **Differs:** models over pits, on ledges or in the air are lit from the
  surface below.
- **Content:** maps compiled with ericw-tools `-lightgrid`; inferred.
- **Size:** M.

#### N34. BSPX lightmap scale and `_lightmap_scale` are ignored **Fixed (#853)**

- **Area:** Model and Renderer. **Kind:** extension (QuakeSpasm and Ironwail
  lack it).
- **`src/`:** absent; `src/core/model/bsp_bspx.ts` uses `RGBLIGHTING` only.
- **QSS:** `Quake/gl_model.c` `Mod_LoadFaces`: `DECOUPLED_LM`, else `LMSHIFT`
  and `LMOFFSET` with the worldspawn `lightmap_scale` default; `LMSTYLE16`
  and `LMSTYLE`. Off with `mod_ignorelmscale 1` (default 0).
- **FTEQW:** `engine/gl/gl_model.c` `Mod_LoadFaces`, `Mod_LoadLighting`.
- **Differs:** by default ericw-tools keeps a vanilla-scale fallback, which
  `src/` draws coarser. With `-novanilla`, `src/` applies an `RGBLIGHTING`
  lump at vanilla offsets: wrong lighting.
- **Content:** maps compiled with ericw-tools 2.0 scale options; inferred.
- **Size:** L.

#### N35. Skyrooms are not drawn **Fixed (#868)**

- **Area:** Renderer and Server. **Kind:** extension (QuakeSpasm and Ironwail
  lack it).
- **`src/`:** absent; `src/render/gl_sky.ts` `Sky_NewMap` reads `sky`,
  `skyname`, `qlsky`.
- **QSS:** `Quake/gl_sky.c` `Sky_NewMap` (`skyroom`); `Quake/gl_rmain.c`
  `R_SkyroomWasVisible`, `R_RenderView`; `Quake/sv_main.c`
  `SV_SetupSkyRoom` adds the skyroom's PVS.
- **FTEQW:** `engine/client/wad.c` `Mod_ParseInfoFromEntityLump` sets cvar
  `skyroom` (default empty); `engine/server/sv_ents.c` opens its PVS.
- **Differs:** a map with a 3D sky room shows the plain sky.
- **Content:** inferred.
- **Size:** L.

### Cosmetic

| # | Area | Kind | `src/` | QSS | FTEQW | Differs | Content | Size |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| N36 **Fixed (#824)** | QuakeC | Extension | absent: `setcolor` #401 (Ironwail lacks it) | `pr_ext.c` `PF_setcolors` | `server/pr_cmds.c` `PF_setcolors` | Rerelease CTF's `TeamSetColor` checks `DP_SV_SETCOLOR`, gets false, and stuffs `color` to the client, which works; QSS and FTE set it server-side, which also covers bots. | 2021 rerelease CTF (read) | S |
| N37 | Client | Extension | `src/core/client/cl_main.ts` `CL_ColorEffectLights`; `pr_edict.ts` `PR_FindSupportedEffects` | `cl_main.c` `CL_RelinkEntities` (`EF_RED` 128, `EF_BLUE` 64, `EF_GREEN`) | `client/cl_ents.c` | DP-style coloured glows are dark. Bits 64 and 128 mean the rerelease's effects in Ironwail and colours in QSS. | Inferred | S **Fixed (#881)** |
| N38 | Sound | Extension | `src/core/sound/snd_dma.ts` `MAX_SFX` 1024, per session | `snd_dma.c` `MAX_SFX` = `MAX_SOUNDS` 2048 | Not checked | A long session across sound-heavy maps loses every new sound past 1024 names. Ironwail has 1024 too. | Inferred | S **Fixed (#850)** |
| N39 | Sound | Extension | absent: `play2` | `snd_dma.c` `S_Init` | `client/snd_dma.c` `S_Play_f` | `stuffcmd("play2 ...")` prints "Unknown command". QuakeSpasm and Ironwail lack it. | Inferred | S **Fixed (#850)** |
| N40 **Fixed (#854)** | Server | Extension | absent | `sv_phys.c`: `sv_gameplayfix_spawnbeforethinks`, `sv_gameplayfix_bouncedownslopes`, `sv_sound_watersplash`, `sv_sound_land` | `server/sv_phys.c`: similar | Configs print "Unknown command"; a mod's `cvar_set` does nothing. QSS's defaults are vanilla. | Inferred | S |
| N41 **Fixed (#821)** | Client | Regression against QuakeSpasm and Ironwail | `src/core/client/cl_parse.ts` `CL_ParseServerMessage` clears `cl.onground` | `cl_parse.c`: commented out, as in QuakeSpasm and Ironwail | Not found | A message with no clientdata reads as "in the air" for `view.ts` and `cl_simonground`. | None specific | S |
| N42 **Fixed (#851)** | Client | Regression against QSS and Ironwail demos | `src/core/client/cl_parse.ts` `CL_Parse_svc_updatestat`: stat 15 is ping on every protocol | `cl_demo.c` mid-map record writes stat 15 as `STAT_ITEMS` (Ironwail the same) | Not checked | A mid-map deathmatch demo shows the items bitmask as ping. | Inferred | S |
| N43 **Decided: as QuakeSpasm (#882)** | QuakeC | FTE only | `src/core/progs/progs.ts` `PR_SetTempString`: 256-slot ring, as QSS and Ironwail | `pr_cmds.c` `PR_GetTempString` (=src) | qclib tempstrings kept until unreferenced | A tempstring kept in a field without `strzone` survives in FTE and is overwritten after 256 more here. | FTE-only mods; inferred | L |

## Decisions

In each of these, `src/` follows one engine (usually id) or a deliberate
choice of its own, and the other engines differ. Each section below stands
alone and recommends nothing; the user's decision is recorded under its
heading. Where a reader did not open an engine for an item, its row says so.
The code changes go in their own PRs.

| # | Question | Decided (2026-12-10) |
| --- | --- | --- |
| D1 | Loose files and paks | As QSS: a directory's loose files above its own paks |
| D1 | A loose `.lit` beside a map in a pak | As QSS: it is used |
| D2 | `sv_aim` default | As QSS: 1 |
| D3 | Dynamic sound channels | As QSS: 128 |
| D4 | Alias model box | As Ironwail: the model's real bounds |
| D5 | CD track 0 | Silence |
| D6 | Game directory with no `pak0.pak` | Allowed; the browser probes for `progs.dat` or `maps/` |
| D7 | Builtins #79 and #80 | QSS numbering: #80 is `infokey`; the rerelease's names bind by name only |
| D8 | `ftos` and `vtos` format | As FTEQW: `Q_ftoa`; `pr_brokenfloatconvert` (default 0) restores `%5.1f` |
| D9 | Rotating pushers | As QSS: only with `DP_SV_ROTATINGBMODEL`, never for the rerelease's progs |
| D10 | `checkextension` answers | As QSS, for the names whose builtins `src/` has; no Arcane Dimensions 1.42 workaround (only the latest AD is supported) |

Also decided (2026-12-10), as QuakeSpasm, from the second pass's gaps:

- N31:
  `SV_RunClientCommand` and `SV_PlayerPhysics` stay unsupported; QuakeSpasm
  calls neither. This does not cover `EndFrame`, which is a separate fix.
- N43: the temp-string ring stays, with no FTEQW lifetime change (QuakeSpasm
  rings too, `Quake/pr_cmds.c` `PR_GetTempString`).

### D1. Loose files and paks

**Decided (2026-12-10):** as QSS. A game directory's loose files rank above its
own paks, and a later game directory ranks above an earlier one. A loose `.lit`
beside a map that is in a pak is used, as QSS.

Every engine searches a list of search paths from the head and takes the
first match. The question is where a game directory's loose files sit
against its own paks, and against a lower directory's paks (`id1` under a
mod).

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/common.c` `COM_AddGameDirectory`, `COM_FindFile` | Links the directory, then pushes each `pak%i.pak` on top; `-game` goes above `id1`. Order: mod paks (highest number first), mod dir, id1 paks, id1 dir. Unregistered, loose files with a `/` are skipped. No `.lit`. | A mod's loose file beats `id1`'s paks. Within one directory, the pak copy beats the loose copy. |
| QuakeSpasm | `Quake/common.c` `COM_AddGameDirectory`, `COM_FindFile`; `Quake/gl_model.c` `Mod_LoadLighting` | Same order as id. Each directory and its paks share a `path_id`; `quakespasm.pak` goes with `id1`'s `pak0.pak`; a `-userdir` copy sits above the basedir. A `.lit` from a lower `path_id` than its map is ignored. | As id. A loose `.lit` beside a map in its own directory's pak loads (same `path_id`), and a mod's loose `.lit` for an `id1` map loads. |
| Ironwail | `Quake/common.c` `COM_AddGameDirectory`, `COM_FindFile`; `Quake/gl_model.c` `Mod_LoadLighting` | As QuakeSpasm, over each of `com_basedirs`; the engine pak goes right after `id1`'s `pak0.pak`. Same `.lit` rule. | As QuakeSpasm. |
| QSS | `Quake/common.c` `COM_AddGameDirectory`, `COM_AddPackage`, `COM_FindFile`; `Quake/gl_model.c` `Mod_LoadLighting` | Pushes the paks first, then links the directory last ("spike -- moved this last"). Order: mod dir, mod paks, id1 dir, id1 paks. Paks from `pak.lst`, `pak%i.pak`/`.pk3`, then any other `*.pak`/`*.pk3` unless `-nowildpaks`; a `pakN.pakdir` folder stands in for a pak. Shareware also skips loose `.dat`. QuakeSpasm's `.lit` rule. | A loose file beats every pak in its own directory and below, so a loose `id1/progs/player.mdl` replaces the one in `id1/pak0.pak`. A mod's loose file beats `id1`'s paks, as in id. |
| FTEQW | `engine/common/fs.c` `FS_AddGameDirectory`, `FS_AddSingleGameDirectory`, `FS_AddPathHandle`, `FS_AddDataFiles`, `FS_FLocateFile`; `engine/gl/gl_model.c` `Mod_LoadLighting` | As QSS: a directory's packages are prepended before the directory itself. `fs_packageprioritisation` (default 1) orders wildcard packages only; `sv_pure` (default empty, so 0) at 1 puts the server's packages first and at 2 uses only them. No cvar found that ranks loose files below paks. With `r_loadlit` (default 1) it takes the shallowest of `%s.hdr`, `%s.lit`, `lits/%s.lit`, with no comparison to the map's depth found. | Single player and `sv_pure 0`: as QSS. With `sv_pure` 1 or 2 the server's packages override loose files. A loose `.lit` loads beside a pak map, also from a lower directory. |
| Icaro | `src/core/pak/pak_fs.ts` `PakFileSystem.findFile`, `#findGameDirFile`, `GAMEDIR_FILES`, `addVirtualFile`, `#ensureLitFile`; `src/core/model/bsp_external.ts` `fromLowerGameDir`; AGENTS.md, Game data | Paks are searched first. Loose files (fetched over HTTP, or stored by the player) get `path_id` 0, below every pak, except `progs.dat` and `csprogs.dat`, which follow `common.c`. `#ensureLitFile` doesn't fetch a `.lit` when the map is in a pak and the `.lit` isn't, and `fromLowerGameDir` would reject it anyway. | A loose file never replaces a pak file of the same name, in its own directory or any other (`progs.dat` and `csprogs.dat` aside). A loose `.lit` beside a map in a pak is never used. |

Under id, QuakeSpasm and Ironwail a mod's loose files beat `id1`'s paks, so
mods that ship loose replacements (a start map, models, sounds, `gfx/`,
`quake.rc` or `default.cfg`; Copper's `quake.rc` loses here,
`archive/architecture-phases-2026-12.md`) work. Under QSS and FTE a loose
file also beats its own directory's paks, so a player's replacement dropped
into `id1/` works too. Under Icaro neither works. Loose `.lit` packs for the
id maps light them in QuakeSpasm, Ironwail, QSS and FTE and are ignored in
Icaro; id has no `.lit` support. Related:
[D6](#d6-a-game-directory-with-no-pak0pak).

### D2. `sv_aim` default (vertical autoaim)

**Decided (2026-12-10):** as QSS: `sv_aim` defaults to 1 (autoaim off).

`PF_aim` (QuakeC `aim()`, which id1's weapons call before firing) keeps the
heading and corrects only pitch toward a target whose direction has a dot
product with the view of at least `sv_aim`. A value of 1 or more turns it
off in practice.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/pr_cmds.c` `sv_aim`, `PF_aim`; `WinQuake/sv_main.c` `SV_Init` | `{"sv_aim", "0.93"}`, about 21.6 degrees each side. (`QW/server/pr_cmds.c` has `"2"`, off.) | Autoaim on. |
| QuakeSpasm | `Quake/pr_cmds.c` `sv_aim`, `PF_aim` | `"1"` ("ericw -- turn autoaim off by default. was 0.93"). | Autoaim off. |
| Ironwail | `Quake/pr_cmds.c` `sv_aim`, `PF_aim` | As QuakeSpasm. | Autoaim off. |
| QSS | `Quake/pr_cmds.c` `sv_aim`, `PF_aim` | As QuakeSpasm; no autoaim cvar or userinfo key found. | Autoaim off. |
| FTEQW | `engine/server/pr_cmds.c` `sv_aim`, `sv_maxaim`, `PF_aim`; `engine/server/sv_main.c` userinfo parse | `"2"` ("Values >1 thus disable auto-aim"), `sv_maxaim` `"22"`. Per client, userinfo `noaim` or `aim` sets the early-out; the search itself uses `sv_aim`. The trace starts at `view_ofs[2]`, not id's `+20`. | Autoaim off. A client's `setinfo aim` only passes the early-out. |
| Icaro | `src/core/server/sv_main.ts` `sv_aim`; `src/core/server/pr_cmds.ts` `PF_aim`; `src/platform/browser/touch/touch.ts` `Touch_AimAssistFrame`; `src/games/shared/menu/menu_cvars.ts` Autoaim row | `"0.93"`, id's. `touch_aimassist` (default `"2"`) writes `sv_aim` only when its level changes, so the default leaves it alone; the Local game menu writes `0.93` or `1`. An online room uses its own default (`0.93`). | Autoaim on, for mouse and touch players alike. |

With `0.93` (id, Icaro) shots whose QC calls `aim()` bend vertically toward
monsters near the crosshair; with `1` or `2` (QuakeSpasm, Ironwail, QSS, FTE)
they go where the player looks. In id's QC that is the shotgun, super
shotgun, rockets, nails and super nails, and grenades only at pitch 0.
Configs that set `sv_aim` behave the same everywhere, and demo playback is
unaffected.

### D3. Number of dynamic sound channels

**Decided (2026-12-10):** as QSS: 128 dynamic channels.

Dynamic channels carry entity sounds (`svc_sound`); ambients and static
sounds have their own. When every dynamic channel is busy, `SND_PickChannel`
steals one.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/sound.h`, `WinQuake/snd_dma.c` `SND_PickChannel` | `MAX_DYNAMIC_CHANNELS 8`. Reuses the same entity and channel; else skips the view entity's sounds for another entity's; else takes the one with least time left. | The ninth simultaneous sound cuts off whichever is closest to ending; the player's sounds are protected from monsters'. |
| QuakeSpasm | `Quake/q_sound.h`, `Quake/snd_dma.c` `SND_PickChannel` | 128 ("johnfitz -- was 8"), `MAX_CHANNELS` 1024; id's picking. | Stealing only past 128. |
| Ironwail | `Quake/q_sound.h`, `Quake/snd_dma.c` `SND_PickChannel` | 128; id's picking, without clearing the old `sfx`. | As QuakeSpasm. |
| QSS | `Quake/q_sound.h`, `Quake/snd_dma.c` `SND_PickChannel` | 128; `MAX_CHANNELS` commented out. QuakeSpasm's picking. | As QuakeSpasm. |
| FTEQW | `engine/client/sound.h` `DYNAMIC_FIRST`, `engine/client/snd_dma.c` `SND_PickChannel` | No limit: reuses the same entity and channel (no -1 case, no view-entity protection), else an idle channel, else grows the array. | No sound is stolen for lack of channels. |
| Icaro | `src/core/sound/sound.ts` `MAX_DYNAMIC_CHANNELS`; `src/core/sound/snd_dma.ts` `SND_PickChannel` | 8, commented as part of how vanilla sounds; id's picking; `MAX_CHANNELS` is QuakeSpasm's 1024. | As id. |

In busy fights id and Icaro cut sounds off once eight play at once, so other
entities' sounds drop out while the player's own are protected; QuakeSpasm,
Ironwail and QSS do so only past 128, and FTE never. It is client-only: no
demo, save or gameplay outcome changes.

### D4. Alias model bounding box and `setmodel`

**Decided (2026-12-10):** as Ironwail: an alias model gets its real bounds, so
`setmodel` on a `.mdl` gives the model's own box.

Two parts: the box `Mod_LoadAliasModel` gives a `.mdl`, and which box
`PF_setmodel` copies into the entity's `mins`, `maxs` and `size`. Only
entities whose QC calls `setmodel` on a `.mdl` and never `setsize` are
affected; the box sets their touch and trace size and the hull that moves
them. The first pass said `PF_setmodel` is the same in all engines; it is
not.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/gl_model.c` `Mod_LoadAliasModel` (also `WinQuake/model.c`); `WinQuake/pr_cmds.c` `PF_setmodel` | `// FIXME: do this right`, then ±16. `PF_setmodel` copies `mod->mins`/`maxs` for every type. | A `.mdl` with no `setsize` gets a 32-unit cube. |
| QuakeSpasm | `Quake/gl_model.c` `Mod_CalcAliasBounds`; `Quake/pr_cmds.c` `PF_setmodel` | Real bounds over every pose. `PF_setmodel` uses `clipmins`/`clipmaxs` for brush models and `mins`/`maxs` for the rest ("johnfitz -- correct physics cullboxes for bmodels"). | A `.mdl` with no `setsize` gets its real extents. |
| Ironwail | `Quake/gl_model.c` `Mod_CalcAliasBounds`; `Quake/pr_cmds.c` `PF_setmodel` | As QuakeSpasm. With `r_enhancedmodels` (default 1) an MD5 or MD3 replacement from the same or a higher game directory is loaded instead, and its bounds are used. | As QuakeSpasm; on a listen server the box can follow an installed replacement. |
| QSS | `Quake/gl_model.c` `Mod_LoadAliasModel`; `Quake/pr_cmds.c` `PF_sv_setmodel`, `sv_gameplayfix_setmodelrealbox` | Real bounds for rendering, then "for setmodel compat with vanilla" `clipmins`/`clipmaxs` ±16. `PF_sv_setmodel` uses the clip box unless `sv_gameplayfix_setmodelrealbox` (default 0; "1 to replicate a quakespasm bug, 0 for actual vanilla compat"). | By default as id. |
| FTEQW | `engine/server/pr_cmds.c` `sv_gameplayfix_setmodelrealbox`, `PF_setmodel_Internal`; `engine/common/com_mesh.c` `Mod_LoadQ1Model` | Cvar default 0 with `HAVE_LEGACY` (the default build), 1 without. At 0, NQ progs get ±16 for a non-`.bsp` model, which the server doesn't load. At 1 it copies the model's bounds, but `Mod_LoadQ1Model` counts only the first animation's poses. QW progs get no size for alias models unless `sv_gameplayfix_setmodelsize_qw` (default 0). | Default build: as id. At 1: real extents from the first animation. |
| Icaro | `src/core/model/mod_alias.ts` `Mod_LoadAliasModel`; `src/core/server/pr_cmds.ts` `PF_setmodel` | ±16 with id's comment; MD5 replacements don't change `mod.mins`. `PF_setmodel` copies `mod.mins`/`maxs` for every type. | As id. |

id, QSS (default), FTE (default build) and Icaro give such an entity a
32-unit cube; QuakeSpasm and Ironwail give it the model's real extents, which
changes what touches it, what traces hit and which hull moves it. Sprites get
their own box in id, QuakeSpasm, Ironwail and QSS; only FTE at 0 gives them
±16. No content was found that relies on either; id1's progs call `setsize`
after `setmodel`.

### D5. CD track 0 (`svc_cdtrack 0`)

**Decided (2026-12-10):** silence: `svc_cdtrack 0` stops the music that is
playing.

A server sends `svc_cdtrack` with worldspawn's `sounds` (track, then loop
track; `WinQuake/sv_main.c` `SV_SendServerinfo`). A map with no `sounds` key
sends 0. The question is what that does to music still playing from the
previous map.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/cl_parse.c` `CL_ParseServerMessage`; `WinQuake/cd_win.c` `CDAudio_Play` | Rejects a bad track ("Bad track number") before stopping anything; a playing track equal to the new one continues. No stop on disconnect. | Track 0 keeps the previous track playing; the same track continues. |
| QuakeSpasm | `Quake/cl_parse.c`; `Quake/bgmusic.c` `BGM_PlayCDtrack`; `Quake/cl_main.c` `CL_Disconnect` | `BGM_PlayCDtrack` starts with `BGM_Stop()`, then tries the CD and `music/track00.<ext>` ("Couldn't find a cdrip for track %d"). `CL_Disconnect` stops music. | Track 0 silences music files; the same track restarts. |
| Ironwail | `Quake/cl_parse.c`; `Quake/bgmusic.c` `BGM_PlayCDtrack` | Before `BGM_Stop()`, resumes if the same track's file is already streaming. Otherwise as QuakeSpasm. | Track 0 silences music; the same track continues. |
| QSS | `Quake/cl_parse.c`; `Quake/bgmusic.c` `BGM_PlayCDtrack` | As QuakeSpasm. | As QuakeSpasm. |
| FTEQW | `engine/client/cl_parse.c` NQ `svc_cdtrack`; `engine/client/m_mp3.c` `Media_NumberedTrack`, `Media_NamedTrack`, `Media_Changed` | Track 0 becomes no track; with both tracks empty, `Media_Changed` stops any CD and, with `music_fade` (default 1), fades out over a second. A jukebox playlist (`HAVE_JUKEBOX`) isn't interrupted; `cls.demotrack` overrides in demos. | A vanilla server's track 0 fades the music to silence. The same-track case was not traced. |
| Icaro | `src/core/client/cl_parse.ts` `CL_Parse_svc_cdtrack`; `src/platform/browser/audio/cd_audio.ts` `CDAudio_Play` | Rejects track 0 (and a track with no URL) before stopping; a playing equal track continues. Commented: "a map without a CD track (svc_cdtrack 0) keeps the music". No music stop on disconnect found. | As id. |

Going from a map with music to one with no `sounds` key, id and Icaro keep
playing the previous track, while QuakeSpasm, Ironwail, QSS and FTE fall
silent (the QuakeSpasm family also prints "Couldn't find a cdrip for track
0"); demos that change maps split the same way. On `changelevel` to a map
with the same track, id, Icaro and Ironwail keep playing, while QuakeSpasm
and QSS restart it. A `map` command disconnects first, and QuakeSpasm,
Ironwail and QSS stop music there; id and Icaro don't.

### Decisions the second pass raised

#### D6. A game directory with no `pak0.pak`

**Decided (2026-12-10):** allow it. In the browser, probe the directory for
`progs.dat` or `maps/` first, so a mistyped `?game=` still doesn't silently
play `id1`.

Related to [D1](#d1-loose-files-and-paks): both decide what a mod shipped as
loose files can do.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/common.c` `COM_AddGameDirectory` | Adds the directory's search path, then `pak%i.pak` until one is missing; paks are optional. | A loose-files mod plays. |
| QuakeSpasm | Not reopened for this. | | |
| Ironwail | Not reopened for this. | | |
| QSS | `Quake/common.c` `COM_AddGameDirectory` | Every named directory is a search path; paks are optional. | A loose-files mod plays. |
| FTEQW | `engine/common/fs.c` `FS_AddSingleGameDirectory` | Opens the directory as a path handle (`VFSOS_OpenPath`); paks are optional. | A loose-files mod plays. |
| Icaro | `src/app/engine_start.ts` (its `COM_InitFilesystem` part); `src/core/pak/pak_fs.ts` `PakFileSystem.addPakSequence`, `gameDirExists`, `listGameDirs`; `src/app/headless_host.ts`; `server/game_server.ts` | No `pak0.pak`, no game directory: `Sys_Error` "... needs its pak0.pak there" (thrown in the headless host and game server). The comment calls it deliberate: HTTP has no directory listing, so a mistyped name would silently play `id1`. The headless host and game server could list the directory. | A mod shipped as loose files (`progs.dat`, `maps/*.bsp`, `quake.rc`, no pak) can't be started with `-game`, `?game=` or `game`. |

In the data folder, `copper/` ships loose `progs.dat`, `csprogs.dat` and
`quake.rc` beside its `pak0.pak` and works only because the pak exists.
Loose-only mods and map packs are inferred to be a common form, not checked.
The rule is in neither this audit's first pass, `archive/engine-by-area.md` nor
AGENTS.md. Changing it is M (Deno can accept any existing directory; the
browser needs a probe or a manifest to keep the typo guard).

#### D7. Builtins #79 and #80

**Decided (2026-12-10):** QSS numbering: #80 is `infokey`. The rerelease's
`finaleFinished` and `localsound` bind by name only.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | Not read for this. | | |
| QuakeSpasm | Not read for this. | | |
| Ironwail | `Quake/pr_cmds.c` builtin table | #79 `finaleFinished`, #80 `localsound` (the rerelease's numbers). | As Icaro. |
| QSS | `Quake/pr_ext.c` `extensionbuiltins`, `PR_EnableExtensions` | `infokey` at #80 for SSQC; the rerelease's `ex_finaleFinished` and `ex_localsound` are `0/*79*/` and `0/*80*/` ("These conflict with core extensions so we don't register them by default"). Rerelease progs are detected, and `PR_NotQEX` then hides `FTE_QC_INFOKEY`. | `infokey` as #80 works; the rerelease's builtins bind by name. |
| FTEQW | `engine/server/pr_cmds.c` `BuiltinList` | #79 `logfrag`, #80 `infokey` (`PF_infokey_s`); `FTE_QC_INFOKEY` gated by `check_notrerelease`. | `infokey` as #80 works. |
| Icaro | `src/core/server/pr_cmds.ts` `pr_extbuiltins` | `["finaleFinished", PF_finalefinished, 79]`, `["localsound", PF_localsound, 80]`, as Ironwail. | `infokey(e, key)` compiled as #80 runs `PF_localsound(e, key)`: for `world` it prints "tried to localsound to a non-client" and returns whatever `OFS_RETURN` last held; for a player it tries to play a sound named after the key. |

The rerelease progs on disk (`id1`, `hipnotic`, `ctf`, `dopa`, `mg1`) never
call #79 or #80 by number; they bind the `ex_*` builtins by name, so QSS's
numbering loses nothing on disk. The content that would use #80 as `infokey`
(QW-style NQ mods for FTE) is inferred; none is on disk. Either numbering is
S.

#### D8. `ftos` and `vtos` number format

**Decided (2026-12-10):** as FTEQW: `Q_ftoa`, with a `pr_brokenfloatconvert`
cvar (default 0) that brings back `%5.1f`.

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/pr_cmds.c` `PF_ftos`, `PF_vtos` | `%5.1f`. | One decimal. |
| QuakeSpasm | Not read in either pass. | | |
| Ironwail | Not read in either pass. | | |
| QSS | `Quake/pr_cmds.c` `PF_ftos`, `PF_vtos`; `Quake/common.c` `Q_ftoa` | With `pr_checkextension` 1 (default), both print with `Q_ftoa`: about nine significant digits, trailing zeros trimmed (0.25 gives `0.25`, 0.1 about `0.100000001`). `PR_ValueString` stays id's. | Many digits. |
| FTEQW | `engine/common/pr_bgcmd.c` `PF_ftos`, `PF_vtos`; `engine/common/common.c` `Q_ftoa` | `ftos` with `Q_ftoa` unless `pr_brokenfloatconvert` 1 (default 0); `vtos` `'%f %f %f'`. | Many digits. |
| Icaro | `src/core/progs/pr_print.ts` `PF_Format5_1f`; `src/core/progs/pr_builtins.ts` `pr_checkextension` | `%5.1f` by `toFixed(1)` (see [C1](#cosmetic) for its rounding details). `src/` also advertises QC extensions (`pr_checkextension` "1"). | One decimal. |

Vanilla content expects `%5.1f`. Extension mods written for QSS or FTE that
pass `ftos` results to `stof`, `cvar_set`, `localcmd` or `infokey` get one
decimal here and more digits there; which mods do so is inferred. The C1
row keeps the tie, `-0` and `nan` details, which matter only while `%5.1f`
stays.

#### D9. Rotating pushers without the extension

**Decided (2026-12-10):** as QSS: pushers rotate only when the progs checked
`DP_SV_ROTATINGBMODEL`, and never for the rerelease's progs.

The first pass's V1 also covered this; the linear-motion half stays in
[V1](#v1-a-rotating-movetype_push-drops-its-linear-motion).

| Engine | File and function | What it does | Consequence for content |
| --- | --- | --- | --- |
| id | `WinQuake/sv_phys.c` `SV_Physics_Pusher` | The rotate path is `#ifdef QUAKE2`; `avelocity` is ignored on pushers. | A stray `avelocity` does nothing. |
| QuakeSpasm | `Quake/sv_phys.c` (first pass) | Ignores `avelocity` on pushers. | As id. |
| Ironwail | `Quake/sv_phys.c` (first pass) | Ignores `avelocity` on pushers. | As id. |
| QSS | `Quake/sv_phys.c` `SV_PushMove`; `Quake/pr_ext.c` `PR_CanPushRotate` | Rotates only when the progs checked `DP_SV_ROTATINGBMODEL` (CSQC always); otherwise warns once and ignores `avelocity`. | Only progs that ask for the extension rotate. |
| FTEQW | `engine/server/sv_phys.c` `WPhys_PushMove`, `WPhys_Push`, `WPhys_PushAngles` | Rotates whenever `avelocity` is non-zero, with no extension check. Only `w->remasterlogic` (set for the 2021 rerelease's progs in `engine/server/pr_cmds.c`) ignores it, as vanilla does. | Any progs rotates, except the rerelease's. |
| Icaro | `src/core/server/sv_phys.ts` `SV_Physics_Pusher`, `SV_PushRotate` | Rotates any pusher with a non-zero `avelocity`. | Any progs rotates, the rerelease's too. |

A mod that sets `avelocity` on a door or platform without the extension spins
in FTE and Icaro and stays still in id, QuakeSpasm, Ironwail and QSS; which
shipped mods do so is inferred. Arcane Dimensions 1.80 checks
`DP_SV_ROTATINGBMODEL`. The rerelease's progs never rotate pushers in
Ironwail, the rerelease reference, or in FTE. `archive/engine-by-area.md`'s QuakeC
Undecided note (whether a mod sets `.avelocity` only after `checkextension`)
is the same question.

#### D10. `checkextension` answers

**Decided (2026-12-10): as QSS, for the names `src/` can keep.** Icaro
supports only the latest Arcane Dimensions, so Ironwail's 1.42 workaround
goes. `pr_qcextensions` (`pr_builtins.ts`) offers them, each only when
every builtin it promises is bound in the asking VM, behind QSS's
`PR_NotQEX` and protocol gates and its `pr_ext_<name>` cvars.
`DP_SV_ROTATINGBMODEL` still says no (D9). Moved here from the second
pass's gaps (it was N14).

- **Area:** QuakeC. **Kind:** extension; refines the existing shared
  `checkextension` row, not a new gap.
- **`src/`:** `src/core/progs/pr_builtins.ts` `PF_checkextension`: true only
  for `FTE_QC_CHECKCOMMAND`, as Ironwail; `PF_checkcommand` matches QSS's.
- **QSS:** `Quake/pr_ext.c` `qcextensions[]`, `PF_checkextension`: 89 names,
  some gated by protocol or by rerelease progs (`PR_NotQEX`); each name has a
  `pr_ext_<name>` cvar (default 1) to block it.
- **FTEQW:** `engine/common/pr_bgcmd.c` `QSG_Extensions[]` (about 230);
  `engine/server/pr_cmds.c` `PF_checkextension` checks the client's or
  server's pext, the `pr_ext_<name>` cvars, and that every listed builtin
  binds.
- **Differs:** AD 1.80 asks for twelve names. QSS answers yes to
  `FTE_SV_POINTPARTICLES`, `DP_TE_PARTICLERAIN`/`SNOW`,
  `DP_SV_ROTATINGBMODEL`, `FRIK_FILE`, `FTE_STRINGS` (some gated), and to
  `DP_QC_GETSURFACE`, `FTE_ENT_SKIN_CONTENTS`, `DP_QC_SPRINTF` and
  `FTE_PART_NAMESPACE_EFFECTINFO`; `src/` says no to all. `src/` has every
  builtin for `DP_QC_ETOS`, `DP_QC_MINMAXBOUND`, `DP_QC_SINCOSSQRTPOW`,
  `DP_QC_ASINACOSATANATAN2TAN`, `DP_QC_VECTORVECTORS`, `DP_QC_SPRINTF`,
  `DP_QC_TOKENIZE_CONSOLE`, `KRIMZON_SV_PARSECLIENTCOMMAND`,
  `DP_QC_AUTOCVARS` and (by protocol) `DP_ENT_ALPHA`/`DP_ENT_SCALE`, and
  declines them as Ironwail does (for AD 1.42's broken DP path). It can't yet
  answer `FTE_STRINGS`, `FRIK_FILE`, `DP_QC_STRING_CASE_FUNCTIONS` or
  `DP_QC_STRFTIME`, though its table tags them. AD 1.80 asks `DP_QC_SPRINTF`
  and `FTE_STRINGS` with no version guard, so answering `DP_QC_SPRINTF` would
  switch its string path. Whether to answer like Ironwail or like QSS is a
  choice, not a fix.
- **Content:** Arcane Dimensions 1.80 (read).
- **Size:** S to answer the set `src/` supports.

## Doc corrections in this PR

`archive/engine-by-area.md` rows fixed in the same PR, by area:

- **Console:** the draw primitives are in `src/core/draw/`, not
  `src/core/client/`.
- **Client:** `client_host.ts` is in `src/core/host/` and the menu in
  `src/games/shared/menu/`; `cl_main.c` and `sbar.c` are Split, not Ported;
  `cl_demo.c` doesn't match QuakeSpasm (no recording while connected);
  `SpectatorMove` never runs (every caller passes spectator false); Ironwail's
  `cl_gun_x`/`y`/`z` aren't ported.
- **Server:** `sv_user.ts` runs each move of a `clc_move` as it reads it, QW
  `SV_RunCmd` style with WinQuake physics, so the QW `SV_RunCmd` row is
  Partial, not QuakeWorld; `SV_Frame` is QuakeWorld's name, WinQuake's is
  `Host_ServerFrame`; `sv_antilag.ts` added; `give` is in
  `src/games/quake/game.ts`.
- **QuakeC:** `traceline` takes id's four arguments (the gap is `tracebox`);
  `pr_cmds.c` also covers `pr_sprintf.ts`. Second pass: the QSS and FTE
  `traceline`/`tracebox` row now says what FTE's `PF_svtraceline` does with
  its third argument (`MOVE_*` bits, passed whole to `World_Move`), its 3- and
  6-argument forms and its extra trace globals, that QSS keeps id's four
  arguments, and that `src/` passes `nomonsters` to `SV_Move` unmasked, so 3,
  or 1 with a higher bit, is an ordinary trace that hits monsters.
- **Net:** there is no `net_numlandrivers` (`NET_Init` fills `net_drivers`);
  the browser drivers are in `src/platform/browser/net/` and
  `src/platform/net/`; `net_main.c` is Split (`net_qsocket.ts`,
  `net_state.ts`).
- **Renderer:** `gl_rmain.c` is Split (`gl_frustum.ts`, `gl_rmirror.ts`);
  more files listed for `gl_rsurf.c` and `gl_warp.c`; the QSS `^` markup row
  was false and now names what `gl_draw.ts` does port (external images as QC
  pics); the FTE particle row's `src/` half was wrong; `r_lightmapwide` is
  settled with nothing to port. Second pass: the FTE particle row's FTE half
  is now read. FTE's `PF_particle` and `CLNQ_ParseParticleEffect` use id's
  wire format, so the direction vector is no difference; the gap is FTE's
  scripted particle system, which `src/` lacks, so the row goes from Partial
  to Not ported (`client/p_script.c`, `p_classic.c`). It stays a separate row
  from the QSS `r_part_fte.c` row.
- **Sound:** the QuakeSpasm `snd_codec.c` row moves to "Already in src/"
  (its codecs decode music, and `src/` plays every format, trackers through
  libopenmpt).
- **Model:** `MAX_MOD_KNOWN` is in `model_cache.ts`; Upstream columns
  completed.
- **Platform:** `sys_determinism.ts` is gone (`Sys_FloatTime` is in
  `sys.ts`); `default.cfg` follows Ironwail's `default_cfg.h`; `gl_vidnt.c`
  also covers `vid_state.ts` and `vid_vsync.ts`; the Ironwail `in_sdl.c` row
  adds the `gyro_*` cvars; the QSS `loc.c` `{#}` row moves to "Already in
  src/".

Counts: 149 rows become 147 (Sound and Platform lose one each); Server gains a
Partial and loses a Not ported; Platform loses a Partial. The second pass
moves one Renderer row from Partial to Not ported (Renderer Partial 4, Not
ported 12). All Partial is 19 and All Not ported is 59.

Not changed in `archive/engine-by-area.md`, though the second pass bears on them:
the Net row "No FTE PEXT handshake" and the Net Undecided note (FTE demo and
server join without PEXT). N1 adds that the handshake gap also costs QSS
demo playback, but the readers gave no replacement text and the question of
joins without PEXT is still open. (N1's fix has since updated that Net row.)

The QuakeC `te_*` row was tagged FTE only; QSS registers the SSQC `te_*`
builtins #405 to 433 too (N16), so it is now QSS and FTE.

## Not covered

- The mission-pack HUDs, most of `cl_pred.c` and `menu.c`, gamma, and pitch
  drift (Client).
- Some Server functions were matched against the C from the reader's
  knowledge rather than reopened: the `sv_user.c` movement functions,
  `SV_movestep`, `kill`, `pause`, `status`, `color`.
- Nothing was run in a browser or against real mod content; who notices is
  reasoned from the code. The second pass read the mods' compiled QuakeC
  (AD 1.80, Copper 1.30, Quoth 2, the rerelease's); Alkaline and progs_dump
  are not on disk, so where they are named it is inferred.
- `archive/engine-map.md` still has the rows this PR corrects here (the NetQuake
  server section, `net_numlandrivers`, `SV_Frame`); it now says
  `archive/engine-by-area.md` is current.
- Two candidate gap rows were not added: QuakeSpasm `cl_parse.c`'s Nehahra
  `U_TRANS` and Ironwail's console cvars (C7). Q64 BSP has no row either. The
  N entries were not added as rows; N1, N14, N15 and N16 refine existing
  ones.
- Second pass, findings: Ironwail's behaviour past 0x7fff alias vertices, and
  whether FTE checks the seam-split vertex count against its 16-bit index
  (B4); what QW clients get from FTE for hand-built statics (B6); whether
  the rerelease QC sets movetype 11 on a player (V10); FTE's same-track
  music behaviour (D5). The cosmetic reader took the `src/` side of C6, C8,
  C14, C16, C18, C19 and C24 from the first pass.
- Second pass, gaps: whether Nehahra's demos contain svcs 37 to 44; FTE's
  handling of svcs 35 and 36 beyond its switch, and its full temp-entity
  list; FTE's runaway-loop limit, `MAX_SFX`, `MAX_SCOREBOARD` and stat 15;
  what AD does with `getsurfacetexture`'s answer and which AD entities use
  skin contents; QuakeSpasm and Ironwail for `MOVETYPE_FOLLOW`, temp entities
  16 and 17, pak names and the no-`pak0.pak` rule; the body of FTE's
  `sv_gameplayfix_multiplethinks`; the water-jump fix and `sv_nostep`;
  ProQuake 0x01 stripping and `V_RestoreAngles` at intermission;
  Half-Life sprites and BSP30, rerelease `.dlc` paths, `+`/`-` cvars, and
  sound attenuation extensions.
