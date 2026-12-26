# Tests

A test goes in the test file of the module it covers, `tests/<folder>/<module>_test.ts` for `src/<folder>/<module>.ts`; `tools/tests/test_layout_test.ts` checks the name. Run one file with `deno test --no-check --preload=tests/support/preload.ts --allow-read --allow-write --allow-env=ICARO_DATA,HOME,USERPROFILE tests/<folder>/<name>_test.ts`.

- Asserts come from `@std/assert` and structure from `@std/testing`. `tests/support/assert.ts` keeps wrappers that are stricter than `@std/assert` for the older call sites (its header says how).
- Files under `tests/` are TypeScript. Those converted from JavaScript start with `// @ts-nocheck`; remove it a folder at a time, fixing what `deno task check` then reports.
- Tests of `apps/<app>/` modules live in `apps/<app>/tests/`, mirroring the app's folders (`src/` dropped).
- Shared helpers and fakes go in `tests/support/`; data goes in a `fixtures/` folder beside its test. Restore cvars in `finally`.
- A server test with no client boots `tests/support/server_realm.ts` (the server as its Worker runs it, with the server's registrar) once per file, and its players join as peers (`net_driver.ts` `serverPeer`, `loopbackPeer`). Tests of how the client reads what a server sends go in the client module's test file.
- A client test whose server runs in its Worker (`headlessInit`'s `serverWorker`) asserts `headlessServerWorker() !== null` at boot and stops it on `unload`; its frames that wait for the server yield a task (`tests/support/worker_frames.ts`), and a signon wait after a level change waits for the new `spawnCount` first.
- The preload gives each file an empty in-memory `localStorage`. Deno's own `localStorage` persists to disk and is shared by all test files.
- A test of what a level change or an unload lets go of uses `tests/support/force_gc.ts`. Make the `WeakRef`s in a function of their own, or the test's locals keep the objects.
- Some tests need more than the default grants. `apps/headless/tests/agent_mcp_test.js`, `apps/headless/tests/dev/edicts_test.js`, `apps/headless/tests/dev/view_test.js`, `apps/headless/tests/mcp/content_test.js`, `apps/headless/tests/mcp/dev_tools_test.js`, `apps/headless/tests/mcp/exec_test.js`, `apps/headless/tests/mcp/long_calls_test.js` and `apps/headless/tests/mcp/session_child_test.js` also need `--allow-run=deno`. In `tools/tests/`, `dev_browser_test.js`, `dev_run_test.js`, `dev_tour_test.ts` and `pak_folder_test.js` also need `--allow-run=deno`.
- Network tests (real sockets) live in `tests/sockets/`. `deno task test`, `test-changed` and so `ci` skip them; run them with `deno task test-net`, which grants only `--allow-net=127.0.0.1`. Nothing they start may listen on another address.
- `deno task test` skips type-checking and prints a dot per test; `deno task check` type-checks; `deno task test-changed` runs the tests affected since `origin/dev`.
