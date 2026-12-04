- `architecture-plan.md`, Phase 9 (step 9.3): the client records the predicted
  and server origin of each acknowledged move and how far each other player
  moved per snapshot, in preallocated rings in `cl_pred.ts`;
  `src/app/dev/netplay.ts` reads them.
