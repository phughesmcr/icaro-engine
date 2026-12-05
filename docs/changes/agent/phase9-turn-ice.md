- `architecture-plan.md`, Phase 9, row 9.14a: **Done** TURN credentials last
  1 h at most, a joiner renews them halfway through and restarts ICE, and the
  restart is signalled over the reliable data channel. Tested on the fake WebRTC
  only. A path that carries nothing can't be restarted this way.
- `audit/README.md`, S5: the TTL is 1 h, joiners renew their credentials, and
  ICE restarts in band. A forged `Origin` still gets through; one credential per
  session, a Turnstile token on repeated joins and usage alerts are open.
- `audit/multiplayer-security.md`, S5 addressed note: credentials last 1 h, a
  joiner renews them and restarts ICE over the data channel, and a host answers
  with its newest. One credential per session, a Turnstile token on repeated
  joins and usage alerts aren't done. Real expiry, a real relay and a real
  `restartIce` weren't tried.
- `design/multiplayer-design-2026-12.md`, Audit findings still open, S5: done
  but for the audit's other recommendations (one credential per session,
  Turnstile on join, usage alerts) and a forged `Origin`.
- `design/browser-hosted-rooms.md`, Status: TURN credentials last 1 hour; a
  joiner renews them and restarts ICE over the data channel (tested with fakes
  only). The lobby needs a redeploy, the client first or with it.
- `architecture-plan.md`, Phase 9, "Still to come": 9.14a is done; drop it.
