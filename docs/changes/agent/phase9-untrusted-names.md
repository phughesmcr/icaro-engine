- `audit/multiplayer-security.md`, S7 note: a `?server=` other than the page's
  default is asked about once per page load, on the engine's yes/no prompt with
  its whole host, and `NET_LobbyServer` refuses it until a yes. Skybox names and
  model names whose MD5 files would be fetched are refused if they could leave
  their folder or name a scheme or origin (`URLCfg_AssetPathIsSafe`). Not done:
  the lobby host isn't shown on the connect screen itself, and the other names
  a server gives that are fetched aren't checked this way.
- `architecture-plan.md`, Phase 9 status: 9.14c (untrusted names, S7) is done.
