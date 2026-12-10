// Phase 4 (docs/archive/architecture-phases-2026-12.md, "Phase 4, decided
// 2026-12-01"): the dedicated server's import graph has no client module. It
// walks every static and dynamic (string-literal import()) edge
// tools/layer_graph.js reads, from server/game_server.ts. The host reaches the
// client only through the ClientHost port (src/core/host/client_host.ts), which
// game_server.ts leaves unset. The agent (src/core/agent/) is the same: the
// dedicated server doesn't load it. The lobby server and gamedata/fetch_data.js
// (the fetch-data graph) import no three module either.

import { parse } from "@babel/parser";
import { analyse } from "../../tools/layer_graph.js";

const ROOT = new URL("../../", import.meta.url).pathname;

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

// The games' client halves: their GameClients, menus and HUDs, and the menu
// toolkit and temp entities in games/shared/
const GAME_CLIENT_FILES = [
  "src/games/icaro/cl_game.ts",
  "src/games/icaro/hud.ts",
  "src/games/icaro/menu.ts",
  "src/games/quake/cl_game.ts",
  "src/games/quake/gl_screen_hud.ts",
  "src/games/quake/menu.ts",
  "src/games/quake/menu_levels.ts",
  "src/games/quake/sbar.ts",
  "src/games/shared/cl_tent.ts",
  "src/games/shared/menu/menu_advanced.ts",
  "src/games/shared/menu/menu_dispatch.ts",
  "src/games/shared/menu/menu_draw.ts",
  "src/games/shared/menu/menu_game.ts",
  "src/games/shared/menu/menu_gameoptions.ts",
  "src/games/shared/menu/menu_join.ts",
  "src/games/shared/menu/menu_keys.ts",
  "src/games/shared/menu/menu_main.ts",
  "src/games/shared/menu/menu_maps.ts",
  "src/games/shared/menu/menu_multiplayer.ts",
  "src/games/shared/menu/menu_options.ts",
  "src/games/shared/menu/menu_quit.ts",
  "src/games/shared/menu/menu_save.ts",
  "src/games/shared/menu/menu_setup.ts",
  "src/games/shared/menu/menu_state.ts",
  "src/games/shared/menu/menu_touch.ts",
  "src/games/shared/qc_services.ts",
];

/** `file`'s relative imports: static, re-exports and string-literal import(). */
function relativeImports(file, text) {
  const ast = parse(text, {
    sourceType: "module",
    plugins: file.endsWith(".ts") ? ["typescript"] : [],
  });
  const specs = [];
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const c of node) visit(c);
      return;
    }
    if (
      (node.type === "ImportDeclaration" && node.importKind !== "type") ||
      ((node.type === "ExportAllDeclaration" ||
        node.type === "ExportNamedDeclaration") &&
        node.source !== null && node.source !== undefined &&
        node.exportKind !== "type") ||
      (node.type === "ImportExpression" &&
        node.source.type === "StringLiteral")
    ) {
      specs.push(node.source.value);
    }
    for (const k in node) {
      if (k !== "loc" && k !== "start" && k !== "end") visit(node[k]);
    }
  };
  visit(ast.program);
  const out = [];
  for (const spec of specs) {
    if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
    const parts = file.split("/").slice(0, -1);
    for (const seg of spec.split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== ".") parts.push(seg);
    }
    out.push(parts.join("/"));
  }
  return out;
}

/**
 * `edges` with `file`'s own edges replaced by those parsed from its source
 * plus `extra` (a negative control's injected imports).
 */
function withInjected(edges, file, extra) {
  const text = Deno.readTextFileSync(ROOT + file) + "\n" + extra + "\n";
  return edges.filter((e) => e.from !== file).concat(
    relativeImports(file, text).map((to) => ({ from: file, to })),
  );
}

/** The client, renderer and agent files reachable from entry, as chains. */
function clientChains(edges, entry = "server/game_server.ts") {
  const seen = reachable(edges, entry);
  return [...seen.keys()].filter((f) =>
    f.startsWith("src/core/client/") || f.startsWith("src/render/") ||
    f.startsWith("src/core/agent/") ||
    /(?:^|\/)gl_/.test(f) || GAME_CLIENT_FILES.includes(f)
  ).sort().map((f) => chain(seen, f));
}

Deno.test("the dedicated server's import graph has no client or agent module", () => {
  const result = analyse();
  const seen = reachable(result.edges, "server/game_server.ts");

  // The walk itself works: it reaches the host and the server
  for (
    const f of [
      "src/core/host/host.ts",
      "src/core/host/host_cmd.ts",
      "src/core/server/sv_main.ts",
      "src/core/server/world.ts",
      "src/games/icaro/game.ts",
      "src/games/quake/game.ts",
    ]
  ) {
    if (!seen.has(f)) {
      throw new Error("the walk from server/game_server.ts misses " + f);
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
  // docs/design/server-worker.md: the page's single player server, in a
  // module Worker, loads the host and the games' server halves only
  const entry = "src/app/server_worker.ts";
  const result = analyse();
  const seen = reachable(result.edges, entry);
  for (const f of ["src/core/host/host.ts", "src/core/server/sv_main.ts"]) {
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
  const result = analyse();
  for (
    const entry of [
      "lobby/lobby_server.ts",
      "gamedata/fetch_data.js",
    ]
  ) {
    const seen = reachable(result.edges, entry);
    const three = result.three.filter((f) => seen.has(f));
    if (three.length > 0) {
      throw new Error(`${entry} imports three: ${three.join(", ")}`);
    }
  }
});

Deno.test("the dedicated server graph check catches an injected client or agent import", () => {
  const { edges } = analyse();

  // Parsing game_server.ts here finds what layer_graph.js found, so the
  // controls below change only the injected imports
  if (clientChains(withInjected(edges, "server/game_server.ts", "")).length) {
    throw new Error(
      "re-parsing game_server.ts alone reaches the client or the agent",
    );
  }

  const controls = [
    // a static import in the entry point
    [
      "server/game_server.ts",
      'import { cls } from "../src/core/client/client.ts";',
      "server/game_server.ts -> src/core/client/client.ts",
    ],
    // a dynamic import() in the entry point
    [
      "server/game_server.ts",
      'const m = await import("../src/core/client/cl_main.ts");',
      "server/game_server.ts -> src/core/client/cl_main.ts",
    ],
    // a dynamic import() deep in the host, reached through the walk
    [
      "src/core/host/host.ts",
      'export const v = () => import("../client/view.ts");',
      "src/core/host/host.ts -> src/core/client/view.ts",
    ],
    // the agent. agent_limits.ts imports nothing in src/core/client/, so this
    // fails on the agent rule and not because the walk then reaches the client
    [
      "server/game_server.ts",
      'import { MAP_MAX_SIZE } from "../src/core/agent/agent_limits.ts";',
      "server/game_server.ts -> src/core/agent/agent_limits.ts",
    ],
  ];
  for (const [file, extra, tail] of controls) {
    const found = clientChains(withInjected(edges, file, extra));
    if (
      !found.some((c) =>
        c.startsWith("server/game_server.ts") && c.endsWith(tail)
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
