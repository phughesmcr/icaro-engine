// The engine wiki's status tables against the code: a cvar a page marks
// missing or not planned is not one the engine defines, so a change that adds
// one also updates its page.

import { assertEquals } from "@std/assert";

const ROOT = new URL("../../", import.meta.url);
const WIKI_PAGES = ["docs/wiki/cvars.md", "docs/wiki/console.md"];
const UNBUILT = new Set(["missing", "not planned"]);

/** Every .ts and .js file under dir (a URL ending in /). */
function* sourceFiles(dir: URL): Generator<URL> {
  for (const entry of Deno.readDirSync(dir)) {
    const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) yield* sourceFiles(url);
    else if (/\.[jt]s$/.test(entry.name)) yield url;
  }
}

/** The cvar names src/ defines with `new Cvar("name", ...)`. */
function definedCvars(): Set<string> {
  const names = new Set<string>();
  for (const file of sourceFiles(new URL("src/", ROOT))) {
    const text = Deno.readTextFileSync(file);
    for (const m of text.matchAll(/new Cvar\(\s*"([^"]+)"/g)) {
      names.add(m[1].toLowerCase());
    }
  }
  return names;
}

/** Each backticked name in a table row whose Status column is unbuilt. */
function unbuiltNames(markdown: string): string[] {
  const out: string[] = [];
  let status = -1;
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) {
      status = -1;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (status === -1) {
      status = cells.indexOf("Status");
      continue;
    }
    if (UNBUILT.has(cells[status]) === false) continue;
    for (const m of cells[0].matchAll(/`([a-z_][a-z0-9_]*)`/gi)) {
      out.push(m[1].toLowerCase());
    }
  }
  return out;
}

Deno.test("a cvar the wiki marks missing or not planned is not defined", async () => {
  const defined = definedCvars();
  const stale: string[] = [];
  for (const page of WIKI_PAGES) {
    const text = await Deno.readTextFile(new URL(page, ROOT));
    for (const name of unbuiltNames(text)) {
      if (defined.has(name)) stale.push(`${page}: ${name}`);
    }
  }
  assertEquals(stale, [], "mark these done on their wiki page");
});

Deno.test("unbuilt rows are read by their Status column", () => {
  const page = [
    "| Cvar | From | Status | Notes |",
    "| --- | --- | --- | --- |",
    "| `a_cvar`, `b_cvar` | QS | missing | `not_this` |",
    "| `c_cvar` | QS | done | |",
    "| `d_cvar` | IW | not planned | |",
  ].join("\n");
  assertEquals(unbuiltNames(page), ["a_cvar", "b_cvar", "d_cvar"]);
});
