- `architecture-plan.md`, Phase 9 step 9.16: the two client bugs the fuzz found
  are fixed. A lightstyle, scoreboard or colormap index read past the end of a
  message, and an `svc_setview` number no entity can have, are now a
  `Host_Error`. The client fuzz runs with no allowances.
- `audit/multiplayer-security.md`, S10: the client's two `TypeError`s (9.16) are
  closed. The lobby and RTC framing limits are still not fuzzed.
