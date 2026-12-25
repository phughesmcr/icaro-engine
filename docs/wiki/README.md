# Engine wiki

What Icaro is, area by area: where each part comes from in Quake and the engines
after it, what Icaro does differently and why, how it works now, and what is
under way or planned. Status is written here and nowhere else.

## Where Icaro comes from

id Software released the source of Quake and QuakeWorld under the GPL.
**FitzQuake** built on GLQuake and raised its limits; **QuakeSpasm** is based on
FitzQuake, and **Ironwail** and **Quakespasm-Spiked** are forks of QuakeSpasm:
one for speed, one for modding extensions. **FTEQW** and **DarkPlaces** are
separate engines that Quakespasm-Spiked takes many of its extensions from.

mrdoob's **three-quake** (January 2026) ported Quake to JavaScript and Three.js.
Icaro forked it in November 2026, moved the engine to TypeScript, and took
features from all of the engines above. Since December 2026 its aim is web games
that you share with a link and play together on most devices, with Quake and its
mods as the proof that the engine works.

## The reference and 0.1.0

**FTEQW is the reference for behaviour, and its compiler, FTEQCC, for QuakeC.**
KEX would be the ideal, but its source is closed. The bar is that Quake and its
expansions, the 2021 rerelease and popular mods (Arcane Dimensions, Copper,
Alkaline, Quoth) play.

- **FTEQW parity is Icaro 0.1.0.** New protocols and engine features come after it.
- What Icaro already has beyond FTEQW stays if removing it would be a regression.
  VR stays too: it helps make the engine competitive.
- A note on these pages that code follows Ironwail, QuakeSpasm or another engine
  records where it was ported from. It doesn't make that engine the reference.

What is left, and what is still undecided: [parity](parity.md).

## Other references

Other engines and sites to look things up in, besides the engines above. They are
here for future work; being listed does not mean that Icaro took anything from one.

Quake in the browser:

- [netquake.io](https://www.netquake.io/): an engine and its public site, based
  on WebQuake ([source](https://gitlab.com/joe.lukacovic/netquake.io)).
- [QuakeShack](https://github.com/quakeshack/engine): an engine in TypeScript.

Documentation and tutorials:

- [The Quake Wiki](https://quakewiki.org/wiki/Main_Page): reference pages,
  including the lists of commands and cvars that [console](console.md) and
  [cvars](cvars.md) compare with.
- [Quake Info Pool](https://www.quake-info-pool.net/home.htm): Maddes's lists of
  bugs in the original engines, QuakeC and maps, with fixes. Last changed in 2006.
- [QuakeSrc](https://web.archive.org/web/20170419051610/http://www.quake-1.com:80/docs/quakesrc.org/):
  an archived copy of its engine and QuakeC tutorials.
- [InsideQC](https://forums.insideqc.com/viewforum.php?f=12): the forum's
  programming tutorials, for engines and QuakeC
  ([archived copy](https://web.archive.org/web/20241127000158/https://forums.insideqc.com/viewforum.php?f=12)).
- [Slipgate Sightseer](https://www.slipseer.com/index.php?articles/): articles on
  making maps, from a community that is still active.

## Pages

| Page                            | What it covers                                                                |
| ------------------------------- | ----------------------------------------------------------------------------- |
| [client](client.md)             | Reading the server, input, the view, prediction's place in it, HUD and menus  |
| [server](server.md)             | The server's frame, physics, player movement, saves, the server in a Worker   |
| [quakec](quakec.md)             | The QuakeC virtual machines, builtins, extensions and client QuakeC (CSQC)    |
| [net](net.md)                   | NetQuake's network layer and protocols, and demos                             |
| [netplay](netplay.md)           | Icaro's protocol, browser-hosted rooms, the lobby, prediction over a network  |
| [renderer](renderer.md)         | Drawing the world, models, particles and the 2D layer on Three.js             |
| [model](model.md)               | Map, model and sprite formats, and replacement assets                         |
| [sound](sound.md)               | Sound effects, music and the audio output                                     |
| [console](console.md)           | Commands, aliases, config files and the console itself                        |
| [cvars](cvars.md)               | Which console variables exist against the older engines, and changed defaults |
| [platform](platform.md)         | Files, paks, game directories, the window, mouse and gamepad                  |
| [web](web.md)                   | The launcher, downloads, stored data, the installed app and hosting           |
| [mobile](mobile.md)             | Touch, phones, gamepads on phones, and WebXR                                  |
| [games](games.md)               | Quake, mission packs, mods, LibreQuake: what runs, and the game modules       |
| [base-content](base-content.md) | Icaro's own free content                                                      |
| [trenchbroom](trenchbroom.md)   | Making maps for Icaro in the TrenchBroom editor                               |
| [agent](agent.md)               | How programs and AI agents play, and the developer tools                      |
| [perf](perf.md)                 | What has been measured, and performance work still open                       |
| [parity](parity.md)             | What separates Icaro from FTEQW, and so from 0.1.0                            |
| [codebase](codebase.md)         | How the source is laid out, wired and changed                                 |

## How status is written

Every page uses these words, and only these:

- **done**: works now.
- **partial**: works in part; the note says what is missing.
- **in flight**: being built now, on a branch or in an open pull request. It
  isn't in the engine yet.
- **planned**: wanted, and not started.
- **missing**: a known gap that nobody has planned.
- **not planned**: decided against, with the reason.

Two marks go with them:

- **(unchecked)**: believed, or built, but nobody has tested it.
- A date on a measurement or a play test: true then, and not repeated since.

**From** in a table names the engines that have the feature: **id** (WinQuake,
GLQuake), **QW** (id's QuakeWorld), **QS** (QuakeSpasm), **IW** (Ironwail),
**QSS** (Quakespasm-Spiked), **FTE** (FTEQW), **DP** (DarkPlaces), **KEX** (the
2021 rerelease) or **Icaro**. It doesn't claim that the others lack it.

## How a page is laid out

1. What the area is, and where it comes from.
2. **In the code**: where to start reading.
3. How it works now, under headings of its own.
4. **Features**: the notable ports and the gaps, not every part of Quake.
5. **In flight and planned**.
6. **Open issues**: known faults, and what hasn't been tested.
7. **Differences from Quake** and **Decisions**: what is deliberate, and why.
8. **Design notes**: the longer documents.

A page leaves out a section it has nothing for.

## Keeping it current

A pull request that changes what a page says edits that page. Say each thing in
one place. Write what is true now: git keeps the history, so a finished piece of
work leaves no progress note, and a pull request's number belongs here only when
the reader needs what is in it. Which file ports which C source is in each
file's Origin line and `@see` tags.
