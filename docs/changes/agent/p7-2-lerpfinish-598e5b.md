- `architecture-plan.md`, Status (Phase 7): step 7.2 is done. The server sends
  think intervals other than 0.1 s to `PROTOCOL_ICARO` clients
  (`ICAP_OPT_LERPFINISH`, escape `ICARO_EXT_LERPFINISH`).
- `fidelity-baseline-2026-12.md`, F3: addressed for `PROTOCOL_ICARO`. The view
  weapon still doesn't take the player's `lerpfinish` (QuakeSpasm `view.c`
  `V_CalcRefdef`).
- `audit/compat-standard.md`, the scale and lerpfinish finding: `U_LERPFINISH`'s
  information now reaches `PROTOCOL_ICARO` clients.
