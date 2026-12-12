# Browser check, 2026-12-11: WebKit and Firefox

A check of `dev` at `a745ded`, the merge of #1007, in engines other than
Chromium. Safari and Firefox had never been run. No iPhone was available, so
Playwright's WebKit (Safari 27.2's engine) stands in for Safari. A snapshot.

Nothing was fixed in this PR.

## Summary

- **WebKit, single player:** works on both renderers with no console, page,
  request or WebGPU errors. WebGPU really is used (not the WebGL2 fallback).
  The attract demo, `lqdm2`, fog, a map change to `lq_e1m1` and the menu all
  draw as they do in Chromium.
- **WebKit, rooms:** WebKit hosts a room and joins one over WebRTC, but in
  this setup only when the other side offers a real local address. When
  Chromium hosts with its default hidden (mDNS) addresses, WebKit can't reach
  it, and the player sees "Could not connect to the room". The reverse is
  the same. WebKit gathered no public (STUN) address either. Whether real
  Safari on another network joins is not known (see
  [Candidate follow-ups](#candidate-follow-ups)).
- **Firefox:** not run. Playwright's Firefox 159 exits at start with "Could
  not find profile folder", whatever profile folder it is given.

## Setup

- macOS 27.2 on Apple Silicon. Playwright 1.65.1 with its WebKit (build 2388,
  reporting Safari 27.2) and Firefox (build 1572, Firefox 159), headless, at
  1280 x 720, from `tools/browser/lib.js`'s Vite server on `127.0.0.1`.
- LibreQuake from the data folder. Commit `a745ded`.
- Rooms: the local WebSocket lobby (`deno task lobby`,
  `ws://localhost:4433/mp`). The host used the menu: Multiplayer, New Game,
  Host on: This browser, Listed: Private (code). The guest opened the room
  link and said yes to the link's lobby.
- The scripts were throwaway Node scripts, not committed.

## WebKit, single player

For each renderer: the attract demo (`lq_e1m4`), then `?map=lqdm2`, fog on
(`fog 0.05 0.3 0.3 0.3`) and off, `map lq_e1m1`, and the menu.

| | WebGPU | WebGL2 |
| --- | --- | --- |
| Backend in use | WebGPU | WebGL2 |
| Attract demo loaded | 6.7 s | 6.1 s |
| `lqdm2` loaded | 2.8 s | 2.3 s |
| Errors | none | none |

Both renderers drew the same frames (mean brightness 21 in `lqdm2`, 16 in
`lq_e1m1`; fog raised it to 24). Headless WebKit drew 30 frames a second on
both, which says nothing about real Safari's frame rate.

![lqdm2 in WebKit with WebGPU](browser-check-2026-12-11-webkit/lqdm2-webgpu.png)

One line in WebKit's log, at start: "Game data: The operation failed for an
unknown transient reason (e.g. out of memory)." That is OPFS failing to open
(`udOpenStore`, `src/platform/browser/userdata.ts`). The store then falls back
to IndexedDB with no further error. Playwright's contexts are ephemeral, so
this may not happen in real Safari.

## WebKit, rooms

| Host | Guest | Result |
| --- | --- | --- |
| Chromium | Chromium | joined: ping 17 ms, no loss (the control) |
| Chromium | WebKit | "Could not connect to the room" |
| Chromium, real local addresses | WebKit | joined: ping 33 ms, no loss |
| WebKit | Chromium | room created; the guest couldn't connect |

- WebKit's only ICE candidate was its own mDNS `.local` host address: no
  server-reflexive address from `stun:stun.cloudflare.com:3478`. Its checks
  then failed against Chromium's mDNS address. With Chromium started with
  `--disable-features=WebRtcHideLocalIpsWithMdns`, ICE connected.
- After joining, both players walked, turned and jumped for about ten
  seconds. WebKit's prediction error was 0.46 units mean and 3.43 at p95,
  against 0.08 and 0.14 for a Chromium guest. Headless WebKit ran at about
  30 frames a second, so this isn't comparable yet.
- The failure is shown to the player and the guest is left on the Online
  menu.

## Firefox

Not run. Playwright's Firefox (`firefox-1572`, Firefox 159) exits
immediately with "Could not find profile folder". It does this with the
profile Playwright makes, with one in `/tmp`, and with `-CreateProfile`. No
Firefox is installed on this Mac to try instead.

## Candidate follow-ups

- **Safari joining across networks.** WebKit gathered no STUN address here.
  If real Safari doesn't either, it can only join rooms through TURN. Check
  with real Safari and a host on another network, and look at the ICE
  configuration (`src/platform/browser/net/net_rtclobby.ts`, the lobby's
  `lobby/lobby_rtc.ts`).
- **Two browsers on one machine.** Rooms between different engines on the
  same machine fail because neither resolves the other's mDNS address. Real
  players on one LAN resolve them through the OS, so this may only affect
  tests. A cross-engine room test would need real local addresses or a TURN
  server.
- **The OPFS message.** "Game data: The operation failed for an unknown
  transient reason (e.g. out of memory)" reads as an error, but the IndexedDB
  fallback works. It could name the fallback instead
  (`src/platform/browser/userdata.ts`, `udOpenStore`).
- **Firefox.** Reinstall Playwright's Firefox, or install Firefox, and rerun.

## Not verified

- Real Safari (macOS or iOS), any iPhone or iPad, and a low-end phone.
- Firefox.
- Frame rates and timing in WebKit: the runs were headless.
- Sound, touch, gamepads, fullscreen, pointer lock, install and offline play
  in WebKit.
- A room across networks, TURN, and a WebKit host with a hidden tab.
- Registered data, and live WebTransport (WebKit has none).
