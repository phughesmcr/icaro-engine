// vendor/ holds published library builds that index.html's import map
// loads: their bytes must match the record and the map.
import { assert } from "../../../tests/support/assert.ts";
import { pageImportMap } from "../../../tests/support/page_import_map.ts";
import {
  Client_Allowed,
  Client_DenyReason,
} from "../../../tools/client-build/policy.js";

const root = new URL("../../../", import.meta.url);
const vendor = new URL("vendor/", root);

async function digest(algorithm: "SHA-256" | "SHA-384", path: string) {
  return new Uint8Array(
    await crypto.subtle.digest(
      algorithm,
      await Deno.readFile(new URL(path, root)),
    ),
  );
}

async function listFiles(prefix: string, out: string[]): Promise<string[]> {
  for await (const entry of Deno.readDir(new URL(prefix, vendor))) {
    const path = prefix + entry.name;
    if (entry.isDirectory) await listFiles(path + "/", out);
    else if (path !== "README.md") out.push(path);
  }
  return out;
}

Deno.test("vendored files match the SHA-256 record in their README", async () => {
  const readme = await Deno.readTextFile(new URL("README.md", vendor));
  const record = new Map(
    [...readme.matchAll(/^\| `([^`]+)`\s*\| `([0-9a-f]{64})` \|$/gm)].map(
      (m): [string, string] => [m[1], m[2]],
    ),
  );
  const files = (await listFiles("", [])).sort();
  assert(
    files.join() === [...record.keys()].sort().join(),
    "files and rows differ: " + files.join(", "),
  );
  for (const file of files) {
    const bytes = await digest("SHA-256", "vendor/" + file);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
      .join("");
    assert(hex === record.get(file), file + " is " + hex);
  }
});

Deno.test("index.html's vendored modules match their integrity and are deployed", async () => {
  const map = await pageImportMap();
  const local = Object.values(map.imports).filter((url) =>
    url.startsWith("../")
  );
  assert(local.length === 2, "vendored imports: " + local.join(", "));
  const hashed = Object.keys(map.integrity).filter((url) =>
    url.startsWith("../")
  );

  // every vendored module has a hash, the ones imports name and those they
  // import in turn. The map's URLs are relative to apps/web/index.html.
  const web = new URL("apps/web/", root);
  const needed = new Set(local);
  for (const url of needed) {
    assert(hashed.includes(url), "no integrity for " + url);
    const source = await Deno.readTextFile(new URL(url, web));
    for (const m of source.matchAll(/\bfrom\s*["'](\.[^"']+)["']/g)) {
      needed.add(
        "../../" +
          new URL(m[1], new URL(url, web)).href.slice(root.href.length),
      );
    }
  }
  assert(needed.size === hashed.length, "unused integrity: " + hashed.join());

  for (const url of hashed) {
    const hash = "sha384-" +
      btoa(
        String.fromCharCode(...await digest("SHA-384", new URL(url, web).href)),
      );
    assert(map.integrity[url] === hash, url + " is " + hash);
    const path = new URL(url, web).href.slice(root.href.length);
    assert(Client_Allowed(path), "client build skips " + path);
    assert(Client_DenyReason(path) === null, "client build denies " + path);
  }
});

// The image's fetch stage has no static/, which is fine while nothing under Deno
// imports libopenmpt; zip.js, which it does, stays on a URL (intro_test.ts).
// apps/room-server/deno.json has no import map: the workspace member uses the root one.
Deno.test("the root import map sends libopenmpt to the file index.html loads", async () => {
  const page = new URL(
    (await pageImportMap()).imports.libopenmpt,
    new URL("apps/web/", root),
  ).href;
  const url = new URL("deno.json", root);
  const json: { imports: Record<string, string> } = JSON.parse(
    await Deno.readTextFile(url),
  );
  const mapped = new URL(json.imports.libopenmpt, url).href;
  assert(mapped === page, "deno.json maps libopenmpt to " + mapped);
  const server: { imports?: Record<string, string> } = JSON.parse(
    await Deno.readTextFile(new URL("apps/room-server/deno.json", root)),
  );
  assert(
    server.imports === undefined,
    "the server workspace member uses the root import map",
  );
});
