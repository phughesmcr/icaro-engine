- `architecture-plan.md`, Phase 8, decided 2026-12-03: 8.1 is done.
  `deno task
  dev-run` runs a local script against headless sessions
  (`tools/dev/`), and `src/app/dev/guard.ts` is the write check, which `eval`
  also goes through. The headless child builds `base: "icaro"` from the
  checkout's `base/`.
- `agent-tools-design-2026-12.md`, status line: step 8.1, the headless session
  and scenario runner, is built (`tools/dev/README.md`).
