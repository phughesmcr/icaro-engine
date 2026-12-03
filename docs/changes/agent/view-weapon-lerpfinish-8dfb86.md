- `architecture-plan.md`, Phase 7 progress (7.2, "Left: the view weapon doesn't
  take the player's `lerpfinish`") and Phase 7 handover (Wave A follow-ups):
  done. The view weapon takes the player's `LERP_FINISH` and `lerpfinish`, as in
  QuakeSpasm's and Ironwail's `view.c` `V_CalcRefdef`, so its frames blend over
  the player's think interval.
