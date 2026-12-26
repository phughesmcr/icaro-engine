// The dedicated server's import graph has no client module. This test walks
// every static and dynamic (string-literal import()) edge tools/layer_graph.ts
// reads, from apps/room-server/game_server.ts. The host reaches the client only
// through the ClientHost port (src/host/client_port.ts), which game_server.ts
// leaves unset. The agent (apps/headless/agent/) is the same: the dedicated
// server doesn't load it. The lobby server, the lobby Worker and
// tools/fetch_data.js (the fetch-data graph) import no three module either;
// threeImports() parses those files itself, as layer_graph.ts skips most.

import {
  relativeImports,
  threeImports,
} from "../../../tests/support/import_graph.ts";
import { analyse, type LayerAnalysis } from "../../../tools/layer_graph.ts";

const ROOT = new URL("../../../", import.meta.url).pathname;

/** One import: the importing file and the file it names */
type Edge = Pick<LayerAnalysis["edges"][number], "from" | "to">;

/** The files reached: path -> the file that first imported it, null: entry */
type Reached = Map<string, string | null>;

/** The files reachable from `entry`. */
function reachable(edges: readonly Edge[], entry: string): Reached {
  const adj = Map.groupBy(edges, (e) => e.from);
  const seen: Reached = new Map([[entry, null]]);
  const queue = [entry];
  // queue grows as it is walked
  for (const f of queue) {
    for (const { to } of adj.get(f) ?? []) {
      if (seen.has(to)) continue;
      seen.set(to, f);
      queue.push(to);
    }
  }
  return seen;
}

/** The import chain from the entry to `file`, for the failure message. */
function chain(seen: Reached, file: string): string {
  const out: string[] = [];
  for (let f: string | null = file; f !== null; f = seen.get(f) ?? null) {
    out.unshift(f);
  }
  return out.join(" -> ");
}

// The games' client halves: their GameClients, menus and HUDs, the agent's
// data (RegisteredGame.agent), and the menu toolkit and temp entities in
// games/shared/
const GAME_CLIENT_FILES = [
  "src/games/client_registry.ts",
  "src/games/icaro/agent_game.ts",
  "src/games/quake/agent_game.ts",
  "src/games/icaro/client.ts",
  "src/games/icaro/hud.ts",
  "src/games/icaro/menu.ts",
  "src/games/quake/client.ts",
  "src/games/quake/status_hud.ts",
  "src/games/quake/menu.ts",
  "src/games/quake/menu_levels.ts",
  "src/games/quake/status_bar.ts",
  "src/games/shared/temp_entities.ts",
  "src/ui/menu/advanced.ts",
  "src/ui/menu/dispatch.ts",
  "src/ui/menu/draw.ts",
  "src/ui/menu/game.ts",
  "src/ui/menu/gameoptions.ts",
  "src/ui/menu/join.ts",
  "src/ui/menu/keys.ts",
  "src/ui/menu/main.ts",
  "src/ui/menu/maps.ts",
  "src/ui/menu/multiplayer.ts",
  "src/ui/menu/options.ts",
  "src/ui/menu/quit.ts",
  "src/ui/menu/save.ts",
  "src/ui/menu/setup.ts",
  "src/ui/menu/menu_state.ts",
  "src/ui/menu/touch.ts",
  "src/games/shared/qc_services.ts",
];

/**
 * `edges` with `file`'s own edges replaced by those parsed from its source
 * plus `extra` (a negative control's injected imports).
 */
function withInjected(
  edges: readonly Edge[],
  file: string,
  extra: string,
): Edge[] {
  const text = Deno.readTextFileSync(ROOT + file) + "\n" + extra + "\n";
  return edges.filter((e) => e.from !== file).concat(
    relativeImports(file, text).map((to) => ({ from: file, to })),
  );
}

/** The client, renderer and agent files reachable from entry, as chains. */
function clientChains(
  edges: readonly Edge[],
  entry = "apps/room-server/game_server.ts",
): string[] {
  const seen = reachable(edges, entry);
  return [...seen.keys()].filter((f) =>
    f.startsWith("src/client/") || f.startsWith("src/render/") ||
    f.startsWith("apps/headless/agent/") ||
    /(?:^|\/)gl_/.test(f) || GAME_CLIENT_FILES.includes(f)
  ).sort().map((f) => chain(seen, f));
}

Deno.test("the dedicated server's import graph has no client or agent module", () => {
  const result = analyse();
  const seen = reachable(result.edges, "apps/room-server/game_server.ts");

  // The walk itself works: it reaches the host and the server
  for (
    const f of [
      "src/host/startup.ts",
      "src/host/commands/register.ts",
      "src/server/spawn.ts",
      "src/sim/world.ts",
      "src/games/icaro/game.ts",
      "src/games/icaro/manifest.ts",
      "src/games/quake/game.ts",
      "src/games/quake/manifest.ts",
      "src/games/registry.ts",
      "src/games/server_games.ts",
    ]
  ) {
    if (!seen.has(f)) {
      throw new Error(
        "the walk from apps/room-server/game_server.ts misses " + f,
      );
    }
  }

  const bad = clientChains(result.edges);
  if (bad.length > 0) {
    throw new Error(
      "client or agent modules in the dedicated server's graph:\n" +
        bad.map((c) => "  " + c).join("\n"),
    );
  }

  const three = result.three.filter((f) => seen.has(f));
  if (three.length > 0) {
    throw new Error("the dedicated server imports three: " + three.join(", "));
  }
});

Deno.test("the server Worker's import graph has no client or agent module", () => {
  // The page's single player server, in a module Worker, loads the host and the games' server halves only
  const entry = "apps/web/src/server_worker.ts";
  const result = analyse();
  const seen = reachable(result.edges, entry);
  for (const f of ["src/host/startup.ts", "src/server/spawn.ts"]) {
    if (!seen.has(f)) {
      throw new Error("the walk from " + entry + " misses " + f);
    }
  }

  const bad = clientChains(result.edges, entry);
  if (bad.length > 0) {
    throw new Error(
      "client or agent modules in the server Worker's graph:\n" +
        bad.map((c) => "  " + c).join("\n"),
    );
  }

  const three = result.three.filter((f) => seen.has(f));
  if (three.length > 0) {
    throw new Error("the server Worker imports three: " + three.join(", "));
  }
});

Deno.test("the lobby server and the fetch-data graph import no three module", () => {
  // Each entry, with files the walk must reach
  const entries: [entry: string, reached: string[]][] = [
    ["apps/lobby/local_lobby.ts", [
      "apps/lobby/worker/src/lobby_core.ts",
      "apps/lobby/lobby_rtc.ts",
    ]],
    ["apps/lobby/worker/src/worker.ts", [
      "apps/lobby/worker/src/lobby_core.ts",
      "apps/lobby/worker/src/gate.ts",
    ]],
    ["tools/fetch_data.js", ["src/platform/deno/data_dir.ts"]],
  ];
  for (const [entry, reached] of entries) {
    const { seen, chains } = threeImports(entry);
    for (const f of reached) {
      if (!seen.has(f)) {
        throw new Error("the walk from " + entry + " misses " + f);
      }
    }
    if (chains.length > 0) {
      throw new Error(entry + " imports three: " + chains.join(", "));
    }

    // The check catches an import of three in the entry and in each of those
    for (const f of [entry, ...reached]) {
      const text = Deno.readTextFileSync(ROOT + f);
      for (const extra of ['import "three";', 'import("three/webgpu");']) {
        const found =
          threeImports(entry, new Map([[f, text + "\n" + extra + "\n"]]))
            .chains;
        if (
          found.length !== 1 || !found[0].startsWith(entry) ||
          !found[0].endsWith(f)
        ) {
          throw new Error(
            extra + " in " + f + " went unnoticed from " + entry + ": " +
              JSON.stringify(found),
          );
        }
      }
    }
  }
});

Deno.test("the dedicated server graph check catches an injected client or agent import", () => {
  const { edges } = analyse();

  // Parsing game_server.ts here finds what layer_graph.ts found, so the
  // controls below change only the injected imports
  if (
    clientChains(withInjected(edges, "apps/room-server/game_server.ts", ""))
      .length
  ) {
    throw new Error(
      "re-parsing game_server.ts alone reaches the client or the agent",
    );
  }

  const controls: [file: string, extra: string, tail: string][] = [
    // a static import in the entry point
    [
      "apps/room-server/game_server.ts",
      'import { cls } from "../../src/client/session.ts";',
      "apps/room-server/game_server.ts -> src/client/session.ts",
    ],
    // a dynamic import() in the entry point
    [
      "apps/room-server/game_server.ts",
      'const m = await import("../../src/client/connection.ts");',
      "apps/room-server/game_server.ts -> src/client/connection.ts",
    ],
    // a dynamic import() deep in the host, reached through the walk
    [
      "src/host/startup.ts",
      'export const v = () => import("../client/view/view.ts");',
      "src/host/startup.ts -> src/client/view/view.ts",
    ],
    // the agent. limits.ts imports nothing in src/client/, so this
    // fails on the agent rule and not because the walk then reaches the client
    [
      "apps/room-server/game_server.ts",
      'import { MAP_MAX_SIZE } from "../../apps/headless/agent/limits.ts";',
      "apps/room-server/game_server.ts -> apps/headless/agent/limits.ts",
    ],
  ];
  for (const [file, extra, tail] of controls) {
    const found = clientChains(withInjected(edges, file, extra));
    if (
      !found.some((c) =>
        c.startsWith("apps/room-server/game_server.ts") && c.endsWith(tail)
      )
    ) {
      throw new Error(
        "an injected client or agent import in " + file +
          " went unnoticed: " +
          JSON.stringify(found),
      );
    }
  }
});
