// Walks a test file's import graph, for the tests that show a host runs with
// nothing from src/games/ loaded (stub_game_test.ts, stub_client_game_test.ts).
// @ts-nocheck: converted from JavaScript, not typed yet

import { parse } from "@babel/parser";

const ROOT = decodeURIComponent(new URL("../../", import.meta.url).pathname);

/** A file's relative imports: static, re-exports and string-literal import(). */
function relativeImports(path, text) {
  const ast = parse(text, {
    sourceType: "module",
    plugins: path.endsWith(".ts") ? ["typescript"] : [],
  });
  const specs = [];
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
  const visit = (node) => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const c of node) visit(c);
      return;
    }
    if (
      node.type === "ImportExpression" && node.source.type === "StringLiteral"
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
 * tools/layer_graph.js; files it doesn't read (tests/, tools/) are parsed
 * here.
 */
export function reachableFrom(graph, entry, text) {
  const known = new Set(graph.files);
  const adj = new Map();
  for (const e of graph.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const seen = new Map([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const f = queue.shift();
    let next;
    if (known.has(f)) {
      next = adj.get(f) ?? [];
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
export function gameChains(seen) {
  return [...seen.keys()].filter((f) => f.startsWith("src/games/")).sort()
    .map((file) => {
      const chain = [];
      for (let f = file; f !== null; f = seen.get(f)) chain.unshift(f);
      return chain.join(" -> ");
    });
}
