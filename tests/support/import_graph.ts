// Walks a test file's import graph, for the tests that show a host runs with
// nothing from src/games/ loaded (stub_game_test.ts, stub_client_game_test.ts)
// and for the room server's (dedicated_server_graph_test.ts).

import { parse } from "@babel/parser";

const ROOT = decodeURIComponent(new URL("../../", import.meta.url).pathname);

/** What the walk reads of tools/layer_graph.js's analyse() */
interface ImportGraph {
  files: string[];
  edges: { from: string; to: string }[];
}

/** The files reached: path -> the file that first imported it, null: entry */
type Reached = Map<string, string | null>;

/** A file's relative imports: static, re-exports and string-literal import(). */
export function relativeImports(path: string, text: string): string[] {
  const ast = parse(text, {
    sourceType: "module",
    plugins: path.endsWith(".ts") ? ["typescript"] : [],
  });
  const specs: string[] = [];
  for (const n of ast.program.body) {
    if (n.type === "ImportDeclaration" && n.importKind !== "type") {
      specs.push(n.source.value);
    } else if (
      (n.type === "ExportAllDeclaration" ||
        n.type === "ExportNamedDeclaration") &&
      n.source !== null && n.source !== undefined && n.exportKind !== "type"
    ) {
      specs.push(n.source.value);
    }
  }
  const visit = (value: unknown) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const c of value) visit(c);
      return;
    }
    const node = value as {
      type?: string;
      source?: { type: string; value: string };
    };
    if (
      node.type === "ImportExpression" && node.source?.type === "StringLiteral"
    ) {
      specs.push(node.source.value);
    }
    for (const [k, child] of Object.entries(node)) {
      if (k !== "loc" && k !== "start" && k !== "end") visit(child);
    }
  };
  visit(ast.program);
  const out: string[] = [];
  for (const spec of specs) {
    if (!spec.startsWith("./") && !spec.startsWith("../")) continue;
    const parts = path.split("/").slice(0, -1);
    for (const s of spec.split("/")) {
      if (s === "..") parts.pop();
      else if (s !== ".") parts.push(s);
    }
    out.push(parts.join("/"));
  }
  return out;
}

/**
 * The files reachable from `entry` (whose source is `text`): path -> the file
 * that first imported it. Edges out of src/ and apps/ come from
 * tools/layer_graph.ts; files it doesn't read (tests/, tools/) are parsed
 * here.
 */
export function reachableFrom(
  graph: ImportGraph,
  entry: string,
  text: string,
): Reached {
  const known = new Set(graph.files);
  const adj = Map.groupBy(graph.edges, (e) => e.from);
  const seen: Reached = new Map([[entry, null]]);
  const queue = [entry];
  // queue grows as it is walked
  for (const f of queue) {
    let next: string[];
    if (known.has(f)) {
      next = (adj.get(f) ?? []).map((e) => e.to);
    } else {
      next = relativeImports(
        f,
        f === entry ? text : Deno.readTextFileSync(ROOT + f),
      );
    }
    for (const to of next) {
      if (seen.has(to)) continue;
      seen.set(to, f);
      queue.push(to);
    }
  }
  return seen;
}

/** The src/games/ files in `seen`, each with its import chain. */
export function gameChains(seen: Reached): string[] {
  return [...seen.keys()].filter((f) => f.startsWith("src/games/")).sort()
    .map((file) => {
      const chain: string[] = [];
      for (let f: string | null = file; f !== null; f = seen.get(f) ?? null) {
        chain.unshift(f);
      }
      return chain.join(" -> ");
    });
}
