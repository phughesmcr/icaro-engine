- `architecture-plan.md`, Phase 8 row 8.7: done. `src/app/dev/edicts.ts` finds
  edicts by number, classname or field value, reads their fields typed from the
  progs with the client's entity of the same number, and writes them
  (`ED_ParseEpair`, then `SV_LinkEdict`) behind `guard.ts`'s write check.
- `agent-tools-design-2026-12.md`, status line: step 8.7, the edict tool, is
  built (`src/app/dev/edicts.ts`).
