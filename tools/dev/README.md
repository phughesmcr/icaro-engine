# Developer tools

Tools for building Icaro: scripted sessions that inspect, drive and verify the
engine. Not for playing it (`docs/agent-interface.md`). Web-only: no C
counterpart.

## Run a script

A scenario is a local module whose default export gets `open`:

```js
// $TMPDIR/hub.js
export default async function ({ open }) {
  const s = await open({ base: "icaro" });
  await s.map("start");
  await s.step(72, { buttons: "forward" });
  return await s.eval(async (load) => {
    const { sv } = await load("src/core/server/server.ts");
    return { map: sv.name, edicts: sv.num_edicts };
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
`--allow-run=deno,node`, no network.

The same script runs in a browser, on either renderer:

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
around over 72 tics, and prints each map's load time, errors and warnings. It
exits with 1 if a map had an error, and with 2 for a bad command line.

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
`Host_Error`, a map that doesn't start, or a failed request. Warnings (the
console's and the engine's `Warning:` lines) are counted and listed, not failed.
A 404 fails LibreQuake and Icaro's base, whose expected ones are left out
already (but for a map's missing `.lit`); on other content it is only listed.
After a failed map the next one gets a new session. A script can use
`dev_tour(options, { each })`, which runs `each(session, map)` on every map.

Headless tours check the game side only. Content other than LibreQuake and
Icaro's base is for local runs: never name it in tests or commit its files.

## `open(options)`

Each session is a child process with its own engine and fresh storage (no saved
config), so one script can hold several.

| Option    | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| `backend` | `"headless"` (the default) or `"browser"`                       |
| `base`    | `"id1"`, `"rerelease"`, `"librequake"` (default) or `"icaro"`   |
| `game`    | A game directory name or a list; the mission packs set flags    |
| `args`    | Headless only: further engine arguments, e.g. `-nomonsters`     |
| `timeout` | Milliseconds a call may take before the session is killed (2 m) |

`base: "icaro"` is built from the checkout's `base/` when the session opens; the
other bases are read from the data folder. For now `game` can't be used with
`base: "icaro"`: its base folder is the session's temporary one, which has no
game directories. Headless has no renderer and no sound
(`server/headless_host.js`). On both backends the game is in lockstep: it
advances only inside `map`, `cmd` and `step`.

## The browser backend

`browser_backend.js` runs under Node. It starts a Vite dev server of its own on
a free `127.0.0.1` port, serving the data folder, and opens the game in a
Playwright Chromium with a fresh profile and the sound muted. It needs what
`tools/browser/` needs (`npm ci`, `npx playwright install chromium`). More
options:

| Option     | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| `renderer` | `"webgpu"` or `"webgl"`; throws if the page ends up on the other  |
| `size`     | `[width, height]` of the page (`[1280, 720]`)                     |
| `ref`      | Serve this commit, exported to a temporary folder (`checkout.js`) |
| `checkout` | Serve this checkout instead (an absolute path, with its modules)  |

The page takes its command line from the URL, so there are no `args`, and `game`
is one directory with a `pak0.pak`, looked for under the base (for `librequake`,
`<data>/librequake/<game>`). `open` throws, naming the data folder, when a pak
is missing, so the launcher never downloads one. A `ref` whose
`package-lock.json` differs from the installed modules runs `npm ci`.

`HEADED=1` shows the window, and `CHANNEL` and `SWIFTSHADER` work as for the
smoke test (`tools/browser/README.md`). `ICARO_URL` uses a server that is
already running, which must be on this machine (`127.0.0.1`, `localhost` or
`[::1]`); `ref` and `checkout` can't be used with it.

## The session

| Method                  | Does                                                          |
| ----------------------- | ------------------------------------------------------------- |
| `map(name)`             | Starts the map and waits for signon; throws if it can't       |
| `cmd(text)`             | Runs console text; returns the console lines it printed       |
| `step(tics, action?)`   | Tics of 1/72 s (0 to 4320) with `Agent_Step`'s action         |
| `dev(module, fn, ...a)` | Calls an export of `src/app/dev/<module>.ts` in the engine    |
| `eval(fn, arg?)`        | Runs `fn(load, arg)` in the engine                            |
| `shot(file)`            | Browser only: writes a PNG of the page; returns its path      |
| `stats(file)`           | Browser only: its `{ width, height, luminance }`              |
| `mark()`, `log(since?)` | The log's position; the `{ seq, kind, text }` entries from it |
| `request(op, ...args)`  | Sends any op of the protocol                                  |
| `close()`               | Ends the child (the runner does it too)                       |

Arguments and results are JSON (a typed array arrives as an object, `NaN` as
`null`). `eval`'s function is sent as its source, so it takes no closures: write
it as an arrow or a `function`, and pass values as `arg`. `load(path)` imports
an engine module by its path from the repository root, giving the running
instances. Log kinds are `console`, `warn` and `error` (`console.error`,
`trace`, a failed `assert` and uncaught errors). The browser adds `gpu` (WebGPU
validation errors and warnings) and `http` (failed requests, which include
probes that find nothing, such as the pak after the last one). It logs the
engine console from the moment `open` has the game up, so lines `Con_Printf`
printed during startup are missing.

`shot` first draws the screen without a tic, waiting out a level's pipeline
warm-up, so the picture isn't the loading plaque. A relative name goes under
`tools/dev/out/` (gitignored) and may not leave it. `luminance` is the mean of
the picture, 0 to 255. Never commit or publish a shot of registered content.

## Writes

`src/app/dev/guard.ts` holds the one write check: `Dev_CheckWrite(what)` throws
unless this process runs the server and every client on it is the loopback one.
Anything that changes engine state calls it. `eval` can change anything, so it
always does, in the engine or the page: it needs a map loaded, even to read. A
`dev` function that only reads doesn't.

## Adding a tool

A new tool is a new file, `src/app/dev/<name>.ts` (lowercase letters, digits and
`_`), with no registry to edit. Its exports take and return JSON, and its writes
call `Dev_CheckWrite` first.

Dev tools are never console commands, cvars, QuakeC builtins or protocol
messages; nothing `main.js`, `server/game_server.js` or `server/agent_mcp.ts`
reaches may import `src/app/dev/` (`tests/dev_run_test.js`); they are not on
`window.icaro` or WebMCP, and no URL parameter loads them.

## The protocol

`session.ts` describes it: one JSON object per line on the child's pipes,
`{ id, op, args }` answered by `{ id, ok, result | error }`. A backend is an
entry in `DEV_BACKENDS` that says what command to spawn, and its child answers
`open` (with the options), the methods above and `close`. The one listener on
the network is the browser backend's Vite server, on `127.0.0.1`; the headless
child has no network permission.
