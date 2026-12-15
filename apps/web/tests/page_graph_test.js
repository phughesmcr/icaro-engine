// docs/design/stage-4-separate-realms.md, row 12b: the page runs no server, so
// its import graph has none. It walks every static and dynamic (string-literal
// import()) edge tools/layer_graph.js reads, from apps/web/src/main.ts; a
// Worker's entry is not an edge, and `import type` doesn't count.

import { assert } from "@std/assert";
import { analyse } from "../../../tools/layer_graph.js";

const ENTRY = "apps/web/src/main.ts";

Deno.test("the page loads no server module", () => {
  const next = Map.groupBy(analyse().edges, (e) => e.from);
  // file -> the file that first imported it
  const seen = new Map([[ENTRY, null]]);
  for (const from of seen.keys()) {
    for (const { to } of next.get(from) ?? []) {
      if (!seen.has(to)) seen.set(to, from);
    }
  }
  const chain = (f) => f === null ? [] : [...chain(seen.get(f)), f];

  // the walk got as far as the page's stand-in for the server
  assert(seen.has("src/host/page_server.ts"));
  const server = [...seen.keys()]
    .filter((f) => /^src\/server\/|^src\/games\/[^/]+\/game\.ts$/.test(f))
    .map((f) => chain(f).join(" -> "));
  assert(server.length === 0, server.join("\n"));
});
