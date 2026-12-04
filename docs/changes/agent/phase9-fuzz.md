- `architecture-plan.md`, Phase 9 step 9.16: done. Seeded malformed messages
  (`tests/support/fuzz.js`) run through the server's client-message parser and
  the client's server-message parser under Icaro, 15, 666 and 999. The server
  held; the client throws a `TypeError` instead of a `Host_Error` when a
  message ends where a lightstyle, scoreboard or colormap index goes.
- `audit/multiplayer-security.md`, S10: both message parsers are fuzzed
  (`tests/sv_user_test.js`, `tests/cl_parse_test.js`). Open: the client's
  truncated-index `TypeError` above. The lobby and RTC framing limits are still
  not fuzzed.
