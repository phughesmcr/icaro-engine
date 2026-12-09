- `audit/fteqw-review-2026-12.md`, Findings 1 to 4: fixed. The hull trace's
  backoff loop in `pmove.ts` and `world.ts` ends on a NaN fraction, `_movevars`
  bounds each value and ignores a NaN, NetQuake-mode prediction zeroes a NaN
  velocity or origin as `SV_CheckVelocity` does, `Q_atof`/`Q_atoi` return 0 for
  a lone `'`, and `CL_ParseStaticSound` skips a sound number past `MAX_SOUNDS`.
