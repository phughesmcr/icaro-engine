# Browser check, 2026-12-15: an iPhone 11 in Safari

A check of `dev` at `b0a9fd37`, the merge of #1300, on a real iPhone: the first
run on an iOS device and in real Safari. A snapshot.

## Setup

- iPhone 11, iOS 27.0.1, Safari, as a tab in landscape: 896 x 350 CSS pixels at
  ratio 2.
- The production client with LibreQuake, served over the USB cable and driven
  by a script.

## Summary

It runs at 60 Hz on both renderers, the touch controls work, and autosave
works once the agent API is detached. Five problems were found.

| Measured | WebGPU | WebGL2 |
| --- | --- | --- |
| Frame time on `lqdm4`, first run, median / 95th percentile | 17 / 24 ms | 17 / 32 ms |
| The same, second run | 17 / 17 ms | 17 / 17 ms |
| Frame time on `lq_e1m1`, median / 95th percentile | 17 / 17 ms | 17 / 17 ms |
| Input to visible reply on `lq_e1m1`, median / 95th percentile | 34 / 36 ms | 33 / 52 ms |
| Page loads that lost the GPU | 4 of 33 | 0 of 10 |

- Each frame run is 1,440 frames. Why the first two were less even isn't known.
- Input was measured with the server in its Worker.
- Five minutes of combat on `lqdm4` with WebGPU stayed at 60 fps to the end.
  The GPU's median was about 9.8 ms a frame.
- The autosave was written after switching tabs, going to another page and
  closing the tab.

## Problems found

A fix for each is in the PR named. None of the fixes has been run on the
iPhone.

| Problem | PR |
| --- | --- |
| WebGPU lost within about 2 s of a page load, with no new adapter until the page is loaded again | #1307 |
| A `?map=` link never autosaves, and doesn't pause when hidden (any browser) | #1308 |
| The canvas stays 304 px high in a 350 px window after Safari's tab bar goes | #1309 |
| The screen wake lock is refused outside a tap, so the screen can lock in play | #1310 |
| JUMP covers the modern HUD's ammo | #1311 |

## Not tested

- Sound by ear: the script's taps don't count as a person's, so audio never
  started.
- The Home Screen app and fullscreen.
- Switching apps, a phone call and locking the phone.
- Memory, battery and heat.
- Multiplayer, WebTransport included.
