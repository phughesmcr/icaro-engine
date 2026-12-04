- `audit/multiplayer-security.md`, S6: addressed in part: both browser-room
  lobbies refuse a public room whose name holds a link or a blocked word, refuse
  to host for an IP in `BLOCKED_HOSTS`, and cap each IP's idle sockets at 4. No
  sharding, report button or durable per-minute limits; the WAF rule is still a
  dashboard step.
- `architecture-plan.md`, Phase 9: 9.14b is done.
- `design/multiplayer-design-2026-12.md`, S6: the lobby has a name filter and a
  `BLOCKED_HOSTS` kill switch; sharding, report and ban are open.
