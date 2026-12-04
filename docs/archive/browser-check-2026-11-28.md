# Browser check, 2026-11-28

A browser check of `dev` at `3c2e5e0`, aimed at what #293–#312 merged without
one: lit water, entity scale, external textures, BSPX, `vid_vsync`, the HUD and
its 2D context-loss redraw, the shader warm-up, music formats, console output,
and a browser-hosted room. Also save and load, the LibreQuake demos and a short
stretch of play. A snapshot.

Nothing was fixed. The [candidate follow-ups](#candidate-follow-ups) are at the
end. The screenshots show LibreQuake only, some with generated test textures or
lighting.

Status since (checked at `dev` `409254d` by reading the code; this check wasn't
rerun). #329–#335 need a client redeploy to reach players (none was done or
checked here), and nothing in them was tried in a live room. Since #332 and #334
the page loads Three.js (minified), nipplejs, zip.js and libopenmpt from
`static/vendor/`, not jsDelivr; the [music check](#music) predates this. Of the
other later changes, two affect what this checked. #322 added a guest limit on
`color` and hid other players' addresses in a guest's `status`, neither tried
here or in any browser. #326 made `gl_flashblend 0` the default, with which the
shader warm-up has one light-count bucket; the [warm-up check](#shader-warm-up)
ran with 1, and #326's own browser checks don't cover the warm-up. Of the
[candidate follow-ups](#candidate-follow-ups) at the end,

- **1** (the dropped guest) is addressed in #317, not confirmed fixed. After the
  download, a client of a remote server now rejoins with
  `src/core/client/cl_reconnect.js`'s retries: 6 attempts in all, the first at
  once and the rest with backoff, then
  `Downloaded the map, but could not rejoin the server`. The natural failure
  wasn't reproduced, and was barely tried (a few connects with no injected
  fault, none of them a delayed `changelevel`), so why the reliable channel
  didn't open is still unknown. #317 ran two tabs on one machine over a local
  lobby, with the guest's pak fetches delayed, and injected a failure by giving
  the guest's copy of the answer a wrong `ice-pwd`: with the fix the next
  attempt got in, and with the old `src/core/client/cl_parse.js` the guest
  stayed disconnected. The injected failure isn't shown to be the one seen here.
  Real networks, TURN, the Cloudflare lobby, phones and other browsers weren't
  tried. #317 listed three things as unfixed. Two are fixed since, with Deno
  tests and fakes only, and neither is shown to have caused this failure.
  **#329:** the host's offer-to-hello deadline is 25 s, as the guest's connect
  deadline is, not 10 s (the 10 s in the [run below](#changelevel-with-a-guest)
  was the old one). **#330:** a disconnect during a retry's connect cancels it
  and ends the retries. WebRTC is aborted at once; WebTransport and WebSocket
  run to their own deadline, and a late socket is closed. **Fixed in #337:**
  `Host_Connect_f` runs `Host_Reconnect_f` only when `CL_EstablishConnection`
  resolves `true` (checked at `a04d782` by reading the code), so a failed or
  cancelled `connect` no longer zeroes `cls.signon`.
- **2** (`ad_tears`) is fixed in #316 for models like this one: when a lazy pak
  opens, the `.bsp` files in subdirectories of `maps/`, other than `maps/test/`
  and `maps/vault/`, are now fetched too, whatever their size. #316 reports that
  a headless host reading AD over HTTP stopped at `rock25.bsp` before the fix
  and signed on after it, and that after it `?game=ad&map=ad_tears` loaded and
  rendered in the desktop app's browser pane. The bug wasn't reproduced in a
  browser before the fix. Paks mounted mid-session, as in this check, weren't
  rerun, nor was the Blob reader (by the code it follows the same rule), and no
  guest joined a room on `ad_tears`. **Still failing:** a brush model over 32
  KiB directly in `maps/` and not named `b_*.bsp` is still deferred, so a QuakeC
  precache of it fails from a lazy pak read by HTTP Range or from a Blob. A scan
  for this update found an `info_player` string in the entities of every such
  file in the local paks over 64 MB (LibreQuake, AD, Quoth and the rerelease),
  so, as #316 says, none there looks like a brush model. Maps to play in other
  subdirectories of `maps/` are now fetched at open too, which uses more memory.
- **3** (literal `%i`) is fixed in #318: `Host_Error`, `Host_EndGame` and
  `Sys_Error` take C-style format arguments, so the two messages quoted below
  print their numbers, as does a third caller that passed arguments,
  `SV_SpawnServer`'s too-many-submodels error (no test of its own). A message
  with no arguments isn't formatted, on purpose (C would format it), so a `%` in
  a name or in a caught error's text survives. `Host_Error` and `Host_EndGame`
  format as `Con_Printf` does; `Sys_Error` handles only `%s`, `%d`, `%i` and
  `%f`, without widths or `%%`. #318 added Deno tests, including both messages
  quoted below, and ran no browser check.
- **4** (the throttled host that reports `visible`) is addressed in #321, not
  shown fixed against real browser throttling. While a tab hosts a room, its
  Worker ticks whether the page is shown or hidden. When it is shown, ticks run
  frames only after the animation loop has left the page idle for 40 ms, until 5
  animation frames in a row come on time, no more than 100 ms apart. WebXR gets
  no tick frames, and single player and joiners have no ticker. C's 0.1 s frame
  clamp is unchanged. #321's browser run, with a host and a guest in the desktop
  app's pane, was **synthetic**: the pane didn't throttle by itself, so
  `requestAnimationFrame` was wrapped in `setTimeout`. With a 500 ms delay the
  final build gave 10.00 s of server time in 10 s, against 2.00 s without the
  fix. #321 lists as not verified: real occlusion in a normal browser, the timer
  fallback while visible, WebXR, and its pacing around long frames (45–95 ms) in
  a browser (the final build's runs had frames of at most 11 ms; tests only).
  Two slow windows seen on an earlier build during guest loads are unexplained.
  By its design, a loop whose frames start more than 100 ms apart but leave the
  page idle for under 40 ms still gets no tick frames, and the timer fallback
  can lose time to long frames.
- **5** (`lq_e1m1`'s water) is closed with no code change: by a comparison of
  the code and the map's data, the port does what Ironwail does (Ironwail
  `3fa96fe3`, port `2e5ee79`; at `409254d` `src/mod_brush.js` is unchanged and
  `src/gl_rsurf.js` differs only in a comment, from #326). Besides the 210
  liquid faces with no lightmap quoted under [Lit water](#lit-water), the map
  has 135 with one, none `TEX_SPECIAL`. So it is a lit-water map in both engines
  (`haslitwater` in `Mod_LoadFaces`), and with `r_litwater 1` the other 210 get
  no lightmap light, so both draw them black, before dynamic lights and fog. The
  investigation found that the pool viewed here is 35 lit faces with dim samples
  (mean 34 of 255, on a flickering light style) and 3 without. A temporary
  headless script there found the port building all 210 black and the pool's lit
  faces matching the map's `.lit` samples. Ironwail wasn't run, nothing was
  compared on screen, and GPU upload and texture coordinates were only read in
  the code.
- **6** (`Connecting to` twice) is fixed in #319: only `CL_EstablishConnection`
  prints it, before `NET_Connect`. Reconnect retries and the rejoin after a map
  download print it too, and loading a save now prints `Connecting to local...`.
  #319 checked `map`, `load` and a `connect` to a closed WebSocket port in
  Chrome; no successful remote join, no WebRTC or WebTransport connect, and no
  retry or rejoin was run there.

The rest is the snapshot.

Several results rest on stand-ins. They are marked **injected** (engine state
changed from the page's console), **fixture** (data generated for this check) or
**synthetic** (a browser event or state faked from script). None of them was
committed.

## Summary

| Area                                | Result                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| Lit water, `r_litwater` 0/1         | PASS                                                                         |
| Entity scale (#299)                 | PASS, injected                                                               |
| External textures (#305)            | PASS: fixture, and one real pack (Arcane Dimensions)                         |
| BSPX lighting (#293)                | PASS for a fixture; no real `RGBLIGHTING` or 2PSB map was available          |
| `vid_vsync` 0/1 (#298)              | PASS                                                                         |
| HUD styles and console              | PASS                                                                         |
| 2D context loss (#311)              | PASS, synthetic                                                              |
| Shader warm-up (#309)               | PASS: no `checkMaterialsReady` or `isReady` error                            |
| Music formats (#300)                | PASS for fixtures; audible output not checked; no CSP to test against        |
| Console output (#310)               | PASS                                                                         |
| Demos, save and load, play          | PASS                                                                         |
| Browser-hosted room: join           | PASS, two tabs in one pane over a local lobby                                |
| Browser-hosted room: hidden host    | PASS, mostly synthetic; the pane hid the host once, for about 2.4 s          |
| Browser-hosted room: guest limits   | PASS                                                                         |
| Browser-hosted room: `changelevel`  | **FAIL** in 2 of 5 changes to a map needing a download: guest stayed dropped |
| Arcane Dimensions `ad_tears` (side) | **FAIL**: `Host_Error`, a model in a lazily read pak                         |

## Setup

- Browser: the Claude desktop app's built-in browser pane
  (Chrome/156.0.8078.100, macOS, Apple Silicon, device pixel ratio 2), viewport
  emulated at 960×720.
- Server: the `static` launch config (`deno task serve`, port 8137), from a
  worktree at `3c2e5e0`. Neither it nor `index.html` sets a CSP (only the client
  Worker's build does).
- Data: the main checkout's `static/librequake`, symlinked. Its version wasn't
  compared with the `fetch-data` pin. The 2021 rerelease (symlinked) was used
  for the MD5 notice, and Arcane Dimensions (symlinked) for external textures.
  Retail id1 under `?base=id1` and the mission packs weren't loaded. No
  screenshots of either set were taken.
- Origin: a `.localhost` name with `?base=librequake`. The pane's storage quota
  (102 MB) is too small for LibreQuake's install, so, as in the
  [content check](browser-check-content-2026-11-27.md), a stand-in manifest in
  OPFS skipped the download and files were read over HTTP. In this setup
  `exec style_ironwail_modern.cfg` and `exec style_ironwail_retro.cfg` printed
  "couldn't exec" (cause not checked), so their cvars were set by hand.
- Driving: console commands, real key presses in menus, the agent API for play,
  and engine modules imported from the page's console to read state.

## Rendering

### Lit water

`lq_e0m1` has lit water (118 lit liquid faces). From (487, 1911, 20), pitch 30,
yaw 90, the frame's mean luma was 78.56 with `r_litwater 1` and 63.65 with `0`.

| `r_litwater 1`                                                  | `r_litwater 0`                                                    |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| ![lit water](browser-check-2026-11-28/01-lq_e0m1-litwater1.jpg) | ![unlit water](browser-check-2026-11-28/02-lq_e0m1-litwater0.jpg) |

`start` also has lit liquid faces (34, on teleporter and drain textures).
`lq_e1m1` has 210 liquid faces with no lightmap. Looking at its pool from (-640,
440, 215), the frame was near black with `r_litwater 1` (mean luma 14.98) and
brighter with `0` (25.93). #303 describes that for such a map; it wasn't
compared with Ironwail here.

### Map comparisons

- `lq_e1m1` matches the [2026-11-27 check](browser-check-2026-11-27.md)'s
  screenshot 05 (mean luma 8.73 then, 8.71 now; regions within 0.4).
- `start` matches its screenshot 04.
- The fog in `demo3` (`lqdm3`) looks consistent with screenshot 10, from a
  different moment. The frame below, from that demo's cutscene, fills the view,
  without the black band the earlier check reported for cutscenes (FAIL B).

![demo3 fog](browser-check-2026-11-28/12-demo3-fog.jpg)

### Entity scale

LibreQuake's `progs.dat` has no `scale` field, so this was **injected**: the
engine's `scale` field offset was pointed at the unused `lip` field of
`monster_army` edicts, followed by a reconnect. The values went from the server
over the wire (protocol 1015) to the client and renderer. Soldiers drew
correctly at 2× and 0.5×, and at 1.5× and 0.5×, scaled about their origins.
Brush models, static entities and demos weren't checked.

| Before                                                         | Injected scales                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------- |
| ![before](browser-check-2026-11-28/03-entity-scale-before.jpg) | ![scaled](browser-check-2026-11-28/04-entity-scale-injected.jpg) |

### External textures

LibreQuake ships no replacement textures.

- **Fixture** pak, mounted over `lq_e0m1`; the installed pixels were read back
  in the engine. A 128×128 replacement for a 64×64 miptex installed; a per-map
  file under `textures/lq_e0m1/` beat the global one; a smaller replacement with
  a `_glow` file installed as texture and fullbright; a liquid (`*water0`, file
  `#water0`) and a model skin (`progs/soldier.mdl_0`) were replaced. No errors.
- **Real pack:** Arcane Dimensions, its paks mounted mid-session over LibreQuake
  (not `?game=ad`). On `ad_chapters`, all five world textures that have a
  replacement held GPU upload data byte-identical to the decoded TGA. These are
  the same size as their miptex. No screenshot.
- Quoth ships replacements too, but no map in its paks uses them, and no id1 or
  AD map checked used three or more. Neither AD's nor Quoth's paks have model
  skin replacements.

![fixture textures](browser-check-2026-11-28/05-external-textures-fixture.jpg)

### BSPX and 2PSB

- LibreQuake's maps do carry BSPX tables, with only a `BRUSHLIST` lump, which
  the engine ignores (30 maps in `pak0`, 24 in `pak1`; #293's description says
  LibreQuake ships no BSPX). They load normally.
- No map in the LibreQuake, id1, mission pack, Quoth, AD or rerelease data
  scanned has an `RGBLIGHTING` lump or the 2PSB format. The rerelease's `mg3`
  has `FACENORMALS` lumps; none of those maps was loaded.
- **Fixture:** `lq_e0m1` with a red-tinted `RGBLIGHTING` lump appended, loaded
  from a pak with `developer 1`, printed `bspx ldr lighting loaded` and
  `Map has lit water`, and drew the world and models in red.
- 2PSB wasn't checked in the browser.

![fixture lighting](browser-check-2026-11-28/06-bspx-rgblighting-synthetic.jpg)

### `vid_vsync`

With the pane displayed (about 120 Hz `requestAnimationFrame`) and
`host_maxfps 250`:

| Setting                        | Host frames per second |
| ------------------------------ | ---------------------- |
| `vid_vsync 1`                  | 114–120                |
| `vid_vsync 0`                  | 248.7–250.1            |
| `vid_vsync 0`, `host_maxfps 0` | 659                    |
| back to `vid_vsync 1`          | 120                    |

`sv.time` advanced at about wall-clock speed. In one first 3 s window under
`vid_vsync 0` it ran at 0.176×; three repeats gave 0.998–1.004. The cause wasn't
established (there was one click in the page in that session, and a pause or the
pane's throttling are both possible).

## HUD and console

`hudstyle 0` is classic, `1` is modern with the ammo counts at the bottom
centre, and `2` is modern with them at the right. `3` (QuakeWorld) isn't ported
and draws the classic bar, so it has no screenshot. LibreQuake's modern config
selects `2`, and its retro config `0`.

| `hudstyle 0`                                                | `hudstyle 1`                                                 | `hudstyle 2`                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| ![classic](browser-check-2026-11-28/07-start-hudstyle0.jpg) | ![modern 1](browser-check-2026-11-28/08-start-hudstyle1.jpg) | ![modern 2](browser-check-2026-11-28/09-start-hudstyle2.jpg) |

The console drew correctly, with no `Client removed` line in what it showed. The
retro settings, set by hand (`r_softemu 3`, `r_scale 4`, model and movement lerp
off, `hudstyle 0`), also drew correctly.

| Console                                             | Retro settings                                                 |
| --------------------------------------------------- | -------------------------------------------------------------- |
| ![console](browser-check-2026-11-28/10-console.jpg) | ![retro](browser-check-2026-11-28/11-start-retro-softemu3.jpg) |

### 2D context loss

**Synthetic.** The 12 source canvases that the HUD and console drew from (the
charset, status bar pictures and console background) were collected, then
cleared by setting each one's width. The HUD vanished while the 3D view carried
on (opaque overlay pixels went from 138,330 to 0). Dispatching `contextrestored`
on each restored all 12 byte for byte, the overlay's hash matched the one
before, and the console drew correctly. Menu pictures weren't tested. A real
context discard wasn't produced.

## Shader warm-up

With `developer 1` and `gl_flashblend 1`, eight map loads each had a cvar
toggled as soon as the warm-up was pending (`r_softemu`, `gl_flashblend`, `fog`
or `r_litwater`), and four of them also got a second `map` command while still
pending. The warm-up started 10–86 programs in 15–291 ms. No error reached the
page or the browser console (only 404s), and no `checkMaterialsReady` or
`isReady` error appeared. Checked only with the pane visible.

## Music

LibreQuake ships only Ogg Vorbis, and no data set here has FLAC, Opus or tracker
music. **Fixtures:** 3 s FLAC and Opus tones, and the MOD and UMX files that
`tests/support/music_fixtures.js` builds.

- LibreQuake's CD track 6 played and looped.
- `music` played the FLAC and Opus files in the media element, with the clock
  advancing and no error.
- MOD and UMX scheduled audio chunks with the `AudioContext` running, and none
  after `music_stop`. libopenmpt was fetched from jsdelivr (`chiptune3@0.8.10`)
  only when the first tracker file played.
- Extensions were tried in the order ogg, opus, mp3, flac, wav, it, s3m, xm,
  mod, umx.
- No `securitypolicyviolation` fired. The dev server sets no CSP, so this says
  nothing about the deployed policy or its WebAssembly allowance.

Audible output wasn't checked, nor was `cd play` with the new formats.

## Console output

- `R_Init` and `R_Init: Three.js renderer ready` printed on separate lines.
- The game console had no `Client ... removed` line across map changes. The
  browser console did (`Client LQ Player removed`), as intended.
- With the rerelease data, `developer 0` and `e1m7` (an MD5 boss loaded) printed
  no influences notice. After a reload with `developer 1`, it printed for
  `progs/boss.mdl` and `progs/shambler.mdl`.
- The usual LibreQuake `Unknown command` lines appeared, and
  `Couldn't load sound/player/slimbrn2.wav` (data).
- A `connect` to a room prints `Connecting to ...` twice, once from
  `Host_Connect_f` and once from `CL_EstablishConnection`.
- In the browser console, the pane still held 70 error entries after the room
  tests. All were failed loads with status 404. Two per page load are the
  expected `pak2.pak` probes; the entries don't show URLs, and not all were
  traced.

## Demos, save and load, play

`timedemo`, with no errors apart from the missing sound above:

| Demo  | Map     | Protocol | Frames | Seconds | fps   |
| ----- | ------- | -------- | ------ | ------- | ----- |
| demo1 | lq_e1m4 | 15       | 2917   | 26.9    | 108.6 |
| demo2 | lq_e2m5 | 15       | 2278   | 19.1    | 119.1 |
| demo3 | lqdm3   | 999      | 1232   | 10.4    | 118.6 |

The attract loop also fetched and played `demo1`, which failed in the 2026-11-27
check.

**Play:** about 75 s of game time on `lq_e1m1`, skill 1 with `god`, through the
agent API in lockstep (`goto` and `attack`): 4 of 49 kills, shells 25 to 17, no
errors. Many `goto` calls to different targets reported being blocked at about
the same point (896, -351); this wasn't investigated.

**Save and load:** after saving, moving, firing and `impulse 9`, `load` restored
health, armour, ammo, items, weapon, kills, secrets, position, angles, the edict
count (402) and 57 push entity positions. Time differed by up to 0.04 s (frames
run after the load). In a second round, only the time (0.01 s) and one of 49
monsters (moved 3 units) differed.

## Browser-hosted room

Two tabs in the one pane, on different `.localhost` origins, through a throwaway
local lobby (`server/lobby_server.js`, plain `ws:` on `127.0.0.1:4533`,
Turnstile off). The host used _Start Game_ with _Host on: This browser_. Nothing
deployed was contacted for the lobby, and no real network was tested.

**Join: PASS.** The guest joined by `?room=CODE`, and later by
`connect "rtc:CODE"`. When the guest doesn't have the world model yet, it
disconnects, downloads it and connects again, so the host logs a closed peer and
then a new one. That is expected.

### Hidden host (#304)

Only one tab shows at a time, but bringing the guest forward did not at first
make the host hidden. For about 40 s its `visibilityState` stayed `visible` and
no `visibilitychange` fired, so the frame loop stayed on
`requestAnimationFrame`. That fell to about 2 callbacks a second, and `sv.time`
ran at about a tenth of wall-clock speed (28.13 to 29.13 over 10 s).

**The pane then reported the host hidden once, for about 2.4 s**, before
anything was faked. During it, `requestAnimationFrame` stopped (its count held
at 548) and `sv.time` kept wall-clock speed (33.10 to 34.10 between two samples
1 s apart), which is the Worker driver's job. The page then reported `visible`
again, and the guest got `The host's game is back`. That is little evidence: two
samples, an unidentified trigger, `isTrusted` not recorded, the driver's name
not read during the window, and the guest's log cleared before it could show the
first notice.

The longer results are **synthetic**: `document.visibilityState` and
`document.hidden` were overridden in the host tab, starting as that window
ended, and `visibilitychange` was dispatched.

- The driver changed to the Worker and `host_tick_worker.js` was fetched.
  `sv.time` advanced 19.02 s in 19.0 s, and the guest's server time also ran at
  wall-clock speed over a 5 s sample.
- In a clean repeat, undoing the override printed
  `This tab was in the background for 48 s` on the host and
  `The host's game is back` for the guest. Applying it again sent the guest the
  background notice. Each arrived once. (The 48 s counts from the first faked
  hide.)

A host hidden for more than a few seconds or hidden on purpose, the wake lock,
the timer fallback, the dynamic resolution restore and the joiner's "Waiting for
the host" notice weren't checked.

**The host stayed in this overridden state, driven by the Worker, for the guest
limit and `changelevel` results below.**

### Guest limits (#294)

| Guest tries                                      | Deathmatch                                                   | Co-op, `sv_guestcheats 0`                          |
| ------------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------- |
| `kick` (by name and by number)                   | refused with no message (id's `deathmatch` gate comes first) | `Only the host can kick.`                          |
| `pause`                                          | `Only the host can pause.`                                   | `Only the host can pause.`                         |
| `god`, `noclip`, `fly`, `notarget`, `give h 250` | nothing happened, no message (id's gate)                     | `Cheats are for the host only.`; health stayed 100 |

- With the host's `sv_guestcheats 1` in co-op, `god` and `give h 200` worked;
  `kick` and `pause` were still refused.
- **Chat:** of seven `say` lines 250 ms apart, four showed, then
  `FloodProt: You can't talk for 10 seconds.` The next two were refused with the
  time left, as was one a few seconds later. A line sent after the lock expired
  showed.
- **Names:** of eight changes 250 ms apart, the last two got
  `You can't change your name that often.` A change after a 6 s wait was
  accepted.
- The host's console `kick # 2` removed the guest.

The alias bypass, `floodprot`, `floodprotmsg`, `say_team` and `tell` weren't
tried.

### `changelevel` with a guest

A `changelevel` to a map both sides already had kept the guest connected. When
the guest has to download the new map, it reconnects, and that sometimes failed:

| `changelevel` to | Guest              |
| ---------------- | ------------------ |
| `lq_e1m1`        | **stayed dropped** |
| `lq_e1m2`        | rejoined           |
| `lq_e1m3`        | rejoined           |
| `lq_e1m5`        | rejoined           |
| `lq_e1m6`        | **stayed dropped** |

(The first change to `lq_e1m1` also switched the room from deathmatch to co-op,
and the guest's download line wasn't captured that time. The join's own download
and reconnect, on `start`, also worked.)

In both failures the host closed the old peer, printed
`WebRTC rtc:peerN: handshake timed out` for the new one (10 s after the change
in the run that was timed), and the guest printed
`WebRTC connect failed: data channel closed` and `CL_Connect: connect failed`
(15 s after it started connecting, in that run). The guest didn't try again. A
manual `connect "rtc:CODE"` worked both times.

The cause wasn't determined. Both tabs were in one pane, over loopback, with the
host in the background of the pane and its hidden state faked, so this needs
repeating with two real windows.

## Candidate follow-ups

Nothing here was fixed. The files are where to start looking, not a diagnosis.

| # | Finding                                                                                                                                                                                                                                                                                                                                              | Files likely involved                                                                                                                                           |
| - | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A room guest can stay dropped after a `changelevel` to a map it has to download: the reconnect times out and isn't retried. Seen 2 times in 5, under the conditions above.                                                                                                                                                                           | `src/core/client/cl_parse.js` (lazy map fetch), `src/platform/browser/net_webrtc.js`, `src/platform/browser/net_rtclobby.js`, `src/core/client/cl_reconnect.js` |
| 2 | `Host_Error: Mod_LoadModel: maps/ad_brk/rock25.bsp not found` on AD's `ad_tears`, though the file is in AD's `pak1.pak`. From the code: paks over 64 MB are read lazily, `maps/*.bsp` entries over 32 KiB are deferred, and a brush model precached by QuakeC is loaded synchronously. Not new in #293–#312. Seen with the paks mounted mid-session. | `src/core/pak.js`, `src/core/server/pr_cmds.js`, `src/core/model.js`, `src/core/client/cl_parse.js`                                                             |
| 3 | `Host_Error` takes no format arguments, so two callers print literal `%i`: `Received signon %i when at %i` (seen) and `CL_ParseStartSoundPacket: ent = %i` (from the code). Old.                                                                                                                                                                     | `src/core/host.js`, `src/core/client/cl_parse.js`                                                                                                               |
| 4 | A room whose host tab still reports `visible` while its `requestAnimationFrame` is throttled runs in slow motion, and the hidden-host driver doesn't start. Seen only in this pane; whether a normal browser does this wasn't checked.                                                                                                               | `src/platform/browser/host_hidden.js`, `main.js`                                                                                                                |
| 5 | Compare `lq_e1m1`'s near-black unlit water under `r_litwater 1` with Ironwail.                                                                                                                                                                                                                                                                       | `src/render/gl_rsurf.js`                                                                                                                                        |
| 6 | A `connect` to a room prints `Connecting to ...` twice. Cosmetic.                                                                                                                                                                                                                                                                                    | `src/core/host_cmd.js`, `src/core/client/cl_main.js`                                                                                                            |

## Not verified

- Safari, Firefox, mobile browsers and WebXR.
- Real networks: NAT traversal, TURN, the deployed lobby, two machines or two
  real browser windows.
- A host tab really hidden for longer than about 2 s, hidden on purpose, or
  occluded.
- Audible output, and music and tracker playback under the deployed CSP.
- A real 2D context discard, and menu pictures after a loss.
- A real `RGBLIGHTING` or 2PSB map.
- Entity scale from real content, on brush models, on static entities or in
  demos.
- External model skins from a real pack.
- Shader warm-up with the page hidden.
- Retail id1 under `?base=id1`, and the mission packs.
