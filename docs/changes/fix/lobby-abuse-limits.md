- `audit/multiplayer-security.md`, S9: the lobby Worker no longer has a
  `workers.dev` URL; its per-IP limits count an IPv6 /64 as one client, and one
  client may hold only 2 pending joins to a room.
