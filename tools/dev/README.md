# Developer tools

Tools for building Icaro: scripted sessions that inspect, drive and verify the
engine. Not for playing it ([agent](../../docs/wiki/agent.md)). Web-only: no C
counterpart.

## Run a script

A scenario is a local module whose default export gets `open`:

```js
// $TMPDIR/hub.js
export default async function ({ open }) {
  const s = await open({ base: "icaro" });
  await s.map("start");
  await s.step({ tics: 72, buttons: "forward" });
  return await s.serverEval(async (load) => {
    const { sv } = await load("src/server/state.ts");
    return { map: sv.name, edicts: sv.numEdicts };
  });
}
```

```bash
deno task dev-run "$TMPDIR/hub.js"
```

What the script returns is printed (a string as it is, anything else as JSON),
every session is closed, and a throw exits with status 1. The path is relative
to where the task was typed; a URL or a network share is refused. The script
runs with the runner's permissions: read, write, the data folder's variables and
`--allow-run=deno`, no network.

The server runs in a Worker, in the agent's entry with the dev functions added
(`apps/headless/dev/server_worker_entry.ts`): `eval` runs beside the client and
`serverEval` beside the server, and `dev` calls go where their state is.
The same script runs in a browser, on either renderer (a `ref` from before the
dev entry runs its server on the page):

```bash
deno task dev-run --backend browser --renderer webgl "$TMPDIR/hub.js"
```

The two flags are defaults for `open`; the options a script passes win, and
`--renderer` reaches only browser sessions.

## Tour any content

```bash
deno task dev-tour
```

```bash
deno task dev-tour --base id1 --game ad --renderer webgpu ad_tears
```

`tour.ts` loads each map named, or else every map of the content, turns once
around over 72 tics, and prints each map's load time, errors and warnings. Then
it changes level (`changelevel`) from the first map that loaded cleanly to the
second. It exits with 1 if anything had an error, and with 2 for a bad command
line.

| Flag         | Meaning                                                  |
| ------------ | -------------------------------------------------------- |
| `--base`     | As `open`'s (`librequake`)                               |
| `--game`     | A game directory; headless takes the flag more than once |
| `--browser`  | The browser backend; without it the tour is headless     |
| `--renderer` | `webgpu` or `webgl`; implies `--browser`                 |
| `--tics`     | Tics each map runs, 1/72 s each (72)                     |
| `--timeout`  | Seconds a call may take (120), for very large maps       |

The map list is the engine's, with its small maps and without id's `b_` item
models; with `--game` it leaves out the maps only id1's paks have. A headless
session lists them for a browser tour too, which can't see loose files it hasn't
loaded. A browser tour also takes a shot at each quarter turn, which waits for
the pipeline warm-up and draws the view, and its load time runs to the first of
them. Some maps hold the view still at the start, so the turn does nothing
there.

An error is a `console.error` or uncaught error, a WebGPU error or warning, a
`hostError`, a map that doesn't start, or a failed request. Warnings (the
console's and the engine's `Warning:` lines) are counted and listed, not failed.
A 404 fails LibreQuake and Icaro's base, whose expected ones are left out
already (but for a map's missing `.lit`); on other content it is only listed.
After a failed map the next one gets a new session. A script can use
`dev_tour(options, { each })`, which runs `each(session, map)` on every map.

Headless tours check the game side only. Content other than LibreQuake and
Icaro's base is for local runs: never name it in tests or commit its files.

## Bench A/B

```bash
deno task bench-ab server --ref origin/dev
```

```bash
deno task bench-ab build --ref HEAD~1 --rounds 10 -- -maps start,lq_e1m1
```

`bench_ab.ts` exports the commit `--ref` names (`checkout.ts`) and runs
`tools/bench/<bench>_bench.ts` (or `.js`) on it and on the working tree, uncommitted
changes included: base, tree, base, tree, one fresh process at a time. After a
warm-up run each it times `--rounds` runs a side (5), then prints each timing's
median, lowest and highest on both sides and the tree's median against the
base's. Everything after `--` goes to the bench. Each side runs its own tree's
bench script, and the table says when the two differ. The benches are `build`,
`model`, `nav`, `net`, `qcvm`, `render`, `server` and `world`.

It exits with 1 if a run fails or a checksum (`checksum`, `hash` or `*_check`)
isn't the same in every run on both sides, and with 2 for a bad command line.
`render` and `world` have no checksum, which it says. Other values that differ,
such as counts, are listed without failing.

A delta inside the two sides' spread says nothing. Close what else is using the
machine first.

## `open(options)`

Each session is a child process with its own engine and fresh storage (no saved
config), so one script can hold several.

| Option    | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| `backend` | `"headless"` (the default) or `"browser"`                       |
| `base`    | `"id1"`, `"rerelease"`, `"librequake"` (default) or `"icaro"`   |
| `game`    | A game directory name or a list; the mission packs set flags    |
| `args`    | Headless only: further engine arguments, e.g. `-nomonsters`     |
| `root`    | Run the session from this worktree of the repository (absolute) |
| `timeout` | Milliseconds a call may take before the session is killed (2 m) |

`base: "icaro"` is built from the checkout's `content/base/` when the session opens; the
other bases are read from the data folder. With `base: "icaro"`, `game` is
looked for in `<data>/icaro/<game>/`, beside the built base, as `-base icaro`
does; headless needs only the folder, a browser session one of its
`pak0.pak`, listing or `progs.dat`. Headless has no renderer and
no sound
(`apps/headless/host.ts`). On both backends the game is in lockstep: it
advances only inside `map`, `cmd` and `step`.

## The browser backend

`browser_backend.ts` runs under Deno. It starts a Vite dev server of its own on
a free `127.0.0.1` port, serving the data folder, and opens the game in a
Playwright Chromium with a fresh profile and the sound muted. It needs what
`tools/browser/` needs (`deno install`, then Playwright's Chromium). More
options:

| Option     | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| `renderer` | `"webgpu"` or `"webgl"`; throws if the page ends up on the other  |
| `size`     | `[width, height]` of the page (`[1280, 720]`)                     |
| `headed`   | `true` shows the window, to watch the session (`HEADED=1` too)    |
| `ref`      | Serve this commit, exported to a temporary folder (`checkout.ts`) |
| `checkout` | Serve this checkout instead (an absolute path, with its modules)  |

The page takes its command line from the URL, so there are no `args`, and `game`
is one directory, with a `pak0.pak`, loose files or a `progs.dat`, looked for
under the base (for `librequake`, `<data>/librequake/<game>`; for `icaro`,
`<data>/icaro/<game>`). `open` throws, naming the data folder, when the base's
pak or the game directory is missing, so the launcher never downloads one. A
`ref` with no `package-lock.json` runs `deno install`. An older commit whose
`package-lock.json` differs from the installed modules runs `npm ci`.

Either is served by the Vite installed in it, under its own `deno.json`, never
this tree's.

A `ref` must be merge `cf530da` (the `core/agent` rename to TypeScript
names) or later, for `dev-compare` too: the session calls engine functions by
their current names, so an older commit fails to open with an error such as
`agent.agentAttach is not a function`.

`HEADED=1` shows the window, and `CHANNEL` and `SWIFTSHADER` work as for the
smoke test (`tools/browser/README.md`). `ICARO_URL` uses a server that is
already running, which must be on this machine (`127.0.0.1`, `localhost` or
`[::1]`); `ref` and `checkout` can't be used with it.

## The session

| Method                  | Does                                                          |
| ----------------------- | ------------------------------------------------------------- |
| `map(name)`             | Starts the map and waits for signon; throws if it can't       |
| `cmd(text)`             | Runs console text; returns what it printed, or `(no output)`  |
| `step({ tics, ... })`   | Tics of 1/72 s (0 to 4320, default 1) with an action held     |
| `dev(module, fn, ...a)` | Calls an export of `apps/headless/dev/<module>.ts` in the engine    |
| `eval(fn, arg?)`        | Runs `fn(load, arg)` in the engine                            |
| `serverEval(fn, arg?)`  | `eval` where the server runs: in its Worker                   |
| `shot(file)`            | Browser only: writes a PNG of the page; returns its path      |
| `stats(file)`           | Browser only: its `{ width, height, luminance }`              |
| `mark()`, `log(since?)` | The log's position; the `{ seq, kind, text }` entries from it |
| `request(op, args)`     | Sends any op of the protocol, with its one object             |
| `close()`               | Ends the child (the runner does it too)                       |

`step` takes the play child's `step` arguments in one object
(`apps/headless/mcp/session_child.ts`, the `step` tool's): `tics`, the action
(`buttons`, `yaw`, `pitch`, `face`, `impulse`, `hold`), and the observation's
options: `format` (`"text"`, the default, or `"json"`, an object with the
nearest entities as fields), `ents` (how many, default 10) and `map` (an ASCII
map that many cells across, or `true` for its default size; default none).
Positions in either are rounded to whole units; `dev("edicts", "get", ...)` has
exact ones. A browser session refuses a field of the wrong type; the headless
child refuses only `tics`, `buttons` and `format`, and ignores a wrong `yaw`,
`pitch`, `face` or `impulse`.

The headless child runs the play child's game and ops (`start`, `goto`,
`observe` and the rest, through `request`), so lockstep has one code path.
Every op answers `{ text, tic, hash }`: the tics since the session opened (or
since its last `start`) and the state hash, `written: true` once a `dev`,
`eval` or `serverEval` call may have changed the game since the last `start`
or `map`. The methods above return the text, or the value it holds.

Arguments and results are JSON (a typed array arrives as an object, `NaN` as
`null`). A `dev` function that returns nothing answers `"ok"`, so `null` is
only ever a value the function returned. `dev("edicts", "set", ...)` returns
the fields it wrote, read back, with the edict's `linked` and `alpha`;
`dev("edicts", "get", ...)` has the rest. `eval`'s function is sent as its
source, so it takes no closures: write
it as an arrow or a `function`, and pass values as `arg`. `load(path)` imports
an engine module by its path from the repository root, giving the running
instances of its side: `eval` refuses `src/server/`, which only the Worker
runs. Log kinds are `console`, `warn` and `error` (`console.error`,
`trace`, a failed `assert` and uncaught errors). The browser adds `gpu` (WebGPU
validation errors and warnings) and `http` (failed requests, which include
probes that find nothing, such as the pak after the last one). It logs the
engine console from the moment `open` has the game up, so lines `conPrintf`
printed during startup are missing.

`map` puts the console up at once: the `disconnect` before it leaves the console
down, and lockstep runs no frames to slide it away, so the first shots after a
`map` were of the console. `shot` first draws the screen without a tic, waiting
out a level's pipeline warm-up and its loading plaque (at most 5 s for a plaque
with no warm-up), so the picture isn't the plaque. It draws through
`apps/headless/dev/view.ts`, so a freeze holds ([Capture](#capture)); a `ref` or
`checkout` from before that module (older than `6677668`) can't take shots: the
plain draw it falls back to imports `src/ui/screen/screen.ts`, which those trees
don't have. A relative name goes under
`tools/dev/out/` (gitignored) and may not leave it. `luminance` is the mean of
the picture, 0 to 255. Never commit or publish a shot of registered content.

## Capture

`apps/headless/dev/view.ts` gives the same picture from the same build:

| Call                                          | Does                                                          |
| --------------------------------------------- | ------------------------------------------------------------- |
| `dev("view", "set", { origin, angles, fov })` | Puts the player there in noclip and steps 8 or 10 tics        |
| `dev("view", "freeze", { time, seed, hide })` | Seeds the random numbers, runs to `cl.time`, holds the clocks |
| `dev("view", "draw")`                         | Draws without a tic, frozen if frozen; returns `{ drawn, vieworg, viewangles }` (headless: `drawn` false, the view `null`) |
| `dev("view", "thaw")`                         | Releases the clocks and random numbers; returns `"ok"`        |

```js
await s.map("lq_e1m2");
await s.dev("view", "set", { origin: [128, -391, -160], angles: [0, 90, 0] });
await s.dev("view", "freeze", { time: 8 });
await s.shot("water.png");
```

`set` takes the player's origin, as `setpos` does, and answers
`{ origin, angles, fov, eye, contents }` (`contents` -3 is water), throwing if
the view isn't where it was asked. At least one of the three is given.

`freeze` seeds `sysRandom` and swaps `Math.random` for a seeded one (`seed`,
default 1; each freeze in a session takes a new `Math.random` stream, as
three.js makes its cache keys from it), removes the particles, sets every
entity's `syncbase` to 0 and then runs the game until `cl.time` is `time` (at
most a minute on; left out, the game stays where it is). Give a `time` to
compare two sessions: it lands on the same tic however long the level took to
load, and particles and effects from the run are the same ones. Monsters keep
what they did during the load, so where they are in view set
`sv_freezenonclients 1`, or `nomonsters 1` before `map`. `hide` (default `true`)
leaves out the view weapon, notify lines and FPS counter; the HUD stays.

While frozen, a draw sees `realtime` equal to `cl.time` (so the underwater warp
stops with the game), no frame time and `gl_clear 1` (else a pixel the world
doesn't cover keeps and blends earlier frames); all are put back after it.
three.js keeps a clock of its own, which only its `time` and `deltaTime` nodes
read, and the engine uses neither. `set`, `freeze` and a frozen draw (so `shot`
too) refuse a guest or a remote server ([Writes](#writes)). `thaw` always works;
it leaves the view, the particles and `syncbase` as they are.

### Noise floor

**0: every pixel identical**, at a spawn and underwater (LibreQuake `lq_e1m2`,
1280x720), on WebGPU and on WebGL2. Measured 2026-12-04 in headless Chromium 159
on an Apple M4 Pro (ANGLE Metal), with the script below: four fresh sessions
(two of them 30 tics further on before the freeze, as a slower load leaves one),
two shots of each view in each, every pair of the eight compared (share of
pixels that differ and that differ by more than 2 levels in a channel, mean and
maximum difference, all 0). `start`'s spawn was also byte-identical in three
sessions on both renderers. Without `gl_clear 1` the underwater view differed by
up to 9 levels in 0.007% of pixels. The floor holds on one machine and browser:
measure again on another before relying on it.

```bash
deno task dev-run --backend browser --renderer webgl "$TMPDIR/floor.js"
```

```js
// $TMPDIR/floor.js
import { readFile } from "node:fs/promises";
import { Buffer } from "node:buffer";

const SESSIONS = 4;
const UNDERWATER = { origin: [128, -391, -160], angles: [0, 90, 0] };

// in the page: decodes both PNGs and compares them pixel by pixel
const diff = async (_load, [a, b]) => {
  const pixels = async (base64) => {
    const blob = await (await fetch("data:image/png;base64," + base64)).blob();
    const image = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  const [x, y] = [await pixels(a), await pixels(b)];
  let sum = 0, max = 0, any = 0, over2 = 0;
  for (let i = 0; i < x.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) {
      const e = Math.abs(x[i + c] - y[i + c]);
      sum += e;
      d = Math.max(d, e);
    }
    max = Math.max(max, d);
    if (d > 0) any++;
    if (d > 2) over2++;
  }
  const n = x.length / 4;
  return {
    mean: sum / (3 * n),
    max,
    any: 100 * any / n,
    over2: 100 * over2 / n,
  };
};

export default async function ({ open }) {
  const shots = { spawn: [], water: [] };
  const info = [];
  let last = null;
  for (let n = 0; n < SESSIONS; n++) {
    const s = await open({ base: "librequake" });
    await s.map("lq_e1m2");
    if (n % 2 === 1) await s.step({ tics: 30 }); // as a slower load would leave it
    const spawn = await s.dev("view", "freeze", { time: 5 });
    shots.spawn.push(await s.shot("floor-spawn-" + n + ".png"));
    shots.spawn.push(await s.shot("floor-spawn-" + n + "-again.png"));
    const view = await s.dev("view", "set", UNDERWATER);
    const water = await s.dev("view", "freeze", { time: 8 });
    shots.water.push(await s.shot("floor-water-" + n + ".png"));
    shots.water.push(await s.shot("floor-water-" + n + "-again.png"));
    info.push({
      spawn: spawn.time,
      water: water.time,
      contents: view.contents,
    });
    const bad = (await s.log()).filter((e) =>
      e.kind === "error" || e.kind === "gpu"
    );
    if (bad.length > 0) throw new Error(bad.map((e) => e.text).join("\n"));
    if (last !== null) await last.close();
    last = s;
  }
  const out = { info };
  for (const [name, files] of Object.entries(shots)) {
    const data = [];
    for (const f of files) {
      data.push(Buffer.from(await readFile(f)).toString("base64"));
    }
    const worst = { mean: 0, max: 0, any: 0, over2: 0 };
    for (let i = 0; i < data.length; i++) {
      for (let j = i + 1; j < data.length; j++) {
        const d = await last.eval(diff, [data[i], data[j]]);
        for (const k of Object.keys(worst)) worst[k] = Math.max(worst[k], d[k]);
      }
    }
    out[name] = worst;
  }
  return out;
}
```

## Compare against a commit

```bash
deno task dev-compare --ref origin/dev "$TMPDIR/capture.js"
```

`compare.ts` runs one capture script on a commit and on the working tree, in
browsers, on both renderers (`--renderer webgl` for one), and reports each shot.
The commit is exported to a temporary folder (`checkout.ts`) and served from
there; no worktree is added and no baseline image is kept. The script's default export gets
`{ open, side, renderer }`:

```js
// $TMPDIR/capture.js
export default async function ({ open }) {
  const s = await open({ base: "librequake" });
  await s.map("lq_e1m2");
  await s.dev("view", "freeze", { time: 5 });
  await s.shot("spawn.png");
}
```

`open` is [`open`](#openoptions) with the backend, renderer and served checkout
chosen for it, so naming `renderer`, `ref`, `checkout` or a headless backend
throws. Each shot is a view, matched between the runs by its name, which is a
relative `.png`, used once. Follow [Capture](#capture) so that a build gives the
same picture twice.

The commit is captured twice (`side` is `"ref"`, then `"again"`), then the
working tree once (`"tree"`): three runs of the script for each renderer. What
the commit's two runs differ by is that view's floor. The figures, from
`diff.ts`, take a pixel's difference as its largest in any channel:

| Figure | Meaning                                                    |
| ------ | ---------------------------------------------------------- |
| `over` | % of pixels that differ by more than the floor's `max`     |
| `any`  | % of pixels that differ at all                             |
| `mean` | Mean difference over every channel of every pixel (levels) |
| `max`  | Largest difference (levels)                                |
| `box`  | `left,top,right,bottom` around the `over` pixels           |

A view is `same` if `any`, `mean` and `max` are all no more than the floor's,
else `differs`, with a diff picture: the commit's in dim grey, the `over` pixels
magenta and the others that differ yellow. It is `missing` if one side didn't
take it and `size` if the pictures differ in size. A floor above 0 comes from
one pair of runs, so look at the figures before believing a small difference;
fix the capture rather than rely on it. The task exits with 0 if every view is
`same`, 1 if not, and 2 for a bad command line or a run that failed, which
includes the commit taking different shots in its two runs.

The shots are in `tools/dev/out/compare-*/<renderer>/{ref,again,tree,diff}/`
(gitignored; never commit or publish registered content). Each side loads its
own tree's `apps/headless/dev/` modules: a commit from before one can't use it, so a
compare against one from before `view.ts` (older than `6677668`) gets no shots
([Capture](#capture)). The task has `--allow-env` and may run
`git`, `tar`, `cp` and `npm` for the export, and the script runs with those
permissions.

## MCP server

`agent-mcp`'s `dev` profile (`apps/headless/agent_mcp.ts`,
`apps/headless/mcp/dev_tools.ts`) serves these sessions as MCP tools over
stdio, for a client that would rather call tools than write a script.
`.mcp.json` names it `icaro`; by hand:

```bash
deno task agent-mcp-dev
```

It lists play's tools (`guide`, `start`, `step`, `goto`, `use`, `turn_to`,
`attack`, `observe`, `cmd`, `key`, `menu`; [agent](../../docs/wiki/agent.md)), on
the play child's ops, and these. `guide {topic: "building"}` says how to use
them.

| Tool         | Arguments after `session`                                                                 |
| ------------ | ----------------------------------------------------------------------------------------- |
| `open`       | no `session`; `backend`, `base`, `game`, `args`, `renderer`, `size`, `checkout`, `headed` |
| `step`       | play's, and `format` (`text` or `json`)                                                   |
| `screenshot` | `scale` (0.1 to 1, default 0.5), `file`: a new `.png` name, under `tools/dev/out/`; browser only |
| `log`        | `since`: a cursor, `open`'s or the last `log`'s `next`                                    |
| `dev_read`   | `module`, `fn`, `args` (a list): only what `dev_read`'s description lists                 |
| `dev_write`  | the same, for `dev_write`'s                                                               |
| `close`      |                                                                                           |

`map` is `start` (with `map`, `skill` and a `seed`, headless), `mark` is
`open`'s and `log`'s cursor, and `shot` and `stats` are `screenshot`, which
returns the view as an image (PNG) after the text `{ width, height, luminance }`
of the image, so a black view shows in the text. `scale` shrinks it (a 1280 by
720 view is 640 by 360 by default; a picture over 2 MiB is refused). With
`file` it also writes the same PNG, never over a file there, and the text and
structured output add `path`. `log` caps its output at 8,000 characters of whole entries: `more` counts
those left, and `log` with `since` at its `next` reads on. `cmd` caps its at as
many, and its `from` reads on; its note on the rest and the footer come on top.
Nothing else is paged: `dev_read`, `dev_write` and `step`'s `exact` answer
whole, so ask for the fields you need. Every result ends `tic=N hash=H`, with ` next=C` (the
events' cursor) on an observation, and ` written` after a `dev_write` until the
next `start`. Its structured output has the same facts; `step`'s with
`format: "json"` has the unrounded object as `exact`. A browser session has `start` (no seed or truth),
`step`, `observe`, `cmd`, `guide` and the dev tools, not the macros, `key` or `menu`.

`dev_read` and `dev_write` call only the functions of
`apps/headless/mcp/dev_calls.ts`'s table, which writes their descriptions:
the server checks each call against it, and so does the child before it
imports a dev module (its code is the checkout's); another module or function
is refused with the valid names. A `dev_write`
also asks `devCheckWrite` first, where the server runs. A script's `dev` has
no such list; it can `load` any module anyway. There is no `eval` tool: for
that, write a script. Calls run one at a time, in arrival order. Every
session's processes end with the server, however it ends: a child ends when
its pipe from the server closes, and a browser child's Vite when its pipe from
the child does. A killed server leaves the sessions' temporary folders. `deno task agent-mcp` and `agent-mcp-bench`, the
profiles for playing, have none of these tools.

### In a worktree

Claude Code starts one `icaro` server for each of its sessions, in the
folder of the main checkout, also for a session working in
`.claude/worktrees/<name>` (`.mcp.json` has no way to name the session's folder, and
`CLAUDE_PROJECT_DIR` is the main checkout's too). The server runs that
checkout's `tools/dev/` and its sessions run its engine, so a session in a
worktree that calls `open` plain tests `dev`, not its own branch. It passes its
own folder:

```json
{ "base": "icaro", "checkout": "/path/to/icaro-engine/.claude/worktrees/<name>" }
```

`checkout` (`root` in `dev_open`) runs the session's process from that worktree: its `deno.json`,
`tools/dev/` scripts and engine, for both backends. It must be an absolute path
to a worktree of this repository (the main checkout included); any other folder
is refused, since its scripts would run here: a headless child with its fixed
flags, a browser child with `-A`. A `.git` that is a link, or a `.git` file
that git's own entry for the worktree doesn't name back, is refused too. A
worktree from before this protocol is refused with a note to merge `origin/dev`
into it. Without the MCP, `deno task dev-run` from the worktree runs that
worktree. `ref` is for scripts only (`dev-run`, `dev-compare`), not an MCP
option.

## Writes

`apps/headless/dev/guard.ts` holds the one write check: `devCheckWrite(what)` throws
unless this process runs the server and every client on it is the loopback one.
Anything that changes engine state calls it. `eval` can change anything, so it
always does, in the engine or the page: it needs a map loaded, even to read. A
`dev` function that only reads doesn't.

## Adding a tool

A new tool is a new file, `apps/headless/dev/<name>.ts` (lowercase letters, digits and
`_`), which scripts reach with no registry to edit. Its exports take and return
JSON, and its writes call `devCheckWrite` first. Over MCP it is called only once
its functions are in `apps/headless/mcp/dev_calls.ts`, as reads or writes
(`apps/headless/tests/mcp/dev_tools_test.ts` checks the table against the
modules' exports).

Dev tools are never console commands, cvars, QuakeC builtins or protocol
messages; nothing `apps/web/src/main.ts`, `apps/room-server/game_server.ts` or `apps/headless/agent_mcp.ts`
reaches may import `apps/headless/dev/` (`tools/tests/dev_run_test.ts`); they are not on
`window.icaro`, and no URL parameter loads them.

## The protocol

`apps/headless/mcp/sessions.ts` describes it: one JSON object per line on the child's pipes,
`{ id, op, args }` answered by `{ id, ok, result | error }`. A backend is an
entry in `DEV_BACKENDS` that says what command to spawn, and its child answers
`open` (with the options), the methods above and `close`. A result is
`{ text, tic, hash }`, with `written` after a write and `data`, an observation's
facts as fields. `SESSION_PROTOCOL` is 2 since `data` and `observe`'s `since`; a
child that speaks another is refused. The one listener on
the network is the browser backend's Vite server, on `127.0.0.1`; the headless
child has no network permission. The browser's context refuses HTTP and
WebSocket off this machine (`Dev_BlockOffLoopback`, and `Dev_OffLoopbackProxy`
for a Worker's WebSocket, which Playwright's routes don't see), so a page fails
to reach a lobby, and the log says so.
