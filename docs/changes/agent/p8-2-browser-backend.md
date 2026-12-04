- `architecture-plan.md`, Phase 8, decided 2026-12-03: 8.2 is done. A dev
  session runs in a browser (`tools/dev/browser_backend.js`,
  `dev-run
  --backend browser --renderer webgpu|webgl`) on any base or one game
  directory, on a commit exported by `tools/dev/checkout.js`, with minimal
  `shot` and `stats` (8.3 adds the freeze, the exact view and the noise floor).
  It takes no engine arguments.
- `agent-tools-design-2026-12.md`, status line: step 8.2, the browser backend
  and the base-commit checkout helper, is built (`tools/dev/README.md`).
