---
name: icaro-browser-check
description: Check Icaro in a real browser - the automated smoke test, then the game in the desktop app's browser pane driven through window.icaro. Use after a change to rendering, audio, input, touch, menus, HUD, the intro page or multiplayer UI, or when asked for a browser check of dev or of a set of merged PRs.
argument-hint: "[what to check, e.g. PR numbers or a feature]"
---

# Browser check

What to check: $ARGUMENTS

Tests cover logic only; this is how rendering, audio, input and UI changes get
seen. Say in the PR or report what you checked this way and what you didn't.

## 1. Set up

- In a worktree, run `deno task worktree-setup` first. It gives the worktree its
  own `node_modules` and links the main checkout's `apps/room-server/*.pem`. In the main
  checkout: `deno install` once.
- Game data isn't in the checkout: every checkout reads the data folder
  (`$ICARO_DATA`, else `~/.quake`). Run `deno task fetch-data` if it has no
  `librequake/`. It is shared and the user's own: don't add fixtures to it or
  delete anything in it. Put generated test files in `$TMPDIR`.

## 2. Automated smoke test first

```bash
deno task smoke
```

It runs WebGPU then WebGL2, first through Icaro's base from the built client
(map, console, menu, HUD, offline reload; it overwrites
`apps/web/dist/`), then, from its own Vite on a free port, through the
attract demo, `lqdm2`, fog on and off, and two map changes on LibreQuake
(skipped, and said so, when LibreQuake isn't fetched). It fails on console
errors, page errors, unexpected 404s and WebGPU validation errors
(`tools/browser/README.md`). The first time on a machine:
`npx playwright install chromium`. `SMOKE_RENDERERS=webgl` narrows it. If it
fails, that is the first finding; read `tools/browser/out/`.

## 3. Scripted checks

For anything to be repeated, compared or run on both renderers, write a
`dev-run` script instead of clicking (`tools/dev/README.md`):

```js
// $TMPDIR/check.js
export default async function ({ open }) {
  const s = await open({ base: "librequake" });
  await s.map("lq_e1m1");
  await s.step(72);
  await s.shot("lq_e1m1.png");
  return { stats: await s.stats("lq_e1m1.png"), log: await s.log() };
}
```

```bash
deno task dev-run --backend browser --renderer webgpu "$TMPDIR/check.js"
```

Then again with `--renderer webgl`. `open`'s `ref` serves another commit for a
before/after pair, and `eval` reads any engine module of the running game. Read
the shots (`tools/dev/out/`) as well as the numbers.

## 4. Interactive check in the browser pane

- Start the `static` launch config with `preview_start`. It has `autoPort`, so
  each worktree gets its own free port and origin. The local server's
  LibreQuake counts as installed there, so nothing is downloaded: a `?map=`
  link starts the game straight away, and a plain URL shows the launcher
  once, whose focused "Play" starts Icaro's base (name `?base=librequake` for
  LibreQuake).
- To step the game or use `goto`, open the page with `?agent=lockstep` or
  `?agent=realtime` (`?map=lq_e1m1&skill=1&agent=realtime`). The server runs in
  a Worker, and only `?agent=` links the agent to it: without the link a
  lockstep step can't wait for the Worker, so it throws. `lockstep` starts
  frozen between steps; `realtime` runs until `icaro.attach("lockstep")`.
- URL parameters: `?map=lq_e1m1`, `?agent=lockstep|realtime`,
  `?renderer=webgpu|webgl`, `?base=librequake|id1|rerelease|icaro`,
  `?game=rogue|hipnotic|quoth|<dir>`, `?skill=0-3`, `?sw=off` (unregisters the
  service worker if a stale module is suspected).
- Drive the game through `window.icaro`, not through deep `/src/...` imports
  (paths move; the agent API doesn't). `icaro.help()` lists it. The useful
  calls:
  - `await icaro.cmd("map lq_e1m1")`: runs a console command and returns what
    it printed. Use it for cvars too (`r_dynamic 0`, `fog 0.05 0.3 0.3 0.3`).
  - `icaro.observe()`: status line, `ui=` (game, console, menu), nearby
    entities.
  - `icaro.key("escape")`, `icaro.menu("Single Player")`: menus.
  - On a page opened with `?agent=lockstep` or `?agent=realtime`:
    `await icaro.new_game("lq_e1m1", 1)`, `icaro.attach("lockstep")`, then
    `await icaro.step(...)` and `await icaro.goto(n)` move the player to what
    you need to see. `goto` works in lockstep only. `icaro.attach("realtime")`
    runs the game again.
  - `icaro.screen_rgba(84)`: a small RGBA frame, for a numeric check (mean
    brightness, "is it black") without a screenshot.
  - `window.cls`, `window.cl`, `window.renderer` are there for debugging.
- Wait for "loaded" before judging a frame: the client is signed on and has
  rendered some frames since (`icaro.observe()` shows the map), not after a
  fixed delay.
- Read errors with `read_console_messages` and failed loads with
  `read_network_requests` after each step, not only at the end.
- If the pane is hidden, the page runs as a background tab: animation frames
  throttle and timing is meaningless. Show the pane before measuring anything,
  and use `read_page` / `get_page_text` rather than screenshots while hidden.
- Screenshots: take them for the visual claims you make. For a before/after
  comparison, change one cvar and keep the camera still.
- Multiplayer: two tabs in the pane can host and join a browser-hosted room.
  The `lobby` launch config (port 4433) needs `apps/room-server/{cert,key}.pem`.
- Touch and mobile: `resize_window` with the `mobile` preset emulates a phone's
  touch points and user agent, not its GPU or CPU. Reset to `desktop` when done.

## 5. Data

LibreQuake is the default and always available. id1, the mission packs and the
rerelease exist only if the data folder has them; say when a check needed
registered data you didn't have. Never commit or upload any of it, screenshots
of it included.

## 6. Report

For a check inside a feature PR: a short list in the PR body under
**Verification** and **Not verified**.

For a standalone check of `dev`: a docs-only PR with
`docs/browser-check-<date>.md`, headed by the commit checked, and an index line
in `docs/README.md` (earlier reports, in `docs/archive/`, show the format).
Sections: Summary, Setup (browser, GPU backend, data,
commit), one section per area checked (what was done, what was seen, with
screenshots in `docs/browser-check-<date>/`), Candidate follow-ups (each with
the files likely involved), and Not verified. Don't fix anything in that PR.

Always state what wasn't covered: real phones and headsets, other browsers
(Safari, Firefox), a real GPU when the pane uses another, registered data,
live WebTransport.
