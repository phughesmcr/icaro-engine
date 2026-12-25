# Parity with FTEQW

FTEQW is Icaro's [reference](README.md#the-reference-and-010), and matching it is
version 0.1.0. This page points at the gaps; the linked rows hold their status.

## What is left

Each item comes from a row that names FTE or, where marked \*, from a row whose
command, cvar or builtin, or its counterpart, is in FTEQW's source. That an item is
needed for parity is inferred from this: its behaviour wasn't compared.

- **The rerelease** ([games](games.md#the-2021-rerelease)): ctf's score display and
  team prompt\*, the episode list in `mapdb.json`\*. Its `.kpf` archive, with zip
  and pk3, is on [platform](platform.md#features).
- **Server** ([server](server.md#features)): clipping against rotated brush models
  ([spec][rotating]), `sv_nqplayerphysics`, the `pm_*` and `sv_gameplayfix_*`
  settings, `viewmodelforclient`, objects through `SOLID_PORTAL`, `EXT_DIMENSION_*`
  ([spec][extensions]), entities from a second BSP file ([spec][external]).
- **QuakeC** ([quakec](quakec.md#extensions-and-builtins)): the builtins marked missing
  or partial, `addprogs` among them ([spec][multiprogs]), what else the server
  lacks\*, and the partial areas of [client QuakeC](quakec.md#client-quakec).
- **Client** ([client](client.md#features)): centre print codes, `setattachment`'s
  tags, `in_bind`, `bf` with a colour\*, crosshair shapes\*, demo speed and seeking\*,
  the speed meter\*, spectators\*.
- **Drawing** ([renderer](renderer.md#features)): `svcfte_particle2`, `3` and `4`,
  trails and emitters on an entity with no model, `.dds` images\*, `r_drawflat`\*.
- **Models** ([model](model.md#features)): the rest of IQM, BSPX `BRUSHLIST`, normals
  and `ENVMAP` ([spec][bspx]), replacement models\*, `_pants` and `_shirt` images\*.
- **Sound** ([sound](sound.md#features)): a sound's time offset, pitch and velocity.
- **Console** ([console](console.md#commands-icaro-doesnt-have)): alias arguments and
  `$` macros, `defer`, `saveconfig`, `setinfo` and the like, `envmap`\*,
  `vid_restart`\*, and cvar descriptions ([features](console.md#features)).
- **Protocol** ([net](net.md#features)): agreeing on FTE extensions\*, and the demo
  extensions that Icaro refuses.

Some rows name features of QuakeSpasm or Ironwail that FTEQW's source doesn't have by
name, so they aren't part of parity: `fov_adapt`, `map_checks`, `sv_netsort`,
`r_quadparticles`, `skies`, `joy_flick*` and `r_softemu_*`.

## Deliberate differences

Where Icaro keeps another engine's behaviour on purpose:

- **Skyrooms.** In both engines the skyroom's camera moves with the viewer by the
  room's parallax. Icaro's server, like Quakespasm-Spiked's, sends what is seen from
  where the camera is; FTEQW's sends what is seen from the room's fixed point, so it
  can leave out things the moved camera sees.
- **Bouncing missiles** (`MOVETYPE_BOUNCEMISSILE`, 11). In Icaro, as in
  Quakespasm-Spiked, gravity pulls one down and it rests on the first floor it hits. In
  FTEQW it does neither, except with the rerelease's programs, whose gibs use 11. id's
  released engine stops at this movetype; its unused `QUAKE2` code has no gravity for it
  and rests it only once it bounces slower than 60 units a second.

## Not compared yet

- **Extensions.** Of the 230 names in FTEQW's `QSG_Extensions`, Icaro's
  `checkextension` offers 70 (25 December 2026). The other 160 aren't all gaps: some
  name features that Icaro has but doesn't vouch for, and some are for other games.
- **Cvars.** [Cvars](cvars.md) compares names and defaults with id's, QuakeSpasm's and
  Ironwail's, not FTEQW's.
- **Behaviour.** Nothing measures how close Icaro's play is to FTEQW's, so nothing yet
  says when parity is reached.

## Open questions

For the owner to decide:

- Do FTEQW's features for other content count: Half-Life, Quake II, Quake III and
  Hexen II, terrain, rigid-body physics, plugins, split screen, QTV and MVD?
- Some features were marked **not planned** before FTEQW became the reference:
  [menu QuakeC](client.md#features), [shadow maps](renderer.md#features),
  [MD3 and BSP30](model.md#features), QuakeWorld's [packets and demos](net.md#features)
  and some [console commands](console.md#features). Does that stand?
- [Normal and gloss maps](renderer.md#features), which FTEQW has, are planned for after
  1.0. Should they come before 0.1.0?
- Must Icaro speak FTEQW's network protocol, or only play the same content over its
  own? Is [voice chat](sound.md#features) needed?
- The rerelease's bots and `.nav` monster paths go beyond FTEQW, whose builtins for
  them are stubs ([design](../design/rerelease-bots-nav.md)). Do they wait until after
  0.1.0?
- Should defaults that follow id or Ironwail (each page's Decisions) move to FTEQW's?

## Sources

FTEQW at `f09ac7c` (its source, and the documents in its
[`specs/`](https://github.com/fte-team/fteqw/tree/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs)),
and the [FTEQCC manual](https://www.fteqcc.org/dl/fteqcc_manual.txt).

[rotating]: https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs/rotating-brushes.md
[external]: https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs/spawning-entities-from-external-bsps.md
[extensions]: https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs/qc_extensions.txt
[multiprogs]: https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs/multiprogs.txt
[bspx]: https://github.com/fte-team/fteqw/blob/f09ac7cccd2d713ddf881d3f1324703082c2cfe4/specs/bspx.txt
