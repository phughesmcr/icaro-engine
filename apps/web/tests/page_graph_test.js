// docs/design/stage-4-separate-realms.md, row 12b: the page runs no server, so
// its import graph has none; nor has the headless host's, a page's stand-in. It
// walks every static and dynamic (string-literal import()) edge
// tools/layer_graph.js reads; a Worker's entry is not an edge, and `import type`
// doesn't count.

import { assert } from "@std/assert";
import { analyse } from "../../../tools/layer_graph.js";

const ENTRIES = ["apps/web/src/main.ts", "apps/headless/host.ts"];

Deno.test("the page and the headless host load no server module", () => {
  const next = Map.groupBy(analyse().edges, (e) => e.from);
  for (const entry of ENTRIES) {
    // file -> the file that first imported it
    const seen = new Map([[entry, null]]);
    for (const from of seen.keys()) {
      for (const { to } of next.get(from) ?? []) {
        if (!seen.has(to)) seen.set(to, from);
      }
    }
    const chain = (f) => f === null ? [] : [...chain(seen.get(f)), f];

    // the walk got as far as the page's stand-in for the server
    assert(seen.has("src/host/page_server.ts"), entry);
    const server = [...seen.keys()]
      .filter((f) => /^src\/server\/|^src\/games\/[^/]+\/game\.ts$/.test(f))
      .map((f) => chain(f).join(" -> "));
    assert(server.length === 0, server.join("\n"));
  }
});
