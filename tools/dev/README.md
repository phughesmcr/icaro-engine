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
