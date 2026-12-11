# Mobile

Touch controls, phones, gamepads on phones, and WebXR headsets. The installed
app and offline play are on [web](web.md).

## In the code

- `src/platform/browser/touch/`: `touch.ts`, `touch_editor.ts`,
  `touch_layout.ts`.
- `src/platform/browser/`: `webxr.ts`, `autosave.ts`, `gl_contextloss.ts`,
  `wake_lock.ts`.
- `src/games/shared/menu/`: `menu_draw.ts` and `menu_dispatch.ts` (finger-sized
  taps), `menu_touch.ts` (the Touch Controls page).
- Tests: `tests/platform/browser/`, `tests/platform/browser/touch/`.

## Features

Numbers are the items of [mobile-roadmap](../mobile-roadmap.md), which code
comments cite. Items 8 and 9 (manifest, offline play) are on [web](web.md).

| # | Feature | Status | Notes / PR |
| --- | --- | --- | --- |
| 1 | iOS audio resume after an interruption | done | #180, #231 |
| 2 | Open the menu when a single-player game is hidden | done | #186 |
| 3 | Pixel ratio cap on touch devices (`vid_dprcap`) | done | #181 |
| 4 | Touch controls hidden under a gamepad; rumble | done | #185, #224 |
| 5 | Continuous move stick | done | #187 |
| 6 | Ask for persistent storage after the first save | done | #183 |
| 7 | Rotate-the-device prompt in portrait | done | #188 |
| 10 | Finger-sized menus | done | #208 |
| 11, 12 | Weapon wheel; save, load, console, chat and swim buttons | done | #213 |
| 13 | Reconnect after a lost connection | partial | #210, #239; see Open issues |
| 14 | Autosave on hide, with a Continue offer | done | #211 |
| 15 | WebGL context-loss recovery | done | #214 |
| 16 | Shader warm-up behind the loading plaque | done | #215 |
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

## Open issues

- Only a flagship Android phone has been tried (Galaxy S25 Ultra): no low or
  mid-range phone, and no iOS device. (unchecked)
- Not tried on a phone: installing and a second launch, how vibration feels,
  reconnect, context loss, shader warm-up, quality presets, battery, or heat
  over more than five minutes. Sound and the touch menus work on the S25 Ultra
  ([browser-check-2026-12-11](../browser-check-2026-12-11.md)). (unchecked)
- Tier 3 items 18 to 21 and 24 were checked only in emulation. (unchecked)
- Reconnect to a lobby room, a real change of network and an iOS freeze haven't
  been tried. (unchecked)
- On some tablets a button still clips the weapon column of the modern HUD.
  (unchecked)
- Platform facts to confirm on devices: WebTransport on iOS, fullscreen and
  orientation lock on iPhone, context loss on iOS, and QUIC migration from
  Wi-Fi to cellular. (unchecked)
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

- Notify lines start below the top touch buttons, unlike the C.
- Aim assist is `sv_aim`, off by default ([server](server.md)); the slider
  turns it on.
- `vid_dynres` never expects faster than 60 Hz on a touch-primary device.
- Test a mobile change on an iPhone, as a tab and from the Home Screen, and on
  an Android phone: the roadmap's
  [device test plan](../mobile-roadmap.md#device-test-plan-for-any-mobile-pr).

## Design notes

[mobile-roadmap](../mobile-roadmap.md) (the item and bug numbers);
[perf](perf.md) for the phone's measurements.
