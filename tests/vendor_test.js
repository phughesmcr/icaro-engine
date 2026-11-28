// static/vendor/ holds published library builds that index.html's import map
// loads: their bytes must match the record and the map.
import {
  Client_Allowed,
  Client_DenyReason,
} from "../cloudflare/client/build.js";

const root = new URL("../", import.meta.url);
const vendor = new URL("static/vendor/", root);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function digest(algorithm, path) {
  return new Uint8Array(
    await crypto.subtle.digest(
      algorithm,
      await Deno.readFile(new URL(path, root)),
    ),
  );
}

async function listFiles(prefix, out) {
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
      (m) => [m[1], m[2]],
    ),
  );
  const files = (await listFiles("", [])).sort();
  assert(
    files.join() === [...record.keys()].sort().join(),
    "files and rows differ: " + files.join(", "),
  );
  for (const file of files) {
    const bytes = await digest("SHA-256", "static/vendor/" + file);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
      .join("");
    assert(hex === record.get(file), file + " is " + hex);
  }
});

Deno.test("index.html's vendored modules match their integrity and are deployed", async () => {
  const html = await Deno.readTextFile(new URL("index.html", root));
  const map = JSON.parse(
    /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1],
  );
  const local = Object.values(map.imports).filter((url) =>
    url.startsWith("./")
  );
  assert(local.length === 3, "vendored imports: " + local.join(", "));
  const hashed = Object.keys(map.integrity).filter((url) =>
    url.startsWith("./")
  );

  // every vendored module has a hash, the ones imports name and those they
  // import in turn
  const needed = new Set(local);
  for (const url of needed) {
    assert(hashed.includes(url), "no integrity for " + url);
    const source = await Deno.readTextFile(new URL(url, root));
    for (const m of source.matchAll(/\bfrom\s*["'](\.[^"']+)["']/g)) {
      needed.add(
        "./" + new URL(m[1], new URL(url, root)).href.slice(
          root.href.length,
        ),
      );
    }
  }
  assert(needed.size === hashed.length, "unused integrity: " + hashed.join());

  for (const url of hashed) {
    const hash = "sha384-" +
      btoa(String.fromCharCode(...await digest("SHA-384", url)));
    assert(map.integrity[url] === hash, url + " is " + hash);
    const path = url.slice(2);
    assert(Client_Allowed(path), "client build skips " + path);
    assert(Client_DenyReason(path) === null, "client build denies " + path);
  }
});
