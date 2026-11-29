// The client Worker's build (cloudflare/client/build.js): what the allowlist
// takes, what the deny check refuses, and that everything the page loads by
// name is on the allowlist, and that no pak is ever deployed. The bundler isn't
// run here (that needs --allow-run=deno); what the build does around it is.

import {
  Client_Allowed,
  Client_BundleArgs,
  Client_BundleFileURLs,
  Client_BundleURL,
  Client_CheckDist,
  Client_DenyReason,
  CLIENT_FILES,
  Client_Headers,
  Client_IndexHtml,
  Client_InlineScripts,
  Client_Integrity,
  Client_IsBundleInput,
  Client_ScriptHash,
  Client_SelectFiles,
  Client_ServiceWorker,
  Client_SourceMap,
  CLIENT_WORKERS,
} from "../cloudflare/client/build.js";

const root = new URL("../", import.meta.url);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

Deno.test("client build: allowlist takes the client and nothing else", () => {
  for (
    const path of [
      "index.html",
      "main.js",
      "sw.js",
      "manifest.webmanifest",
      "LICENSE",
      "src/host.js",
      "static/maps/mymap.bsp",
      "static/splash/a.png",
    ]
  ) {
    assert(Client_Allowed(path), `${path} should be allowed`);
  }
  for (
    const path of [
      "server/lobby_server.js",
      "server/cert.pem",
      "tests/client_build_test.js",
      "docs/README.md",
      "tools/make_splash.py",
      "cloudflare/lobby/wrangler.jsonc",
      "deno.json",
      ".gitignore",
      "AGENTS.md",
    ]
  ) {
    assert(Client_Allowed(path) === false, `${path} should not be allowed`);
  }
});

Deno.test("client build: deny check refuses registered data and secrets", () => {
  for (
    const path of [
      "static/pak0.pak",
      "static/pak1.pak",
      "static/PAK1.PAK",
      "static/maps/pak0.pak",
      "static/hipnotic/pak0.pak",
      "static/rerelease/id1/pak0.pak",
      "static/Rogue/maps/r1m1.bsp",
      "static/mg1/progs.dat",
      "static/id1/gfx.wad",
      "static/music/track02.ogg",
      "static/ctf/maps/ctf1.bsp",
      "static/dopa/maps/e5m1.bsp",
      "static/mg3/a.bsp",
      "static/librequake/v0.09-beta/full.zip",
      "static/librequake/id1/maps/lqdm1.bsp",
      "static/key.pem",
      "src/tls.key",
      "static/cert.crt",
      "static/.env",
      "static/.env.production",
      "static/.dev.vars",
      "static/.hidden",
      "../static/pak0.pak",
      "static/../server/key.pem",
      "/static/pak0.pak",
      "static//pak0.pak",
      "",
    ]
  ) {
    assert(Client_DenyReason(path) !== null, `${path} should be denied`);
  }
  for (
    const path of [
      "src/net_rtclobby.js",
      "src/librequake.js",
      "static/maps/mymap.txt",
      "static/screenshots/e1m1.jpg",
    ]
  ) {
    const reason = Client_DenyReason(path);
    assert(reason === null, `${path} denied: ${reason}`);
  }
});

Deno.test("client build: a tracked bad file fails the build", () => {
  const { files, denied, missing } = Client_SelectFiles([
    ...CLIENT_FILES,
    "src/host.js",
    "static/pak0.pak",
    "server/key.pem",
  ]);
  assert(missing.length === 0, `missing: ${missing}`);
  assert(
    denied.length === 1 && denied[0].path === "static/pak0.pak",
    `denied: ${JSON.stringify(denied)}`,
  );
  assert(files.includes("static/pak0.pak") === false, "pak0 selected");
  assert(files.includes("server/key.pem") === false, "server file selected");
});

Deno.test("client build: missing root files are reported", () => {
  const { missing } = Client_SelectFiles(["src/host.js"]);
  assert(missing.length === CLIENT_FILES.length, `missing: ${missing}`);
});

Deno.test("client build: sw.js precache list and index.html links are deployable", async () => {
  const sw = await Deno.readTextFile(new URL("sw.js", root));
  const shell = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert(shell !== null, "no SHELL list in sw.js");
  const precached = [...shell[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    .filter((path) => path !== "./");
  assert(precached.length > 0, "empty SHELL list");

  const html = await Deno.readTextFile(new URL("index.html", root));
  const linked = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((ref) => /^[a-z]+:|^\/\/|^#/i.test(ref) === false);
  assert(linked.length > 0, "no local links in index.html");

  for (const path of [...precached, ...linked]) {
    assert(Client_Allowed(path), `${path} is not on the allowlist`);
    const reason = Client_DenyReason(path);
    assert(reason === null, `${path} denied: ${reason}`);
    await Deno.stat(new URL(path, root));
  }
});

Deno.test("client build: the dist/ check catches strays and denied files", () => {
  const files = ["index.html", "src/host.js"];
  const clean = Client_CheckDist([...files].reverse(), files);
  assert(clean.length === 0, `strays in a clean dist: ${clean}`);
  const strays = Client_CheckDist(
    [...files, "static/pak1.pak", "src/extra.js"],
    [...files, "static/pak1.pak"],
  );
  assert(
    strays.length === 2 && strays.includes("static/pak1.pak") &&
      strays.includes("src/extra.js"),
    `strays: ${strays}`,
  );
});

Deno.test("client build: _headers hashes every inline script in index.html", async () => {
  const html = await Deno.readTextFile(new URL("index.html", root));
  const scripts = Client_InlineScripts(html);
  assert(scripts.length >= 2, `inline scripts: ${scripts.length}`);
  assert(
    scripts.some((s) => s.includes('"imports"')),
    "the import map is an inline script",
  );
  const headers = await Client_Headers(html);
  const lines = headers.split("\n");
  assert(lines[1] === "/*", "one rule for every path");
  const csp = lines.find((l) => l.startsWith("  Content-Security-Policy: "));
  assert(csp !== undefined, "no CSP");
  for (const script of scripts) {
    const hash = await Client_ScriptHash(script);
    assert(csp.includes(hash), `CSP lacks ${hash}`);
  }
  for (
    const needed of [
      "frame-src https://challenges.cloudflare.com",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ]
  ) {
    assert(csp.includes(needed), `CSP lacks ${needed}`);
  }
  assert(csp.includes("'unsafe-inline'; img-src"), "inline styles only");
  // WebAssembly compiles (tracker music); JavaScript eval and inline
  // scripts stay blocked
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "));
  assert(scriptSrc !== undefined, "no script-src");
  assert(scriptSrc.includes(" 'wasm-unsafe-eval'"), "WebAssembly blocked");
  assert(
    /'unsafe-(eval|inline|hashes)'/.test(scriptSrc) === false,
    "no unsafe scripts",
  );
  // Workers static assets: 100 rules, 2,000 characters a line
  for (const line of lines) {
    assert(line.length <= 2000, `line of ${line.length} characters`);
  }
});

Deno.test("client build: an external script is not hashed", () => {
  const scripts = Client_InlineScripts(
    '<script type="module" src="main.js"></script><script>a()</script>',
  );
  assert(scripts.length === 1 && scripts[0] === "a()", `${scripts}`);
});

function throws(fn, message) {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error(message);
}

Deno.test("client build: main.js and src/ are bundled, the rest copied", () => {
  for (const path of ["main.js", "src/host.js"]) {
    assert(Client_IsBundleInput(path), path + " should be bundled");
  }
  for (const path of ["sw.js", "index.html", "static/vendor/a.js"]) {
    assert(Client_IsBundleInput(path) === false, path + " should be copied");
  }
});

Deno.test("client build: the page's import map stays external to the bundle", async () => {
  const html = await Deno.readTextFile(new URL("index.html", root));
  const args = Client_BundleArgs(html, "out/main.js");
  const external = args.filter((_, i) => args[i - 1] === "--external");
  const map = JSON.parse(
    /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1],
  );
  assert(
    external.join() === Object.keys(map.imports).join(),
    "external: " + external.join(),
  );
  // deno.json maps three to the server's shim
  assert(args.includes("--no-config"), "deno.json would be read");
  assert(args.includes("--import-map") === false, "an import map is passed");
  assert(args.at(-1) === "main.js", "entry: " + args.at(-1));
});

Deno.test("client build: every Worker the engine loads beside itself is placed", async () => {
  const placed = CLIENT_WORKERS.map((path) => path.split("/").at(-1));
  const names = [];
  for await (const entry of Deno.readDir(new URL("src/", root))) {
    const source = await Deno.readTextFile(new URL("src/" + entry.name, root));
    names.push(...Client_BundleFileURLs(source));
  }
  assert(names.length > 0, "no Worker URL found in src/");
  for (const name of names) assert(placed.includes(name), name + " not placed");
  for (const path of CLIENT_WORKERS) {
    // a classic Worker, copied as it is: nothing in it to resolve
    const source = await Deno.readTextFile(new URL(path, root));
    assert(/^\s*(import|export)\b/m.test(source) === false, path);
  }
  throws(
    () => Client_BundleFileURLs("console.log(import.meta.url)"),
    "another use of import.meta passed",
  );
  throws(
    () => Client_BundleFileURLs('new URL("../a.js",import.meta.url)'),
    "a file outside the bundle's folder passed",
  );
});

Deno.test("client build: source map names repository paths, selected ones only", () => {
  const repo = new URL("file:///home/someone/engine/");
  const mapURL = new URL("file:///home/someone/engine/c/dist/main.js.map");
  const inputs = ["main.js", "src/host.js"];
  const map = { version: 3, sources: ["../../src/host.js", "../../main.js"] };
  const out = Client_SourceMap(map, mapURL, repo, inputs);
  assert(out.sources.join() === "src/host.js,main.js", out.sources.join());
  assert(out.version === 3, "fields lost");
  for (const source of ["../../server/x.js", "../../../other/y.js"]) {
    throws(
      () => Client_SourceMap({ sources: [source] }, mapURL, repo, inputs),
      source + " passed",
    );
  }
});

Deno.test("client build: index.html names the bundle's integrity, and the CSP matches", async () => {
  const html = await Deno.readTextFile(new URL("index.html", root));
  const integrity = await Client_Integrity(new TextEncoder().encode("abc"));
  // openssl dgst -sha384 -binary | base64
  assert(
    integrity ===
      "sha384-ywB1P0WjXou1oD1pmsZQBycsMqsO3tFjGotgWkP/W+2AhgcroefMI1i67KE0yCWn",
    integrity,
  );
  const url = Client_BundleURL(integrity);
  assert(url === "main.js?v=ywB1P0WjXou1oD1p", url);
  assert(
    Client_BundleURL("sha384-a+b/cdefghijklmnopq") ===
      "main.js?v=a-b_cdefghijklmn",
    "the version isn't URL safe",
  );
  const built = Client_IndexHtml(html, integrity);
  assert(
    built.includes(
      '<script type="module" src="' + url + '" integrity="' + integrity + '">',
    ),
    "no versioned URL and integrity on the script tag",
  );
  // the attribute is on no inline script, so their hashes stay
  assert(
    await Client_Headers(built) === await Client_Headers(html),
    "the CSP changed",
  );
  throws(() => Client_IndexHtml("<html></html>", integrity), "no tag passed");

  // sw.js precaches the same URL, not the plain name as well
  const sw = await Deno.readTextFile(new URL("sw.js", root));
  const shell = /const SHELL = \[([\s\S]*?)\];/.exec(
    Client_ServiceWorker(sw, integrity),
  )[1];
  assert(shell.includes('"' + url + '"'), "the bundle isn't precached");
  assert(shell.includes('"main.js"') === false, "the plain name is precached");
  throws(() => Client_ServiceWorker("", integrity), "no entry passed");
});
