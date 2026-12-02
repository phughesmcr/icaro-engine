// Phase 4 (docs/architecture-plan.md, "Phase 4, decided 2026-12-01"): the
// dedicated server's import graph has no client module. It walks every
// static and dynamic (string-literal import()) edge tools/layer_graph.js
// reads, from server/game_server.js. The host reaches the client only through
// the ClientHost port (src/core/client_host.ts), which game_server.js leaves
// unset.

import { analyse } from "../tools/layer_graph.js";

/** The files reachable from `entry`: path -> the file that first imported it. */
function reachable(edges, entry) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const seen = new Map([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const f = queue.shift();
    for (const to of adj.get(f) ?? []) {
      if (seen.has(to)) continue;
      seen.set(to, f);
      queue.push(to);
    }
  }
  return seen;
}

/** The import chain from the entry to `file`, for the failure message. */
function chain(seen, file) {
  const out = [];
  for (let f = file; f !== null; f = seen.get(f)) out.unshift(f);
  return out.join(" -> ");
}

// The game's client half: Quake's GameClient, menus, HUD and temp entities
const GAME_CLIENT_FILES = [
  "src/games/quake/cl_game.js",
  "src/games/quake/cl_tent.js",
  "src/games/quake/gl_screen_hud.js",
  "src/games/quake/menu.js",
  "src/games/quake/qc_services.ts",
  "src/games/quake/sbar.js",
];

Deno.test("the dedicated server's import graph has no client module", () => {
  const result = analyse();
  const seen = reachable(result.edges, "server/game_server.js");

  // The walk itself works: it reaches the host and the server
  for (
    const f of [
      "src/core/host.js",
      "src/core/host_cmd.js",
      "src/core/server/sv_main.js",
      "src/core/server/world.js",
      "src/games/quake/game.js",
    ]
  ) {
    if (!seen.has(f)) {
      throw new Error("the walk from server/game_server.js misses " + f);
    }
  }

  const bad = [...seen.keys()].filter((f) =>
    f.startsWith("src/core/client/") || f.startsWith("src/render/") ||
    GAME_CLIENT_FILES.includes(f)
  ).sort();
  if (bad.length > 0) {
    throw new Error(
      "client modules in the dedicated server's graph:\n" +
        bad.map((f) => "  " + chain(seen, f)).join("\n"),
    );
  }

  const three = result.three.filter((f) => seen.has(f));
  if (three.length > 0) {
    throw new Error("the dedicated server imports three: " + three.join(", "));
  }
});
