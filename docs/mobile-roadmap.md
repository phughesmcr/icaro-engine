# Mobile roadmap

Built except item 23 (store wrappers); status and open work: [mobile](wiki/mobile.md). Full text with history: `git show fe7b366:docs/mobile-roadmap.md`. The bug table and items are
the review and plan as written, before the fixes.

Goal: make Icaro the most mobile-friendly Quake engine.

## Status

- **Tier 3** (each is web-only):
  - 18, HUD layout editor: Edit Layout on the Touch Controls page, or
    `touch_editlayout`, moves, resizes and hides FIRE, JUMP, the two weapon
    buttons and DOWN. It adds up to 8 custom buttons that run any command (a
    `+command` is held while pressed), and keeps up to 8 named profiles in
    `localStorage` (`icaro_touch_layouts`; `touch_layout <name>` switches). The
    move stick's zone can't be edited, the SAVE, LOAD, CON and CHAT bar buttons
    can only be hidden, and the menu button can't be hidden or moved.
  - 19, gyro modes: `touch_gyro` 2 (only while a finger aims) and 3 (only
    while FIRE is held), with `touch_gyro_deadzone` and `touch_gyro_smooth`
    (both default 0).
  - 20, look curve: `touch_look_screen` (default 1) scales drag look by
    screen size on touch-first devices whose short side is over 430 CSS px, so
    phones are unchanged; `touch_look_accel` (default 0) adds acceleration.
  - 21, bring your own data: Options → Game data (or `menu_gamedata`)
    copies the player's own paks into OPFS, or IndexedDB where OPFS can't be
    written, and mounts them in place of the fetched URLs. It imports and
    exports saves, `config.cfg` and demos (`navigator.share` where the browser
    takes the file, else a download).
  - 22, dynamic resolution: `vid_dynres` (default 0) steps the 3D view's
    drawing buffer between 1 and 0.5 times `?scale=` from a frame-time EMA. The
    2D overlay stays sharp. It times frames on the frame loop's clock, averages
    blocks of them, believes a faster rate only once about 2 s of blocks agree
    on it, never expects faster than 60 Hz on touch-primary devices, and gives
    the full scale back when two or more steps end at a floor that is no faster.
  - 24, aim assist: the Touch Controls page's Aim Assist slider
    (`touch_aimassist` 0–4, default 0) sets `sv_aim` (1 to 0.8; level 2 is
    id's 0.93) and shows the level `sv_aim` is at. `sv_aim` defaults to 1
    (autoaim off, as QuakeSpasm-Spiked); a saved level is applied at start.
    Only the browser's own server reads `sv_aim`, so it does
    nothing in a lobby room, and `pfAim` adjusts only pitch, so the help is
    vertical.
## Confirmed bugs

| #  | Bug                                                                                                                                                                                                                                                                                                                                                     | Evidence                                                                                                                       | Effort     |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| B1 | After a call, Siri or an alarm, iOS leaves the AudioContext `interrupted`. `sUnlockAudio` resumes only `suspended`, so taps never bring sound back. Only a hide/show cycle does (`sUnblockSound` handles every state). No `statechange` listener. Code confirmed; the iOS state is assumed.                                                           | `src/core/snd_dma.js:233`, `:277`                                                                                              | S          |
| B2 | A dropped connection (iOS freezes a background page, or Wi-Fi changes to cellular) calls `Host_Error` and drops the player to the menu. There is no rejoin. `pagehide` sends `clc_disconnect` and has no `pageshow` counterpart. Code confirmed; iOS socket behaviour assumed.                                                                          | `src/core/client/cl_main.js:1418`, `src/platform/browser/net_websocket.js:243`, `src/platform/browser/net_webtransport.js:257` | M          |
| B3 | List menus (Options, Load/Save, Touch Controls, Advanced) use 8-unit rows, about 11-12 CSS px on phones: `_uiScale = floor( physH / 240 )` gives 3 at 740x360 DPR 2. `M_RowAt` maps a tap to the exact row, so a slightly-off tap selects the neighbour. The Main, Single Player and Multiplayer menus use 20-unit rows (about 30 CSS px) and are fine. | `src/core/gl_draw.js:129`, `src/games/quake/menu.js:3657-3678`                                                                 | M          |
| B4 | Move-stick speed ramps to 1x, then jumps to 2x (`cl_movespeedkey`) at the run threshold. There is no steady fast walk, and a slight overshoot lurches.                                                                                                                                                                                                  | `src/platform/browser/touch.js:1013-1032`                                                                                      | S          |
| B5 | The touch overlay stays up while a gamepad (Backbone, Kishi) drives, covering the HUD. Only a mouse pointer switches touch mode off (`handlePointerDown`/`handlePointerMove`); gamepad input doesn't, and there is no `gamepadconnected` listener.                                                                                                      | `src/platform/browser/in_web.js:1339-1365`, `:383`                                                                             | S          |
| B6 | No WebGL context-loss handling. If the browser drops the context, the screen goes black until a reload. Lightmaps, the screenwarp framebuffer and `depthRange` state need re-upload on restore. Code confirmed; how often mobile browsers drop the context is assumed.                                                                                  | none in `src/`. `src/platform/browser/vid.js:211`, `src/render/gl_rsurf.js:2458`, `src/gl_screenwarp.js:165` at `1d933a6`      | M          |
| B7 | Portrait plays without a prompt. Orientation lock is only requested with fullscreen, which iPhone Safari tabs are believed not to support (unverified). FOV is vert-locked at 4:3 (`fov_y` ≈ 73.7°), so a 375x812 portrait view gets about 38° horizontal FOV.                                                                                          | `src/core/client/gl_screen.js:478-479`, `src/platform/browser/touch.js:1346`                                                   | S (prompt) |
| B8 | Nit: `touch_size` clamps to 2 but the menu slider stops at 1.6.                                                                                                                                                                                                                                                                                         | `src/platform/browser/touch.js:311`, `src/games/quake/menu.js:2197`                                                            | S          |

## Roadmap, ranked by impact over effort

### Tier 1: quick wins (S)

1. **Fix iOS audio after interruptions (B1).** Resume on any state other than
   `running` or `closed`, and add a `statechange` listener. Deviation: web-only.
2. **Pause on hide in single player** (open the menu or set `sv.paused`). The
   loop already stops while hidden and frametime is clamped on return, but the
   player comes back straight into live action, often mid-fight after a
   notification. Deviation.
3. **Cap DPR on touch devices.** Set `min( devicePixelRatio, 2 )` by default
   with a cvar, and apply the same cap to the 2D overlay canvas
   (`src/platform/browser/vid.js:224`, `:286`, `src/core/gl_draw.js:607`). A
   DPR-3 phone currently renders about 3M pixels per frame. This is likely the
   biggest battery and thermal cost. Deviation, like `?scale=`.
4. **Hide touch controls when a gamepad connects (B5)** and show them on the
   next touch. Add controller rumble through `vibrationActuator` (support on iOS
   unverified).
5. **Smooth the stick (B4).** Make speed continuous up to the run speed, or
   expose `cl_movespeedkey` in the touch menu.
6. **Call `navigator.storage.persist()`** on the first save. Configs and saves
   live only in localStorage (`src/core/cvar.js:33`,
   `src/core/host_cmd.js:1426`). Safari's 7-day script-storage cap can delete
   them for non-installed sites (unverified; https://webkit.org/blog/10218/).
7. **Portrait prompt (B7).** Show a "rotate your phone" overlay in portrait
   while in game. A horizontal FOV floor is the alternative, but that is a
   deviation.
8. **Complete the manifest:** `id`, `description`, a 192 icon, a maskable icon,
   `categories`, `screenshots`, `launch_handler`, and iOS
   `apple-touch-startup-image` splash screens.

### Tier 2: core mobile features (M)

9. **Offline PWA.** Add a service worker that precaches the shell, `src/`,
   `pak0.pak` and the version-pinned three and nipplejs (better, vendor them),
   and runtime-caches `maps/` and music. Repeat launches become instant and the
   game plays in airplane mode. (Whether Chromium still requires a service
   worker for its install prompt is unverified.) The Cache API can't serve Range
   requests, so cache a lazy pak whole or add a Range-from-cache handler.
10. **Touch-sized menus (B3).** Snap taps to the nearest item and add a
    touch-only scale for the 8-unit list menus. Lowering `scr_conheight` barely
    helps: it is floored at 200 (`src/core/gl_draw.js:160`).
11. **Direct weapon select.** Add a hold-to-open weapon wheel on the WPN button,
    or tap the status-bar weapon icons. Today only `impulse 10` and `impulse 12`
    cycle. The 2021 rerelease (per a Nintendo Life update article) and Quad
    Touch (per a forum post) reportedly have a wheel. The commands are
    C-faithful; the UI is a deviation.
12. **In-game overlay buttons** for quick save and quick load (C commands
    `save quick` and `load quick`), console and chat, and swim down
    (`+movedown`, C-faithful).
13. **Survive a lost connection (B2).** On `visibilitychange`, `pageshow` or
    `online`, if the player was in game and the connection is dead, show
    "Reconnecting…" and re-run `connect` to the same room. Fall back to `wss://`
    once if WebTransport fails to open (UDP blocked). The player gets a fresh
    slot: NQ has no identity resume, and server-side resume with score is a
    later L item. Deviation.
14. **Autosave on hide in single player** into a reserved slot, and offer
    "Continue" on the next load. iOS discards background tabs. Deviation.
15. **Context-loss recovery (B6).**
16. **Warm up shaders after map load.** Call `renderer.compileAsync` behind the
    loading screen, including the padded dlight buckets. The comment at
    `src/render/gl_rmain.js:1967` measured 20-250 ms hitches the first time each
    dlight bucket appears.
17. **Quality and battery presets:** one cvar setting DPR cap, `host_maxfps` (30
    or 60), dlight bucket cap (`R_DlightBucket`, `src/render/gl_rmain.js:1999`),
    particle count and anisotropy. Shown in the menu. Deviation.

### Tier 3: differentiators (L)

18. **HUD layout editor with saved profiles.** Drag, resize and hide each
    button; add custom bindable buttons that run any command, for impulses and
    mod commands. CoD Mobile, PUBG Mobile, Fortnite and Delta Touch have one,
    per guides and store listings rather than official docs. This looks like
    Icaro's clearest gap against the field.
19. **Gyro modes.** Always on, only while touching the look area (Fortnite's
    model, ratchet-friendly), only while FIRE is held. Add a gyro dead zone and
    smoothing, as idTech4A++ did in 2026.
20. **Look curve.** A drag-look acceleration curve that scales with screen size,
    so a tablet needs no more finger travel than a phone.
21. **Bring your own data.** A file picker copies `pak1.pak`, mission packs or
    rerelease paks into OPFS or IndexedDB, mounted through a new `pak_reader_t`,
    with `Blob.slice` for the lazy path. This is the only legal route to
    registered Quake on a phone, because that data must never be hosted. Add
    save, config and demo export/import, and `navigator.share` for demos.
22. **Dynamic resolution.** Drive the scale from a frame-time EMA with
    hysteresis and coarse steps, hooked into `hostFrame` and `vidResize`.
23. **Store wrappers.** A TWA for Play (needs item 9 and Digital Asset Links).
    Capacitor for the App Store, bundling only `pak0`. Check Apple guidelines
    4.2 and 5.2 first.
24. **Aim assist slider.** Map a touch-menu setting onto server `sv_aim` values
    (a wider cone) rather than client-side magnetism, so the server stays
    NQ-faithful.

## Device test plan for any mobile PR

Test on an iPhone in Safari, both as a tab and from the Home Screen, and on an
Android phone in Chrome. On each:

- cold load on 4G;
- rotate the phone;
- play E1M1 for 5 minutes, then check heat and battery;
- take a phone call mid-game, then check sound;
- background the app for 10 s and for 5 min, in single player and in
  multiplayer;
- switch from Wi-Fi to cellular in multiplayer;
- in multiplayer, after a minute of moving, record what `netstats` prints on each
  device, `secs` included, reloading the page before another network
  (`server/README.md`, "Network diagnostics");
- pair a Bluetooth controller;
- tap each menu item.
