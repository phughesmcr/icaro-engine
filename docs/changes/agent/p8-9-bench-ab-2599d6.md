- `architecture-plan.md`, Phase 8: 8.9.
  `deno task bench-ab <bench> --ref
  <commit>` (`tools/dev/bench_ab.ts`) runs a
  `tools/bench/` benchmark alternately on the commit's export and the working
  tree, reports each timing's median and spread, and fails on a checksum
  mismatch. `load_bench.js` has no `-json` output, so it isn't one of them.
