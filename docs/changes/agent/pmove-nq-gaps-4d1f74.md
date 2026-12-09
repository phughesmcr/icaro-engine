- `audit/fteqw-review-2026-12.md`, the `SV_CheckStuck` finding: client
  prediction now runs `SV_CheckStuck` (`PM_NQ_CheckStuck`, `pmove.ts`), with
  the last clear origin carried from step to step, so a stuck player no longer
  snaps when the server state arrives.
