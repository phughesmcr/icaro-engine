- `audit/fteqw-review-2026-12.md`, finding 7: done. `PR_ValueString` and
  `PR_UglyValueString` print `bad function <n>` and `bad field <n>` for a
  function or field value with no def, so a csprogs `autocvar_` global with one
  loads and the join goes on.
- `audit/fteqw-review-2026-12.md`, finding 11: done. `OP_CALL` past the
  function table or below 0, a negative `fnum` in `PR_ExecuteProgram`, running
  off the end of the statements and a builtin's edict argument that names no
  edict (`G_EDICT`) are each a `PR_RunError` with the QC stack; a non-numeric
  `.entity` key reads as the world, as `atoi` does.
