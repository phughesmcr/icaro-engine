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
`--allow-run=deno`, no network.

## `open(options)`

Each session is a child process with its own engine and fresh storage (no saved
config), so one script can hold several.

| Option    | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| `backend` | `"headless"` (the default, and so far the only one)             |
| `base`    | `"id1"`, `"rerelease"`, `"librequake"` (default) or `"icaro"`   |
| `game`    | A game directory name or a list; the mission packs set flags    |
| `args`    | Further engine arguments, e.g. `["-nomonsters"]`                |
| `timeout` | Milliseconds a call may take before the session is killed (2 m) |

`base: "icaro"` is built from the checkout's `base/` when the session opens; the
other bases are read from the data folder. For now `game` can't be used with
`base: "icaro"`: its base folder is the session's temporary one, which has no
game directories. Headless has no renderer and no sound
(`server/headless_host.js`), and the game is in lockstep: it advances only
inside `map`, `cmd` and `step`.

## The session

| Method                  | Does                                                          |
| ----------------------- | ------------------------------------------------------------- |
| `map(name)`             | Starts the map and waits for signon; throws if it can't       |
| `cmd(text)`             | Runs console text; returns the console lines it printed       |
| `step(tics, action?)`   | Tics of 1/72 s (0 to 4320) with `Agent_Step`'s action         |
| `dev(module, fn, ...a)` | Calls an export of `src/app/dev/<module>.ts` in the engine    |
| `eval(fn, arg?)`        | Runs `fn(load, arg)` in the engine                            |
| `mark()`, `log(since?)` | The log's position; the `{ seq, kind, text }` entries from it |
| `request(op, ...args)`  | Sends any op of the protocol                                  |
| `close()`               | Ends the child (the runner does it too)                       |

Arguments and results are JSON (a typed array arrives as an object, `NaN` as
`null`). `eval`'s function is sent as its source, so it takes no closures: write
it as an arrow or a `function`, and pass values as `arg`. `load(path)` imports
an engine module by its path from the repository root, giving the running
instances. Log kinds are `console`, `warn` and `error` (`console.error`,
`trace`, a failed `assert` and uncaught errors).

## Writes

`src/app/dev/guard.ts` holds the one write check: `Dev_CheckWrite(what)` throws
unless this process runs the server and every client on it is the loopback one.
Anything that changes engine state calls it. `eval` can change anything, so it
always does: it needs a map loaded, even to read. A `dev` function that only
reads doesn't.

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
`open` (with the options), the methods above and `close`. Nothing listens on the
network, and the headless child has no network permission.
