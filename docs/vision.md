# Vision

Icaro is a web-native, general-purpose engine for indie games, based on modern
Quake engines. It runs in V8 with Three.js, because together they run nearly
everywhere, and it builds to binaries for other platforms: desktop now, mobile
later. It has to run well on low-end devices as well as high-end ones.

It is an engine that runs Quake, rather than a Quake engine. Quake, its mods and
the rerelease stay fully supported, because their range makes them the best test
suite an engine could have. Quake is the first game module on the engine, not
the engine itself (see
[architecture-plan.md](architecture-plan.md#target-2026-12)).

The aim is a package that a game depends on, with a manifest of its own that
says which game it is: its name and look, its content and modules, its servers.
It isn't one yet: the browser and the dedicated server choose only from the
modules built in, the launcher still speaks of Quake, and no interface is
promised to stay the same
([what is left](architecture-plan.md#measured-again-1011-2026-12-07)). Until it
is, making a game in a fork isn't a supported route (decided 2026-12-12; its
guide is parked on the `archive/fork-route` branch), and quake.anglezarke.games
and its servers are the engine's showcase. A game uses Quake's formats and
QuakeC.

It began as a JavaScript port of WinQuake (`mrdoob/three-quake`) and aims to be
a modern source port: the original C is where it started, not a limit on how the
code is written. Icaro is open source, and licensing doesn't constrain its
design.

## Goals

- **Quake compatible.** It runs these without issues:
  - the original shareware and retail games (`pak0.pak` and `id1/`);
  - the official mission packs, Scourge of Armagon (`-hipnotic`) and Dissolution
    of Eternity (`-rogue`);
  - Quoth (`-quoth`);
  - the official 2021 rerelease (KEX) content, including the 2026 update
    (`rerelease/`);
  - LibreQuake.
- **Mod compatible.** It supports what modern maps and mods assume. In practice
  QuakeSpasm-level support is the bar, including protocols 666 (FitzQuake) and
  999 (RMQ).
- **Its own standard.** Icaro defines its own protocol and features for Icaro
  games, while still supporting the range of Quake mods. The start of it is
  Icaro's protocol and base content; the rest comes later.
- **Multiplayer without subscriptions or memberships.** Old-school play through
  modern technology: WebRTC, WebSockets, WebTransport, peer to peer.
  - A secure, fast, stand-alone peer-to-peer server: start a match on a phone,
    and a friend joins from a laptop with just a link.
  - Rooms are hosted in the players' browsers; a lobby only lists them and
    connects them. A hosted lobby or relay server set is an option for later.
  - Only Icaro clients and servers talk to each other. Joining a native engine's
    server is not a goal.
- **Configuration through the URL.** `autoexec.cfg`-style settings (see
  [quakestarter's annotated example](https://github.com/neogeographica/quakestarter/blob/main/id1/autoexec-cfg-example-annotated.txt))
  through URL search parameters, limited to settings that are safe to accept
  from a shared link.
- **Many inputs.** Touch, keyboard and mouse, XR.
- **Where it runs.** In the browser at https://quake.anglezarke.games, and as a
  desktop executable (client and server) built with Electron (`desktop/`), which
  supports the original command-line features such as `-hipnotic` as well as
  every engine feature. Mobile binaries come later.
- **Low-end to high-end.** The same build plays well on a cheap phone and scales
  up on a fast desktop GPU. Performance is measured, not assumed.
- **Modern code.** ES2026 and later, written for V8 and Three.js (WebGPU with a
  WebGL2 fallback); a Vite bundle; the engine in TypeScript.

## Content and fidelity

Icaro's own base content and LibreQuake, a free replacement for Quake's data,
are what a player can start without owning anything. Retail Quake and the
rerelease are here for compatibility testing only and are never committed or
served publicly. Each layer of the engine follows its own reference, and Icaro's
own features have none (AGENTS.md, Compatibility and fidelity, and Game data).

## Plans, in order

1. A really good single-player Quake and mod-compatible engine that runs in the
   latest desktop Chrome.
2. Performance: rendering and more.
3. Agent accessibility: people's agents using Icaro through the agent API and
   MCP, which exist and are not yet complete
   ([agent-interface.md](design/agent-interface.md)).
4. Multiplayer that works really well.
5. Mobile: performance, multiplayer, UI (a new HUD).
6. A Three.js deep dive: elite-level Three.js code.

Tools for building the engine itself are not one of these goals. They come when
they speed one up, as Phase 8 in
[archive/architecture-phases-2026-12.md](archive/architecture-phases-2026-12.md)
does now.

## Source ports to learn from

Beyond the references in AGENTS.md:
[NakedWinQuake](https://github.com/atsb/NakedWinQuake),
[ChocolateQuake](https://github.com/Henrique194/chocolate-quake),
[QrustyQuake](https://github.com/cyanbun96/qrustyquake),
[JoeQuake](https://github.com/j0zzz/JoeQuake/),
[vkQuake](https://github.com/Novum/vkQuake),
[FTEQW](https://github.com/fte-team/fteqw) (the source of most extensions modern
mods test for, and it already runs in the browser) and
[DarkPlaces](https://github.com/DarkPlacesEngine/DarkPlaces) (the `DP_*`
extensions).
