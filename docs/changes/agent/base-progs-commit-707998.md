- `base-content.md`, status list at the top, Step 6: the compiled `progs.dat` is
  committed beside its sources (`base/qc/progs.dat`, with the sources' hash in
  `base/qc/progs.sha256`), recompiled by `deno task base-qc`.
  `deno task base-build`, the dev server and the tests take the committed file;
  `tests/base_qc_test.js` and `tests/base_play_test.js` run under
  `deno task test`, so in CI, and `deno task base-test` is gone. No compiler for
  CI is needed any more. Left for steps 9 and 10: shipping the pak and the smoke
  run.
- `base-content.md`, status list at the top, Step 7: the dev server's in-memory
  pak has the committed `progs.dat`, so `?base=icaro` runs `map start` with no
  compiler.
