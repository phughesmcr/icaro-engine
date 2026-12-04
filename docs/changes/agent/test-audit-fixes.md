- `docs/architecture-plan.md`, step 16 status:
  `tests/dedicated_server_graph_test.js` now checks the server graphs
  (`server_no_three_test.js` is folded into it); nothing checks for
  `server/browser_shim.js` any more, since nothing imports it.
