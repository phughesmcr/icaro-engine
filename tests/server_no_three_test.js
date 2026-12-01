// Verifies the server cut (docs/architecture-plan.md steps 3-6 and 16):
// server/game_server.js, server/lobby_server.js, and src/librequake.js (the
// fetch-data graph) must not pull in "three" or any gl_* renderer module, and
// server/browser_shim.js stays retired.

import { analyse } from "../tools/layer_graph.js";

function reachableFrom(edges, entry) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const visited = new Set([entry]);
  const queue = [entry];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return [...visited].sort();
}

Deno.test("server/game_server.js reaches zero three and zero gl_* modules", () => {
  const result = analyse();
  const threeSet = new Set(result.three);
  const reached = reachableFrom(result.edges, "server/game_server.js");

  const threeHit = reached.filter((f) => threeSet.has(f));
  if (threeHit.length > 0) {
    throw new Error(
      "server/game_server.js reached three importers: " + threeHit.join(", "),
    );
  }

  const glHit = reached.filter((f) => /(?:^|\/)gl_/.test(f));
  if (glHit.length > 0) {
    throw new Error(
      "server/game_server.js reached gl_* modules: " + glHit.join(", "),
    );
  }
});

Deno.test("src/platform/browser/room_host_worker.js reaches zero three and zero gl_* modules", () => {
  const result = analyse();
  const threeSet = new Set(result.three);
  const reached = reachableFrom(
    result.edges,
    "src/platform/browser/room_host_worker.js",
  );

  const threeHit = reached.filter((f) => threeSet.has(f));
  if (threeHit.length > 0) {
    throw new Error(
      "src/platform/browser/room_host_worker.js reached three importers: " +
        threeHit.join(", "),
    );
  }

  const glHit = reached.filter((f) => /(?:^|\/)gl_/.test(f));
  if (glHit.length > 0) {
    throw new Error(
      "src/platform/browser/room_host_worker.js reached gl_* modules: " +
        glHit.join(", "),
    );
  }
});

Deno.test("server/lobby_server.js and src/platform/browser/librequake.js reach zero three modules", () => {
  const result = analyse();
  const threeSet = new Set(result.three);

  for (
    const entry of [
      "server/lobby_server.js",
      "src/platform/browser/librequake.js",
    ]
  ) {
    const reached = reachableFrom(result.edges, entry);
    const threeHit = reached.filter((f) => threeSet.has(f));
    if (threeHit.length > 0) {
      throw new Error(
        `${entry} reached three importers: ${threeHit.join(", ")}`,
      );
    }
  }
});

Deno.test("server/browser_shim.js is retired", () => {
  const shimUrl = new URL("../server/browser_shim.js", import.meta.url);
  let exists = true;
  try {
    Deno.statSync(shimUrl);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) exists = false;
    else throw e;
  }
  if (exists === true) {
    throw new Error("server/browser_shim.js should stay deleted");
  }
});
