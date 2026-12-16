# Mobile

Touch controls, phones, gamepads on phones, and WebXR headsets. The installed
app and offline play are on [web](web.md).

## In the code

- `src/platform/browser/touch/`: `touch.ts`, `touch_editor.ts`,
  `touch_layout.ts`.
- `src/platform/browser/`: `webxr.ts`, `autosave.ts`, `context_loss.ts`,
  `wake_lock.ts`.
- `src/ui/menu/`: `draw.ts` and `dispatch.ts` (finger-sized
  taps), `touch.ts` (the Touch Controls page).
- Tests: `tests/platform/browser/`, `tests/platform/browser/touch/`.

## Features

Numbers are the items of mobile-roadmap, which code
comments cite. Items 8 and 9 (manifest, offline play) are on [web](web.md).

| # | Feature | Status | Notes / PR |
| --- | --- | --- | --- |
| 1 | iOS audio resume after an interruption | done | #180, #231 |
| 2 | Open the menu when a single-player game is hidden | done | #186. Not while an agent drives the game, which a `?map=` link does only with `?agent=` beside it |
| 3 | Pixel ratio cap on touch devices (`vid_dprcap`) | done | #181 |
| 4 | Touch controls hidden under a gamepad; rumble | done | #185, #224 |
| 5 | Continuous move stick | done | #187 |
| 6 | Ask for persistent storage after the first save | done | #183 |
| 7 | Rotate-the-device prompt in portrait | done | #188 |
| 10 | Finger-sized menus | done | #208 |
| 11, 12 | Weapon wheel; save, load, console, chat and swim buttons | done | #213 |
| 13 | Reconnect after a lost connection | partial | #210, #239; see Open issues |
| 14 | Autosave on hide, with a Continue offer | done | #211. A tab closed outright offers the game's newest stored save ([server-worker](../design/server-worker.md#save-and-load)) |
| 15 | WebGL context-loss recovery | done | #214 |
| 16 | Shader warm-up behind the loading plaque | done | #215, #1066 |
| 17 | `vid_quality` presets | done | #212 |
| 18 | Touch layout editor, custom buttons, profiles | partial | #254; stick zone fixed, the bar buttons only hide, menu button fixed |
| 19 | Gyro aim modes, dead zone, smoothing | done | #247 |
| 20 | Look scaled by screen size, optional acceleration | done | #248 |
| 21 | Bring your own data | done | on [web](web.md) |
| 22 | Dynamic resolution (`vid_dynres`) | done | #241, #454, #456 |
| 23 | Store wrappers (TWA, Capacitor) | later | needs the maintainer's store accounts |
| 24 | Aim assist slider (`touch_aimassist`, sets `sv_aim`) | partial | #250, #872; vertical only, and nothing in a lobby room |
| | WebXR VR with snap turn and turn speed | done | |

The roadmap's confirmed bugs are fixed: B1 #180, B2 #210, B3 #208, B4 and B8
#187, B5 #185, B6 #214, B7 #188.

### How the tier 3 items behave

- **18, layout editor**: Edit Layout on the Touch Controls page, or
  `touch_editlayout`, moves, resizes and hides FIRE, JUMP, the two weapon
  buttons and DOWN. It adds up to 8 custom buttons that run any command (a
  `+command` is held while pressed) and keeps up to 8 named profiles in
  `localStorage` (`icaro_touch_layouts`; `touch_layout <name>` switches).
- **19, gyro**: `touch_gyro` 2 aims only while a finger aims, 3 only while FIRE
  is held; `touch_gyro_deadzone` and `touch_gyro_smooth` both default to 0.
- **20, look curve**: `touch_look_screen` (default 1) scales drag look by
  screen size on touch-first devices whose short side is over 430 CSS px, so
  phones are unchanged; `touch_look_accel` (default 0) adds acceleration.
- **21, bring your own data**: Options, Game data (or `menu_gamedata`) copies
  the player's own paks into OPFS, or IndexedDB where OPFS can't be written, and
  mounts them in place of the fetched URLs. It imports and exports saves,
  `config.cfg` and demos (`navigator.share` where the browser takes the file,
  else a download).
- **22, dynamic resolution**: `vid_dynres` (default 0) steps the 3D
  view's render target between 1 and 0.5 times `?scale=`, and leaves the 2D drawing
  sharp. It times frames on the frame loop's clock, averages blocks of them,
  believes a faster rate only once about 2 s of blocks agree, and gives the full
  scale back when two or more steps end at a floor that is no faster.
- **24, aim assist**: the slider (`touch_aimassist` 0 to 4, default 0) sets
  `sv_aim` (1 to 0.8; level 2 is id's 0.93) and shows the level `sv_aim` is at.
  `sv_aim` defaults to 1 (autoaim off, as QuakeSpasm-Spiked) and a saved level
  is applied at start. Only the browser's own server reads it, and `pfAim`
  adjusts only pitch.

## Open issues

- Two phones have been tried: a Galaxy S25 Ultra, and an iPhone 11 in Safari,
  which holds 60 Hz on both renderers.
  Low-end Android phones aren't a target.
- On the iPhone, WebGPU lost for good after the first 10 s still stops the game
  until the player reloads the page: seen twice, 17 s and 80 s into play.
  Earlier losses reload once by themselves (10 of 134 loads, all recovered).
- Sound works on the iPhone. Not tried there: the silent switch, the Home Screen
  app, fullscreen, a phone call, memory and multiplayer. (unchecked)
- Not tried on any phone: installing and a second launch, how vibration feels,
  reconnect, shader warm-up, quality presets, battery, or heat over more than
  five minutes. Sound and the touch menus work on the S25 Ultra. (unchecked)
- Tier 3 items 18 to 21 and 24 were checked only in emulation. (unchecked)
- Reconnect to a lobby room, a real change of network and an iOS freeze haven't
  been tried. (unchecked)
- On some tablets a button still clips the weapon column of the modern HUD.
  (unchecked)
- Platform facts to confirm on devices: WebTransport on iOS, fullscreen and
  orientation lock on iPhone, and QUIC migration from Wi-Fi to cellular.
  (unchecked)
- WebXR has never run on a headset. (unchecked)
- WebXR sets no foveation or framebuffer scale.

## Projects

| Project | Status | PR |
| --- | --- | --- |
| Mobile performance, multiplayer and UI, with a new HUD | later | |
| Mobile binaries | later | |
| A room link shared through `navigator.share` | later | an idea, unscheduled |
| Opt-in movement aids (bunny hop, rocket jump) | later | an idea, unscheduled |

## Decisions

- Notify lines start below the top touch buttons, unlike the C, and the centre
  print and they start below a client program's HUD along the top.
- The base game's HUD (`content/base/csqc/hud.qc`) is along the top, at the end
  away from the touch buttons, because thumbs cover the lower corners. A client
  program is told the safe area and where those buttons are
  ([quakec](quakec.md#making-a-hud)).
- Aim assist is `sv_aim`, off by default ([server](server.md)); the slider
  turns it on.
- `vid_dynres` never expects faster than 60 Hz on a touch-primary device.
- Test a mobile change on an iPhone, as a tab and from the Home Screen, and on
  an Android phone in Chrome: cold load on 4G; rotate; play E1M1 for 5 minutes,
  then check heat and battery; take a phone call, then check sound; background
  the app for 10 s and for 5 min, in single player and multiplayer; switch from
  Wi-Fi to cellular in multiplayer; record what `netstats` prints after a minute
  of moving (`apps/room-server/README.md`, "Network diagnostics"); pair a
  Bluetooth controller; tap each menu item.

## Design notes

mobile-roadmap (the item and bug numbers;
[deleted](../README.md#deleted-documents));
[perf](perf.md) for the phone's measurements.
