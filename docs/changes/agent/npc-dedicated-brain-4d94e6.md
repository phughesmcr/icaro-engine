- `design/ai-npc.md`, Status: the NPC showcase is built. `games/npc/` is a hall
  with a dwarf whose goals, speech and button presses come from a local
  OpenAI-compatible model through `server/npc_brain.ts` (`-npc`, `-npcmodel`
  on `game_server.ts`, `deno task npc`); QuakeC does the walking. The server
  also takes `-base icaro`. Checked by hand against Raon-1-nano on KRAFTON's
  llama.cpp fork; deferred: other models, pathfinding, browser-hosted brains.
