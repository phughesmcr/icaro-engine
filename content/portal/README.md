# The portal game

A game directory over Icaro's base, `portal`: the base's game with a portal
gun. Each player opens two portals, one of each colour, on the world's walls,
floors and ceilings, and a player who goes in through one comes out of the
other. The base itself keeps no weapons. It uses FTEQW's `SOLID_PORTAL` and
`camera_transform`, so the engine side is a port
([games](../../docs/wiki/games.md#the-portal-game)).

The server moves players through, and the client predicts the crossing and
turns its view. Each portal is an oriented sprite, sent to clients like any
entity; the renderer draws the far side through it. What is still open is in
[games](../../docs/wiki/games.md#open-issues).

| File | What it holds |
| --- | --- |
| `qc/portal.qc` | The gun: firing, placing, pairing and closing portals, and their `camera_transform` |
| `qc/progs.src` | The compile order: the base's `.qc` files (`content/base/qc/`), then `portal.qc` |
| `qc/progs.dat` | The compiled QuakeC, committed; written by `deno task base-qc`, never by hand |
| `qc/progs.sha256` | The hash of the base's QuakeC and this folder's, written by the same task |
| `autoexec.cfg` | Binds the second portal to the right mouse button and `q` |
| `gen/` | The pak's build (`deno task portal-build`) and the portal's sprite, generated (`sprite.ts`) |
| `tests/` | The QuakeC's tests |

## Playing it

```bash
deno task portal-build
```

writes `<data>/icaro/portal/pak0.pak` (`$ICARO_DATA`, else `~/.quake`). On the
development server (`deno task serve`) it plays with `?base=icaro&game=portal`;
`deno task client-build-game portal` ships it.

Attack (the left mouse button) opens the first portal, `+button3` (`+use`;
the right mouse button and `q`) the second, each on the press. A shot opens
its portal where it hits, or moves it there.

## Where a portal goes

`portal.qc`'s `Portal_Place`:

- Only on the world, and not on the sky, a door, a `func_wall` or another
  brush entity, which would carry it away.
- The hole is 128 units square (`PORTAL_SIZE`, FTE's; the portal's `.impulse`),
  and lies wholly on one flat face: the hole cuts away all of the world in
  front of it, so one that ran past the face would cut what is there too. A
  hole by an edge or a corner slides along the face until it fits, so a wall's
  portal aimed low stands on the floor, where a player can walk in. A face too
  small for it takes none.
- In front of it, room for a player's box.
- Not over another portal, anybody's: it slides off it, to touch it at most.
- On a wall it stands upright. On a floor or a ceiling its up is the way the
  player looked, so a fall into a floor's portal looking down comes out of a
  wall's upright.

Both portals close when their player dies (a kill or a fall: the base's
`Respawn`), leaves, or the map changes. A player half in a hole that closes or
moves is pushed out of the wall.

The portal entity's fields, for the engine and the client's program, are listed
at the top of `qc/portal.qc`, and follow the engine's [portal contract](../../docs/wiki/quakec.md#portals):
an oriented sprite, `progs/portal.spr`, whose frame is the hole (128 texels at
scale 1, all opaque, its edge a rim in the portal's colour that the renderer
keeps over the far side); the colour in `frame`; the pair's key, the opener's
entity number, in `skin`. It is never the player's `.owner`: traces skip
an entity's owner, so the player couldn't use their own portals.

## How it's built

`progs.dat` is the base's QuakeC and `portal.qc`, compiled together: the
portal's functions wrap the base's (`worldspawn`, `PlayerPreThink`, `Respawn`,
`ClientDisconnect`, `PutClientInServer`) with FTEQCC's `__wrap`, so the base's
QuakeC is not edited. A change to the base's QuakeC changes this program's hash
too, and `deno task base-qc` recompiles both; commit each `progs.dat` with its
`progs.sha256`. The pak holds `progs.dat`, `autoexec.cfg` and the sprite; the rest is the
base's, under it in the search path, `icaro-module.txt` with it.
