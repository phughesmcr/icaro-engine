- `architecture-plan.md`, Phase 7 status, 7.10: part a done. The builtins
  Ironwail shares between its server and client VMs are in
  `src/core/pr_builtins.ts`; the builtin table and the server-only builtins stay
  in `src/core/server/pr_cmds.ts`. No behaviour change. Parts b to g remain.
