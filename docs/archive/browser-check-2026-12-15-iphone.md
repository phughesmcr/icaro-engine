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

A fix for each is in the PR named. All five have since been run on the iPhone
(see "The fixes, retested").

| Problem | PR |
| --- | --- |
| WebGPU lost within about 2 s of a page load, with no new adapter until the page is loaded again | #1307 |
| A `?map=` link never autosaves, and doesn't pause when hidden (any browser) | #1308 |
| The canvas stays 304 px high in a 350 px window after Safari's tab bar goes | #1309 |
| The screen wake lock is refused outside a tap, so the screen can lock in play | #1310 |
| JUMP covers the modern HUD's ammo | #1311 |

## The fixes, retested

The same day, on the same phone, with `dev` at `a1f8631f` and #1308 merged in
locally. The steps marked "by hand" used a person's finger in an ordinary Safari
tab, on `dev` at `4bcb3184` with #1308 and #1318 merged in, one run each.

| PR | Result |
| --- | --- |
| #1307 | 134 WebGPU loads finished. 10 lost the GPU while loading, and all 10 were playing after one automatic reload, about 2 to 3.5 s after the page opened. No page reloaded twice. |
| #1308 | One run: a tab switch paused the game and wrote the autosave. Opening the page again offered Continue, and Yes went back to the map. |
| #1309 | The window went 350, 304, 350 px as a second tab opened and closed, and the canvas followed each time (3 runs). Pinching and the on-screen keyboard (by hand) caused no resize. The page didn't zoom. |
| #1310 | By hand: the wake lock was granted on the tap that closed the menu, all three times: at the start, after a pause, and after an app switch. |
| #1311 | At 350 and 304 px the ammo shows and no button covers it or another button. |

What the page recorded for the steps done by hand, and what the person reported:

- Sound: Safari had the audio context as "interrupted" before the first tap.
  That tap set it running, it stopped in the background and ran again on return.
  The person heard sound. Where the silent switch was isn't known.
- Keyboard: it opened from the pause menu (the visible height went from 350 to
  106 px) and closed again, and Back returned to the game. The person said it
  worked properly.
- Pinch: four touches with two fingers, with the page at scale 1 in every
  once-a-second sample.
- Home Screen: hidden for 15 s. The game paused and wrote the autosave, and was
  still paused on return.
- How the game looked rests on the person's word: "Nothing looked wrong."

Found in the retest:

- **Back** on the pause menu did nothing, and the keyboard button closed the
  menu: the browser's simulated mouse press counted as a tap outside the menu.
  Fixed in #1318 and retested, the keyboard by hand.
- The GPU was also lost twice after the first 10 s, about 17 s and 80 s into
  play. #1307 doesn't reload that late, so the game stopped on "Reload the page
  to carry on". The second was in an open tab while a script loaded the game in
  another. How often this happens in normal play isn't known.
- 6 of 55 loads that the test driver opened froze 1 to 3 s in, until the driver's
  session ended. In the one that was traced, the page's main thread and a worker
  stopped together. None of 85 loads that the page opened itself froze, 40 of
  them with the driver polling the page. Unexplained; not seen without the
  driver.

## Not tested

- The silent switch's effect on sound.
- The Home Screen app and fullscreen.
- A phone call and locking the phone.
- Memory, battery and heat.
- Multiplayer, WebTransport included.
